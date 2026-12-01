using Fyrd.Core.Hub;

namespace Fyrd.Core.Tests;

public sealed class PendingQuestionsTests
{
    [Fact]
    public void Find_PendingFixture_OneQuestion()
    {
        var events = FixtureEvents.Load("ask-user-pending.json");

        var q = Assert.Single(PendingQuestions.Find("s1", "builder-ab12", events));

        Assert.Equal("Pick a fruit", q.Question);
        Assert.Equal(["Apple", "Banana"], q.Options);
        Assert.False(q.MultiSelect);
        Assert.Equal("s1", q.SessionId);
        Assert.Equal("builder-ab12", q.SessionTitle);
        Assert.Equal("toolu_01Amojjvp8qbuPwgLVyQZNex", q.ToolUseId);
        Assert.Equal("bda7e33e-50a0-41aa-bc1b-4cd5c14452da", q.RequestId);
        Assert.Equal("s1:bda7e33e-50a0-41aa-bc1b-4cd5c14452da:0", q.Id);
        Assert.Equal(DateTimeOffset.Parse("2026-10-31T20:54:54.124225Z"), q.AskedAt);
        Assert.Equal("Pick a fruit", q.Input.GetProperty("questions")[0].GetProperty("question").GetString());
    }

    [Fact]
    public void Find_PendingFixture_CarriesOptionDescriptions()
    {
        var q = Assert.Single(PendingQuestions.Find("s1", "t", FixtureEvents.Load("ask-user-pending.json")));

        Assert.Equal(new string?[] { "Pick Apple", "Pick Banana" }, q.Descriptions);
    }

    [Fact]
    public void Find_OptionDescriptions_AlignedWithOptions()
    {
        var raw = """
            {"type":"control_request","uuid":"u1","request_id":"r1","request":{"subtype":"can_use_tool","tool_name":"AskUserQuestion","tool_use_id":"t1",
             "input":{"questions":[{"question":"Which?","multiSelect":false,"options":[
               {"label":"A","description":"About A"},{"label":"B"},{"label":"C","description":"  "},{"description":"no label"},{"label":"D","description":"About D","preview":"x"}]}]}}}
            """;
        var events = new[] { FixtureEvents.FromRaw(System.Text.Json.JsonDocument.Parse(raw).RootElement) };

        var q = Assert.Single(PendingQuestions.Find("s1", "t", events));

        Assert.Equal(["A", "B", "C", "D"], q.Options);
        Assert.Equal(new string?[] { "About A", null, null, "About D" }, q.Descriptions);
    }

    [Fact]
    public void Find_AnsweredFixture_None()
    {
        var events = FixtureEvents.Load("ask-user-answered.json");

        Assert.Empty(PendingQuestions.Find("s1", "builder-ab12", events));
    }

    [Fact]
    public void Find_CancelRequestForRequest_None()
    {
        var events = FixtureEvents.Load("ask-user-pending.json").ToList();
        var rid = "bda7e33e-50a0-41aa-bc1b-4cd5c14452da";
        events.Add(FixtureEvents.FromRaw(System.Text.Json.JsonDocument.Parse(
            $$"""{"type":"control_cancel_request","uuid":"cancel-1","request_id":"{{rid}}"}""").RootElement));

        Assert.Empty(PendingQuestions.Find("s1", "builder-ab12", events));
    }

    [Fact]
    public void Find_CancelRequestForOtherRequest_StillPending()
    {
        var events = FixtureEvents.Load("ask-user-pending.json").ToList();
        events.Add(FixtureEvents.FromRaw(System.Text.Json.JsonDocument.Parse(
            """{"type":"control_cancel_request","uuid":"cancel-1","request_id":"other"}""").RootElement));

        Assert.Single(PendingQuestions.Find("s1", "builder-ab12", events));
    }

    [Fact]
    public void Find_NoEvents_None() => Assert.Empty(PendingQuestions.Find("s1", "t", []));

    [Fact]
    public void Find_SessionWithUiEventsAndAnsweredRequest_OnlyTheOpenQuestion()
    {
        var events = FixtureEvents.Load("ask-user-with-ui-events.json");

        var q = Assert.Single(PendingQuestions.Find("s1", "researcher", events));

        Assert.Equal("toolu_B", q.ToolUseId);
        Assert.Equal(["Explicit per table (Recommended)", "Auto-propagate along joins", "Only the defined table"], q.Options);
        Assert.All(q.Descriptions!, d => Assert.False(string.IsNullOrWhiteSpace(d)));
    }
}
