# Development

Run the dev server without env validation or auth:

```bash
SKIP_ENV_VALIDATION=1 bun run dev
```

This skips environment variable validation and the sign-in screen. Desktop chat also falls back to local-only session bootstrap in this mode, so you can test chat/streaming without the cloud API as long as you have local model credentials configured.

# Release

When building for release, make sure `node-pty` is built for the correct architecture with `bun run install:deps`, then run `bun run release`.

# Linux (AppImage) local build

From `apps/desktop`:

```bash
bun run clean:dev
bun run compile:app
bun run package -- --publish never --config electron-builder.ts
```

Expected outputs in `apps/desktop/release/`:

- `*.AppImage`
- `*-linux.yml` (Linux auto-update manifest)

# Linux auto-update verification (local)

From `apps/desktop` after packaging:

```bash
ls -la release/*.AppImage
ls -la release/*-linux.yml
```

If both files exist, packaging produced the Linux artifact + updater metadata that `electron-updater` expects.

# Windows x64 local build

Use Git for Windows, Bun (see `.bun-version`), Node.js, Python, and Visual Studio
Build Tools with the **Desktop development with C++** workload. The C++ tools
build native addons for the pinned Electron version; the resulting installer
does not need them at runtime. The manual CI equivalent is
`.github/workflows/build-windows.yml`.

From the repository root in PowerShell:

```powershell
bun install --frozen --ignore-scripts
$env:SAZABI_OTLP_URL_HOST_SERVICE = "https://otlp.intake.sazabi.invalid"
$env:CSC_IDENTITY_AUTO_DISCOVERY = "false"
$env:TARGET_ARCH = "x64"
Set-Location apps/desktop
bun run install:electron
bun run install:deps
bun run generate:icons
bun run compile:app
bun run package -- --win nsis --x64 --publish never
```

`DESKTOP_DIST_DIR` is unset by default: electron-vite and electron-builder both
use `apps/desktop/dist` (from `main` in `package.json`), and the installer still
goes to `apps/desktop/release`. Set it only to isolate a packaging run from a
dev server, and set it for both `compile:app` and `package`; `bun run clean`
does not remove a custom directory.

`pdev` is not shipped for win32, so do not set `PDEV_BUNDLE_REQUIRED` on Windows.
The unsigned desktop installer is in `apps/desktop/release/`; the build
workflow uploads it but does not install or launch it, so NSIS
install/launch verification is not covered by that workflow. To build the
standalone bridge from the repository root, run
`bun run --cwd packages/cli build:dist --target=win32-x64`; the tarball is
`packages/cli/dist/superset-win32-x64.tar.gz`. Build the bridge before
`install:deps` when you need both: `install:deps` rebuilds `node-pty` for
Electron's ABI, while the bridge runs on the bundled Node runtime.

To smoke-test the bridge, extract the tarball outside the source tree and pass
the extracted directory to the script (the Windows workflow does the same):

```powershell
$dist = Join-Path $env:TEMP "bridge-smoke"
New-Item -ItemType Directory -Force $dist | Out-Null
tar -xzf packages/cli/dist/superset-win32-x64.tar.gz -C $dist
pwsh -NoProfile -File packages/cli/scripts/smoke-test.ps1 -Dist $dist
```

## Isolated profile for runtime and test smoke

Native Windows resolves the home directory from `USERPROFILE`, while Bun and Git
prefer `HOME`. Before you run the packaged app, the installer, or a test suite
that may touch the user profile, point all of these at one disposable directory:

```powershell
$profile = Join-Path $env:TEMP "paradev-profile"
New-Item -ItemType Directory -Force -Path `
  $profile, "$profile/AppData/Roaming", "$profile/AppData/Local", "$profile/superset" |
  Out-Null
$env:HOME = $profile
$env:USERPROFILE = $profile
$env:APPDATA = "$profile/AppData/Roaming"
$env:LOCALAPPDATA = "$profile/AppData/Local"
$env:SUPERSET_HOME_DIR = "$profile/superset"
```

The desktop includes its own local host process; install the standalone bridge
separately on a Windows machine you want to run without the desktop.
