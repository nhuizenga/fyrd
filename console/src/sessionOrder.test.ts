import { describe, expect, it } from "vitest";
import { canDrop, dropOn, moveBy, orderOf, personaLabel, personaOf, positionOf } from "./sessionOrder";
import { buildSwarms } from "./swarms";
import { session } from "./test/fixtures";

describe("sessionOrder", () => {
  it("labels personas", () => {
    expect(personaLabel("research-lead")).toBe("Research lead");
    expect(personaLabel("other")).toBe("Other");
  });
  it("a blank role is Other", () => {
    expect(personaOf(session({ role: "" }))).toBe("other");
    expect(personaOf(session({ role: "builder" }))).toBe("builder");
  });
});

describe("reordering the swarm tree", () => {
  const sessions = [
    session({ id: "c1", title: "controller-1", role: "controller", lastActivity: "2026-12-01T10:00:00Z" }),
    session({ id: "b1", title: "builder-1", role: "builder", parentId: "c1" }),
    session({ id: "v1", title: "validator-1", role: "validator", parentId: "c1" }),
    session({ id: "c2", title: "controller-2", role: "controller", lastActivity: "2026-12-01T09:00:00Z" }),
    session({ id: "r2", title: "reviewer-2", role: "reviewer", parentId: "c2" }),
    session({ id: "t", title: "tuner", role: "tuner", standing: true }),
    session({ id: "m", title: "monitor", role: "monitor", standing: true }),
    session({ id: "o1", title: "builder-old", parentId: null }),
    session({ id: "o2", title: "builder-older", parentId: null }),
  ];
  const tree = buildSwarms(sessions, [], () => false, "");

  it("orderOf lists each controller followed by its children, then Standing, then Unassigned", () => {
    expect(orderOf(tree)).toEqual(["c1", "b1", "v1", "c2", "r2", "m", "t", "o1", "o2"]);
  });

  it("moving a controller moves its whole swarm", () => {
    expect(moveBy(tree, "c2", -1)).toEqual(["c2", "r2", "c1", "b1", "v1", "m", "t", "o1", "o2"]);
    expect(dropOn(tree, "c1", "c2")).toEqual(["c2", "r2", "c1", "b1", "v1", "m", "t", "o1", "o2"]);
  });

  it("children move only within their own controller", () => {
    expect(moveBy(tree, "v1", -1)).toEqual(["c1", "v1", "b1", "c2", "r2", "m", "t", "o1", "o2"]);
    expect(dropOn(tree, "b1", "v1")).toEqual(["c1", "v1", "b1", "c2", "r2", "m", "t", "o1", "o2"]);
    expect(canDrop(tree, "b1", "r2")).toBe(false);
    expect(dropOn(tree, "b1", "r2")).toBeNull();
  });

  it("refuses every drop across groups", () => {
    expect(canDrop(tree, "c1", "b1")).toBe(false);
    expect(canDrop(tree, "b1", "c2")).toBe(false);
    expect(canDrop(tree, "t", "o1")).toBe(false);
    expect(canDrop(tree, "o1", "c1")).toBe(false);
    expect(canDrop(tree, "c1", "c1")).toBe(false);
    expect(canDrop(tree, "t", "m")).toBe(true);
    expect(canDrop(tree, "o2", "o1")).toBe(true);
    expect(dropOn(tree, "t", "m")).toEqual(["c1", "b1", "v1", "c2", "r2", "t", "m", "o1", "o2"]);
    expect(moveBy(tree, "o2", -1)).toEqual(["c1", "b1", "v1", "c2", "r2", "m", "t", "o2", "o1"]);
  });

  it("a move past either end, or of an unknown id, is refused", () => {
    expect(moveBy(tree, "c1", -1)).toBeNull();
    expect(moveBy(tree, "r2", 1)).toBeNull();
    expect(moveBy(tree, "gone", 1)).toBeNull();
  });

  it("positionOf gives the index and size of the session's own group", () => {
    expect(positionOf(tree, "c2")).toEqual({ index: 1, count: 2 });
    expect(positionOf(tree, "v1")).toEqual({ index: 1, count: 2 });
    expect(positionOf(tree, "t")).toEqual({ index: 1, count: 2 });
    expect(positionOf(tree, "gone")).toBeNull();
  });

  it("a saved order loses the ids of sessions that no longer exist", () => {
    const saved = ["gone", "c2", "r2", "c1", "b1", "v1"];
    const next = moveBy(buildSwarms(sessions, [], () => false, "", saved), "b1", 1)!;
    expect(next).not.toContain("gone");
    expect(next.slice(0, 5)).toEqual(["c2", "r2", "c1", "v1", "b1"]);
  });
});
