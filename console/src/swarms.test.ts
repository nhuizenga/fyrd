import { describe, expect, it } from "vitest";
import { buildSwarms } from "./swarms";
import { session } from "./test/fixtures";
import type { ControllerLaunch } from "./types";

const ctl = (id: string, title: string, o: Parameters<typeof session>[0] = {}) =>
  session({ id, title, role: "controller", parentId: null, summary: `${title} summary`, ...o });
const child = (id: string, title: string, role: string, parentId: string, o: Parameters<typeof session>[0] = {}) =>
  session({ id, title, role, parentId, ...o });
const launch = (o: Partial<ControllerLaunch> = {}): ControllerLaunch => ({
  pendingId: "launch_1", name: "controller-2612011430", summary: "rework session mgmt", model: "claude-opus-5-5",
  startedAt: "2026-12-01T14:30:00Z", sessionId: null, error: null, done: false, ...o,
});
const never = () => false;
const titles = (list: { title: string }[]) => list.map((s) => s.title);

describe("buildSwarms", () => {
  it("nests children under their controller, ordered by role then name", () => {
    const tree = buildSwarms([
      child("v", "validator-a", "validator", "c1"),
      child("b10", "builder-10", "builder", "c1"),
      ctl("c1", "controller-1"),
      child("b2", "builder-2", "builder", "c1"),
    ], [], never, "");
    expect(tree.swarms).toHaveLength(1);
    expect(tree.swarms[0].controller.id).toBe("c1");
    expect(titles(tree.swarms[0].children)).toEqual(["builder-2", "builder-10", "validator-a"]);
    expect(tree.unassigned).toEqual([]);
  });

  it("sorts controllers by most recent activity; needing input bubbles up but doesn't reorder", () => {
    const tree = buildSwarms([
      ctl("old", "controller-old", { lastActivity: "2026-12-01T08:00:00Z" }),
      ctl("new", "controller-new", { lastActivity: "2026-12-01T10:00:00Z" }),
      ctl("asks", "controller-asks", { lastActivity: "2026-12-01T07:00:00Z" }),
      // A child's later activity counts for its controller.
      child("b", "builder-b", "builder", "old", { lastActivity: "2026-12-01T11:00:00Z" }),
      child("q", "validator-q", "validator", "asks"),
    ], [], (id) => id === "q", "");
    expect(tree.swarms.map((s) => s.controller.id)).toEqual(["old", "new", "asks"]);
    // A child's question bubbles to its controller.
    expect(tree.swarms[2].needsInput).toBe(true);
    expect(tree.swarms[0].needsInput).toBe(false);
    expect(tree.swarms[0].lastActivity).toBe("2026-12-01T11:00:00Z");
  });

  it("a saved order wins; sessions it doesn't hold go first in their group, in the default order", () => {
    const sessions = [
      ctl("c1", "controller-1", { lastActivity: "2026-12-01T08:00:00Z" }),
      ctl("c2", "controller-2", { lastActivity: "2026-12-01T09:00:00Z" }),
      ctl("c3", "controller-3", { lastActivity: "2026-12-01T07:00:00Z" }),
      ctl("cNew", "controller-new", { lastActivity: "2026-12-01T06:00:00Z" }),
      child("b", "builder-b", "builder", "c1"),
      child("a", "builder-a", "builder", "c1"),
      child("z", "reviewer-z", "reviewer", "c1"),
      child("y", "validator-y", "validator", "c1"),
      session({ id: "t", title: "tuner", role: "tuner", standing: true }),
      session({ id: "m", title: "monitor", role: "monitor", standing: true }),
      session({ id: "o1", title: "builder-o1" }),
      session({ id: "o2", title: "builder-o2" }),
    ];
    const tree = buildSwarms(sessions, [], () => false, "", ["c3", "c1", "c2", "a", "b", "t", "m", "o2", "o1"]);
    expect(tree.swarms.map((s) => s.controller.id)).toEqual(["cNew", "c3", "c1", "c2"]);
    // y and z are new: on top, by role then name; then the saved a, b.
    expect(titles(tree.swarms[2].children)).toEqual(["reviewer-z", "validator-y", "builder-a", "builder-b"]);
    expect(titles(tree.standing)).toEqual(["tuner", "monitor"]);
    expect(titles(tree.unassigned)).toEqual(["builder-o2", "builder-o1"]);
  });

  it("puts fyrd-parent-none and legacy tuner/monitor in standing", () => {
    const tree = buildSwarms([
      ctl("c1", "controller-1"),
      session({ id: "t", title: "tuner", role: "tuner", standing: true }),
      session({ id: "m", title: "monitor-pr-12", role: "monitor", standing: true, tags: ["fyrd-hub", "fyrd-parent-none"] }),
      // An older server sends no `standing` flag: the tags still say so.
      session({ id: "m2", title: "monitor-old", role: "monitor", standing: undefined as unknown as boolean, tags: ["fyrd-hub"] }),
    ], [], never, "");
    expect(titles(tree.standing)).toEqual(["monitor-old", "monitor-pr-12", "tuner"]);
    expect(tree.swarms[0].children).toEqual([]);
    expect(tree.unassigned).toEqual([]);
  });

  it("puts children of an unknown parent and untagged sessions in unassigned", () => {
    const tree = buildSwarms([
      ctl("c1", "controller-1"),
      child("x", "builder-x", "builder", "session_gone"),
      session({ id: "o", title: "builder-old", parentId: null }),
    ], [], never, "");
    expect(titles(tree.unassigned)).toEqual(["builder-old", "builder-x"]);
    expect(tree.swarms[0].children).toEqual([]);
  });

  it("keeps a controller whose child matches the search", () => {
    const sessions = [
      ctl("c1", "controller-1", { summary: "rework session mgmt" }),
      child("b", "builder-alpha", "builder", "c1"),
      child("r", "reviewer-beta", "reviewer", "c1"),
      ctl("c2", "controller-2", { summary: "fix dbt lint" }),
      child("v", "validator-gamma", "validator", "c2"),
      session({ id: "o", title: "builder-old" }),
    ];
    // A child match keeps its controller, with only the matching children.
    const byChild = buildSwarms(sessions, [], never, "ALPHA");
    expect(byChild.swarms.map((s) => s.controller.id)).toEqual(["c1"]);
    expect(titles(byChild.swarms[0].children)).toEqual(["builder-alpha"]);
    expect(byChild.unassigned).toEqual([]);
    // A controller that matches by title or summary keeps all its children.
    const byController = buildSwarms(sessions, [], never, "dbt");
    expect(byController.swarms.map((s) => s.controller.id)).toEqual(["c2"]);
    expect(titles(byController.swarms[0].children)).toEqual(["validator-gamma"]);
    expect(titles(buildSwarms(sessions, [], never, "controller-1").swarms[0].children)).toEqual(["builder-alpha", "reviewer-beta"]);
    expect(titles(buildSwarms(sessions, [], never, "old").unassigned)).toEqual(["builder-old"]);
  });

  it("shows a launch as starting until its sessionId is listed, and keeps failed launches", () => {
    const sessions = [ctl("session_new", "controller-2612011430")];
    const pending = launch({ pendingId: "launch_a" });
    const created = launch({ pendingId: "launch_b", sessionId: "session_new" });
    const createdNotListed = launch({ pendingId: "launch_c", sessionId: "session_later" });
    const failed = launch({ pendingId: "launch_d", error: "The claude CLI is not on PATH." });
    const tree = buildSwarms(sessions, [pending, created, createdNotListed, failed], never, "");
    expect(tree.starting.map((l) => l.pendingId)).toEqual(["launch_a", "launch_c", "launch_d"]);
    expect(tree.swarms).toHaveLength(1);
  });
});
