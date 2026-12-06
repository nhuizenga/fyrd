using System.Globalization;
using System.Text.RegularExpressions;
using Fyrd.Core.CloudSessions;
using Fyrd.Core.Config;

namespace Fyrd.Core.Hub;

/// <summary>What the console's New controller view sends.</summary>
public sealed record LaunchRequest(string Model, string Instructions);

/// <summary>
/// A controller launch: in flight until it has a <paramref name="SessionId"/> (or an <paramref name="Error"/>), shown as a
/// <i>starting…</i> row until a poll lists its session, or as an error row until the owner dismisses it.
/// </summary>
/// <param name="PendingId"><c>launch_…</c>: the launch's own id, before the session has one.</param>
/// <param name="Summary">The first line of the instructions (<see cref="ControllerRegistry.SummaryOf"/>).</param>
/// <param name="Done">The launch has finished (succeeded or failed), so the owner may dismiss its row.</param>
public sealed record ControllerLaunch(string PendingId, string Name, string Summary, string Model,
    DateTimeOffset StartedAt, string? SessionId = null, string? Error = null, bool Done = false);

/// <summary>A controller launch would take Fyrd past <c>session_cap</c>; the message is <c>"{live}/{cap} sessions live"</c>.</summary>
public sealed class SessionCapException(string message) : InvalidOperationException(message);

/// <summary>The hub cannot act until the owner fixes a setting; the message says which.</summary>
public sealed class HubConfigException(string message) : InvalidOperationException(message);

/// <summary>
/// Launches controllers: any number, concurrently. Each launch runs in two steps through the owner's signed-in
/// <c>claude</c> CLI, so the controller is the owner's own session and its opening message is the owner's turn:
/// <list type="number">
/// <item><c>claude --cloud controller --model &lt;model&gt; --name controller-&lt;yyMMddHHmm&gt; --permission-mode auto</c>
/// in a pseudo terminal creates the session (the CLI can't create one in print mode). Its id goes into the
/// <see cref="ControllerRegistry"/> at once, undelivered.</item>
/// <item><c>claude -p --cloud &lt;id&gt;</c> sends <see cref="BuildOpeningPrompt"/>: the controller persona, settings,
/// worker personas, skills and memory, then the owner's instructions. Only then is the entry marked delivered.</item>
/// </list>
/// A send that fails archives the new session (best effort) so no half-made controller keeps running; a send that timed
/// out (<see cref="OwnerMessageTimeoutException"/>) may have been delivered, so that session is kept, as delivered.
/// </summary>
public sealed partial class ControllerManager
{
    public const string PromptPreamble =
        "You are a Fyrd Controller. I started this session for that role (its first message, \"controller\", only " +
        "named it), so please follow the instructions below.";

    /// <summary>What <c>claude --cloud</c> is given: its (otherwise ignored) first turn. The title comes from <c>--name</c>.</summary>
    public const string SessionDescription = "controller";

    public const int MaxInstructions = 20_000;

    private const string PermissionMode = "auto";

    private readonly IOwnerMessages _owner;
    private readonly ICloudSessions _cloud;
    private readonly HubPersonas _personas;
    private readonly HubMemory _memory;
    private readonly ConfigStore _config;
    private readonly ControllerRegistry _registry;
    private readonly TimeProvider _time;
    private readonly HubSkills? _skills;
    private readonly SessionSkills? _sessionSkills;
    private readonly HubState? _state;
    private readonly string? _pluginVersion;
    private readonly object _lock = new();
    /// <summary>Launches by pending id, with whether each has finished (succeeded or failed).</summary>
    private readonly Dictionary<string, (ControllerLaunch Launch, bool Done)> _launches = new(StringComparer.Ordinal);
    private readonly List<Task> _running = [];

    /// <param name="pluginVersion">The fyrd plugin version; each persona text the prompt carries ends with it (<see cref="HubPrompt.VersionLine"/>).</param>
    /// <param name="state">When given, a finished launch requests a poll, so the new controller shows without waiting.</param>
    public ControllerManager(IOwnerMessages owner, ICloudSessions cloud, HubPersonas personas, HubMemory memory,
        ConfigStore config, FyrdPaths paths, ControllerRegistry registry, TimeProvider? time = null,
        HubSkills? skills = null, SessionSkills? sessionSkills = null, HubState? state = null, string? pluginVersion = null)
    {
        _pluginVersion = pluginVersion;
        _owner = owner;
        _cloud = cloud;
        _personas = personas;
        _memory = memory;
        _config = config;
        _registry = registry;
        _time = time ?? TimeProvider.System;
        _skills = skills;
        _sessionSkills = sessionSkills;
        _state = state;
        LaunchDirectory = Path.Combine(paths.HubDir, "controller-launch");
    }

    /// <summary>The folder <c>claude --cloud</c> runs in: Fyrd's own, not a git repository, so the session starts empty,
    /// and stable, so the owner only has to trust it once if the CLI asks.</summary>
    public string LaunchDirectory { get; }

    /// <summary>True when skills are configured but none were found (a missing or wrong directory).</summary>
    public bool SkillsMissing => _skills is not null && _skills.List().Count == 0;

    /// <summary>
    /// The opening message: <see cref="PromptPreamble"/>, the whole controller prompt (<see cref="HubPrompt.Controller"/>)
    /// and the owner's instructions in an <c>&lt;owner-instructions&gt;</c> block. Throws <see cref="HubConfigException"/>
    /// when the controller persona is missing.
    /// </summary>
    public string BuildOpeningPrompt(string instructions) =>
        PromptPreamble + "\n\n"
        + HubPrompt.Controller(_personas.List(), _memory, _config.Load(), _skills?.List(), _sessionSkills?.List(), _pluginVersion) + "\n\n"
        + HubPrompt.OwnerInstructions(instructions);

    /// <summary>In-flight launches, plus finished ones until a poll lists their session (or, failed, until dismissed); oldest first.</summary>
    public IReadOnlyList<ControllerLaunch> Launches
    {
        get { lock (_lock) return _launches.Values.Select(l => l.Launch).OrderBy(l => l.StartedAt).ThenBy(l => l.Name, StringComparer.Ordinal).ToList(); }
    }

    /// <summary>
    /// Validates the request, checks <c>session_cap</c> against <paramref name="liveSessionIds"/> (every listed Fyrd
    /// session) plus the launches whose session is not among them, reserves a unique name, builds the opening message (so a missing persona fails
    /// before any side effect), and runs the launch in the background. Throws <see cref="ArgumentException"/> for bad
    /// input, <see cref="SessionCapException"/> at the cap and <see cref="HubConfigException"/> for a missing persona.
    /// </summary>
    /// <param name="liveTitles">The listed sessions' titles. A session (a controller too) can be renamed, so its title
    /// may be a launch-style name its registry entry doesn't hold: a new name avoids both.</param>
    public ControllerLaunch Start(LaunchRequest request, IReadOnlySet<string> liveSessionIds, IEnumerable<string>? liveTitles = null)
    {
        var model = request.Model?.Trim() ?? "";
        var instructions = request.Instructions?.Trim() ?? "";
        if (!HubPersonas.AllowedModels.Contains(model))
            throw new ArgumentException($"Unknown model '{request.Model}'.", nameof(request));
        if (instructions.Length == 0) throw new ArgumentException("Instructions are required.", nameof(request));
        if (instructions.Length > MaxInstructions)
            throw new ArgumentException($"Instructions are longer than {MaxInstructions} characters.", nameof(request));

        var prompt = BuildOpeningPrompt(instructions);
        var cap = _config.Load().SessionCap;
        ControllerLaunch pending;
        lock (_lock)
        {
            // A launch whose session the poll already lists is counted there, not twice.
            var unlisted = _launches.Values.Count(l =>
                l.Launch.Error is null && (l.Launch.SessionId is not { } id || !liveSessionIds.Contains(id)));
            var live = liveSessionIds.Count + unlisted;
            if (live + 1 > cap) throw new SessionCapException($"{live}/{cap} sessions live");
            var taken = _registry.List().Select(e => e.Name)
                .Concat(liveTitles ?? [])
                .Concat(_launches.Values.Where(l => l.Launch.Error is null).Select(l => l.Launch.Name))
                .ToHashSet(StringComparer.Ordinal);
            var now = _time.GetUtcNow();
            pending = new ControllerLaunch("launch_" + Guid.NewGuid().ToString("N"),
                NameFor(TimeZoneInfo.ConvertTime(now, _time.LocalTimeZone), taken),
                ControllerRegistry.SummaryOf(instructions), model, now);
            _launches[pending.PendingId] = (pending, false);
        }
        // Not tied to the request: a closed tab must not stop the CLI half way through creating the session.
        var run = Task.Run(() => RunAsync(pending, prompt, CancellationToken.None));
        lock (_lock)
        {
            _running.RemoveAll(t => t.IsCompleted);
            _running.Add(run);
        }
        return pending;
    }

    /// <summary>Completes once every launch <see cref="Start"/> began has finished (for shutdown and tests).</summary>
    public Task WhenIdle()
    {
        lock (_lock) return Task.WhenAll(_running.ToList());
    }

    /// <summary>Runs both launch steps for <paramref name="pending"/> and returns how it ended (also kept in <see cref="Launches"/>).</summary>
    public Task<ControllerLaunch> LaunchAsync(ControllerLaunch pending, string instructions, CancellationToken ct)
    {
        var prompt = BuildOpeningPrompt(instructions);
        lock (_lock) _launches.TryAdd(pending.PendingId, (pending, false));
        return RunAsync(pending, prompt, ct);
    }

    private async Task<ControllerLaunch> RunAsync(ControllerLaunch pending, string prompt, CancellationToken ct)
    {
        ControllerLaunch result;
        try { result = await StepsAsync(pending, prompt, ct); }
        catch (Exception e)
        {
            result = pending with { Error = e.Message };
        }
        result = result with { Done = true };
        lock (_lock)
            if (_launches.ContainsKey(pending.PendingId)) _launches[pending.PendingId] = (result, true);
        _state?.RequestPoll();
        return result;
    }

    private async Task<ControllerLaunch> StepsAsync(ControllerLaunch pending, string prompt, CancellationToken ct)
    {
        var id = await _owner.CreateAsync(SessionDescription, LaunchDirectory,
            new CreateOptions(pending.Model, pending.Name, PermissionMode), ct);
        if (!SessionIdRegex().IsMatch(id ?? ""))
            return pending with { Error = $"The claude CLI returned an unexpected session id ({id})." };

        var launch = pending with { SessionId = id };
        var entry = new ControllerEntry(id!, pending.Name, pending.Summary, pending.StartedAt, Launched: true, Delivered: false);
        // Written before the send, so a session the CLI created is never lost track of.
        _registry.Upsert(entry);
        lock (_lock)
            if (_launches.ContainsKey(pending.PendingId)) _launches[pending.PendingId] = (launch, false);

        try
        {
            // Fyrd's own text, but the session only honours it as the owner's turn, which the CLI sends.
            await _owner.SendAsync(id!, prompt, CancellationToken.None);
        }
        catch (OwnerMessageTimeoutException)
        {
            // The CLI may already have queued the turn: the controller may be working (and making children), so it is
            // kept, registered and treated as delivered. The row stays until the owner dismisses it.
            _registry.Upsert(entry with { Delivered = true });
            return launch with
            {
                Error = $"The controller session was created ({id}), but sending its instructions timed out. " +
                        "The opening message may still have been delivered; open the session to check.",
            };
        }
        catch (Exception e) when (e is not OperationCanceledException || !ct.IsCancellationRequested)
        {
            var why = e.Message.TrimEnd().TrimEnd('.');
            if (await TryArchiveAsync(id!))
            {
                _registry.Remove(id!);
                return launch with
                {
                    Error = $"The controller session was created ({id}) but its instructions weren't delivered: {why}. " +
                            "Fyrd archived it; send again.",
                };
            }
            return launch with
            {
                Error = $"The controller session was created ({id}) but its instructions weren't delivered: {why}. " +
                        "Fyrd couldn't archive it; archive it on claude.ai/code.",
            };
        }
        _registry.Upsert(entry with { Delivered = true });
        return launch;
    }

    /// <summary>Archives a session whose launch failed; a 404 counts as done. False when the archive itself failed.</summary>
    private async Task<bool> TryArchiveAsync(string id)
    {
        try
        {
            await _cloud.ArchiveAsync(id, CancellationToken.None);
            return true;
        }
        catch (CloudSessionApiException e) when (e.Status == 404) { return true; }
        catch (Exception e) when (e is CloudSessionApiException or HttpRequestException or CloudSessionAuthException
                                      or ClaudeAuthMissingException or TaskCanceledException) { return false; }
    }

    /// <summary>Forgets a finished launch (the console's dismiss on an error row). False for an unknown or in-flight one.</summary>
    public bool Dismiss(string pendingId)
    {
        lock (_lock)
            return _launches.TryGetValue(pendingId, out var l) && l.Done && _launches.Remove(pendingId);
    }

    /// <summary>
    /// Drops the successful launches whose session a poll listed (the session's own row replaces them), and those whose
    /// session is known gone: read as archived or missing (<paramref name="goneIds"/>), or no longer in the registry.
    /// </summary>
    public void Prune(IReadOnlySet<string> listedIds, IReadOnlySet<string>? goneIds = null)
    {
        lock (_lock)
            foreach (var (key, l) in _launches.ToList())
                if (l.Done && l.Launch.Error is null && l.Launch.SessionId is { } id
                    && (listedIds.Contains(id) || goneIds?.Contains(id) == true || !_registry.Contains(id)))
                    _launches.Remove(key);
    }

    /// <summary><c>controller-&lt;yyMMddHHmm&gt;</c> in the owner's time zone, with <c>-2</c>, <c>-3</c>, … when taken.</summary>
    public static string NameFor(DateTimeOffset localNow, IReadOnlySet<string> taken)
    {
        var name = "controller-" + localNow.ToString("yyMMddHHmm", CultureInfo.InvariantCulture);
        if (!taken.Contains(name)) return name;
        for (var i = 2; ; i++)
            if (!taken.Contains($"{name}-{i}")) return $"{name}-{i}";
    }

    [GeneratedRegex("^session_[A-Za-z0-9]+$", RegexOptions.CultureInvariant)]
    private static partial Regex SessionIdRegex();
}
