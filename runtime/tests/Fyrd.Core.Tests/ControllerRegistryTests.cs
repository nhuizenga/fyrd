using Fyrd.Core.Hub;

namespace Fyrd.Core.Tests;

public sealed class ControllerRegistryTests : IDisposable
{
    private readonly TempHome _home = new();
    private static readonly DateTimeOffset T = new(2026, 12, 1, 14, 30, 0, TimeSpan.Zero);

    public void Dispose() => _home.Dispose();

    private string Legacy => Path.Combine(_home.Paths.HubDir, "controller.json");

    [Fact]
    public void Upsert_ThenNewInstance_ReadsItBack()
    {
        var r = new ControllerRegistry(_home.Paths);
        r.Upsert(new ControllerEntry("session_a", "controller-2612011430", "fix lint", T));
        r.Upsert(new ControllerEntry("session_b", "controller-2612011431", "rework", T.AddMinutes(1), Delivered: false));
        r.Upsert(new ControllerEntry("session_a", "controller-2612011430", "fix lint again", T));

        var again = new ControllerRegistry(_home.Paths);
        Assert.Equal(["session_a", "session_b"], again.List().Select(e => e.SessionId));
        Assert.Equal("fix lint again", again.Get("session_a")!.Summary);
        Assert.False(again.Get("session_b")!.Delivered);
        Assert.True(again.Contains("session_b"));
        Assert.Null(again.Get("session_c"));
    }

    [Fact]
    public void IsLaunched_FalseForTagOnlyEntry()
    {
        var r = new ControllerRegistry(_home.Paths);
        r.Upsert(new ControllerEntry("session_a", "a", "", T));
        r.Upsert(new ControllerEntry("session_t", "t", "", T, Launched: false));
        Assert.True(r.IsLaunched("session_a"));
        Assert.False(r.IsLaunched("session_t"));
        Assert.True(r.Contains("session_t"));
        Assert.False(r.IsLaunched("session_x"));
    }

    [Fact]
    public void IsLaunched_FalseUntilTheOpeningMessageIsDelivered()
    {
        var r = new ControllerRegistry(_home.Paths);
        r.Upsert(new ControllerEntry("session_u", "u", "", T, Launched: true, Delivered: false));
        Assert.False(r.IsLaunched("session_u"));
        Assert.True(r.Contains("session_u"));
        r.Upsert(new ControllerEntry("session_u", "u", "", T, Launched: true, Delivered: true));
        Assert.True(r.IsLaunched("session_u"));
    }

    [Fact]
    public void Remove_DropsOnlyThatId()
    {
        var r = new ControllerRegistry(_home.Paths);
        r.Upsert(new ControllerEntry("session_a", "a", "", T));
        r.Upsert(new ControllerEntry("session_b", "b", "", T));
        r.Remove("session_a");
        r.Remove("session_missing");
        Assert.Equal(["session_b"], new ControllerRegistry(_home.Paths).List().Select(e => e.SessionId));
    }

    [Fact]
    public void Migration_LegacyFileWithSessionId_AddsEntryAndDeletesFile()
    {
        File.WriteAllText(Legacy, """{"sessionId":"session_old","postedMemoryHash":"x"}""");
        var r = new ControllerRegistry(_home.Paths);
        var e = Assert.Single(r.List());
        Assert.Equal("session_old", e.SessionId);
        Assert.Equal("controller", e.Name);
        Assert.True(e.Launched);
        Assert.True(e.Delivered);
        Assert.False(File.Exists(Legacy));
        Assert.Single(new ControllerRegistry(_home.Paths).List());
    }

    [Theory]
    [InlineData("""{"sessionId":null,"pendingId":"session_p"}""")]
    [InlineData("{}")]
    [InlineData("""{"sessionId":"not-an-id"}""")]
    public void Migration_LegacyFileOnlyPendingOrEmpty_DeletesFileAddsNothing(string json)
    {
        File.WriteAllText(Legacy, json);
        var r = new ControllerRegistry(_home.Paths);
        Assert.Empty(r.List());
        Assert.False(File.Exists(Legacy));
    }

    [Fact]
    public void Migration_CorruptLegacyFile_DeletesFileAddsNothing()
    {
        File.WriteAllText(Legacy, "{not json");
        var r = new ControllerRegistry(_home.Paths);
        Assert.Empty(r.List());
        Assert.False(File.Exists(Legacy));
    }

    [Fact]
    public void Migration_RunsOnce_ExistingRegistryKept()
    {
        new ControllerRegistry(_home.Paths).Upsert(new ControllerEntry("session_a", "a", "s", T));
        File.WriteAllText(Legacy, """{"sessionId":"session_old"}""");
        var r = new ControllerRegistry(_home.Paths);
        Assert.Equal(["session_a", "session_old"], r.List().Select(e => e.SessionId));

        File.WriteAllText(Legacy, """{"sessionId":"session_a"}""");
        Assert.Equal(["session_a", "session_old"], new ControllerRegistry(_home.Paths).List().Select(e => e.SessionId));
        Assert.Equal("s", new ControllerRegistry(_home.Paths).Get("session_a")!.Summary);
    }

    private string File_ => Path.Combine(_home.Paths.HubDir, "controllers.json");

    [Fact]
    public void CorruptRegistry_StartsEmpty_MovesTheBadFileAsideBeforeWriting()
    {
        File.WriteAllText(File_, "[oops");
        var r = new ControllerRegistry(_home.Paths);
        Assert.Empty(r.List());

        r.Upsert(new ControllerEntry("session_n", "n", "", T));

        var bad = Assert.Single(Directory.GetFiles(_home.Paths.HubDir, "controllers.json.bad-*"));
        Assert.Equal("[oops", File.ReadAllText(bad));
        Assert.Equal(["session_n"], new ControllerRegistry(_home.Paths).List().Select(e => e.SessionId));
    }

    [Fact]
    public void UnreadableRegistry_WriteDoesNotOverwriteIt()
    {
        new ControllerRegistry(_home.Paths).Upsert(new ControllerEntry("session_a", "a", "", T));
        var before = File.ReadAllText(File_);
        ControllerRegistry r;
        using (var locked = new FileStream(File_, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
        {
            r = new ControllerRegistry(_home.Paths);
            Assert.Empty(r.List());
            r.Upsert(new ControllerEntry("session_b", "b", "", T));
            Assert.True(r.Contains("session_b"));
        }

        Assert.Equal(before, File.ReadAllText(File_));
        Assert.Empty(Directory.GetFiles(_home.Paths.HubDir, "controllers.json.bad-*"));
    }

    [Fact]
    public void UnreadableRegistry_ReadableAgainOnTheNextWrite_KeepsItsEntries()
    {
        new ControllerRegistry(_home.Paths).Upsert(new ControllerEntry("session_a", "a", "", T));
        ControllerRegistry r;
        using (new FileStream(File_, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
            r = new ControllerRegistry(_home.Paths);

        r.Upsert(new ControllerEntry("session_b", "b", "", T));

        Assert.Equal(["session_a", "session_b"], r.List().Select(e => e.SessionId));
        Assert.Equal(["session_a", "session_b"], new ControllerRegistry(_home.Paths).List().Select(e => e.SessionId));
    }

    [Fact]
    public void SummaryOf_FirstNonBlankLine_Truncated()
    {
        Assert.Equal("fix dbt lint", ControllerRegistry.SummaryOf("\n\n  fix dbt lint  \nmore"));
        Assert.Equal("fix", ControllerRegistry.SummaryOf("\r\n fix\r\nmore"));
        Assert.Equal("", ControllerRegistry.SummaryOf("   \n "));
        var s = ControllerRegistry.SummaryOf(new string('a', 200));
        Assert.Equal(new string('a', 120) + "…", s);
    }

    [Fact]
    public async Task Upsert_Concurrent_KeepsEveryEntry()
    {
        var r = new ControllerRegistry(_home.Paths);
        await Task.WhenAll(Enumerable.Range(0, 20).Select(i =>
            Task.Run(() => r.Upsert(new ControllerEntry($"session_{i}", $"n{i}", "", T)))));
        Assert.Equal(20, new ControllerRegistry(_home.Paths).List().Count);
    }
}
