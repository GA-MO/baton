#Requires -Version 5.1
# One script block, so that through iex none of its settings, variables or functions stay behind in
# the person's PowerShell window.
& {
Set-StrictMode -Version Latest
$Step = ''
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$CliUrl = if ($env:BATON_CLI_URL) { $env:BATON_CLI_URL } else { 'https://github.com/GA-MO/baton/releases/latest/download/baton-cli.tar.gz' }
$NodeDist = if ($env:BATON_NODE_DIST) { $env:BATON_NODE_DIST } else { 'https://nodejs.org/dist' }
$ChromeCandidates = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA) | Where-Object { $_ } | ForEach-Object { Join-Path $_ 'Google\Chrome\Application\chrome.exe' }
$ChromeApp = if ($env:BATON_CHROME_APP) { $env:BATON_CHROME_APP } else { $ChromeCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1 }
$Dir = Join-Path $HOME '.local\share\baton'
$UpdaterPub = 'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkgQTA0MzI3M0I3NTNENjAwQQpSV1FLWUQxMU95ZERvQzJGdkI1VXhaSlQwK0xJdWtCSjZ2NUcxeWRBSG4rRlhVL2hMeDJSTHE2Lwo='
# The Windows tar (bsdtar) reads .tar.gz and .zip; a GNU tar earlier on PATH would read C: as a host.
$Tar = Join-Path $env:SystemRoot 'System32\tar.exe'

$Verify = @'
const { createHash, createPublicKey, verify } = require("node:crypto");
const fs = require("node:fs");
const [file, sigFile, version, pub] = process.argv.slice(2);
const lines = (text) => Buffer.from(text.trim(), "base64").toString("utf8").split("\n");
const refuse = (why) => (console.log(why), process.exit(1));
let sig;
try {
  sig = lines(fs.readFileSync(sigFile, "utf8"));
} catch {
  refuse("there is no signature file");
}
const pk = Buffer.from(lines(pub)[1] ?? "", "base64");
const bin = Buffer.from(sig[1] ?? "", "base64");
const global = Buffer.from(sig[3] ?? "", "base64");
if (pk.length !== 42 || bin.length !== 74 || global.length !== 64 || !sig[2]?.startsWith("trusted comment: ") || bin.subarray(0, 2).toString() !== "ED") refuse("the signature is not a minisign signature");
if (!bin.subarray(2, 10).equals(pk.subarray(2, 10))) refuse("it is signed with another key");
const key = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pk.subarray(10)]), format: "der", type: "spki" });
const signature = bin.subarray(10);
const trusted = sig[2].slice("trusted comment: ".length);
if (!verify(null, createHash("blake2b512").update(fs.readFileSync(file)).digest(), key, signature)) refuse("the signature does not match the file");
if (!verify(null, Buffer.concat([signature, Buffer.from(trusted)]), key, global)) refuse("the signature's trusted comment was changed");
const fields = trusted.split("\t");
if (!fields.includes("file:baton-cli.tar.gz") || !fields.includes(`version:${version}`)) refuse(`it is signed as ${trusted}, not baton-cli.tar.gz ${version}`);
'@
$Work = Join-Path ([System.IO.Path]::GetTempPath()) 'baton-install'

function Say($Text) { Write-Host "==> $Text" }

# .NET, not Get-FileHash: a Windows PowerShell started from PowerShell 7 inherits a module path that
# leaves Get-FileHash out.
function Get-Sha256($File) {
  $digest = [System.Security.Cryptography.SHA256]::Create()
  $stream = [System.IO.File]::OpenRead($File)
  try { ([BitConverter]::ToString($digest.ComputeHash($stream)) -replace '-', '').ToLower() }
  finally { $stream.Dispose(); $digest.Dispose() }
}

# A throw, not exit: run through iex, exit would close the person's PowerShell window.
function Fail($Text) {
  Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue
  throw "baton install: $Step failed.`n$Text"
}

function Get-File($From, $To) {
  if ($From -match '^https?://') {
    Invoke-WebRequest -UseBasicParsing -Uri $From -OutFile $To
  }
  else {
    $local = if ($From -match '^file:') { ([Uri]$From).LocalPath } else { $From }
    Copy-Item -LiteralPath $local -Destination $To -Force
  }
}

function Install-Baton {
  $Step = 'Step 1 (check this PC)'
  Say 'Checking this PC'
  $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  if ($arch -ne 'AMD64') { Fail 'baton needs 64-bit Windows on an Intel or AMD processor.' }
  if (-not (Test-Path -LiteralPath $Tar)) { Fail "Windows has no $Tar; baton needs Windows 10 version 1803 or later." }
  if (-not $ChromeApp -or -not (Test-Path -LiteralPath $ChromeApp)) { Fail 'Google Chrome is not installed. Install it from https://www.google.com/chrome/ and run this again.' }

  $Step = 'Step 2 (download baton-cli.tar.gz)'
  Say "Downloading $CliUrl"
  try {
    Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force -Path (Join-Path $Work 'unpack'), (Join-Path $Work 'node') | Out-Null
  }
  catch { Fail "Could not create $Work. Remove it and run this again." }
  try { Get-File $CliUrl (Join-Path $Work 'baton-cli.tar.gz') } catch { Fail "Could not download $CliUrl. Check your internet connection and run this again." }
  try { Get-File "$CliUrl.sig" (Join-Path $Work 'baton-cli.tar.gz.sig') } catch { Fail "Could not download $CliUrl.sig, the signature that shows the download is Baton's. Check your internet connection and run this again." }

  $Step = 'Step 3 (unpack baton-cli.tar.gz)'
  & $Tar -xzf (Join-Path $Work 'baton-cli.tar.gz') -C (Join-Path $Work 'unpack')
  $package = Join-Path $Work 'unpack\baton\package.json'
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $Work 'unpack\baton\src\install-archive.js'))) { Fail 'The download would not unpack; it may be incomplete. Run this again.' }
  $manifest = Get-Content -LiteralPath $package -Raw | ConvertFrom-Json
  $field = { param($Object, $Name) if ($Object -and $Object.PSObject.Properties[$Name]) { [string]$Object.$Name } else { '' } }
  $runtime = if ($manifest.PSObject.Properties['nodeRuntime']) { $manifest.nodeRuntime } else { $null }
  $version = & $field $manifest 'version'
  $nodeVersion = & $field $runtime 'version'
  $nodeSha = & $field $runtime 'windowsSha256'
  if ($version -notmatch '^\d+\.\d+\.\d+$' -or $nodeVersion -notmatch '^\d+\.\d+\.\d+$' -or $nodeSha -notmatch '^[0-9a-f]{64}$') {
    Fail 'The downloaded baton does not say its version and the Node.js it runs on for Windows. Run this again.'
  }

  $Step = "Step 4 (download Node.js $nodeVersion)"
  $nodeArchive = "node-v$nodeVersion-win-x64.zip"
  $node = Join-Path $Dir "node\$nodeVersion\node.exe"
  if (Test-Path -LiteralPath $node) {
    Say "Node.js $nodeVersion is already in $Dir"
  }
  else {
    Say "Downloading Node.js $nodeVersion from $NodeDist"
    try {
      Get-File "$NodeDist/v$nodeVersion/$nodeArchive" (Join-Path $Work $nodeArchive)
      Get-File "$NodeDist/v$nodeVersion/SHASUMS256.txt" (Join-Path $Work 'SHASUMS256.txt')
    }
    catch { Fail "Could not download Node.js $nodeVersion from $NodeDist. Check your internet connection and run this again." }
    $actual = Get-Sha256 (Join-Path $Work $nodeArchive)
    $listedLine = Get-Content -LiteralPath (Join-Path $Work 'SHASUMS256.txt') | Where-Object { $_ -match "  $([regex]::Escape($nodeArchive))$" } | Select-Object -First 1
    $listed = if ($listedLine) { ($listedLine -split '\s+')[0] } else { '' }
    if ($actual -ne $nodeSha -or $actual -ne $listed) {
      $shown = if ($listed) { $listed } else { 'nothing' }
      Fail "The Node.js download does not match its SHA-256 (baton pins $nodeSha, nodejs.org lists $shown, the file is $actual). Nothing was installed. Run this again."
    }
    & $Tar -xf (Join-Path $Work $nodeArchive) -C (Join-Path $Work 'node') --strip-components 1 "$($nodeArchive -replace '\.zip$', '')/node.exe"
    $node = Join-Path $Work 'node\node.exe'
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $node)) { Fail 'The Node.js download would not unpack or run. Run this again.' }
    & $node --version | Out-Null
    if ($LASTEXITCODE -ne 0) { Fail 'The Node.js download would not unpack or run. Run this again.' }
  }

  $Step = 'Step 5 (check the signature of baton-cli.tar.gz)'
  $verifier = Join-Path $Work 'verify.cjs'
  [System.IO.File]::WriteAllText($verifier, $Verify)
  $why = & $node $verifier (Join-Path $Work 'baton-cli.tar.gz') (Join-Path $Work 'baton-cli.tar.gz.sig') $version $UpdaterPub
  if ($LASTEXITCODE -ne 0) {
    $shown = if ($why) { $why } else { 'the check did not run' }
    Fail "baton-cli.tar.gz isn't signed with Baton's release key, so it may be damaged or not from Baton ($shown). Nothing was installed."
  }

  $Step = "Step 6 (copy baton to $Dir)"
  $result = & $node (Join-Path $Work 'unpack\baton\src\install-archive.js') $Dir (Join-Path $Work 'baton-cli.tar.gz') (Join-Path $Work $nodeArchive) (Join-Path $Work 'SHASUMS256.txt')
  if ($LASTEXITCODE -ne 0) { Fail "Could not install baton in $Dir. Its message is above." }
  if ($result -eq 'installed') { Say "Installed baton $version in $Dir" } else { Say "baton $version is already in $Dir" }
  Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue

  $Step = 'Step 7 (set up and check baton)'
  Write-Host ''
  Write-Host "baton $version is installed in $Dir."
  $updates = Join-Path $Dir 'updates.json'
  if (-not (Test-Path -LiteralPath $updates) -or (Get-Content -LiteralPath $updates -Raw) -match '"automatic":true') {
    Write-Host 'baton checks GitHub for a newer version once a day when you use it; run baton update to install it.'
  }
  else {
    Write-Host 'Automatic update checks are off; run baton update to look for a newer version.'
  }
  Say 'baton doctor --fix'
  & (Join-Path $Dir 'current\node\node.exe') (Join-Path $Dir 'current\bin\baton.js') doctor --fix
  switch ($LASTEXITCODE) {
    0 { }
    1 { Write-Host 'baton is installed; run baton doctor again once you have done what it says above.' }
    default { Fail 'baton doctor did not run. Its output is above.' }
  }
}

Install-Baton
}
