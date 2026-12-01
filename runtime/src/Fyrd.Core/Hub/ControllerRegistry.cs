using System.Text.Json;
using System.Text.RegularExpressions;

namespace Fyrd.Core.Hub;

/// <summary>A controller Fyrd knows.</summary>
/// <param name="Name">Its session name (<c>controller-&lt;yyMMddHHmm&gt;</c>), or the session's title for one first seen by tag.</param>
/// <param name="Summary">The first line of its launch instructions; empty when Fyrd didn't launch it.</param>
/// <param name="Launched">Fyrd launched it (or it was the migrated singleton). False for a session first seen only by its
/// <c>fyrd-role-controller</c> tag: it is known for cascade, but gets no controller privileges.</param>
/// <param name="Delivered">Its opening prompt was sent (or may have been: the send timed out). Privileges need it.</param>
public sealed record ControllerEntry(string SessionId, string Name, string Summary, DateTimeOffset LaunchedAt,
    bool Launched = true, bool Delivered = true);

/// <summary>
/// The controllers Fyrd launched, in <c>&lt;HubDir&gt;/controllers.json</c>. The poll fetches each by id when the tag
/// listing misses it, and only a registered controller's children are archived when it goes. On first load the legacy
/// singleton file <c>controller.json</c> is migrated into it once and deleted.
/// </summary>
public sealed partial class ControllerRegistry
{
    private const int SummaryMax = 120;

    private readonly string _file;
    private readonly object _lock = new();
    private List<ControllerEntry> _entries;

    public ControllerRegistry(FyrdPaths paths)
    {
        _file = Path.Combine(paths.HubDir, "controllers.json");
        _entries = Load();
        MigrateLegacy(Path.Combine(paths.HubDir, "controller.json"));
    }

    public IReadOnlyList<ControllerEntry> List() { lock (_lock) return _entries.ToList(); }

    public ControllerEntry? Get(string sessionId) { lock (_lock) return _entries.FirstOrDefault(e => e.SessionId == sessionId); }

    public bool Contains(string sessionId) => Get(sessionId) is not null;

    /// <summary>
    /// Registered, launched by Fyrd and its opening message delivered (or possibly delivered, after a send timed out): the
    /// only controllers that get controller privileges. A session whose opening message never landed is not a controller.
    /// </summary>
    public bool IsLaunched(string sessionId) => Get(sessionId) is { Launched: true, Delivered: true };

    /// <summary>Adds the entry, or replaces the one with its id in place; writes the file atomically.</summary>
    public void Upsert(ControllerEntry entry)
    {
        lock (_lock)
        {
            var next = _entries.ToList();
            var i = next.FindIndex(e => e.SessionId == entry.SessionId);
            if (i >= 0) next[i] = entry; else next.Add(entry);
            Save(next);
        }
    }

    public void Remove(string sessionId)
    {
        lock (_lock)
        {
            if (_entries.All(e => e.SessionId != sessionId)) return;
            Save(_entries.Where(e => e.SessionId != sessionId).ToList());
        }
    }

    /// <summary>The first non-blank line, trimmed, cut to 120 characters plus an ellipsis.</summary>
    public static string SummaryOf(string instructions)
    {
        var line = (instructions ?? "").Split('\n').Select(l => l.Trim()).FirstOrDefault(l => l.Length > 0) ?? "";
        return line.Length > SummaryMax ? line[..SummaryMax] + "…" : line;
    }

    private void Save(List<ControllerEntry> next)
    {
        AtomicFile.Write(_file, JsonSerializer.Serialize(next, Json.Options));
        _entries = next;
    }

    private List<ControllerEntry> Load()
    {
        try
        {
            if (File.Exists(_file))
                return JsonSerializer.Deserialize<List<ControllerEntry>>(File.ReadAllText(_file), Json.Options)?
                    .Where(e => e is not null && SessionIdRegex().IsMatch(e.SessionId ?? "")).ToList() ?? [];
        }
        catch (Exception e) when (e is JsonException or IOException or UnauthorizedAccessException) { }
        return [];
    }

    private sealed record LegacyState(string? SessionId);

    /// <summary>
    /// Adds the singleton's stored id (no network at startup; the poll drops it if archived or gone) and deletes the file.
    /// A pending id never got its opening prompt, so it is not a controller.
    /// </summary>
    private void MigrateLegacy(string legacy)
    {
        if (!File.Exists(legacy)) return;
        string? id = null;
        try { id = JsonSerializer.Deserialize<LegacyState>(File.ReadAllText(legacy), Json.Options)?.SessionId; }
        catch (Exception e) when (e is JsonException or IOException or UnauthorizedAccessException) { }
        if (id is not null && SessionIdRegex().IsMatch(id) && !Contains(id))
            Upsert(new ControllerEntry(id, "controller", "", File.GetLastWriteTimeUtc(legacy)));
        try { File.Delete(legacy); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    [GeneratedRegex("^session_[A-Za-z0-9]+$", RegexOptions.CultureInvariant)]
    private static partial Regex SessionIdRegex();
}
