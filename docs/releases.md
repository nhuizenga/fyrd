# Releases

Each plugin version is published as a GitHub Release, tagged and titled `v<version>` after the `version` in
`.claude-plugin/plugin.json` (version 0.2.58 is release `v0.2.58`). Versions before 0.2.58 have no release. A release has three assets (releases before 0.2.73 have only the first two):

| Asset | What it is |
| --- | --- |
| `fyrd.<version>.nupkg` | The Fyrd console as a dotnet tool: the Fyrd.Server backend with the built React console, the skills and the session-skills guide. Its command is `fyrd`. |
| `fyrd-plugin-<version>.zip` | The Claude Code plugin's files, at the zip's root (see [What the plugin zip holds](#what-the-plugin-zip-holds)). |
| `marketplace.json` | A Claude Code marketplace that installs the plugin from this release's zip (see [Install the plugin from releases](#install-the-plugin-from-releases)). |

## When a release is made

`.github/workflows/release.yml` runs on every push to `main`. It reads the plugin version and asks GitHub whether a
release with that tag exists. If one does, it stops there. If not, it runs every test suite
(`scripts/release/invoke-all-tests.ps1`: the .NET tests, the node script tests, the console's `tsc -b` and vitest
tests, and the Pester tests), builds the assets and creates the release on the pushed commit, with notes GitHub
generates from the merged pull requests. A failing test stops the run before anything is built or published. So a release is made when a pull request
that bumps the version merges (the version is bumped once per pull request into `main`, see `CLAUDE.md`), and a push
that does not bump it releases nothing. If the check cannot tell (any answer but found or 404), the run fails instead
of guessing. The scripts reset the exit code an expected `gh` failure (such as that 404) leaves behind and end with
`exit 0`, because the wrapper Actions puts around a `shell: pwsh` step exits with the last native command's exit code;
the Pester tests run the `check` and `publish` steps' `run` lines inside a copy of that wrapper, with a stub `gh`.

Runs share one `release` concurrency group and wait rather than cancel, but GitHub keeps only the newest waiting run:
if two version bumps land on `main` while a release is running, the first bump's run is dropped and that version gets
no release (the next one does).

To re-run a release whose run failed, start the workflow by hand on `main` (Actions › Release › Run workflow). It does
nothing when the release exists. If a failed run left a draft release behind, delete the draft first.

The workflow has no secrets: it uses the run's own `GITHUB_TOKEN`. It has three jobs:

| Job | Token | Runs |
| --- | --- | --- |
| `check` | `contents: read` | `plugin-version.ps1` and `release-exists.ps1` |
| `build` | `contents: read` | the tests, `build-tool-package.ps1`, `build-plugin-zip.ps1` and `build-marketplace.ps1`, then uploads the three assets as the `release-assets` artifact |
| `publish` | `contents: write` | downloads `release-assets`, runs `publish-release.ps1`, then `update-marketplace-branch.ps1` |

Everything that runs code from npm, NuGet or PSGallery (`npm ci`, the restore in `dotnet pack` and `dotnet test`,
installing Pester) is in `build`, which cannot write to the repository. `publish` runs only `gh` and the release
scripts, and refuses an artifact that holds anything but the three assets for the version, or whose `marketplace.json` does not point at the zip beside it by URL and sha256. Actions are pinned by
commit SHA, and the tests pin Pester 6.2.0.

`publish-release.ps1` reads the tag before it creates the release. If `v<version>` already exists on another commit
(an annotated tag is followed to its commit), it stops without publishing, because `gh release create` would otherwise
attach the release to that commit and ignore the pushed one. Move or delete the tag, or bump the version, and re-run.
A tag already on the pushed commit is used as it is.

## Install the console tool from a release

Installing the tool needs the .NET 10 SDK, and running it the .NET 10 runtime. Download `fyrd.<version>.nupkg` from the
release into a folder of its own, then:

```
dotnet tool install --global fyrd --version <version> --source <folder>
```

`--source` replaces every package source in your NuGet configuration with that folder for this one command, so a
package called `fyrd` on nuget.org or any other feed can never be installed in its place. (`--add-source` would add
the folder beside your other sources, and whichever source answered with that version would win.)

To move to another release, download its package into the folder and run:

```
dotnet tool update --global fyrd --version <version> --source <folder> --allow-downgrade
```

`--allow-downgrade` lets it go back to an older release too, to match an older plugin. `fyrd --version` prints
`fyrd <version>` and exits.

`fyrd` starts the console on `http://127.0.0.1:4870` (pass `--urls http://127.0.0.1:<port>` for another port). It
serves the console, skills and guide that came in its package; the environment variables in the README's
Configuration section apply as they do to `/fyrd:up`.

## Install the plugin from releases

Add the marketplace on the repository's `marketplace` branch, which the release workflow points at the newest release:

```
/plugin marketplace add nhuizenga/fyrd@marketplace
/plugin install fyrd@fyrd
```

(If the git marketplace is already added as `fyrd`, run `/plugin marketplace remove fyrd` first: both are named
`fyrd`.) The branch holds only `.claude-plugin/marketplace.json`, the release's `marketplace.json` asset. Its one plugin
has an `archive` source: the URL of that release's `fyrd-plugin-<version>.zip` and the zip's sha256, which Claude Code
checks before installing. Updating works as it does from `main`: `/plugin marketplace update fyrd`, then
`claude plugin update fyrd@fyrd`. You get only released versions, each one after every test suite passed. To pin a
version, download that release's `marketplace.json` and add the file: `/plugin marketplace add <path>/marketplace.json`.

The marketplace cannot be added from the release asset's own URL: Claude Code clones any https URL on github.com as a git
repository, and the clone fails. So the workflow's `publish` job, once the release exists, runs
`update-marketplace-branch.ps1`, which commits the asset to the branch through the GitHub API (the first release
creates the branch). The push does not start the workflow, which runs only for `main`. If that step fails after the
release was created, re-running the workflow does nothing (the release exists): download the release's assets into an
empty folder and run the script by hand, as its help shows.

`build-marketplace.ps1` writes the file from the repository's own `.claude-plugin/marketplace.json`, replacing the
plugin's `"./"` source with the archive source. The repository's file on `main` keeps `"./"`, so a clone, and the
unzipped plugin, still work as marketplaces.

Or unzip `fyrd-plugin-<version>.zip` into a folder, then in Claude Code:

```
/plugin marketplace add <that folder>
/plugin install fyrd@fyrd
```

The zip has no runtime source, so `/fyrd:up` runs the `fyrd` tool instead of building the server, and points it at the
plugin's own skills and docs. It looks for `fyrd` on your `PATH`, then in `~/.dotnet/tools` (where
`dotnet tool install --global` puts it on Windows, macOS and Linux, under `DOTNET_CLI_HOME` when that is set). Before
starting it, `/fyrd:up` runs `fyrd --version` and starts it only when it answers `fyrd <version>` with the plugin's own
version. It skips the plugin's own `bin/fyrd` (the `fyrd gh` wrapper Claude Code puts on a session's `PATH`).

When the tool is missing, or is the Fyrd tool from another release, `/fyrd:up` installs or updates it itself: it
downloads `fyrd.<version>.nupkg` from the plugin version's release (`https://github.com/nhuizenga/fyrd/releases/download/v<version>/`,
or the repository in `FYRD_RELEASE_REPO`) into `~/.fyrd/tool/<version>/`, which then holds only that file, and runs the
install or update command above with `--source` set to that folder, then checks `fyrd --version` again. So after
`claude plugin update fyrd@fyrd`, `/fyrd:down` and `/fyrd:up` move the tool to the new release too. It needs the
.NET 10 SDK (`dotnet` on `PATH`). A program called `fyrd` that is not the Fyrd tool is refused, never replaced. Set
`FYRD_NO_TOOL_INSTALL=1` to have `/fyrd:up` refuse instead of installing; when installing fails (no network, no
`dotnet`), it prints the reason and the manual commands with the plugin's version filled in. `/fyrd:up` still needs Node. A clone of the repository keeps building and running the server
from source, as before.

## What the plugin zip holds

Only files git tracks, and of those only what the plugin uses at runtime:

- `.claude-plugin/` (`plugin.json` and `marketplace.json`, so the unzipped folder can be added as a marketplace)
- `commands/` (`/fyrd:up`, `/fyrd:down`, `/fyrd:status`)
- `skills/` (every skill, with `checkouts/checkouts.mjs`, `tuner/ledger.html` and `persona-seed-history.json`, which
  the console reads to seed personas)
- `scripts/fyrd.mjs`, which the commands run, and `scripts/lib.mjs`, which it imports
- `bin/fyrd`, the `fyrd` command Claude Code puts on a session's PATH, which runs `skills/github/gh.mjs` for `fyrd gh`
- `docs/*.md`, the user guides (`session-skills.md` is also shown in the console)
- `README.md` and `LICENSE`

It leaves out the runtime and console source (the tool package carries the built console), `spikes/`, tests, the
release scripts, the developer scripts (`probe-cloud-create.ps1`, `test-conpty.ps1`, `seed-history.mjs`) and
`docs/reference/` and `docs/superpowers/`, which are API captures, plans and design notes for developing Fyrd.
`scripts/release/build-plugin-zip.ps1` holds the rule (`Test-PluginFile`), and its tests check that every file
`fyrd.mjs` and `lib.mjs` import and every skill file is in the zip, and that no source, spike or test is.

## The release scripts

The workflow runs PowerShell scripts in `scripts/release/`, so each step can be run and tested on its own (PowerShell 7:
`dotnet tool install --global powershell` if `pwsh` is missing):

| Script | Does |
| --- | --- |
| `plugin-version.ps1` | Reads and checks the version; writes `version` and `tag` |
| `release-exists.ps1` | Asks GitHub (read-only) whether the tag's release exists; writes `exists` |
| `build-tool-package.ps1` | Builds the console, packs `runtime/src/Fyrd.Server` and checks the package holds the `fyrd` command at the plugin version with the console, skills and guide; writes `path` |
| `build-plugin-zip.ps1` | Zips the plugin files; writes `path` |
| `build-marketplace.ps1` | Writes `marketplace.json`, pointing the plugin at the zip's release URL with its sha256; writes `path` |
| `update-marketplace-branch.ps1` | Checks `marketplace.json` points at the zip, then commits it to the `marketplace` branch through the GitHub API (no force; nothing when unchanged) |
| `invoke-all-tests.ps1` | Runs every test suite, stopping at the first failure |
| `invoke-tests.ps1` | Runs the Pester tests under `scripts/` with Pester 6.2.0 |
| `publish-release.ps1` | Checks the tag is missing or on the pushed commit, and that `marketplace.json` points at the zip, then runs `gh release create` with the three assets |

To build the assets locally into `out/` (ignored by git) without publishing anything:

```
pwsh ./scripts/release/build-tool-package.ps1 -OutDir out
pwsh ./scripts/release/build-plugin-zip.ps1 -OutDir out
pwsh ./scripts/release/build-marketplace.ps1 -Repo nhuizenga/fyrd -ZipPath out/fyrd-plugin-<version>.zip -OutDir out
```

Both read your working tree: the tool package packs it as it is, and the zip takes the files git tracks with their
current contents, uncommitted edits included. Build from a clean checkout for assets that match a commit.

The Pester tests are `pwsh ./scripts/release/invoke-tests.ps1` (it installs Pester 6.2.0 for the current user if that
version is missing). `pwsh ./scripts/release/invoke-all-tests.ps1` runs every suite, as the workflow does before it
builds. The ConPTY runner tests in `Fyrd.Core.Tests` return at once off Windows, so on the Linux runner they pass
without exercising the pseudo console; run them on Windows with `scripts/test-conpty.ps1`.

`runtime/src/Fyrd.Server/Fyrd.Server.csproj` reads the package version from `plugin.json`, so `dotnet pack` there always
packs the plugin version. The package carries `wwwroot` only once the console is built (`npm run build` in `console/`),
which is why the pack script builds it first. Run from the package, the server finds the console, skills and docs beside
its own assembly (`ServerLayout`); run from a clone, it finds them in the repository as before.
