using System.Text;
using System.Text.RegularExpressions;
using Fyrd.Core.Config;

namespace Fyrd.Core.Hub;

/// <summary>Static prompt builders for the hub Controller session.</summary>
public static partial class HubPrompt
{
    private const string ControllerId = "controller";

    [GeneratedRegex("</(?=(?:hub-settings|peasant-persona|controller-skill|shared-memory|role-memory|owner-instructions))", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex ClosingTagRegex();

    /// <summary>The full Controller message: <see cref="Instructions"/> followed by the memory blocks.</summary>
    public static string Controller(IReadOnlyList<HubPersona> personas, HubMemory memory, FyrdConfig config, IReadOnlyList<HubSkill>? skills = null,
        IReadOnlyList<SessionSkill>? sessionSkills = null, string? pluginVersion = null) =>
        string.Join("\n\n", new[] { Instructions(personas, config, skills, sessionSkills, pluginVersion) }.Concat(MemoryBlocks(memory, personas)));

    /// <summary>
    /// Everything but memory: the Controller definition, settings, peasant personas and skills. A session that runs a
    /// persona as a subagent gets none of that persona's text here: its brief tells the subagent to load the persona's
    /// plugin skill (<c>fyrd:&lt;id&gt;</c>) itself and follow only the sections it names.
    /// <para>
    /// A <c>peasant-persona</c> block holds what <see cref="SessionSkills.Compose"/> makes of the persona and its role's
    /// session skills, so whatever the Controller copies from the block into a session's system prompt carries them: a
    /// line per skill the fyrd plugin ships when the owner confirmed the environment installs it, else (and for a skill
    /// edited or added in the console) the skill's whole body.
    /// </para>
    /// <para>
    /// The Controller request skills (<see cref="HubSkills"/>) are, the same way, one <c>controller-skills</c> block of
    /// lines naming the plugin skill <c>fyrd:&lt;name&gt;</c> when the owner confirmed the plugin, else one
    /// <c>controller-skill</c> block per skill, named <c>fyrd:&lt;name&gt;</c> too, with its whole body, so a Controller works without the plugin.
    /// </para>
    /// <para>
    /// When <paramref name="pluginVersion"/> is given, each persona's text ends with <see cref="VersionLine"/>: the persona
    /// text is built fresh at every launch, the plugin in an environment is not, so a session compares the two (the
    /// Plugin version bullet of the personas' Working in Fyrd).
    /// </para>
    /// </summary>
    public static string Instructions(IReadOnlyList<HubPersona> personas, FyrdConfig config, IReadOnlyList<HubSkill>? skills = null,
        IReadOnlyList<SessionSkill>? sessionSkills = null, string? pluginVersion = null)
    {
        var installed = SessionSkills.Mode(config) == SessionSkillMode.Installed;
        var controller = personas.FirstOrDefault(p => p.Id == ControllerId)
            ?? throw new HubConfigException("The Controller persona is missing.");
        var sections = new List<string>
        {
            Safe(controller.Definition),
            $"<hub-settings>\nenvironment_id: {config.EnvironmentId ?? ""}\npermission_mode: auto\nsession_cap: {config.SessionCap}\n</hub-settings>",
        };
        foreach (var p in personas.Where(p => p.Id != ControllerId))
            sections.Add($"<peasant-persona id=\"{AttrEscape(p.Id)}\" name=\"{AttrEscape(p.Name)}\" model=\"{AttrEscape(p.Model)}\">{Safe(SessionSkills.Compose(p, sessionSkills, installed) + VersionLine(pluginVersion))}</peasant-persona>");
        if (installed && skills is { Count: > 0 })
            sections.Add(ControllerSkillPointers(skills));
        else
            foreach (var s in skills ?? [])
                sections.Add($"<controller-skill name=\"{AttrEscape(SessionSkillScript.PluginSkillName(s.Name))}\" description=\"{AttrEscape(s.Description)}\">{Safe(s.Body)}</controller-skill>");
        return string.Join("\n\n", sections);
    }

    /// <summary>
    /// Said once above the request skills' lines when the Controller loads them from the fyrd plugin. A Controller that
    /// started before the owner installed the plugin gets these lines too, but its skill list has no <c>fyrd:</c> skills,
    /// and only a new Controller session has them, so it names that step.
    /// </summary>
    public const string ControllerSkillsIntro =
        "Your request skills are skills of the fyrd plugin in your session, not text here. Before you act on a request a line below covers, load its skill with the Skill tool. "
        + "If the fyrd: skills are not in your skill list, this session started before the plugin was installed: do not act on the request, "
        + "and tell the owner to start a new controller from New controller at the top of the session list in the Fyrd console's Sessions screen.";

    /// <summary>
    /// The request skills as one block of lines, a line per skill with the name the Controller loads it by
    /// (<c>fyrd:&lt;name&gt;</c>) and its description, sent instead of the bodies when the owner confirmed that the
    /// environment's setup script installs the fyrd plugin.
    /// </summary>
    private static string ControllerSkillPointers(IReadOnlyList<HubSkill> skills) =>
        "<controller-skills plugin=\"fyrd\">\n" + Safe(ControllerSkillsIntro + "\n\n"
            + string.Join("\n", skills.Select(s => $"- `{SessionSkillScript.PluginSkillName(s.Name)}`: {s.Description}"))) + "\n</controller-skills>";

    /// <summary>The owner's launch instructions, last in a new controller's opening message.</summary>
    public static string OwnerInstructions(string text) => "<owner-instructions>\n" + Safe(text) + "\n</owner-instructions>";

    private static IEnumerable<string> MemoryBlocks(HubMemory memory, IReadOnlyList<HubPersona> personas)
    {
        yield return $"<shared-memory>\n{Safe(memory.Render(HubMemory.Shared))}\n</shared-memory>";
        foreach (var p in personas)
        {
            var text = memory.Render(p.Id);
            if (text.Length == 0) continue;
            yield return $"<role-memory role=\"{AttrEscape(p.Id)}\">\n{Safe(text)}\n</role-memory>";
        }
    }

    /// <summary>The last line of a persona's text: the fyrd plugin version it ships with. Empty when the version is unknown.</summary>
    public static string VersionLine(string? pluginVersion) =>
        string.IsNullOrWhiteSpace(pluginVersion) ? "" : $"\n\n<fyrd-version>{pluginVersion.Trim()}</fyrd-version>";

    private static string Safe(string s) => ClosingTagRegex().Replace(s ?? "", "<\u005c/");

    private static string AttrEscape(string s) =>
        (s ?? "").Replace("&", "&amp;").Replace("\"", "&quot;").Replace("<", "&lt;");
}
