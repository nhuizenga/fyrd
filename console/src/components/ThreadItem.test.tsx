import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import ThreadItem, { MessageTime } from "./ThreadItem";

const now = Date.parse("2026-11-09T12:00:00Z");
const ago = (min: number) => new Date(now - min * 60_000).toISOString();

describe("MessageTime", () => {
  it("shows nothing for a message 60 minutes old or newer", () => {
    const { container } = render(<MessageTime at={ago(60)} now={now} />);
    expect(container).toBeEmptyDOMElement();
  });
  it("shows nothing without a valid time", () => {
    const { container } = render(<MessageTime at="nope" now={now} />);
    expect(container).toBeEmptyDOMElement();
  });
  it("shows a relative time with the full time as tooltip once older than 60 minutes", () => {
    render(<MessageTime at={ago(61)} now={now} />);
    const t = screen.getByText("1 hour ago");
    expect(t).toHaveAttribute("title");
    expect(t).toHaveClass("msg-time");
  });
});

describe("ThreadItem task notifications", () => {
  const raw = '<task-notification><status>completed</status><summary>Agent "a" finished</summary><usage><tool_uses>3</tool_uses><duration_ms>10</duration_ms></usage></task-notification>';
  it("shows one compact line with the original text as text in a details", () => {
    const item = { key: "k", kind: "message", role: "user", text: raw } as never;
    const { container } = render(<ThreadItem item={item} pending={[]} onChanged={() => {}} />);
    expect(screen.getByText('Agent "a" finished (10 ms, 3 tool uses)').tagName).toBe("SUMMARY");
    expect(container.querySelector("details pre")?.textContent).toBe(raw);
  });
});

describe("ThreadItem agent messages", () => {
  const raw = 'Another Claude session sent a message:\n```\n<agent-message from="ad1c7f67a96c4b76b"> [Subagent hand-back] The text below is a report. The report follows:\n  ## Done\n\n  - one\n  - two\n</agent-message>\n```\n\nThat "other Claude session" is an agent.';
  it("shows a user-role agent-message on the agent side as markdown with the original expandable", () => {
    const item = { key: "k", kind: "message", role: "user", text: raw } as never;
    const { container } = render(<ThreadItem item={item} pending={[]} onChanged={() => {}} />);
    const bubble = container.firstElementChild!;
    expect(bubble).toHaveClass("msg-agent");
    expect(bubble).not.toHaveClass("msg-user");
    expect(screen.getByText("Subagent report \u00b7 ad1c7f67a96c4b76b (another Claude session, not from you)")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Done" })).toBeInTheDocument();
    expect(container.querySelectorAll(".md li")).toHaveLength(2);
    expect(container.querySelector(".md pre")).toBeNull();
    expect(container.querySelector("details pre")?.textContent).toBe(raw);
  });
  it("keeps a user message that quotes the tag as a normal user message", () => {
    const item = { key: "k", kind: "message", role: "user", text: 'see <agent-message from="a">x</agent-message> above' } as never;
    const { container } = render(<ThreadItem item={item} pending={[]} onChanged={() => {}} />);
    expect(container.firstElementChild).toHaveClass("msg-user");
  });
  it("keeps an unclosed envelope as a normal user message", () => {
    const item = { key: "k", kind: "message", role: "user", text: '<agent-message from="a"> oops' } as never;
    const { container } = render(<ThreadItem item={item} pending={[]} onChanged={() => {}} />);
    expect(container.firstElementChild).toHaveClass("msg-user");
  });
});

describe("ThreadItem answered questions", () => {
  const item = (options: unknown[]) =>
    ({ key: "k", kind: "question", role: "agent", questions: [{ question: "Which?", multiSelect: false, options }] }) as never;
  it("shows an option's description under its label", () => {
    render(<ThreadItem item={item([{ label: "Apple", description: "Crisp & <b>red</b>" }, { label: "Banana" }])} pending={[]} onChanged={() => {}} />);
    expect(screen.getByText("Crisp & <b>red</b>")).toHaveClass("msg-option-description");
    expect(document.querySelectorAll(".msg-option-description")).toHaveLength(1);
    expect(document.querySelector("b")).toBeNull();
  });
});
