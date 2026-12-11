# Windows smoke test for a built CLI distribution.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/smoke-test.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/smoke-test.ps1 -Dist C:\path\superset-win32-x64
#
# Checks the native packaged CLI, the bundled Node runtime and native addons,
# a real ConPTY spawn, and a headless host-service boot (health + auth-protected
# chat endpoint). All processes it starts are stopped before it exits.

param(
	[string]$Dist = (Join-Path $PSScriptRoot "..\dist\superset-win32-x64")
)

$ErrorActionPreference = "Stop"
$Dist = (Resolve-Path $Dist).Path
$Bin = Join-Path $Dist "bin"
$Lib = Join-Path $Dist "lib"
$Node = Join-Path $Lib "node.exe"
$Cli = Join-Path $Bin "superset.exe"
$HostCmd = Join-Path $Bin "superset-host.cmd"

$hostProcess = $null
$hostDir = $null
$envNames = @(
	"ORGANIZATION_ID", "AUTH_TOKEN", "SUPERSET_API_URL", "RELAY_URL",
	"PORT", "HOST_SERVICE_PORT", "HOST_SERVICE_SECRET", "HOST_DB_PATH",
	"HOST_MIGRATIONS_FOLDER", "SUPERSET_HOME_DIR", "PARADEV_HOME_DIR"
)
$savedEnv = @{}
foreach ($name in $envNames) {
	$savedEnv[$name] = [Environment]::GetEnvironmentVariable($name, "Process")
}

function Fail([string]$Message) {
	Write-Host "[smoke] FAIL - $Message" -ForegroundColor Red
	exit 1
}

function Ok([string]$Message) {
	Write-Host "[smoke] $Message" -ForegroundColor Green
}

function Invoke-Native {
	param([string]$File, [string[]]$Arguments)
	& $File @Arguments
	if ($LASTEXITCODE -ne 0) {
		Fail "$File $($Arguments -join ' ') exited with code $LASTEXITCODE"
	}
}

function Cleanup {
	if ($hostProcess -and -not $hostProcess.HasExited) {
		Stop-Process -Id $hostProcess.Id -Force -ErrorAction SilentlyContinue
		$null = $hostProcess.WaitForExit(10000)
	}
	Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
		Where-Object { $_.CommandLine -and $_.CommandLine.Contains($Dist) -and $_.CommandLine.Contains("pty-daemon") } |
		ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
	if ($hostDir -and (Test-Path $hostDir)) {
		Remove-Item -Recurse -Force $hostDir -ErrorAction SilentlyContinue
	}
	foreach ($name in $envNames) {
		if ($null -eq $savedEnv[$name]) {
			Remove-Item "Env:$name" -ErrorAction SilentlyContinue
		} else {
			Set-Item "Env:$name" $savedEnv[$name]
		}
	}
}

try {
	Write-Host "[smoke] dist=$Dist target=win32-x64"

	if (-not (Test-Path $Cli)) { Fail "missing $Cli" }
	if (-not (Test-Path (Join-Path $Bin "paradev.exe"))) { Fail "missing bin\paradev.exe" }
	if (-not (Test-Path $HostCmd)) { Fail "missing $HostCmd" }
	if (-not (Test-Path $Node)) { Fail "missing $Node" }
	foreach ($file in @("host-service.js", "host-worker.js", "pty-daemon.js")) {
		if (-not (Test-Path (Join-Path $Lib $file))) { Fail "missing lib\$file" }
	}
	if (-not (Test-Path (Join-Path $Dist "share\migrations"))) { Fail "missing share\migrations" }

	Invoke-Native $Cli @("--version")
	& $Cli --help | Select-Object -First 3 | Out-Host
	if ($LASTEXITCODE -ne 0) { Fail "superset --help exited with $LASTEXITCODE" }
	Invoke-Native (Join-Path $Bin "paradev.exe") @("--version")
	Invoke-Native $Node @("--version")

	$env:NODE_PATH = Join-Path $Lib "node_modules"
	$probe = Join-Path $env:TEMP "paradev-smoke-probe.js"
	Set-Content -Path $probe -Encoding ASCII -Value @'
for (const m of ["better-sqlite3", "node-pty", "@parcel/watcher"]) {
  require(m);
  console.log("[smoke]", m, "OK");
}
'@
	Push-Location $env:TEMP
	try {
		Invoke-Native $Node @($probe)
	} finally {
		Pop-Location
	}

	$pty = Join-Path $env:TEMP "paradev-smoke-pty.js"
	Set-Content -Path $pty -Encoding ASCII -Value @'
const pty = require("node-pty");
const term = pty.spawn("cmd.exe", ["/d", "/s", "/c", "echo SPAWN_OK"], {
  name: "xterm", cols: 80, rows: 24, cwd: process.cwd(), env: process.env,
});
let got = "";
term.onData((d) => { got += d; });
term.onExit((e) => {
  if (got.includes("SPAWN_OK") && e.exitCode === 0) { console.log("[smoke] ConPTY spawn OK"); process.exit(0); }
  console.error("[smoke] ConPTY spawn FAIL exit=" + e.exitCode + " got=" + JSON.stringify(got));
  process.exit(1);
});
setTimeout(() => { console.error("[smoke] ConPTY timeout"); process.exit(1); }, 15000);
'@
	Push-Location $env:TEMP
	try {
		Invoke-Native $Node @($pty)
	} finally {
		Pop-Location
	}

	$hostDir = Join-Path $env:TEMP ("paradev-smoke-" + [guid]::NewGuid())
	New-Item -ItemType Directory -Force $hostDir | Out-Null
	$port = & $Node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})"
	$secret = "smoke-test-secret"
	$org = "00000000-0000-4000-8000-0000000000aa"

	$env:ORGANIZATION_ID = $org
	$env:AUTH_TOKEN = "smoke-test-token"
	$env:SUPERSET_API_URL = "http://127.0.0.1:9"
	$env:PORT = "$port"
	$env:HOST_SERVICE_PORT = "$port"
	$env:HOST_SERVICE_SECRET = $secret
	$env:HOST_DB_PATH = Join-Path $hostDir "host.db"
	$env:HOST_MIGRATIONS_FOLDER = Join-Path $Dist "share\migrations"
	$env:SUPERSET_HOME_DIR = Join-Path $hostDir "home"
	$env:PARADEV_HOME_DIR = $env:SUPERSET_HOME_DIR
	Remove-Item "Env:RELAY_URL" -ErrorAction SilentlyContinue

	$out = Join-Path $hostDir "host.out.log"
	$err = Join-Path $hostDir "host.err.log"
	Write-Host "[smoke] booting host-service on port $port"
	$hostProcess = Start-Process -FilePath $Node `
		-ArgumentList "`"$(Join-Path $Lib 'host-service.js')`"" `
		-WorkingDirectory $env:TEMP -PassThru -NoNewWindow `
		-RedirectStandardOutput $out -RedirectStandardError $err

	$healthy = $false
	$deadline = (Get-Date).AddSeconds(90)
	while ((Get-Date) -lt $deadline) {
		if ($hostProcess.HasExited) { break }
		try {
			$res = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "http://127.0.0.1:$port/trpc/health.check"
			if ($res.StatusCode -eq 200) { $healthy = $true; break }
		} catch {}
		Start-Sleep -Milliseconds 500
	}
	if (-not $healthy) {
		Write-Host "----- host stdout -----"
		if (Test-Path $out) { Get-Content $out -Tail 80 | Out-Host }
		Write-Host "----- host stderr -----"
		if (Test-Path $err) { Get-Content $err -Tail 80 | Out-Host }
		Fail "host-service never reached a healthy listening state"
	}
	Ok "host-service health OK"

	$chat = "http://127.0.0.1:$port/chat-v3/trpc/listSessions?input=%7B%7D"
	try {
		$null = Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 $chat
		Fail "chat endpoint answered without a bearer token"
	} catch {
		$status = $_.Exception.Response.StatusCode.value__
		if ($status -ne 401) { Fail "chat endpoint without token returned $status, expected 401" }
	}
	Ok "chat endpoint rejects unauthenticated requests (401)"

	$authed = Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 -Headers @{ Authorization = "Bearer $secret" } $chat
	if ($authed.StatusCode -ne 200) { Fail "authenticated chat endpoint returned $($authed.StatusCode)" }
	Ok "chat.db open OK (authenticated listSessions)"

	Ok "all checks passed"
} finally {
	Cleanup
}
