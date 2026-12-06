<#
.SYNOPSIS
Points the repo's marketplace branch at a release: commits the release's marketplace.json there as
.claude-plugin/marketplace.json.

.DESCRIPTION
Claude Code clones any https URL on github.com as a git repository, so it cannot add a marketplace from a release
asset's URL. It can add one from a branch:

  /plugin marketplace add <repo>@marketplace

The marketplace branch holds only .claude-plugin/marketplace.json, the file build-marketplace.ps1 writes: its one
plugin has an archive source, the release's fyrd-plugin-<version>.zip URL and sha256. Each release commits its copy on
top of the branch (the first one creates the branch with no parent), so updating the marketplace picks up the newest
release. The release workflow runs it after publish-release.ps1, once the zip the file points at is published.

It writes through the GitHub API (git/trees, git/commits, git/refs) and never checks the branch out, so the workflow
needs no git credentials. It updates the ref without force: if the branch moved since it was read, GitHub refuses and
the step fails rather than dropping a commit. When the branch already holds this exact file it commits nothing.
Checks, before writing, that the file points at the zip in -AssetDir by URL and sha256. Needs a GH_TOKEN with
contents: write.

To redo it after a failed run (the release exists, so re-running the workflow stops at its check), download the
release's assets into a folder of their own and run it by hand:

  gh release download v0.2.74 -R nhuizenga/fyrd -D assets
  pwsh ./scripts/release/update-marketplace-branch.ps1 -Repo nhuizenga/fyrd -Tag v0.2.74 -AssetDir assets

.EXAMPLE
pwsh ./scripts/release/update-marketplace-branch.ps1 -Repo nhuizenga/fyrd -Tag v0.2.74 -AssetDir assets
#>
[CmdletBinding()]
param(
    [string]$Repo = $env:GITHUB_REPOSITORY,
    [string]$Tag,
    [string]$AssetDir,
    [string]$Branch = 'marketplace'
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'release-common.ps1')

$script:MarketplacePath = '.claude-plugin/marketplace.json'

# Commits $Content as .claude-plugin/marketplace.json on $Branch. Returns 'created', 'updated' or 'unchanged'.
# $Invoke takes (method, path, body) and returns @{ ExitCode; Output }, as Invoke-GhApiJson does.
function Update-MarketplaceBranch {
    param(
        [Parameter(Mandatory)][string]$Repo,
        [Parameter(Mandatory)][string]$Branch,
        [Parameter(Mandatory)][string]$Content,
        [Parameter(Mandatory)][string]$Message,
        [scriptblock]$Invoke = { param($Method, $Path, $Body) Invoke-GhApiJson -Method $Method -Path $Path -Body $Body }
    )
    if ($Repo -notmatch $script:RepoPattern) { throw "Repo must be owner/name, not '$Repo'." }
    if ($Branch -notmatch '^[A-Za-z0-9._-]+\z') { throw "Branch must be a plain branch name, not '$Branch'." }

    function Read-Answer($r, $what) {
        if ($r.ExitCode -ne 0) { throw "Could not $what in ${Repo} (gh exit $($r.ExitCode)): $($r.Output.Trim())" }
        $r.Output | ConvertFrom-Json
    }

    $head = $null
    $headTree = $null
    $r = & $Invoke 'GET' "repos/$Repo/git/ref/heads/$Branch" $null
    if ($r.ExitCode -ne 0 -and $r.Output -notmatch 'HTTP 404') { Read-Answer $r "read branch $Branch" }
    if ($r.ExitCode -eq 0) {
        $head = [string](($r.Output | ConvertFrom-Json).object.sha)
        if ($head -cnotmatch $script:ShaPattern) { throw "Branch $Branch in $Repo points at '$head', not a commit." }
        $headTree = [string]((Read-Answer (& $Invoke 'GET' "repos/$Repo/git/commits/$head" $null) "read commit $head").tree.sha)
    }

    $tree = [string]((Read-Answer (& $Invoke 'POST' "repos/$Repo/git/trees" @{
                    tree = @(@{ path = $script:MarketplacePath; mode = '100644'; type = 'blob'; content = $Content })
                }) 'create the marketplace tree').sha)
    if ($head -and $tree -eq $headTree) { return 'unchanged' }

    # Assigned as typed arrays, not from an if expression: PowerShell unrolls an if's output, so @() would become $null
    # and @($head) a bare string, and GitHub refuses both ("nil is not an array").
    [string[]]$parents = @()
    if ($head) { [string[]]$parents = @($head) }
    $commit = [string]((Read-Answer (& $Invoke 'POST' "repos/$Repo/git/commits" @{
                    message = $Message; tree = $tree; parents = $parents
                }) 'create the marketplace commit').sha)
    if ($head) {
        Read-Answer (& $Invoke 'PATCH' "repos/$Repo/git/refs/heads/$Branch" @{ sha = $commit; force = $false }) "move branch $Branch" | Out-Null
        return 'updated'
    }
    Read-Answer (& $Invoke 'POST' "repos/$Repo/git/refs" @{ ref = "refs/heads/$Branch"; sha = $commit }) "create branch $Branch" | Out-Null
    'created'
}

function Invoke-Main {
    if ($Tag -cnotmatch $script:TagPattern) { throw "Tag must be vMAJOR.MINOR.PATCH, not '$Tag'." }
    if (-not (Test-Path -LiteralPath $AssetDir -PathType Container)) { throw "Asset folder not found: $AssetDir" }
    $marketplace = Join-Path $AssetDir (Get-MarketplaceName)
    $zip = Join-Path $AssetDir (Get-PluginZipName -Version $Tag.Substring(1))
    foreach ($f in $marketplace, $zip) { if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { throw "Asset not found: $f" } }
    Assert-ReleaseMarketplace -Path $marketplace -Repo $Repo -Tag $Tag -ZipPath $zip
    $state = Update-MarketplaceBranch -Repo $Repo -Branch $Branch -Content (Get-Content -LiteralPath $marketplace -Raw) `
        -Message "Marketplace for $Tag"
    Write-Host "Branch ${Branch}: $state ($Tag)"
}

if ($MyInvocation.InvocationName -ne '.') {
    Invoke-Main
    # Exit 0 explicitly, so no native command's exit code left in $LASTEXITCODE becomes the step's (see Invoke-GhApi in
    # release-common.ps1). An error still throws ($ErrorActionPreference = 'Stop') and fails the step. Dot-sourcing for
    # the tests skips this block, so it never exits the test run.
    exit 0
}
