# Functions the release scripts share; dot-source it. It has no parameters, so it sets nothing in the caller's scope
# beyond these functions and patterns.

# MAJOR.MINOR.PATCH and its tag. [0-9], not \d (which also matches other scripts' digits), and \z, not $ (which also
# matches before a final newline).
$script:VersionPattern = '^[0-9]+\.[0-9]+\.[0-9]+\z'
$script:TagPattern = '^v[0-9]+\.[0-9]+\.[0-9]+\z'
$script:ShaPattern = '^[0-9a-f]{40}\z'
$script:RepoPattern = '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+\z'

function Get-PluginVersion {
    param([Parameter(Mandatory)][string]$Path)
    $json = Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
    $version = [string]$json.version
    if ($version -notmatch $script:VersionPattern) {
        throw "The version in $Path must be MAJOR.MINOR.PATCH, not '$version'."
    }
    $version
}

function Get-ReleaseTag {
    param([Parameter(Mandatory)][string]$Version)
    "v$Version"
}

# The release's two asset file names for a version.
function Get-ToolPackageName {
    param([Parameter(Mandatory)][string]$Version)
    "fyrd.$Version.nupkg"
}

function Get-PluginZipName {
    param([Parameter(Mandatory)][string]$Version)
    "fyrd-plugin-$Version.zip"
}

# The release's marketplace asset. Its name has no version, so the newest release's copy is always at
# https://github.com/<repo>/releases/latest/download/marketplace.json.
function Get-MarketplaceName { 'marketplace.json' }

# Where GitHub serves a release asset.
function Get-ReleaseAssetUrl {
    param([Parameter(Mandatory)][string]$Repo, [Parameter(Mandatory)][string]$Tag, [Parameter(Mandatory)][string]$Name)
    if ($Repo -notmatch $script:RepoPattern) { throw "Repo must be owner/name, not '$Repo'." }
    if ($Tag -cnotmatch $script:TagPattern) { throw "Tag must be vMAJOR.MINOR.PATCH, not '$Tag'." }
    "https://github.com/$Repo/releases/download/$Tag/$Name"
}

function Get-FileSha256 {
    param([Parameter(Mandatory)][string]$Path)
    (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

# The release's marketplace.json: the repo's own .claude-plugin/marketplace.json with each plugin's source replaced by
# an archive source, the plugin zip this release publishes and its sha256. Returns the JSON text.
function New-ReleaseMarketplace {
    param(
        [Parameter(Mandatory)][string]$Template,
        [Parameter(Mandatory)][string]$Repo,
        [Parameter(Mandatory)][string]$Tag,
        [Parameter(Mandatory)][string]$ZipPath
    )
    if ($Tag -cnotmatch $script:TagPattern) { throw "Tag must be vMAJOR.MINOR.PATCH, not '$Tag'." }
    $marketplace = Get-Content -LiteralPath $Template -Raw | ConvertFrom-Json
    $plugins = @($marketplace.plugins)
    if ($plugins.Count -ne 1 -or $plugins[0].name -ne 'fyrd') {
        throw "$Template must list exactly one plugin, fyrd; the release has one plugin zip."
    }
    $url = Get-ReleaseAssetUrl -Repo $Repo -Tag $Tag -Name (Get-PluginZipName -Version $Tag.Substring(1))
    $plugins[0].source = [ordered]@{ source = 'archive'; url = $url; sha256 = (Get-FileSha256 -Path $ZipPath) }
    $marketplace | ConvertTo-Json -Depth 10
}

# Throws unless the marketplace.json at $Path points its one plugin, fyrd, at this release's plugin zip ($ZipPath) by
# URL and sha256.
function Assert-ReleaseMarketplace {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$Repo,
        [Parameter(Mandatory)][string]$Tag,
        [Parameter(Mandatory)][string]$ZipPath
    )
    try { $marketplace = Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json }
    catch { throw "$Path is not valid JSON: $($_.Exception.Message)" }
    $plugins = @($marketplace.plugins)
    if ($plugins.Count -ne 1 -or $plugins[0].name -ne 'fyrd') { throw "$Path must list exactly one plugin, fyrd." }
    $source = $plugins[0].source
    $url = Get-ReleaseAssetUrl -Repo $Repo -Tag $Tag -Name (Get-PluginZipName -Version $Tag.Substring(1))
    $sha256 = Get-FileSha256 -Path $ZipPath
    if ($source.source -ne 'archive' -or $source.url -cne $url -or $source.sha256 -cne $sha256) {
        throw "$Path must point fyrd at the archive $url with sha256 $sha256, not $($source | ConvertTo-Json -Compress)."
    }
}

function Write-StepOutput {
    param([string]$Path, [Parameter(Mandatory)][hashtable]$Values)
    foreach ($key in $Values.Keys | Sort-Object) {
        $line = "$key=$($Values[$key])"
        Write-Host $line
        if ($Path) { Add-Content -LiteralPath $Path -Value $line }
    }
}

# Runs `gh api <path>` (a GET) and returns its exit code and combined output; tests pass their own instead.
# Callers handle a non-zero exit themselves (a 404 is an expected answer), so this resets $LASTEXITCODE to 0: gh's
# exit code would otherwise outlive the call, and the wrapper GitHub Actions puts around a `shell: pwsh` step ends with
# `if ((Test-Path -LiteralPath variable:\LASTEXITCODE)) { exit $LASTEXITCODE }`, which failed the step on a 404 after
# the script had already written its answer.
function Invoke-GhApi {
    param([Parameter(Mandatory)][string]$Path)
    $output = & gh api $Path 2>&1 | Out-String
    $code = $LASTEXITCODE
    $global:LASTEXITCODE = 0
    [pscustomobject]@{ ExitCode = $code; Output = $output }
}

# Runs `gh api -X <method> <path>`, sending $Body (when given) as its JSON input, and returns its exit code and combined
# output like Invoke-GhApi, which it resets $LASTEXITCODE for in the same way.
function Invoke-GhApiJson {
    param([Parameter(Mandatory)][string]$Method, [Parameter(Mandatory)][string]$Path, [object]$Body)
    if ($null -eq $Body) { $output = & gh api -X $Method $Path 2>&1 | Out-String }
    else { $output = ConvertTo-Json -InputObject $Body -Depth 10 -Compress | & gh api -X $Method $Path --input - 2>&1 | Out-String }
    $code = $LASTEXITCODE
    $global:LASTEXITCODE = 0
    [pscustomobject]@{ ExitCode = $code; Output = $output }
}

# Runs a command in a folder and throws when it exits non-zero.
function Invoke-Checked {
    param([string]$Dir, [string]$Command, [string[]]$Arguments)
    Push-Location $Dir
    try {
        & $Command @Arguments
        if ($LASTEXITCODE -ne 0) { throw "$Command $($Arguments -join ' ') failed with exit code $LASTEXITCODE" }
    }
    finally { Pop-Location }
}
