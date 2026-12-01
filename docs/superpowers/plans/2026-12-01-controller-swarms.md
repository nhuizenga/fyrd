# Controller Swarms Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the single Controller with any number of Fyrd-launched controllers, each owning a swarm of child sessions (tagged `fyrd-parent-<id>`), with cascade archive, a launch registry, persona rewrites for direct peer work, and a nested console view.

**Architecture:** The backend launches only controllers, in two steps (pty `claude --cloud` create with `--model/--name/--permission-mode`, then `claude -p --cloud <id>` with the opening prompt plus `<owner-instructions>`), records them in `hub/controllers.json`, and on every poll builds the tree from tags and archives children of gone controllers. Controllers create and introduce their own children with `create_session` / `send_message`; personas change so that workers ask their controller for other personas and talk to introduced peers directly. The console replaces the Controller row and persona groups with a new-controller form plus a controller → children tree.

**Tech Stack:** .NET 10 (Fyrd.Core, Fyrd.Server, xUnit), React 19 + TypeScript 5.7 + vitest (console), Markdown persona skills, Node script for persona seed history.

**Spec:** `docs/superpowers/specs/2026-12-01-controller-swarms-design.md` (§6.1 spike results are binding).

## Global Constraints

- Ships as **one pull request** into `main`; bump `.claude-plugin/plugin.json` `version` once, `0.2.62` → `0.2.63` (Task 13 only). On a version conflict, bump past both sides; never take theirs.
- Launch is two steps, exactly: `claude --cloud controller --model <model> --name controller-<yyMMddHHmm> --permission-mode auto` (pty), then `claude -p --cloud <id> --output-format json` with the message on stdin (today's `SendAsync`).
- The backend never sets tags (spike: `PATCH` tags is a no-op). Controllers self-tag `fyrd-hub` + `fyrd-role-controller` with `set_session_tags`, keeping existing tags.
- Tag strings, verbatim: `fyrd-hub`, `fyrd-role-<role>`, `fyrd-parent-<controllerSessionId>`, `fyrd-parent-none`, `fyrd-workers-running`.
- Registry file: `<HubDir>/controllers.json`. Legacy file `<HubDir>/controller.json` is migrated once and deleted.
- Name: `controller-<yyMMddHHmm>` in the owner's local time zone (`TimeProvider.LocalTimeZone`); on collision with a registered live controller or an in-flight launch append `-2`, `-3`, ….
- Cap 409 text, verbatim: `"{live}/{cap} sessions live"` (live counts every listed Fyrd session, standing ones included, plus in-flight launches).
- Disabled nudge text, verbatim: `"No controller for this PR"`.
- No `--agents` anywhere. No code path may keep a single stored controller id, `controller.json` reads (other than migration), `CurrentId`, `FindAsync`, `RetireAsync`, `_createGate` or `ControllerBusyException`.
- No new npm or NuGet dependencies.
- Every persona edit regenerates `skills/persona-seed-history.json` with `node scripts/seed-history.mjs` (HubSeedTests fails otherwise).

## Review Focus

1. **A parent tag naming a controller Fyrd never knew** (a typo, a hand-made session, another account's id) returns 404: the child must be treated as an orphan and **not** archived. Only parents in the registry cascade (Task 5 test `Cascade_UnknownParent404_LeavesChildAsOrphan`).
2. **A transient failure reading a parent** (5xx, timeout, network) must archive nothing; the next pass retries (Task 5 test `Cascade_ParentLookupFails_ArchivesNothingAndReportsError`).
3. **A session that tags itself `fyrd-role-controller`** shows as a controller in the tree but gets no privileges: its `scope: shared` memory still waits for approval and it keeps a spend limit (Task 4 test `Poll_TagOnlyController_ShownAsControllerButSharedMemoryWaits`, Task 6 test `Build_TagOnlyController_NotExempt`).
4. **Step 2 of a launch fails after step 1 created the session**: no half-made controller is left running. The launch archives the new session best-effort, drops its registry entry, and the *starting…* row turns into an error row the owner can dismiss (Task 3 test `Launch_SendFails_ArchivesSessionDropsEntryAndRecordsError`).
5. **Two launches in the same minute, or a search that matches only a child**: names stay unique (`-2`), and the search keeps the matching child visible under its controller (Task 3 test `Launch_TwoInSameMinute_GetDistinctNames`, Task 11 test `buildSwarms keeps a controller whose child matches the search`).

---

### Task 1: CLI create flags

**Files:**
- Modify: `runtime/src/Fyrd.Core/CloudSessions/OwnerMessages.cs` (`IOwnerMessages.CreateAsync`, `CreateCommand`, `ClaudeCliOwnerMessages.CreateAsync`)
- Modify: `runtime/tests/Fyrd.Core.Tests/FakeOwnerMessages.cs`
- Test: `runtime/tests/Fyrd.Core.Tests/OwnerMessagesTests.cs`

**Interfaces:**
- Produces:
  - `public sealed record CreateOptions(string? Model = null, string? Name = null, string? PermissionMode = null);` (namespace `Fyrd.Core.CloudSessions`)
  - `IOwnerMessages.CreateAsync(string description, string workingDirectory, CreateOptions? options = null, CancellationToken ct = default)`
  - `static IReadOnlyList<string> ClaudeCliOwnerMessages.CreateCommand(string description, CreateOptions? options = null)`
  - `FakeOwnerMessages.Created` becomes `List<(string SessionId, string Description, string WorkingDirectory, CreateOptions? Options)>`; add `Func<string, Task>? OnCreate` stays; add `TaskCompletionSource? HoldCreate` (create awaits it when set, so tests can run launches concurrently) and `Func<string, string, Task>? OnSend` (runs before a send is recorded).

- [ ] **Step 1: Write failing tests** in `OwnerMessagesTests`:
  - `CreateCommand_WithOptions_AppendsFlagsInOrder`: `CreateCommand("controller", new("claude-sonnet-5-5", "controller-2612011430", "auto"))` equals `["claude","--cloud","controller","--model","claude-sonnet-5-5","--name","controller-2612011430","--permission-mode","auto"]`.
  - `CreateCommand_NoOptions_Unchanged`: equals `["claude","--cloud","controller"]`.
  - `[Theory] CreateCommand_BadOption_Throws` with model `"-x"`, `"a b"`, `""`; name `"--evil"`, `"a;b"`; permission mode `"yolo"` → `ArgumentException`.
- [ ] **Step 2: Run** `dotnet test runtime/Fyrd.sln --filter "FullyQualifiedName~OwnerMessagesTests"` — expect compile failure (no `CreateOptions`).
- [ ] **Step 3: Implement.** Validation: model and name must match `^[A-Za-z0-9][A-Za-z0-9._\[\]-]*$`; permission mode must be one of `auto`, `default`, `acceptEdits`, `plan`. Flags are appended only for non-null options. Thread `options` through `CreateAsync` to `CreateCommand`. Update the fake and every existing caller (only `ControllerManager`, rewritten in Task 3; pass `null` there for now so the build stays green).
- [ ] **Step 4: Run** the same filter, then `dotnet test runtime/Fyrd.sln` — expect PASS.
- [ ] **Step 5: Commit** `git commit -am "Pass model, name and permission mode to the cloud create command"`

### Task 2: Launch registry and migration

**Files:**
- Create: `runtime/src/Fyrd.Core/Hub/ControllerRegistry.cs`
- Test: `runtime/tests/Fyrd.Core.Tests/ControllerRegistryTests.cs` (use `TempHome`)

**Interfaces:**
- Produces (namespace `Fyrd.Core.Hub`):
  ```csharp
  /// Launched: Fyrd launched it (or it was the migrated singleton). False for a session first seen only by its
  /// fyrd-role-controller tag: it is known for cascade, but gets no controller privileges.
  /// Delivered: its opening prompt was sent.
  public sealed record ControllerEntry(string SessionId, string Name, string Summary, DateTimeOffset LaunchedAt,
      bool Launched = true, bool Delivered = true);

  public sealed class ControllerRegistry
  {
      public ControllerRegistry(FyrdPaths paths);           // loads controllers.json, then runs the one-time migration
      public IReadOnlyList<ControllerEntry> List();
      public ControllerEntry? Get(string sessionId);
      public bool Contains(string sessionId);
      public bool IsLaunched(string sessionId);             // Contains && Launched
      public void Upsert(ControllerEntry entry);            // atomic write (AtomicFile), thread-safe
      public void Remove(string sessionId);
      public static string SummaryOf(string instructions);  // first non-blank line, trimmed, max 120 chars + "…"
  }
  ```

- [ ] **Step 1: Write failing tests:**
  - `Upsert_ThenNewInstance_ReadsItBack` (round-trip through the file; two entries keep order).
  - `Remove_DropsOnlyThatId`.
  - `Migration_LegacyFileWithSessionId_AddsEntryAndDeletesFile`: write `controller.json` as `{"sessionId":"session_old","postedMemoryHash":"x"}`; new registry `List()` has one entry `SessionId == "session_old"`, `Name == "controller"`, `Launched == true`, `Delivered == true`; `File.Exists(controller.json)` is false.
  - `Migration_LegacyFileOnlyPendingOrEmpty_DeletesFileAddsNothing` (a pending id never got its prompt).
  - `Migration_CorruptLegacyFile_DeletesFileAddsNothing`.
  - `Migration_RunsOnce_ExistingRegistryKept` (registry already has `session_a`, legacy names `session_old` → both present, no duplicates).
  - `SummaryOf_FirstNonBlankLine_Truncated` (`"\n\n  fix dbt lint  \nmore"` → `"fix dbt lint"`; 200-char line → 120 chars + `…`).
- [ ] **Step 2: Run** `dotnet test runtime/Fyrd.sln --filter "FullyQualifiedName~ControllerRegistryTests"` — expect FAIL (type missing).
- [ ] **Step 3: Implement** in `ControllerRegistry.cs`. Migration adds the legacy id unconditionally (no network at startup); the poll drops it if archived or 404 (Task 5), which satisfies spec §6.8's "if it names a live session". A lock guards the in-memory list and the write.
- [ ] **Step 4: Run** the filter — expect PASS.
- [ ] **Step 5: Commit** `git commit -m "Add the controller launch registry with one-time migration of controller.json"`

### Task 3: Concurrent controller launcher

**Files:**
- Modify (rewrite): `runtime/src/Fyrd.Core/Hub/ControllerManager.cs`
- Modify: `runtime/src/Fyrd.Core/Hub/HubPrompt.cs` (`ClosingTagRegex`, `ControllerSkillsIntro`, new `OwnerInstructions`)
- Test: `runtime/tests/Fyrd.Core.Tests/ControllerManagerTests.cs` (replace the singleton tests), `runtime/tests/Fyrd.Core.Tests/HubPromptTests.cs`

**Interfaces:**
- Consumes: `CreateOptions`, `IOwnerMessages.CreateAsync(…, options, ct)` (Task 1); `ControllerRegistry`, `ControllerEntry` (Task 2).
- Produces:
  ```csharp
  public sealed record LaunchRequest(string Model, string Instructions);
  public sealed record ControllerLaunch(string PendingId, string Name, string Summary, string Model,
      DateTimeOffset StartedAt, string? SessionId = null, string? Error = null);
  public sealed class SessionCapException(string message) : InvalidOperationException(message);
  public sealed class HubConfigException(string message) : InvalidOperationException(message); // kept

  public sealed partial class ControllerManager
  {
      public const string PromptPreamble =
          "You are a Fyrd Controller. I started this session for that role (its first message, \"controller\", only " +
          "named it), so please follow the instructions below.";
      public const string SessionDescription = "controller";
      public const int MaxInstructions = 20_000;
      public ControllerManager(IOwnerMessages owner, ICloudSessions cloud, HubPersonas personas, HubMemory memory,
          ConfigStore config, FyrdPaths paths, ControllerRegistry registry, TimeProvider? time = null,
          HubSkills? skills = null, SessionSkills? sessionSkills = null);
      public string LaunchDirectory { get; }                 // <HubDir>/controller-launch, as today
      public bool SkillsMissing { get; }                     // kept
      public string BuildOpeningPrompt(string instructions); // PromptPreamble + "\n\n" + HubPrompt.Controller(...) + "\n\n" + HubPrompt.OwnerInstructions(instructions)
      public ControllerLaunch Start(LaunchRequest request, int liveSessions); // validates, cap, name; runs LaunchAsync in the background
      public Task<ControllerLaunch> LaunchAsync(ControllerLaunch pending, string instructions, CancellationToken ct);
      public IReadOnlyList<ControllerLaunch> Launches { get; } // in flight, plus failed ones until dismissed
      public bool Dismiss(string pendingId);
      public void Prune(IReadOnlySet<string> listedIds);     // drops finished launches whose SessionId a poll listed
      public static string NameFor(DateTimeOffset localNow, IReadOnlySet<string> taken);
  }
  ```
  - `HubPrompt.OwnerInstructions(string text) => "<owner-instructions>\n" + Safe(text) + "\n</owner-instructions>"`; add `owner-instructions` to `ClosingTagRegex`.
  - `HubPrompt.ControllerSkillsIntro` last sentence becomes `"…and tell the owner to start a new controller from the New controller form in the Fyrd console's Sessions screen."`
- Delete: `ControllerInfo`, `ControllerBusyException`, `State`, `CurrentId`, `PendingId`, `CreatedAt`, `PostedMemoryHash`, `PostedInstructionsHash`, `MarkPosted`, `BuildPrompt`, `InstructionsHash`, `MemoryHash`, `Hash`, `CreateAsync`, `FindAsync`, `RetireAsync`, `TryArchiveAsync`, `_gate`, `_createGate`. Fix compile errors in `HubRunner`/`CostGuard`/endpoints minimally here (delete the callers' re-send code; Tasks 4, 6, 7 finish them).

- [ ] **Step 1: Write failing tests** in `ControllerManagerTests` (fake time at `2026-12-01T14:30Z`, local zone UTC):
  - `Launch_CreatesWithFlagsThenSendsOpeningPromptWithOwnerInstructions`: `FakeOwnerMessages.Created[0].Options == new CreateOptions("claude-sonnet-5-5", "controller-2612011430", "auto")`; `Sent` has one item to `session_ctl` that starts with `PromptPreamble` and ends with `"<owner-instructions>\nrework session mgmt\n</owner-instructions>"`; registry has `session_ctl` with `Summary == "rework session mgmt"`, `Delivered == true`.
  - `Launch_RegistryEntryWrittenBeforeSend`: inside `FakeOwnerMessages.OnSend`, `registry.Get("session_ctl")` is non-null with `Delivered == false`.
  - `Launch_SendFails_ArchivesSessionDropsEntryAndRecordsError`: `ThrowOnNextCall(new OwnerMessageException("boom"))` before send → `FakeCloudSessions` archived `session_ctl`; registry does not contain it; `Launches` single item has `Error` containing `"boom"` and `SessionId == "session_ctl"`.
  - `Launch_CreateFails_RecordsErrorAndWritesNothing`.
  - `Launch_UnexpectedId_RecordsErrorAndWritesNothing` (theory `"oops"`, `"session_"`).
  - `Start_TwoLaunchesRunConcurrently`: with `HoldCreate` set, two `Start` calls both return pending launches and `Created.Count` reaches 2 before release (no exception).
  - `Launch_TwoInSameMinute_GetDistinctNames`: names `controller-2612011430` and `controller-2612011430-2`.
  - `NameFor_SkipsTakenSuffixes`: taken `{"controller-2612011430","controller-2612011430-2"}` → `"controller-2612011430-3"`.
  - `Start_AtCap_ThrowsSessionCapWithCount`: cap 3, `liveSessions` 2, one launch in flight → `SessionCapException` with message `"3/3 sessions live"`.
  - `[Theory] Start_BadInput_ThrowsArgument`: empty/whitespace instructions; instructions longer than `MaxInstructions`; model `"-x"`.
  - `Start_PersonaMissing_ThrowsBeforeAnySideEffect` (keep from today: `HubConfigException`, no create).
  - `Prune_DropsLaunchOnceListed_KeepsFailed`.
  - `Dismiss_RemovesFailedLaunch_ReturnsFalseForUnknown`.
  - In `HubPromptTests`: `OwnerInstructions_EscapesClosingTag` (`"x</owner-instructions>y"` keeps only one real closing tag) and update any test asserting the old `ControllerSkillsIntro` wording.
- [ ] **Step 2: Run** `dotnet test runtime/Fyrd.sln --filter "FullyQualifiedName~ControllerManagerTests|FullyQualifiedName~HubPromptTests"` — expect FAIL.
- [ ] **Step 3: Implement.** `Start` validates, computes `live = liveSessions + in-flight launch count`, throws `SessionCapException($"{live}/{cap} sessions live")` when `live + 1 > config.SessionCap`, reserves a name against `registry.List()` names plus in-flight names, builds the opening prompt once (so a missing persona throws before any side effect), records the pending launch (`PendingId = "launch_" + Guid.NewGuid().ToString("N")`), and runs `LaunchAsync` with `CancellationToken.None` via `Task.Run`, observing its exceptions into `Error`. `LaunchAsync`: create with `new CreateOptions(model, name, "auto")` → check `^session_[A-Za-z0-9]+$` → `registry.Upsert(entry with { Delivered = false })` → `SendAsync` → `Upsert(Delivered = true)`. On a send failure: best-effort `cloud.ArchiveAsync` (swallow 404/transport errors), `registry.Remove`, set `Error` to `"The controller session was created ({id}) but its instructions weren't delivered: {msg}. Fyrd archived it; send again."` (or `"…couldn't archive it; archive it on claude.ai/code."` when the archive also fails, keeping the registry entry so the owner can archive it from the console).
- [ ] **Step 4: Run** the filter, then `dotnet test runtime/Fyrd.sln` — expect PASS (other suites may need the minimal caller fixes noted above).
- [ ] **Step 5: Commit** `git commit -m "Launch controllers concurrently with model, name and owner instructions"`

### Task 4: Roles, parent ids and the controller set in the poll

**Files:**
- Modify: `runtime/src/Fyrd.Core/Hub/HubState.cs` (`HubSessionView`)
- Modify: `runtime/src/Fyrd.Core/Hub/HubRunner.cs` (ctor, `PassAsync` :123-275, `Capture` :424, `IsController`/`Title`/`Role` :572-581; delete `PostInstructionsRefreshAsync`/`PostMemoryUpdateAsync` :463-492)
- Test: `runtime/tests/Fyrd.Core.Tests/HubRunnerTests.cs`, `HubRunnerFirstLoadTests.cs`, `HubStateTests.cs`

**Interfaces:**
- Consumes: `ControllerRegistry` (Task 2), `ControllerManager.Prune` (Task 3).
- Produces:
  - `HubSessionView` gains init-only `string? ParentId` (null for controllers, for `fyrd-parent-none`, and with no tag), `bool Standing`, `string? Summary` (registry summary, controllers only); constants `ParentTagPrefix = "fyrd-parent-"`, `NoParentTag = "fyrd-parent-none"`.
  - `public static string? HubSessionView.ParentOf(IEnumerable<string> tags)` — first `fyrd-parent-<x>` with `x` matching `^session_[A-Za-z0-9]+$`; `none` and malformed values → null.
  - `public static bool HubSessionView.IsStanding(string role, IEnumerable<string> tags)` — tag `fyrd-parent-none`, or role `tuner`/`monitor` with no `fyrd-parent-` tag.
  - `HubRunner` ctor: replace `ControllerManager controller` with `ControllerRegistry registry, ControllerManager launcher` (Task 5 adds an optional `SwarmCascade? cascade = null`).
  - Private: `bool IsController(CloudSession s)` = `registry.Contains(s.Id) || tag fyrd-role-controller`; `bool IsPrivileged(CloudSession s)` = `registry.IsLaunched(s.Id)`; `Role` returns `"controller"` when `IsController`.
  - `internal IReadOnlySet<string> LiveControllers` (ids of listed, non-archived controllers this pass) — exposed for Task 5/6.

- [ ] **Step 1: Write failing tests** (adapt the old singleton tests; delete `Poll_SkillChanged_*`, `Poll_MemoryChanged_*`, `Poll_CreateDuringPass_*`, `Poll_ControllerArchived_NoMemoryPost`):
  - `ParentOf_ParsesIdIgnoresNoneAndMalformed` (`["fyrd-hub","fyrd-parent-session_abc"]` → `"session_abc"`; `fyrd-parent-none` → null; `fyrd-parent-x y` → null).
  - `IsStanding_ByTagOrLegacyRole` (tuner untagged → true; monitor with `fyrd-parent-session_a` → false; builder with `fyrd-parent-none` → true; builder untagged → false).
  - `Poll_RegisteredControllers_MissingFromListing_FetchedById`: registry `session_c1`, `session_c2`; listing has neither; both `GetAsync` live → two views with `Role == "controller"`, `Summary` from the registry.
  - `Poll_SelfTaggedController_ListedOnce` (listing has `session_c1` tagged `fyrd-role-controller`, registry has it → one view, no `GetAsync`).
  - `Poll_TagOnlyController_ShownAsControllerButSharedMemoryWaits` (replaces `Poll_PeasantTaggedAsController_StillWaitsForApproval`): unregistered session tagged `fyrd-role-controller` → view role `controller`; its `scope: shared` block lands in `PendingMemory`, not shared memory; registry now holds it with `Launched == false`.
  - `Poll_LaunchedController_SharedScopeGoesToShared` (keeps `Poll_ControllerRoleScope_GoesToShared` intent for a registry-launched id).
  - `Poll_ChildView_CarriesParentIdAndStanding`.
  - `Poll_RegisteredFetchFails_KeepsPreviousViewAndRecordsError` (keeps `Poll_CreatedController_FetchFails_*`).
  - `Poll_ListedLaunch_PrunedFromLaunches`.
  - `Poll_SendsNoInstructionOrMemoryMessages`: change skills and memory between passes → `FakeOwnerMessages.Sent` empty.
- [ ] **Step 2: Run** `dotnet test runtime/Fyrd.sln --filter "FullyQualifiedName~HubRunner|FullyQualifiedName~HubStateTests"` — expect FAIL.
- [ ] **Step 3: Implement.** Generalise the by-id fetch (:138-158) to a loop over `registry.List()` ids missing from the listing (archived or 404 → add to a pass-local `goneControllers` set for Task 5; other errors → keep previous view, `failed`). Add tag-only controllers to the registry with `Launched: false, Name: title, Summary: ""`. Call `launcher.Prune(listed ids)` after publish. Remove both re-send posts from the post-publish loop (keep `_sessionPrs.ReapAsync`).
- [ ] **Step 4: Run** the filter, then `dotnet test runtime/Fyrd.sln` — expect PASS.
- [ ] **Step 5: Commit** `git commit -m "Poll every registered or self-tagged controller and expose parent ids"`

### Task 5: Cascade archive

**Files:**
- Create: `runtime/src/Fyrd.Core/Hub/SwarmCascade.cs`
- Modify: `runtime/src/Fyrd.Core/Hub/HubRunner.cs` (call it after publish, inside the post-publish try loop)
- Test: `runtime/tests/Fyrd.Core.Tests/SwarmCascadeTests.cs`, one integration test in `HubRunnerTests.cs`

**Interfaces:**
- Consumes: `ControllerRegistry`, `HubSessionView.ParentOf/IsStanding` (Task 4).
- Produces:
  ```csharp
  public sealed record CascadeResult(IReadOnlyList<string> Archived, IReadOnlyList<string> DroppedControllers, string? Error);
  public sealed class SwarmCascade(ICloudSessions cloud, ControllerRegistry registry)
  {
      /// listed: this pass's non-archived sessions with their role; liveControllers: controllers read as live;
      /// goneControllers: registered ids this pass already read as archived or 404.
      public Task<CascadeResult> RunAsync(IReadOnlyList<(string Id, string Role, IReadOnlyList<string> Tags)> listed,
          IReadOnlySet<string> liveControllers, IReadOnlySet<string> goneControllers, CancellationToken ct);
  }
  ```

- [ ] **Step 1: Write failing tests** (`FakeCloudSessions` records `GetAsync` and `ArchiveAsync` calls):
  - `Cascade_GoneParent_ArchivesAllItsChildren_OneLookup`: registry `session_p`; 10 children tagged `fyrd-parent-session_p`; `GetAsync("session_p")` → archived; exactly 1 `GetAsync`, 10 archives.
  - `Cascade_ParentInGoneSet_NoLookup`.
  - `Cascade_LiveParent_Untouched` (parent in `liveControllers` → no calls).
  - `Cascade_UnknownParent404_LeavesChildAsOrphan` (parent not in registry → no lookup, no archive).
  - `Cascade_ParentLookupFails_ArchivesNothingAndReportsError` (500 → no archives, `Error` set, registry kept).
  - `Cascade_StandingAndOrphans_Untouched` (`fyrd-parent-none`, legacy untagged tuner, untagged builder).
  - `Cascade_ChildArchive404_CountsAsDone`.
  - `Cascade_AllChildrenArchived_DropsParentFromRegistry`; `Cascade_ChildArchiveFails_KeepsParentForNextPass`.
  - `Cascade_GoneParentWithNoChildren_Dropped`.
  - `HubRunnerTests.Poll_ControllerArchivedOnClaudeAi_ArchivesChildrenAndDropsIt` (end-to-end through `PollOnceAsync`).
- [ ] **Step 2: Run** `dotnet test runtime/Fyrd.sln --filter "FullyQualifiedName~SwarmCascadeTests|FullyQualifiedName~Poll_ControllerArchivedOnClaudeAi"` — expect FAIL.
- [ ] **Step 3: Implement** `RunAsync`: cache per parent id for the call; only parents with `registry.Contains` are looked up; 404 or `archived` = gone. After children, `registry.Remove` every gone registered id whose children all archived (or that had none). Wire into `HubRunner` and `Program.cs` DI (Task 7 registers it; until then construct it in `HubRunner` when null).
- [ ] **Step 4: Run** the filter — expect PASS.
- [ ] **Step 5: Commit** `git commit -m "Archive a gone controller's children on the poll"`

### Task 6: CostGuard for many controllers

**Files:**
- Modify: `runtime/src/Fyrd.Core/Hub/CostGuard.cs`, `HubRunner.cs` (:260-265 call site)
- Test: `runtime/tests/Fyrd.Core.Tests/CostGuardTests.cs`

**Interfaces:**
- Consumes: `ControllerRegistry.IsLaunched` (Task 2), parent ids (Task 4).
- Produces:
  - `CostGuard(CostLedger ledger, ConfigStore config, ICloudSessions cloud, IOwnerMessages owner, ControllerRegistry registry)`
  - `CostPass Build(IReadOnlyCollection<string> liveIds)` — exempt = `registry.IsLaunched(id)`.
  - `Task<string?> EnforceAsync(IReadOnlyList<(string Id, string Title, string? ParentId)> live, CostPass pass, IReadOnlySet<string> liveControllers, CancellationToken ct)`

- [ ] **Step 1: Write failing tests:**
  - `Build_EveryLaunchedController_Exempt` (two registered → both `Exempt`).
  - `Build_TagOnlyController_NotExempt`.
  - `Enforce_SessionOverLimit_TellsItsOwnController` (message `Fyrd budget:` to `session_p`, not to another live controller).
  - `Enforce_ParentNotReadThisPass_WaitsForNextPass` (parent registered, not in `liveControllers` → no send, not marked notified).
  - `Enforce_NoParent_MarksNotifiedWithoutSending` (orphan or standing).
  - `Enforce_FyrdBlocked_TellsEveryLiveControllerOnce` (two controllers → two sends; a second pass sends none).
- [ ] **Step 2: Run** `dotnet test runtime/Fyrd.sln --filter "FullyQualifiedName~CostGuardTests"` — expect FAIL.
- [ ] **Step 3: Implement.** Keep the existing interrupt and ledger rules; only the recipient and exemption change.
- [ ] **Step 4: Run** the filter, then `dotnet test runtime/Fyrd.sln` — expect PASS.
- [ ] **Step 5: Commit** `git commit -m "Route budget notices to each session's own controller"`

### Task 7: Server endpoints

**Files:**
- Modify: `runtime/src/Fyrd.Server/Endpoints/HubEndpoints.cs` (:17, :36-90, :209-216, :737-765), `runtime/src/Fyrd.Server/Program.cs` (:81 DI)
- Test: `runtime/tests/Fyrd.Server.Tests/HubApiTests.cs`, `FyrdFactory.cs`, `SessionSkillApiTests.cs` (constructor fallout)

**Interfaces:**
- Consumes: `ControllerManager.Start/Launches/Dismiss`, `SessionCapException`, `ControllerRegistry`, `HubSessionView.ParentId`.
- Produces (HTTP):
  - `POST /api/hub/controllers` body `{ "model": string, "instructions": string }` → `202 { pendingId, name }`; `400` bad/empty input or missing persona; `409` `SessionCapException` text.
  - `POST /api/hub/controllers/launches/{pendingId}/dismiss` → `204`, unknown → `404`.
  - `GET /api/hub/state`: no `controller` field; new `launches: ControllerLaunch[]` (camelCase).
  - `POST /api/hub/sessions/{id}/archive`: for a session whose view role is `controller`, archive it, then each `state.Sessions` view with `ParentId == id` (404 ignored, other failures skipped for the poll to retry); `204`.
  - Removed: `POST /api/hub/controller`, `/controller/create`, `/controller/retire`, `NoController`, `ControllerBusyException` catch. `Cloud()` maps `SessionCapException` → 409.
- DI: `AddSingleton<ControllerRegistry>()`, `AddSingleton<SwarmCascade>()`, `ControllerManager` and `CostGuard` with new ctors.

- [ ] **Step 1: Write failing tests** (delete `State_*Controller*`, `Controller_Find_*`, `Controller_Retire_*`; keep `Controller_Recreate_RouteRemoved` style for the three old routes → 404/405):
  - `Controllers_Post_Returns202WithPendingIdAndName`.
  - `Controllers_TwoPostsConcurrently_BothAccepted_No409` (fake create held open).
  - `Controllers_Post_AtCap_409WithCountText` (body `detail == "20/20 sessions live"` with 20 listed sessions).
  - `[Theory] Controllers_Post_BadBody_400` (missing model, blank instructions).
  - `State_HasLaunches_NoControllerField`.
  - `Launch_Dismiss_204ThenGoneFromState`; `Launch_Dismiss_Unknown_404`.
  - `Archive_Controller_ArchivesItThenItsChildren` (children by `ParentId`; a standing session and another swarm's child untouched).
  - `Archive_Controller_ChildArchiveFails_Still204`.
  - `OldControllerRoutes_Gone` (theory over `/api/hub/controller`, `/controller/create`, `/controller/retire`).
  - Update `Rename_Controller_409`, `MessageAndResume_Controller_UnblockedUnderFyrdBlock`, `Budget_Controller_409` to use a registry-launched controller.
- [ ] **Step 2: Run** `dotnet test runtime/Fyrd.sln --filter "FullyQualifiedName~Fyrd.Server.Tests"` — expect FAIL.
- [ ] **Step 3: Implement** the routes and DI. The archive route keeps the `InHub` guard for the controller id and checks each child is in `state.Sessions` before archiving it.
- [ ] **Step 4: Run** `dotnet test runtime/Fyrd.sln` — expect PASS; then `grep -rn "controller.json\|CurrentId\|ControllerBusy\|RetireAsync\|FindAsync" runtime/src` — expect only the migration line in `ControllerRegistry.cs`.
- [ ] **Step 5: Commit** `git commit -m "Replace the Controller routes with POST /controllers and cascade archive"`

### Task 8: Controller persona and request skills

**Files:**
- Modify: `skills/controller/SKILL.md`, `skills/build/SKILL.md`, `skills/peasant/SKILL.md`, `skills/research/SKILL.md`, `skills/investigate/SKILL.md`, `skills/watch/SKILL.md`, `skills/tune/SKILL.md`
- Modify: `skills/persona-seed-history.json` (regenerated)
- Test: `runtime/tests/Fyrd.Core.Tests/PersonaTrustTests.cs`, `PersonaWorkerTests.cs`, `HubSkillsTests.cs`, new `runtime/tests/Fyrd.Core.Tests/PersonaSwarmTests.cs`

**Interfaces:**
- Consumes: the tag strings and the opening-message shape from Global Constraints and Task 3 (`<owner-instructions>`).
- Produces (text contracts later personas rely on): controllers put `Controller: <their session id>` and a `Peers:` line (role, title, session id) in every child's `prompt`; children are created with tags exactly `["fyrd-hub","fyrd-role-<role>","fyrd-parent-<controller id>"]`, Tuner/Monitor with `fyrd-parent-none` instead; request phrasing a child sends: `Need a <role> for <work item>`.

- [ ] **Step 1: Write failing tests** in `PersonaSwarmTests` (read seeds as the other persona tests do):
  - `Controller_SelfTagsFirst`: controller text contains `set_session_tags` and both `fyrd-hub` and `fyrd-role-controller`, before `# Rules`.
  - `Controller_NoSingletonRules`: does not contain `only one Controller`, `Refuse every request to create another`, `You never relay work between peasants`, `You start no Validator or Reviewer sessions`.
  - `Controller_ReadsOwnerInstructionsBlock`: contains `<owner-instructions>`.
  - `Controller_IntroducesPeersAndStaysMatchmaker`: contains `send_message`, `introduce`, and `don't relay findings` (exact phrase you choose; assert it).
  - `Controller_ScopesToOwnSwarm`: contains `fyrd-parent-` and a rule that a live session with the same title outside its own swarm counts as busy (the controller tracks its own children by the ids `create_session` returned, since in-session `list_sessions` returns no tags).
  - `Controller_NeverCreatesController`; `Controller_CapAsksOwnerNamingOtherSwarms` (contains `session_cap`, `only your own idle`).
  - `[Theory] RequestSkills_CreateWithParentTag` for `build`, `peasant`, `research`, `investigate` (contain `fyrd-parent-<your session id>`), and `watch`, `tune` (contain `fyrd-parent-none`).
  - Update `PersonaWorkerTests.ControllerHasNoWorkersButTreatsTheTagAsBusy` to also assert controller-type subagents are allowed and worker personas are not run in-process. Update `PersonaTrustTests.ControllerNamesTheFyrdServicePrefixes` for the preamble change (`You are a Fyrd Controller.`; `Fyrd memory update.` is gone).
- [ ] **Step 2: Run** `dotnet test runtime/Fyrd.sln --filter "FullyQualifiedName~Persona|FullyQualifiedName~HubSkillsTests|FullyQualifiedName~HubSeedTests"` — expect FAIL.
- [ ] **Step 3: Rewrite** per spec §6.2–6.5, §6.13, §6.14: one request per controller (launch instructions + later owner turns); first act self-tag; create rules with parent tag; persona requests (reuse an idle session of that role *in its own swarm* or create one, then introduce both sides with ids and the work item); done/blocked notes only; teardown scoped to its own children; standing sessions may be messaged or reused but never archived without the owner; cap rule (free only its own idle sessions; else `AskUserQuestion` naming the busiest other swarms); remove `# Messages from Fyrd` memory-update rules (memory arrives only at launch) and the `Fyrd memory update.` handling; Memory section says new memory reaches controllers launched later. Request table: "Validate PR"/"Review PR" now start (or reuse) a Validator/Reviewer in this swarm and introduce it to the owning Builder. `build` output line: `…open a draft pull request…, then ask your controller for a validator, and follow the validate → review → ready flow in your persona.`
- [ ] **Step 4: Run** `node scripts/seed-history.mjs`, then the Step 2 filter — expect PASS.
- [ ] **Step 5: Commit** `git add skills runtime/tests && git commit -m "Rewrite the controller persona and request skills for swarms"`

### Task 9: Builder, validator and reviewer flow

**Files:**
- Modify: `skills/builder/SKILL.md` (:63-87 `# Persona subagents`, step 7, `# Pull request events`), `skills/validator/SKILL.md` (:67 onward), `skills/reviewer/SKILL.md` (:82 onward), `skills/persona-seed-history.json`
- Test: `runtime/tests/Fyrd.Core.Tests/PersonaChangeRulesTests.cs`, `PersonaSharedSectionsTests.cs`, `PersonaSwarmTests.cs`

**Interfaces:**
- Consumes: Task 8's `Controller:` / `Peers:` lines and `Need a <role> for <work item>` phrasing.

- [ ] **Step 1: Write failing tests** in `PersonaSwarmTests`:
  - `Builder_NoInSessionPersonaSubagents`: no `# Persona subagents` heading, no `acting as its <Validator`, no `fyrd:validator`/`fyrd:reviewer`/`fyrd:investigator` skill check.
  - `Builder_AsksControllerThenTalksToPeers`: contains `Need a validator`, `Need a reviewer`, and `send_message`.
  - `Builder_ReviewOnlyAfterValidationPasses` (assert the exact sentence you write, e.g. `Never ask for review before validation passes.`).
  - `Reviewer_PostsReviewAndMarksReadyOnApproval`: contains `post the review` and `mark the PR ready`; does not contain `Never … post anything`.
  - `Validator_ReportsToItsBuilderAndKeepsContext`: contains `send_message`, `same validator` / `re-run`.
  - `[Theory] ValidatorReviewer_DoneOrBlockedLineToController`.
  - Update `PersonaChangeRulesTests` assertions that quote removed subagent-brief text; keep `PersonaSharedSectionsTests` passing (shared sections stay identical across peasants; if `Who is talking to you` gains the peer-message bullet, add it to every peasant in Task 9 and 10 together, or keep it in a role-specific section).
- [ ] **Step 2: Run** `dotnet test runtime/Fyrd.sln --filter "FullyQualifiedName~Persona|FullyQualifiedName~HubSeedTests"` — expect FAIL.
- [ ] **Step 3: Rewrite** per §6.6 flow steps 1–6; keep builder-type workers and the `fyrd-workers-running` rules; peer messages from introduced peers and the controller are expected work input, destructive actions still go to the owner. Decide `disable-model-invocation`: set `true` on validator, reviewer and investigator (nothing loads them as subagents any more) and update `README.md:53` in Task 13.
- [ ] **Step 4: Run** `node scripts/seed-history.mjs`, then the Step 2 filter — expect PASS.
- [ ] **Step 5: Commit** `git commit -am "Move validation and review into their own sessions with direct peer messages"`

### Task 10: Researcher, monitor, investigator and tuner

**Files:**
- Modify: `skills/researcher/SKILL.md`, `skills/monitor/SKILL.md`, `skills/investigator/SKILL.md`, `skills/tuner/SKILL.md`, `skills/persona-seed-history.json`
- Test: `runtime/tests/Fyrd.Core.Tests/PersonaSwarmTests.cs`, `PersonaSharedSectionsTests.cs`

- [ ] **Step 1: Write failing test** `[Theory] Peasant_SameTypeSubagentsOnly_OthersThroughController` over all seven peasant ids: contains `your controller` and a same-type-only subagent sentence; does not contain `Investigator subagent` / `Reviewer subagent` / `Validator subagent` (except as "never").
  - `[Theory] Peasant_PeerMessagesFromIntroducedPeersAreWork` over all seven ids.
- [ ] **Step 2: Run** `dotnet test runtime/Fyrd.sln --filter "FullyQualifiedName~Persona"` — expect FAIL.
- [ ] **Step 3: Rewrite.** Researcher's plan review and Monitor's investigator become `Need a <role>` requests to the controller. Tuner and Monitor state they are standing sessions (`fyrd-parent-none`) and end only by their existing teardown.
- [ ] **Step 4: Run** `node scripts/seed-history.mjs`, then `dotnet test runtime/Fyrd.sln` and `node --test scripts/*.test.mjs` — expect PASS.
- [ ] **Step 5: Commit** `git commit -am "Apply the same-type subagent rule to every remaining persona"`

### Task 11: Console data layer: types, api, swarm tree, nudges

**Files:**
- Modify: `console/src/types.ts` (:112-117, :147), `console/src/api.ts` (:36-41), `console/src/prNudges.ts`, `console/src/sessionOrder.ts`
- Create: `console/src/swarms.ts`
- Test: `console/src/swarms.test.ts`, `console/src/prNudges.test.ts`, `console/src/api.test.ts`, `console/src/sessionOrder.test.ts`, `console/src/test/fixtures.ts`

**Interfaces:**
- Consumes: the Task 7 HTTP shapes.
- Produces:
  ```ts
  // types.ts
  interface HubSessionView { …; parentId: string | null; standing: boolean; summary?: string | null }
  export interface ControllerLaunch { pendingId: string; name: string; summary: string; model: string; startedAt: string; sessionId: string | null; error: string | null }
  interface HubState { …; launches?: ControllerLaunch[] }   // `controller` and ControllerInfo removed
  // api.ts
  export const launchController = (model: string, instructions: string) =>
    call<{ pendingId: string; name: string }>("POST", "/api/hub/controllers", { model, instructions });
  export const dismissLaunch = (pendingId: string) => call<void>("POST", `/api/hub/controllers/launches/${enc(pendingId)}/dismiss`);
  // swarms.ts
  export interface Swarm { controller: HubSessionView; children: HubSessionView[]; needsInput: boolean; lastActivity: string | null }
  export interface SwarmTree { starting: ControllerLaunch[]; swarms: Swarm[]; standing: HubSessionView[]; unassigned: HubSessionView[] }
  export function buildSwarms(sessions: HubSessionView[], launches: ControllerLaunch[], needsInput: (id: string) => boolean, search: string): SwarmTree;
  // prNudges.ts
  export function nudgesFor(st: PullRequestStatus, sessions: HubSessionView[]): Nudge[];
  export const owningSession = (url: string, head: string | undefined, sessions: HubSessionView[]): HubSessionView | null;
  ```
  - Delete `openController`, `createController`, `retireController`, `ControllerInfo`; delete `groupSessions`, `orderOf`, `moveSessionBy`, `moveGroupBy`, `dropSession`, `dropGroup` and their tests (keep `personaLabel`, `personaOf`). Decision: no drag-reorder for controllers; order is the spec's rule. The server's session-order endpoint stays untouched.

- [ ] **Step 1: Write failing tests** in `swarms.test.ts`:
  - `buildSwarms nests children under their controller, ordered by role then name` (`builder-2` before `builder-10`).
  - `buildSwarms sorts controllers needing input first, then by most recent activity` (a child's question bubbles to its controller's `needsInput`).
  - `buildSwarms puts fyrd-parent-none and legacy tuner/monitor in standing`.
  - `buildSwarms puts children of an unknown parent and untagged sessions in unassigned`.
  - `buildSwarms keeps a controller whose child matches the search` (children filtered to matches; a controller matching by title keeps all its children).
  - `buildSwarms shows a launch as starting until its sessionId is listed, and keeps failed launches`.
  - In `prNudges.test.ts`: `validate, review and watch go to the owning session's controller`; `disabled with "No controller for this PR" when the parent is not a live controller`; `fix failing checks still goes to the owning builder`.
  - In `api.test.ts`: `launchController posts model and instructions to /api/hub/controllers`.
- [ ] **Step 2: Run** `cd console && npx vitest run src/swarms.test.ts src/prNudges.test.ts src/api.test.ts` — expect FAIL.
- [ ] **Step 3: Implement.** `owningSession` = `owningBuilder(...)` else the first non-controller session whose `pullRequests` include the URL. Fixtures gain `parentId: null, standing: false` defaults.
- [ ] **Step 4: Run** the Step 2 command, then `npx tsc -b` (from `console/`) — vitest PASS; `tsc` errors only in `SessionsScreen.tsx`/e2e (fixed in Task 12).
- [ ] **Step 5: Commit** `git commit -am "Console: swarm tree, launch api and nudges routed by parent"`

### Task 12: Console sessions screen

**Files:**
- Create: `console/src/components/NewControllerForm.tsx`
- Modify: `console/src/screens/SessionsScreen.tsx` (:167-190, :311-335, :369-415, :541-619, :838, :866, :891), `console/src/App.css`, `console/src/screens/PersonasCard.tsx` (export `MODEL_OPTIONS`)
- Modify: `console/e2e/mockApi.ts`, `console/e2e/console.spec.ts`, `console/e2e/sessionGroups.spec.ts` (rewrite as swarm nesting)
- Test: `console/src/screens/SessionsScreen.test.tsx`

**Interfaces:**
- Consumes: `buildSwarms`, `launchController`, `dismissLaunch`, `nudgesFor(st, sessions)` (Task 11); `getPersonas()` for the controller persona's model default.
- Produces: `export function NewControllerForm(props: { defaultModel: string; onLaunched: () => void; onError: (msg: string) => void }): JSX.Element`; collapsed swarm ids persisted in `localStorage` key `fyrd.swarms.collapsed` (try/catch around every access).

- [ ] **Step 1: Write failing tests** (replace the tests at :53-135, :387-438, :640-660, :1321-1380, :1598-1640):
  - `new-controller form sits above search and the list`.
  - `model picker defaults to the controller persona's model`.
  - `Send posts model and instructions, clears the form and shows a starting row`.
  - `Send at the cap shows the server's "N/cap sessions live" text`.
  - `a failed launch row shows its error and can be dismissed`.
  - `children are indented under their controller; selecting a child opens its thread`.
  - `a collapsed controller shows its child count and a needs-input marker from a child`.
  - `controller subtitle is its launch summary`.
  - `Standing and Unassigned groups render below the swarms`.
  - `archiving a controller asks for confirmation naming the child count, then archives`.
  - `PR nudge Request validation goes to the PR's controller`; `nudge disabled with "No controller for this PR"`.
  - `every controller row is sendable under a fyrd block` (replaces the singleton one).
- [ ] **Step 2: Run** `cd console && npx vitest run src/screens/SessionsScreen.test.tsx` — expect FAIL.
- [ ] **Step 3: Implement.** Remove the Controller row, Open/Replace/Create controls, `createWarning`, persona groups and drag handlers; render `NewControllerForm`, search, `starting`, swarms (chevron row via the existing `row()`), Standing, Unassigned. `isController(s)` becomes `s.role === "controller"`. Update e2e mocks to the new state shape so `tsc -b` compiles.
- [ ] **Step 4: Run** `npx tsc -b` and `npm test` (both in `console/`) — expect no type errors and all tests PASS.
- [ ] **Step 5: Commit** `git commit -am "Console: new-controller form and nested swarm list"`

### Task 13: Docs, version bump, full run

**Files:**
- Modify: `docs/controller-skills.md`, `docs/session-skills.md` (Replace/Create Controller steps), `README.md` (:5, :24, :46-63), `docs/superpowers/specs/2026-10-31-fyrd-controller-design.md` (§6: one-line pointer "Superseded by 2026-12-01-controller-swarms-design.md"), `scripts/test-conpty.ps1` (help text: "New controller" instead of "Create Controller"), `.claude-plugin/plugin.json` (`0.2.62` → `0.2.63`)

- [ ] **Step 1:** Update the docs to describe: the new-controller form (model + instructions → Send), swarms and the parent tag, cascade archive, Standing/Unassigned groups, the session cap 409, that memory changes reach controllers launched after them, and that a plugin install takes effect for controllers launched after it (replacing "Replace Controller").
- [ ] **Step 2:** Verify no stale wording: `grep -rn "Replace Controller\|Create Controller\|controller.json\|controller/create\|retireController" --exclude-dir=node_modules --exclude-dir=.git . | grep -v "docs/superpowers"` — expect only the migration reference in `ControllerRegistry.cs` (and its test).
- [ ] **Step 3:** Bump `.claude-plugin/plugin.json` `version` to `0.2.63`.
- [ ] **Step 4: Full run** `pwsh ./scripts/release/invoke-all-tests.ps1` — expect every step to pass (.NET tests, node script tests, `npm ci`, `npx tsc -b`, vitest, Pester).
- [ ] **Step 5: Manual check (spec §7, not automatable):** `/fyrd:down`, `/fyrd:up`; Send one controller; confirm it self-tags (`fyrd-hub`, `fyrd-role-controller`) and appears once; have it start a Builder and confirm the child shows nested with `fyrd-parent-<id>`; run a builder → controller → validator introduction and one direct validator → builder round trip; archive the controller from claude.ai and confirm the next poll archives the child.
- [ ] **Step 6: Commit** `git commit -am "Docs and plugin version for controller swarms"`

---

## Self-review notes

- Spec coverage: §6.1 → T1, T3, T4; §6.2/6.5 → T8; §6.3 → T3, T4, T6, T7, T8; §6.4 → T4, T8; §6.6 → T9, T10; §6.7 → T5, T7; §6.8 → T2; §6.9 → T11, T12; §6.10 → T11; §6.11 → T11, T12; §6.13 → T4, T5, T8, T10; §6.14 → T3, T7, T8; §6.15 → T13; §7 → tests across T1–T12 plus T13 step 5.
- Builder's calls decided: `CostGuard` exempts every launched controller and routes notices to the session's own controller (T6); no drag-reorder (T11); `disable-model-invocation: true` on validator/reviewer/investigator (T9); launches are async (202 + `launches` in state) so the long CLI create never holds a request; a launch whose prompt fails is archived, not left pending.
