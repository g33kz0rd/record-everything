$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
node (Join-Path $PSScriptRoot "build.js")
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
