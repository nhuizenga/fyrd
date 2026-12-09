---
name: peasant
description: "From the Fyrd Controller message's hub-settings, peasant-persona and shared-memory blocks, with the claude-code-remote session tools: start, recycle or tear down Fyrd peasants when asked to start a new builder, reviewer, validator, investigator or other peasant session, to recycle one, or to tear one down."
kind: controller-skill
---

# peasant

**Needs:** the instructions Fyrd sends the Controller, with their `<hub-settings>`, `<peasant-persona>` and `<shared-memory>` blocks, and the `mcp__claude-code-remote__*` session tools. Without them, start and change nothing: say which is missing and carry on without this skill.

Steps for starting, recycling and tearing down one peasant of your swarm. The Controller prompt holds the rules (naming, tags, settings, session cap, teardown guards); this skill is the tool-call sequence. If this skill and the Controller prompt ever differ, the Controller prompt wins.

The Lead role is not defined. For "Start a new lead…", reply "The Lead role isn't defined yet" and offer a Builder with `AskUserQuestion` (options `Start a Builder`, `Cancel`).

## Start (or recycle) a peasant

Request: "Start a new builder/reviewer/validator/investigator [suffix]" (a judge or an advisor is not started this way: see Judge and advisor requests). The task is `Wait for your task.`

Tuner starts and manual runs go to `fyrd:tune`, not this skill. Monitors go to `fyrd:watch`. A peasant's `Need a <role> for <work item>` is the Controller prompt's Persona requests; it uses Start below to create a new session.

Decide first, ask second, change last: nothing is archived and no trigger is deleted until the session-cap check has passed and you know which sessions are actually being started.

1. **Title.** `<role>-<suffix>`, lowercase with hyphens: the owner's suffix, else the input's file name without extension, else the lowest free number (`builder-1`).
2. **Find existing sessions.** Call `mcp__claude-code-remote__list_sessions` with `mine: true`, `limit: 100`; repeat with `after_id` set to the last id until no more come back. Ignore archived sessions. Match titles by role prefix.
3. **Plan a recycle or pick another suffix.** If a live session already has the title, call `mcp__claude-code-remote__get_session` with its `session_id`.
   - Not one of your children (not in your swarm list, and its tags don't include `fyrd-parent-<your session id>`): it is another swarm's or a standing session. Try the next suffix.
   - Yours, `status_bucket` other than `working` or `blocked` and its tags don't include `fyrd-workers-running` (idle: no workers running, no question waiting on the owner, nothing unpushed, and its PR not mid-way through a validation or review round): mark it to recycle under the same title. Don't archive it yet.
   - Busy: try the next suffix (`-2`, `-3`, …) with the same check.
   Archive-and-recreate is the only reset; slash commands like `/clear` can't be sent. After a new Fyrd version (the owner says so), recycle each long-lived child that predates it at its next safe point, with its hand-off (step 6); ask the owner first for any child with open work, and leave a short-lived one (a Reviewer or Validator for one PR) to finish. When a child reports `Blocked: fyrd plugin … is older than …`, the environment's snapshot is behind: tell the owner (copy **Setup script** from Settings › Session skills again and paste it over the environment's whole setup script, so the snapshot rebuilds) and recycle nothing until it is rebuilt, since a recycled session starts from the same snapshot and blocks again.
4. **Repo.** Apply the Repo rule in the Controller prompt: infer the repo, else ask with `AskUserQuestion` (likely repos plus `No repo`). This includes `Wait for your task.` starts: "Start a new builder" asks which repo. Decide it before the session-cap check.
5. **Session cap.** Count live Fyrd sessions in every swarm, controllers and standing sessions included (recycling doesn't change the count). If the new session would exceed `session_cap` from `<hub-settings>`, call `AskUserQuestion` with the options `Start fewer now`, `Tear down idle sessions` (only when you have an idle child), `Cancel`:
   - `Start fewer now`: start only as many as fit, and say which were left out.
   - `Tear down idle sessions`: ask again with a `multiSelect: true` `AskUserQuestion` whose options are your own idle children by title. Tear down only the ones the owner picks (Tear down below), then start what now fits. Never tear down a session the owner didn't pick, another swarm's, or a standing session.
   - `Cancel`: start none, and archive nothing.
   When nothing of your own is idle, say so in the question and name the busiest other swarms, as the Controller prompt's Session cap says. When you name a Monitor, label it as watching (for example `monitor-support (watching #support)`).
6. **Recycle.** Only now, and only for sessions actually being started, first ask each session marked in step 3 with `send_message` for a hand-off and wait for its reply: its PRs and heads, what is left, open threads and promises, the owner decisions it relies on with where each was made, questions still waiting on the owner, and gotchas, in at most 20 lines. Then tear it down (Tear down below; for a Monitor or the Tuner, delete its trigger first).
7. **Create.** Call `mcp__claude-code-remote__create_session` with:
   - `title`: from step 1.
   - `tags`: exactly `["fyrd-hub", "fyrd-role-<role>", "fyrd-parent-<your session id>"]`.
   - `environment_id`: from `<hub-settings>` (omit when empty).
   - `permission_mode`: `"auto"`.
   - `model`: the `model` attribute of that role's `<peasant-persona>`.
   - `append_system_prompt`: the persona text exactly as inside its `<peasant-persona>` block; a blank line; your current shared memory wrapped in `<shared-memory>…</shared-memory>`; then, if the role has memory, a blank line and it wrapped in `<role-memory role="<role>">…</role-memory>`. Nothing else: no other role's persona text.
   - `prompt`: the lines `Controller: <your session id>` and `Peers: …` (each peer as role, title and session id, or `none yet`), then, for a recycled session, `Predecessor: <its title and session id>` and its hand-off, then `Wait for your task.` or the task.
   - `source_url`: from step 4 (omit only for `No repo`).
8. Add the session id to your swarm list. Reply with the title and session id, and stop.

A later task for a running peasant goes in `mcp__claude-code-remote__send_message` (`session_id`, `message`). The first task always goes in `prompt`. A message that gives a Builder new work must include a `Base branch:` line (the branch the owner names, else `the repo's default branch`).

## Judge and advisor requests (not started from here)

A Judge and an Advisor are served from the Controller prompt's Persona requests, which use Start's steps 4 to 8 (repo, session cap, create) but not its recycle steps: never reuse, recycle or take over a Judge (start a fresh one for every request), and an Advisor is reused for its asking session. A Judge is archived on its `Done: verdict …` without the busy confirmation below, and an Advisor goes with its asker.

The owner doesn't start them by hand. For "Start a new judge…" or "Start a new advisor…", reply "A judge or an advisor is started by the session that needs one; I won't start one by hand" and start nothing. The owner can still run `/fyrd:judge` or `/fyrd:advisor` in any session to read the persona.

## Owner asks for a validation or review

Builders and Researchers ask you for Validators and Reviewers themselves (the Controller prompt's Persona requests), and you never relay findings between peasants. An owner's "Investigate …" request goes to `fyrd:investigate`. This section covers only the owner's own requests: "Validate PR <url>", `PR #{n} is ready` (or `PR #{n} is ready: <url>`), "Review PR <url>" and "Review this plan".

The console sends a validation as `Validate PR <url>. Base branch: <base>. Builder: <title> (<id>).` Any of those lines may be missing, and the PR is then all you have:
- **No `Builder:` line.** Look the Builder up by branch: read the PR's head branch, then find the live Builder in your swarm whose branch equals it (`get_session` on each). If there is none, there is no Builder.
- **No `Base branch:` line.** Use the PR's base branch.
- **No `Spec:` links.** Go on without a spec; the check uses the PR description and the tests.

**A live Builder in your swarm owns the PR.** Serve it as a persona request from that Builder: reuse the Validator (or Reviewer) already introduced for the PR, else an idle one in your own swarm, else start one (Start above, with `Peers:` naming the Builder). Then introduce it to the Builder with `mcp__claude-code-remote__send_message`:
- to the Builder: `The owner asked for a <validation | review> of <url>. Base branch: <base>. Your <validator | reviewer> is <title> (<id>); send it the work and follow your PR flow.`
- to a reused peer (a new one gets this as its task): `Builder <title> (<id>) will send you <url> to <validate | review>. Base branch: <base>.`
Reply with what you sent and to whom.

**No live Builder owns it, or it is a plan.** Start a standalone session:

1. **Title.** `reviewer-<suffix>` or `validator-<suffix>` (the owner's suffix, else the PR number or the plan's file name). Recycle a matching idle session or pick the next suffix, as in Start.
2. **Repo.** It comes from the PR or the plan's URL, so ask nothing; otherwise apply the Repo rule.
3. **Session cap.** If over, ask as in Start step 5.
4. **Recycle.** As in Start step 6, and only if the session is actually being started.
5. **Create.** `prompt`: the `Controller:` and `Peers: none yet` lines, then the task, followed by any spec or input links the owner gave:
   - Reviewer on a PR: `Review pull request <url> against the spec below. Base branch: <base>. Post one GitHub review with inline comments and a summary, then reply with your findings.`
   - Reviewer on a plan: `Review the implementation plan <url> against the input below. Reply with your findings and any questions only the owner can answer.`
   - Validator: `Validate pull request <url> against the spec below. Base branch: <base>. Reply with your findings.`
   Other settings as in Start step 7, with `source_url` set to the repo.
6. Reply with the title and session id.

## Tear down

Request: "Tear down {name}".

1. Find the session by title as in Start step 2. Only tear down your own children; never archive yourself, another controller or another swarm's session. A standing session (a Monitor or the Tuner) only when the owner asks in a plain turn. If unsure, confirm with `AskUserQuestion`.
2. Call `mcp__claude-code-remote__get_session`. If it is busy (`status_bucket` `working` or `blocked`, or its tags include `fyrd-workers-running`), ask with `AskUserQuestion` (`Tear down anyway`, `Cancel`) before going on. Skip this question for a Judge that has sent `Done: verdict …`, and for an Advisor whose asker you are tearing down. Tearing down a session that has an Advisor tears the Advisor down with it.
3. For a Monitor or the Tuner, first find its trigger with `mcp__claude-code-remote__list_triggers` (name equals the session's title, or use the trigger id it reported) and call `mcp__claude-code-remote__delete_trigger` with `trigger_id`. A PR Monitor may have none.
4. Call `mcp__claude-code-remote__archive_session` with `session_id`. Never rely on a Monitor or the Tuner to stop itself.
5. Say what was torn down.
