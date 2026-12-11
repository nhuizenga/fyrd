# Session skills

A session skill is a part of a role's instructions that only some tasks need. The Builder's rules for stacked pull requests are one: most builds are a single pull request and never use them. Fyrd keeps such a part out of the role's persona and gives it to the session as a skill, which the session loads with the Skill tool when the situation comes up. Every session of that role then starts with shorter instructions.

Fyrd ships three session skills:

| Skill | Roles | Holds | A session loads it |
| --- | --- | --- | --- |
| `review-data-modeling` (`fyrd:review-data-modeling` in a session) | Builder | The checks the Reviewer's `data-modeling` lens runs on a dbt or warehouse diff beside the general review (grain and uniqueness, rules that drop rows, relationships liveness, cost and schedule, deploy-only checks, removed names), within read-only limits, and the questions only someone with warehouse access can settle | when its brief asks for it: in step 7, when a PR's diff touches a dbt project's `models/`, `macros/`, `tests/`, `seeds/`, `snapshots/`, `dbt_project.yml`, `packages.yml` or `selectors.yml`, wherever the project sits, or other warehouse SQL or schedules, the Builder asks its Reviewer for these checks, and the Reviewer's `data-modeling` finder loads it, in re-reviews too |
| `stacked-pull-requests` (`fyrd:stacked-pull-requests`) | Builder | How to build, open, fix, validate and move work in a native GitHub stack | when the work is, or may be, split into more than one pull request |
| `validate-dbt` (`fyrd:validate-dbt`) | Builder | The checks a dbt change needs before merge that its PR checks may skip (compile and build downstream on real rows, selector hygiene, incremental boundaries, grain, cross-env columns, the repo's own checklists), within the limits on targets and live tables, and a report per test class | when a diff touches a dbt project's `models/`, `macros/`, `tests/`, `seeds/`, `snapshots/`, `dbt_project.yml`, `packages.yml` or `selectors.yml`, wherever the project sits, and before a warehouse build is started or requested |

Workers get no session skills of their own, so whoever runs a skill's checks loads the skill itself, from the plugin, because its brief says to: the Build rules a Builder's worker is given tell it to load `fyrd:validate-dbt` in a dbt project; a Validator session's worker follows the Validator persona's The check, which tells it to load `fyrd:validate-dbt`; and in step 7 the Builder asks its Reviewer for these checks, whose `data-modeling` finder is briefed to load `fyrd:review-data-modeling`. Without the plugin (or with an edited copy that only the console holds) each reports those checks as not run. No session runs another persona as a subagent: a Validator or Reviewer is a session of its own, which the controller introduces to the Builder.

Only rules that some tasks never need belong in a session skill. Rules every task reaches, such as the Builder's rules for pull request events, stay in the persona: a skill that is always loaded saves nothing.

The defaults are skills of the fyrd Claude Code plugin: each is `skills/<name>/SKILL.md` in this repository, where Claude Code's plugin loader finds it, and a session that has the plugin lists it as `fyrd:<name>`. Their front matter also names `roles`, the personas whose sessions get the skill; a plugin skill without `roles` is no session skill.

`roles` doesn't limit who can load a skill. The plugin is installed for the whole environment, so every session there, and every subagent it starts, lists every fyrd skill that a model may load and can load it with the Skill tool. `roles` chooses only which personas' instructions carry the skill: its line (installed) or its whole text (inline), and so which sessions are told when to load it. A role whose sessions never act on the skill themselves needs no entry: Validate dbt names only the Builder, which does its Builder part itself, and Review data modeling only the Builder; the Reviewer's persona names the skill itself, for its `data-modeling` lens.

You edit them in the console under **Settings › Session skills**, next to the personas, and you can add your own. Fyrd copies each default into its own data once, keeps a skill you never edited in step with its default (and removes it when a later version of Fyrd no longer ships that default), and leaves a skill you edited alone (the list then shows "Update available", and "Reset to default" takes the default).

Deleting a skill takes its rules away from the roles it belongs to: nothing else in their instructions holds them, so the console asks first. A default you deleted stays deleted; the list shows it under "Defaults you deleted" with **Restore default**.

## Two ways a session gets a skill

- **Inline.** The whole text of every skill is added to the persona text of its role. Nothing has to be set up, and nothing is saved either. This is how Fyrd starts. `fyrd:github` still needs the plugin (see Limits).
- **Installed.** The persona text holds one line per skill (the name the session loads it by, `fyrd:<name>`, and its description), and the session loads the text from the fyrd plugin. This is what makes the instructions shorter. The persona itself is shortened the same way: instead of the persona's whole text, a session's system prompt has it load its persona skill (`fyrd:<role>`), and the controller's opening message carries no peasant persona text.

Fyrd uses installed mode only when you have told it that the setup script below is in place. Even then, the plugin holds only the defaults as this repository ships them: a skill whose description or body you changed in the console, and a skill you added, is not in the plugin, so its whole text stays inline. A change of roles only is fine: the plugin doesn't hold the roles. **Reset to default** makes an edited skill the plugin's again. An edited default's inline section opens with a line saying it replaces the plugin skill of that name (`fyrd:<name>`) and that the session must not load that skill, since the plugin's unedited text is still in the session's skill list. Fyrd adds that line in inline mode too, where the plugin may be installed already.

Fyrd can't look into the environment, so it knows only what you confirmed. In installed mode a session's instructions tell it to stop and ask you when a skill they point at is not in its skill list (the block was never pasted, it failed, or the session started from an older snapshot). This check is an instruction the session follows, not something Fyrd enforces.

## Why a setup script

A cloud session starts from its environment. An environment has a setup script, which runs as root before Claude Code starts; the result is saved as a snapshot and reused by the sessions that start later. A plugin that the script installs for root's user scope is loaded in those sessions and in their subagents.

The repository is public, so the script needs nothing from Fyrd or your computer: it installs the plugin from GitHub with the Claude Code CLI. The script holds no skill text, so editing a skill never changes it; it changes only with each release (its body, its `# fyrd <version>` marker line, or both) and when you change **Your setup script**. Fyrd's copy is the source of truth for the environment's whole setup script: paste it over the environment's script in its dialog at claude.ai/code, and make your own changes in **Your setup script**, never in the environment, where the next paste would erase them.

## Set it up

1. **Find the environment.** In the Fyrd console open **Settings › Environment** and read **Cloud environment id**. That is the environment Fyrd's sessions start in. If the field is empty, sessions start in the environment their controller runs in. **Settings › Session skills** names the environment above the script.
2. **Open the environment's dialog.** Go to [claude.ai/code](https://claude.ai/code) and open the dialog (the settings) of that environment. Its setup script is edited there.
3. **Give Fyrd your own script.** If the environment's setup script has commands of your own, copy the whole script into **Your setup script** in **Settings › Session skills** and click **Save your script**. Fyrd keeps it in its config and takes out any Fyrd block you pasted with it (from `# >>> fyrd plugin >>>` to `# <<< fyrd plugin <<<`, or, from before the plugin, `# >>> fyrd session skills … >>>` to `# <<< fyrd session skills <<<`). Leave it empty when the script has nothing of yours. Change it here from now on, not in the environment.
4. **Copy the script.** Under **Setup script**, click **Copy script**. It is the whole setup script: the Fyrd block (from `# >>> fyrd plugin >>>`, with a marker line `# fyrd <version>` under it, to `# <<< fyrd plugin <<<`), then your own script. The block goes first, after a leading `#!` line if your script has one, so an `exit` in your script can't skip it; the block can't stop your script either.
5. **Paste it** over everything in the environment's setup script, and **save** the environment.
6. **Confirm in the console.** Back in **Settings › Session skills**, click **I've pasted this script**. The status changes to **Installed**. Controllers launched from now on, and the sessions they create, get the short persona text, and their own request skills (`fyrd:build`, `fyrd:research` and the rest, see `docs/controller-skills.md`) come from the plugin too, instead of as text in their instructions. A controller that is already running keeps the text it was launched with, and so do the sessions it creates.
7. **Send new controllers.** A controller launched before you confirmed keeps working with the inline text. For new work, send a new controller from **New controller** at the top of the Sessions list (see `docs/controller-skills.md`). A controller whose instructions point at the plugin but whose skill list has no `fyrd:` skills (its environment didn't have the plugin yet) asks you to start a new controller instead of acting on the request.

Confirm only after you saved the environment. If you confirm without the script in place, a Builder that needs a skill doesn't find it in its skill list. Its instructions tell it to stop and ask you. Paste the script, or click **Stop using the script**.

When you change **Cloud environment id**, Fyrd drops the confirmation: it was for the old environment. Paste the block into the new environment and confirm.

## What the block does

```sh
claude plugin marketplace add nhuizenga/fyrd
claude plugin marketplace update fyrd
claude plugin install fyrd@fyrd --scope user
claude plugin update fyrd@fyrd
# then: add "mcp__claude-code-remote__*" to permissions.allow in ~/.claude/settings.json
```

- It adds this repository as the Claude Code plugin marketplace `fyrd` and installs the plugin `fyrd@fyrd` for root's user scope: the CLI clones the repository under `/root/.claude/plugins/` and records the marketplace and the plugin in `/root/.claude/settings.json` (`extraKnownMarketplaces` and `enabledPlugins`), which a session's Claude Code reads when it starts.
- It allows every tool of the `claude-code-remote` MCP server (`mcp__claude-code-remote__*`) in root's Claude Code user settings, `/root/.claude/settings.json` (or `$CLAUDE_CONFIG_DIR/settings.json`), so sessions call the remote-session tools without a permission prompt (checked in a live cloud environment: the rule is in a fresh session's settings and is honoured). It merges the rule into `permissions.allow` with `python3`, which every cloud environment has, and keeps every other setting; a rule already there is not added twice. An empty file counts as `{}`, and a `permissions` or `allow` that is missing or `null` as empty. A file it can't read or parse, or whose `permissions` or `allow` has another type, is left alone with one line on stderr, which never echoes the file's text. Without `python3` it says so on stderr and allows nothing.
- The marker line `# fyrd <version>` is a comment: it does nothing when the script runs. It names the plugin version of the console that made the block, so the block changes with every release, and saving the changed script is what makes the environment build a new snapshot (see Limits). On each release, copy the script again and paste it over the environment's: that one paste brings the new block body and the new marker. Don't edit only the marker line by hand: a release can change the block's body too, and the marker would then name a version whose block isn't there.
- It is safe to run again: a marketplace or plugin that is already there is kept, and the `update` lines bring both to the repository's latest version.
- It runs in a subshell that ends in `|| true` and has no `exit`: a failed command (no network, say) can't fail or end the rest of your script. When the `claude` command is not on the PATH it says so on stderr and installs nothing.
- `CLAUDE_CONFIG_DIR`, Claude Code's own variable, moves where the CLI writes; that is only for trying the block out on your own computer. A cloud environment doesn't set it.

## After you edit a skill

The block stays as it is: there is nothing to paste again. Sessions created by controllers launched after the edit get your edited skill's whole text, inline, beside the one-line pointers to the skills that are still the plugin's. The console names those skills in the status line, and `/fyrd:status` lists them.

## Check it in a session

In a session created after you saved the environment:

- its skill list holds `fyrd:stacked-pull-requests` (ask it "which skills do you have?");
- `claude plugin list` shows `fyrd@fyrd`, enabled.

`/fyrd:status` prints the mode in one line: `inline` or `installed`.

## Turn it off

1. In **Settings › Session skills**, click **Stop using the script**. Fyrd goes back to inline mode for controllers launched from now on. A controller that is already running keeps pointing the sessions it creates at the plugin's skills.
2. Remove the Fyrd block from the environment's setup script only after the controllers launched before step 1 are done (archive them). Until you remove it, sessions still have the plugin, and nothing new points at its skills.

## Limits

- **Fyrd can't touch the setup script.** The console has no API for it, so it can't install, update or check it: you paste it. Sessions don't propose it either: Fyrd's copy is the source of truth, so an edit made in the environment never reaches it and the next paste erases it. Fyrd knows only what you confirmed. What guards against a missing plugin is the session's own check of its skill list, which is an instruction it follows, not a guarantee.
- **Snapshot cache.** The environment's file system is saved after the setup script runs and reused, so sessions get the plugin as the repository was when the snapshot was built. A newer Fyrd reaches sessions when the environment builds a new snapshot (it does when you change the setup script): paste the console's script again after each update, so the block, and its `# fyrd <version>` marker line, match the plugin's current version; every version bump changes the script. A session's persona text ends with a `<fyrd-version>` line, the plugin version the console that built the text shipped with; the session compares it with its installed plugin (`claude plugin list`) and stops with `Blocked: fyrd plugin <installed> is older than <expected>` when its own is older. Until then a session can load an older version of a default than the one your console shows.
- **Every session of the environment.** The plugin is installed for the whole environment, so every session there lists its skills and its `/fyrd:` commands, whatever its role; only the roles a skill names are pointed at it.
- **Changes reach sessions through new controllers.** A change (an edit, a confirmation, turning it off) is in the opening message of each controller launched after it. A controller already running, and every session it creates, keeps the earlier text.
- **New sessions only.** A setup script runs when a session's environment is built. A session that is already running keeps the plugin it started with, and the persona text it started with.
- **Size.** A skill body holds at most 1,500 words. After a session's context is compacted it keeps only the first 5,000 tokens of each loaded skill, so put the rules that matter most first.
- **`fyrd:github` needs the plugin.** Every persona and worker loads `fyrd:github` before its GitHub calls, so sessions need the environment to have the plugin at 0.2.65 or later (owner's decision). No session runs a Validator, Reviewer or Investigator as a subagent any more: each is a session of its own, started and introduced by the controller, with its persona in its system prompt.
- **Workers load from the plugin.** A worker sees neither its coordinator's instructions nor their session skills: it loads a skill from the plugin when its brief tells it to. An edit you make in the console reaches only the sessions whose instructions carry the skill inline, never a worker, which loads the plugin's text.
