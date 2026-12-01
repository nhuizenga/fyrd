# Multi-lens Reviewer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Refreshed against `main` @ `c4f84c2` (2026-12-01; first refreshed at `150c610`).** Main moved 27 commits since this plan was first written (`0b2a277`, 2026-11-17): personas are now plugin skills (`skills/<id>/SKILL.md`), workers start as `general-purpose` agents, and the Reviewer is a peer session the controller introduces to a Builder or Researcher, kept across rounds. The owner chose to adopt main's review model, map the Reviewer's checklist onto lenses and run the pipeline on re-reviews. So this PR changes only the Reviewer persona, one doc and the tests.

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

**Single pull request.** One PR from a new branch off `main`, with one `.claude-plugin/plugin.json` bump from `0.2.67` to `0.2.68` (the repo bumps patch versions per PR; CLAUDE.md, Plugin versioning).

---

## Decisions (settled with the owner)

| # | Decision | Choice |
|---|---|---|
| 1 | Scope | Code review and plan review. Builder self-review uses the new flow too: a Builder's review is always its controller-introduced Reviewer session, so it gets the pipeline automatically. |
| 2 | Optimise for | Balanced: coverage from lenses, precision from confidence filtering plus verification, a hard cap on cost. |
| 3 | Structure | One Reviewer persona (`skills/reviewer/SKILL.md`) as the coordinator, plus a lens library inside it (`# Lenses`). No new persona files; the persona id list is unchanged. |
| 4 | Verify | Finders score confidence 0–100. Drop anything under 80. **Every** remaining unique finding, Minor included, gets one adversarial verifier. |
| 5 | Scale | Triage-scaled. Always-on lenses: code = correctness + conventions; plan = coverage + feasibility. Conditional lenses come from triage. A trivial change gets 1 finder. Hard cap of 5 finders per review, plus any lens the Builder asks for. This replaces "up to three workers split by area" (`skills/reviewer/SKILL.md` L58). |
| 6 | Lenses | Code (8): correctness, conventions, security, error-handling, tests, docs, simplicity, data-modeling. Plan (6): coverage, feasibility, testability, sequencing, risk, consistency. The Reviewing code checklist is mapped onto them (owner, 2026-12-01): Repo rules → `conventions`; Trust boundaries, Checks on the final value, Checks that fail closed, New endpoints, Authorization tests, Privileged identities, Egress and records → `security`; the test items → `tests`; True at the head → `conventions` for the PR title and body and, in a stack, what each PR contains (always on), and `docs` for comments, messages and docs; Deploy-only checks and Never run → `correctness`. A change that is itself a check (a lint, a CI gate, or a guard or helper whose answer lets something proceed) triggers `security`, so Checks that fail closed always runs on it. The Builder's request for a trust-boundary worker forces `security` on, and its request for the data modeling checks forces `data-modeling` on, both outside the cap. A lens the Builder asked for stays on in that PR's re-reviews whenever triage finds the delta matches that lens's trigger (owner, 2026-12-01). |
| 7 | Models | Every stage inherits the Reviewer session's model (set in Settings › Personas). No per-stage overrides. |
| 8 | Where the fan-out runs | In the Reviewer session, which is a peer session the controller introduces to the Builder or Researcher (main's swarm model, #85). The Reviewer coordinator starts the pipeline workers; no other session changes. (owner, 2026-12-01) |
| 9 | Lifecycle | Main's: one Reviewer per work item (one per stack for a Builder, `skills/builder/SKILL.md` L21), kept across rounds ("you are the same reviewer"). Nothing in this plan starts or archives Reviewer sessions. (owner, 2026-12-01) |
| 10 | Rounds | Main's: the Builder's Reviewer reviews, the Builder fixes, then up to two re-reviews by the same Reviewer, which marks the PR ready on approval (`skills/builder/SKILL.md` L22). The Researcher re-reviews with the same Reviewer, at most 2 rounds. |
| 11 | Re-reviews | The pipeline runs on what changed since the commit last reviewed, plus one verifier per earlier finding that is still open, of **every** severity, Minor included (owner, 2026-12-01), briefed to confirm whether the new head fixes it. A finding that an earlier re-review already confirmed fixed and resolved is re-verified only if the new commits touch its lines (owner, 2026-12-01). These verifiers run alongside stage 5's and count within its limit of 8. `rejected` means fixed: the Reviewer names the fixing commit and resolves the thread. `confirmed` means still open. This fits main's re-review, approve and mark-ready bullets, which are unchanged. (owner, 2026-12-01) |
| 12 | Reporting and failure | Main's existing steps: the Reviewer posts with `fyrd gh review` and reports through `Tell your Builder`, the plan bullet and the `Done:` / `Blocked:` lines. A Builder whose Reviewer is gone asks its controller again (`skills/builder/SKILL.md` L71); a Researcher asks `Publish unreviewed` or `Stop` (`skills/researcher/SKILL.md` L21). Same-author PR review events are already handled (`skills/builder/SKILL.md` L77). (owner, 2026-12-01) |
| 13 | Session cap | The controller starts every Reviewer through its own cap check (main). The pipeline adds workers, not sessions. (owner, 2026-12-01) |
| 14 | Controller | Still relays nothing: main's controller is a "matchmaker, not a relay" (`skills/controller/SKILL.md` L22). No controller change. |
| 15 | Delivery | One PR and one version bump (0.2.67 → 0.2.68). Regenerate `skills/persona-seed-history.json`. Keep the pinned tests green and add one new test. |

Out of scope:
- the Validator, Investigator and other personas;
- the console UI;
- the session-skill machinery.

## Pipeline

```mermaid
flowchart LR
  H[Builder / Researcher\nintroduced by its controller] -->|send_message\nPR or plan| C[Reviewer session\ncoordinator]
  C --> T[triage worker]
  T -->|lens list ≤5\n+ requested lenses| F1[finder: lens A]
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

### Files to change

| File | What |
|---|---|
| `skills/reviewer/SKILL.md` | Edit L52, L56, the `You:` bullet in `# Your job` (L58), and the first paragraph of `# Workers` (L68 only). Insert the new `# The pipeline` and `# Lenses` sections between `# Your job` (ends L63) and `# Workers` (L66). Keep everything else; tests pin it (see Tests). |
| `skills/persona-seed-history.json` | Regenerate with `node scripts/seed-history.mjs` **after** the persona edit is committed (the script hashes every committed version), then commit it. |
| `.claude-plugin/plugin.json` | Bump `0.2.67` to `0.2.68`, once. |
| `runtime/tests/Fyrd.Core.Tests/PersonaSwarmTests.cs` | Add the new pipeline test (see Tests). |
| `docs/session-skills.md` | L9, L13 and L19 (exact wording in step 1e). They say the Builder asks its controller for "a second Reviewer worker"; on main the Builder asks its Reviewer, whose `data-modeling` finder loads the skill. |
| `skills/review-data-modeling/SKILL.md` | Stale text: the `description` (L3) and L8 say "a second Reviewer" that the Builder starts "in step 7". Change both to say the Reviewer's `data-modeling` finder runs these checks (exact wording in step 1e). Keep the description's `Use when your brief asks for them, as a Builder's step 7 does for a diff that touches a dbt project`: `SessionSkillSeedTests` L74 pins it. |

No change to `skills/builder/SKILL.md`, `skills/researcher/SKILL.md`, `skills/controller/SKILL.md` or `skills/peasant/SKILL.md`: main's flow already delivers the review to the Reviewer session and the findings back (Builder L21–22 and L69–77, Researcher L21, Controller Persona requests L95–103, `skills/peasant/SKILL.md` L50–75). Builder step 6 (L21) keeps asking for its extra workers in the same words (a test pins them, `SessionSkillSeedTests.cs` L122), and the Reviewer maps those requests onto lenses (steps 1b and 1c).

Line numbers are from `main` @ `c4f84c2`. Before editing, find each target by its quoted text, not by line number.

Never write the literals `Review request:`, `Validation request:`, `Validation failed:` or `Controller session:` in any file. Persona files forbid them (`HubSeedTests` L157, L209 and L276 check the controller, builder and validator; `HubSkillsTests` L199 checks the peasant skill); none of these tests reads the reviewer, so keep them out of it by hand.

### Step 1: `skills/reviewer/SKILL.md`

- [ ] **1a. L52.** Replace `Your worker never posts anything, changes code or the plan, commits, pushes or messages another session; it returns the findings.` with:

  > Your workers (triage, finders and verifiers) never post anything, change code or the plan, commit, push or message another session; they return their findings to you.

- [ ] **1a2. L56.** In `You are the coordinator; a worker (see Workers) does the reviewing, and you post or report the review.`, replace `a worker (see Workers) does the reviewing` with `workers (see The pipeline) do the reviewing`. No test pins it.

- [ ] **1b. `# Your job`, the `You:` bullet (L58).** Keep its first two sentences, which run up to `ask the owner first.`. Replace the rest, from `Start a worker \`review: <pr, branch or plan>\`` to the end of the bullet, with:

  > Then run The pipeline. Every review runs it, however small; for a trivial change it is one finder and its verifiers. When the Builder asks for a worker on the **Trust boundaries** and **Checks on the final value** items, run the `security` lens whatever triage says. When it asks for the Review data modeling checks (`fyrd:review-data-modeling`), add the `data-modeling` lens. Neither counts toward the cap of 5. On a re-review, run The pipeline on what changed since the commit you last reviewed, and add one verifier per earlier finding that is still open, of every severity, Minor included, briefed to confirm whether the new head fixes it; a finding that an earlier re-review already confirmed fixed and resolved gets one only if the new commits touch its lines. A lens the Builder asked for stays on in that PR's re-reviews whenever triage finds the delta matches that lens's trigger.

  Leave the other bullets of `# Your job` (L59–63) word for word: `You, on a pull request`, `Tell your Builder`, `Approve and mark ready`, the plan bullet and `Done or blocked`. They post the merged findings, which keep the format of Reviewing code and Reviewing a plan.

- [ ] **1c. Insert after `# Your job`, before `# Workers`:**

````markdown
# The pipeline

Run these stages in order. Start each pipeline worker as Workers says (`general-purpose`, `run_in_background: true`), with a `description` naming its stage (`triage: PR 42`, `find: security`, `verify: <short title>`). Its brief follows The brief in Workers, plus what its stage below lists. Start the workers of one stage in parallel and wait for all of them before the next stage. Keep the busy tag (see Workers) set from the triage worker until the review's last worker returns (if no candidate survives the filter and there is no earlier finding to re-verify, that is the last finder); when a stage's workers have all returned, start the next stage in the same turn instead of ending it. If this session's worker process restarts during a review, re-run the stage whose workers were lost, keeping the results that already returned.

1. **Triage** (one worker, `triage: <target>`). It reads the PR's title and description (or the plan and its input), the diff stat and file list against the base (or the plan's sections), and the repo's instruction files that apply to the changed paths. It returns:
   - the size (changed lines and files);
   - what the change touches (code, tests, error handling, a trust boundary or user input, a check (a lint, CI gate, or guard or helper whose answer lets something proceed), docs or comments, prompts or config, a dbt project or warehouse SQL);
   - whether it is **trivial**: at most 20 changed lines with no logic change, such as a typo, a version bump or a comment;
   - the instruction-file paths that apply;
   - the lenses it recommends, with one line each on why.
2. **Pick the lenses** (you). From the triage result, pick at most **5** per review, plus those Your job adds:
   - **Code:** always `correctness` and `conventions`. Add the conditional code lenses whose trigger matches, most relevant first. When triage says the change is itself a check, `security` is always among them.
   - **Plan:** always `coverage` and `feasibility`. Add the conditional plan lenses whose trigger matches, most relevant first.
   - **Trivial change:** only `correctness` (code) or only `coverage` (plan).
3. **Find** (one worker per lens, `find: <lens>`). The brief gives:
   - the review target: the PR link, the branch and base, and the head commit, or the plan's path, branch and repo; on a re-review, also the commit you last reviewed, as the base to diff from;
   - the input and spec links verbatim, and the PR title and description;
   - the instruction-file paths from triage;
   - the lens's text from Lenses, verbatim, with the Reviewing code or Reviewing a plan items it names, copied, and for code the sentence before the checklist (`Also check each of these that the change touches, and report a miss as a finding (say nothing about the ones that don't apply):`);
   - the Finder rules below.

   Finders read the code or plan themselves, in their own `git worktree` or with `git show` (other finders run at the same time), and change nothing.
4. **Filter and dedupe** (you). Drop every candidate with confidence under **80**. Merge candidates that describe the same problem at the same place: keep the highest severity and the clearest wording, and note every lens that found it.
5. **Verify** (one worker per remaining finding, `verify: <short title>`). The brief gives that one finding with its evidence, the review target and input links, the Verifier rules below, and the severity-scale bullet from the Finder rules. Run verifiers in parallel, at most 8 at a time. On a re-review, the verifiers for earlier findings (those still open, and resolved ones whose lines the new commits touch) start alongside these (or alone, if none survived) and count within the same limit of 8; each one's brief gives the finding and the head commit it was found at. A verifier of a `data-modeling` finding gets the Review data modeling skill's Limits copied into its brief (load `fyrd:review-data-modeling` to copy them; if you can't, tell the verifier to run nothing), and runs nothing they don't allow.
6. **Merge** (you).
   - Keep only the findings a verifier `confirmed`, at the severity the verifier gives.
   - Order them **Blocking**, **Should fix**, **Minor**. Keep at most **5** Minor findings, the highest-confidence ones, and say how many you left out.
   - Collect the finders' owner questions, dedupe them and list them after the findings.
   - Collect what each finder said it did not do, for the review's "what your own review did not do".
   - On a re-review, list every earlier finding you re-verified with its verifier's result (earlier findings already resolved and not re-verified stay resolved and need no reply): `rejected` means fixed (name the fixing commit and resolve its thread as Your job says), `confirmed` means still open (say what is still wrong on its thread).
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
- On a re-review, the change is what changed since the commit last reviewed.
- For a plan, the change is the whole plan: report what the plan gets wrong or leaves out. "Pre-existing" means a problem in the current code that the plan neither causes nor needs to address. On a re-review, the change is what changed in the plan since the commit last reviewed.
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
- On a re-review, a finding from an earlier round is `confirmed` if the new head still has it and `rejected` if it is fixed; name the fixing commit. For such a finding, "this change" is the whole PR (or plan) against its base, not only the delta, and its brief gives the head commit it was found at.

# Lenses

Each lens is the focus text for one finder. Triggers say when you pick a conditional lens. A lens that names items of Reviewing code or Reviewing a plan gets those items copied into its brief.

## Code lenses

- **correctness** (always). Logic errors, wrong conditions and off-by-ones, wrong API use, broken data flow between the changed parts and their callers, missed requirements of the spec or plan, unhandled edge cases (empty, null, large, concurrent, repeated), and regressions in behaviour the change touches. Also the Deploy-only checks and Never run items. Don't flag style or design taste.
- **conventions** (always). The Repo rules paragraph of Reviewing code, places where the change duplicates a mechanism the repo already has, and the True at the head item for the PR title and body and, in a stack, what each PR contains. Quote the rule or point to the pattern (`file:line`) for every finding. Don't flag a convention you can't point to.
- **security** (trigger: the diff crosses a trust boundary, handles auth, permissions, secrets or tokens, user or external input, shell or SQL or path building, network calls or deserialization, or carries untrusted content into a prompt; or the change is itself a check (a lint, a CI gate, or a guard or helper whose answer lets something proceed); or the Builder asked for it). The Trust boundaries, Checks on the final value, Checks that fail closed, New endpoints, Authorization tests, Privileged identities and Egress and records items. Don't flag DoS, rate limiting outside New endpoints, open redirects, or theoretical input-validation gaps without a concrete exploit path.
- **error-handling** (trigger: try/catch, error returns, retries, fallbacks, async or background work, or external calls). Failures that are swallowed, logged and ignored, or turned into wrong defaults; missing timeouts or cleanup; retries that can loop or double-apply; and error messages that hide the cause. Don't flag error handling the language or framework already provides.
- **tests** (trigger: the change adds or alters behaviour, or edits tests). The Tests that can fail and Tests that hold where they run items, plus:
  - behaviour in the change that no test proves;
  - tests that pin the wrong behaviour;
  - tests the change should have updated but didn't.

  Don't ask for coverage of trivial getters or code the change didn't touch.
- **docs** (trigger: the change edits docs, comments, README, prompts or persona text, or alters behaviour that docs describe). The True at the head item for comments, messages and docs (the PR title and body are `conventions`'), plus instructions that contradict each other (between files, or within one prompt) and stale examples, paths or commands. Don't flag missing docs that nothing requires, or wording taste.
- **simplicity** (trigger: the change adds more than about 100 lines of logic, or new helpers or abstractions). Duplicated logic that existing code already provides (point to it), needless abstraction or indirection, dead code the change leaves behind, and clearly wasteful work (repeated I/O, quadratic loops over large inputs). Don't flag micro-optimisations or reasonable alternative designs.
- **data-modeling** (trigger: the Builder asked for the Review data modeling checks, or triage found a dbt project or warehouse SQL in the diff). Load the Review data modeling skill (`fyrd:review-data-modeling`) and run its checks within its Limits. Its check 5 applies the Deploy-only checks item, copied into this brief. Return each check's findings as Finder rules candidates (not in the format the skill's Report names), and its check-7 questions as owner questions. If you can't load the skill, report those checks as not run.

## Plan lenses

- **coverage** (always). Requirements in the input the plan drops or weakens, scope it adds that nobody asked for, and owner decisions it records differently from the input.
- **feasibility** (always). Steps that don't match the code as it is: wrong files, functions or line references, and missing call sites. Decisions left open, or steps vague enough that two Builders would build different things. Also conventions, repo rules or required steps it ignores or doesn't name (tests, generated files, version bumps, guards changed without a reason), a conflict between a repo rule and the input that the owner didn't settle, a choice that contradicts an earlier recorded decision (in the repo's decision records) without the owner's decision, and APIs or tools that don't exist or don't work as described. Check against the repo, not from memory.
- **testability** (trigger: the plan has acceptance criteria or test steps, or should have them). Acceptance criteria that are missing, vague or can't be checked. Test steps that don't prove the criteria, or that have no live run (a UI in a browser, an integration against a named test or staging instance, never production). Missing commands or expected outcomes.
- **sequencing** (trigger: more than one step, work item or PR). Missing ordering or dependencies, steps that need something a later step creates, work items too large for one PR, and stack or branch instructions that don't fit the repo's flow.
- **risk** (trigger: the plan changes data, interfaces, prompts that other sessions read, permissions, cost, a trust boundary, or anything hard to undo). Migrations and compatibility, failure modes and their handling, and edge cases. Trust boundaries crossed without saying how values are verified, how the new path is rate-limited, audited and tested with a valid identity against someone else's resource, and what privileged identities may do. Security and cost risks, rollback, and design rationale the Builder isn't told to commit. Only flag a risk the plan neither covers nor marks as accepted.
- **consistency** (trigger: the plan has more than about 150 lines, or a decisions section). Contradictions between sections, decisions stated two ways, and choices that contradict an earlier recorded decision without the owner's decision.
````

- [ ] **1d. `# Workers`.** Main already starts workers as `general-purpose`, and its rule "never `"fork"`" stays. `PersonaSharedSectionsTests.Workers_IsIdenticalAfterItsOpeningParagraph_ApartFromTheRoleName` requires everything after the opening paragraph to match the Builder's, so edit only the opening paragraph (L68). The busy-tag and restart rules for the pipeline live in `# The pipeline`'s opening paragraph instead (step 1c):
  - **L68.** After `…naming the unit (\`review: PR 42\`).`, replace `A unit is your task (one branch or pull request to review), or each later message that gives you new work.` with `A unit is each pipeline worker of a review (see The pipeline), or each later message that gives you work outside a review.`
  - Leave the Busy tag (L75) and Reset (L78) bullets, and every other bullet, word for word.

- [ ] **1e. Data-modeling docs.** Replace, in `docs/session-skills.md`:
  - L9, the Holds cell's opening `The checks a second Reviewer runs on a dbt or warehouse diff` with `The checks the Reviewer's \`data-modeling\` lens runs on a dbt or warehouse diff`.
  - L9, the last cell's ending `the Builder asks its controller for a second Reviewer worker briefed to load it, and the re-review does the same` with `the Builder asks its Reviewer for these checks, and the Reviewer's \`data-modeling\` finder loads it, in re-reviews too`.
  - L19, `and Review data modeling only the Builder, which decides when a Reviewer runs it.` with `and Review data modeling only the Builder; the Reviewer's persona names the skill itself, for its \`data-modeling\` lens.`
  - L13, `and in step 6 the Builder asks its controller for a second Reviewer worker briefed to load \`fyrd:review-data-modeling\`.` with `and in step 6 the Builder asks its Reviewer for these checks, whose \`data-modeling\` finder is briefed to load \`fyrd:review-data-modeling\`.`

  And in `skills/review-data-modeling/SKILL.md`:
  - L3 `description`: replace `the checks a second Reviewer runs on a dbt or warehouse diff` with `the checks the Reviewer's data-modeling finder runs on a dbt or warehouse diff`. Leave the rest of the description word for word: `SessionSkillSeedTests.EachDescription_NamesItsSection_AndSaysWhenToLoadIt` (L74) pins `Use when your brief asks for them, as a Builder's step 7 does for a diff that touches a dbt project`.
  - L8: replace `Checks for the second Reviewer that the Builder starts in step 7 on a PR` with `Checks for the Reviewer's data-modeling finder, which runs them when the Builder asks for them in step 6 or triage finds a dbt project or warehouse SQL in the diff (and in that PR's re-reviews) on a PR`.

  Check afterwards that `SessionSkillSeedTests` still passes; besides the L74 description pin it checks the skill's `roles` and Builder step 6.

### Step 2: Tests (`runtime/tests/Fyrd.Core.Tests`)

These existing tests must still pass unchanged. If one fails, fix the persona text, not the test:
- `HubSeedTests.Reviewer_ReviewsCodeAndPlans` (L281) and `Reviewer_PostsOneInlineReview_NeverApproves` (L317).
- `PersonaSwarmTests.Reviewer_PostsReviewAndMarksReadyOnApproval` (L167). It pins `post the review yourself`, `mark the PR ready with \`fyrd gh ready\``, `Never mark a PR ready while such a finding is open` and `you are the same reviewer`.
- `PersonaSwarmTests` L191 (`Done: PR #<n> approved and marked ready at <sha>`), L202–234, and L244 (forbidden: `Reviewer subagent`, `# Persona subagents`, `Load the fyrd:`, `acting as its `).
- `PersonaChangeRulesTests.ReviewerDerivesTheRepoRulesAndHasTheChangeChecklist` (L155–188). It pins every checklist item, `the head commit reviewed`, `what your own review did not do` and `reply on your earlier thread`. Its order asserts need `**Repo rules.**` < `**Trust boundaries.**` < `# Reviewing a plan`. The new `# Lenses` names those items in plain words after `# Reviewing a plan`. Check that no lens text adds a bold `**Trust boundaries.**` or `**Repo rules.**` before `# Reviewing a plan`.
- `SessionSkillSeedTests` L74 (the review-data-modeling description's `as a Builder's step 7 does` clause, which step 1e keeps) and L118–141 (Builder step 6 wording; `- **Deploy-only checks.**` in the reviewer).
- `PersonaSharedSectionsTests.Workers_IsIdenticalAfterItsOpeningParagraph_ApartFromTheRoleName` (L92–109): everything in `# Workers` after its opening paragraph must match the Builder's, which is why step 1d edits only L68.
- `PersonaWorkerTests`, the other `PersonaSharedSectionsTests` and `PersonaTrustTests` for the reviewer.
- `PersonaChangeRulesTests`' order asserts hold as described above; this was confirmed by applying step 1 to a scratch copy of main.
- `HubSeedTests.SeedHistory_ContainsTheHashOfEveryCurrentSeed` (L77), after regenerating.

Add one test (xUnit `[Fact]`, `StringComparison.Ordinal`, following `PersonaSwarmTests`' `Def(...)` style):
- [ ] `PersonaSwarmTests.Reviewer_RunsTheLensPipeline`. The reviewer definition:
  - contains `# The pipeline`, `# Lenses`, `## Code lenses` and `## Plan lenses`;
  - contains every lens name in bold: `**correctness**`, `**conventions**`, `**security**`, `**error-handling**`, `**tests**`, `**docs**`, `**simplicity**`, `**data-modeling**`, `**coverage**`, `**feasibility**`, `**testability**`, `**sequencing**`, `**risk**`, `**consistency**`;
  - contains `under **80**`, `at most **5** per review`, `**Verify**`, `confirmed`, `rejected`, `at most 8 at a time` and `On a re-review, run The pipeline`;
  - doesn't contain `up to three workers` or `Start a worker \`review:`;
  - has `# The pipeline` after `# Your job` and before `# Workers`.

### Step 3: Regenerate, bump, run

- [ ] Commit the persona and doc edits first. Then run `node scripts/seed-history.mjs`. It reads `git log` for each persona file, so it only sees committed versions. Commit `skills/persona-seed-history.json`. Re-run it and commit after every later commit that touches `skills/*/SKILL.md` persona files, including fix rounds.
- [ ] Bump `.claude-plugin/plugin.json` `version` to `0.2.68`, once for the PR. On a version conflict, bump past both sides (CLAUDE.md).
- [ ] Run `dotnet test runtime/Fyrd.sln`. The baseline at `c4f84c2` is Core 870 passed and Server 226 passed. After the change everything passes: Core 871 (the new test), Server 226. This was confirmed by applying step 1 and the new test to a scratch copy of main.
- [ ] Run `node --test "scripts/*.test.mjs"`. Baseline at `c4f84c2`: 70 passed.
- [ ] Follow the Builder flow: validate, then ask for the Reviewer. This PR's own review runs on the **old** single-worker flow: a Reviewer's persona text is copied into its `append_system_prompt` by the Controller that starts it, and the Controller got that text from the local console's `skills/` at `/fyrd:up`. Only Reviewers that a Controller launched after `/fyrd:down` and `/fyrd:up` on the merged plugin run the pipeline.

### Acceptance criteria

1. `skills/reviewer/SKILL.md` has `# The pipeline` between `# Your job` and `# Workers`, with the six stages:
   - triage, pick, find, filter and dedupe, verify, and merge;
   - triage, find and verify run as `general-purpose` workers; pick, filter and merge are done by the coordinator;
   - the thresholds: confidence 80, at most 5 finders (plus those the Builder asks for), Minor capped at 5, at most 8 verifiers at a time.
2. `# Lenses` has the 8 code lenses and the 6 plan lenses as written above. Each has its focus, what not to flag, and its trigger (or "always"). Together the lenses name every item of the Reviewer's Reviewing code checklist, and the plan lenses together cover every bullet of Reviewing a plan.
3. The Reviewer no longer says "up to three workers". The Builder's requests for a trust-boundary worker or the data modeling checks turn into the `security` and `data-modeling` lenses.
4. A re-review runs the pipeline on the delta since the last reviewed commit, plus one verifier per earlier finding still open, of every severity (and per resolved one whose lines the new commits touch); the merge lists each re-verified finding as fixed (with the fixing commit, thread resolved) or still open. A lens the Builder asked for stays on in that PR's re-reviews whenever triage finds the delta matches that lens's trigger.
5. Posting, `Tell your Builder`, approve-and-mark-ready, the plan report to the Researcher and the `Done:` / `Blocked:` lines are unchanged.
6. `docs/session-skills.md` and `skills/review-data-modeling/SKILL.md` describe the `data-modeling` lens, not a second Reviewer.
7. `skills/persona-seed-history.json` is regenerated, `plugin.json` is at `0.2.68`, and all .NET and node tests pass, including the new one.
8. None of the forbidden relay literals appear anywhere.

### Manual smoke test

After merge, refresh as CLAUDE.md says (marketplace update, `claude plugin update fyrd@fyrd`, `/reload-plugins`, `/fyrd:down`, `/fyrd:up`, then a new environment snapshot).

1. **Owner-started review.** Ask the Controller "Review PR <url>" for a small open PR with no live Builder. Expect:
   - one `reviewer-…` session whose events show a `triage:` worker, then 2–5 `find:` workers (1 if triage calls it trivial), then `verify:` workers;
   - one GitHub review with `event: COMMENT` whose summary lists the lenses.
2. **Builder self-review.** Give the Controller a small build task. After validation passes, expect:
   - the Builder asks for a reviewer, and the introduced Reviewer runs the pipeline and posts;
   - the Builder fixes the findings, and the re-review shows `find:` workers on the delta plus `verify:` workers for every earlier finding still open, with fixed threads resolved and naming the fixing commit;
   - on approval, the Reviewer marks the PR ready.
3. **Researcher plan review.** Run a small research request. Expect plan lenses (`find: coverage`, `find: feasibility`, …), findings delivered to the Researcher by message, and nothing posted on GitHub.
4. **dbt diff (if a dbt repo is at hand).** Expect a `find: data-modeling` worker that loads `fyrd:review-data-modeling`.

---

## Risks

| Risk | Mitigation |
|---|---|
| **Cost and time.** Triage, up to 5 finders (plus requested ones) and one verifier per finding can mean 10–20+ agent runs per review, about 15× the tokens of a chat. Re-reviews add a verifier per earlier finding still open, Minor included. | Triage scaling (trivial changes get 1 finder); the confidence-80 filter and dedup before verification; at most 8 verifiers at a time. Watch the first reviews and tune the thresholds (a persona change in the repo; owners can no longer edit persona text in Settings). |
| **Verifier count on noisy reviews.** Verifying every finding (owner's choice) scales with the number of candidates. | Dedup happens before verification. If cost becomes a problem, a follow-up could batch Minor findings into one verifier. |
| **Larger Reviewer prompt.** The reviewer persona grows from about 3,500 to about 6,000 words, in each Reviewer's system prompt and in every Controller's instructions (its `<peasant-persona>` block, `runtime/src/Fyrd.Core/Hub/HubPrompt.cs` L47–48), so each Controller grows by about 2,500 words too. | Accepted. It isn't a session skill, so the 1,500-word skill cap doesn't apply. |
| **Checklist split across lenses.** An item of Reviewing code that no lens names would go unchecked. | Acceptance criterion 2 and the order asserts in `PersonaChangeRulesTests`. A reviewer of this PR checks the mapping item by item. |
| **Rollout lag.** Persona text doesn't come from the environment snapshot: the local console reads it from `skills/` at `/fyrd:up` and hands it to the Controller, which copies it into each new Reviewer's `append_system_prompt`. Live Reviewers and Controllers keep the old text. The snapshot matters only for loading `fyrd:review-data-modeling` and `fyrd:github`. | `/fyrd:down` and `/fyrd:up` after the plugin refresh (CLAUDE.md); new Reviewers then run the pipeline. |
| **Trivial changes skip `conventions`.** A trivial change runs only `correctness`, so a typo PR that misses a required step (such as the `plugin.json` bump) goes unflagged. | Owner's choice for v1; see Open items. |

## Open items

- The thresholds (80, 5 finders, 5 Minor, 8 concurrent verifiers) are starting values. Tune them after real use.
- Trivial changes get only `correctness` (or `coverage`), so the `conventions` lens is skipped on them. The owner may want trivial code changes to run `correctness` + `conventions` instead.
- Whether to add a Fyrd-specific lens later (persona-prose consistency, test pins and seed history). Not in v1.

## Review history

- **Round 1** (Reviewer subagent): 3 Blocking, 6 Should fix, 8 Minor. Changes:
  - Pipeline workers became `general-purpose` (fresh context), and `# Workers` was edited to fit a multi-stage pipeline (B1, B2) (the `# Workers` edits are superseded by the refresh; main's workers are already `general-purpose`).
  - Failure handling stopped killing slow Reviewers (B3; owner: wait indefinitely) (superseded by the refresh).
  - Stacks are reviewed in parallel (S1) (superseded by the refresh).
  - The finder and verifier rules were clarified for test coverage and for plans, and owner questions now flow from finders to the report (S2–S4).
  - Seed history is regenerated after every persona commit (S5).
  - The Researcher text was given in full (S6) (superseded by the refresh).
  - Minor fixes M1–M6 and M8. M7 was kept as the owner decided.
- **Round 2** (fresh Reviewer subagent): 0 Blocking, 3 Should fix, 5 Minor. Changes:
  - `failed` now wins over a stale busy tag, and "idle" is defined (S1) (superseded by the refresh).
  - A plan severity scale was added (S2).
  - Stack fixes start bottom-up after every review (S3) (superseded by the refresh).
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
  - Owner chose Q1(a), Q2(a), Q3(a) (hand-off model, lens mapping, re-reviews): adopt main's controller-introduced, persistent Reviewer; map the Reviewer checklist onto lenses with a new `data-modeling` lens; run the pipeline on re-reviews.
  - Decisions 8, 9, 11, 12 and 13 were rewritten to describe main's model (peer Reviewer, main's reporting and failure steps, the controller's cap check); decision 6 records the checklist-to-lens mapping; decision 11 is now the re-review rule.
  - The old Steps 2–5 (Builder, Researcher, Controller and controller-skill edits) were deleted; the work item is now the Reviewer persona, `docs/session-skills.md`, the tests and the bump. Former Steps 6 and 7 are now Steps 2 and 3.
  - The `Report to:` mechanism, the `model` attribute and the check-ins were removed. The pipeline reports through main's existing `Tell your Builder`, plan and `Done:` bullets.
  - Lenses were mapped onto the new Reviewer checklist, and a `data-modeling` lens was added.
  - A re-review rule was added.
  - The questions section, the "pending" markers and the dependency note under Work item were removed.
  - Tests now name the current test files, and there is one new test in `PersonaSwarmTests`.
  - The version bump is now 0.2.66 → 0.2.67.
  - `docs/session-skills.md` was added to the files to change.
- **Refresh review round 1** (fresh Reviewer subagent, against main @ `150c610`): 1 Blocking, 8 Should fix, 9 Minor. Owner answers: re-verify every earlier finding on a re-review, Minor included; Builder-forced lenses persist into that PR's re-reviews; the PR title/body and stack part of True at the head moves into the always-on `conventions` lens. Changes:
  - The busy-tag and restart rules moved from `# Workers` into `# The pipeline`'s opening paragraph; step 1d edits only L68, because `PersonaSharedSectionsTests` pins the rest of `# Workers` (B1).
  - Merge lists every earlier finding as fixed (fixing commit, thread resolved) or still open; decision 11 re-verifies every earlier finding, alongside stage 5 within its limit of 8 (S1, owner Q1, M6).
  - Forced lenses persist into re-reviews (S2, owner Q2).
  - Triage and `security`'s trigger cover a change that is itself a check, so Checks that fail closed always runs on one (S3).
  - True at the head for the PR title, body and stack moved into `conventions`; `docs` keeps comments, messages and docs (S4, owner Q3).
  - The `data-modeling` finder gets the Deploy-only checks item and returns Finder rules candidates; its verifiers get the skill's Limits (S5).
  - New step 1e gives exact wording for `docs/session-skills.md` L9/L13, and updates `skills/review-data-modeling/SKILL.md` L3/L8, keeping the description clause `SessionSkillSeedTests` L74 pins (S6, M8).
  - The "Snapshot lag" risk became "Rollout lag": persona text comes from the console at `/fyrd:up`, not the snapshot; the Step 3 reason was reworded to match (S7).
  - The larger-prompt risk now counts every Controller's instructions too (S8).
  - The relay-literal tests are described accurately (M1); Step 2 names `PersonaSharedSectionsTests` and the confirmed Core 870 (M2).
  - Finders read the PR in their own worktree or with `git show` (M3), and their brief copies the sentence before the checklist; "decisions left open / vague steps" moved into `feasibility` (M4).
  - L56 now says workers do the reviewing (M5). Old rounds 1–2 items about the deleted design are marked superseded (M7). The peasant ref is L50–75 (M9).
  - Verified on a scratch copy of main @ `150c610` with step 1 and the new test applied and seed history regenerated: Core 870 passed, Server 224 passed, node 70 passed.
- **Refresh review round 2** (fresh Reviewer subagent, against main @ `150c610`): 0 Blocking, 3 Should fix, 5 Minor; owner: re-verify only still-open earlier findings. Changes:
  - Re-reviews have a defined target: finders get the commit last reviewed as the base to diff from, the Finder rules say the change is the delta (for a plan, what changed in the plan), and verifiers of earlier findings judge them against the whole PR or plan with the head commit they were found at (S1).
  - Stage 2 always includes `security` when triage says the change is itself a check, so the cap can't drop it (S2).
  - Plan lenses cover every bullet of Reviewing a plan: `feasibility` adds rule-vs-input conflicts and choices that contradict a recorded decision; `risk` spells out the trust-boundary test with a valid identity against someone else's resource and what privileged identities may do; acceptance criterion 2 checks the plan lenses too (S3).
  - The last-worker rule and stage 5 cover re-reviews where no new candidate survives (M1). The `review-data-modeling` L8 wording says triage can trigger the lens, and `docs/session-skills.md` L19 is updated (M2). The coordinator loads `fyrd:review-data-modeling` to copy its Limits, or tells the verifier to run nothing (M3). "Delta touches its areas" is now "triage finds the delta matches that lens's trigger" (M4). The prompt-size risk uses the measured size and the full `HubPrompt.cs` path (M5).
  - Owner (Q1): on a second or later re-review, only earlier findings still open are re-verified; a finding already confirmed fixed and resolved gets a verifier only if the new commits touch its lines. Decision 11, step 1b, stage 5, merge, acceptance criterion 4, the smoke test and the cost risk say so.
  - Main moved to `c4f84c2` (#86: controller sessions view; no change to the files this plan edits except `docs/session-skills.md` L51, which it doesn't touch). `plugin.json` is now 0.2.67, so the bump is 0.2.67 → 0.2.68; line refs are unchanged.
  - Verified on a scratch copy of main @ `c4f84c2` with step 1 and the new test applied and seed history regenerated: Core 871 passed, Server 226 passed, node 70 passed. The reviewer persona is 6,023 words (from 3,535).
