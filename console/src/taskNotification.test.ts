import { describe, expect, it } from "vitest";
import { compactTaskNotification, splitTaskNotifications } from "./taskNotification";

const EXAMPLE = `<task-notification> <task-id>ac38f9de61407c9dd</task-id> <tool-use-id>toolu_01JCe7psN7xBmggwfCiJaCnj</tool-use-id> <output-file>/tmp/x.output</output-file> <status>completed</status> <summary>Agent "validate: PR 2883 round 1" finished</summary> <note>A task-notification fires each time.</note> <result>Read it there. </result> <usage><subagent_tokens>130488</subagent_tokens><tool_uses>17</tool_uses><duration_ms>857255</duration_ms></usage> </task-notification>`;

const wrap = (inner: string) => `<task-notification>${inner}</task-notification>`;

describe("compactTaskNotification", () => {
  it("renders the example as one line", () => {
    expect(compactTaskNotification(EXAMPLE)).toBe('Agent "validate: PR 2883 round 1" finished (857255 ms, 17 tool uses)');
  });
  it("marks a failed status the summary does not mention", () => {
    const b = wrap("<status>failed</status><summary>Agent \"x\" ended</summary><usage><tool_uses>2</tool_uses></usage>");
    expect(compactTaskNotification(b)).toBe('Agent "x" ended [failed] (2 tool uses)');
  });
  it("shows killed and cancelled as stopped", () => {
    expect(compactTaskNotification(wrap("<status>killed</status><summary>Agent \"x\" ended</summary>"))).toBe('Agent "x" ended [stopped]');
    expect(compactTaskNotification(wrap("<status>cancelled</status><summary>S</summary>"))).toBe("S [stopped]");
  });
  it("does not repeat a status the summary already names", () => {
    expect(compactTaskNotification(wrap("<status>failed</status><summary>Agent \"x\" failed: boom</summary>"))).toBe('Agent "x" failed: boom');
  });
  it("uses singular for 1 tool use", () => {
    expect(compactTaskNotification(wrap("<summary>S</summary><usage><tool_uses>1</tool_uses></usage>"))).toBe("S (1 tool use)");
  });
  it("omits missing usage parts", () => {
    expect(compactTaskNotification(wrap("<summary>S</summary><usage><duration_ms>5</duration_ms></usage>"))).toBe("S (5 ms)");
    expect(compactTaskNotification(wrap("<summary>S</summary>"))).toBe("S");
    expect(compactTaskNotification(wrap("<summary>S</summary><usage></usage>"))).toBe("S");
  });
  it("falls back without a summary", () => {
    expect(compactTaskNotification(wrap("<status>failed</status>"))).toBe("Agent failed");
    expect(compactTaskNotification(wrap("<task-id>abc</task-id>"))).toBe("Agent abc notification");
    expect(compactTaskNotification(wrap(""))).toBe("Agent task notification");
  });
});

describe("splitTaskNotifications", () => {
  it("returns null without a complete block", () => {
    expect(splitTaskNotifications("hello")).toBeNull();
    expect(splitTaskNotifications("<task-notification><summary>S</summary>")).toBeNull();
  });
  it("keeps the raw block and surrounding text", () => {
    const segs = splitTaskNotifications(`before\n${EXAMPLE}\nafter`)!;
    expect(segs.map((s) => s.kind)).toEqual(["text", "notification", "text"]);
    expect(segs[1]).toMatchObject({ raw: EXAMPLE });
  });
  it("handles several blocks and drops blank gaps", () => {
    const segs = splitTaskNotifications(`${wrap("<summary>A</summary>")}\n\n${wrap("<summary>B</summary>")}`)!;
    expect(segs).toHaveLength(2);
    expect(segs.map((s) => (s.kind === "notification" ? s.line : ""))).toEqual(["A", "B"]);
  });
});
