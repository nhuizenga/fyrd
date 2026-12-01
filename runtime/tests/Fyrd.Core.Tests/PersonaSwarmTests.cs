using Fyrd.Core.Hub;

namespace Fyrd.Core.Tests;

/// <summary>
/// Controller swarms: each controller runs one request, tags itself, creates its children with its own parent tag,
/// introduces peers and stays a matchmaker; the request skills create children with the parent tag.
/// </summary>
public sealed class PersonaSwarmTests : IDisposable
{
    private readonly TempHome _home = new();

    public void Dispose() => _home.Dispose();

    private static string SeedDir() => RepoSeeds.Dir("skills");

    private string Def(string id) => new HubPersonas(_home.Paths, SeedDir()).List().Single(p => p.Id == id).Definition;

    private static string Skill(string name) => File.ReadAllText(Path.Combine(SeedDir(), name, "SKILL.md"));

    [Fact]
    public void Controller_SelfTagsFirst()
    {
        var d = Def("controller");
        var rules = d.IndexOf("# Rules", StringComparison.Ordinal);
        var tag = d.IndexOf("set_session_tags", StringComparison.Ordinal);
        Assert.True(tag > 0 && tag < rules, "self-tagging comes before # Rules");
        var head = d[..rules];
        Assert.Contains("`fyrd-hub`", head, StringComparison.Ordinal);
        Assert.Contains("`fyrd-role-controller`", head, StringComparison.Ordinal);
        Assert.Contains("keeps your existing tags", head, StringComparison.Ordinal);
    }

    [Fact]
    public void Controller_NoSingletonRules()
    {
        var d = Def("controller");
        foreach (var gone in new[] { "only one Controller", "Refuse every request to create another", "You never relay work between peasants",
                     "You start no Validator or Reviewer sessions", "Fyrd memory update.", "Fyrd sends it again whenever the instructions change" })
            Assert.DoesNotContain(gone, d, StringComparison.Ordinal);
    }

    [Fact]
    public void Controller_ReadsOwnerInstructionsBlock()
    {
        var d = Def("controller");
        Assert.Contains("`<owner-instructions>`", d, StringComparison.Ordinal);
        Assert.Contains("You are a Fyrd Controller.", d, StringComparison.Ordinal);
        Assert.StartsWith("You are a Fyrd Controller.", ControllerManager.PromptPreamble, StringComparison.Ordinal);
    }

    [Fact]
    public void Controller_IntroducesPeersAndStaysMatchmaker()
    {
        var d = Def("controller");
        Assert.Contains("send_message", d, StringComparison.Ordinal);
        Assert.Contains("introduce", d, StringComparison.Ordinal);
        Assert.Contains("don't relay findings", d, StringComparison.Ordinal);
        Assert.Contains("`Need a <role> for <work item>`", d, StringComparison.Ordinal);
        Assert.Contains("`Controller: <your session id>`", d, StringComparison.Ordinal);
        Assert.Contains("`Peers:`", d, StringComparison.Ordinal);
    }

    [Fact]
    public void Controller_ScopesToOwnSwarm()
    {
        var d = Def("controller");
        Assert.Contains("fyrd-parent-<your session id>", d, StringComparison.Ordinal);
        Assert.Contains("the session ids `create_session` returns", d, StringComparison.Ordinal);
        Assert.Contains("A live session with the title that isn't in your swarm counts as busy", d, StringComparison.Ordinal);
        Assert.Contains("never another swarm's", d, StringComparison.Ordinal);
    }

    [Fact]
    public void Controller_NeverCreatesController()
    {
        var d = Def("controller");
        Assert.Contains("Never create another controller", d, StringComparison.Ordinal);
        Assert.Contains("controller-type subagents", d, StringComparison.Ordinal);
    }

    [Fact]
    public void Controller_CapAsksOwnerNamingOtherSwarms()
    {
        var d = Def("controller");
        Assert.Contains("session_cap", d, StringComparison.Ordinal);
        Assert.Contains("only your own idle", d, StringComparison.Ordinal);
        Assert.Contains("name the busiest other swarms", d, StringComparison.Ordinal);
    }

    [Fact]
    public void Controller_StandingSessionsAreNeverArchivedWithoutTheOwner()
    {
        var d = Def("controller");
        Assert.Contains("`fyrd-parent-none`", d, StringComparison.Ordinal);
        Assert.Contains("never archive or recycle a standing session unless the owner asks", d, StringComparison.Ordinal);
    }

    [Fact]
    public void Controller_MemoryReachesControllersLaunchedLater()
    {
        var d = Def("controller");
        Assert.Contains("reaches controllers launched after it", d, StringComparison.Ordinal);
        Assert.DoesNotContain("# Messages from Fyrd\n\nMessages that start `You are the Fyrd Controller.`, `Fyrd memory update.`", d, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("build", "fyrd-parent-<your session id>")]
    [InlineData("peasant", "fyrd-parent-<your session id>")]
    [InlineData("research", "fyrd-parent-<your session id>")]
    [InlineData("investigate", "fyrd-parent-<your session id>")]
    [InlineData("watch", "fyrd-parent-none")]
    [InlineData("tune", "fyrd-parent-none")]
    public void RequestSkills_CreateWithParentTag(string name, string parent)
    {
        var text = Skill(name);
        var role = name switch { "build" => "builder", "research" => "researcher", "investigate" => "investigator", "watch" => "monitor", "tune" => "tuner", _ => "<role>" };
        Assert.Contains($"[\"fyrd-hub\", \"fyrd-role-{role}\", \"{parent}\"]", text, StringComparison.Ordinal);
        Assert.Contains("Controller: <your session id>", text, StringComparison.Ordinal);
        Assert.DoesNotContain($"[\"fyrd-hub\", \"fyrd-role-{role}\"]", text, StringComparison.Ordinal);
    }

    [Fact]
    public void Build_AsksForAValidatorAndFollowsTheFlow()
    {
        var text = Skill("build");
        Assert.Contains("open a draft pull request against the base branch (a native stack of draft PRs if the work spans several), then ask your controller for a validator, and follow the validate → review → ready flow in your persona.", text, StringComparison.Ordinal);
        Assert.DoesNotContain("Validator subagents", text, StringComparison.Ordinal);
        Assert.DoesNotContain("Reviewer subagent", text, StringComparison.Ordinal);
    }
}
