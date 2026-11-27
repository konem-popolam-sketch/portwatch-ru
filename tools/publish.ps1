# Publishes this folder to GitHub and turns on GitHub Pages, so the Russian site keeps updating
# while the PC is off. Run once, after `gh auth login` has succeeded.
#
#   powershell -ExecutionPolicy Bypass -File tools\publish.ps1 [-Name portwatch-ru]
#
# Creates the repository (if missing), pushes main, enables Pages with the GitHub Actions source and
# starts the first sync run. Native tools write to stderr often, so this script never sets
# ErrorActionPreference=Stop; it checks exit codes instead.
param(
  [string]$Name = 'portwatch-ru'
)

$root = Split-Path -Parent $PSScriptRoot
$gh = (Get-Command gh -ErrorAction SilentlyContinue).Source
if (-not $gh) { $gh = 'C:\Program Files\GitHub CLI\gh.exe' }
if (-not (Test-Path $gh)) { throw 'GitHub CLI not found. Install it with: winget install --id GitHub.cli -e' }

Push-Location $root
try {
  & $gh auth status 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Not signed in to GitHub. Run: gh auth login' }

  $user = (& $gh api user --jq .login 2>$null | Out-String).Trim()
  Write-Host "GitHub account: $user"
  $full = "$user/$Name"

  & $gh api "repos/$full" --silent 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) {
    Write-Host "Creating $full (public)..."
    & $gh repo create $full --public --disable-wiki --description 'PortWatch VI: Russian translation of the GTA VI PC port tracker' 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Could not create $full" }
  } else {
    Write-Host "Repository $full already exists."
  }

  & git remote remove origin 2>&1 | Out-Null
  & git remote add origin "https://github.com/$full.git"
  & git push -u origin main 2>&1 | Select-Object -Last 3
  if ($LASTEXITCODE -ne 0) { throw 'git push failed' }

  Write-Host 'Enabling GitHub Pages (source: GitHub Actions)...'
  & $gh api -X POST "repos/$full/pages" -f 'build_type=workflow' 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) {
    & $gh api -X PUT "repos/$full/pages" -f 'build_type=workflow' 2>&1 | Out-Null
  }

  Write-Host 'Starting the first sync run...'
  & $gh workflow run sync-ru.yml --repo $full 2>&1 | Out-Null
  Start-Sleep -Seconds 6
  & $gh run list --repo $full --limit 3 2>&1
  Write-Host ''
  Write-Host "Site (after the first deploy, ~1-2 min): https://$user.github.io/$Name/"
} finally {
  Pop-Location
}
