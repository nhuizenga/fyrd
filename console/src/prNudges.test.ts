import { describe, expect, it } from "vitest";
import { nudgesFor, owningBuilder, owningSession } from "./prNudges";
import { session } from "./test/fixtures";
import type { PullRequestStatus } from "./types";

const URL = "https://github.com/acme/widgets/pull/12";
const st = (o: Partial<PullRequestStatus> = {}): PullRequestStatus => ({
  url: URL, number: 12, title: "Fix it", state: "open", draft: false, checks: "passing", canMerge: true,
  base: "main", head: "fyrd/alpha", checksPassed: 1, checksFailed: 0, checksPending: 0, failingCheck: null,
  review: "none", mergeable: "mergeable", mergeState: "clean", ...o,
});
const ctl = session({ id: "c", title: "controller", role: "controller" });
const builder = session({ id: "b1", title: "builder-1", role: "builder", branch: "fyrd/alpha", pullRequests: [URL], parentId: "c" });
const kinds = (n: ReturnType<typeof nudgesFor>) => n.map((x) => x.kind);

describe("nudgesFor", () => {
  it("validate, review and watch go to the owning session's controller", () => {
    const other = session({ id: "c2", title: "controller-2", role: "controller" });
    const n = nudgesFor(st(), [other, ctl, builder]);
    expect(kinds(n)).toEqual(["validate", "review", "watch"]);
    expect(n.every((x) => x.to?.id === "c")).toBe(true);
  });

  it("a PR owned by a non-builder child still goes to that child's controller", () => {
    const validator = session({ id: "v", title: "validator-1", role: "validator", pullRequests: [URL], parentId: "c" });
    const n = nudgesFor(st(), [ctl, validator]);
    expect(n.every((x) => x.to?.id === "c")).toBe(true);
  });

  it("a draft has no Request review", () => {
    expect(kinds(nudgesFor(st({ draft: true }), [ctl, builder]))).toEqual(["validate", "watch"]);
  });

  it.each(["merged", "closed", "unknown"] as const)("a %s PR has no nudges", (state) => {
    expect(nudgesFor(st({ state }), [ctl, builder])).toEqual([]);
  });

  it("the texts are exact", () => {
    const n = Object.fromEntries(nudgesFor(st(), [ctl, builder]).map((x) => [x.kind, x.text]));
    expect(n.validate).toBe(`Validate PR ${URL}. Base branch: main. Builder: builder-1 (b1).`);
    expect(n.review).toBe(`PR #12 is ready: ${URL}`);
    expect(n.watch).toBe(`Watch ${URL} and fix anything that comes up`);
  });

  it("validation leaves the Builder out when no builder owns the PR", () => {
    const n = nudgesFor(st(), [ctl]).find((x) => x.kind === "validate")!;
    expect(n.text).toBe(`Validate PR ${URL}. Base branch: main.`);
  });

  it("Watch PR asks first", () => {
    expect(nudgesFor(st(), [ctl]).find((x) => x.kind === "watch")!.confirm).toBe("Start a PR Monitor for #12?");
    expect(nudgesFor(st(), [ctl]).filter((x) => x.confirm)).toHaveLength(1);
  });

  it('disabled with "No controller for this PR" when the parent is not a live controller', () => {
    const none = (sessions: Parameters<typeof nudgesFor>[1]) =>
      nudgesFor(st(), sessions).every((x) => x.disabledReason === "No controller for this PR" && x.to === null);
    // The parent is gone, is not a controller, is archived; the owner has no parent; nobody owns the PR.
    expect(none([builder])).toBe(true);
    expect(none([session({ id: "c", role: "builder" }), builder])).toBe(true);
    expect(none([session({ id: "c", role: "controller", status: "archived" }), builder])).toBe(true);
    expect(none([ctl, { ...builder, parentId: null }])).toBe(true);
    expect(none([ctl])).toBe(true);
  });

  it("Fix failing checks goes to the owning Builder, naming the failing check", () => {
    const n = nudgesFor(st({ checks: "failing", failingCheck: { name: "lint", url: null } }), [ctl, builder]);
    const fix = n.find((x) => x.kind === "fix")!;
    expect(fix.to?.id).toBe("b1");
    expect(fix.text).toBe(`Checks are failing on ${URL}: lint. Fix them, run the tests, push, and reply as before.`);
    expect(fix.disabledReason).toBeUndefined();
  });

  it("Fix failing checks covers conflicts, with the conflict text", () => {
    const fix = nudgesFor(st({ mergeable: "conflicting" }), [ctl, builder]).find((x) => x.kind === "fix")!;
    expect(fix.text).toBe(`${URL} has merge conflicts with main. Merge main in (no force-push), fix, run the tests, push, and reply as before.`);
  });

  it("Fix failing checks names every failing check", () => {
    const fix = nudgesFor(st({ checks: "failing", failingCheck: { name: "lint", url: null },
      failingChecks: [{ name: "lint", url: null }, { name: "build", url: null }] }), [ctl, builder]).find((x) => x.kind === "fix")!;
    expect(fix.text).toBe(`Checks are failing on ${URL}: lint, build. Fix them, run the tests, push, and reply as before.`);
  });

  it("an archived Builder is never the target", () => {
    const archived = session({ id: "b0", title: "builder-0", role: "builder", status: "archived", branch: "fyrd/alpha", pullRequests: [URL] });
    expect(owningBuilder(URL, "fyrd/alpha", [archived, builder])?.id).toBe("b1");
    expect(owningBuilder(URL, "fyrd/alpha", [archived])).toBeNull();
    expect(kinds(nudgesFor(st({ checks: "failing" }), [ctl, archived]))).not.toContain("fix");
  });

  it("Fix failing checks is hidden when the checks pass, or when no Builder owns the PR", () => {
    expect(kinds(nudgesFor(st(), [ctl, builder]))).not.toContain("fix");
    expect(kinds(nudgesFor(st({ checks: "failing" }), [ctl]))).not.toContain("fix");
    const notBuilder = session({ id: "v", role: "validator", pullRequests: [URL] });
    expect(kinds(nudgesFor(st({ checks: "failing" }), [ctl, notBuilder]))).not.toContain("fix");
  });

  it("fix failing checks still goes to the owning builder", () => {
    const fix = nudgesFor(st({ checks: "failing" }), [builder]).find((x) => x.kind === "fix")!;
    expect(fix.to?.id).toBe("b1");
  });
});

describe("owningBuilder", () => {
  it("prefers the builder whose branch is the PR's head", () => {
    const other = session({ id: "b2", role: "builder", branch: "fyrd/other", pullRequests: [URL] });
    expect(owningBuilder(URL, "fyrd/alpha", [other, builder])?.id).toBe("b1");
    expect(owningBuilder(URL, "fyrd/zzz", [other, builder])?.id).toBe("b2");
  });
  it("is null when no builder owns it", () => {
    expect(owningBuilder(URL, "fyrd/alpha", [session({ role: "builder", pullRequests: [] })])).toBeNull();
  });
});

describe("owningSession", () => {
  it("is the owning builder, else the first live non-controller session with the PR", () => {
    const validator = session({ id: "v", role: "validator", pullRequests: [URL] });
    expect(owningSession(URL, "fyrd/alpha", [validator, builder])?.id).toBe("b1");
    expect(owningSession(URL, "fyrd/alpha", [ctl, { ...ctl, id: "c3", pullRequests: [URL] }, validator])?.id).toBe("v");
    expect(owningSession(URL, "fyrd/alpha", [{ ...validator, status: "archived" }])).toBeNull();
  });
});
