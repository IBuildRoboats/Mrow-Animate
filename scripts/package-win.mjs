// Builds a Windows installer + portable exe into release/.
//  1. camera bridge: self-contained .NET publish -> build/bridge (no .NET needed on the target PC)
//  2. libgphoto2 runtime: bridge/vendor/gphoto2 -> build/bridge/gphoto2 (run bridge/scripts/vendor-gphoto2.ps1 first if missing)
//  3. electron-vite build, 4. electron-builder
import { execSync } from 'node:child_process'
import { cpSync, existsSync, rmSync } from 'node:fs'

const run = (cmd) => execSync(cmd, { stdio: 'inherit' })

rmSync('build/bridge', { recursive: true, force: true })
run('dotnet publish bridge/MrowBridge/MrowBridge.csproj -c Release -r win-x64 --self-contained true -p:DebugType=none -o build/bridge -nologo')
if (!existsSync('bridge/vendor/gphoto2/bin')) {
  console.warn('bridge/vendor/gphoto2 missing: running the vendoring script (needs MSYS2 libgphoto2)')
  run('powershell -ExecutionPolicy Bypass -File bridge/scripts/vendor-gphoto2.ps1')
}
cpSync('bridge/vendor/gphoto2', 'build/bridge/gphoto2', { recursive: true })
run('npx electron-vite build')
run('npx electron-builder --win --publish never')
