<#
.SYNOPSIS
  Copies a self-contained libgphoto2 runtime from an MSYS2 UCRT64 install into bridge/vendor/gphoto2.

.DESCRIPTION
  Layout written:
    bridge/vendor/gphoto2/bin/       libgphoto2-6.dll, libgphoto2_port-12.dll and every DLL they (and the camlibs /
                                     iolibs) need from the MSYS2 bin directory (libusb, libltdl, libexif, libjpeg, ...)
    bridge/vendor/gphoto2/camlibs/   camera drivers (lib/libgphoto2/<ver>/*.dll; all of them by default)
    bridge/vendor/gphoto2/iolibs/    port drivers (lib/libgphoto2_port/<ver>/*.dll: usb1, ptpip, disk, ...)
    bridge/vendor/gphoto2/licenses/  license files of every MSYS2 package a copied DLL came from
    bridge/vendor/gphoto2/NOTICE.txt what was copied, from which package version

  Install the runtime first (MSYS2 UCRT64 shell):  pacman -S mingw-w64-ucrt-x86_64-libgphoto2
  The folder is gitignored. The bridge picks it up automatically (see bridge/README.md).

.PARAMETER Msys
  MSYS2 UCRT64 prefix. Default C:\msys64\ucrt64.

.PARAMETER Camlibs
  Camlib base names to copy (e.g. ptp2,canon). Default: all.
#>
param(
    [string]$Msys = 'C:\msys64\ucrt64',
    [string[]]$Camlibs = @(),
    [string]$Dest = (Join-Path $PSScriptRoot '..\vendor\gphoto2')
)

$ErrorActionPreference = 'Stop'
$Dest = [IO.Path]::GetFullPath($Dest)
$bin = Join-Path $Msys 'bin'
if (-not (Test-Path (Join-Path $bin 'libgphoto2-6.dll'))) {
    throw "libgphoto2-6.dll not found in $bin. Install it in MSYS2: pacman -S mingw-w64-ucrt-x86_64-libgphoto2"
}

function Get-NewestVersionDir([string]$parent) {
    Get-ChildItem -Directory $parent |
        Where-Object { Get-ChildItem -File -Filter *.dll $_.FullName } |
        Sort-Object { try { [version]$_.Name } catch { [version]'0.0' } } -Descending |
        Select-Object -First 1
}
$camDir = Get-NewestVersionDir (Join-Path $Msys 'lib\libgphoto2')
$ioDir = Get-NewestVersionDir (Join-Path $Msys 'lib\libgphoto2_port')
if (-not $camDir -or -not $ioDir) { throw "camlibs/iolibs not found under $Msys\lib" }

# ---------------------------------------------------------------- PE import table reader

function Get-PeImports([string]$path) {
    $b = [IO.File]::ReadAllBytes($path)
    $pe = [BitConverter]::ToInt32($b, 0x3C)
    if ([BitConverter]::ToUInt32($b, $pe) -ne 0x4550) { throw "$path is not a PE file" }
    $coff = $pe + 4
    $nSections = [BitConverter]::ToUInt16($b, $coff + 2)
    $optSize = [BitConverter]::ToUInt16($b, $coff + 16)
    $opt = $coff + 20
    $magic = [BitConverter]::ToUInt16($b, $opt)
    $ddir = if ($magic -eq 0x20B) { $opt + 112 } else { $opt + 96 }
    $importRva = [BitConverter]::ToUInt32($b, $ddir + 8)
    $sections = @()
    $sec = $opt + $optSize
    for ($i = 0; $i -lt $nSections; $i++) {
        $s = $sec + 40 * $i
        $sections += [pscustomobject]@{
            Va = [BitConverter]::ToUInt32($b, $s + 12)
            Size = [Math]::Max([BitConverter]::ToUInt32($b, $s + 8), [BitConverter]::ToUInt32($b, $s + 16))
            Raw = [BitConverter]::ToUInt32($b, $s + 20)
        }
    }
    function RvaToOff([uint32]$rva) {
        foreach ($s in $sections) { if ($rva -ge $s.Va -and $rva -lt $s.Va + $s.Size) { return [int]($rva - $s.Va + $s.Raw) } }
        return -1
    }
    $names = @()
    if ($importRva -eq 0) { return $names }
    $off = RvaToOff $importRva
    while ($off -ge 0) {
        $nameRva = [BitConverter]::ToUInt32($b, $off + 12)
        if ($nameRva -eq 0) { break }
        $n = RvaToOff $nameRva
        $end = $n
        while ($b[$end] -ne 0) { $end++ }
        $names += [Text.Encoding]::ASCII.GetString($b, $n, $end - $n)
        $off += 20
    }
    return $names
}

# ---------------------------------------------------------------- collect files

$camFiles = Get-ChildItem -File -Filter *.dll $camDir.FullName
if ($Camlibs.Count -gt 0) {
    $want = $Camlibs | ForEach-Object { $_.ToLowerInvariant() }
    $camFiles = $camFiles | Where-Object { $want -contains $_.BaseName.ToLowerInvariant() }
    if (-not $camFiles) { throw "none of the camlibs '$($Camlibs -join ',')' exist in $($camDir.FullName)" }
}
$ioFiles = Get-ChildItem -File -Filter *.dll $ioDir.FullName

# Breadth-first walk of DLL imports, keeping those that live in the MSYS2 bin directory.
$binDlls = @{}
$queue = New-Object System.Collections.Queue
foreach ($f in @((Join-Path $bin 'libgphoto2-6.dll'), (Join-Path $bin 'libgphoto2_port-12.dll')) + $camFiles.FullName + $ioFiles.FullName) {
    $queue.Enqueue($f)
}
$seen = @{}
while ($queue.Count -gt 0) {
    $f = $queue.Dequeue()
    if ($seen.ContainsKey($f.ToLowerInvariant())) { continue }
    $seen[$f.ToLowerInvariant()] = $true
    if ((Split-Path $f -Parent) -ieq $bin) { $binDlls[(Split-Path $f -Leaf)] = $f }
    foreach ($imp in Get-PeImports $f) {
        $candidate = Join-Path $bin $imp
        if (Test-Path $candidate) { $queue.Enqueue($candidate) }
    }
}

# ---------------------------------------------------------------- copy

if (Test-Path $Dest) { Remove-Item -Recurse -Force $Dest }
$outBin = New-Item -ItemType Directory -Force (Join-Path $Dest 'bin')
$outCam = New-Item -ItemType Directory -Force (Join-Path $Dest 'camlibs')
$outIo = New-Item -ItemType Directory -Force (Join-Path $Dest 'iolibs')
$outLic = New-Item -ItemType Directory -Force (Join-Path $Dest 'licenses')

$binDlls.Values | Sort-Object | ForEach-Object { Copy-Item $_ $outBin }
$camFiles | ForEach-Object { Copy-Item $_.FullName $outCam }
$ioFiles | ForEach-Object { Copy-Item $_.FullName $outIo }

# Licenses: find the owning MSYS2 package of each copied DLL with pacman, then copy share/licenses/<name>.
$pacman = Join-Path (Split-Path $Msys -Parent) 'usr\bin\pacman.exe'
$prefix = '/' + (Split-Path $Msys -Leaf)   # e.g. /ucrt64
$packages = [ordered]@{}
$allFiles = @($binDlls.Values) + $camFiles.FullName + $ioFiles.FullName
if (Test-Path $pacman) {
    foreach ($f in $allFiles) {
        $rel = $f.Substring($Msys.Length).Replace('\', '/')
        $owner = & $pacman -Qo "$prefix$rel" 2>$null
        if ($LASTEXITCODE -eq 0 -and $owner -match 'is owned by (\S+) (\S+)') { $packages[$Matches[1]] = $Matches[2] }
    }
} else {
    Write-Warning "pacman not found; copying licenses for a fixed package list"
    foreach ($p in 'libgphoto2', 'libusb', 'libltdl', 'libexif', 'libjpeg-turbo', 'libxml2', 'libiconv', 'gettext-runtime', 'libsystre', 'libtre', 'libwinpthread', 'zlib', 'xz', 'curl') {
        $packages["mingw-w64-ucrt-x86_64-$p"] = '?'
    }
}
$licRoot = Join-Path $Msys 'share\licenses'
foreach ($pkg in $packages.Keys) {
    $short = $pkg -replace '^mingw-w64-[a-z]+-x86_64-', ''
    $src = Join-Path $licRoot $short
    if (Test-Path $src) { Copy-Item -Recurse $src (Join-Path $outLic $short) }
}
# libgphoto2's own COPYING (LGPL-2.1+) from its doc folder, if present.
$gpCopying = Join-Path $Msys 'share\doc\libgphoto2\COPYING'
if (Test-Path $gpCopying) {
    New-Item -ItemType Directory -Force (Join-Path $outLic 'libgphoto2') | Out-Null
    Copy-Item $gpCopying (Join-Path $outLic 'libgphoto2\COPYING')
}

$notice = @"
libgphoto2 runtime for Mrow Animate's camera bridge, copied from MSYS2 ($Msys) by bridge/scripts/vendor-gphoto2.ps1
on $(Get-Date -Format 'yyyy-MM-dd').

libgphoto2 and libgphoto2_port are licensed under the GNU Lesser General Public License v2.1 or later
(licenses/libgphoto2). The bridge loads them dynamically and unmodified; you may replace these DLLs with your own
build. Source code: https://github.com/gphoto/libgphoto2 and the MSYS2 package recipes at
https://github.com/msys2/MINGW-packages. The other libraries keep their own licenses, see licenses/.

camlibs: $($camDir.FullName)
iolibs:  $($ioDir.FullName)

Packages:
$(($packages.GetEnumerator() | ForEach-Object { "  $($_.Key) $($_.Value)" }) -join "`n")

Files:
$((@(Get-ChildItem -Recurse -File $outBin, $outCam, $outIo) | ForEach-Object { '  ' + $_.FullName.Substring($Dest.Length + 1) }) -join "`n")
"@
Set-Content -Encoding utf8 (Join-Path $Dest 'NOTICE.txt') $notice

$size = (Get-ChildItem -Recurse -File $Dest | Measure-Object Length -Sum).Sum
Write-Host ("Vendored libgphoto2 into {0}: {1} bin DLLs, {2} camlibs, {3} iolibs, {4} license folders, {5:N1} MB" -f `
    $Dest, $binDlls.Count, @($camFiles).Count, @($ioFiles).Count, $packages.Count, ($size / 1MB))
