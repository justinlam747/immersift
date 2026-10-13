param([int]$Port = 8767)
$ErrorActionPreference = 'Stop'
$workspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$interpreter = Join-Path $workspace 'data/perception/venv/Scripts/python.exe'
if (-not (Test-Path -LiteralPath $interpreter)) { throw 'Run perception/setup.ps1 first to install the isolated SAM runtime.' }
& $interpreter (Join-Path $PSScriptRoot 'worker.py') --port $Port
exit $LASTEXITCODE
