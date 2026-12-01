import type { ControllerLaunch, HubSessionView } from "./types";

/** A controller and the sessions it owns (tagged `fyrd-parent-<its id>`). */
export interface Swarm {
  controller: HubSessionView;
  /** Ordered by role, then by name. */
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
 * Builds the nested list: controllers with their children, then standing sessions, then the unassigned ones. Controllers
 * needing input come first, then by most recent activity. A search keeps a controller that matches by title or summary
 * with all its children, and a controller with a matching child with only its matching children.
 */
export function buildSwarms(
  sessions: HubSessionView[], launches: ControllerLaunch[], needsInput: (id: string) => boolean, search: string,
): SwarmTree {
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
    const all = [...(childrenOf.get(c.id) ?? [])].sort(byRoleThenName);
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
  swarms.sort((a, b) =>
    Number(b.needsInput) - Number(a.needsInput)
    || time(b.lastActivity) - time(a.lastActivity)
    || a.controller.title.localeCompare(b.controller.title, undefined, { numeric: true, sensitivity: "base" }));

  return {
    starting: launches.filter((l) => l.error !== null || l.sessionId === null || !listed.has(l.sessionId)),
    swarms,
    standing: standing.filter((s) => matches(s.title)).sort(byRoleThenName),
    unassigned: unassigned.filter((s) => matches(s.title)).sort(byRoleThenName),
  };
}
