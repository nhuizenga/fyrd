using Fyrd.Core.CloudSessions;

namespace Fyrd.Core.Hub;

/// <summary>What one cascade did: the children it archived, the gone controllers it dropped from the registry, and the
/// first failure (the next pass retries).</summary>
public sealed record CascadeResult(IReadOnlyList<string> Archived, IReadOnlyList<string> DroppedControllers, string? Error);

/// <summary>
/// Archives the swarm of a controller that is gone (archived on claude.ai, from the console or by any other path, or
/// deleted). Only a parent in the <see cref="ControllerRegistry"/> cascades: a <c>fyrd-parent-</c> tag naming a session
/// Fyrd never knew (a typo, a hand-made session, another account's id) leaves the child an orphan. A parent whose state
/// can't be read archives nothing. Standing sessions (<c>fyrd-parent-none</c>, legacy Tuner and Monitor) and orphans are
/// never touched. A gone controller leaves the registry once none of its children is left.
/// </summary>
public sealed class SwarmCascade(ICloudSessions cloud, ControllerRegistry registry)
{
    private const string ControllerRole = "controller";

    /// <param name="listed">This pass's non-archived sessions, with their role and tags.</param>
    /// <param name="liveControllers">Controllers this pass read as live: their children are left alone, with no lookup.</param>
    /// <param name="goneControllers">Registered ids this pass already read as archived or 404: no second lookup.</param>
    public async Task<CascadeResult> RunAsync(IReadOnlyList<(string Id, string Role, IReadOnlyList<string> Tags)> listed,
        IReadOnlySet<string> liveControllers, IReadOnlySet<string> goneControllers, CancellationToken ct)
    {
        var archived = new List<string>();
        var dropped = new List<string>();
        string? error = null;
        var listedIds = listed.Select(l => l.Id).ToHashSet(StringComparer.Ordinal);

        var swarms = listed
            .Where(l => l.Role != ControllerRole && !HubSessionView.IsStanding(l.Role, l.Tags))
            .Select(l => (l.Id, Parent: HubSessionView.ParentOf(l.Tags)))
            .Where(l => l.Parent is not null && !liveControllers.Contains(l.Parent) && registry.Contains(l.Parent))
            .GroupBy(l => l.Parent!, StringComparer.Ordinal)
            .ToList();

        foreach (var swarm in swarms)
        {
            var parent = swarm.Key;
            bool gone;
            try { gone = goneControllers.Contains(parent) || await GoneAsync(parent, ct); }
            catch (Exception e) when (IsRetryable(e, ct))
            {
                error ??= $"cascade {parent}: {e.Message}";
                continue;
            }
            if (!gone) continue;

            var all = true;
            foreach (var (child, _) in swarm)
            {
                try
                {
                    await cloud.ArchiveAsync(child, ct);
                    archived.Add(child);
                }
                catch (CloudSessionApiException e) when (e.Status == 404) { archived.Add(child); }
                catch (Exception e) when (IsRetryable(e, ct))
                {
                    all = false;
                    error ??= $"cascade {child}: {e.Message}";
                }
            }
            if (!all) continue;
            registry.Remove(parent);
            dropped.Add(parent);
        }

        // A gone controller with no children left listed has nothing more to cascade.
        var withChildren = swarms.Select(g => g.Key).ToHashSet(StringComparer.Ordinal);
        foreach (var id in goneControllers)
            if (!withChildren.Contains(id) && !listedIds.Contains(id) && registry.Contains(id))
            {
                registry.Remove(id);
                dropped.Add(id);
            }

        return new CascadeResult(archived, dropped, error);
    }

    /// <summary>Archived or 404; other failures propagate, so nothing is archived on an unread parent.</summary>
    private async Task<bool> GoneAsync(string id, CancellationToken ct)
    {
        try { return (await cloud.GetAsync(id, ct)).SessionStatus == "archived"; }
        catch (CloudSessionApiException e) when (e.Status == 404) { return true; }
    }

    /// <summary>Auth failures and cancellation end the pass; anything else is reported and retried on the next pass.</summary>
    private static bool IsRetryable(Exception e, CancellationToken ct) =>
        e is not (CloudSessionAuthException or ClaudeAuthMissingException)
        && (e is not OperationCanceledException || !ct.IsCancellationRequested);
}
