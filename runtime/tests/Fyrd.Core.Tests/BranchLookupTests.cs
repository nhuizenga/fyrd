using Fyrd.Core.Hub;

namespace Fyrd.Core.Tests;

public class BranchLookupTests
{
    private sealed class Gh : IGitHub
    {
        public HashSet<string> Existing { get; } = [];
        public List<(string Repo, string Branch)> Calls { get; } = [];
        public Func<string, string, Exception?>? Fail { get; set; }
        public int Active, MaxActive;
        public TimeSpan Delay { get; set; }

        public bool Configured => true;
        public Task<string?> LoginAsync(CancellationToken ct = default) => Task.FromResult<string?>("octo");
        public Task<PullRequestListing> ListAsync(string repo, CancellationToken ct = default) => throw new NotSupportedException();
        public Task<PullRequestStatus> GetAsync(string url, CancellationToken ct = default) => throw new NotSupportedException();
        public Task MarkReadyAsync(string url, CancellationToken ct = default) => throw new NotSupportedException();
        public Task MergeAsync(string url, string? headSha = null, CancellationToken ct = default) => throw new NotSupportedException();

        public async Task<bool> BranchExistsAsync(string repo, string branch, CancellationToken ct = default)
        {
            lock (Calls) { Calls.Add((repo, branch)); MaxActive = Math.Max(MaxActive, ++Active); }
            try
            {
                if (Delay > TimeSpan.Zero) await Task.Delay(Delay, ct);
                if (Fail?.Invoke(repo, branch) is { } e) throw e;
                return Existing.Contains($"{repo}:{branch}");
            }
            finally { lock (Calls) Active--; }
        }
    }

    private static readonly DateTimeOffset T0 = DateTimeOffset.Parse("2026-12-15T12:00:00Z");

    private static (BranchLookup L, Gh Gh, FixedTime Time) Make()
    {
        var gh = new Gh();
        var time = new FixedTime(T0);
        return (new BranchLookup(gh, time), gh, time);
    }

    [Fact]
    public async Task ReturnsTheExistingNamesPerRepo_InTheOrderAsked()
    {
        var (l, gh, _) = Make();
        gh.Existing.UnionWith(["acme/a:team/x", "acme/a:dev-1", "acme/b:dev-1"]);
        var r = await l.FindAsync(["acme/a", "acme/b"], ["dev-1", "nope", "team/x"]);
        Assert.True(r.Complete);
        Assert.Equal(["dev-1", "team/x"], r.Repos["acme/a"]);
        Assert.Equal(["dev-1"], r.Repos["acme/b"]);
    }

    [Fact]
    public async Task OnlyTheGivenValidRepos_AreEverChecked_AtMostFour_NoDuplicates()
    {
        var (l, gh, _) = Make();
        await l.FindAsync(["acme/a", "ACME/A", "--repo=x", "a/b/c", "acme/b", "acme/c", "acme/d", "acme/e"], ["x"]);
        Assert.Equal(["acme/a", "acme/b", "acme/c", "acme/d"], gh.Calls.Select(c => c.Repo).Order().ToArray());
    }

    [Theory]
    [InlineData("a/../b")]
    [InlineData("a b")]
    [InlineData("")]
    [InlineData("x?y")]
    public async Task InvalidNames_Throw_BeforeAnyCall(string name)
    {
        var (l, gh, _) = Make();
        await Assert.ThrowsAsync<ArgumentException>(() => l.FindAsync(["acme/a"], ["ok", name]));
        Assert.Empty(gh.Calls);
    }

    [Fact]
    public async Task TooManyNames_OrTooLongOnes_Throw()
    {
        var (l, gh, _) = Make();
        var many = Enumerable.Range(0, BranchLookup.MaxNames + 1).Select(i => "b" + i).ToList();
        await Assert.ThrowsAsync<ArgumentException>(() => l.FindAsync(["acme/a"], many));
        await Assert.ThrowsAsync<ArgumentException>(() => l.FindAsync(["acme/a"], [new string('a', 201)]));
        Assert.Empty(gh.Calls);
        await l.FindAsync(["acme/a"], many.Take(BranchLookup.MaxNames).ToList());
        Assert.Equal(BranchLookup.MaxNames, gh.Calls.Count);
    }

    [Fact]
    public async Task PositiveAnswers_AreCachedTenMinutes_NegativeOneMinute()
    {
        var (l, gh, time) = Make();
        gh.Existing.Add("acme/a:yes");
        await l.FindAsync(["acme/a"], ["yes", "no"]);
        await l.FindAsync(["acme/a"], ["yes", "no"]);
        Assert.Equal(2, gh.Calls.Count);

        time.Advance(TimeSpan.FromSeconds(61));
        await l.FindAsync(["acme/a"], ["yes", "no"]);
        Assert.Equal(3, gh.Calls.Count);
        Assert.Equal("no", gh.Calls[^1].Branch);

        time.Advance(TimeSpan.FromMinutes(10));
        await l.FindAsync(["acme/a"], ["yes"]);
        Assert.Equal(4, gh.Calls.Count);
    }

    [Fact]
    public async Task CacheKeyIgnoresRepoCase_ButNotBranchCase()
    {
        var (l, gh, _) = Make();
        await l.FindAsync(["Acme/A"], ["dev-1"]);
        await l.FindAsync(["acme/a"], ["dev-1"]);
        await l.FindAsync(["acme/a"], ["Dev-1"]);
        Assert.Equal(2, gh.Calls.Count);
    }

    [Fact]
    public async Task AGitHubFailure_IsUnknown_NotAnError_AndIsCachedOnlyBriefly()
    {
        var (l, gh, time) = Make();
        gh.Fail = (_, _) => new GitHubException("GitHub answered 502 for acme/a.");
        var r = await l.FindAsync(["acme/a"], ["x"]);
        Assert.False(r.Complete);
        Assert.Empty(r.Repos["acme/a"]);

        await l.FindAsync(["acme/a"], ["x"]);
        Assert.Single(gh.Calls);

        gh.Fail = null;
        gh.Existing.Add("acme/a:x");
        time.Advance(BranchLookup.FailureTtl + TimeSpan.FromSeconds(1));
        r = await l.FindAsync(["acme/a"], ["x"]);
        Assert.True(r.Complete);
        Assert.Equal(["x"], r.Repos["acme/a"]);
    }

    [Fact]
    public async Task ATimeout_IsUnknown_ButACallerCancellation_Propagates()
    {
        var (l, gh, _) = Make();
        gh.Fail = (_, _) => new TaskCanceledException("timeout");
        Assert.False((await l.FindAsync(["acme/a"], ["x"])).Complete);

        using var cts = new CancellationTokenSource();
        gh.Delay = TimeSpan.FromSeconds(30);
        gh.Fail = null;
        var t = l.FindAsync(["acme/a"], ["y"], cts.Token);
        cts.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => t);
    }

    [Fact]
    public async Task ARateLimit_PausesEveryCall_UntilItLifts_CappedAtFiveMinutes()
    {
        var (l, gh, time) = Make();
        gh.Fail = (_, _) => new GitHubRateLimitException(T0.AddHours(1));
        var r = await l.FindAsync(["acme/a"], ["x", "y", "z"]);
        Assert.False(r.Complete);
        var first = gh.Calls.Count;

        gh.Fail = null;
        time.Advance(TimeSpan.FromSeconds(30));
        r = await l.FindAsync(["acme/a"], ["fresh"]);
        Assert.False(r.Complete);
        Assert.Equal(first, gh.Calls.Count); // paused: nothing sent

        time.Advance(BranchLookup.MaxPause);
        r = await l.FindAsync(["acme/a"], ["fresh"]);
        Assert.True(r.Complete);
        Assert.Equal(first + 1, gh.Calls.Count);
    }

    [Fact]
    public async Task ARateLimitWhoseResetIsPast_StillPausesForAtLeastThirtySeconds()
    {
        var (l, gh, time) = Make();
        gh.Fail = (_, _) => new GitHubRateLimitException(T0.AddMinutes(-1));
        Assert.False((await l.FindAsync(["acme/a"], ["x"])).Complete);
        var first = gh.Calls.Count;

        gh.Fail = null;
        time.Advance(TimeSpan.FromSeconds(10));
        Assert.False((await l.FindAsync(["acme/a"], ["fresh"])).Complete);
        Assert.Equal(first, gh.Calls.Count); // inside the 30 s minimum pause: no GitHub call

        time.Advance(TimeSpan.FromSeconds(21)); // 31 s after the limit
        Assert.True((await l.FindAsync(["acme/a"], ["fresh"])).Complete);
        Assert.Equal(first + 1, gh.Calls.Count);
    }

    [Fact]
    public async Task ConcurrentCalls_ShareTheGlobalLimit_AboveThePerCallLimit()
    {
        var (l, gh, _) = Make();
        gh.Delay = TimeSpan.FromMilliseconds(80);
        string[] Names(string p) => Enumerable.Range(0, 20).Select(i => $"{p}{i}").ToArray();
        await Task.WhenAll(l.FindAsync(["acme/a"], Names("p")), l.FindAsync(["acme/a"], Names("q")), l.FindAsync(["acme/a"], Names("r")));
        Assert.Equal(60, gh.Calls.Count);
        Assert.True(gh.MaxActive <= BranchLookup.MaxParallel, $"max active {gh.MaxActive}");
        Assert.True(gh.MaxActive > BranchLookup.MaxParallelPerCall, $"max active {gh.MaxActive}");
    }

    [Fact]
    public async Task UncachedChecksPerCall_AreCapped_AndTheRestIsUnknown()
    {
        var (l, gh, _) = Make();
        var names = Enumerable.Range(0, BranchLookup.MaxNames).Select(i => "b" + i).ToList();
        var r = await l.FindAsync(["acme/a", "acme/b", "acme/c", "acme/d"], names);
        Assert.Equal(BranchLookup.MaxLookupsPerCall, gh.Calls.Count);
        Assert.False(r.Complete);
    }

    [Fact]
    public async Task TheCap_CutsNamesInEveryRepo_NeverWholeRepos_AndResendsCoverTheRest()
    {
        // Contract: with more uncached checks than the cap, the uncached checks go name by name across all repos, so the cut
        // leaves the last names unchecked in every repo; a resend within the cache lifetime then checks the next names (the checked
        // ones are cached), so a branch that exists only in the third repo is found within a few calls.
        var (l, gh, _) = Make();
        string[] repos = ["acme/a", "acme/b", "acme/c"];
        var names = Enumerable.Range(0, BranchLookup.MaxNames).Select(i => "b" + i).ToList();
        gh.Existing.Add("acme/c:b29");

        var first = await l.FindAsync(repos, names);
        Assert.False(first.Complete);
        Assert.Equal(BranchLookup.MaxLookupsPerCall, gh.Calls.Count);
        Assert.All(repos, r => Assert.Equal(BranchLookup.MaxLookupsPerCall / repos.Length, gh.Calls.Count(c => c.Repo == r)));

        BranchLookupResult last = first;
        for (var i = 0; i < 3 && !last.Complete; i++) last = await l.FindAsync(repos, names);
        Assert.True(last.Complete);
        Assert.Equal(["b29"], last.Repos["acme/c"]);
        Assert.Empty(last.Repos["acme/a"]);
        Assert.Equal(repos.Length * names.Count, gh.Calls.Count); // every (repo, name) checked once
    }

    [Fact]
    public async Task ResendsAfterTheNegativeCacheExpired_GoOnWithTheNamesNotCheckedYet_ThenTheLeastRecentlyChecked()
    {
        // The console resends a cut request after RETRY_MS (60 s) plus its debounce, when the 1-minute not-found entries have
        // expired. Cutting in name order would then check the same first names again and never reach the last ones.
        var (l, gh, time) = Make();
        string[] repos = ["acme/a", "acme/b", "acme/c"];
        var names = Enumerable.Range(0, BranchLookup.MaxNames).Select(i => "b" + i).ToList();
        gh.Existing.Add("acme/c:b29");

        var first = await l.FindAsync(repos, names);
        Assert.False(first.Complete);
        Assert.Equal(BranchLookup.MaxLookupsPerCall, gh.Calls.Count); // b0..b19 in every repo
        Assert.DoesNotContain(gh.Calls, c => c.Branch == "b20");

        time.Advance(TimeSpan.FromSeconds(61));
        var second = await l.FindAsync(repos, names);
        // Never-checked pairs (b20..b29 in every repo) go before the 60 that expired, so every pair has been checked after two calls
        // and the branch that exists only in acme/c as b29 is found (old behaviour: b0..b19 again, b29 never reached).
        Assert.Equal(repos.Length * names.Count, gh.Calls.Distinct().Count());
        Assert.Equal(["b29"], second.Repos["acme/c"]);
        Assert.False(second.Complete); // 30 expired pairs were left out of this call

        // Third call, another minute later: every entry has expired again. The pairs checked longest ago (b10..b19 of the first
        // call) go before the ones checked in the second call (b0..b9 and b20..b29).
        time.Advance(TimeSpan.FromSeconds(61));
        var before = gh.Calls.Count;
        await l.FindAsync(repos, names);
        var third = gh.Calls.Skip(before).ToList();
        Assert.Equal(BranchLookup.MaxLookupsPerCall, third.Count);
        Assert.All(Enumerable.Range(10, 10), i => Assert.All(repos, r => Assert.Contains((r, "b" + i), third)));

        // Fourth call: the second call's b0..b9 and b20..b28 were checked longest ago now (acme/c:b29 is cached as found for 10 min),
        // so they go before the third call's b10..b19; this fails when the stale order is dropped or reversed.
        time.Advance(TimeSpan.FromSeconds(61));
        before = gh.Calls.Count;
        await l.FindAsync(repos, names);
        var fourth = gh.Calls.Skip(before).ToList();
        Assert.All(Enumerable.Range(20, 9), i => Assert.All(repos, r => Assert.Contains((r, "b" + i), fourth)));
    }

    [Fact]
    public async Task ARequestOfFloorSixtyOverRepos_Names_IsNeverCut()
    {
        var (l, gh, _) = Make();
        string[] repos = ["acme/a", "acme/b", "acme/c"];
        var r = await l.FindAsync(repos, Enumerable.Range(0, BranchLookup.MaxLookupsPerCall / repos.Length).Select(i => "b" + i).ToList());
        Assert.True(r.Complete);
        Assert.Equal(BranchLookup.MaxLookupsPerCall, gh.Calls.Count);
    }

    [Fact]
    public async Task ChecksRunInParallel_ButAtMostFourAtATimePerCall()
    {
        var (l, gh, _) = Make();
        gh.Delay = TimeSpan.FromMilliseconds(30);
        var names = Enumerable.Range(0, 20).Select(i => "b" + i).ToList();
        await l.FindAsync(["acme/a"], names);
        Assert.Equal(20, gh.Calls.Count);
        Assert.InRange(gh.MaxActive, 2, BranchLookup.MaxParallelPerCall);
    }

    [Fact]
    public async Task TheCacheIsBounded()
    {
        var (l, _, _) = Make();
        for (var i = 0; i < BranchLookup.MaxCache / BranchLookup.MaxNames + 5; i++)
            await l.FindAsync(["acme/a"], Enumerable.Range(0, BranchLookup.MaxNames).Select(j => $"b{i}-{j}").ToList());
        Assert.InRange(l.CacheCount, 1, BranchLookup.MaxCache);
    }

    [Fact]
    public void PerSessionLimit_RefusesTheSixtyFirstCallInAMinute_AndRecovers()
    {
        var (l, _, time) = Make();
        for (var i = 0; i < BranchLookup.CallsPerMinutePerSession; i++) Assert.True(l.TryAcquire("s1"));
        Assert.False(l.TryAcquire("s1"));
        Assert.True(l.TryAcquire("s2"));
        time.Advance(TimeSpan.FromSeconds(61));
        Assert.True(l.TryAcquire("s1"));
    }
}
