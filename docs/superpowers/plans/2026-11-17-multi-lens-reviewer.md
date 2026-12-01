# Multi-lens Reviewer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Refreshed against `main` @ `150c610` (2026-12-01).** Main moved 27 commits since this plan was written (`0b2a277`, 2026-11-17).
> - Personas are now plugin skills (`skills/<id>/SKILL.md`, `kind: persona`).
> - Workers start as `general-purpose` agents, not forks.
> - No session runs another persona as a subagent.
> - Controllers form swarms and introduce peer sessions to each other: a Builder or Researcher asks its controller `Need a reviewer for …` and then works with that Reviewer directly.
>
> That last change already does most of what this plan's host-to-Reviewer hand-off (old decisions 8, 9, 11–13) set out to build, in a different way. Those decisions are marked **Superseded by main — pending owner decision** below, and the steps that implemented them are suspended until the owner answers the questions in **Refresh: questions for the owner**. The Reviewer pipeline and lenses (decisions 1–7, 10, 15) still apply. They are updated here to the current files.

**Goal:** Replace the single review worker inside Fyrd's Reviewer session with a review pipeline:
- **triage** picks focus **lenses** for the change;
- one **finder** worker per lens runs in parallel, each with a fresh context;
- one adversarial **verifier** worker per remaining finding checks it;
- the **merge** dedupes the findings, ranks them and caps the Minor ones.

This covers both code review (branch or PR) and plan review. The Reviewer is already a session of its own on main, introduced by the controller and kept across rounds, so the pipeline runs there.

**Why:** Anthropic's own review tooling uses this shape: several focused reviewers in fresh contexts, a verification pass that drops false positives, then dedup and ranking. The owner wants both more coverage and less noise, at a bounded cost. Sources:
- Claude Code managed Code Review, a four-stage Find → Verify → Rank → Post pipeline: https://code.claude.com/docs/en/code-review. Anthropic reports "less than 1% of findings are marked incorrect" (https://claude.com/blog/code-review).
- The official `/code-review` plugin, with 4 parallel finders (2 for CLAUDE.md compliance, 2 for bugs), one validation subagent per issue, and unvalidated issues dropped: https://github.com/anthropics/claude-plugins-official/blob/main/plugins/code-review/commands/code-review.md
- feature-dev's code-reviewer runs the same reviewer 3× with different focuses and keeps only issues with confidence ≥ 80. pr-review-toolkit uses specialist agents chosen from the diff. https://github.com/anthropics/claude-plugins-official/tree/main/plugins
- Fresh-context reviewers, plus "a reviewer that's asked to find problems will always find *something*": https://code.claude.com/docs/en/best-practices
- Parallel subagents (3–5) scaled to the task, at about 15× the tokens of a chat: https://www.anthropic.com/engineering/multi-agent-research-system
- Different prompts reviewing the same code ("voting"): https://www.anthropic.com/engineering/building-effective-agents

**Architecture:** Prompt-only. There are no runtime code changes; the only C# changes are in tests. All review behaviour lives in the Reviewer persona skill `skills/reviewer/SKILL.md`, with the lens library in a new `# Lenses` section.
- The persona reaches a Reviewer session as its `append_system_prompt` (`skills/peasant/SKILL.md` step 7), so it isn't subject to the session-skill limits (1,500 words, 5,000 tokens after compaction; `docs/session-skills.md`, Limits).
- Pipeline workers see only their brief, so the coordinator copies each lens's text into the finder's brief, which is the existing "copied, not summarised" brief rule (`skills/reviewer/SKILL.md` L71).

**Tech stack:** Markdown persona skills, plus xUnit content-assertion tests in `runtime/tests/Fyrd.Core.Tests`.

**Single pull request.** One PR from a new branch off `main`, with one `.claude-plugin/plugin.json` bump from `0.2.66` to `0.2.67` (the repo bumps patch versions per PR; CLAUDE.md, Plugin versioning).

---

## Decisions (settled with the owner)

| # | Decision | Choice | Status at `150c610` |
|---|---|---|---|
| 1 | Scope | Code review and plan review. Builder self-review uses the new flow too. | Applies. A Builder's review is now always its controller-introduced Reviewer session, so it gets the pipeline automatically. |
| 2 | Optimise for | Balanced: coverage from lenses, precision from confidence filtering plus verification, a hard cap on cost. | Applies. |
| 3 | Structure | One Reviewer persona as the coordinator, plus a lens library inside the persona (`# Lenses`). No new persona files; the persona id list is unchanged. | Applies. The persona is now `skills/reviewer/SKILL.md`. |
| 4 | Verify | Finders score confidence 0–100. Drop anything under 80. **Every** remaining unique finding, Minor included, gets one adversarial verifier. | Applies. |
| 5 | Scale | Triage-scaled. Always-on lenses: code = correctness + conventions; plan = coverage + feasibility. Conditional lenses come from triage. A trivial change gets 1 finder. Hard cap of 5 finders per review. This replaces "up to three workers split by area". | Applies. "Up to three workers split by area" is still in `skills/reviewer/SKILL.md` L58. |
| 6 | Lenses v1 | Code (7): correctness, conventions, security, error-handling, tests, docs, simplicity. Plan (6): coverage, feasibility, testability, sequencing, risk, consistency. | Applies. The lens texts must absorb the Reviewer's new checklist and the Builder's extra-worker requests (see Q2). |
| 7 | Models | Every stage inherits the Reviewer session's model. No per-stage overrides. | Applies. On main the persona's model is set only in Settings › Personas, from `persona-model`. |
| 8 | Where the fan-out runs | Only in a standalone Reviewer session. ~~The host starts that session itself with `create_session`.~~ | First half: already true on main. **Second half superseded by main — pending owner decision (Q1):** hosts now ask their controller for a Reviewer (#85). |
| 9 | Lifecycle | ~~A new Reviewer session per review; the host archives it after its report; `fyrd-workers-running` held while waiting.~~ Builders review a stack in parallel. | **Superseded by main — pending owner decision (Q1):** main keeps one Reviewer per work item across rounds ("you are the same reviewer"), and one Reviewer per stack (`skills/builder/SKILL.md` L21). |
| 10 | Rounds | Builder: one review per PR then fixes; Researcher: at most 2 rounds. | Changed on main, and the plan follows main: Builder reviews, fixes, then up to two re-reviews by the same Reviewer, which marks the PR ready on approval (L22). Researcher re-reviews with the same Reviewer, at most 2 rounds. How the pipeline re-reviews: Q3. |
| 11 | Same-author PR events | ~~Builder matches its Reviewer's review by link and id.~~ | **Superseded by main:** `skills/builder/SKILL.md` L77 already treats the Reviewer's review events as not new work and acts on its message. |
| 12 | Failure | ~~Repeating 45-minute check-ins, one retry, then ask the owner.~~ | **Superseded by main — pending owner decision (Q1):** the Builder asks its controller again when its peer is gone (L71), and the Researcher asks `Publish unreviewed` or `Stop` (`skills/researcher/SKILL.md` L21). |
| 13 | Cap & model | ~~Host-started sessions skip the cap check; `model` attribute on the reviewer `subagent-persona` block.~~ | **Superseded by main:** the controller starts every Reviewer through its own cap check, and `subagent-persona` blocks are gone. |
| 14 | Controller | Still relays nothing. | Applies: main's controller is a "matchmaker, not a relay" (`skills/controller/SKILL.md` L22). No controller change is needed. |
| 15 | Delivery | One PR and one version bump. Regenerate the persona seed history. Update the pinned tests and add new ones. | Applies. The history file is now `skills/persona-seed-history.json`. |

Out of scope:
- the Validator, Investigator and other personas;
- the console UI;
- the session-skill machinery.

## Pipeline

```mermaid
flowchart LR
  H[Builder / Researcher\nvia its controller] -->|send_message\nPR or plan| C[Reviewer session\ncoordinator]
  C --> T[triage worker]
  T -->|lens list ≤5| F1[finder: lens A]
  T --> F2[finder: lens B]
  T --> F3[finder: …]
  F1 & F2 & F3 -->|candidates\nconfidence ≥80| D[coordinator: dedup]
  D --> V1[verifier 1]
  D --> V2[verifier n]
  V1 & V2 -->|confirmed / rejected| M[coordinator: merge, rank,\ncap Minor at 5, verdict]
  M -->|PR| P[one GitHub review\nfyrd gh review, COMMENT]
  M -->|send_message| H
```

---

## Work item (single PR): multi-lens Reviewer pipeline

**Branch:** `fyrd/<builder title>` from `main`. **Depends on:** nothing.

> Steps 1, 6 and 7 below are ready to build **if the owner picks the recommended options in Q1–Q3**. Under Q1's other option, the old host-started-session steps (Builder, Researcher, Controller and skill edits) would have to be redesigned against the swarm model first. They are not in this revision; see git history at `ec71fca` for their earlier text.

### Files to change

| File | What |
|---|---|
| `skills/reviewer/SKILL.md` | Edit L52, the `You:` bullet in `# Your job` (L58), and the `# Workers` section (L68, L75, L78). Insert the new `# The pipeline` and `# Lenses` sections between `# Your job` (ends L63) and `# Workers` (L66). Keep everything else; tests pin it (see Tests). |
| `skills/persona-seed-history.json` | Regenerate with `node scripts/seed-history.mjs` **after** the persona edit is committed (the script hashes every committed version), then commit it. |
| `.claude-plugin/plugin.json` | Bump `0.2.66` to `0.2.67`, once. |
| `runtime/tests/Fyrd.Core.Tests/PersonaSwarmTests.cs` | Add the new pipeline test (see Tests). |
| `docs/session-skills.md` | L9 and L13 say the Builder asks for "a second Reviewer worker briefed to load `fyrd:review-data-modeling`". Change "a second Reviewer worker" to "the Reviewer's `data-modeling` lens" in both, so the doc matches step 1d. |

No change to `skills/builder/SKILL.md`, `skills/researcher/SKILL.md`, `skills/controller/SKILL.md`, `skills/peasant/SKILL.md` or `skills/review-data-modeling/SKILL.md` under the recommended options. Builder step 6 (L21) keeps asking for its extra workers in the same words (a test pins them, `SessionSkillSeedTests.cs` L122), and the Reviewer maps those requests onto lenses (step 1c).

Line numbers are from `main` @ `150c610`. Before editing, find each target by its quoted text, not by line number.

Never write the literals `Review request:`, `Validation request:`, `Validation failed:` or `Controller session:` in any file; `HubSeedTests` forbids them (L157, L209, L276).

### Step 1: `skills/reviewer/SKILL.md`

- [ ] **1a. L52.** Replace `Your worker never posts anything, changes code or the plan, commits, pushes or messages another session; it returns the findings.` with:

  > Your workers (triage, finders and verifiers) never post anything, change code or the plan, commit, push or message another session; they return their findings to you.

- [ ] **1b. `# Your job`, the `You:` bullet (L58).** Keep its first two sentences, which run up to `ask the owner first.`. Replace the rest, from `Start a worker \`review: <pr, branch or plan>\`` to the end of the bullet, with:

  > Then run The pipeline. Every review runs it, however small; for a trivial change it is one finder and its verifiers. When the Builder asks for a worker on the **Trust boundaries** and **Checks on the final value** items, run the `security` lens whatever triage says. When it asks for the Review data modeling checks (`fyrd:review-data-modeling`), add the `data-modeling` lens. Neither counts toward the cap of 5. On a re-review, run The pipeline on what changed since the commit you last reviewed, and add one verifier per earlier **Blocking** or **Should fix** finding, briefed to confirm whether the new head fixes it.

  Leave the other bullets of `# Your job` (L59–63) word for word: `You, on a pull request`, `Tell your Builder`, `Approve and mark ready`, the plan bullet and `Done or blocked`. They post the merged findings, which keep the format of Reviewing code and Reviewing a plan.

- [ ] **1c. Insert after `# Your job`, before `# Workers`:**

````markdown
# The pipeline

Run these stages in order. Start each pipeline worker as Workers says (`general-purpose`, `run_in_background: true`), with a `description` naming its stage (`triage: PR 42`, `find: security`, `verify: <short title>`). Its brief follows The brief in Workers, plus what its stage below lists. Start the workers of one stage in parallel and wait for all of them before the next stage.

1. **Triage** (one worker, `triage: <target>`). It reads the PR's title and description (or the plan and its input), the diff stat and file list against the base (or the plan's sections), and the repo's instruction files that apply to the changed paths. It returns:
   - the size (changed lines and files);
   - what the change touches (code, tests, error handling, a trust boundary or user input, docs or comments, prompts or config, a dbt project or warehouse SQL);
   - whether it is **trivial**: at most 20 changed lines with no logic change, such as a typo, a version bump or a comment;
   - the instruction-file paths that apply;
   - the lenses it recommends, with one line each on why.
2. **Pick the lenses** (you). From the triage result, pick at most **5** per review, plus those Your job adds:
   - **Code:** always `correctness` and `conventions`. Add the conditional code lenses whose trigger matches, most relevant first.
   - **Plan:** always `coverage` and `feasibility`. Add the conditional plan lenses whose trigger matches, most relevant first.
   - **Trivial change:** only `correctness` (code) or only `coverage` (plan).
3. **Find** (one worker per lens, `find: <lens>`). The brief gives:
   - the review target: the PR link, the branch and base, and the head commit, or the plan's path, branch and repo;
   - the input and spec links verbatim, and the PR title and description;
   - the instruction-file paths from triage;
   - the lens's text from Lenses, verbatim, with the Reviewing code or Reviewing a plan items it names, copied;
   - the Finder rules below.

   Finders read the code or plan themselves and change nothing.
4. **Filter and dedupe** (you). Drop every candidate with confidence under **80**. Merge candidates that describe the same problem at the same place: keep the highest severity and the clearest wording, and note every lens that found it.
5. **Verify** (one worker per remaining finding, `verify: <short title>`). The brief gives that one finding with its evidence, the review target and input links, the Verifier rules below, and the severity-scale bullet from the Finder rules. Run verifiers in parallel, at most 8 at a time.
6. **Merge** (you).
   - Keep only the findings a verifier `confirmed`, at the severity the verifier gives.
   - Order them **Blocking**, **Should fix**, **Minor**. Keep at most **5** Minor findings, the highest-confidence ones, and say how many you left out.
   - Collect the finders' owner questions, dedupe them and list them after the findings.
   - Collect what each finder said it did not do, for the review's "what your own review did not do".
   - Write the overall verdict: for code, whether anything is Blocking; for a plan, `ready to build` or `not yet` and why.

   Then post and report as in Your job, naming the lenses that ran in the summary.

**Finder rules** (paste into every finder brief):
- Look only through your lens; other lenses cover the rest. Review what this change adds or alters, reading the surrounding code as context.
- Don't report any of these:
  - problems that were there before this change;
  - anything a linter, formatter or type checker would catch;
  - pedantic nits and style preferences;
  - general code-quality complaints or test-coverage percentages that no repo rule or spec requires (untested new behaviour is the `tests` lens's job);
  - problems the code deliberately silences (with a comment, a suppression or an explicit TODO with an owner).
- For a plan, the change is the whole plan: report what the plan gets wrong or leaves out. "Pre-existing" means a problem in the current code that the plan neither causes nor needs to address.
- Severity scale (paste this bullet into verifier briefs too):
  - For code: **Blocking**: it would break, lose data, open a hole or fail the spec; **Should fix**: a real defect or gap with limited impact; **Minor**: worth fixing but harmless.
  - For a plan: **Blocking**: a Builder would build the wrong thing or get stuck; **Should fix**: a real gap a Builder could work around; **Minor**: wording or clarity.

  A rule elsewhere in the items you were given that sets a severity (such as Checks that fail closed) wins.
- Each candidate gives:
  - a short title;
  - severity, from the scale above;
  - confidence 0–100 (0: a guess; 25: might be real, not checked; 50: real but unsure it matters; 75: very likely real and it matters; 100: certain, with the evidence shown);
  - evidence: `file:line` for code, or the plan section name for a plan, quoting the line or rule;
  - what is wrong, and why it matters;
  - a suggested fix, or the wording to add or replace.
- Also list any question only the owner can answer, separately from the candidates, and what you did not do (code not run, areas not read).
- Return an empty list if you find nothing. That is a good result, not a failure.

**Verifier rules** (paste into every verifier brief):
- Your job is to disprove the one finding you are given.
  - Read the cited code or plan section and whatever else you need.
  - Run a command or test if that settles it: only if needed, a single targeted test, in your own `git worktree` (other verifiers run at the same time).
- Return `confirmed` only if the problem is real, is caused or exposed by this change, and matters as described. Return `rejected` with the reason if it isn't real, is pre-existing, is out of scope, or the code or plan already handles it.
- If it is confirmed, return its severity (you may lower or raise it). Use the severity scale from the Finder rules (code or plan), which is pasted into your brief. Correct its evidence or fix if they are wrong.
- For a plan, the change is the whole plan: "caused or exposed by this change" means the plan gets it wrong or leaves it out; "pre-existing" means a problem in the current code that the plan neither causes nor needs to address.
- On a re-review, a finding from an earlier round is `confirmed` if the new head still has it and `rejected` if it is fixed; name the fixing commit.

# Lenses

Each lens is the focus text for one finder. Triggers say when you pick a conditional lens. A lens that names items of Reviewing code or Reviewing a plan gets those items copied into its brief.

## Code lenses

- **correctness** (always). Logic errors, wrong conditions and off-by-ones, wrong API use, broken data flow between the changed parts and their callers, missed requirements of the spec or plan, unhandled edge cases (empty, null, large, concurrent, repeated), and regressions in behaviour the change touches. Also the Deploy-only checks and Never run items. Don't flag style or design taste.
- **conventions** (always). The Repo rules paragraph of Reviewing code, and places where the change duplicates a mechanism the repo already has. Quote the rule or point to the pattern (`file:line`) for every finding. Don't flag a convention you can't point to.
- **security** (trigger: the diff crosses a trust boundary, handles auth, permissions, secrets or tokens, user or external input, shell or SQL or path building, network calls or deserialization, or carries untrusted content into a prompt; or the Builder asked for it). The Trust boundaries, Checks on the final value, Checks that fail closed, New endpoints, Authorization tests, Privileged identities and Egress and records items. Don't flag DoS, rate limiting outside New endpoints, open redirects, or theoretical input-validation gaps without a concrete exploit path.
- **error-handling** (trigger: try/catch, error returns, retries, fallbacks, async or background work, or external calls). Failures that are swallowed, logged and ignored, or turned into wrong defaults; missing timeouts or cleanup; retries that can loop or double-apply; and error messages that hide the cause. Don't flag error handling the language or framework already provides.
- **tests** (trigger: the change adds or alters behaviour, or edits tests). The Tests that can fail and Tests that hold where they run items, plus:
  - behaviour in the change that no test proves;
  - tests that pin the wrong behaviour;
  - tests the change should have updated but didn't.

  Don't ask for coverage of trivial getters or code the change didn't touch.
- **docs** (trigger: the change edits docs, comments, README, prompts or persona text, or alters behaviour that docs describe). The True at the head item, plus instructions that contradict each other (between files, or within one prompt) and stale examples, paths or commands. Don't flag missing docs that nothing requires, or wording taste.
- **simplicity** (trigger: the change adds more than about 100 lines of logic, or new helpers or abstractions). Duplicated logic that existing code already provides (point to it), needless abstraction or indirection, dead code the change leaves behind, and clearly wasteful work (repeated I/O, quadratic loops over large inputs). Don't flag micro-optimisations or reasonable alternative designs.
- **data-modeling** (trigger: the Builder asked for the Review data modeling checks, or triage found a dbt project or warehouse SQL in the diff). Load the Review data modeling skill (`fyrd:review-data-modeling`) and run its checks within its Limits. Return its check-7 questions as owner questions. If you can't load the skill, report those checks as not run.

## Plan lenses

- **coverage** (always). Requirements in the input the plan drops or weakens, scope it adds that nobody asked for, and owner decisions it records differently from the input.
- **feasibility** (always). Steps that don't match the code as it is: wrong files, functions or line references, and missing call sites. Also conventions, repo rules or required steps it ignores or doesn't name (tests, generated files, version bumps, guards changed without a reason), and APIs or tools that don't exist or don't work as described. Check against the repo, not from memory.
- **testability** (trigger: the plan has acceptance criteria or test steps, or should have them). Acceptance criteria that are missing, vague or can't be checked. Test steps that don't prove the criteria, or that have no live run (a UI in a browser, an integration against a named test or staging instance, never production). Missing commands or expected outcomes.
- **sequencing** (trigger: more than one step, work item or PR). Missing ordering or dependencies, steps that need something a later step creates, work items too large for one PR, and stack or branch instructions that don't fit the repo's flow.
- **risk** (trigger: the plan changes data, interfaces, prompts that other sessions read, permissions, cost, a trust boundary, or anything hard to undo). Migrations and compatibility, failure modes and their handling, and edge cases. Trust boundaries crossed without saying how values are verified, rate-limited, audited and tested. Security and cost risks, rollback, and design rationale the Builder isn't told to commit. Only flag a risk the plan neither covers nor marks as accepted.
- **consistency** (trigger: the plan has more than about 150 lines, or a decisions section). Contradictions between sections, decisions left open or stated two ways, choices that contradict an earlier recorded decision without the owner's decision, and steps vague enough that two Builders would build different things.
````

- [ ] **1d. `# Workers`.** Main already starts workers as `general-purpose`, and its rule "never `"fork"`" stays. `PersonaWorkerTests` and the shared-section tests pin the section, so edit only these:
  - **L68**, first paragraph. After `…naming the unit (\`review: PR 42\`).`, replace `A unit is your task (one branch or pull request to review), or each later message that gives you new work.` with `A unit is each pipeline worker of a review (see The pipeline), or each later message that gives you work outside a review.`
  - **Busy tag (L75).** Append ` During The pipeline, keep the tag until the pipeline's last worker returns (if no candidate survives the filter, that is the last finder), and when a stage's workers have all returned, start the next stage instead of ending your turn.`
  - **Reset (L78).** Append ` During The pipeline, after a restart re-run the stage whose workers were lost, keeping results that already returned.`

### Steps 2–5 (Builder, Researcher, Controller, controller skills)

Suspended (see the note under Work item). Under Q1's recommended option there is nothing to change in them, apart from the `docs/session-skills.md` wording in Files to change. Main's flow already delivers the review to the Reviewer session and the findings back:
- Builder L21–22 and L69–77;
- Researcher L21;
- Controller Persona requests L95–103;
- `skills/peasant/SKILL.md` L50–72.

### Step 6: Tests (`runtime/tests/Fyrd.Core.Tests`)

These existing tests must still pass unchanged. If one fails, fix the persona text, not the test:
- `HubSeedTests.Reviewer_ReviewsCodeAndPlans` (L281), `Reviewer_PostsOneInlineReview_NeverApproves` (L317), and the relay-literal loops (L157, L209, L276).
- `PersonaSwarmTests.Reviewer_PostsReviewAndMarksReadyOnApproval` (L167). It pins `post the review yourself`, `mark the PR ready with \`fyrd gh ready\``, `Never mark a PR ready while such a finding is open` and `you are the same reviewer`.
- `PersonaSwarmTests` L191 (`Done: PR #<n> approved and marked ready at <sha>`), L202–234, and L244 (forbidden: `Reviewer subagent`, `# Persona subagents`, `Load the fyrd:`, `acting as its `).
- `PersonaChangeRulesTests.ReviewerDerivesTheRepoRulesAndHasTheChangeChecklist` (L155–188). It pins every checklist item, `the head commit reviewed`, `what your own review did not do` and `reply on your earlier thread`. Its order asserts need `**Repo rules.**` < `**Trust boundaries.**` < `# Reviewing a plan`. The new `# Lenses` names those items in plain words after `# Reviewing a plan`. Check that no lens text adds a bold `**Trust boundaries.**` or `**Repo rules.**` before `# Reviewing a plan`.
- `SessionSkillSeedTests` L118–141 (Builder step 6 wording; `- **Deploy-only checks.**` in the reviewer).
- `PersonaWorkerTests`, `PersonaSharedSectionsTests` and `PersonaTrustTests` for the reviewer.
- `HubSeedTests.SeedHistory_ContainsTheHashOfEveryCurrentSeed` (L77), after regenerating.

Add one test (xUnit `[Fact]`, `StringComparison.Ordinal`, following `PersonaSwarmTests`' `Def(...)` style):
- [ ] `PersonaSwarmTests.Reviewer_RunsTheLensPipeline`. The reviewer definition:
  - contains `# The pipeline`, `# Lenses`, `## Code lenses` and `## Plan lenses`;
  - contains every lens name in bold: `**correctness**`, `**conventions**`, `**security**`, `**error-handling**`, `**tests**`, `**docs**`, `**simplicity**`, `**data-modeling**`, `**coverage**`, `**feasibility**`, `**testability**`, `**sequencing**`, `**risk**`, `**consistency**`;
  - contains `under **80**`, `at most **5** per review`, `**Verify**`, `confirmed`, `rejected`, `at most 8 at a time` and `On a re-review, run The pipeline`;
  - doesn't contain `up to three workers` or `Start a worker \`review:`;
  - has `# The pipeline` after `# Your job` and before `# Workers`.

### Step 7: Regenerate, bump, run

- [ ] Commit the persona and doc edits first. Then run `node scripts/seed-history.mjs`. It reads `git log` for each persona file, so it only sees committed versions. Commit `skills/persona-seed-history.json`. Re-run it and commit after every later commit that touches `skills/*/SKILL.md` persona files, including fix rounds.
- [ ] Bump `.claude-plugin/plugin.json` `version` to `0.2.67`, once for the PR. On a version conflict, bump past both sides (CLAUDE.md).
- [ ] Run `dotnet test runtime/Fyrd.sln`. The baseline at `150c610` is Core 869 passed and Server 224 passed. After the change everything passes, with Core at 870.
- [ ] Run `node --test "scripts/*.test.mjs"`. Baseline at `150c610`: 70 passed.
- [ ] Follow the Builder flow: validate, then ask for the Reviewer. This PR's own review runs on the **old** single-worker flow, because the Reviewer session runs the plugin from its environment snapshot.

### Acceptance criteria

1. `skills/reviewer/SKILL.md` has `# The pipeline` between `# Your job` and `# Workers`, with the six stages:
   - triage, pick, find, filter and dedupe, verify, and merge;
   - triage, find and verify run as `general-purpose` workers; pick, filter and merge are done by the coordinator;
   - the thresholds: confidence 80, at most 5 finders (plus those the Builder asks for), Minor capped at 5, at most 8 verifiers at a time.
2. `# Lenses` has the 8 code lenses (the owner's 7 plus `data-modeling`, pending Q2) and the 6 plan lenses as written above. Each has its focus, what not to flag, and its trigger (or "always"). Together the lenses name every item of the Reviewer's Reviewing code checklist.
3. The Reviewer no longer says "up to three workers". The Builder's requests for a trust-boundary worker or the data modeling checks turn into the `security` and `data-modeling` lenses.
4. A re-review runs the pipeline on the delta since the last reviewed commit, plus one verifier per earlier Blocking or Should fix finding.
5. Posting, `Tell your Builder`, approve-and-mark-ready, the plan report to the Researcher and the `Done:` / `Blocked:` lines are unchanged.
6. `skills/persona-seed-history.json` is regenerated, `plugin.json` is at `0.2.67`, and all .NET and node tests pass, including the new one.
7. None of the forbidden relay literals appear anywhere.

### Manual smoke test

After merge, refresh as CLAUDE.md says (marketplace update, `claude plugin update fyrd@fyrd`, `/reload-plugins`, `/fyrd:down`, `/fyrd:up`, then a new environment snapshot).

1. **Owner-started review.** Ask the Controller "Review PR <url>" for a small open PR with no live Builder. Expect:
   - one `reviewer-…` session whose events show a `triage:` worker, then 2–5 `find:` workers (1 if triage calls it trivial), then `verify:` workers;
   - one GitHub review with `event: COMMENT` whose summary lists the lenses.
2. **Builder self-review.** Give the Controller a small build task. After validation passes, expect:
   - the Builder asks for a reviewer, and the introduced Reviewer runs the pipeline and posts;
   - the Builder fixes the findings, and the re-review shows `find:` workers on the delta plus `verify:` workers for the earlier findings;
   - on approval, the Reviewer marks the PR ready.
3. **Researcher plan review.** Run a small research request. Expect plan lenses (`find: coverage`, `find: feasibility`, …), findings delivered to the Researcher by message, and nothing posted on GitHub.
4. **dbt diff (if a dbt repo is at hand).** Expect a `find: data-modeling` worker that loads `fyrd:review-data-modeling`.

---

## Risks

| Risk | Mitigation |
|---|---|
| **Cost and time.** Triage, up to 5 finders (plus requested ones) and one verifier per finding can mean 10–20+ agent runs per review, about 15× the tokens of a chat. Re-reviews add a verifier per earlier finding. | Triage scaling (trivial changes get 1 finder); the confidence-80 filter and dedup before verification; at most 8 verifiers at a time. Watch the first reviews and tune the thresholds (a persona change in the repo; owners can no longer edit persona text in Settings). |
| **Verifier count on noisy reviews.** Verifying every finding (owner's choice) scales with the number of candidates. | Dedup happens before verification. If cost becomes a problem, a follow-up could batch Minor findings into one verifier. |
| **Larger Reviewer prompt.** The reviewer persona grows from about 3,500 to about 5,500 words, in the Reviewer's system prompt only (no other persona carries it any more). | Accepted. It isn't a session skill, so the 1,500-word skill cap doesn't apply. |
| **Checklist split across lenses.** An item of Reviewing code that no lens names would go unchecked. | Acceptance criterion 2 and the order asserts in `PersonaChangeRulesTests`. A reviewer of this PR checks the mapping item by item. |
| **Snapshot lag.** Sessions run the plugin from their environment's snapshot, so the new pipeline reaches Reviewers only after a new snapshot. | Part of the documented refresh (CLAUDE.md). |
| **Trivial changes skip `conventions`.** A trivial change runs only `correctness`, so a typo PR that misses a required step (such as the `plugin.json` bump) goes unflagged. | Owner's choice for v1; see Open items. |

## Open items

- The thresholds (80, 5 finders, 5 Minor, 8 concurrent verifiers) are starting values. Tune them after real use.
- Trivial changes get only `correctness` (or `coverage`), so the `conventions` lens is skipped on them. The owner may want trivial code changes to run `correctness` + `conventions` instead.
- Whether to add a Fyrd-specific lens later (persona-prose consistency, test pins and seed history). Not in v1.

## Refresh: questions for the owner

**Q1. Hand-off model.** Main now has the controller introduce one Reviewer session per work item. The Builder or Researcher works with it directly, re-reviews go to the same Reviewer, and the Reviewer marks the PR ready (#85, #53). This plan's decisions 8 (second half), 9, 11, 12 and 13 had the host start a new Reviewer session for each review instead.
- **Adopt main's model (recommended).** Drop those decisions and their steps. The pipeline then runs inside the controller-introduced Reviewer, with no Builder, Researcher or Controller changes.
- **Keep host-started sessions.** This reverses the swarm design. It breaks the "Same type only / ask your controller" rule in every persona and the tests that pin it (`PersonaSwarmTests` L140–149, L244–255), and it needs a new design pass.

**Q2. Lenses vs the Reviewer's new checklist.** Main added a large Reviewing code checklist: Repo rules, then Trust boundaries through Never run. It also added the Builder's requests for a trust-boundary worker and a data-modeling worker (#68, #70, #84).
- **Map them onto lenses (recommended).** This is what step 1 does:
  - Repo rules → `conventions`;
  - the boundary items → `security`;
  - the test items → `tests`;
  - True at the head → `docs`;
  - Deploy-only and Never run → `correctness`;
  - plus a new 8th code lens, `data-modeling`, that loads `fyrd:review-data-modeling`.

  Builder requests force `security` or `data-modeling` on, outside the cap.
- **Give every finder the whole checklist.** Keep the 7 lenses as first written, and have each finder apply the full checklist besides its lens. This is simpler, but finders overlap more and cost more.

**Q3. Re-reviews.** Main re-reviews with the same Reviewer, which reviews only what changed since its last reviewed commit, with earlier findings to confirm.
- **Pipeline on the delta (recommended).** Run triage, finders and verifiers on the delta, plus one verifier per earlier Blocking or Should fix finding.
- **Single worker for re-reviews.** Re-reviews keep the single-worker flow, and only first reviews run the pipeline. This is cheaper, but a fix gets less scrutiny than the original change.

## Review history

- **Round 1** (Reviewer subagent): 3 Blocking, 6 Should fix, 8 Minor. Changes:
  - Pipeline workers became `general-purpose` (fresh context), and `# Workers` was edited to fit a multi-stage pipeline (B1, B2).
  - Failure handling stopped killing slow Reviewers (B3; owner: wait indefinitely).
  - Stacks are reviewed in parallel (S1).
  - The finder and verifier rules were clarified for test coverage and for plans, and owner questions now flow from finders to the report (S2–S4).
  - Seed history is regenerated after every persona commit (S5).
  - The Researcher text was given in full (S6).
  - Minor fixes M1–M6 and M8. M7 was kept as the owner decided.
- **Round 2** (fresh Reviewer subagent): 0 Blocking, 3 Should fix, 5 Minor. Changes:
  - `failed` now wins over a stale busy tag, and "idle" is defined (S1).
  - A plan severity scale was added (S2).
  - Stack fixes start bottom-up after every review (S3).
  - Wording fixes M1–M5.
- **Refreshed against main @ `150c610` (2026-12-01).** Repo changes since `0b2a277` that matter here:
  - Personas moved to plugin skills (`personas/hub/*.md` → `skills/<id>/SKILL.md`, #63). Seed history moved to `skills/persona-seed-history.json`. Owners edit only the model in Settings (#64).
  - Workers start as `general-purpose`, not forks (#53).
  - Persona subagents were removed, and Validator, Reviewer and Investigator became controller-introduced peer sessions (#54, #71, #85 controller swarms).
  - The Reviewer keeps context across rounds, re-reviews the delta, and marks approved PRs ready.
  - The Reviewer's Repo rules and change checklist were added (#68, #77, #84), as were the `review-data-modeling` and `validate-dbt` session skills (#69, #70).
  - `fyrd gh` replaces the GitHub MCP tools (#84).
  - `plugin.json` is now 0.2.66.
  - Baselines at `150c610`: Core 869, Server 224, node 70.

  Changes in the plan:
  - Every path, line reference and pinned string was updated to the skill files.
  - Decisions 8 (second half), 9, 11, 12 and 13 are marked superseded pending Q1, and Steps 2–5 (Builder, Researcher, Controller and skill edits) are suspended. Under Q1's recommended answer they would be dropped.
  - The `Report to:` mechanism, the `model` attribute and the check-ins were removed. The pipeline reports through main's existing `Tell your Builder`, plan and `Done:` bullets.
  - Lenses were mapped onto the new Reviewer checklist, and a `data-modeling` lens was added (pending Q2).
  - A re-review rule was added (pending Q3).
  - Tests now name the current test files, and there is one new test in `PersonaSwarmTests`.
  - The version bump is now 0.2.66 → 0.2.67.
  - `docs/session-skills.md` was added to the files to change.
