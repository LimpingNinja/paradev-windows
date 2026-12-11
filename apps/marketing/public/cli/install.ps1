# Paradev CLI installer for Windows
#
# Usage (PowerShell):
#   irm https://paradev.com/cli/install.ps1 | iex
#
# Installs the Paradev CLI and host-service to $env:USERPROFILE\superset
# (or $env:SUPERSET_HOME) and adds its bin directory to the user PATH.

$ErrorActionPreference = "Stop"

$Repo = "paradevai/paradev"
$InstallDir = if ($env:SUPERSET_HOME) { $env:SUPERSET_HOME } else { Join-Path $env:USERPROFILE "superset" }
$Tag = if ($env:SUPERSET_VERSION) { $env:SUPERSET_VERSION } else { "latest" }

function Write-Info($Message) { Write-Host "==> $Message" -ForegroundColor Green }
function Write-Warn($Message) { Write-Host "warning: $Message" -ForegroundColor Yellow }
function Fail($Message) { Write-Host "error: $Message" -ForegroundColor Red; exit 1 }

$arch = switch ($env:PROCESSOR_ARCHITECTURE) {
	"AMD64" { "x64" }
	"ARM64" { "arm64" }
	default { Fail "Unsupported Windows architecture: $env:PROCESSOR_ARCHITECTURE" }
}
if ($arch -ne "x64") {
	Fail "The Paradev CLI ships for Windows x64 only (got $arch)."
}
$Target = "win32-$arch"
$Tarball = "superset-$Target.tar.gz"

$LatestUrl = "https://github.com/$Repo/releases/download/cli-latest/$Tarball"
$Url = if ($Tag -eq "latest") {
	$LatestUrl
} else {
	"https://github.com/$Repo/releases/download/$Tag/$Tarball"
}

if (-not (Get-Command tar.exe -ErrorAction SilentlyContinue)) {
	Fail "tar.exe is required (it ships with Windows 10 1803 and later)."
}

Write-Host "Installing Paradev CLI" -ForegroundColor White
Write-Info "Platform: $Target"

$temp = Join-Path $env:TEMP ("superset-install-" + [guid]::NewGuid().ToString("N") + ".tar.gz")
Write-Info "Downloading $Url"
try {
	if (Get-Command curl.exe -ErrorAction SilentlyContinue) {
		& curl.exe -fsSL -o $temp $Url
		if ($LASTEXITCODE -ne 0) { throw "curl exited with $LASTEXITCODE" }
	} else {
		Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $temp
	}
} catch {
	Remove-Item -Force $temp -ErrorAction SilentlyContinue
	if ($Url -ne $LatestUrl) {
		Write-Warn "No CLI release $Tag for $Target. Installing the latest release."
		& curl.exe -fsSL -o $temp $LatestUrl
		if ($LASTEXITCODE -ne 0) { Fail "Failed to download $LatestUrl" }
	} else {
		Fail "Failed to download $Url"
	}
}

try {
	Write-Info "Extracting to $InstallDir"
	New-Item -ItemType Directory -Force $InstallDir | Out-Null
	& tar.exe -xzf $temp -C $InstallDir
	if ($LASTEXITCODE -ne 0) { Fail "tar exited with $LASTEXITCODE" }
} finally {
	Remove-Item -Force $temp -ErrorAction SilentlyContinue
}

foreach ($bin in @("superset.exe", "superset-host.cmd")) {
	$path = Join-Path $InstallDir "bin\$bin"
	if (-not (Test-Path $path)) { Fail "Expected file not found: $path" }
}

$binDir = Join-Path $InstallDir "bin"
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
$entries = @($userPath -split ";" | Where-Object { $_ })
if ($entries -notcontains $binDir) {
	Write-Info "Adding $binDir to the user PATH"
	$newPath = (@($entries) + $binDir) -join ";"
	[Environment]::SetEnvironmentVariable("Path", $newPath, "User")
} else {
	Write-Info "$binDir is already in the user PATH"
}
$env:Path = "$binDir;$env:Path"

Write-Host ""
Write-Host "Installed!" -ForegroundColor Green
Write-Host "Open a new terminal (or run: refreshenv), then run: paradev auth login"
Write-Host "superset still works as an alias for paradev."
