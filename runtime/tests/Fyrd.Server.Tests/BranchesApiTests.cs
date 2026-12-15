using System.Net;
using System.Text.Json;
using Fyrd.Core.Hub;
using Microsoft.Extensions.DependencyInjection;

namespace Fyrd.Server.Tests;

public class BranchesApiTests
{
    private const string SessionId = "session_br1";
    private const string Other = "session_br2";

    private static HubSessionView View(string id, string repo, IReadOnlyList<string>? repos = null, IReadOnlyList<string>? prs = null) =>
        new(id, "builder-abc", "builder", "running", repo, null, null, null, ["fyrd-hub", "fyrd-role-builder"])
        { Repos = repos ?? [repo], PullRequests = prs ?? [] };

    private static FyrdFactory Seeded(params HubSessionView[] sessions)
    {
        var f = new FyrdFactory();
        f.Services.GetRequiredService<HubState>().Publish(sessions, []);
        return f;
    }

    private static async Task<JsonElement> Json(HttpResponseMessage r) => JsonDocument.Parse(await r.Content.ReadAsStringAsync()).RootElement;
    private static string Url(string id, string names) => $"/api/hub/sessions/{id}/branches?names={names}";

    [Fact]
    public async Task ReturnsTheExistingBranchesPerRepo_OfTheSessionsOwnRepos()
    {
        using var f = Seeded(View(SessionId, "acme/a", ["acme/a", "acme/b"]));
        f.GitHub.Branches.UnionWith(["acme/a:team/x", "acme/b:dev-1"]);
        var r = await f.CreateClient().GetAsync(Url(SessionId, "team%2Fx,dev-1,nope"));
        Assert.Equal(HttpStatusCode.OK, r.StatusCode);
        var body = await Json(r);
        Assert.True(body.GetProperty("complete").GetBoolean());
        Assert.Equal(["team/x"], body.GetProperty("repos").GetProperty("acme/a").EnumerateArray().Select(e => e.GetString()));
        Assert.Equal(["dev-1"], body.GetProperty("repos").GetProperty("acme/b").EnumerateArray().Select(e => e.GetString()));
    }

    [Fact]
    public async Task AcceptsARepeatedNamesParameter_AndTheReposOfTheSessionsPrs()
    {
        using var f = Seeded(View(SessionId, "acme/a", prs: ["https://github.com/acme/other/pull/3"]));
        f.GitHub.Branches.Add("acme/other:dev-2");
        var r = await f.CreateClient().GetAsync($"/api/hub/sessions/{SessionId}/branches?names=dev-1&names=dev-2");
        var repos = (await Json(r)).GetProperty("repos");
        Assert.Equal(["dev-2"], repos.GetProperty("acme/other").EnumerateArray().Select(e => e.GetString()));
        Assert.Empty(repos.GetProperty("acme/a").EnumerateArray());
    }

    [Fact]
    public async Task OnlyTheSessionsRepos_AreChecked_NeverOneNamedByTheCaller()
    {
        using var f = Seeded(View(SessionId, "acme/a"), View(Other, "secret/private"));
        var c = f.CreateClient();
        // A repo in the query, a path trick and a second session's repo change nothing.
        var r = await c.GetAsync($"/api/hub/sessions/{SessionId}/branches?names=dev-1&repo=secret/private&repos=secret/private");
        Assert.Equal(HttpStatusCode.OK, r.StatusCode);
        Assert.All(f.GitHub.BranchChecks, c => Assert.StartsWith("acme/a:", c));
        Assert.DoesNotContain(f.GitHub.BranchChecks, c => c.Contains("secret"));
        var repos = (await Json(r)).GetProperty("repos");
        Assert.Single(repos.EnumerateObject());
    }

    [Fact]
    public async Task ASessionTheHubDoesNotList_404_WithoutAGitHubCall()
    {
        using var f = Seeded(View(SessionId, "acme/a"));
        var r = await f.CreateClient().GetAsync(Url("session_unknown", "dev-1"));
        Assert.Equal(HttpStatusCode.NotFound, r.StatusCode);
        Assert.Empty(f.GitHub.BranchChecks);
    }

    [Theory]
    [InlineData("")]
    [InlineData(",,")]
    [InlineData("a%2F..%2Fb")]
    [InlineData("a%20b")]
    [InlineData("a%3Fx%3D1")]
    [InlineData("a%2F%2Fb")]
    [InlineData("-a")]
    [InlineData("ok,bad%20name")]
    public async Task AnEmptyOrInvalidName_400_WithoutAGitHubCall(string names)
    {
        using var f = Seeded(View(SessionId, "acme/a"));
        var r = await f.CreateClient().GetAsync(Url(SessionId, names));
        Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
        Assert.Empty(f.GitHub.BranchChecks);
    }

    [Fact]
    public async Task NoNamesParameter_400()
    {
        using var f = Seeded(View(SessionId, "acme/a"));
        Assert.Equal(HttpStatusCode.BadRequest, (await f.CreateClient().GetAsync($"/api/hub/sessions/{SessionId}/branches")).StatusCode);
    }

    [Fact]
    public async Task TooManyNames_OrANameTooLong_400()
    {
        using var f = Seeded(View(SessionId, "acme/a"));
        var many = string.Join(',', Enumerable.Range(0, BranchLookup.MaxNames + 1).Select(i => "b" + i));
        Assert.Equal(HttpStatusCode.BadRequest, (await f.CreateClient().GetAsync(Url(SessionId, many))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await f.CreateClient().GetAsync(Url(SessionId, new string('a', 201)))).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await f.CreateClient().GetAsync(Url(SessionId, new string('a', 200)))).StatusCode);
        Assert.DoesNotContain(f.GitHub.BranchChecks, c => c.Length > 300);
    }

    [Fact]
    public async Task ARepeatedName_PastTheQueryLengthBound_400_WithoutAGitHubCall()
    {
        using var f = Seeded(View(SessionId, "acme/a"));
        var names = string.Join(',', Enumerable.Repeat("a", 3100)); // all duplicates, over 6030 characters
        Assert.True(names.Length > BranchLookup.MaxNames * (GitHubBranch.MaxLength + 1));
        var r = await f.CreateClient().GetAsync(Url(SessionId, names));
        Assert.Equal(HttpStatusCode.BadRequest, r.StatusCode);
        Assert.Empty(f.GitHub.BranchChecks);
    }

    [Fact]
    public async Task WithoutAToken_503_LikeThePrEndpoints()
    {
        using var f = Seeded(View(SessionId, "acme/a"));
        f.GitHub.Configured = false;
        var r = await f.CreateClient().GetAsync(Url(SessionId, "dev-1"));
        Assert.Equal(HttpStatusCode.ServiceUnavailable, r.StatusCode);
        Assert.Empty(f.GitHub.BranchChecks);
    }

    [Fact]
    public async Task AGitHubFailure_Is200_WithTheNameLeftOut_AndCompleteFalse_AndNoSecretInTheBody()
    {
        using var f = Seeded(View(SessionId, "acme/a"));
        f.GitHub.BranchFailure = new GitHubException("GitHub answered 502 for acme/a.");
        var r = await f.CreateClient().GetAsync(Url(SessionId, "dev-1"));
        Assert.Equal(HttpStatusCode.OK, r.StatusCode);
        var body = await Json(r);
        Assert.False(body.GetProperty("complete").GetBoolean());
        Assert.Empty(body.GetProperty("repos").GetProperty("acme/a").EnumerateArray());
        Assert.DoesNotContain("502", await r.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task ARateLimit_Is200_NotA5xx()
    {
        using var f = Seeded(View(SessionId, "acme/a"));
        f.GitHub.BranchFailure = new GitHubRateLimitException(DateTimeOffset.UtcNow.AddMinutes(5));
        var r = await f.CreateClient().GetAsync(Url(SessionId, "dev-1"));
        Assert.Equal(HttpStatusCode.OK, r.StatusCode);
        Assert.False((await Json(r)).GetProperty("complete").GetBoolean());
    }

    [Fact]
    public async Task ARepeatedAsk_IsServedFromTheCache()
    {
        using var f = Seeded(View(SessionId, "acme/a"));
        var c = f.CreateClient();
        await c.GetAsync(Url(SessionId, "dev-1"));
        await c.GetAsync(Url(SessionId, "dev-1"));
        Assert.Single(f.GitHub.BranchChecks);
    }

    [Fact]
    public async Task TheSixtyFirstCallInAMinute_429_BeforeAnyGitHubWork_AndAnotherSessionIsUnaffected()
    {
        using var f = Seeded(View(SessionId, "acme/a"), View(Other, "acme/a"));
        var c = f.CreateClient();
        for (var i = 0; i < BranchLookup.CallsPerMinutePerSession; i++)
            Assert.Equal(HttpStatusCode.OK, (await c.GetAsync(Url(SessionId, "dev-1"))).StatusCode);
        Assert.Single(f.GitHub.BranchChecks);
        var r = await c.GetAsync(Url(SessionId, "dev-2"));
        Assert.Equal(HttpStatusCode.TooManyRequests, r.StatusCode);
        Assert.Single(f.GitHub.BranchChecks);
        Assert.Equal(HttpStatusCode.OK, (await c.GetAsync(Url(Other, "dev-1"))).StatusCode);
    }

    [Fact]
    public async Task OnlyGet_IsRouted()
    {
        using var f = Seeded(View(SessionId, "acme/a"));
        var r = await f.CreateClient().PostAsync($"/api/hub/sessions/{SessionId}/branches?names=dev-1", null);
        Assert.NotEqual(HttpStatusCode.OK, r.StatusCode);
        Assert.Empty(f.GitHub.BranchChecks);
    }
}
