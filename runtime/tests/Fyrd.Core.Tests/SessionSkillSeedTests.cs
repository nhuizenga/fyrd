using Fyrd.Core.Config;
using Fyrd.Core.Hub;
using Xunit.Abstractions;

namespace Fyrd.Core.Tests;

/// <summary>Checks the checked-in session skill seeds (the plugin skills under <c>skills/</c> that name <c>roles</c>), and the Builder persona they were cut from.</summary>
public sealed class SessionSkillSeedTests(ITestOutputHelper output) : IDisposable
{
    private static readonly string[] Names = ["review-data-modeling", "stacked-pull-requests", "validate-dbt"];

    /// <summary>
    /// The roles each seed belongs to: the Builder's, whose prompt says when each applies. Roles only choose the prompts
    /// that carry a skill's line or body; any session with the plugin can load any of them. A worker or a Validator or
    /// Reviewer subagent loads Validate dbt or Review data modeling itself, as its brief says, so neither is the Validator's.
    /// </summary>
    private static readonly Dictionary<string, string[]> RolesOf = new()
    {
        ["review-data-modeling"] = ["builder"],
        ["stacked-pull-requests"] = ["builder"],
        ["validate-dbt"] = ["builder"],
    };
    private readonly TempHome _home = new();

    public void Dispose() => _home.Dispose();

    private IReadOnlyList<SessionSkill> Skills() => RepoSeeds.SessionSkills(_home.Paths);

    private HubPersona Builder() => RepoSeeds.Personas(_home.Paths).Single(p => p.Id == "builder");

    private static int Words(string text) => SessionSkills.WordCount(text);

    [Fact]
    public void AllSeedsParse_AndBelongToTheBuilder()
    {
        var skills = Skills();
        Assert.Equal(Names, skills.Select(s => s.Name));
        Assert.Equal(Names, SeedDirs().Select(Path.GetFileName).Order(StringComparer.Ordinal));
        Assert.All(skills, s =>
        {
            Assert.Equal(RolesOf[s.Name], s.Roles);
            Assert.StartsWith("# ", s.Body, StringComparison.Ordinal);
            Assert.False(s.UpdateAvailable);
        });
    }

    /// <summary>The plugin skills that are session skills: those whose front matter names the roles they belong to.</summary>
    private static IEnumerable<string> SeedDirs() =>
        Directory.GetDirectories(RepoSeeds.Dir("skills")).Where(d =>
            File.Exists(Path.Combine(d, "SKILL.md"))
            && FrontMatter.TryParse(File.ReadAllText(Path.Combine(d, "SKILL.md")), out var fields, out _) && fields.ContainsKey("roles"));

    /// <summary>
    /// Claude Code finds a plugin's skills at <c>skills/&lt;name&gt;/SKILL.md</c>, one level down only, and names each
    /// <c>fyrd:&lt;name&gt;</c>: a seed lives there, under its own name, or a session with the plugin can't load it.
    /// </summary>
    [Fact]
    public void EverySeed_IsAPluginSkill_WhereThePluginLoaderLooks()
    {
        var root = Path.GetDirectoryName(RepoSeeds.Dir("skills"))!;
        Assert.True(File.Exists(Path.Combine(root, ".claude-plugin", "plugin.json")));
        foreach (var name in Names)
        {
            var file = Path.Combine(root, "skills", name, "SKILL.md");
            Assert.True(FrontMatter.TryParse(File.ReadAllText(file), out var fields, out _));
            Assert.Equal(name, fields["name"]);
        }
        // Nothing is left where the loader doesn't look.
        Assert.False(Directory.Exists(Path.Combine(root, "skills", "session")));
    }

    /// <summary>A description opens with the name of the section the skill holds (the persona refers to it by that name) and says when to load it.</summary>
    [Theory]
    [InlineData("review-data-modeling", "Review data modeling", "Use when your brief asks for them, as a Builder's step 7 does for a diff that touches a dbt project")]
    [InlineData("stacked-pull-requests", "Stacked pull requests", "more than one pull request")]
    [InlineData("validate-dbt", "Validate dbt", "before you start or request a warehouse build")]
    public void EachDescription_NamesItsSection_AndSaysWhenToLoadIt(string name, string section, string when)
    {
        var skill = Skills().Single(s => s.Name == name);
        Assert.StartsWith(section + ": ", skill.Description, StringComparison.Ordinal);
        Assert.Contains(" Use ", skill.Description, StringComparison.Ordinal);
        Assert.Contains(when, skill.Description, StringComparison.Ordinal);
        Assert.StartsWith($"# {section}\n", skill.Body, StringComparison.Ordinal);
        // The persona still names the section, so a Builder knows when the skill applies.
        Assert.Contains(section, Builder().Definition, StringComparison.Ordinal);
    }

    /// <summary>
    /// Validate dbt is loaded by each caller itself, from where it reads: a Validator subagent follows only the persona's
    /// "The check", and a worker gets the Build rules bullets, so the lines that say to load it sit there, each with the
    /// not-run fallback.
    /// </summary>
    [Fact]
    public void ValidateDbt_IsInvokedWhereItsCallersSeeIt()
    {
        static string Section(string d, string heading)
        {
            var start = d.IndexOf(heading + "\n", StringComparison.Ordinal);
            Assert.True(start >= 0, heading);
            var end = d.IndexOf("\n# ", start + heading.Length, StringComparison.Ordinal);
            return end < 0 ? d[start..] : d[start..end];
        }
        var validator = RepoSeeds.Personas(_home.Paths).Single(p => p.Id == "validator").Definition;
        Assert.Contains("load the Validate dbt skill (`fyrd:validate-dbt`) with the Skill tool and run its checks here and in step 3; if you can't load it, report them as not run.", Section(validator, "# The check"), StringComparison.Ordinal);
        var builder = Builder().Definition;
        Assert.Contains("In a dbt project, also load the Validate dbt skill (`fyrd:validate-dbt`) and run its checks; if you can't load it, name them as not run.", Section(builder, "# Build rules"), StringComparison.Ordinal);
        Assert.Contains("how it was tested, any Validate dbt report,", Section(builder, "# Build rules"), StringComparison.Ordinal);
        Assert.Contains("Load `fyrd:github` before any GitHub call.", Section(builder, "# Build rules"), StringComparison.Ordinal);
        Assert.Contains("load Validate dbt (`fyrd:validate-dbt`) and do its Builder part", Section(builder, "# Your job"), StringComparison.Ordinal);
    }

    /// <summary>
    /// Review data modeling is run by a Reviewer subagent, which loads the skill itself: the Builder's step 7 briefs it to
    /// (and the re-reviewer, on such a diff). A subagent that can't load the skill never reads a rule inside it, so the
    /// Builder's step 7, not the skill, says what to report then.
    /// </summary>
    [Fact]
    public void ReviewDataModeling_IsLoadedByTheReviewerSubagent_AsTheBuildersBriefSays()
    {
        var builder = Builder().Definition;
        var job = builder[builder.IndexOf("# Your job\n", StringComparison.Ordinal)..builder.IndexOf("\n# Build rules\n", StringComparison.Ordinal)];
        Assert.Contains("for a dbt or warehouse diff as the Review data modeling skill (`fyrd:review-data-modeling`) defines it, another briefed to load that skill and run its checks (if it can't load it, it reports those checks as not run)", job, StringComparison.Ordinal);
        Assert.Contains("with the earlier findings to confirm fixed (it loads that skill too on such a diff)", job, StringComparison.Ordinal);
        Assert.DoesNotContain("copy its text in", job, StringComparison.Ordinal);
        var body = Skills().Single(s => s.Name == "review-data-modeling").Body;
        Assert.DoesNotContain("checks as not run", body, StringComparison.Ordinal);
        // Query results reach a public review: only aggregates leave the warehouse.
        // Grouped key values (ids, emails) are row data too: only the grouped columns' names leave.
        Assert.Contains("Report only aggregates from a query (counts, bytes, durations) and the names of grouped columns, never their values, row values or sample rows.", body, StringComparison.Ordinal);
        // The skill's trigger is Validate dbt's paths, each one in both descriptions (they join the list differently).
        string[] paths = ["models/", "macros/", "tests/", "seeds/", "snapshots/", "dbt_project.yml", "packages.yml", "selectors.yml"];
        foreach (var name in new[] { "validate-dbt", "review-data-modeling" })
        {
            var description = Skills().Single(s => s.Name == name).Description;
            foreach (var path in paths)
                Assert.True(description.Contains(path, StringComparison.Ordinal), $"{name}'s description is missing {path}");
        }
        Assert.Contains("Never write", body, StringComparison.Ordinal);
        // Deploy-only checks is the Reviewer persona's; the skill refers to it by that name.
        Assert.Contains("Apply the Reviewer's Deploy-only checks", body, StringComparison.Ordinal);
        Assert.Contains("- **Deploy-only checks.**", RepoSeeds.Personas(_home.Paths).Single(p => p.Id == "reviewer").Definition, StringComparison.Ordinal);
    }

    /// <summary>The product limit on a skill body stays: a longer one is refused by <see cref="SessionSkills"/> itself.</summary>
    [Fact]
    public void EverySeed_StaysWithinTheProductWordLimit()
    {
        foreach (var skill in Skills())
        {
            var words = Words(skill.Body);
            Assert.True(words <= SessionSkills.MaxWords, $"{skill.Name}: {words} words, over SessionSkills.MaxWords ({SessionSkills.MaxWords}).");
        }
    }

    [Fact]
    public void TheBuilderPersona_NoLongerHoldsTheSectionsThatAreSkills()
    {
        var d = Builder().Definition;
        foreach (var gone in new[]
        {
            "# Stacked pull requests", "POST /repos/{owner}/{repo}/stacks", "**Moved work.**", "add the body the worker below returned",
            "validate each changed PR once",
        })
            Assert.DoesNotContain(gone, d, StringComparison.Ordinal);
        // What every Builder needs on every task stays.
        foreach (var kept in new[] { "# Your job", "# Build rules", "# Pull request hygiene", "# Base branch", "# Peers", "# Pull request events", "# Workers", "# Working in Fyrd", "# Who is talking to you", "# Memory" })
            Assert.Contains(kept, d, StringComparison.Ordinal);
        Assert.Contains("use a stack of PRs (see Stacked pull requests)", d, StringComparison.Ordinal);
        Assert.Contains("or a native stack of draft PRs (see Stacked pull requests)", d, StringComparison.Ordinal);
        // Every build reaches step 8 and gets pull request events, so those rules are no skill: they stay in the persona.
        var events = d[d.IndexOf("# Pull request events\n", StringComparison.Ordinal)..d.IndexOf("\n# Workers\n", StringComparison.Ordinal)];
        foreach (var rule in new[]
        {
            "- Your Reviewer's review and replies, and each reply you post on a thread, come back as review-comment events from the owner's account (every session posts as the owner): they are not new work, so don't start a worker for them; your Reviewer's message is. Act only on comments and reviews from others.\n",
            "A fix made after your report is validated but not re-reviewed unless the owner asks; say in your reply that the new head is unreviewed, and, if the PR had approvals and the base branch's rules dismiss stale ones (`dismiss_stale_reviews_on_push` in `GET /repos/{owner}/{repo}/rules/branches/{base}`), that the push dismissed them and who must approve again.",
            "- A PR removed from the merge queue has a failing check: ask your controller for an investigator for the merge-group run that removed it before you name a cause, and if the cause is outside the PR, say so and ask the owner whether to re-queue.\n",
            "- Queueing a PR (enabling auto-merge) is merging it: do it only on a plain owner turn that asks for it, and then queue it with `fyrd gh auto-merge ... --expected-head <the head you validated and reviewed>` (the `fyrd:github` skill) rather than the merge endpoint, so the PR still waits for its required checks. An ask to merge doesn't waive step 6: when the head has moved since that validation (a merge of the base that resolved conflicts, say), have the Validator validate the new head and queue only on its pass, and if the resolution changed this PR's own code, not only the base's, tell the owner the new head is unreviewed and ask with `AskUserQuestion` whether to queue it as is or have the Reviewer re-review those hunks first.\n",
            "- When a PR is merged or closed, call `mcp__claude-code-remote__unsubscribe_pr_activity` for it. When a PR merged into a branch other than the default branch, tell the owner which open PR now carries the work to the default branch, by number, with its mergeable state, or that none does. If it merged with a **Blocking** or **Should fix** thread still open, reply on that thread (reply only) that it merged at <merge commit> with the finding open, and list it in your reply as still open. When its body names something as never run before merge that a run after merge first exercises (a workflow that runs only on the default branch, say), tell the owner which run that is and what a pass shows, and read its result once before you stop (`GET repos/{o}/{r}/actions/runs?head_sha=<merge commit>`): report a failure as an open question, or say it has not run yet. When every PR is merged or closed, stop.",
        })
            Assert.Contains(rule, events, StringComparison.Ordinal);
        Assert.Contains("`event: COMMENT`) and messages you that it's posted. Start a fresh worker", d, StringComparison.Ordinal);
        Assert.Contains("Never run two workers on the same branch.", d, StringComparison.Ordinal);
    }

    /// <summary>Every rule of the sections that left the persona is in a skill, word for word.</summary>
    [Fact]
    public void TheSkills_HoldEveryRuleThatLeftThePersona()
    {
        var stacks = Skills().Single(s => s.Name == "stacked-pull-requests").Body;
        foreach (var rule in new[]
        {
            "Several PRs that build on each other are one native GitHub stack, not just branches based on each other. Make and keep it with the REST endpoints below, called with `gh api` as the `fyrd:github` skill shows and with the `X-GitHub-Api-Version: 2026-03-10` header (`fyrd gh stack` reads a PR's stack).",
            "- **Branches.** Each branch starts from the one below it; the bottom one starts from your base branch. Workers push them with plain `git push`.",
            "For a stack, start one worker per branch, bottom first, each after the one below it returns.",
            "For a worker building an upper branch of a stack, add the body the worker below returned, as a start for finding the rules; its own body lists only the rules and guards its own diff touches.",
            "- **Open.** When every branch is pushed, open one draft PR per branch, bottom first: the bottom PR's base is your base branch, and each PR above is based on the branch below it. Then create the stack with `POST /repos/{owner}/{repo}/stacks` and `{\"pull_requests\": [<bottom>, …, <top>]}` (201 returns the stack and its `number`). To add PRs to the top later, `POST /repos/{owner}/{repo}/stacks/{stack_number}/add` with only the new PR numbers, bottom first. Subscribe to each PR as in step 5.",
            "- **Fixes lower in the stack.** After a worker pushes a fix to a lower branch, bring every branch above it up to date, bottom up, by merging the branch below into it: `POST /repos/{owner}/{repo}/merges` with `base` set to the upper branch and `head` to the branch below (201 merged, 204 already up to date). On a 409 merge conflict, start a worker to merge the branch below into the upper one, resolve the conflict, run the tests and push normally. The pull request \"update branch\" endpoint refuses stacked PRs, so don't use it.",
            "In a stack, finish the round's fixes and merges first, then validate each changed PR once, bottom up, not after every push.",
            "- **Moved work.** Work moves from one PR of a stack to another with new commits and is called out in both PR bodies. Both PRs are validated again, and re-reviewed on what changed as step 8 says; the move counts as one of step 8's rounds, and after the report it follows Pull request events.",
            "- **Check it.** `GET /repos/{owner}/{repo}/stacks?pull_request=<n>` shows the stack a PR belongs to and each PR's state.",
            "- **Not available.** If creating the stack fails with any non-2xx response (404 or 422 when stacked PRs aren't enabled or the PRs don't chain; 403, 5xx or a network error otherwise), or your tools can't reach these endpoints, keep the chained draft PRs and ask the owner with `AskUserQuestion`: `Enable stacked PRs and retry`, `Keep chained PRs without a stack` or `Squash into one PR`.",
            "- Never merge a stack or any PR in it, and never unstack it unless the owner asks.",
        })
            Assert.Contains(rule, stacks, StringComparison.Ordinal);
    }

    /// <summary>The seed files are valid YAML front matter: a description that holds ": " is a double-quoted scalar.</summary>
    [Fact]
    public void EverySeedFile_QuotesADescriptionThatHoldsAColon()
    {
        foreach (var name in Names)
        {
            var line = File.ReadAllLines(Path.Combine(RepoSeeds.Dir("skills"), name, "SKILL.md")).Single(l => l.StartsWith("description:", StringComparison.Ordinal));
            var value = line["description:".Length..].Trim();
            Assert.True(!value.Contains(": ", StringComparison.Ordinal) || (value.StartsWith('"') && value.EndsWith('"')), $"{name}: quote the description, it holds \": \".");
            Assert.DoesNotContain("\"", Skills().Single(s => s.Name == name).Description, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void NoSkillCarriesAStorableRememberExample_OrFyrdsOwnTags()
    {
        foreach (var s in Skills())
        {
            Assert.Empty(RememberBlock.Parse(s.Body));
            foreach (var tag in new[] { "</peasant-persona", "</shared-memory", "</role-memory", "</hub-settings", "</controller-skill" })
                Assert.DoesNotContain(tag, s.Body, StringComparison.OrdinalIgnoreCase);
        }
    }

    /// <summary>
    /// What a Builder session is given, in words: without the confirmed plugin setup script every rule is inline; with
    /// it, the skills are a line each, so the installed prompt is the smaller.
    /// </summary>
    [Fact]
    public void TheBuildersPrompt_IsSmallerOnceTheSkillsAreInstalled()
    {
        var builder = Builder();
        var skills = Skills();
        var inline = SessionSkills.Compose(builder, skills, installed: false);
        var installed = SessionSkills.Compose(builder, skills, installed: true);
        output.WriteLine($"builder persona {Words(builder.Definition)} words; with session skills inline {Words(inline)}, installed {Words(installed)}");
        Assert.Equal(Words(builder.Definition) + skills.Sum(s => Words(s.Body) + Words(SessionSkills.Replaces(s))), Words(inline));
        Assert.True(Words(installed) < Words(inline));
        Assert.Contains("load its skill with the Skill tool. ", installed, StringComparison.Ordinal);
        Assert.Contains("If the skill is not in your skill list, stop and ask the owner.", installed, StringComparison.Ordinal);
        foreach (var s in skills)
        {
            Assert.True(s.InPlugin);
            Assert.Contains($"\n- `fyrd:{s.Name}`: {s.Description}", installed, StringComparison.Ordinal);
            Assert.DoesNotContain(s.Body, installed, StringComparison.Ordinal);
            Assert.Contains(s.Body.Split('\n', 2)[^1].TrimStart('\n'), inline, StringComparison.Ordinal);
            Assert.Contains(SessionSkills.Replaces(s), inline, StringComparison.Ordinal);
            Assert.DoesNotContain(SessionSkills.Replaces(s), installed, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void TheControllerMessage_CarriesTheBuilderWithItsSkills_InTheModeTheSettingsGive()
    {
        var personas = RepoSeeds.Personas(_home.Paths);
        var skills = Skills();
        var builder = Builder();
        string Block(FyrdConfig config)
        {
            var message = HubPrompt.Instructions(personas, config, null, skills);
            var start = message.IndexOf("<peasant-persona id=\"builder\"", StringComparison.Ordinal);
            return message[start..(message.IndexOf("</peasant-persona>", start, StringComparison.Ordinal))];
        }
        var inline = Block(new FyrdConfig("env_abc"));
        Assert.EndsWith(">" + SessionSkills.Compose(builder, skills, installed: false), inline, StringComparison.Ordinal);
        Assert.Contains("# Stacked pull requests", inline, StringComparison.Ordinal);
        var installed = Block(new FyrdConfig("env_abc", SessionSkillsPlugin: true));
        Assert.EndsWith(">" + HubPrompt.PeasantPersonaText(builder, skills, installed: true), installed, StringComparison.Ordinal);
        Assert.Contains(HubPrompt.PersonaPointer(builder), installed, StringComparison.Ordinal);
        Assert.DoesNotContain(builder.Definition, installed, StringComparison.Ordinal);
        Assert.DoesNotContain("# Stacked pull requests", installed, StringComparison.Ordinal);
        Assert.Contains("`fyrd:stacked-pull-requests`", installed, StringComparison.Ordinal);
    }
}
