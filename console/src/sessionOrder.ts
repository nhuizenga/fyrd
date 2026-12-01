import type { SwarmTree } from "./swarms";
import type { HubSessionView } from "./types";

export const OTHER_PERSONA = "other";

/** "research-lead" -> "Research lead". */
export const personaLabel = (persona: string) => {
  const t = persona.replace(/-/g, " ").trim();
  return t ? t[0].toUpperCase() + t.slice(1) : "Other";
};

export const personaOf = (s: HubSessionView) => s.role?.trim() || OTHER_PERSONA;

/**
 * The owner's manual order, as `/api/session-order` stores it: session ids in display order (each controller followed
 * by its children, then Standing, then Unassigned; a flat list works because ids are unique and only the order within
 * a group counts), and `groups`, the older persona-group order, kept as the server has it.
 */
export interface SessionOrder {
  sessions: string[];
  groups: string[];
}

export const EMPTY_ORDER: SessionOrder = { sessions: [], groups: [] };

/** A session moves only within one of these: the controllers, one controller's children, Standing or Unassigned. */
type Group = "controllers" | "standing" | "unassigned" | `swarm:${string}`;

const ids = (list: HubSessionView[]) => list.map((s) => s.id);

const groupsOf = (tree: SwarmTree): [Group, string[]][] => [
  ["controllers", tree.swarms.map((sw) => sw.controller.id)],
  ...tree.swarms.map((sw): [Group, string[]] => [`swarm:${sw.controller.id}`, ids(sw.children)]),
  ["standing", ids(tree.standing)],
  ["unassigned", ids(tree.unassigned)],
];

const groupOf = (tree: SwarmTree, id: string) => groupsOf(tree).find(([, list]) => list.includes(id));

/** The order of everything `tree` shows. A session that no longer exists isn't in the tree, so its id is dropped. */
export const orderOf = (tree: SwarmTree) => flatten(tree, new Map());

function flatten(tree: SwarmTree, changed: Map<Group, string[]>): string[] {
  const get = (g: Group, fallback: string[]) => changed.get(g) ?? fallback;
  return [
    ...get("controllers", tree.swarms.map((sw) => sw.controller.id))
      .flatMap((cid) => [cid, ...get(`swarm:${cid}`, ids(tree.swarms.find((sw) => sw.controller.id === cid)!.children))]),
    ...get("standing", ids(tree.standing)),
    ...get("unassigned", ids(tree.unassigned)),
  ];
}

/** Moves `id` to index `to` within its group; null when that changes nothing or is out of range. */
function moveTo(tree: SwarmTree, id: string, to: number): string[] | null {
  const found = groupOf(tree, id);
  if (!found) return null;
  const [group, list] = found;
  const from = list.indexOf(id);
  if (to < 0 || to >= list.length || to === from) return null;
  const next = [...list];
  next.splice(to, 0, next.splice(from, 1)[0]);
  return flatten(tree, new Map([[group, next]]));
}

/** Where `id` sits in its own group, and how many the group holds; null for an id the tree doesn't show. */
export function positionOf(tree: SwarmTree, id: string): { index: number; count: number } | null {
  const found = groupOf(tree, id);
  return found ? { index: found[1].indexOf(id), count: found[1].length } : null;
}

/** True when `id` may be dropped on `targetId`: another session in the same group. */
export function canDrop(tree: SwarmTree, id: string, targetId: string): boolean {
  if (id === targetId) return false;
  const found = groupOf(tree, id);
  return !!found && found[1].includes(targetId);
}

/** The order after dropping `id` on `targetId` (it takes the target's place), or null when the drop is refused. */
export const dropOn = (tree: SwarmTree, id: string, targetId: string) =>
  canDrop(tree, id, targetId) ? moveTo(tree, id, groupOf(tree, targetId)![1].indexOf(targetId)) : null;

/** The order after moving `id` `delta` places within its group (-1 up, +1 down), or null past either end. */
export function moveBy(tree: SwarmTree, id: string, delta: number): string[] | null {
  const at = positionOf(tree, id);
  return at ? moveTo(tree, id, at.index + delta) : null;
}
