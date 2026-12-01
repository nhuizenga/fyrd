import type { ControllerLaunch, HubSessionView } from "./types";

/** A controller and the sessions it owns (tagged `fyrd-parent-<its id>`). */
export interface Swarm {
  controller: HubSessionView;
  /** In the owner's saved order; the ones it doesn't hold first, by role, then by name. */
  children: HubSessionView[];
  /** The controller or any of its children waits on the owner. */
  needsInput: boolean;
  /** The latest activity of the controller or any child. */
  lastActivity: string | null;
}

/** The session list pane, top to bottom after the form and the search. */
export interface SwarmTree {
  /** Launches no poll has listed yet: *starting…*, or failed until dismissed. */
  starting: ControllerLaunch[];
  swarms: Swarm[];
  /** Tuners and Monitors: outside every swarm. */
  standing: HubSessionView[];
  /** Sessions with no live parent: legacy, hand-made, or whose parent tag names an unknown controller. */
  unassigned: HubSessionView[];
}

const PARENT_PREFIX = "fyrd-parent-";

/** Numeric-aware, so builder-2 comes before builder-10. */
export const byRoleThenName = (a: HubSessionView, b: HubSessionView) =>
  a.role.localeCompare(b.role, undefined, { sensitivity: "base" }) ||
  a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" });

export const isController = (s: HubSessionView) => s.role === "controller";

/** The server's `standing` flag; for an older server, the tags (`fyrd-parent-none`, or a tuner/monitor with no parent tag). */
const isStanding = (s: HubSessionView) =>
  s.standing === true
  || s.tags.includes("fyrd-parent-none")
  || ((s.role === "tuner" || s.role === "monitor") && !s.tags.some((t) => t.startsWith(PARENT_PREFIX)));

const latest = (times: (string | null)[]) =>
  times.reduce<string | null>((m, t) => (t && (!m || Date.parse(t) > Date.parse(m)) ? t : m), null);

/**
 * The owner's saved order first: a group's sessions that `rank` doesn't hold go on top (the newest controllers and
 * children show first), in `byDefault` order, then the saved ones in saved order.
 */
const inOrder = <T>(list: T[], idOf: (x: T) => string, rank: Map<string, number>, byDefault: (a: T, b: T) => number) => [
  ...list.filter((x) => !rank.has(idOf(x))).sort(byDefault),
  ...list.filter((x) => rank.has(idOf(x))).sort((a, b) => rank.get(idOf(a))! - rank.get(idOf(b))!),
];

/**
 * Builds the nested list: controllers with their children, then standing sessions, then the unassigned ones. Within
 * each group the owner's saved `order` (session ids, `/api/session-order`) wins; the rest go on top by default order:
 * controllers by most recent activity, the others by role, then name. Needing input bubbles up to a controller's
 * `needsInput` but does not move it. A search keeps a controller that matches by title or summary with all its
 * children, and a controller with a matching child with only its matching children.
 */
export function buildSwarms(
  sessions: HubSessionView[], launches: ControllerLaunch[], needsInput: (id: string) => boolean, search: string,
  order: string[] = [],
): SwarmTree {
  const rank = new Map(order.map((id, i) => [id, i]));
  const sessionId = (s: HubSessionView) => s.id;
  const q = search.trim().toLowerCase();
  const matches = (text: string | null | undefined) => q === "" || (text ?? "").toLowerCase().includes(q);
  const controllers = sessions.filter(isController);
  const ids = new Set(controllers.map((c) => c.id));
  const listed = new Set(sessions.map((s) => s.id));
  const childrenOf = new Map<string, HubSessionView[]>();
  const standing: HubSessionView[] = [];
  const unassigned: HubSessionView[] = [];
  for (const s of sessions) {
    if (isController(s)) continue;
    if (isStanding(s)) standing.push(s);
    else if (s.parentId && ids.has(s.parentId)) childrenOf.set(s.parentId, [...(childrenOf.get(s.parentId) ?? []), s]);
    else unassigned.push(s);
  }

  const swarms: Swarm[] = [];
  for (const c of controllers) {
    const all = inOrder(childrenOf.get(c.id) ?? [], sessionId, rank, byRoleThenName);
    const own = matches(c.title) || matches(c.summary);
    const children = own ? all : all.filter((s) => matches(s.title));
    if (!own && children.length === 0) continue;
    swarms.push({
      controller: c,
      children,
      needsInput: needsInput(c.id) || all.some((s) => needsInput(s.id)),
      lastActivity: latest([c.lastActivity ?? c.createdAt, ...all.map((s) => s.lastActivity ?? s.createdAt)]),
    });
  }
  const time = (t: string | null) => (t ? Date.parse(t) : -Infinity);
  const byActivity = (a: Swarm, b: Swarm) =>
    time(b.lastActivity) - time(a.lastActivity)
    || a.controller.title.localeCompare(b.controller.title, undefined, { numeric: true, sensitivity: "base" });

  return {
    starting: launches.filter((l) => l.error !== null || l.sessionId === null || !listed.has(l.sessionId)),
    swarms: inOrder(swarms, (sw) => sw.controller.id, rank, byActivity),
    standing: inOrder(standing.filter((s) => matches(s.title)), sessionId, rank, byRoleThenName),
    unassigned: inOrder(unassigned.filter((s) => matches(s.title)), sessionId, rank, byRoleThenName),
  };
}
