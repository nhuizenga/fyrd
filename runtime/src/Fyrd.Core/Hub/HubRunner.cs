using System.Text.Json;
using System.Text.RegularExpressions;
using Fyrd.Core.CloudSessions;

namespace Fyrd.Core.Hub;

/// <summary>
/// One hub poll pass: captures <c>fyrd-remember</c> and <c>fyrd-prs</c> blocks from hub sessions, finds pending
/// <c>AskUserQuestion</c> items and publishes the session list, with each session's role and parent controller, to
/// <see cref="HubState"/>. A controller is a session in the <see cref="ControllerRegistry"/> or one tagged
/// <c>fyrd-role-controller</c>; only one Fyrd launched gets controller privileges. A peasant's (or a tag-only
/// controller's) <c>scope: shared</c> block goes to <see cref="PendingMemory"/> instead of shared memory; a
/// <c>fyrd-prs</c> block's PRs and the session's own PRs among those found on its branches (see <c>RememberOwned</c>)
/// go to <see cref="SessionPullRequests"/>.
/// Passes must run sequentially (the per-session windows and the cursor file are not locked).
/// </summary>
public sealed partial class HubRunner(
    ICloudSessions cloud, HubMemory memory, HubPersonas personas, ControllerRegistry registry, ControllerManager launcher,
    HubState state, FyrdPaths paths, TimeProvider time, CostLedger ledger, CostGuard guard, PendingMemory pending,
    IOwnerMessages owner, OwnedPullRequests? ownedPrs = null, NotificationDismissals? dismissals = null,
    SessionPullRequests? sessionPrs = null, TimeSpan? prWait = null, TimeSpan? idleReadInterval = null,
    SwarmCascade? cascade = null)
{
    /// <summary>
    /// How often an idle session that has not changed is read. Most hub sessions sit idle; reading each of them every pass
    /// made a pass cost one events request per session. An idle session is still read at once when its status changes, when
    /// its last turn's summary or cost moves, or on first sight (see <c>Due</c>); a non-idle one every pass.
    /// </summary>
    public static readonly TimeSpan DefaultIdleReadInterval = TimeSpan.FromSeconds(60);

    /// <summary>
    /// How long a pass waits for its pull request refresh before publishing with the cached statuses. GitHub reads take
    /// seconds; sessions, questions and notifications must not wait on them. A refresh that runs longer requests a poll.
    /// </summary>
    public static readonly TimeSpan DefaultPrWait = TimeSpan.FromSeconds(1);

    private const string HubTag = "fyrd-hub";
    private const string RoleTagPrefix = "fyrd-role-";
    private const string ControllerRole = "controller";
    private const string ControllerRoleTag = RoleTagPrefix + ControllerRole;
    private const string RequiresAction = "requires_action";
    private const int RecentEvents = 200;
    private const int PageLimit = 100;
    /// <summary>History reads in flight at once; the first pass after a start reads every session's whole history.</summary>
    private const int FetchConcurrency = 8;
    /// <summary>Sessions whose reads may be started ahead of the one being processed (bounds buffered history).</summary>
    private const int ReadAhead = 16;
    /// <summary>On the first pass, sessions processed between progressive publishes.</summary>
    private const int PublishEvery = 10;

    /// <summary>In-memory per-session tail used for question scanning; rebuilt from the start after a restart.</summary>
    private sealed class Window
    {
        public string? After;
        public List<SessionEvent> Recent = [];
        public DateTimeOffset? LastActivity;
        /// <summary>When its events were last read, and the status and <see cref="TurnMark"/> it was listed with then.</summary>
        public DateTimeOffset LastRead;
        public string? ReadStatus;
        public string? ReadMark;
        /// <summary>The last read was set off by a change: read once more next pass, in case the turn's last events lagged it.</summary>
        public bool Settle;
    }

    /// <summary>
    /// What the listing says about the session's last turn: its <c>post_turn_summary</c> and cumulative <c>usage.cost_usd</c>
    /// (both in <c>external_metadata</c>). Either moves when a turn ends, even one that started and ended between two passes
    /// with the status idle at both, so a changed mark means there are events to read. The API carries no update time.
    /// </summary>
    private static string TurnMark(JsonElement raw)
    {
        if (raw.ValueKind != JsonValueKind.Object || !raw.TryGetProperty("external_metadata", out var meta) || meta.ValueKind != JsonValueKind.Object)
            return "";
        var summary = meta.TryGetProperty("post_turn_summary", out var p) ? p.GetRawText() : "";
        var cost = meta.TryGetProperty("usage", out var u) && u.ValueKind == JsonValueKind.Object && u.TryGetProperty("cost_usd", out var c)
            ? c.GetRawText() : "";
        return summary + "|" + cost;
    }

    /// <summary>
    /// Whether this pass reads the session's events: on first sight, whenever it is not idle (running, waiting on the owner),
    /// when its status or <see cref="TurnMark"/> changed since the last read, on the pass after such a read, and otherwise once
    /// per idle read interval. A failed read leaves the last read alone, so the session is read again next pass. Reading on a
    /// changed mark also keeps a skipped window from pairing a new <c>post_turn_summary</c> with an older turn's events (see
    /// <see cref="HubNotifications.Find"/>).
    /// </summary>
    private bool Due(CloudSession s)
    {
        if (!_windows.TryGetValue(s.Id, out var w) || w.LastRead == default || w.Settle) return true;
        if (s.SessionStatus != "idle" || s.SessionStatus != w.ReadStatus || TurnMark(s.Raw) != w.ReadMark) return true;
        return time.GetUtcNow() - w.LastRead >= (idleReadInterval ?? DefaultIdleReadInterval);
    }

    private void MarkRead(CloudSession s, Window w)
    {
        var mark = TurnMark(s.Raw);
        w.Settle = w.LastRead != default && s.SessionStatus == "idle" && (s.SessionStatus != w.ReadStatus || mark != w.ReadMark);
        w.LastRead = time.GetUtcNow();
        w.ReadStatus = s.SessionStatus;
        w.ReadMark = mark;
    }

    private readonly Dictionary<string, Window> _windows = new(StringComparer.Ordinal);
    private readonly string _cursorFile = Path.Combine(paths.HubDir, "cursors.json");
    private readonly SummaryLog _summaries = new(paths, time);
    private Dictionary<string, string>? _cursors;
    private readonly NotificationDismissals _dismissals = dismissals ?? new(paths);

    /// <summary>The controllers this pass listed or read by id as live (not archived).</summary>
    internal IReadOnlySet<string> LiveControllers { get; private set; } = new HashSet<string>();

    /// <summary>The registered controllers this pass read by id as archived or gone (404).</summary>
    internal IReadOnlySet<string> GoneControllers { get; private set; } = new HashSet<string>();
    private readonly SessionPullRequests _sessionPrs = sessionPrs ?? new(paths, time);
    private readonly SwarmCascade _cascade = cascade ?? new(cloud, registry);

    [GeneratedRegex("^[a-z0-9-]{1,40}$", RegexOptions.CultureInvariant)]
    private static partial Regex ScopeRegex();

    public async Task PollOnceAsync(CancellationToken ct)
    {
        try
        {
            await PassAsync(ct);
        }
        catch (Exception e) when (e is CloudSessionAuthException or ClaudeAuthMissingException)
        {
            state.SignedOut = true;
            state.LastPollAt = time.GetUtcNow();
        }
    }

    private async Task PassAsync(CancellationToken ct)
    {
        string? lastError = null;
        var sessions = (await cloud.ListByTagAsync(HubTag, ct))
            .Where(s => s.SessionStatus != "archived")
            .ToList();
        var previousViews = state.Sessions.ToDictionary(v => v.Id, StringComparer.Ordinal);
        var previousQuestions = state.Questions.ToLookup(q => q.SessionId, StringComparer.Ordinal);
        var previousNotifications = state.Notifications.ToLookup(n => n.SessionId, StringComparer.Ordinal);

        var views = new List<HubSessionView>();
        var questions = new List<HubQuestion>();
        var notifications = new List<HubNotification>();
        var failed = new HashSet<string>(StringComparer.Ordinal);

        // A controller tags itself fyrd-hub only once its opening prompt runs, and may never do so: fetch every
        // registered one the listing missed by its id. One read as archived or gone is left for the cascade.
        var goneControllers = new HashSet<string>(StringComparer.Ordinal);
        foreach (var cid in registry.List().Select(e => e.SessionId).Where(id => sessions.All(s => s.Id != id)).ToList())
        {
            try
            {
                var c = await cloud.GetAsync(cid, ct);
                if (c.SessionStatus != "archived") sessions.Add(c);
                else goneControllers.Add(cid);
            }
            catch (CloudSessionApiException e) when (e.Status == 404) { goneControllers.Add(cid); }
            catch (Exception e) when (e is not (CloudSessionAuthException or ClaudeAuthMissingException)
                                      && (e is not OperationCanceledException || !ct.IsCancellationRequested))
            {
                // Unknown liveness: keep what the last pass showed.
                lastError ??= $"{cid}: {e.Message}";
                failed.Add(cid);
                if (previousViews.TryGetValue(cid, out var old)) views.Add(old);
                questions.AddRange(previousQuestions[cid]);
                notifications.AddRange(previousNotifications[cid]);
            }
        }

        // A session that tagged itself a controller is known from now on (for its children's cascade), without privileges.
        foreach (var s in sessions)
            if (!registry.Contains(s.Id) && s.Tags.Contains(ControllerRoleTag))
                registry.Upsert(new ControllerEntry(s.Id, string.IsNullOrEmpty(s.Title) ? s.Id : s.Title, "", time.GetUtcNow(),
                    Launched: false));
        LiveControllers = sessions.Where(IsController).Select(s => s.Id).ToHashSet(StringComparer.Ordinal);
        GoneControllers = goneControllers;

        // Nothing to show yet (first pass after a start): publish the bare list now, so the console does not wait for
        // every session's history to be read. Later passes keep showing the previous views until they finish.
        var firstPass = previousViews.Count == 0 && sessions.Count > 0;
        if (firstPass)
            state.Publish(sessions.Select(s => View(s, null)).ToList(), [], null, state.Budget);

        // The reads are the slow part and independent, so they overlap; everything that touches shared state stays sequential.
        using var fetchCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var due = sessions.Where(Due).Select(s => s.Id).ToHashSet(StringComparer.Ordinal);
        var fetches = new Fetches(this, sessions, due, fetchCts.Token);
        try
        {
            // Inside the try: a pass cancelled while it waits must still observe the reads already started.
            await AwaitPrRefreshAsync(sessions, ct);
            for (var i = 0; i < sessions.Count; i++)
            {
                var s = sessions[i];
                ct.ThrowIfCancellationRequested();
                _summaries.RecordPolled(s.Id, Title(s), s.Raw);
                try
                {
                    var w = await PollSessionAsync(s, fetches.Take(s), ct);
                    if (due.Contains(s.Id)) MarkRead(s, w);
                    var owned = OwnedSet.Empty;
                    if (ownedPrs is not null)
                    {
                        // Cached only: the GitHub reads run in the pass's refresh, never inside this loop.
                        owned = ownedPrs.Cached(RepoAndBranch(s.Raw).Repo, Branches(s.Raw));
                        RememberOwned(s, owned);
                    }
                    views.Add(View(s, w.LastActivity, owned));
                    // A can_use_tool left unanswered by an interrupt stays in the log; only a session that is actually
                    // waiting on the owner has a live question.
                    if (s.SessionStatus == RequiresAction)
                        questions.AddRange(PendingQuestions.Find(s.Id, Title(s), w.Recent));
                    else if (HubNotifications.Find(s, Title(s), w.Recent) is { } n && !_dismissals.Contains(n.Id))
                        notifications.Add(n);
                }
                catch (Exception e) when (e is not (CloudSessionAuthException or ClaudeAuthMissingException)
                                          && (e is not OperationCanceledException || !ct.IsCancellationRequested))
                {
                    lastError ??= $"{s.Id}: {e.Message}";
                    failed.Add(s.Id);
                    views.Add(previousViews.TryGetValue(s.Id, out var old) ? old : View(s, null));
                    questions.AddRange(previousQuestions[s.Id]);
                    notifications.AddRange(previousNotifications[s.Id]);
                }

                // First pass only: let rows fill in as they are read instead of all at the end.
                if (firstPass && (i + 1) % PublishEvery == 0 && i + 1 < sessions.Count)
                    state.Publish(views.Concat(sessions.Skip(i + 1).Select(r => View(r, null))).ToList(),
                        questions.OrderBy(q => q.AskedAt).ToList(), null, state.Budget);
            }
        }
        finally
        {
            // An aborted pass (sign-out, shutdown) must not leave reads running or their failures unobserved.
            fetchCts.Cancel();
            fetches.Observe();
        }

        Prune(sessions.Select(s => s.Id).Concat(failed).ToHashSet(StringComparer.Ordinal));

        // Views carry costs when published; interrupts and Controller messages come after, so slow calls never delay them.
        CostPass? costPass = null;
        var costLive = views.Select(v => (v.Id, v.Title, v.ParentId)).ToList();
        try
        {
            costPass = guard.Build(costLive.Select(l => l.Id).ToList());
            views = views.Select(v => costPass.Views.TryGetValue(v.Id, out var cost) ? v with { Cost = cost } : v).ToList();
        }
        catch (Exception e) when (e is not (CloudSessionAuthException or ClaudeAuthMissingException)
                                  && (e is not OperationCanceledException || !ct.IsCancellationRequested))
        {
            lastError ??= $"budget: {e.Message}";
            views = views.Select(v => v.Cost is null && previousViews.TryGetValue(v.Id, out var old) ? v with { Cost = old.Cost } : v).ToList();
        }

        state.Publish(views, questions.OrderBy(q => q.AskedAt).ToList(), failed, costPass?.Budget ?? state.Budget, PullRequestStatuses(views));
        state.PublishNotifications(notifications);

        var liveIds = sessions.Select(s => s.Id).ToHashSet(StringComparer.Ordinal);
        // A session this pass could not read is alive as far as anyone knows: only the cloud's own answer reaps one.
        var reapLive = liveIds.Concat(failed).ToHashSet(StringComparer.Ordinal);
        launcher.Prune(liveIds, goneControllers);
        foreach (var (name, post) in new (string, Func<Task>)[]
                 {
                     ("cascade", () => CascadeAsync(sessions, ct)),
                     ("reap", () => _sessionPrs.ReapAsync(cloud, reapLive, ct)),
                 })
        {
            try { await post(); }
            catch (Exception e) when (e is not (CloudSessionAuthException or ClaudeAuthMissingException)
                                      && (e is not OperationCanceledException || !ct.IsCancellationRequested))
            {
                lastError ??= $"{name}: {e.Message}";
            }
        }

        async Task CascadeAsync(IReadOnlyList<CloudSession> listed, CancellationToken token)
        {
            var result = await _cascade.RunAsync(
                listed.Select(x => (x.Id, Role(x) ?? "", (IReadOnlyList<string>)x.Tags)).ToList(),
                LiveControllers, GoneControllers, token);
            lastError ??= result.Error;
            // The archived children drop out of the list on the next pass: run it now.
            if (result.Archived.Count > 0) state.RequestPoll();
        }

        if (costPass is not null)
        {
            try
            {
                var liveControllers = LiveControllers.Where(c => !failed.Contains(c)).ToHashSet(StringComparer.Ordinal);
                lastError ??= await guard.EnforceAsync(costLive, costPass, liveControllers, ct);
            }
            catch (Exception e) when (e is not (CloudSessionAuthException or ClaudeAuthMissingException)
                                      && (e is not OperationCanceledException || !ct.IsCancellationRequested))
            {
                lastError ??= $"budget: {e.Message}";
            }
        }

        state.SignedOut = false;
        state.LastError = lastError;
        state.LastPollAt = time.GetUtcNow();
    }

    /// <summary>One pull request refresh; <c>Watched</c> is set once a pass gave up waiting and asked to poll when it finishes.</summary>
    private sealed class PrRefresh(Task<bool> task)
    {
        public Task<bool> Task { get; } = task;
        public int Watched;
    }

    private PrRefresh? _prRefresh;

    /// <summary>
    /// Starts a refresh of every session's repo listing and owned partial PRs (<see cref="OwnedPullRequests.RefreshAsync"/>),
    /// or joins the one still running, then waits for it at most <see cref="DefaultPrWait"/>, while the event reads already
    /// run. The loop after this reads only <see cref="OwnedPullRequests.Cached"/>. A refresh that outlives the wait requests a
    /// poll when it finishes with anything new, so its statuses are published on the next pass instead of after the delay.
    /// </summary>
    private async Task AwaitPrRefreshAsync(IReadOnlyList<CloudSession> sessions, CancellationToken ct)
    {
        if (ownedPrs is null) return;
        var refresh = _prRefresh;
        if (refresh is null || refresh.Task.IsCompleted)
        {
            var targets = sessions.Select(s => (RepoAndBranch(s.Raw).Repo, (IEnumerable<string?>)Branches(s.Raw))).ToList();
            var started = new PrRefresh(Task.Run(async () =>
            {
                try { return await ownedPrs.RefreshAsync(targets, ct); }
                catch (Exception) when (!ct.IsCancellationRequested) { return false; }
            }, ct));
            _prRefresh = refresh = started;
        }
        var wait = prWait ?? DefaultPrWait;
        using var waitCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var done = await System.Threading.Tasks.Task.WhenAny(refresh.Task, System.Threading.Tasks.Task.Delay(wait, time, waitCts.Token));
        waitCts.Cancel();
        ct.ThrowIfCancellationRequested();
        // Only a refresh this pass did not wait out asks for a poll (once): one that finished in time is already published.
        if (done != refresh.Task && Interlocked.CompareExchange(ref refresh.Watched, 1, 0) == 0)
            _ = refresh.Task.ContinueWith(t =>
            {
                if (t.Status == TaskStatus.RanToCompletion && t.Result) state.RequestPoll();
            }, CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
    }

    /// <summary>
    /// The sessions' event reads: at most <see cref="FetchConcurrency"/> in flight and at most <see cref="ReadAhead"/>
    /// sessions ahead of the one being processed, so a long list does not buffer every history at once. A result is
    /// released once taken.
    /// </summary>
    private sealed class Fetches
    {
        private readonly HubRunner _runner;
        private readonly IReadOnlyList<CloudSession> _sessions;
        private readonly CancellationToken _ct;
        private readonly SemaphoreSlim _gate = new(FetchConcurrency);
        private readonly Dictionary<string, Task<List<SessionEvent>>> _tasks = new(StringComparer.Ordinal);
        private readonly HashSet<string> _due;
        private static readonly Task<List<SessionEvent>> Nothing = Task.FromResult(new List<SessionEvent>());
        private int _started;
        private int _taken;

        /// <param name="due">The sessions this pass reads; any other one is taken as having no new events.</param>
        public Fetches(HubRunner runner, IReadOnlyList<CloudSession> sessions, HashSet<string> due, CancellationToken ct)
        {
            (_runner, _sessions, _due, _ct) = (runner, sessions, due, ct);
            Pump(0);
        }

        private void Pump(int consumed)
        {
            while (_started < _sessions.Count && _started < consumed + ReadAhead)
            {
                var id = _sessions[_started++].Id;
                if (!_due.Contains(id) || _tasks.ContainsKey(id)) continue; // not read this pass, or a duplicate id sharing the first read
                var after = _runner._windows.TryGetValue(id, out var w) ? w.After : null;
                _tasks.Add(id, Task.Run(async () =>
                {
                    await _gate.WaitAsync(_ct);
                    try { return await _runner.FetchAfterAsync(id, after, _ct); }
                    finally { _gate.Release(); }
                }, _ct));
            }
        }

        public Task<List<SessionEvent>> Take(CloudSession s)
        {
            Pump(++_taken);
            if (!_due.Contains(s.Id)) return Nothing;
            if (_tasks.Remove(s.Id, out var t)) return t;
            // Only a duplicate id gets here: its first read was already taken.
            return _runner.FetchAfterAsync(s.Id, _runner._windows.TryGetValue(s.Id, out var w) ? w.After : null, _ct);
        }

        /// <summary>Marks every read still held as observed, so an abandoned one never raises an unobserved fault.</summary>
        public void Observe()
        {
            foreach (var t in _tasks.Values) _ = t.ContinueWith(x => _ = x.Exception, TaskContinuationOptions.OnlyOnFaulted);
        }
    }

    private async Task<Window> PollSessionAsync(CloudSession s, Task<List<SessionEvent>> fetch, CancellationToken ct)
    {
        _windows.TryGetValue(s.Id, out var w);
        var firstSight = w is null;
        var fetched = await fetch;

        // Memory capture follows the persisted cursor. After a restart the window starts over from the beginning,
        // so skip everything up to the stored cursor; if that event is gone, capture nothing rather than duplicate.
        IEnumerable<SessionEvent> fresh = fetched;
        var cursors = Cursors();
        if (firstSight && cursors.TryGetValue(s.Id, out var cursor))
        {
            var idx = fetched.FindIndex(e => e.Uuid == cursor);
            fresh = idx >= 0 ? fetched.Skip(idx + 1) : [];
        }
        Capture(s, fresh, cursors);
        ledger.Feed(s.Id, fetched);
        ledger.Observe(s.Id, s.Raw);
        if (fetched.Count > 0 && fetched[^1].Uuid is { Length: > 0 } last && (!cursors.TryGetValue(s.Id, out var c) || c != last))
        {
            cursors[s.Id] = last;
            SaveCursors();
        }

        w ??= new Window();
        if (fetched.Count > 0)
        {
            w.Recent.AddRange(fetched);
            if (w.Recent.Count > RecentEvents) w.Recent.RemoveRange(0, w.Recent.Count - RecentEvents);
            w.After = fetched[^1].Uuid;
            var newest = fetched.Max(e => e.CreatedAt);
            if (newest != default && (w.LastActivity is null || newest > w.LastActivity)) w.LastActivity = newest;
        }
        _windows[s.Id] = w;
        return w;
    }

    private async Task<List<SessionEvent>> FetchAfterAsync(string sessionId, string? after, CancellationToken ct)
    {
        var events = new List<SessionEvent>();
        await foreach (var e in cloud.AllEventsAsync(sessionId, after, PageLimit, ct)) events.Add(e);
        return events;
    }

    /// <summary>
    /// Persists the cursor after each event that added memory, queued a proposal or added a PR relationship, so a later
    /// failure never re-adds it (re-adding a PR would be harmless anyway: the cache is a set).
    /// </summary>
    private void Capture(CloudSession s, IEnumerable<SessionEvent> events, Dictionary<string, string> cursors)
    {
        var role = Role(s);
        // Only a controller Fyrd launched writes shared memory directly; a session that only tagged itself one waits like a peasant.
        var isController = IsPrivileged(s);
        var source = Title(s);
        foreach (var e in events)
        {
            if (e.Type != "assistant" || string.IsNullOrEmpty(e.Text)) continue;
            var consumed = false;
            foreach (var d in RememberBlock.Parse(e.Text))
            {
                var at = e.CreatedAt == default ? time.GetUtcNow() : e.CreatedAt;
                if (d.Scope == "shared" && !isController)
                {
                    // A peasant's shared memory reaches every session, so it waits for the owner's approval.
                    pending.Add(d.Text, source, s.Id, at);
                    consumed = true;
                    continue;
                }
                string? scope = d.Scope == "shared" || isController ? HubMemory.Shared
                    : role is not null && role != HubMemory.Shared && ScopeRegex().IsMatch(role) ? role
                    : null;
                if (scope is null) continue;
                memory.Add(scope, d.Text, source, at);
                consumed = true;
            }
            // Only the session's own reply names its PRs: a subagent's or worker's message (it may be about any branch) does not.
            var prs = HubNotifications.IsSubagent(e) ? [] : PullRequestBlock.Parse(e.Text);
            if (prs.Count > 0 && _sessionPrs.Add(s.Id, prs, SessionPullRequests.FromBlock, e.CreatedAt == default ? null : e.CreatedAt).Count > 0)
                consumed = true;
            if (consumed && e.Uuid.Length > 0)
            {
                cursors[s.Id] = e.Uuid;
                SaveCursors();
            }
        }
    }

    /// <summary>Drops in-memory windows only. Persisted memory cursors are never pruned: a session that is archived and
    /// restored, or missing from one listing, must not have its history captured again.</summary>
    private void Prune(HashSet<string> live)
    {
        foreach (var id in _windows.Keys.Where(id => !live.Contains(id)).ToList()) _windows.Remove(id);
    }

    /// <summary>
    /// Caches the PRs the branch matching found that are this session's own: a relationship stays once it exists. A direct
    /// match is by branch name only, so it is never cached when its head is in a fork (a fork's branch merely shares the
    /// name) or is the repo's default branch (a session on <c>main</c> matches every PR from <c>main</c>), or when the
    /// listing did not say which branch is the default. Branch names are also reused (a recycled peasant keeps
    /// <c>fyrd/&lt;title&gt;</c>), so any other direct match is cached only while it is open, or when it was opened at or
    /// after the session was created; a merged or closed PR from before the session, or one with no known creation time, is
    /// shown while the matching finds it but never cached. Stack matches are always open same-repo PRs (the walk ignores
    /// merged, closed and fork PRs); one is cached only when it is reachable from a direct match on a branch that is not the
    /// default (<see cref="OwnedSet.OwnStacked"/>), so a PR from <c>main</c> to <c>release</c> does not bring in its neighbours.
    /// </summary>
    private void RememberOwned(CloudSession s, OwnedSet owned)
    {
        if (owned.Urls.Count == 0) return;
        var stacked = owned.Stacked.ToHashSet(StringComparer.Ordinal);
        var ownStacked = owned.OwnStacked.ToHashSet(StringComparer.Ordinal);
        var direct = owned.Direct.ToDictionary(p => p.Url, StringComparer.Ordinal);
        var sessionCreated = CreatedAt(s.Raw);
        // One at a time, in the listing's order, so the cache keeps that order; only a new PR writes the file.
        foreach (var url in owned.Urls)
        {
            if (stacked.Contains(url))
            {
                if (ownStacked.Contains(url)) _sessionPrs.Add(s.Id, [url], SessionPullRequests.FromStack);
            }
            else if (direct.TryGetValue(url, out var pr) && OwnDirectMatch(pr, owned.DefaultBranch, sessionCreated))
                _sessionPrs.Add(s.Id, [url], SessionPullRequests.FromBranch);
        }
    }

    private static bool OwnDirectMatch(PullRequestHead pr, string? defaultBranch, DateTimeOffset? sessionCreated) =>
        !pr.CrossRepository && !string.IsNullOrEmpty(defaultBranch) && pr.Branch != defaultBranch
        && (pr.State == "open" || (pr.CreatedAt is { } opened && sessionCreated is { } created && opened >= created));

    /// <summary>
    /// A session's pull requests: the ones found now on its repo and branches (the cloud API reports none itself), then
    /// every other one cached for it (<see cref="SessionPullRequests"/>: named in a <c>fyrd-prs</c> block, or found on its
    /// branches before), oldest first. A cached PR the matching no longer finds counts as stacked when it was cached as one.
    /// </summary>
    private HubSessionView View(CloudSession s, DateTimeOffset? lastActivity, OwnedSet? owned = null)
    {
        var (repo, branch) = RepoAndBranch(s.Raw);
        var urls = (owned?.Urls ?? []).ToList();
        var stacked = (owned?.Stacked ?? []).ToList();
        foreach (var cached in _sessionPrs.For(s.Id))
        {
            if (urls.Contains(cached.Url, StringComparer.OrdinalIgnoreCase)) continue;
            urls.Add(cached.Url);
            if (cached.Source == SessionPullRequests.FromStack) stacked.Add(cached.Url);
        }
        var role = Role(s) ?? "";
        var controller = IsController(s);
        return new HubSessionView(s.Id, Title(s), role, s.SessionStatus ?? "unknown", repo, branch,
            CreatedAt(s.Raw), lastActivity, s.Tags.ToList())
        {
            ParentId = controller ? null : HubSessionView.ParentOf(s.Tags),
            Standing = !controller && HubSessionView.IsStanding(role, s.Tags),
            Summary = controller ? registry.Get(s.Id)?.Summary ?? "" : null,
            Repos = Repos(s.Raw),
            Branches = Branches(s.Raw),
            PullRequests = urls,
            StackedPullRequests = stacked,
        };
    }

    /// <summary>The listed status of every PR any session owns, one entry per URL.</summary>
    private IReadOnlyDictionary<string, PullRequestStatus> PullRequestStatuses(IEnumerable<HubSessionView> views)
    {
        var map = new Dictionary<string, PullRequestStatus>(StringComparer.Ordinal);
        if (ownedPrs is null) return map;
        foreach (var url in views.SelectMany(v => v.PullRequests).Distinct(StringComparer.Ordinal))
            if (ownedPrs.Status(url) is { } status) map[url] = status;
        return map;
    }

    /// <summary>In the registry (launched, migrated or seen by tag before), or tagged <c>fyrd-role-controller</c>.</summary>
    private bool IsController(CloudSession s) => registry.Contains(s.Id) || s.Tags.Contains(ControllerRoleTag);

    /// <summary>A controller Fyrd launched: the only kind whose shared memory skips the owner's approval.</summary>
    private bool IsPrivileged(CloudSession s) => registry.IsLaunched(s.Id);

    private string Title(CloudSession s) =>
        !string.IsNullOrEmpty(s.Title) ? s.Title : IsController(s) ? ControllerRole : s.Id;

    /// <summary>Controllers by <see cref="IsController"/>; others by their role tag.</summary>
    private string? Role(CloudSession s) =>
        IsController(s) ? ControllerRole
        : s.Tags.FirstOrDefault(t => t.StartsWith(RoleTagPrefix, StringComparison.Ordinal))?[RoleTagPrefix.Length..];

    private static DateTimeOffset? CreatedAt(JsonElement raw) =>
        Str(raw, "created_at") is { } v && DateTimeOffset.TryParse(v, out var at) ? at : null;

    private static string RepoName(string url)
    {
        const string gh = "https://github.com/";
        var repo = url.StartsWith(gh, StringComparison.OrdinalIgnoreCase) ? url[gh.Length..].TrimEnd('/') : url;
        return repo.EndsWith(".git", StringComparison.OrdinalIgnoreCase) ? repo[..^4] : repo;
    }

    /// <summary>Every attached repo, in source order, without duplicates.</summary>
    private static IReadOnlyList<string> Repos(JsonElement raw)
    {
        var list = new List<string>();
        if (raw.ValueKind == JsonValueKind.Object && raw.TryGetProperty("session_context", out var ctx)
            && ctx.ValueKind == JsonValueKind.Object && ctx.TryGetProperty("sources", out var sources)
            && sources.ValueKind == JsonValueKind.Array)
            foreach (var src in sources.EnumerateArray())
                if (Str(src, "url") is { Length: > 0 } url) list.Add(RepoName(url));
        return list.Distinct(StringComparer.Ordinal).ToList();
    }

    private static (string? Repo, string? Branch) RepoAndBranch(JsonElement raw)
    {
        var ctx = raw.ValueKind == JsonValueKind.Object && raw.TryGetProperty("session_context", out var c) ? c : default;
        string? repo = null;
        if (First(ctx, "sources") is { } src && Str(src, "url") is { Length: > 0 } url)
            repo = RepoName(url);
        // The live branch comes first: builders' outcomes are empty, so it is usually the only source.
        var branch = LiveBranch(raw);
        if (branch is null && First(ctx, "outcomes") is { } outcome
            && outcome.TryGetProperty("git_info", out var gi) && gi.ValueKind == JsonValueKind.Object
            && First(gi, "branches") is { ValueKind: JsonValueKind.String } b)
            branch = b.GetString();
        return (repo, branch);
    }

    /// <summary>The first non-empty value of <c>external_metadata.current_branches</c> (keyed by mount path).</summary>
    private static string? LiveBranch(JsonElement raw) => LiveBranches(raw).FirstOrDefault();

    private static IEnumerable<string> LiveBranches(JsonElement raw)
    {
        if (raw.ValueKind != JsonValueKind.Object || !raw.TryGetProperty("external_metadata", out var em)
            || em.ValueKind != JsonValueKind.Object || !em.TryGetProperty("current_branches", out var cb)
            || cb.ValueKind != JsonValueKind.Object)
            yield break;
        foreach (var p in cb.EnumerateObject())
            if (p.Value.ValueKind == JsonValueKind.String && p.Value.GetString() is { Length: > 0 } name) yield return name;
    }

    /// <summary>Every branch the session has: all live ones (one per mount) and all its outcomes' branches.</summary>
    private static IReadOnlyList<string> Branches(JsonElement raw)
    {
        var all = LiveBranches(raw).ToList();
        if (raw.ValueKind == JsonValueKind.Object && raw.TryGetProperty("session_context", out var ctx)
            && ctx.ValueKind == JsonValueKind.Object && ctx.TryGetProperty("outcomes", out var outcomes)
            && outcomes.ValueKind == JsonValueKind.Array)
            foreach (var o in outcomes.EnumerateArray())
                if (o.ValueKind == JsonValueKind.Object && o.TryGetProperty("git_info", out var gi) && gi.ValueKind == JsonValueKind.Object
                    && gi.TryGetProperty("branches", out var bs) && bs.ValueKind == JsonValueKind.Array)
                    foreach (var b in bs.EnumerateArray())
                        if (b.ValueKind == JsonValueKind.String && b.GetString() is { Length: > 0 } name) all.Add(name);
        return all.Distinct(StringComparer.Ordinal).ToList();
    }

    private static JsonElement? First(JsonElement obj, string name) =>
        obj.ValueKind == JsonValueKind.Object && obj.TryGetProperty(name, out var arr)
        && arr.ValueKind == JsonValueKind.Array && arr.GetArrayLength() > 0
            ? arr[0] : null;

    private static string? Str(JsonElement e, string name) =>
        e.ValueKind == JsonValueKind.Object && e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String
            ? v.GetString() : null;

    private Dictionary<string, string> Cursors()
    {
        if (_cursors is not null) return _cursors;
        try
        {
            if (File.Exists(_cursorFile))
                _cursors = JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(_cursorFile), Json.Options);
        }
        catch (Exception e) when (e is JsonException or IOException or UnauthorizedAccessException) { }
        return _cursors ??= new Dictionary<string, string>(StringComparer.Ordinal);
    }

    private void SaveCursors() => AtomicFile.Write(_cursorFile, JsonSerializer.Serialize(Cursors(), Json.Options));
}
