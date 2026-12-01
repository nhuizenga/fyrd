# Controller swarms: many controllers, each owning its own work-in-progress sessions

Status: draft for approval · 2026-12-01 · base `f824630` (#79)

## 1. Intent

Today there is one magic Controller session. Every request goes to it, and builders run their reviewer, validator and investigator as in-session subagents.

The change: **each top-level request from the owner becomes its own swarm.**

- The console's controller panel *starts a new controller* with marching orders. It no longer talks to a singleton.
- That controller owns the work-in-progress sessions for its request: builders, validators, reviewers, investigators and so on.
- Archiving a controller archives its whole swarm.

Why (owner's words, paraphrased):

- **Clean builder context.** Review and validation run in their own sessions, not inside the builder.
- **Continuity.** A validator or reviewer keeps its context across rounds on the same work.
- **Nudgeability.** The owner can open any child session and nudge it directly.
- **Parallel, related work streams.** Several controllers run at once, and each keeps its own sessions grouped together.

## 2. Goals, non-goals, anti-goals

**Goals**
- Controllers are ordinary sessions. Any number can exist. The console's "send" on the new-controller form starts one.
- Every non-controller session belongs to exactly one controller, recorded on the session.
- A session that needs another persona asks its own controller. The controller creates the session, or reuses an idle one in its own swarm. Then it introduces the peers to each other.
- Once introduced, builder, validator and reviewer talk **directly** to each other. The controller is only told when work is done or blocked.
- Non-controller sessions run subagents of **their own type only**. A builder may run builder-type workers, but never an in-session reviewer, validator or investigator.
- Archiving a controller, from the console, from claude.ai, or detected on a poll, archives all of its children.
- The owner can send more instructions to an existing controller, and that work runs in the same swarm.
- The console gets a nested view, with children under their controller and the new-controller form at the top.

**Non-goals**
- Moving sessions between controllers.
- Nested controllers. Only controllers create sessions, and a controller never creates another controller.
- Changing which personas exist or what they do beyond the subagent rule.
- Changing the post-turn summary, question or notification pipeline, except for routing.

**Anti-goals** (this fails even if it technically works if...)
- Any child is left running after its controller is archived.
- The controller's context grows with every review round. It must stay a matchmaker.
- A reviewer or validator is recreated every round, which loses the continuity this change exists for.
- Any code path still assumes one controller, such as `hub/controller.json` or a single stored controller id.

## 3. Constraints (verified)

- **Peer messaging exists.** `mcp__claude-code-remote__send_message` delivers a turn to another cloud session, marked as coming from a peer. The target answers with its own `send_message`. A peer message alone cannot authorize new destructive actions. Review findings and re-validate requests are fine (`docs/reference/mcp__claude-code-remote.json:474`).
- **`create_session` parameters.** It takes `append_system_prompt`, `model`, `tags`, `prompt`, `title`, `permission_mode`, `environment_id`, `source_url` / `source_revision` and others. No `--agents` is used anywhere (owner decision).
- **`permission_mode` on `create_session` can't exceed the caller's.** So the controller must run `auto`.
- **The CLI can't create a cloud session in print mode,** and an interactive create drops `--append-system-prompt`. See the spike results in §6.1.

## 4. Approaches considered

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| **A** | Console launches **only controllers** through the CLI. Controllers create children with `create_session`, tag them with their parent, and introduce peers through `send_message`. The backend poll builds the tree and cascades archives. | Smallest backend change, and it reuses today's create path. | **Chosen** |
| B | The backend launches every session through the CLI, at a controller's request. | Children could get CLI-only flags. But no channel exists for a cloud session to ask the local backend for work, and nothing could start while the owner's machine is off. | Rejected |
| C | Workers create their own peers. | Breaks "ask your controller", and the swarm has no single owner. | Rejected |

## 5. Decided by the owner

1. **Launch command.** Send on the new-controller form runs
   `claude --cloud --model {model} --append-system-prompt {persona_prompt} --name 'controller-{yyMMddHHmm}' --permission-mode auto -p`,
   with the owner's instructions as the prompt.
   The CLI can't do that in one call, so §6.1 splits it into two steps with the same effect.
2. **No `--agents`.** It was in the original ask and has been dropped.
3. **Direct peer interaction.** Builder, validator and reviewer message each other directly once they all exist and know each other.
4. **Reviewer and validator lifetime.** They live as long as the work they serve. "Same work" means one builder's work item, usually one PR or one PR stack, and later rounds go to the same reviewer or validator.
5. **Reuse.** A controller may reuse an idle reviewer or validator for the next item *in its own swarm* when it judges the context useful. It never shares one across controllers.
6. **PR nudges.** Validate, review and watch go to the controller that owns the PR's session (through the parent tag). "Fix failing checks" still goes to the owning builder.
7. **Console layout.** Children nest under their controller. The **new-controller form is at the top** of the list.
8. **Cascade archive.** Archiving a controller archives all its children.
9. **Standing sessions.** Tuner and Monitors stay outside swarms (§6.13).
10. **Session cap.** One global cap, enforced by the backend at controller launch. Inside a swarm, a controller frees only its own idle sessions (§6.14).
11. **Builder / validator / reviewer flow.** Validate → review → ready, with the reviewer posting on GitHub (§6.6).

## 6. Design

### 6.1 Launching a controller (backend)

**Spike results (2026-12-01, CLI 2.1.333).** These change the owner's literal command:

- `claude --cloud … -p` is refused: "--cloud cannot be combined with --print. Starting a new cloud session with --cloud is interactive only".
- The interactive create in a pseudo terminal honours `--model`, `--name` (it becomes the title) and `--permission-mode auto`. The session showed `configured_model`, `permission_mode=auto` and the title.
- On that create, `--append-system-prompt` does **not** reach the cloud session. The session reported no marker.
- `PATCH /v1/sessions/{id}` with `tags` returns 200, but the tags don't change. A new session already carries `config:*` tags of its own.

So each Send runs two steps, reusing today's proven path (`OwnerMessages.CreateAsync` + `SendAsync`):

```
1. claude --cloud controller --model <model> --name controller-<yyMMddHHmm> --permission-mode auto   # pty, as today
2. claude -p --cloud <id> --output-format json        # stdin: PromptPreamble + HubPrompt.Controller(...) + owner instructions
```

- **Opening message.** Step 2's message is today's opening prompt (persona, `<hub-settings>`, `<peasant-persona>` blocks, controller skills, memory), followed by an `<owner-instructions>` block with the form's text. It is the owner's own turn, so the session reads it as the owner's.
- **Launch registry.** `hub/controllers.json` lists the controller ids Fyrd launched, with name, the first line of the instructions and the launch time.
  - The poll fetches by id every registered controller that is missing from the `fyrd-hub` tag listing, as it fetches the singleton today.
  - An id is dropped once the session is archived or returns 404, after its cascade (§6.7) has run.
  - A session is a controller if its id is in the registry **or** it carries `fyrd-role-controller`.
- **Self-tagging.** The controller persona's first instruction is to tag itself `fyrd-hub` and `fyrd-role-controller` with `set_session_tags`, keeping its existing tags. Then one tag listing finds it, and claude.ai filters work.
- **Name collisions.** If `controller-<yyMMddHHmm>` is already used by a registered live controller, append `-2`, `-3` and so on.
- **Concurrency.** Launches run concurrently. Drop `_createGate` and `ControllerBusyException`. The registry entry is written as soon as the id is known, and a pending entry, kept in memory, shows a *starting…* row until then.
- **More instructions.** Instructions to an existing controller use the existing `POST /sessions/{id}/message` path (`claude -p --cloud <id>`). Nothing new is needed.

### 6.2 Worker persona text

Worker personas stay as `<peasant-persona>` blocks in the controller's system prompt, as today. The controller copies the `append_system_prompt` text from them when it calls `create_session`.

The controller may run controller-type subagents (general-purpose Agent subagents briefed with its own persona) for planning or triage. It never runs worker personas in-process.

### 6.3 Removing the singleton

Delete or replace:

- **`hub/controller.json` State.** Gone, along with SessionId, PendingId and the posted hashes. On first start after upgrade, migrate once into `hub/controllers.json` (§6.8) and then delete the file.
- **`ControllerManager` singleton methods.** `FindAsync`, `RetireAsync`, Replace and the "archive previous on create" step all go. Launch becomes stateless, apart from pending launches.
- **Endpoints.**
  - `POST /controller` (open) and `/controller/retire` are removed.
  - `/controller/create` becomes `POST /api/hub/controllers` with `{model, instructions}`, returning `{pendingId | sessionId, name}`.
  - `GET /state` drops the single `controller` field. Controllers appear in `sessions` with role `controller`.
- **`HubRunner`.**
  - The single-id `Role()` match (`HubRunner.cs:572`) becomes a registry check, or a `fyrd-role-controller` tag.
  - Fetch-controller-by-id (`:138-158`) is generalised to every registered controller missing from the tag listing.
  - Re-sending instructions and memory to the controller (`:463-492`) goes. Each new controller gets the current text at launch.
  - *Builder's call:* how `CostGuard`'s `controllerLive` generalises; "any live controller" is the obvious reading.
- **Controller persona (`skills/controller/SKILL.md`).**
  - Remove "only one Controller" (`:15`) and every instruction to refuse or replace another controller.
  - Remove the instruction to refuse peer requests between workers, which is now the normal flow, through introductions.
  - Rewrite it as described in §6.5.

### 6.4 Parent tag and the tree

- Every child is created with tags `fyrd-hub`, `fyrd-role-<role>` and **`fyrd-parent-<controllerSessionId>`**. Update `skills/build`, `skills/peasant` and the controller persona's create rules (`:72-102`).
- Controllers carry no parent tag.
- The poll exposes `parentId` on each session view. A non-controller session with no parent tag, or whose parent isn't known, is an **orphan**. A session tagged `fyrd-parent-none` is a **standing** session (§6.13), not an orphan.

### 6.5 Controller behavior (persona rewrite)

The controller:

1. Runs one request: the launch instructions, plus any later owner instructions sent to it. It plans the work and creates the sessions it needs, each with its parent tag.
2. Puts its own session id and each session's peers in every child's `append_system_prompt` or opening `prompt`. That way every child knows who to ask and who to talk to.
3. **Serves persona requests.** When a child sends "need a reviewer for PR #N" (or a validator, investigator and so on), the controller:
   - reuses an idle session of that role in its own swarm when that helps the work's continuity, or creates one;
   - then **introduces** them: it sends each side the other's session id and the work item.
4. **Stays a matchmaker.** After the introduction it expects only short done / blocked notes from children. It does not relay findings.
5. Tears down sessions it no longer needs: work merged, abandoned or superseded. It recycles them as today (`controller/SKILL.md:83-112`) but scoped to its own swarm.
6. Never creates another controller. It never touches sessions whose parent tag isn't its own id.

### 6.6 Worker behavior (persona rewrites)

- **Builder** (`skills/builder/SKILL.md:63-87`):
  - Remove the in-session Validator, Reviewer and Investigator subagent briefs and the start-of-task skill check for them.
  - When it needs validation, review or investigation, it sends its controller a request, or messages the already-introduced peer directly.
  - It keeps builder-type workers as general-purpose Agent subagents, and keeps the `fyrd-workers-running` tag behavior for those.
- **Validator and reviewer:**
  - Report findings by `send_message` to the builder they were introduced to.
  - Keep their context across rounds, and send the controller a done / blocked line.
  - Any in-session investigator becomes a request to the controller.
- **The flow on one work item** (owner-approved):
  1. The builder opens the PR, draft, and asks the controller for a validator.
  2. The validator validates and messages the builder: pass, or the failures. The builder fixes and asks for a re-run with the same validator.
  3. Once validation passes, the builder asks for a reviewer. **Review never starts before validation passes.**
  4. The reviewer **posts the GitHub review itself** and messages the builder that it's posted. The builder fixes and asks for a re-review, and the same reviewer re-reviews.
  5. When the reviewer approves, it **marks the PR ready**.
  6. The builder sends the controller the final report, and the controller tells the owner.
  - The persona sections that today tell the reviewer and validator, as subagents, never to post, mark ready or message anyone (`builder/SKILL.md:66`) are removed. Their standalone sections (`reviewer/SKILL.md:82`, `validator/SKILL.md:67`) become the only behavior, and are adjusted to this flow.
- **Researcher, monitor, investigator and tuner:**
  - Apply the same rule: same-type subagents only, other personas through the controller.
- **Peer messages.** Every persona states that peer messages from its introduced peers and its controller are expected work input. Requests that need a destructive action still go to the owner, matching the `send_message` guard.
- **Subagent loading.** Validator, reviewer and investigator skills keep `disable-model-invocation: false` only if something still loads them as subagents. After this change nothing should. *Builder's call* whether to flip them.

### 6.7 Cascade archive (backend poll)

On each `HubRunner` pass:

1. The live controller set is every listed, non-archived session with role `controller`.
2. For each listed child whose `fyrd-parent-<id>` is not in that set, the runner calls `GetSession(id)`.
   - If the parent is archived or returns 404, it archives the child.
   - The child's results are cached per parent id for the pass, so a missing parent with 10 children costs one lookup.
3. When the owner archives a controller through the console, the endpoint archives the controller and then its children directly, without waiting for the next pass.
4. The `InHub` guard on archive (`HubEndpoints.cs:209,731`) still applies. Children are in the hub by tag.

This also covers controllers archived on claude.ai or by any other path.

### 6.8 Migration of the current singleton

On first start, if `hub/controller.json` names a live session:

- add its id to `hub/controllers.json`;
- delete the file.

The backend can't set tags (spike, §6.1), so existing children aren't re-parented. Those without a parent tag show as orphans (§6.9), and existing Tuner and Monitor sessions show under Standing by role. The old controller keeps working, since its persona text came with its opening prompt. A controller launched after the upgrade gets the new persona.

### 6.9 Orphans

Orphans are legacy sessions or sessions created by hand.

- They appear in an **"Unassigned"** group at the bottom of the list.
- They are never auto-archived, since they have no parent to cascade from.
- The owner can archive them by hand.

### 6.10 PR nudge routing

In `console/src/prNudges.ts`:

- Validate, review and watch go to `parentId` of the PR's owning session, found through the session→PR cache and `owningBuilder`.
- They are disabled with "No controller for this PR" when the owning session has no live parent.
- "Fix failing checks" is unchanged: it goes to the owning builder.

### 6.11 Console: nested sessions view

`SessionsScreen.tsx` list pane, top to bottom:

```
┌ New controller ─────────────────────────────────────┐
│ model [sonnet-5-5 ▾]  instructions [............]  [Send] │
└─────────────────────────────────────────────────────┘
[search]
▾ controller-2612011430   "rework session mgmt"   working
    builder-a1           PR #61                    working
    reviewer-a1          round 2                   idle
    validator-a1                                   blocked ❓
▸ controller-2612010915   "fix dbt lint"           idle  (3)
▾ Unassigned
    builder-old          PR #44                    idle
```

- **Top form.** The new-controller form sits at the very top. Its model picker defaults to the controller persona's model.
  - Send calls `POST /api/hub/controllers` and clears the form.
  - The new row appears as *starting…* until the poll sees it.
  - It replaces the Controller row, Replace confirmation and Create panel (`:587-619`).
- **Rows.** Each controller is a collapsible row, using the existing `row()` (`:541-572`) plus a chevron.
  - Its subtitle is the first line of its launch instructions.
  - Collapsed, it shows a child count and bubbles up any pending question or need-input marker from a child.
- **Children.** They are indented under their controller and ordered by role, then name (the existing role order).
- **Order.** By default controllers sort by most recent activity. A need-input marker bubbles up but does not move a row.
  - *Owner's call (later):* every row can be reordered, by drag and drop or Move up / Move down, saved through `/api/session-order` (its `sessions` list holds the ids in display order).
  - Controllers move among controllers, dragging a swarm with them. Children move only within their own controller, and Standing and Unassigned each within themselves. A drop across groups or swarms is refused.
  - The saved order wins. A session it doesn't hold goes on top of its group in the default order, so new controllers and children show first.
  - Reordering is off while a search is active. The New controller row and launch rows can't be moved.
- **Rename.** Every row can be renamed, a controller's too. A controller is known by id, never by title, and a launch's name avoids both the registry's names and the live titles.
- **Selection.** Selecting any row, controller or child, opens its thread in the existing thread pane. The existing composer sends to it. That is how the owner gives a controller more instructions or nudges a reviewer.
- **Archive.** Archiving a controller row asks for confirmation that names the child count, then cascades (§6.7).
- **Grouping.** Persona grouping (`groupSessions`, `sessionOrder.ts:33`) is replaced by this tree in the list pane.

### 6.13 Standing sessions: Tuner and Monitors

Tuner and Monitors own scheduled triggers, and the Tuner is hub-wide ("at most one live Tuner", `skills/tune`). They stay **outside swarms**:

- **Tagging.** A controller that creates one tags it `fyrd-parent-none` instead of its own id. A `tuner` or `monitor` session with no parent tag at all, from before the upgrade, also counts as standing.
- **Console.** They appear in a **"Standing"** group, separate from Unassigned.
- **Cascade.** They are never auto-archived. Their existing teardown, which deletes the trigger and then archives (`tune/SKILL.md`, `watch/SKILL.md`), stays the only way they end.
- **Who can act on them.** Any controller may message or reuse a standing session. Only the owner, or a teardown the owner asked for, archives one.
- **Migration (§6.8).** An existing Tuner or Monitor gets `fyrd-parent-none`, not the old controller's id.

### 6.14 Session cap

- **One global cap (`session_cap`).** It counts every live Fyrd session, including standing ones.
- **Enforced at launch.** The backend checks it before running a controller launch. When the cap is reached, `POST /api/hub/controllers` returns 409 with "N/cap sessions live", and the form shows that text.
- **Inside a swarm.**
  - A controller checks the cap before `create_session`. It may free only its own idle sessions.
  - When the cap is reached and nothing of its own is idle, it **asks the owner**, naming the busiest other swarms. It never archives another swarm's sessions.
- **Races.** Concurrent controllers can still overshoot by a few at the moment of creation. That is accepted; the backend launch check is the hard gate for new swarms.
- **Rewording.** Update the cap rule wording in `HubPrompt.cs:45`, `skills/peasant/SKILL.md:30` and the controller persona.

### 6.15 Docs and versioning

- Update `docs/controller-skills.md`, `README.md:46-63` and the controller design spec's §6 pointer to this doc.
- Bump `.claude-plugin/plugin.json` `version` once for the PR (CLAUDE.md).

## 7. Testing (outline)

- **Unit tests:**
  - `Role()` reads tags only;
  - `parentId` parsing;
  - cascade selection: one parent lookup per missing parent, live parents untouched, orphans and `fyrd-parent-none` sessions untouched;
  - migration of `controller.json`;
  - launch-name collision suffixing;
  - nudge routing by parent.
- **API tests:** `POST /controllers` launches run concurrently with no 409, and console archive of a controller cascades.
- **Spike or manual:**
  - the `--cloud -p` output shape;
  - `--append-system-prompt` takes effect in the cloud session;
  - the backend can tag a session;
  - an end-to-end builder → controller → reviewer introduction, then a direct review round trip.

## 8. Left to the builder

- Transport for the long flags (file forms), session-id parsing and where the pending-launch state lives.
- `CostGuard` generalisation, drag-reorder for controllers, and whether to flip `disable-model-invocation` on validator, reviewer and investigator.
- Exact wording of the persona rewrites, within §6.5–6.6.
- Phasing into stacked PRs: backend, then personas, then console is the natural cut. The plugin version bumps once per PR into `main`.

## 9. Open for the owner

Nothing. Calls made by the author (not owner decisions), for review:

- Parent tag format `fyrd-parent-<id>`, and the migration of the existing singleton and its children (§6.8).
- An "Unassigned" group for orphans, which are never auto-archived (§6.9).
- Instruction and memory re-sends to the controller are dropped. New controllers get current text at launch (§6.3).
- Backend tags the controller after launch, with self-tagging as the fallback (§6.1).
- Persona grouping in the list pane is replaced by the controller tree (§6.11).
