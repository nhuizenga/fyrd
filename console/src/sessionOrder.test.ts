import { describe, expect, it } from "vitest";
import { personaLabel, personaOf } from "./sessionOrder";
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
