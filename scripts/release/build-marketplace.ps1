<#
.SYNOPSIS
Writes the release's marketplace.json, which installs the fyrd plugin from the release's plugin zip.

.DESCRIPTION
Copies the repo's .claude-plugin/marketplace.json and replaces the fyrd plugin's source ("./", the repo itself) with
an archive source: the URL GitHub serves this release's fyrd-plugin-<version>.zip at, and the zip's sha256, which Claude
Code checks before it installs. Every release carries this file under the same name, so

  /plugin marketplace add https://github.com/<repo>/releases/latest/download/marketplace.json

adds a marketplace that always offers the newest release. Run it after build-plugin-zip.ps1, on the zip it built.
Writes `path=` to -OutputFile.

.EXAMPLE
pwsh ./scripts/release/build-marketplace.ps1 -Repo nhuizenga/fyrd -ZipPath out/fyrd-plugin-0.2.73.zip -OutDir out
#>
[CmdletBinding()]
param(
    [string]$Root = (Join-Path $PSScriptRoot '../..'),
    [string]$Repo = $env:GITHUB_REPOSITORY,
    [string]$ZipPath,
    [string]$OutDir = (Join-Path $PSScriptRoot '../../out'),
    [string]$OutputFile = $env:GITHUB_OUTPUT
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'release-common.ps1')

function Invoke-Main {
    $rootPath = (Resolve-Path $Root).Path
    $version = Get-PluginVersion -Path (Join-Path $rootPath '.claude-plugin/plugin.json')
    $tag = Get-ReleaseTag -Version $version
    if (-not $ZipPath -or -not (Test-Path -LiteralPath $ZipPath -PathType Leaf)) { throw "Plugin zip not found: '$ZipPath'" }
    if ((Split-Path -Leaf $ZipPath) -cne (Get-PluginZipName -Version $version)) {
        throw "$ZipPath is not the plugin zip for $version ($(Get-PluginZipName -Version $version))."
    }
    $json = New-ReleaseMarketplace -Template (Join-Path $rootPath '.claude-plugin/marketplace.json') -Repo $Repo -Tag $tag -ZipPath $ZipPath
    New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
    $path = Join-Path (Resolve-Path $OutDir).Path (Get-MarketplaceName)
    [IO.File]::WriteAllText($path, $json + "`n")
    Assert-ReleaseMarketplace -Path $path -Repo $Repo -Tag $tag -ZipPath $ZipPath
    Write-StepOutput -Path $OutputFile -Values @{ path = $path }
}

if ($MyInvocation.InvocationName -ne '.') {
    Invoke-Main
    # Exit 0 explicitly, so no native command's exit code left in $LASTEXITCODE becomes the step's (see Invoke-GhApi in
    # release-common.ps1). An error still throws ($ErrorActionPreference = 'Stop') and fails the step. Dot-sourcing for
    # the tests skips this block, so it never exits the test run.
    exit 0
}
