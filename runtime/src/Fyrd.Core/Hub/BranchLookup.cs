namespace Fyrd.Core.Hub;

/// <summary>
/// The branches that exist, per repo, among the names asked about. <c>Complete</c> is false when some name could not be
/// checked (GitHub failed or was rate limited, or the per-call limit cut the list), so an absent name then means unknown.
/// </summary>
public sealed record BranchLookupResult(IReadOnlyDictionary<string, IReadOnlyList<string>> Repos, bool Complete);

/// <summary>
/// Answers which of some candidate branch names exist in a session's repos, for the console's branch links. One read-only GitHub
/// call per name and repo (<see cref="IGitHub.BranchExistsAsync"/>), behind:
/// a cache of both answers (found for <see cref="PositiveTtl"/>, not found for <see cref="NegativeTtl"/>, a failed check for only
/// <see cref="FailureTtl"/>), at most <see cref="MaxCache"/> entries;
/// at most <see cref="MaxNames"/> names of at most <see cref="GitHubBranch.MaxLength"/> characters, <see cref="MaxRepos"/> repos
/// and <see cref="MaxLookupsPerCall"/> uncached checks per call, with <see cref="MaxParallelPerCall"/> in flight per call and
/// <see cref="MaxParallel"/> overall;
/// the uncached checks are ordered before the per-call cut: pairs never checked (no cache entry) first, then pairs whose entry
/// expired, the longest expired first, and within a group name by name across all repos. So a cut leaves the last names unchecked in
/// every repo (reported incomplete) rather than skipping whole repos, and a resend (the console resends after at least a minute,
/// when the not-found entries have expired) goes on with the names not checked yet and then with the longest expired (ordered by cache expiry, which only approximates
/// last-checked order because the TTLs differ: 20 s, 1 min, 10 min), instead of checking the same first names again for ever. The console sends at most <see cref="MaxLookupsPerCall"/>
/// divided by the repo count names per request so that a request is not cut at all;
/// a pause on GitHub's rate limit (no calls until it lifts, at most <see cref="MaxPause"/>);
/// and <see cref="TryAcquire"/>, a per-session call limit to check before any of that.
/// A GitHub failure never throws out of <see cref="FindAsync"/>: the name is reported as unknown. The caller supplies the repos, from
/// the server's own session record, never from the request.
/// </summary>
public sealed class BranchLookup(IGitHub github, TimeProvider? time = null)
{
    public const int MaxNames = 30;
    public const int MaxRepos = 4;
    public const int MaxLookupsPerCall = 60;
    public const int MaxParallelPerCall = 4;
    public const int MaxParallel = 8;
    public const int MaxCache = 5000;
    public const int CallsPerMinutePerSession = 60;
    public static readonly TimeSpan PositiveTtl = TimeSpan.FromMinutes(10);
    public static readonly TimeSpan NegativeTtl = TimeSpan.FromMinutes(1);
    public static readonly TimeSpan FailureTtl = TimeSpan.FromSeconds(20);
    public static readonly TimeSpan MaxPause = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan MinPause = TimeSpan.FromSeconds(30);

    private readonly TimeProvider _time = time ?? TimeProvider.System;
    private readonly SemaphoreSlim _gate = new(MaxParallel);
    private readonly object _lock = new();
    // Exists is null for a failed check.
    private readonly Dictionary<string, (bool? Exists, DateTimeOffset Expires)> _cache = new(StringComparer.Ordinal);
    private readonly Dictionary<string, Queue<DateTimeOffset>> _calls = new(StringComparer.Ordinal);
    private DateTimeOffset _pausedUntil = DateTimeOffset.MinValue;

    /// <summary>Counts one call for the session; false when it made <see cref="CallsPerMinutePerSession"/> in the last minute.</summary>
    public bool TryAcquire(string sessionId)
    {
        var now = _time.GetUtcNow();
        lock (_lock)
        {
            if (_calls.Count > 1000)
                foreach (var k in _calls.Where(c => c.Value.Count == 0 || c.Value.Peek() <= now - TimeSpan.FromMinutes(1)).Select(c => c.Key).ToList())
                    _calls.Remove(k);
            if (!_calls.TryGetValue(sessionId, out var q)) _calls[sessionId] = q = new Queue<DateTimeOffset>();
            while (q.Count > 0 && q.Peek() <= now - TimeSpan.FromMinutes(1)) q.Dequeue();
            if (q.Count >= CallsPerMinutePerSession) return false;
            q.Enqueue(now);
            return true;
        }
    }

    /// <summary>
    /// Which of <paramref name="names"/> exist in each of <paramref name="repos"/>. Throws <see cref="ArgumentException"/> for a name
    /// that is not a plain branch name or for more than <see cref="MaxNames"/>; repos that are not plain <c>owner/repo</c> slugs are
    /// skipped, and only the first <see cref="MaxRepos"/> distinct ones are used.
    /// </summary>
    public async Task<BranchLookupResult> FindAsync(IEnumerable<string> repos, IReadOnlyList<string> names, CancellationToken ct = default)
    {
        var wanted = names.Distinct(StringComparer.Ordinal).ToList();
        if (wanted.Count > MaxNames) throw new ArgumentException($"At most {MaxNames} branch names per request.");
        if (wanted.FirstOrDefault(n => !GitHubBranch.IsValid(n)) is { } bad)
            throw new ArgumentException(bad.Length > GitHubBranch.MaxLength ? $"A branch name is at most {GitHubBranch.MaxLength} characters." : "That is not a plain branch name.");
        var slugs = repos.Where(GitHubRepo.IsValid).Distinct(StringComparer.OrdinalIgnoreCase).Take(MaxRepos).ToList();

        var found = slugs.ToDictionary(r => r, _ => new List<string>(), StringComparer.Ordinal);
        var complete = true;
        // Stale is when the pair's expired cache entry ran out; null when the pair was never checked (or its entry was dropped).
        var todo = new List<(string Repo, string Name, DateTimeOffset? Stale)>();
        var now = _time.GetUtcNow();
        lock (_lock)
        {
            // Name by name across every repo (not repo by repo), so when the per-call cap cuts the list the unchecked names are
            // the last ones in every repo, never whole repos left out.
            foreach (var name in wanted)
                foreach (var repo in slugs)
                {
                    if (_cache.TryGetValue(Key(repo, name), out var hit) && hit.Expires > now)
                    {
                        if (hit.Exists is true) found[repo].Add(name);
                        else if (hit.Exists is null) complete = false;
                    }
                    else todo.Add((repo, name, hit.Expires == default ? null : hit.Expires));
                }
        }

        if (todo.Count > MaxLookupsPerCall)
        {
            // A resend comes after the not-found entries expired, so cutting in name order would check the same first names again
            // and never reach the rest. Never-checked pairs go first, then the longest expired ones (by cache expiry, an
            // approximation of last-checked order with mixed TTLs of 20 s, 1 min and 10 min; the stable sort keeps the name-by-name
            // order within a group).
            complete = false;
            todo = todo.OrderBy(t => t.Stale is null ? 0 : 1).ThenBy(t => t.Stale).Take(MaxLookupsPerCall).ToList();
        }
        if (todo.Count > 0 && Paused(now)) { complete = false; todo.Clear(); }
        var perCall = new SemaphoreSlim(MaxParallelPerCall);
        var answers = await Task.WhenAll(todo.Select(async t =>
        {
            await perCall.WaitAsync(ct);
            try
            {
                await _gate.WaitAsync(ct);
                try { return (t.Repo, t.Name, Exists: await CheckAsync(t.Repo, t.Name, ct)); }
                finally { _gate.Release(); }
            }
            finally { perCall.Release(); }
        }));
        foreach (var (repo, name, exists) in answers)
        {
            if (exists is true) found[repo].Add(name);
            else if (exists is null) complete = false;
        }
        // Keep the order the names were asked in.
        var order = wanted.Select((n, i) => (n, i)).ToDictionary(x => x.n, x => x.i, StringComparer.Ordinal);
        return new BranchLookupResult(
            found.ToDictionary(kv => kv.Key, kv => (IReadOnlyList<string>)kv.Value.OrderBy(n => order[n]).ToList(), StringComparer.Ordinal),
            complete);
    }

    /// <summary>One GitHub check, cached. Null (and a short-lived cache entry) when GitHub could not answer.</summary>
    private async Task<bool?> CheckAsync(string repo, string name, CancellationToken ct)
    {
        if (Paused(_time.GetUtcNow())) return null;
        bool? exists;
        var ttl = FailureTtl;
        try
        {
            exists = await github.BranchExistsAsync(repo, name, ct);
            ttl = exists is true ? PositiveTtl : NegativeTtl;
        }
        catch (GitHubRateLimitException e)
        {
            exists = null;
            var now = _time.GetUtcNow();
            var until = new[] { new[] { e.ResetAt, now + MinPause }.Max(), now + MaxPause }.Min();
            lock (_lock) _pausedUntil = until;
        }
        catch (Exception e) when (e is GitHubException or HttpRequestException or TimeoutException
            || (e is OperationCanceledException && !ct.IsCancellationRequested))
        {
            exists = null;
        }
        Store(Key(repo, name), exists, ttl);
        return exists;
    }

    private bool Paused(DateTimeOffset now) { lock (_lock) return now < _pausedUntil; }

    private static string Key(string repo, string name) => repo.ToLowerInvariant() + "\n" + name;

    private void Store(string key, bool? exists, TimeSpan ttl)
    {
        var now = _time.GetUtcNow();
        lock (_lock)
        {
            if (_cache.Count >= MaxCache && !_cache.ContainsKey(key))
            {
                foreach (var k in _cache.Where(c => c.Value.Expires <= now).Select(c => c.Key).ToList()) _cache.Remove(k);
                // Still full: drop the tenth of the entries that expire first.
                if (_cache.Count >= MaxCache)
                    foreach (var k in _cache.OrderBy(c => c.Value.Expires).Take(MaxCache / 10).Select(c => c.Key).ToList()) _cache.Remove(k);
            }
            _cache[key] = (exists, now + ttl);
        }
    }

    /// <summary>How many answers are cached.</summary>
    public int CacheCount { get { lock (_lock) return _cache.Count; } }
}
