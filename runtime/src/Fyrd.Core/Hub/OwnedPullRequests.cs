namespace Fyrd.Core.Hub;

/// <summary>
/// The pull requests a session owns (see <see cref="PullRequestStacks"/>): those whose head is one of its branches, plus every
/// open PR stacked with them. Not 1:1: every session on a PR's branch gets it. The cloud sessions API carries no PR links, so
/// each repo's recent PRs are listed from GitHub (one GraphQL request, with statuses), at most once per <see cref="Ttl"/>. A
/// failed listing keeps the last good one and is not retried until the TTL passes; a rate-limited one is not retried before
/// GitHub's reset time. With no GitHub token there is no listing, so no session owns any PR. The owned open PRs the listing
/// read only partially (they are not among the most recently updated) are then read in batches of <see cref="DetailBatch"/>,
/// one query per batch, once per listing.
/// The hub poll reads <see cref="Cached"/> (no network) and keeps the cache fresh with <see cref="RefreshAsync"/>, which may run
/// while a console action calls <see cref="Invalidate"/> or <see cref="Status"/>: every dictionary access holds the gate, and
/// listings are immutable records. Refreshes of one repo must not overlap (the hub runs one refresh at a time).
/// </summary>
public sealed class OwnedPullRequests(IGitHub github, TimeProvider time)
{
    public static readonly TimeSpan Ttl = TimeSpan.FromSeconds(60);

    /// <summary>At most this many owned PRs the listing left partial are read per call; the rest wait for the next one.</summary>
    public const int MaxDetailReads = 10;

    /// <summary>
    /// Partial PRs read per query. GitHub's time grows with the check rollups resolved in one query (see
    /// <see cref="GitHubApi.ParseList"/>: 5 run 2-3s, 10 run 4-8s against its ~10s limit), so batches stay at 5.
    /// </summary>
    public const int DetailBatch = 5;

    /// <summary>Repos refreshed at once.</summary>
    public const int RefreshConcurrency = 4;

    private sealed record Listing(DateTimeOffset At, PullRequestListing Value);

    private readonly Dictionary<string, Listing> _byRepo = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, DateTimeOffset> _notBefore = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, int> _invalidations = new(StringComparer.OrdinalIgnoreCase);
    private readonly object _gate = new();

    public async Task<IReadOnlyList<string>> FindAsync(string? repo, IEnumerable<string?> branches, CancellationToken ct = default) =>
        (await FindOwnedAsync(repo, branches, ct)).Urls;

    /// <summary>The session's PRs and, among them, those owned only through a stack, listing and reading as needed.</summary>
    public async Task<OwnedSet> FindOwnedAsync(string? repo, IEnumerable<string?> branches, CancellationToken ct = default)
    {
        var wanted = Wanted(branches);
        if (wanted.Count == 0 || !GitHubRepo.IsValid(repo) || !github.Configured) return OwnedSet.Empty;
        await EnsureListedAsync(repo!, ct);
        var set = Cached(repo, wanted);
        await DetailAsync(repo!, set.Urls, ct);
        return set;
    }

    /// <summary>The session's PRs from the cached listing only: never calls GitHub, and is empty before the first listing.</summary>
    public OwnedSet Cached(string? repo, IEnumerable<string?> branches)
    {
        var wanted = Wanted(branches);
        if (wanted.Count == 0 || !GitHubRepo.IsValid(repo) || !github.Configured) return OwnedSet.Empty;
        Listing? listing;
        lock (_gate) _byRepo.TryGetValue(repo!, out listing);
        return listing is null ? OwnedSet.Empty : PullRequestStacks.Owned(listing.Value, wanted);
    }

    /// <summary>
    /// Brings every given repo's listing and its owned partial PRs up to date: repos at most <see cref="RefreshConcurrency"/>
    /// at once, each listed only when its TTL has passed. Failures are kept as described on the class, never thrown (bar
    /// cancellation). True when anything new was read, so the caller knows to publish again.
    /// </summary>
    public async Task<bool> RefreshAsync(IEnumerable<(string? Repo, IEnumerable<string?> Branches)> sessions, CancellationToken ct = default)
    {
        if (!github.Configured) return false;
        var byRepo = new Dictionary<string, HashSet<string>>(StringComparer.OrdinalIgnoreCase);
        foreach (var (repo, branches) in sessions)
        {
            var wanted = Wanted(branches);
            if (wanted.Count == 0 || !GitHubRepo.IsValid(repo)) continue;
            if (!byRepo.TryGetValue(repo!, out var all)) byRepo[repo!] = all = new HashSet<string>(StringComparer.Ordinal);
            all.UnionWith(wanted);
        }
        using var gate = new SemaphoreSlim(RefreshConcurrency);
        var changed = await Task.WhenAll(byRepo.Select(async kv =>
        {
            await gate.WaitAsync(ct);
            try
            {
                var listed = await EnsureListedAsync(kv.Key, ct);
                var read = await DetailAsync(kv.Key, Cached(kv.Key, kv.Value).Urls, ct);
                return listed || read;
            }
            finally { gate.Release(); }
        }));
        return changed.Any(c => c);
    }

    private static List<string> Wanted(IEnumerable<string?> branches) =>
        branches.Where(b => !string.IsNullOrEmpty(b)).Select(b => b!).ToList();

    /// <summary>Lists the repo when it has no listing or its TTL passed (and it is not rate limited). True when a new listing came back.</summary>
    private async Task<bool> EnsureListedAsync(string repo, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        Listing? listing;
        bool limited;
        int generation;
        lock (_gate)
        {
            _byRepo.TryGetValue(repo, out listing);
            limited = _notBefore.TryGetValue(repo, out var until) && now < until;
            generation = _invalidations.GetValueOrDefault(repo);
        }
        if ((listing is not null && now - listing.At <= Ttl) || limited) return false;
        var fresh = false;
        try
        {
            listing = new Listing(now, Canonical(await github.ListAsync(repo, ct)));
            fresh = true;
        }
        catch (GitHubRateLimitException e)
        {
            lock (_gate) _notBefore[repo] = e.ResetAt;
            listing = new Listing(now, listing?.Value ?? new PullRequestListing(null, []));
        }
        catch (GitHubException)
        {
            listing = new Listing(now, listing?.Value ?? new PullRequestListing(null, []));
        }
        lock (_gate)
        {
            // An Invalidate while this read was in flight (a merge from the console) may postdate what came back: list again.
            if (_invalidations.GetValueOrDefault(repo) != generation) listing = listing with { At = DateTimeOffset.MinValue };
            _byRepo[repo] = listing;
        }
        return fresh;
    }

    /// <summary>The listing with every PR URL lower-cased (<see cref="PullRequestUrl.Canonical"/>), whatever the client returned.</summary>
    private static PullRequestListing Canonical(PullRequestListing l) => l with
    {
        Prs = l.Prs.Select(p => p with
        {
            Url = PullRequestUrl.Canonical(p.Url),
            Status = p.Status is { } st ? st with { Url = PullRequestUrl.Canonical(st.Url) } : null,
        }).ToList(),
    };

    /// <summary>
    /// Reads the owned PRs the listing left partial, <see cref="DetailBatch"/> per query, and stores their full status in the
    /// listing, so each is read at most once per listing: a failed batch, or a PR GitHub no longer finds, keeps the partial
    /// status until then. A rate limit stops the reads and the next listing. True when any full status came back.
    /// </summary>
    private async Task<bool> DetailAsync(string repo, IReadOnlyList<string> urls, CancellationToken ct)
    {
        List<string> partial;
        lock (_gate)
        {
            if (!_byRepo.TryGetValue(repo, out var l)) return false;
            var owned = new HashSet<string>(urls, StringComparer.Ordinal);
            partial = l.Value.Prs.Where(p => p.Partial && owned.Contains(p.Url)).Select(p => p.Url).Take(MaxDetailReads).ToList();
        }
        var any = false;
        // A failed batch (a 502 or timeout on a heavy query) is retried one PR at a time, so one broken PR, not its
        // whole batch, is left with the partial status until the next listing.
        var queue = new Queue<string[]>(partial.Chunk(DetailBatch));
        while (queue.TryDequeue(out var batch))
        {
            IReadOnlyDictionary<string, PullRequestStatus> read;
            try { read = await github.GetManyAsync(batch, ct); }
            catch (GitHubRateLimitException e) { lock (_gate) _notBefore[repo] = e.ResetAt; return any; }
            catch (GitHubException) when (batch.Length > 1)
            {
                foreach (var one in batch) queue.Enqueue([one]);
                continue;
            }
            catch (GitHubException) { read = new Dictionary<string, PullRequestStatus>(); }
            var statuses = read.ToDictionary(kv => PullRequestUrl.Canonical(kv.Key),
                kv => kv.Value with { Url = PullRequestUrl.Canonical(kv.Value.Url) }, StringComparer.Ordinal);
            any |= statuses.Count > 0;
            var done = batch.ToHashSet(StringComparer.Ordinal);
            lock (_gate)
            {
                if (!_byRepo.TryGetValue(repo, out var l)) return any;
                var prs = l.Value.Prs.Select(p => p.Partial && done.Contains(p.Url)
                    ? p with { Status = statuses.TryGetValue(p.Url, out var s) ? s : p.Status, Partial = false }
                    : p).ToList();
                _byRepo[repo] = l with { Value = l.Value with { Prs = prs } };
            }
        }
        return any;
    }

    /// <summary>The last listed status of a PR, or null when no listing has it.</summary>
    public PullRequestStatus? Status(string url)
    {
        lock (_gate)
        {
            var key = PullRequestUrl.Canonical(url);
            return _byRepo.Values.SelectMany(l => l.Value.Prs).FirstOrDefault(p => p.Url == key)?.Status;
        }
    }

    /// <summary>Makes the repo's next refresh list again (after a console action). The old listing stays as the fallback if that fails.</summary>
    public void Invalidate(string repo)
    {
        lock (_gate)
        {
            _invalidations[repo] = _invalidations.GetValueOrDefault(repo) + 1;
            if (_byRepo.TryGetValue(repo, out var l)) _byRepo[repo] = l with { At = DateTimeOffset.MinValue };
        }
    }
}
