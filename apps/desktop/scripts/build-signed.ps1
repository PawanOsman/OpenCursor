# Copyright (c) 2026 Pawan Osman <https://github.com/PawanOsman>
#
# This file is part of OpenCursor — AI coding agent chat inside VS Code.
# https://github.com/PawanOsman/OpenCursor
#
# Licensed under the MIT License. See LICENSE file in the project root.

# Builds the signed Windows desktop files (installer, portable exe, portable zip) with the SSL.com eSigner certificate.
# It asks for the SSL.com login and the TOTP secret, keeps them only in this process's environment for the duration of the
# build, and fails the build if any file cannot be signed. See "Code signing (Windows)" in apps/desktop/README.md.
#   powershell -File apps\desktop\scripts\build-signed.ps1 [-ToolPath C:\ssl.com\CodeSignTool-v1.3.3-windows]
param([string]$ToolPath = 'C:\ssl.com\CodeSignTool-v1.3.3-windows')

$ErrorActionPreference = 'Stop'
$desktop = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $ToolPath 'jar'))) { throw "CodeSignTool not found in $ToolPath (expected a jar folder)." }

function Read-Secret([string]$Prompt) {
  $secure = Read-Host $Prompt -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}

$names = 'CODESIGNTOOL_PATH', 'ES_USERNAME', 'ES_PASSWORD', 'ES_TOTP_SECRET', 'ES_CREDENTIAL_ID', 'OPENCURSOR_REQUIRE_SIGNING'
try {
  $env:CODESIGNTOOL_PATH = $ToolPath
  $env:ES_USERNAME = Read-Host 'SSL.com username (as used to log in)'
  $env:ES_PASSWORD = Read-Secret 'SSL.com account password'
  $totp = Read-Secret 'eSigner TOTP secret (press Enter to type the one-time code when SSL.com asks)'
  if ($totp) { $env:ES_TOTP_SECRET = $totp }
  $credential = Read-Host 'Credential ID (press Enter if the account has one certificate)'
  if ($credential) { $env:ES_CREDENTIAL_ID = $credential }
  $env:OPENCURSOR_REQUIRE_SIGNING = '1'

  Push-Location $desktop
  try {
    if (Test-Path release) { Remove-Item release -Recurse -Force }
    pnpm run dist:win --publish never; if ($LASTEXITCODE) { throw 'Installer build failed.' }
    pnpm run dist:portable; if ($LASTEXITCODE) { throw 'Portable exe build failed.' }
    pnpm run package:portable; if ($LASTEXITCODE) { throw 'Portable zip build failed.' }

    Write-Host "`nSignatures:"
    $bad = 0
    foreach ($file in (Get-ChildItem release -Recurse -Include '*-Setup.exe', '*-portable.exe')) {
      $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
      Write-Host ("  {0,-12} {1}  {2}" -f $signature.Status, $file.Name, $signature.SignerCertificate.Subject)
      if ($signature.Status -ne 'Valid') { $bad++ }
    }
    if ($bad) { throw "$bad file(s) are not validly signed." }
    Write-Host "`nDone. Tell Claude the signed build is ready; it will add the Linux packages and the checksums."
  } finally { Pop-Location }
} finally {
  foreach ($name in $names) { Remove-Item "Env:$name" -ErrorAction SilentlyContinue }
}
