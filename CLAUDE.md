# Fyrd

## Plugin versioning

- Bump `version` in `.claude-plugin/plugin.json` once per pull request into the default branch (`main`).
  Not per commit: intermediate commits on a branch keep the version unchanged; the PR carries a single bump.
  Claude Code caches the plugin per version (`~/.claude/plugins/cache/fyrd/fyrd/<version>/`), so an unbumped change keeps running stale code.
- On a merge or rebase conflict over the version, resolve it by bumping again past both sides (max(ours, theirs) + patch). Never take theirs.
- After merging, refresh with `/plugin marketplace update fyrd`, then `claude plugin update fyrd@fyrd` in a terminal (the marketplace update alone leaves the installed plugin at its old version), then `/reload-plugins` (or restart Claude Code), `/fyrd:down` and `/fyrd:up`.
  Then refresh the environment snapshot: cloud sessions and their persona subagents use the fyrd plugin as the environment's setup script installed it when its snapshot was built, so have the environment build a new snapshot (it does when you change its setup script; see `docs/session-skills.md`, Limits). Keep a marker line `# fyrd <version>` in the setup script's Fyrd block and set it to the new version on every bump: that edit is what makes the environment rebuild. A session with the environment tools proposes it (`update_environment`) and the owner approves the prompt; the session that merged the PR does this as its last step, after it has merged. When the PR goes through the merge queue or auto-merge, the session that queued it does this once it sees the merge land; if it ends before that, it tells the owner the marker is due. Never set it before the merge lands: the snapshot would rebuild from main's old plugin. The owner can do it in any case.
