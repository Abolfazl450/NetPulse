# Builds NetPulse.exe (a small launcher for the app) in the project root.
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$source = Join-Path $PSScriptRoot 'NetPulseLauncher.cs'
$output = Join-Path $root 'NetPulse.exe'
$icon = Join-Path $root 'assets\icon.ico'

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
    $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
}
if (-not (Test-Path $csc)) { throw 'csc.exe (the .NET Framework compiler) was not found.' }

if (Test-Path $output) { Remove-Item $output -Force }

& $csc /nologo /target:winexe "/out:$output" "/win32icon:$icon" /r:System.Windows.Forms.dll $source
if ($LASTEXITCODE -ne 0) { throw "csc failed with exit code $LASTEXITCODE" }

Write-Host "Built $output"
