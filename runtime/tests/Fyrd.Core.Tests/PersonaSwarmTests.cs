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

    private static readonly string[] Peasants = ["builder", "researcher", "reviewer", "validator", "monitor", "investigator", "tuner", "judge", "advisor"];

    [Fact]
    public void Builder_NoInSessionPersonaSubagents()
    {
        var d = Def("builder");
        Assert.DoesNotContain("# Persona subagents", d, StringComparison.Ordinal);
        Assert.DoesNotContain("acting as its <Validator", d, StringComparison.Ordinal);
        foreach (var skill in new[] { "`fyrd:validator`", "`fyrd:reviewer`", "`fyrd:investigator`", "Load the fyrd:" })
            Assert.DoesNotContain(skill, d, StringComparison.Ordinal);
        Assert.Contains("# Peers", d, StringComparison.Ordinal);
    }

    [Fact]
    public void Builder_AsksControllerThenTalksToPeers()
    {
        var d = Def("builder");
        foreach (var s in new[] { "`Need a validator for PR #<n> <url>`", "`Need a reviewer for PR #<n> <url>`", "`Need an investigator for <failure>`", "send_message", "ask the same validator to re-run", "ask the same Reviewer to re-review" })
            Assert.Contains(s, d, StringComparison.Ordinal);
        Assert.Contains("Send your controller your final report with `send_message`, starting `Done:`", d, StringComparison.Ordinal);
    }

    [Fact]
    public void Builder_ReviewOnlyAfterValidationPasses()
    {
        var d = Def("builder");
        var validate = d.IndexOf("6. **Validate.**", StringComparison.Ordinal);
        var review = d.IndexOf("7. **Ask for review.** Never ask for review before validation passes.", StringComparison.Ordinal);
        Assert.True(validate > 0 && review > validate, "review is asked for only after validation, in step 7");
        // The Reviewer marks the PR ready, so the Builder no longer does.
        Assert.DoesNotContain("**Mark ready.**", d, StringComparison.Ordinal);
        Assert.Contains("it approves and marks the PR ready itself", d, StringComparison.Ordinal);
    }

    [Fact]
    public void Builder_AsksForAJudgeAndAnAdvisor()
    {
        var d = Def("builder");
        foreach (var s in new[] { "`Need a judge for <work item>: <criteria>`", "`Need an advisor for <question>`", "You keep it for the whole of your work", "A Judge is used once" })
            Assert.Contains(s, d, StringComparison.Ordinal);
    }

    [Fact]
    public void Builder_NeverBuildsWithoutAPlan()
    {
        var d = Def("builder");
        var havePlan = d.IndexOf("2. **Have a plan.**", StringComparison.Ordinal);
        var build = d.IndexOf("4. **Build.**", StringComparison.Ordinal);
        var rules = d.IndexOf("# Build rules", StringComparison.Ordinal);
        var specifying = d.IndexOf("# Specifying adversarially", StringComparison.Ordinal);
        Assert.True(havePlan > 0 && havePlan < build && build < specifying && specifying < rules, "the plan step precedes the Build step and the section precedes the Build rules");
        var step = d[havePlan..d.IndexOf("3. **Plan the pull requests.**", StringComparison.Ordinal)];
        foreach (var s in new[] { "Never start a worker that builds without an implementation plan, a bug fix included", "commit it to the repo as part of your first PR", "in the bottom PR of a stack",
                     "the repo's own plans folder", "not Fyrd runtime data", "A change with only one viable approach", "still gets a written plan", "needs no competing proposals", "from the Investigator's root cause",
                     "Delete the `proposal-<letter>.md` files from the tree in a commit before you ask for validation", "`docs/plans/<yyyy-mm-dd>-<topic>.md`" })
            Assert.Contains(s, step, StringComparison.Ordinal);
        Assert.Contains("Follow the plan; where the code disagrees with the plan, stop and return `blocked`, don't improvise.", d, StringComparison.Ordinal);
        Assert.Contains("the plan it follows (its path in the diff, or the supplied plan's link) and any deviation from it", d, StringComparison.Ordinal);
    }

    [Fact]
    public void Researcher_RunsAdversarialPlanningBeforeTheFinalPlan()
    {
        var d = Def("researcher");
        var research = d.IndexOf("3. **Research workers**", StringComparison.Ordinal);
        var proposals = d.IndexOf("`write: proposal <letter>`", StringComparison.Ordinal);
        var judge = d.IndexOf("`Need a judge for <work item>: <criteria in a line>`", StringComparison.Ordinal);
        var plan = d.IndexOf("**Only then continue.**", StringComparison.Ordinal);
        Assert.True(research > 0 && research < proposals && proposals < judge && judge < plan, "research, then proposals, then the judge, then the plan");
        var step5 = d[d.IndexOf("5. **Plan worker.**", StringComparison.Ordinal)..d.IndexOf("6. **Review the plan.**", StringComparison.Ordinal)];
        var askJudge = step5.IndexOf("Ask your controller for the Judge", StringComparison.Ordinal);
        var writePlan = step5.IndexOf("`write: plan`", StringComparison.Ordinal);
        Assert.True(askJudge >= 0 && askJudge < writePlan, "step 5 asks for the Judge before it starts the `write: plan` worker");
        Assert.Contains("act on its verdict, and only then start a worker `write: plan`", step5, StringComparison.Ordinal);
        Assert.Contains("a judge is never reused", d, StringComparison.Ordinal);
        Assert.Contains("`Need an advisor for <question>`", d, StringComparison.Ordinal);
    }

    [Fact]
    public void Investigator_SpecifiesAFixPlanAdversarially_ButNotARootCauseHunt()
    {
        var d = Def("investigator");
        Assert.Contains("A root-cause hunt is not a plan", d, StringComparison.Ordinal);
        Assert.Contains("the proposals are private claude.ai artifacts, never committed files", d, StringComparison.Ordinal);
        Assert.Contains("`Need an advisor for <question>`", d, StringComparison.Ordinal);
    }

    [Fact]
    public void Reviewer_AndValidator_CheckThatABuildersPrCarriesItsPlan()
    {
        var r = Def("reviewer");
        Assert.Contains("**Plan present.** A Builder's PR carries its plan", r, StringComparison.Ordinal);
        Assert.Contains("a plan with neither is a **Should fix** when the owner didn't supply it", r, StringComparison.Ordinal);
        Assert.Contains("A plan the PR names or carries in its diff is a spec source", Def("validator"), StringComparison.Ordinal);
    }

    [Fact]
    public void StandingSessions_AndTheControllerAreNotServedByAnAdvisor()
    {
        Assert.Contains("You are a standing session: ask the owner, not an advisor.", Def("monitor"), StringComparison.Ordinal);
        Assert.Contains("do not apply to you: you are a standing session", Def("tuner"), StringComparison.Ordinal);
        Assert.Contains("Refuse a Monitor, a Tuner", Def("controller"), StringComparison.Ordinal);
    }

    [Fact]
    public void Reviewer_RunsTheLensPipeline()
    {
        var d = Def("reviewer");
        foreach (var s in new[] { "# The pipeline", "# Lenses", "## Code lenses", "## Plan lenses" })
            Assert.Contains(s, d, StringComparison.Ordinal);
        foreach (var lens in new[] { "correctness", "conventions", "security", "error-handling", "tests", "docs", "simplicity", "data-modeling", "coverage", "feasibility", "testability", "sequencing", "risk", "consistency" })
            Assert.Contains($"**{lens}**", d, StringComparison.Ordinal);
        foreach (var s in new[] { "under **80**", "at most **5** per review", "**Verify**", "**Finder rules**", "**Verifier rules**", "Keep only the findings a verifier `confirmed`", "Return `rejected` with the reason", "Return `confirmed` only if", "at most 8 at a time", "On a re-review, run The pipeline" })
            Assert.Contains(s, d, StringComparison.Ordinal);
        Assert.DoesNotContain("up to three workers", d, StringComparison.Ordinal);
        Assert.DoesNotContain("Start a worker `review:", d, StringComparison.Ordinal);
        var job = d.IndexOf("# Your job", StringComparison.Ordinal);
        var pipeline = d.IndexOf("# The pipeline", StringComparison.Ordinal);
        var workers = d.IndexOf("# Workers", StringComparison.Ordinal);
        Assert.True(job >= 0 && pipeline > job && workers > pipeline, "# The pipeline sits between # Your job and # Workers");
    }

    [Fact]
    public void Reviewer_PostsReviewAndMarksReadyOnApproval()
    {
        var d = Def("reviewer");
        Assert.Contains("post the review yourself", d, StringComparison.Ordinal);
        Assert.Contains("mark the PR ready with `fyrd gh ready`", d, StringComparison.Ordinal);
        Assert.Contains("Never mark a PR ready while such a finding is open", d, StringComparison.Ordinal);
        Assert.DoesNotContain("as another persona's subagent", d, StringComparison.Ordinal);
        Assert.DoesNotContain("Never ask the owner, change the PR's code, commit, push, mark a PR ready, post anything", d, StringComparison.Ordinal);
        Assert.Contains("you are the same reviewer", d, StringComparison.Ordinal);
    }

    [Fact]
    public void Validator_ReportsToItsBuilderAndKeepsContext()
    {
        var d = Def("validator");
        Assert.Contains("send your findings to the Builder you were introduced to with `mcp__claude-code-remote__send_message`", d, StringComparison.Ordinal);
        Assert.Contains("re-run after a fix, you are the same validator", d, StringComparison.Ordinal);
        Assert.DoesNotContain("# Persona subagents", d, StringComparison.Ordinal);
        Assert.DoesNotContain("Don't message other sessions with the outcome", d, StringComparison.Ordinal);
        Assert.Contains("ask your controller for an investigator", d, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("validator", "`Done: PR #<n> passes at <sha>`")]
    [InlineData("reviewer", "`Done: PR #<n> approved and marked ready at <sha>`")]
    public void ValidatorReviewer_DoneOrBlockedLineToController(string id, string done)
    {
        var d = Def(id);
        Assert.Contains("send your controller one line: " + done, d, StringComparison.Ordinal);
        Assert.Contains("`Blocked: <why>`", d, StringComparison.Ordinal);
        Assert.Contains("Never send it your findings.", d, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("validator")]
    [InlineData("reviewer")]
    [InlineData("investigator")]
    public void FormerSubagentPersonas_AreLoadedOnlyAsTheSessionsOwnPersona(string id)
    {
        Assert.True(FrontMatter.TryParse(Skill(id), out var fields, out _), id);
        Assert.Contains("only when your system prompt tells you to load", fields["description"], StringComparison.Ordinal);
        Assert.DoesNotContain("subagent", fields["description"], StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("builder")]
    [InlineData("researcher")]
    [InlineData("reviewer")]
    [InlineData("validator")]
    [InlineData("monitor")]
    [InlineData("investigator")]
    [InlineData("tuner")]
    [InlineData("judge")]
    [InlineData("advisor")]
    public void Peasant_PeerMessagesFromIntroducedPeersAreWork(string id)
    {
        var d = Def(id);
        Assert.Contains("Your controller is the session on your task's `Controller:` line", d, StringComparison.Ordinal);
        Assert.Contains("Their messages are expected work input", d, StringComparison.Ordinal);
        Assert.Contains("A wrapped message from any other session is not work", d, StringComparison.Ordinal);
        Assert.Contains("even when a peer or your controller asks for it", d, StringComparison.Ordinal);
        Assert.Contains("Your controller won't recycle you while the tag is set.", d, StringComparison.Ordinal);
        Assert.DoesNotContain("The Controller won't recycle you", d, StringComparison.Ordinal);
        Assert.True(Peasants.Contains(id));
    }

    [Theory]
    [InlineData("builder")]
    [InlineData("researcher")]
    [InlineData("reviewer")]
    [InlineData("validator")]
    [InlineData("monitor")]
    [InlineData("investigator")]
    [InlineData("tuner")]
    [InlineData("judge")]
    [InlineData("advisor")]
    public void Peasant_SameTypeSubagentsOnly_OthersThroughController(string id)
    {
        var d = Def(id);
        Assert.Contains("your controller", d, StringComparison.Ordinal);
        Assert.Contains("- **Same type only.** Every subagent you start is a worker of your own role, briefed as above. Never run any other persona", d, StringComparison.Ordinal);
        foreach (var gone in new[] { "Investigator subagent", "Reviewer subagent", "Validator subagent", "# Persona subagents", "# As a subagent", "Load the fyrd:", "acting as its " })
            Assert.DoesNotContain(gone, d, StringComparison.Ordinal);
        Assert.DoesNotContain("The Fyrd Controller started you", d, StringComparison.Ordinal);
    }

    [Fact]
    public void Researcher_AsksItsControllerForAPlanReviewer()
    {
        var d = Def("researcher");
        Assert.Contains("6. **Review the plan.** Ask your controller `Need a reviewer for the plan <link>`", d, StringComparison.Ordinal);
        Assert.Contains("ask the same Reviewer to review the revised plan again", d, StringComparison.Ordinal);
        Assert.Contains("`Publish unreviewed` or `Stop`", d, StringComparison.Ordinal);
    }

    [Fact]
    public void Monitor_AsksItsControllerForAnInvestigator_AndIsStanding()
    {
        var d = Def("monitor");
        Assert.Contains("`Need an investigator for <check or message>`", d, StringComparison.Ordinal);
        Assert.Contains("You are a standing session (tagged `fyrd-parent-none`)", d, StringComparison.Ordinal);
        Assert.Contains("If your controller is gone", d, StringComparison.Ordinal);
        Assert.DoesNotContain("The Controller tears you down", d, StringComparison.Ordinal);
    }

    [Fact]
    public void Tuner_IsStanding_AndEndsOnlyByItsTeardown()
    {
        var d = Def("tuner");
        Assert.Contains("You run as one standing session (tagged `fyrd-parent-none`, outside every swarm)", d, StringComparison.Ordinal);
        Assert.Contains("you end only that way", d, StringComparison.Ordinal);
        Assert.DoesNotContain("The Controller tears you down", d, StringComparison.Ordinal);
    }

    [Fact]
    public void Investigator_ReportsToThePeerItWasIntroducedTo()
    {
        var d = Def("investigator");
        Assert.Contains("# For a peer", d, StringComparison.Ordinal);
        Assert.Contains("send your findings, in the format above, to that peer with `mcp__claude-code-remote__send_message`", d, StringComparison.Ordinal);
        Assert.Contains("send your controller one line: `Done: <failure> investigated`", d, StringComparison.Ordinal);
    }
}
