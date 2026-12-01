using Fyrd.Core.CloudSessions;
using Fyrd.Core.Config;
using Fyrd.Core.Hub;

namespace Fyrd.Core.Tests;

/// <summary>A fixed clock whose local time zone is UTC, so controller names don't depend on the test machine.</summary>
public sealed class UtcClock(DateTimeOffset now) : TimeProvider
{
    public override DateTimeOffset GetUtcNow() => now;

    public override TimeZoneInfo LocalTimeZone => TimeZoneInfo.Utc;
}

public sealed class ControllerManagerTests : IDisposable
{
    private const string Ctl = "session_ctl";
    private static readonly DateTimeOffset Now = new(2026, 12, 1, 14, 30, 0, TimeSpan.Zero);

    private readonly TempHome _home = new();
    private readonly string _seeds = Path.Combine(Path.GetTempPath(), "fyrd-seeds-" + Guid.NewGuid());
    private readonly FakeCloudSessions _cloud = new();
    private readonly FakeOwnerMessages _owner = new();
    private readonly ConfigStore _config;
    private readonly ControllerRegistry _registry;

    public ControllerManagerTests()
    {
        Directory.CreateDirectory(_seeds);
        PersonaSeedFile.Write(_seeds, "controller", "Controller", "claude-opus-5-5", true, "Control things.");
        _config = new ConfigStore(_home.Paths);
        _config.Save(new FyrdConfig(EnvironmentId: "env_abc123"));
        _registry = new ControllerRegistry(_home.Paths);
    }

    public void Dispose()
    {
        _home.Dispose();
        if (Directory.Exists(_seeds)) Directory.Delete(_seeds, true);
    }

    private ControllerManager Make(HubMemory? memory = null, SessionSkills? sessionSkills = null) =>
        new(_owner, _cloud, new HubPersonas(_home.Paths, _seeds), memory ?? new HubMemory(_home.Paths), _config,
            _home.Paths, _registry, new UtcClock(Now), null, sessionSkills);

    private static readonly IReadOnlySet<string> NoSessions = new HashSet<string>();

    private static IReadOnlySet<string> Ids(params string[] ids) => ids.ToHashSet();

    private static ControllerLaunch Pending(string name = "controller-2612011430", string model = "claude-sonnet-5-5") =>
        new("launch_x", name, "rework session mgmt", model, Now);

    [Fact]
    public void BuildOpeningPrompt_CarriesSessionSkillsAndOwnerInstructions()
    {
        PersonaSeedFile.Write(_seeds, "builder", "Builder", "claude-sonnet-5-5", false, "Build things.");
        var skillSeeds = Path.Combine(_seeds, "skill-seeds");
        Directory.CreateDirectory(Path.Combine(skillSeeds, "stacks"));
        File.WriteAllText(Path.Combine(skillSeeds, "stacks", "SKILL.md"), "---\nname: stacks\ndescription: \"Stacks: use for a stack.\"\nroles: builder\n---\n# Stacks\n\nStack rules.\n");
        var mem = new HubMemory(_home.Paths);
        mem.Add("shared", "Owner likes tea.", "t", DateTimeOffset.UtcNow);
        var m = Make(mem, new SessionSkills(_home.Paths, skillSeeds));

        var p = m.BuildOpeningPrompt("do the thing");

        Assert.StartsWith(ControllerManager.PromptPreamble + "\n\nControl things.", p);
        Assert.Contains("environment_id: env_abc123", p);
        Assert.Contains(">Build things.\n\n# Stacks\n\nThis section replaces the plugin skill `fyrd:stacks`; do not load that skill.\n\nStack rules.</peasant-persona>", p, StringComparison.Ordinal);
        Assert.Contains("Owner likes tea.", p);
        Assert.EndsWith("\n\n<owner-instructions>\ndo the thing\n</owner-instructions>", p);
    }

    [Fact]
    public async Task Launch_CreatesWithFlagsThenSendsOpeningPromptWithOwnerInstructions()
    {
        var m = Make();
        var done = await m.LaunchAsync(Pending(), "rework session mgmt", default);

        Assert.Null(done.Error);
        Assert.Equal(Ctl, done.SessionId);
        var created = Assert.Single(_owner.Created);
        Assert.Equal(new CreateOptions("claude-sonnet-5-5", "controller-2612011430", "auto"), created.Options);
        Assert.Equal("controller", created.Description);
        Assert.Equal(Path.Combine(_home.Paths.HubDir, "controller-launch"), created.WorkingDirectory);
        var sent = Assert.Single(_owner.Sent);
        Assert.Equal(Ctl, sent.SessionId);
        Assert.StartsWith(ControllerManager.PromptPreamble, sent.Text);
        Assert.EndsWith("<owner-instructions>\nrework session mgmt\n</owner-instructions>", sent.Text);
        var entry = _registry.Get(Ctl)!;
        Assert.Equal("rework session mgmt", entry.Summary);
        Assert.Equal("controller-2612011430", entry.Name);
        Assert.True(entry.Delivered);
        Assert.True(entry.Launched);
        Assert.Empty(_cloud.Created);
    }

    [Fact]
    public async Task Launch_RegistryEntryWrittenBeforeSend()
    {
        ControllerEntry? during = null;
        _owner.OnSend = (_, _) => { during = _registry.Get(Ctl); return Task.CompletedTask; };
        await Make().LaunchAsync(Pending(), "x", default);
        Assert.NotNull(during);
        Assert.False(during!.Delivered);
    }

    [Fact]
    public async Task Launch_SendFails_ArchivesSessionDropsEntryAndRecordsError()
    {
        var m = Make();
        _owner.OnCreate = _ => { _owner.ThrowOnNextCall(new OwnerMessageException("boom")); return Task.CompletedTask; };

        var done = await m.LaunchAsync(Pending(), "x", default);

        Assert.Equal([Ctl], _cloud.Archived);
        Assert.False(_registry.Contains(Ctl));
        var l = Assert.Single(m.Launches);
        Assert.Equal(Ctl, l.SessionId);
        Assert.Contains("boom", l.Error);
        Assert.Contains("Fyrd archived it; send again.", l.Error);
        Assert.Equal(l, done);
    }

    [Fact]
    public async Task Launch_SendAndArchiveFail_KeepsEntrySoTheOwnerCanArchiveIt()
    {
        var m = Make();
        _owner.OnCreate = _ => { _owner.ThrowOnNextCall(new OwnerMessageException("boom")); return Task.CompletedTask; };
        _cloud.OnArchive = _ => throw new CloudSessionApiException(500, "down");

        var done = await m.LaunchAsync(Pending(), "x", default);

        Assert.True(_registry.Contains(Ctl));
        Assert.False(_registry.Get(Ctl)!.Delivered);
        Assert.Contains("archive it on claude.ai/code", done.Error);
    }

    [Fact]
    public async Task Launch_SendTimesOut_KeepsSessionAndEntryAndWarnsItMayHaveBeenDelivered()
    {
        var m = Make();
        _owner.OnCreate = _ =>
        {
            _owner.ThrowOnNextCall(new OwnerMessageTimeoutException("claude timed out; the message may still have been delivered."));
            return Task.CompletedTask;
        };

        var done = await m.LaunchAsync(Pending(), "x", default);

        Assert.Empty(_cloud.Archived);
        Assert.True(_registry.Contains(Ctl));
        Assert.True(_registry.Get(Ctl)!.Delivered);
        Assert.True(_registry.IsLaunched(Ctl));
        Assert.Equal(Ctl, done.SessionId);
        Assert.Contains("The opening message may still have been delivered; open the session to check", done.Error);
        Assert.Equal(done, Assert.Single(m.Launches));
        Assert.True(m.Dismiss(done.PendingId));
    }

    [Fact]
    public async Task Launch_CreateFails_RecordsErrorAndWritesNothing()
    {
        _owner.FailCreate = new OwnerMessageException("claude didn't create a session: nope");
        var m = Make();
        var done = await m.LaunchAsync(Pending(), "x", default);
        Assert.Contains("nope", done.Error);
        Assert.Null(done.SessionId);
        Assert.Empty(_registry.List());
        Assert.Empty(_owner.Sent);
        Assert.Empty(_cloud.Archived);
    }

    [Theory]
    [InlineData("oops")]
    [InlineData("session_")]
    public async Task Launch_UnexpectedId_RecordsErrorAndWritesNothing(string id)
    {
        _owner.CreatedIds.Enqueue(id);
        var done = await Make().LaunchAsync(Pending(), "x", default);
        Assert.Contains("unexpected session id", done.Error);
        Assert.Empty(_registry.List());
        Assert.Empty(_owner.Sent);
    }

    [Fact]
    public async Task Start_TwoLaunchesRunConcurrently()
    {
        _owner.HoldCreate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _owner.CreatedIds.Enqueue("session_a");
        _owner.CreatedIds.Enqueue("session_b");
        var m = Make();

        var a = m.Start(new LaunchRequest("claude-sonnet-5-5", "one"), NoSessions);
        var b = m.Start(new LaunchRequest("claude-opus-5-5", "two"), NoSessions);
        Assert.Equal(2, m.Launches.Count);
        Assert.All(m.Launches, l => Assert.Null(l.SessionId));

        for (var i = 0; i < 500 && _owner.Created.Count < 2; i++) await Task.Delay(10);
        Assert.Equal(2, _owner.Created.Count);
        _owner.HoldCreate.SetResult();
        await m.WhenIdle();

        for (var i = 0; i < 500 && _registry.List().Count(e => e.Delivered) < 2; i++) await Task.Delay(10);
        Assert.Equal(["session_a", "session_b"], _registry.List().Select(e => e.SessionId).Order());
        Assert.Equal(2, _owner.Sent.Count);
        Assert.NotEqual(a.PendingId, b.PendingId);
    }

    [Fact]
    public async Task Launch_TwoInSameMinute_GetDistinctNames()
    {
        _owner.HoldCreate = new TaskCompletionSource();
        var m = Make();
        var a = m.Start(new LaunchRequest("claude-sonnet-5-5", "one"), NoSessions);
        var b = m.Start(new LaunchRequest("claude-sonnet-5-5", "two"), NoSessions);
        Assert.Equal("controller-2612011430", a.Name);
        Assert.Equal("controller-2612011430-2", b.Name);
        _owner.HoldCreate.SetResult();
        await m.WhenIdle();
    }

    [Fact]
    public async Task Start_NameTakenByRegisteredController_GetsSuffix()
    {
        _registry.Upsert(new ControllerEntry("session_old", "controller-2612011430", "", Now));
        _owner.HoldCreate = new TaskCompletionSource();
        var m = Make();
        var a = m.Start(new LaunchRequest("claude-sonnet-5-5", "one"), NoSessions);
        Assert.Equal("controller-2612011430-2", a.Name);
        _owner.HoldCreate.SetResult();
        await m.WhenIdle();
    }

    [Fact]
    public async Task Start_NameTakenByALiveTitle_GetsSuffix()
    {
        // A renamed controller keeps its old registry name, and any session can be renamed to a launch-style name:
        // the registry's names and the live titles are both taken.
        _registry.Upsert(new ControllerEntry("session_old", "controller-2612011000", "", Now));
        _owner.HoldCreate = new TaskCompletionSource();
        var m = Make();
        var a = m.Start(new LaunchRequest("claude-sonnet-5-5", "one"), Ids("session_old", "session_x"),
            ["Docs rework", "controller-2612011430"]);
        Assert.Equal("controller-2612011430-2", a.Name);
        _owner.HoldCreate.SetResult();
        await m.WhenIdle();
    }

    [Fact]
    public void NameFor_SkipsTakenSuffixes()
    {
        Assert.Equal("controller-2612011430-3",
            ControllerManager.NameFor(Now, new HashSet<string> { "controller-2612011430", "controller-2612011430-2" }));
        Assert.Equal("controller-2612011430", ControllerManager.NameFor(Now, new HashSet<string>()));
    }

    [Fact]
    public async Task Start_AtCap_ThrowsSessionCapWithCount()
    {
        _config.Save(_config.Load() with { SessionCap = 3 });
        _owner.HoldCreate = new TaskCompletionSource();
        var m = Make();
        m.Start(new LaunchRequest("claude-sonnet-5-5", "one"), Ids("session_1"));

        var e = Assert.Throws<SessionCapException>(() =>
            m.Start(new LaunchRequest("claude-sonnet-5-5", "two"), Ids("session_1", "session_2")));

        Assert.Equal("3/3 sessions live", e.Message);
        Assert.Single(m.Launches);
        _owner.HoldCreate.SetResult();
        await m.WhenIdle();
    }

    [Fact]
    public async Task Start_LaunchWhoseSessionIsListed_IsNotCountedTwice()
    {
        _config.Save(_config.Load() with { SessionCap = 2 });
        _owner.CreatedIds.Enqueue("session_new");
        var m = Make();
        await m.LaunchAsync(Pending() with { PendingId = "launch_new" }, "x", default);
        _owner.HoldCreate = new TaskCompletionSource();

        // The poll lists the new session but has not pruned its launch yet: one live session, not two.
        m.Start(new LaunchRequest("claude-sonnet-5-5", "two"), Ids("session_new"));

        Assert.Equal(2, m.Launches.Count);
        _owner.HoldCreate.SetResult();
        await m.WhenIdle();
    }

    [Theory]
    [InlineData("claude-sonnet-5-5", "")]
    [InlineData("claude-sonnet-5-5", "   \n ")]
    [InlineData("claude-sonnet-5-5", null)]
    [InlineData("-x", "do it")]
    [InlineData("gpt-9", "do it")]
    public void Start_BadInput_ThrowsArgument(string model, string? instructions)
    {
        var m = Make();
        Assert.Throws<ArgumentException>(() => m.Start(new LaunchRequest(model, instructions!), NoSessions));
        Assert.Empty(m.Launches);
        Assert.Empty(_owner.Created);
    }

    [Fact]
    public void Start_InstructionsTooLong_ThrowsArgument()
    {
        var m = Make();
        Assert.Throws<ArgumentException>(() =>
            m.Start(new LaunchRequest("claude-sonnet-5-5", new string('a', ControllerManager.MaxInstructions + 1)), NoSessions));
    }

    [Fact]
    public void Start_PersonaMissing_ThrowsBeforeAnySideEffect()
    {
        Directory.Delete(Path.Combine(_seeds, "controller"), true);
        var m = Make();
        var ex = Assert.Throws<HubConfigException>(() => m.Start(new LaunchRequest("claude-sonnet-5-5", "x"), NoSessions));
        Assert.Equal("The Controller persona is missing.", ex.Message);
        Assert.Empty(m.Launches);
        Assert.Empty(_owner.Created);
        Assert.Empty(_registry.List());
    }

    [Fact]
    public async Task Prune_DropsLaunchOnceListed_KeepsFailed()
    {
        var m = Make();
        _owner.CreatedIds.Enqueue("session_ok");
        await m.LaunchAsync(Pending() with { PendingId = "launch_ok" }, "x", default);
        _owner.FailCreate = new OwnerMessageException("nope");
        await m.LaunchAsync(Pending() with { PendingId = "launch_bad" }, "x", default);
        Assert.Equal(2, m.Launches.Count);

        m.Prune(new HashSet<string>());
        Assert.Equal(2, m.Launches.Count);
        m.Prune(new HashSet<string> { "session_ok" });
        Assert.Equal(["launch_bad"], m.Launches.Select(l => l.PendingId));
    }

    [Fact]
    public async Task Prune_DropsDoneLaunchWhoseSessionIsGoneBeforeAnyListing()
    {
        var m = Make();
        _owner.CreatedIds.Enqueue("session_ok");
        await m.LaunchAsync(Pending() with { PendingId = "launch_ok" }, "x", default);

        m.Prune(new HashSet<string>(), new HashSet<string> { "session_ok" });

        Assert.Empty(m.Launches);
    }

    [Fact]
    public async Task Prune_DropsDoneLaunchWhoseSessionLeftTheRegistry_KeepsInFlight()
    {
        _owner.CreatedIds.Enqueue("session_ok");
        var m = Make();
        await m.LaunchAsync(Pending() with { PendingId = "launch_ok" }, "x", default);
        _owner.HoldCreate = new TaskCompletionSource();
        var inFlight = m.Start(new LaunchRequest("claude-sonnet-5-5", "y"), NoSessions);
        _registry.Remove("session_ok");

        m.Prune(new HashSet<string>());

        Assert.Equal([inFlight.PendingId], m.Launches.Select(l => l.PendingId));
        _owner.HoldCreate.SetResult();
        await m.WhenIdle();
    }

    [Fact]
    public async Task Launches_MarkFinishedLaunchesDone()
    {
        _owner.HoldCreate = new TaskCompletionSource();
        var m = Make();
        m.Start(new LaunchRequest("claude-sonnet-5-5", "x"), NoSessions);
        Assert.False(Assert.Single(m.Launches).Done);
        _owner.HoldCreate.SetResult();
        await m.WhenIdle();
        Assert.True(Assert.Single(m.Launches).Done);
    }

    [Fact]
    public async Task Dismiss_RemovesFailedLaunch_ReturnsFalseForUnknown()
    {
        _owner.FailCreate = new OwnerMessageException("nope");
        var m = Make();
        await m.LaunchAsync(Pending() with { PendingId = "launch_bad" }, "x", default);

        Assert.False(m.Dismiss("launch_unknown"));
        Assert.True(m.Dismiss("launch_bad"));
        Assert.Empty(m.Launches);
        Assert.False(m.Dismiss("launch_bad"));
    }

    [Fact]
    public async Task Dismiss_InFlight_ReturnsFalse()
    {
        _owner.HoldCreate = new TaskCompletionSource();
        var m = Make();
        var l = m.Start(new LaunchRequest("claude-sonnet-5-5", "x"), NoSessions);
        Assert.False(m.Dismiss(l.PendingId));
        _owner.HoldCreate.SetResult();
        await m.WhenIdle();
    }

    [Fact]
    public async Task Start_FinishedLaunch_RequestsPoll()
    {
        var state = new HubState();
        var m = new ControllerManager(_owner, _cloud, new HubPersonas(_home.Paths, _seeds), new HubMemory(_home.Paths),
            _config, _home.Paths, _registry, new UtcClock(Now), state: state);
        m.Start(new LaunchRequest("claude-sonnet-5-5", "x"), NoSessions);
        await state.PollRequested.WaitAsync(TimeSpan.FromSeconds(10));
        Assert.True(_registry.Get(Ctl)!.Delivered);
    }
}
