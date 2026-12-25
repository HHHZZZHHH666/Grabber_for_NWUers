[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Executable
)

$ErrorActionPreference = 'Stop'
$target = (Resolve-Path -LiteralPath $Executable).ProviderPath
$fileName = [IO.Path]::GetFileName($target)
if ($fileName -ne 'Grabber_for_NWUers.exe' -and $fileName -notlike 'Grabber_for_NWUers-Windows-x64-*-Portable.exe') {
    throw 'Use the installed Grabber_for_NWUers.exe or the Portable executable, not Setup.'
}
$scriptFile = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'accept-windows.cjs')).ProviderPath
$report = Join-Path ([IO.Path]::GetTempPath()) ("Grabber-acceptance-{0}.json" -f [guid]::NewGuid())
$identity = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
$start = [Diagnostics.ProcessStartInfo]::new()
$start.FileName = $target
$start.UseShellExecute = $false
$start.Arguments = '"' + $scriptFile + '"'
$start.WorkingDirectory = [IO.Path]::GetTempPath()
$childEnv = $start.EnvironmentVariables
$childEnv['ELECTRON_RUN_AS_NODE'] = '1'
$childEnv['GRABBER_ACCEPT_REPORT'] = $report
$childEnv['GRABBER_ACCEPT_EXE'] = $target
$childEnv['GRABBER_ACCEPT_ELEVATED'] = [string]$identity.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$childEnv['GRABBER_ACCEPT_NODE'] = [string][bool](Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue)
$childEnv['PATH'] = "$env:SystemRoot\System32;$env:SystemRoot;$env:SystemRoot\System32\WindowsPowerShell\v1.0"
foreach ($key in 'NODE_PATH','NODE_OPTIONS','VITE_DEV_SERVER_URL','GRABBER_CORE_DIR','ELECTRON_OVERRIDE_DIST_PATH','PLAYWRIGHT_BROWSERS_PATH') {
    $childEnv.Remove($key)
}
$process = [Diagnostics.Process]::Start($start)
try {
    if (-not $process.WaitForExit(150000)) {
        throw 'Acceptance timed out. Check the test window and close it if still open.'
    }
    if (-not (Test-Path -LiteralPath $report -PathType Leaf)) {
        throw "No acceptance report produced. Exit code $($process.ExitCode)."
    }
    Write-Output "Report: $report"
    $result = Get-Content -LiteralPath $report -Encoding UTF8 -Raw
    Write-Output $result
    if ($process.ExitCode -ne 0 -or ($result | ConvertFrom-Json).passed -ne $true) {
        throw 'Windows offline acceptance failed.'
    }
} finally {
    $process.Dispose()
}
