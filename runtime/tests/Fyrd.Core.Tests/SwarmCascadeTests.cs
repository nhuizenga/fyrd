using Fyrd.Core.CloudSessions;
using Fyrd.Core.Hub;

namespace Fyrd.Core.Tests;

public sealed class SwarmCascadeTests : IDisposable
{
    private const string P = "session_p";
    private static readonly DateTimeOffset T = new(2026, 12, 1, 14, 30, 0, TimeSpan.Zero);
    private static readonly HashSet<string> None = [];

    private readonly TempHome _home = new();
    private readonly FakeCloudSessions _cloud = new();
    private readonly ControllerRegistry _registry;
    private readonly SwarmCascade _cascade;

    public SwarmCascadeTests()
    {
        _registry = new ControllerRegistry(_home.Paths);
        _cascade = new SwarmCascade(_cloud, _registry);
    }

    public void Dispose() => _home.Dispose();

    private void Register(string id = P) => _registry.Upsert(new ControllerEntry(id, "controller-" + id, "", T));

    private static (string Id, string Role, IReadOnlyList<string> Tags) Child(string id, string? parent = P, string role = "builder")
    {
        var tags = new List<string> { "fyrd-hub", "fyrd-role-" + role };
        if (parent is not null) tags.Add("fyrd-parent-" + parent);
        return (id, role, tags);
    }

    private Task<CascadeResult> Run(IReadOnlyList<(string, string, IReadOnlyList<string>)> listed,
        IReadOnlySet<string>? live = null, IReadOnlySet<string>? gone = null) =>
        _cascade.RunAsync(listed, live ?? None, gone ?? None, default);

    [Fact]
    public async Task Cascade_GoneParent_ArchivesAllItsChildren_OneLookup()
    {
        Register();
        _cloud.SetSession(FakeCloudSessions.Session(P, "archived"));
        var children = Enumerable.Range(0, 10).Select(i => Child($"session_c{i}")).ToList();

        var r = await Run(children);

        Assert.Equal([P], _cloud.Got);
        Assert.Equal(children.Select(c => c.Id), _cloud.Archived);
        Assert.Equal(children.Select(c => c.Id), r.Archived);
        Assert.Equal([P], r.DroppedControllers);
        Assert.Null(r.Error);
    }

    [Fact]
    public async Task Cascade_ParentInGoneSet_NoLookup()
    {
        Register();
        var r = await Run([Child("session_c1")], gone: new HashSet<string> { P });
        Assert.Empty(_cloud.Got);
        Assert.Equal(["session_c1"], _cloud.Archived);
        Assert.False(_registry.Contains(P));
        Assert.Null(r.Error);
    }

    [Fact]
    public async Task Cascade_Parent404_ArchivesChildren()
    {
        Register();
        await Run([Child("session_c1")]);
        Assert.Equal(["session_c1"], _cloud.Archived);
        Assert.False(_registry.Contains(P));
    }

    [Fact]
    public async Task Cascade_LiveParent_Untouched()
    {
        Register();
        var r = await Run([Child("session_c1"), (P, "controller", ["fyrd-hub", "fyrd-role-controller"])],
            live: new HashSet<string> { P });
        Assert.Empty(_cloud.Got);
        Assert.Empty(_cloud.Archived);
        Assert.True(_registry.Contains(P));
        Assert.Empty(r.DroppedControllers);
    }

    [Fact]
    public async Task Cascade_ParentLiveButNotInLiveSet_LookedUpAndKept()
    {
        Register();
        _cloud.SetSession(FakeCloudSessions.Session(P, "idle"));
        await Run([Child("session_c1")]);
        Assert.Equal([P], _cloud.Got);
        Assert.Empty(_cloud.Archived);
        Assert.True(_registry.Contains(P));
    }

    [Fact]
    public async Task Cascade_UnknownParent404_LeavesChildAsOrphan()
    {
        var r = await Run([Child("session_c1", parent: "session_typo")]);
        Assert.Empty(_cloud.Got);
        Assert.Empty(_cloud.Archived);
        Assert.Null(r.Error);
    }

    [Fact]
    public async Task Cascade_ParentLookupFails_ArchivesNothingAndReportsError()
    {
        Register();
        _cloud.ThrowOnGetFor(P, new CloudSessionApiException(500, "boom"));
        var r = await Run([Child("session_c1"), Child("session_c2")]);
        Assert.Empty(_cloud.Archived);
        Assert.Contains("cascade session_p", r.Error);
        Assert.True(_registry.Contains(P));
    }

    [Fact]
    public async Task Cascade_ParentLookupAuthFails_Propagates()
    {
        Register();
        _cloud.ThrowOnGetFor(P, new CloudSessionAuthException(401));
        await Assert.ThrowsAsync<CloudSessionAuthException>(() => Run([Child("session_c1")]));
        Assert.Empty(_cloud.Archived);
    }

    [Fact]
    public async Task Cascade_StandingAndOrphans_Untouched()
    {
        Register();
        var standing = Child("session_m", parent: "none", role: "monitor");
        var tuner = Child("session_t", parent: null, role: "tuner");
        var orphan = Child("session_o", parent: null);
        var r = await Run([standing, tuner, orphan], gone: new HashSet<string> { P });
        Assert.Empty(_cloud.Archived);
        Assert.Empty(_cloud.Got);
        Assert.Equal([P], r.DroppedControllers); // gone and childless
    }

    [Fact]
    public async Task Cascade_ChildArchive404_CountsAsDone()
    {
        Register();
        _cloud.OnArchive = id => { if (id == "session_c1") throw new CloudSessionApiException(404, "gone"); };
        var r = await Run([Child("session_c1"), Child("session_c2")], gone: new HashSet<string> { P });
        Assert.Equal(["session_c1", "session_c2"], r.Archived);
        Assert.False(_registry.Contains(P));
        Assert.Null(r.Error);
    }

    [Fact]
    public async Task Cascade_AllChildrenArchived_DropsParentFromRegistry()
    {
        Register();
        Register("session_q");
        await Run([Child("session_c1"), Child("session_c2", parent: "session_q")],
            live: new HashSet<string> { "session_q" }, gone: new HashSet<string> { P });
        Assert.False(_registry.Contains(P));
        Assert.True(_registry.Contains("session_q"));
        Assert.Equal(["session_c1"], _cloud.Archived);
    }

    [Fact]
    public async Task Cascade_ChildArchiveFails_KeepsParentForNextPass()
    {
        Register();
        _cloud.OnArchive = id => { if (id == "session_c1") throw new CloudSessionApiException(500, "busy"); };
        var r = await Run([Child("session_c1"), Child("session_c2")], gone: new HashSet<string> { P });
        Assert.Equal(["session_c2"], r.Archived);
        Assert.True(_registry.Contains(P));
        Assert.Contains("cascade session_c1", r.Error);
        Assert.Empty(r.DroppedControllers);
    }

    [Fact]
    public async Task Cascade_GoneParentWithNoChildren_Dropped()
    {
        Register();
        Register("session_live");
        var r = await Run([], gone: new HashSet<string> { P });
        Assert.Equal([P], r.DroppedControllers);
        Assert.False(_registry.Contains(P));
        Assert.True(_registry.Contains("session_live"));
    }
}
