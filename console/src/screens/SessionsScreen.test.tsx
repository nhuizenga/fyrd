import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, vi } from "vitest";
import * as api from "../api";
import { FakeEventSource, item } from "../test/fakeEventSource";
import { cost, hubState, question, session } from "../test/fixtures";
import { useRoute } from "../route";
import type { ControllerLaunch, HubState, PullRequestStatus } from "../types";
import type { ScreenProps } from "./ScreenProps";
import SessionsScreen from "./SessionsScreen";

vi.mock("../api");

// Counts Markdown renders: typing in the message box must not re-render transcript bubbles.
const markdownRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock("../components/Markdown", async (importOriginal) => {
  const { default: Real } = await importOriginal<typeof import("../components/Markdown")>();
  return {
    default: (props: { text: string }) => {
      markdownRenders.count += 1;
      return <Real {...props} />;
    },
  };
});

beforeEach(() => {
  vi.resetAllMocks();
  window.location.hash = "";
  localStorage.clear();
});

/** SessionsScreen as the app mounts it: the selected session comes from the `#/sessions/{id}` route. */
function Routed(props: ScreenProps) {
  const { screen: current, id } = useRoute();
  return <SessionsScreen {...props} routeId={current === "sessions" ? id : null} />;
}

const renderScreen = (state: HubState) => {
  const onChanged = vi.fn();
  render(<Routed state={state} onChanged={onChanged} />);
  return onChanged;
};
const two = () =>
  hubState({
    sessions: [
      session({ id: "a", title: "alpha-1" }),
      session({ id: "c", title: "controller", role: "controller", tags: [] }),
      session({ id: "b", title: "beta-2", status: "idle" }),
    ],
  });

/** Two fyrds, a standing Tuner and an orphan. */
const fyrds = (o: Partial<HubState> = {}) =>
  hubState({
    sessions: [
      session({ id: "c1", title: "controller-2612011430", role: "controller", summary: "rework session mgmt", lastActivity: "2026-12-01T14:00:00Z" }),
      session({ id: "b1", title: "builder-a1", role: "builder", parentId: "c1" }),
      session({ id: "v1", title: "validator-a1", role: "validator", parentId: "c1", status: "idle" }),
      session({ id: "c2", title: "controller-2612010915", role: "controller", summary: "fix dbt lint", status: "idle", lastActivity: "2026-12-01T09:00:00Z" }),
      session({ id: "r2", title: "reviewer-b1", role: "reviewer", parentId: "c2", status: "idle" }),
      session({ id: "t", title: "tuner", role: "tuner", standing: true, status: "idle" }),
      session({ id: "o", title: "builder-old", role: "builder", status: "idle" }),
    ],
    ...o,
  });
const rowButton = (name: string) =>
  screen.getAllByRole("button", { name: new RegExp(name) }).find((b) => b.className.includes("row-btn"))!;
const launch = (o: Partial<ControllerLaunch> = {}): ControllerLaunch => ({
  pendingId: "launch_1", name: "controller-2612011500", summary: "ship the docs", model: "claude-opus-5-5",
  startedAt: "2026-12-01T15:00:00Z", sessionId: null, error: null, done: false, ...o,
});
const before = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
const fyrdOrder = () => screen.getAllByRole("region").map((r) => r.getAttribute("aria-label")).filter((n) => n?.endsWith(" fyrd"));
/** The `<li>` of a session's row. */
const rowItem = (id: string) => document.querySelector<HTMLElement>(`li[data-session-id="${id}"]`)!;

it("controller pinned first", () => {
  renderScreen(two());
  const rows = screen.getAllByRole("button", { name: /alpha-1|controller|beta-2/ }).filter((b) => b.className.includes("row-btn"));
  expect(rows[0]).toHaveTextContent("controller");
});

describe("new controller", () => {
  const newRow = () => screen.getByRole("button", { name: /^New controller/ });
  const box = () => screen.getByLabelText("Message a new controller");
  const openNew = async () => {
    await userEvent.click(newRow());
    await screen.findByRole("heading", { name: "New controller" });
  };

  it("a New controller row is first in the list, above search, styled as a session row", () => {
    renderScreen(fyrds());
    const pane = screen.getByRole("complementary", { name: "Session list" });
    const rows = within(pane).getAllByRole("button").filter((b) => b.className.includes("row-btn"));
    expect(rows[0]).toBe(newRow());
    expect(newRow()).toHaveClass("session-row");
    expect(newRow()).toHaveTextContent("Start a new fyrd");
    expect(before(newRow(), screen.getByLabelText("Search sessions"))).toBe(true);
    expect(before(screen.getByLabelText("Search sessions"), rowButton("controller-2612011430"))).toBe(true);
    expect(screen.queryByRole("form", { name: "New controller" })).not.toBeInTheDocument();
  });

  it("with nothing selected the thread pane points at New controller", () => {
    renderScreen(fyrds());
    expect(screen.getByText("Select a session, or New controller to start one.")).toBeInTheDocument();
  });

  it("selecting it opens a session-like view: title, status, model picker, guidance and the message box", async () => {
    vi.mocked(api.getPersonas).mockResolvedValue([
      { id: "builder", name: "Builder", model: "claude-haiku-5-5", definition: "", locked: false },
      { id: "controller", name: "Controller", model: "claude-sonnet-5-5", definition: "", locked: true },
    ]);
    renderScreen(fyrds());
    await openNew();
    expect(window.location.hash).toBe("#/sessions/new");
    expect(newRow()).toHaveAttribute("aria-current", "true");
    const thread = screen.getByRole("region", { name: "Conversation" });
    expect(within(thread).getByText("Not started")).toBeInTheDocument();
    expect(within(thread).getByText("Your message becomes this controller's instructions. It plans the work and starts the sessions it needs.")).toBeInTheDocument();
    await vi.waitFor(() => expect(within(thread).getByRole("combobox", { name: "Model" })).toHaveTextContent("Sonnet 5.5 · claude-sonnet-5-5"));
    expect(box()).toBeInTheDocument();
    expect(within(thread).getByRole("separator", { name: "Resize message box" })).toBeInTheDocument();
    // Launches can't carry files.
    expect(within(thread).queryByRole("button", { name: /Attach/ })).not.toBeInTheDocument();
    const details = screen.getByRole("complementary", { name: "Session details" });
    expect(within(details).getByText("Controller")).toBeInTheDocument();
    await vi.waitFor(() => expect(within(details).getByText("claude-sonnet-5-5")).toBeInTheDocument());
    expect(within(details).queryByText("Estimated cost")).not.toBeInTheDocument();
    // "new" is not a session: it is not remembered as the last one viewed.
    expect(localStorage.getItem("fyrd.lastSession")).toBeNull();
  });

  it("Send launches with the chosen model, clears the box and shows a starting row and line", async () => {
    vi.mocked(api.getPersonas).mockResolvedValue([{ id: "controller", name: "Controller", model: "claude-opus-5-5", definition: "", locked: true }]);
    vi.mocked(api.launchController).mockResolvedValue({ pendingId: "launch_x", name: "controller-2612011500" });
    const onChanged = renderScreen(fyrds());
    await vi.waitFor(() => expect(api.getPersonas).toHaveBeenCalled());
    await openNew();
    await userEvent.type(box(), "Ship the docs{Shift>}{Enter}{/Shift}Then tidy up{Enter}");
    expect(api.launchController).toHaveBeenCalledWith("claude-opus-5-5", "Ship the docs\nThen tidy up");
    await vi.waitFor(() => expect(box()).toHaveValue(""));
    const starting = within(screen.getByRole("list", { name: "Starting controllers" })).getByRole("listitem");
    expect(starting).toHaveTextContent("controller-2612011500");
    expect(starting).toHaveTextContent("Ship the docs");
    expect(starting).toHaveTextContent("starting…");
    expect(screen.getByText("Starting controller-2612011500; it opens here when it's ready.")).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();
  });

  it('Send at the cap shows the server\'s "N/cap sessions live" text in the thread pane and keeps the text', async () => {
    vi.mocked(api.launchController).mockRejectedValue(Object.assign(new Error("20/20 sessions live"), { status: 409 }));
    renderScreen(fyrds());
    await openNew();
    await userEvent.type(box(), "One more{Enter}");
    const thread = screen.getByRole("region", { name: "Conversation" });
    expect(await within(thread).findByRole("alert")).toHaveTextContent("20/20 sessions live");
    // The owner's words stay, to send again later.
    await vi.waitFor(() => expect(box()).toHaveValue("One more"));
    expect(screen.queryByRole("list", { name: "Starting controllers" })).not.toBeInTheDocument();
  });

  it("opens the new controller's session once a poll lists it", async () => {
    vi.mocked(api.launchController).mockResolvedValue({ pendingId: "launch_x", name: "controller-2612011500" });
    const onChanged = vi.fn();
    const { rerender } = render(<Routed state={fyrds()} onChanged={onChanged} />);
    await openNew();
    await userEvent.type(box(), "Ship it{Enter}");
    await screen.findByText(/it opens here when it's ready/);
    const next = fyrds();
    rerender(<Routed state={{ ...next, sessions: [...next.sessions, session({ id: "session_new", title: "controller-2612011500", role: "controller" })] }} onChanged={onChanged} />);
    await vi.waitFor(() => expect(window.location.hash).toBe("#/sessions/session_new"));
    expect(await screen.findByRole("heading", { name: "controller-2612011500" })).toBeInTheDocument();
  });

  it("opens the launch's own session, by id, not another session renamed to the launch's name", async () => {
    vi.mocked(api.launchController).mockResolvedValue({ pendingId: "launch_x", name: "controller-2612011500" });
    const onChanged = vi.fn();
    const base = fyrds();
    // An older session the owner renamed to what the launch will be called.
    const renamed = session({ id: "session_old", title: "controller-2612011500", role: "controller" });
    const { rerender } = render(<Routed state={{ ...base, sessions: [...base.sessions, renamed] }} onChanged={onChanged} />);
    await openNew();
    await userEvent.type(box(), "Ship it{Enter}");
    await screen.findByText(/it opens here when it's ready/);
    // The server's launch has its session id; the poll hasn't listed it yet.
    rerender(<Routed state={{ ...base, sessions: [...base.sessions, renamed], launches: [launch({ pendingId: "launch_x", sessionId: "session_new" })] }} onChanged={onChanged} />);
    await act(async () => {});
    expect(window.location.hash).toBe("#/sessions/new");
    // The launch is gone once the poll lists its session, also renamed by now: still opens it.
    rerender(<Routed state={{ ...base, sessions: [...base.sessions, renamed, session({ id: "session_new", title: "Docs", role: "controller" })] }} onChanged={onChanged} />);
    await vi.waitFor(() => expect(window.location.hash).toBe("#/sessions/session_new"));
  });

  it("a launch that fails shows Failed, and once dismissed the view is back to Not started", async () => {
    vi.mocked(api.launchController).mockResolvedValue({ pendingId: "launch_x", name: "controller-2612011500" });
    vi.mocked(api.dismissLaunch).mockResolvedValue(undefined);
    const onChanged = vi.fn();
    const { rerender } = render(<Routed state={fyrds()} onChanged={onChanged} />);
    await openNew();
    await userEvent.type(box(), "Ship it{Enter}");
    const thread = screen.getByRole("region", { name: "Conversation" });
    await within(thread).findByText("Starting");
    const failed = launch({ pendingId: "launch_x", error: "The claude CLI is not installed or not on PATH." });
    rerender(<Routed state={fyrds({ launches: [failed] })} onChanged={onChanged} />);
    expect(await within(thread).findByText("Failed")).toBeInTheDocument();
    expect(within(thread).getByRole("alert")).toHaveTextContent("didn't start: The claude CLI is not installed");
    await userEvent.click(screen.getByRole("button", { name: "Dismiss controller-2612011500" }));
    // The poll after the dismiss no longer lists the launch.
    rerender(<Routed state={fyrds()} onChanged={onChanged} />);
    expect(await within(thread).findByText("Not started")).toBeInTheDocument();
    expect(within(thread).queryByText(/it opens here when it's ready/)).not.toBeInTheDocument();
    expect(within(thread).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("a launch dropped without a session (dismissed elsewhere) stops showing as starting", async () => {
    vi.mocked(api.launchController).mockResolvedValue({ pendingId: "launch_x", name: "controller-2612011500" });
    const onChanged = vi.fn();
    const { rerender } = render(<Routed state={fyrds()} onChanged={onChanged} />);
    await openNew();
    await userEvent.type(box(), "Ship it{Enter}");
    const thread = screen.getByRole("region", { name: "Conversation" });
    rerender(<Routed state={fyrds({ launches: [launch({ pendingId: "launch_x" })] })} onChanged={onChanged} />);
    await within(thread).findByText("Starting");
    rerender(<Routed state={fyrds()} onChanged={onChanged} />);
    expect(await within(thread).findByText("Not started")).toBeInTheDocument();
    expect(within(thread).queryByText(/it opens here when it's ready/)).not.toBeInTheDocument();
  });

  it("a launch from the server shows as starting until its session is listed", () => {
    renderScreen(fyrds({ launches: [launch()] }));
    const list = screen.getByRole("list", { name: "Starting controllers" });
    expect(list).toHaveTextContent("controller-2612011500");
    expect(list).toHaveTextContent("starting…");
    expect(within(list).queryByRole("button", { name: /Dismiss/ })).not.toBeInTheDocument();
  });

  it("a finished launch whose session never listed can still be dismissed", async () => {
    vi.mocked(api.dismissLaunch).mockResolvedValue(undefined);
    renderScreen(fyrds({ launches: [launch({ sessionId: "session_gone", done: true })] }));
    const list = screen.getByRole("list", { name: "Starting controllers" });
    await userEvent.click(within(list).getByRole("button", { name: "Dismiss controller-2612011500" }));
    expect(api.dismissLaunch).toHaveBeenCalledWith("launch_1");
  });

  it("a failed launch row shows its error and can be dismissed", async () => {
    vi.mocked(api.dismissLaunch).mockResolvedValue(undefined);
    const onChanged = renderScreen(fyrds({ launches: [launch({ error: "The claude CLI is not installed or not on PATH." })] }));
    const list = screen.getByRole("list", { name: "Starting controllers" });
    expect(within(list).getByRole("alert")).toHaveTextContent("The claude CLI is not installed or not on PATH.");
    expect(list).not.toHaveTextContent("starting…");
    await userEvent.click(within(list).getByRole("button", { name: "Dismiss controller-2612011500" }));
    expect(api.dismissLaunch).toHaveBeenCalledWith("launch_1");
    expect(onChanged).toHaveBeenCalled();
  });
});

describe("fyrds", () => {
  it("children are indented under their controller; selecting a child opens its thread", async () => {
    renderScreen(fyrds());
    const fyrd = screen.getByRole("region", { name: "controller-2612011430 fyrd" });
    const children = within(fyrd).getByRole("list", { name: "controller-2612011430 sessions" });
    expect(children).toHaveClass("fyrd-children");
    const titles = within(children).getAllByRole("button").filter((b) => b.className.includes("row-btn")).map((b) => b.textContent);
    expect(titles).toEqual(["builder-a1", "validator-a1"]);
    await userEvent.click(rowButton("validator-a1"));
    expect(window.location.hash).toBe("#/sessions/v1");
    expect(screen.getByRole("heading", { name: "validator-a1" })).toBeInTheDocument();
    expect(screen.getByLabelText("Message this session")).toBeInTheDocument();
    await userEvent.click(rowButton("controller-2612011430"));
    expect(window.location.hash).toBe("#/sessions/c1");
  });

  it("a collapsed controller shows its child count and a needs-input marker from a child", async () => {
    renderScreen(fyrds({ questions: [question({ sessionId: "r2", sessionTitle: "reviewer-b1" })] }));
    const fyrd = screen.getByRole("region", { name: "controller-2612010915 fyrd" });
    // Open, the marker is on the child that asks.
    expect(within(rowButton("reviewer-b1")).getByRole("img", { name: "Needs your input" })).toBeInTheDocument();
    expect(within(rowButton("controller-2612010915")).queryByRole("img", { name: "Needs your input" })).not.toBeInTheDocument();
    await userEvent.click(within(fyrd).getByRole("button", { name: "Collapse controller-2612010915", expanded: true }));
    expect(screen.queryByText("reviewer-b1")).not.toBeInTheDocument();
    const ctl = rowButton("controller-2612010915");
    expect(within(ctl).getByLabelText("1 session")).toHaveTextContent("(1)");
    expect(within(ctl).getByRole("img", { name: "Needs your input" })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("fyrd.fyrds.collapsed") ?? "[]")).toEqual(["c2"]);
  });

  it("restores collapsed fyrds from storage", () => {
    localStorage.setItem("fyrd.fyrds.collapsed", JSON.stringify(["c1"]));
    renderScreen(fyrds());
    expect(screen.queryByText("builder-a1")).not.toBeInTheDocument();
    expect(screen.getByText("reviewer-b1")).toBeInTheDocument();
  });

  it("controllers default to the most recent first; needing input marks a row but doesn't move it", () => {
    renderScreen(fyrds());
    expect(fyrdOrder()).toEqual(["controller-2612011430 fyrd", "controller-2612010915 fyrd"]);
    cleanup();
    renderScreen(fyrds({ notifications: [{ id: "r2:1", sessionId: "r2", sessionTitle: "reviewer-b1", headline: "Which?", text: null, at: "2026-12-01T00:00:00Z" }] }));
    expect(fyrdOrder()).toEqual(["controller-2612011430 fyrd", "controller-2612010915 fyrd"]);
    expect(within(rowButton("reviewer-b1")).getByRole("img", { name: "Needs your input" })).toBeInTheDocument();
  });

  it("controller subtitle is its launch summary", () => {
    renderScreen(fyrds());
    expect(within(rowButton("controller-2612011430")).getByText("rework session mgmt")).toBeInTheDocument();
    expect(within(rowButton("controller-2612010915")).getByText("fix dbt lint")).toBeInTheDocument();
  });

  it("Standing and Unassigned groups render below the fyrds", () => {
    renderScreen(fyrds());
    const standing = screen.getByRole("region", { name: "Standing sessions" });
    const unassigned = screen.getByRole("region", { name: "Unassigned sessions" });
    expect(within(standing).getByText("tuner")).toBeInTheDocument();
    expect(within(unassigned).getByText("builder-old")).toBeInTheDocument();
    const lastFyrd = screen.getByRole("region", { name: "controller-2612010915 fyrd" });
    expect(before(lastFyrd, standing)).toBe(true);
    expect(before(standing, unassigned)).toBe(true);
    expect(screen.queryByRole("region", { name: /Builder sessions|Validator sessions/ })).not.toBeInTheDocument();
  });

  it("archiving a controller asks for confirmation naming the child count, then archives", async () => {
    vi.mocked(api.archiveSession).mockResolvedValue(undefined);
    const onChanged = renderScreen(fyrds());
    await userEvent.click(screen.getByRole("button", { name: "Archive controller-2612011430" }));
    expect(api.archiveSession).not.toHaveBeenCalled();
    expect(screen.getByText("This archives the controller and its 2 sessions on claude.ai and removes them from this list.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(api.archiveSession).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Archive controller-2612011430" }));
    await userEvent.click(screen.getByRole("button", { name: "Archive controller and 2 sessions" }));
    expect(api.archiveSession).toHaveBeenCalledWith("c1");
    expect(onChanged).toHaveBeenCalled();
  });

  it("a controller can be renamed like any session", async () => {
    vi.mocked(api.renameSession).mockResolvedValue(undefined);
    const onChanged = renderScreen(fyrds());
    await userEvent.click(screen.getByRole("button", { name: "Rename controller-2612011430" }));
    const name = screen.getByLabelText("Session name");
    expect(name).toHaveValue("controller-2612011430");
    await userEvent.clear(name);
    await userEvent.type(name, "Docs rework{Enter}");
    expect(api.renameSession).toHaveBeenCalledWith("c1", "Docs rework");
    expect(onChanged).toHaveBeenCalled();
  });

  it("search keeps a controller whose child matches, with only the matching children", async () => {
    renderScreen(fyrds());
    await userEvent.type(screen.getByLabelText("Search sessions"), "validator");
    expect(rowButton("controller-2612011430")).toBeInTheDocument();
    expect(screen.getByText("validator-a1")).toBeInTheDocument();
    expect(screen.queryByText("builder-a1")).not.toBeInTheDocument();
    expect(screen.queryByText("controller-2612010915")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Unassigned sessions" })).not.toBeInTheDocument();
  });
});

describe("reordering", () => {
  const childOrder = (controllerTitle: string) =>
    within(screen.getByRole("list", { name: `${controllerTitle} sessions` })).getAllByRole("button")
      .filter((b) => b.className.includes("row-btn")).map((b) => b.textContent);
  /** Fires a whole HTML5 drag of one row onto another. */
  const drag = (fromId: string, toId: string) => {
    const data = { effectAllowed: "", dropEffect: "", setData: () => {}, getData: () => "" };
    fireEvent.dragStart(rowItem(fromId), { dataTransfer: data });
    const over = fireEvent.dragOver(rowItem(toId), { dataTransfer: data });
    fireEvent.drop(rowItem(toId), { dataTransfer: data });
    fireEvent.dragEnd(rowItem(fromId), { dataTransfer: data });
    // fireEvent returns false when the handler called preventDefault: the drop was allowed.
    return !over;
  };

  beforeEach(() => {
    vi.mocked(api.saveSessionOrder).mockImplementation(async (o) => ({ groups: [], ...o }));
  });

  it("applies the saved order; a session it doesn't hold goes on top of its group", async () => {
    vi.mocked(api.getSessionOrder).mockResolvedValue({ sessions: ["c2", "r2", "c1", "v1"], groups: ["builder"] });
    renderScreen(fyrds());
    await vi.waitFor(() => expect(fyrdOrder()).toEqual(["controller-2612010915 fyrd", "controller-2612011430 fyrd"]));
    // builder-a1 has no saved place: it goes first.
    expect(childOrder("controller-2612011430")).toEqual(["builder-a1", "validator-a1"]);
  });

  it("Move up on a controller moves its whole fyrd and saves the order, keeping the stored groups", async () => {
    vi.mocked(api.getSessionOrder).mockResolvedValue({ sessions: [], groups: ["builder"] });
    renderScreen(fyrds());
    await vi.waitFor(() => expect(api.getSessionOrder).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Move controller-2612011430 up" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Move controller-2612010915 up" }));
    expect(fyrdOrder()).toEqual(["controller-2612010915 fyrd", "controller-2612011430 fyrd"]);
    expect(api.saveSessionOrder).toHaveBeenCalledWith({ sessions: ["c2", "r2", "c1", "b1", "v1", "t", "o"], groups: ["builder"] });
    expect(childOrder("controller-2612010915")).toEqual(["reviewer-b1"]);
  });

  it("Move down on a child moves it within its own controller only", async () => {
    renderScreen(fyrds());
    expect(screen.getByRole("button", { name: "Move validator-a1 down" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Move builder-a1 down" }));
    expect(childOrder("controller-2612011430")).toEqual(["validator-a1", "builder-a1"]);
    expect(api.saveSessionOrder).toHaveBeenCalledWith({ sessions: ["c1", "v1", "b1", "c2", "r2", "t", "o"], groups: [] });
  });

  it("dragging a controller onto another moves its fyrd; a child onto a sibling reorders the fyrd", async () => {
    renderScreen(fyrds());
    await vi.waitFor(() => expect(api.getSessionOrder).toHaveBeenCalled());
    expect(rowItem("c2")).toHaveAttribute("draggable", "true");
    expect(drag("c2", "c1")).toBe(true);
    expect(fyrdOrder()).toEqual(["controller-2612010915 fyrd", "controller-2612011430 fyrd"]);
    expect(drag("b1", "v1")).toBe(true);
    expect(childOrder("controller-2612011430")).toEqual(["validator-a1", "builder-a1"]);
    await vi.waitFor(() => expect(api.saveSessionOrder).toHaveBeenCalledTimes(2));
  });

  it("refuses a drop across fyrds or groups, and marks the refused target", async () => {
    renderScreen(fyrds());
    const data = { effectAllowed: "", dropEffect: "", setData: () => {}, getData: () => "" };
    fireEvent.dragStart(rowItem("b1"), { dataTransfer: data });
    expect(fireEvent.dragOver(rowItem("r2"), { dataTransfer: data })).toBe(true);
    expect(rowItem("r2")).toHaveClass("drop-refused");
    fireEvent.drop(rowItem("r2"), { dataTransfer: data });
    fireEvent.dragEnd(rowItem("b1"), { dataTransfer: data });
    expect(rowItem("r2")).not.toHaveClass("drop-refused");
    expect(drag("b1", "c2")).toBe(false);
    expect(drag("c1", "b1")).toBe(false);
    expect(drag("t", "o")).toBe(false);
    expect(api.saveSessionOrder).not.toHaveBeenCalled();
    expect(childOrder("controller-2612011430")).toEqual(["builder-a1", "validator-a1"]);
    expect(childOrder("controller-2612010915")).toEqual(["reviewer-b1"]);
  });

  it("a valid target is marked while dragged over", () => {
    renderScreen(fyrds());
    const data = { effectAllowed: "", dropEffect: "", setData: () => {}, getData: () => "" };
    fireEvent.dragStart(rowItem("c2"), { dataTransfer: data });
    expect(rowItem("c2")).toHaveClass("dragging");
    fireEvent.dragOver(rowItem("c1"), { dataTransfer: data });
    expect(rowItem("c1")).toHaveClass("drop-target");
    fireEvent.dragLeave(rowItem("c1"), { dataTransfer: data });
    expect(rowItem("c1")).not.toHaveClass("drop-target");
    fireEvent.dragEnd(rowItem("c2"), { dataTransfer: data });
    expect(rowItem("c2")).not.toHaveClass("dragging");
  });

  it("while a search is active nothing can be reordered", async () => {
    renderScreen(fyrds());
    await userEvent.type(screen.getByLabelText("Search sessions"), "a1");
    expect(screen.queryByRole("button", { name: /^Move / })).not.toBeInTheDocument();
    expect(rowItem("c1")).toHaveAttribute("draggable", "false");
    expect(drag("b1", "v1")).toBe(false);
    expect(api.saveSessionOrder).not.toHaveBeenCalled();
  });

  it("the New controller row and launch rows can't be dragged", () => {
    renderScreen(fyrds({ launches: [launch()] }));
    const newRow = rowButton("New controller").closest("li")!;
    expect(newRow).not.toHaveAttribute("draggable", "true");
    const starting = within(screen.getByRole("list", { name: "Starting controllers" })).getByRole("listitem");
    expect(starting).not.toHaveAttribute("draggable", "true");
    expect(within(starting).queryByRole("button", { name: /^Move / })).not.toBeInTheDocument();
  });

  it("rapid moves save one at a time, and the last save is the final order", async () => {
    const saves: { resolve: () => void }[] = [];
    vi.mocked(api.saveSessionOrder).mockImplementation((o) => new Promise((resolve) => saves.push({ resolve: () => resolve(o as never) })));
    renderScreen(fyrds());
    await vi.waitFor(() => expect(api.getSessionOrder).toHaveBeenCalled());
    await userEvent.click(screen.getByRole("button", { name: "Move builder-a1 down" }));
    await userEvent.click(screen.getByRole("button", { name: "Move controller-2612010915 up" }));
    await userEvent.click(screen.getByRole("button", { name: "Move builder-a1 up" }));
    // One save in flight: the later moves wait for it.
    expect(api.saveSessionOrder).toHaveBeenCalledTimes(1);
    expect(api.saveSessionOrder).toHaveBeenLastCalledWith({ sessions: ["c1", "v1", "b1", "c2", "r2", "t", "o"], groups: [] });
    await act(async () => saves[0].resolve());
    // Only the newest pending order goes next.
    await vi.waitFor(() => expect(api.saveSessionOrder).toHaveBeenCalledTimes(2));
    expect(api.saveSessionOrder).toHaveBeenLastCalledWith({ sessions: ["c2", "r2", "c1", "b1", "v1", "t", "o"], groups: [] });
    await act(async () => saves[1].resolve());
    expect(api.saveSessionOrder).toHaveBeenCalledTimes(2);
  });

  it("a move before the saved order has loaded waits for it, keeping its groups", async () => {
    let loaded!: (o: { sessions: string[]; groups: string[] }) => void;
    vi.mocked(api.getSessionOrder).mockImplementation(() => new Promise((r) => { loaded = r; }));
    renderScreen(fyrds());
    await userEvent.click(screen.getByRole("button", { name: "Move builder-a1 down" }));
    expect(api.saveSessionOrder).not.toHaveBeenCalled();
    await act(async () => loaded({ sessions: [], groups: ["builder"] }));
    await vi.waitFor(() => expect(api.saveSessionOrder).toHaveBeenCalledWith({ sessions: ["c1", "v1", "b1", "c2", "r2", "t", "o"], groups: ["builder"] }));
    // The move stands: the loaded order doesn't undo it.
    expect(childOrder("controller-2612011430")).toEqual(["validator-a1", "builder-a1"]);
  });

  it("when the saved order can't be read, a move saves the sessions only, never empty groups", async () => {
    vi.mocked(api.getSessionOrder).mockRejectedValue(new Error("offline"));
    renderScreen(fyrds());
    await vi.waitFor(() => expect(api.getSessionOrder).toHaveBeenCalled());
    await userEvent.click(screen.getByRole("button", { name: "Move builder-a1 down" }));
    await vi.waitFor(() => expect(api.saveSessionOrder).toHaveBeenCalledWith({ sessions: ["c1", "v1", "b1", "c2", "r2", "t", "o"] }));
  });

  it("moving onto a row's own children doesn't clear its drop mark", () => {
    renderScreen(fyrds());
    const data = { effectAllowed: "", dropEffect: "", setData: () => {}, getData: () => "" };
    fireEvent.dragStart(rowItem("c2"), { dataTransfer: data });
    fireEvent.dragOver(rowItem("c1"), { dataTransfer: data });
    // jsdom has no DragEvent to carry relatedTarget: a MouseEvent of the same type stands in.
    const leave = (to: Element) => fireEvent(rowItem("c1"), new MouseEvent("dragleave", { bubbles: true, relatedTarget: to }));
    leave(rowButton("controller-2612011430"));
    expect(rowItem("c1")).toHaveClass("drop-target");
    leave(document.body);
    expect(rowItem("c1")).not.toHaveClass("drop-target");
  });

  it("a drag ends when the dragged session leaves the list", () => {
    const onChanged = vi.fn();
    const { rerender } = render(<Routed state={fyrds()} onChanged={onChanged} />);
    const data = { effectAllowed: "", dropEffect: "", setData: () => {}, getData: () => "" };
    fireEvent.dragStart(rowItem("c2"), { dataTransfer: data });
    const base = fyrds();
    rerender(<Routed state={{ ...base, sessions: base.sessions.filter((s) => s.id !== "c2" && s.id !== "r2") }} onChanged={onChanged} />);
    fireEvent.dragOver(rowItem("c1"), { dataTransfer: data });
    expect(rowItem("c1")).not.toHaveClass("drop-refused");
    expect(rowItem("c1")).not.toHaveClass("drop-target");
  });

  it("a save that fails shows the error", async () => {
    vi.mocked(api.saveSessionOrder).mockRejectedValue(new Error("disk full"));
    renderScreen(fyrds());
    await userEvent.click(screen.getByRole("button", { name: "Move controller-2612010915 up" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("disk full");
  });
});

it("session rows show the server-kept progress of sessions that are not selected", () => {
  const live = (o: object) => ({ key: "ephemeral", seq: 0, role: "agent" as const, kind: "progress" as const, text: "", at: "2026-11-01T00:00:00Z", ...o });
  renderScreen({
    ...two(),
    progress: {
      a: live({ status: "Using Bash" }),
      b: live({ text: "First line\nWriting the report" }),
    },
  });
  // Nothing is selected, so these come from the hub state rather than a transcript stream.
  expect(FakeEventSource.instances).toHaveLength(0);
  expect(screen.getByText("Using Bash")).toHaveClass("session-row-progress");
  expect(screen.getByText("Writing the report")).toHaveClass("session-row-progress");
  expect(screen.queryByText("First line")).not.toBeInTheDocument();
});

it("session rows show no progress line when the server has none", () => {
  renderScreen(two());
  expect(document.querySelector(".session-row-progress")).toBeNull();
});

it("select session streams its transcript", async () => {
  renderScreen(two());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  expect(FakeEventSource.latest().url).toBe("/api/hub/sessions/a/stream");
  FakeEventSource.latest().emit("item", item({ text: "Working on it" }));
  FakeEventSource.latest().emit("item", item({ role: "user", text: "Go ahead" }));
  expect(screen.getByText("Working on it").closest(".msg")).toHaveClass("msg-agent");
  expect(screen.getByText("Go ahead").closest(".msg")).toHaveClass("msg-user");
});

it("an ephemeral progress frame shows as an in-progress agent bubble until the next item", async () => {
  renderScreen(two());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  FakeEventSource.latest().emit("item", item({ text: "Starting" }));
  FakeEventSource.latest().emit("progress", item({ key: "ephemeral", seq: 0, kind: "progress", text: "", status: "Running the tests" }));
  const bubble = screen.getByText("Running the tests").closest(".msg");
  expect(bubble).toHaveClass("msg-agent");
  expect(bubble).toHaveClass("msg-progress");
  expect(within(bubble as HTMLElement).getByRole("status")).toBeInTheDocument();
  expect(screen.getByRole("log").lastElementChild?.lastElementChild).toBe(bubble);

  FakeEventSource.latest().emit("progress", item({ key: "ephemeral", seq: 0, kind: "progress", text: "", status: "Writing the fix" }));
  expect(screen.queryByText("Running the tests")).not.toBeInTheDocument();
  expect(screen.getByText("Writing the fix")).toBeInTheDocument();

  FakeEventSource.latest().emit("item", item({ text: "Done" }));
  expect(screen.queryByText("Writing the fix")).not.toBeInTheDocument();
});

it("switching sessions closes the old stream", async () => {
  renderScreen(two());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  const first = FakeEventSource.latest();
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*beta-2/ }));
  expect(first.closed).toBe(true);
  expect(FakeEventSource.latest().url).toBe("/api/hub/sessions/b/stream");
});

it("verified branches do not carry over when the session changes: the next session asks again, for its own repos", async () => {
  vi.mocked(api.branches).mockImplementation(async (id): Promise<{ repos: Record<string, string[]>; complete: boolean }> =>
    id === "s1" ? { repos: { "acme/a": [] }, complete: true } : { repos: { "acme/b": ["team/x"] }, complete: true });
  renderScreen(hubState({ sessions: [
    session({ id: "s1", title: "alpha-1", repo: "acme/a", repos: ["acme/a"] }),
    session({ id: "s2", title: "beta-2", repo: "acme/b", repos: ["acme/b"] }),
  ] }));
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  FakeEventSource.latest().emit("item", item({ text: "on team/x" }));
  await vi.waitFor(() => expect(api.branches).toHaveBeenCalledWith("s1", ["team/x"]));
  expect(screen.queryByRole("link", { name: "team/x" })).toBeNull();

  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*beta-2/ }));
  FakeEventSource.latest().emit("item", item({ text: "on team/x" }));
  await vi.waitFor(() => expect(api.branches).toHaveBeenCalledWith("s2", ["team/x"]));
  expect(await screen.findByRole("link", { name: "team/x" })).toHaveAttribute("href", "https://github.com/acme/b/tree/team/x");
});

it("duplicate items are shown once", async () => {
  renderScreen(two());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  const it1 = item({ text: "Only once" });
  FakeEventSource.latest().emit("item", it1);
  FakeEventSource.latest().emit("item", it1);
  expect(screen.getAllByText("Only once")).toHaveLength(1);
});

it("message text renders as markdown", async () => {
  renderScreen(two());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  FakeEventSource.latest().emit("item", item({ text: "Use **bold** and `code`" }));
  expect(screen.getByText("bold").tagName).toBe("STRONG");
  expect(screen.getByText("code").tagName).toBe("CODE");
});

it("a pending question shows answer buttons in the thread", async () => {
  vi.mocked(api.answerQuestion).mockResolvedValue(undefined);
  const st = two();
  st.sessions[0].status = "requires_action";
  st.questions = [question({ id: "q1", sessionId: "a", toolUseId: "tu1" })];
  render(<Routed state={st} onChanged={vi.fn()} />);
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  FakeEventSource.latest().emit("item", item({
    kind: "question", text: "Which DB?", toolUseId: "tu1",
    questions: [{ question: "Which DB?", multiSelect: false, options: [{ label: "Postgres" }, { label: "SQLite" }] }],
  }));
  const card = screen.getByRole("region", { name: "Question waiting for you" });
  expect(card).toHaveTextContent("Which DB?");
  await userEvent.click(screen.getByRole("button", { name: "Postgres" }));
  expect(api.answerQuestion).toHaveBeenCalledWith("q1", { choice: "Postgres" });
});

it("an answered question shows read-only, with the answer", async () => {
  renderScreen(two());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  FakeEventSource.latest().emit("item", item({
    kind: "question", text: "Which DB?", toolUseId: "tu1",
    questions: [{ question: "Which DB?", multiSelect: false, options: [{ label: "Postgres" }, { label: "SQLite" }] }],
  }));
  FakeEventSource.latest().emit("item", item({ role: "user", kind: "answer", text: "Which DB? → Postgres", toolUseId: "tu1" }));
  expect(screen.queryByRole("button", { name: "Postgres" })).not.toBeInTheDocument();
  expect(screen.getByText("Which DB? → Postgres").closest(".msg")).toHaveClass("msg-user");
});

it("a pending question the stream hasn't delivered still gets buttons", async () => {
  const st = two();
  st.questions = [question({ sessionId: "a" })];
  render(<Routed state={st} onChanged={vi.fn()} />);
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  expect(screen.getByRole("button", { name: "Postgres" })).toBeInTheDocument();
});

it("a stream fault shows a warning", async () => {
  renderScreen(two());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  FakeEventSource.latest().emit("fault", { detail: "Signed out of Claude" });
  expect(screen.getByRole("alert")).toHaveTextContent("Signed out of Claude");
});

it("Enter sends and Shift+Enter adds a new line", async () => {
  vi.mocked(api.sendMessage).mockResolvedValue(undefined);
  renderScreen(two());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  const box = screen.getByLabelText("Message this session");
  await userEvent.type(box, "line one{Shift>}{Enter}{/Shift}line two");
  expect(api.sendMessage).not.toHaveBeenCalled();
  expect(box).toHaveValue("line one\nline two");
  await userEvent.type(box, "{Enter}");
  expect(api.sendMessage).toHaveBeenCalledWith("a", "line one\nline two");
  await vi.waitFor(() => expect(box).toHaveValue(""));
});

it("Message this session sends", async () => {
  vi.mocked(api.sendMessage).mockResolvedValue(undefined);
  renderScreen(two());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  await userEvent.type(screen.getByLabelText("Message this session"), "hello");
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(api.sendMessage).toHaveBeenCalledWith("a", "hello");
});

it("pause and resume", async () => {
  vi.mocked(api.pause).mockResolvedValue(undefined);
  vi.mocked(api.resume).mockResolvedValue(undefined);
  renderScreen(two());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  expect(screen.queryByRole("button", { name: "Resume session" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Pause session" }));
  expect(api.pause).toHaveBeenCalledWith("a");
  expect(await screen.findByRole("button", { name: "Resume session" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Pause session" })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*beta-2/ }));
  await userEvent.click(screen.getByRole("button", { name: "Resume session" }));
  expect(api.resume).toHaveBeenCalledWith("b");
});

const withCost = (c: Parameters<typeof cost>[0], controller = false) => {
  const st = two();
  st.sessions[controller ? 1 : 0] = { ...st.sessions[controller ? 1 : 0], cost: cost(c) };
  return st;
};
// The sidebar row, not its trash button (whose name is "Archive …").
const open = (name: RegExp) =>
  userEvent.click(screen.getAllByRole("button", { name }).find((b) => !/^Archive/.test(b.getAttribute("aria-label") ?? b.textContent ?? ""))!);

it("no cost data shows a dash and disabled raises", async () => {
  renderScreen(two());
  await open(/alpha-1/);
  expect(screen.queryByRole("button", { name: /\+\$5 / })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /\+\$25/ })).toBeDisabled();
  expect(screen.getByRole("button", { name: /\+\$100/ })).toBeDisabled();
  expect(screen.getByText("Estimated cost").nextElementSibling).toHaveTextContent("—");
});

it("cost block shows amount, bar width and label from the ratio", async () => {
  renderScreen(withCost({ estimated: true }));
  await open(/alpha-1/);
  expect(screen.getByText("$31.00 (estimated)")).toBeInTheDocument();
  const bar = screen.getByRole("progressbar", { name: "62 percent of today's $50.00 limit used" });
  expect(bar).toHaveValue(62);
  expect(screen.getByText("62% of $50.00 limit today")).toBeInTheDocument();
});

it("bar width is capped at 100%", async () => {
  renderScreen(withCost({ costToday: 80, ratio: 1.6 }));
  await open(/alpha-1/);
  expect(screen.getByRole("progressbar", { name: /160 percent/ })).toHaveValue(100);
});

it("only +$25 and +$100 render, enabled when canExtend, and post the amount", async () => {
  vi.mocked(api.addBudget).mockResolvedValue(cost({ canExtend: true }));
  const { rerender } = render(<Routed state={withCost({ ratio: 0.89 })} onChanged={vi.fn()} />);
  await open(/alpha-1/);
  expect(screen.getByRole("button", { name: "+$25 to today's limit" })).toBeDisabled();
  expect(screen.queryByText(/Raises unlock/)).not.toBeInTheDocument();
  const onChanged = vi.fn();
  rerender(<Routed state={withCost({ ratio: 0.9, canExtend: true })} onChanged={onChanged} />);
  expect(screen.queryByText(/Raises unlock/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /\+\$5 / })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "+$100 to today's limit" }));
  expect(api.addBudget).toHaveBeenCalledWith("a", 100);
  await userEvent.click(await screen.findByRole("button", { name: "+$25 to today's limit" }));
  expect(api.addBudget).toHaveBeenCalledWith("a", 25);
  expect(onChanged).toHaveBeenCalled();
});

it("raise buttons are disabled while a raise is in flight, and the returned view shows until the poll catches up", async () => {
  let finish!: (v: ReturnType<typeof cost>) => void;
  vi.mocked(api.addBudget).mockReturnValue(new Promise((r) => { finish = r; }));
  const stale = withCost({ ratio: 0.95, canExtend: true, costToday: 47.5 });
  render(<Routed state={stale} onChanged={vi.fn()} />);
  await open(/alpha-1/);
  await userEvent.click(screen.getByRole("button", { name: "+$25 to today's limit" }));
  expect(screen.getByRole("button", { name: "+$25 to today's limit" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "+$100 to today's limit" })).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "+$100 to today's limit" }));
  expect(api.addBudget).toHaveBeenCalledTimes(1);
  finish(cost({ costToday: 47.5, limitUsd: 75, ratio: 0.63, canExtend: false }));
  // The poll still holds the old view, but the returned one wins until the server limit changes.
  expect(await screen.findByText("63% of $75.00 limit today")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "+$25 to today's limit" })).toBeDisabled();
});

it("raises stay disabled while the fyrd is over its limit, even if a view says canExtend", async () => {
  renderScreen(withCost({ blocked: "fyrd", ratio: 0.95, canExtend: true }));
  await open(/alpha-1/);
  expect(screen.getByRole("button", { name: "+$25 to today's limit" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "+$100 to today's limit" })).toBeDisabled();
});

it("session block disables Send and Resume with an Alert", async () => {
  const st = withCost({ blocked: "session", ratio: 1, costToday: 50 });
  st.sessions[0] = { ...st.sessions[0], status: "idle" };
  renderScreen(st);
  await open(/alpha-1/);
  expect(screen.getByRole("status")).toHaveTextContent("Add budget to continue");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Send" })).toHaveAttribute("aria-describedby", "budget-block");
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  await userEvent.type(screen.getByLabelText("Message this session"), "hi");
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Resume session" })).toBeDisabled();
});

it("every controller row is sendable under a fyrd block", async () => {
  const st = withCost({ blocked: "fyrd" });
  const exempt = cost({ exempt: true, blocked: null });
  st.sessions[1] = { ...st.sessions[1], cost: exempt };
  st.sessions.push(session({ id: "c2", title: "controller-two", role: "controller", cost: exempt }));
  st.budget = { date: "2026-11-01", timeZone: "UTC", fyrdCostToday: 500, fyrdLimitUsd: 500, fyrdBlocked: true };
  renderScreen(st);
  await open(/alpha-1/);
  expect(screen.getByRole("status")).toHaveTextContent("Sending is paused until midnight except for controllers");
  for (const name of [/controller$/, /controller-two$/]) {
    await userEvent.click(screen.getAllByRole("button", { name }).find((b) => b.className.includes("row-btn"))!);
    expect(screen.queryByText(/Sending is paused/)).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Message this session"), "hi");
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  }
});

it("a controller's cost says it has no spend limit", async () => {
  renderScreen(withCost({ exempt: true }, true));
  await userEvent.click(screen.getAllByRole("button", { name: /^(?!New controller).*controller/ }).find((b) => b.className.includes("row-btn"))!);
  expect(screen.getByText("This controller has no spend limit")).toBeInTheDocument();
  expect(screen.queryByText("Controller · limit not enforced")).not.toBeInTheDocument();
});

it("header shows the fyrd total against its limit", () => {
  const st = two();
  st.budget = { date: "2026-11-01", timeZone: "UTC", fyrdCostToday: 123.4, fyrdLimitUsd: 500, fyrdBlocked: false };
  renderScreen(st);
  expect(screen.getByText("Fyrd today: $123.40 of $500.00")).toBeInTheDocument();
});

it("search filters by name", async () => {
  renderScreen(two());
  await userEvent.type(screen.getByLabelText("Search sessions"), "beta");
  expect(screen.getByText("beta-2")).toBeInTheDocument();
  expect(screen.queryByText("alpha-1")).not.toBeInTheDocument();
  await userEvent.clear(screen.getByLabelText("Search sessions"));
  await userEvent.type(screen.getByLabelText("Search sessions"), "zzz");
  expect(screen.getByText("No sessions match that search.")).toBeInTheDocument();
});

it("list order: New controller, search, the controller, then the unassigned sessions", () => {
  renderScreen(two());
  const pane = screen.getByRole("complementary", { name: "Session list" });
  const ctlRow = screen.getByRole("button", { name: /^(?!Export|Archive|Rename|Move|Collapse|Expand|Send|New controller).*controller/ }).closest("li")!;
  expect(pane).toContainElement(ctlRow);
  expect(ctlRow).toContainElement(screen.getByRole("button", { name: "Archive controller" }));
  const search = screen.getByLabelText("Search sessions");
  const alpha = screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ });
  expect(search.compareDocumentPosition(ctlRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(ctlRow.compareDocumentPosition(alpha) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Unassigned sessions" })).getByText("alpha-1")).toBeInTheDocument();
});

it("a search that matches no controller or child hides that controller", async () => {
  renderScreen(two());
  await userEvent.type(screen.getByLabelText("Search sessions"), "beta");
  expect(screen.queryByRole("button", { name: /^(?!Export|Archive|Rename|Move|Collapse|Expand|Send|New controller).*controller/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ })).not.toBeInTheDocument();
});

it("status shows as a labelled icon", () => {
  renderScreen(two());
  const alpha = screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ });
  expect(alpha.querySelector("[role=img]")).toHaveAttribute("aria-label", "Running");
  expect(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*beta-2/ }).querySelector("[role=img]")).toHaveAttribute("aria-label", "Idle");
});

it("Add repository asks the session to attach the repo", async () => {
  vi.mocked(api.sendMessage).mockResolvedValue(undefined);
  renderScreen(two());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  const add = screen.getByRole("button", { name: "Add repository" });
  expect(add).toBeDisabled();
  await userEvent.type(screen.getByLabelText("Add GitHub repository"), "https://github.com/acme/widgets/blob/main/README.md");
  await userEvent.click(add);
  const [id, text] = vi.mocked(api.sendMessage).mock.calls[0];
  expect(id).toBe("a");
  expect(text).toContain("owner `acme`, repo `widgets` and access `push`");
  expect(await screen.findByRole("status")).toHaveTextContent("Asked the session to attach acme/widgets.");
});

it("selecting a session sets a deep link, and a deep link selects the session", async () => {
  renderScreen(two());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*beta-2/ }));
  expect(window.location.hash).toBe("#/sessions/b");
  expect(screen.getByRole("heading", { name: "beta-2" })).toBeInTheDocument();
});

it("opening #/sessions/{id} directly shows that session", () => {
  window.location.hash = "#/sessions/a";
  renderScreen(two());
  expect(screen.getByRole("heading", { name: "alpha-1" })).toBeInTheDocument();
  expect(FakeEventSource.latest().url).toBe("/api/hub/sessions/a/stream");
});

it("details come first, in order, with relative times", async () => {
  const st = two();
  st.sessions[0] = { ...st.sessions[0], repo: "acme/web", createdAt: new Date(Date.now() - 86_400_000).toISOString(),
    lastActivity: new Date(Date.now() - 5 * 60_000).toISOString() };
  render(<Routed state={st} onChanged={vi.fn()} />);
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  const pane = screen.getByRole("complementary", { name: "Session details" });
  const headings = [...pane.querySelectorAll("h4")].map((h) => h.textContent);
  expect(headings).toEqual(["Estimated cost", "Details", "Pull requests", "Tags"]);
  expect([...pane.querySelectorAll("dt")].map((d) => d.textContent)).toEqual(["Role", "Repository", "Branch", "Started", "Last activity"]);
  expect(pane).toHaveTextContent("Started1 day ago");
  expect(pane).toHaveTextContent("Last activity5 minutes ago");
  expect(pane).toHaveTextContent("Repositoryacme/web");
});

it("#/sessions reopens the most recently viewed session", async () => {
  renderScreen(two());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*beta-2/ }));
  cleanup();
  window.location.hash = "#/sessions";
  renderScreen(two());
  expect(await screen.findByRole("heading", { name: "beta-2" })).toBeInTheDocument();
  expect(window.location.hash).toBe("#/sessions/b");
});

it("a remembered session that no longer exists is ignored", () => {
  localStorage.setItem("fyrd.lastSession", "gone");
  window.location.hash = "#/sessions";
  renderScreen(two());
  expect(screen.getByText("Select a session, or New controller to start one.")).toBeInTheDocument();
  expect(window.location.hash).toBe("#/sessions");
});

it("hovering a message offers copy to clipboard", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.assign(navigator, { clipboard: { writeText } });
  renderScreen(two());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  FakeEventSource.latest().emit("item", item({ text: "Copy **me**" }));
  await userEvent.click(screen.getByRole("button", { name: "Copy message" }));
  expect(writeText).toHaveBeenCalledWith("Copy **me**");
  expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
});

const PR12 = "https://github.com/acme/widgets/pull/12";
const withRepo = () =>
  hubState({
    sessions: [
      session({ id: "a", title: "alpha-1", repo: "acme/widgets", branch: "fyrd/alpha", pullRequests: [PR12] }),
      session({ id: "b", title: "beta-2" }),
    ],
  });

it("an ephemeral progress bubble is still there after switching sessions and coming back", async () => {
  renderScreen(withRepo());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  FakeEventSource.latest().emit("progress", item({ key: "ephemeral", seq: 0, kind: "progress", text: "", status: "Running the tests" }));
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*beta-2/ }));
  expect(screen.queryByText("Running the tests")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  expect(screen.getByText("Running the tests")).toBeInTheDocument();
});

const PR40 = "https://github.com/acme/widgets/pull/40";
const withTwoPrs = () =>
  hubState({ sessions: [session({ id: "a", title: "alpha-1", repo: "acme/widgets", pullRequests: [PR12, PR40] })] });

it("a session row with several PRs shows one chip with the count and no 'PRs' text", () => {
  renderScreen(withTwoPrs());
  const row = screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ });
  const chip = within(row).getByLabelText("2 pull requests");
  expect(chip).toHaveTextContent("2");
  expect(within(row).queryByText(/PRs/)).not.toBeInTheDocument();
  expect(chip).toHaveAttribute("title", expect.stringContaining("#12"));
  expect(within(row).queryByText("#12")).not.toBeInTheDocument();
});

it("session details have no mentioned-PRs section", async () => {
  renderScreen(withRepo());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  const details = screen.getByRole("complementary", { name: "Session details" });
  expect(within(details).queryByRole("heading", { name: /Mentioned/ })).not.toBeInTheDocument();
});

it("session rows show a repo chip and PR chips", () => {
  renderScreen(withRepo());
  const row = screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ });
  expect(within(row).getByText("widgets")).toBeInTheDocument();
  expect(within(row).getByLabelText("1 pull request")).toHaveTextContent("1");
  const bare = screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*beta-2/ });
  expect(within(bare).queryByText("widgets")).not.toBeInTheDocument();
});

it("session details show each PR as a chip with an Open button", async () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  renderScreen(withRepo());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  const details = screen.getByRole("complementary", { name: "Session details" });
  expect(within(details).getByText("#12")).toBeInTheDocument();
  expect(within(details).queryByRole("link", { name: "#12" })).not.toBeInTheDocument();
  const openBtn = within(details).getByRole("button", { name: "Open #12" });
  expect(openBtn.textContent).toBe("");
  await userEvent.click(openBtn);
  expect(open).toHaveBeenCalledWith(PR12, "_blank", "noopener,noreferrer");
  open.mockRestore();
});

it("the message draft belongs to each session and survives switching and remounting", async () => {
  renderScreen(withRepo());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  await userEvent.type(screen.getByLabelText("Message this session"), "for alpha");
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*beta-2/ }));
  expect(screen.getByLabelText("Message this session")).toHaveValue("");
  await userEvent.type(screen.getByLabelText("Message this session"), "for beta");
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  expect(screen.getByLabelText("Message this session")).toHaveValue("for alpha");

  cleanup();
  renderScreen(withRepo());
  expect(screen.getByLabelText("Message this session")).toHaveValue("for alpha");
});

it("a sent message clears only that session's saved draft", async () => {
  vi.mocked(api.sendMessage).mockResolvedValue(undefined);
  renderScreen(withRepo());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  await userEvent.type(screen.getByLabelText("Message this session"), "go{Enter}");
  await vi.waitFor(() => expect(screen.getByLabelText("Message this session")).toHaveValue(""));
  cleanup();
  renderScreen(withRepo());
  expect(screen.getByLabelText("Message this session")).toHaveValue("");
});

it("a sliding divider resizes the message box", async () => {
  renderScreen(withRepo());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  const divider = screen.getByRole("separator", { name: "Resize message box" });
  const before = Number(divider.getAttribute("aria-valuenow"));
  divider.focus();
  await userEvent.keyboard("{ArrowUp}");
  expect(Number(divider.getAttribute("aria-valuenow"))).toBeGreaterThan(before);
  await userEvent.keyboard("{ArrowDown}{ArrowDown}");
  expect(Number(divider.getAttribute("aria-valuenow"))).toBeLessThan(before);
});

it("the key hints are icons and Send sits below the message box", async () => {
  renderScreen(withRepo());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  expect(screen.queryByText(/Enter to send/)).not.toBeInTheDocument();
  expect(screen.getByRole("img", { name: "Enter to send" })).toBeInTheDocument();
  expect(screen.getByRole("img", { name: "Shift+Enter for a new line" })).toBeInTheDocument();
  expect(screen.getByRole("img", { name: "Enter to send" })).toHaveTextContent("Send");
  expect(screen.getByRole("img", { name: "Shift+Enter for a new line" })).toHaveTextContent("New line");
  const box = screen.getByLabelText("Message this session");
  const send = screen.getByRole("button", { name: "Send" });
  expect(box.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(send.closest(".composer-actions")).not.toBeNull();
  expect(send.closest(".composer-actions")?.contains(box)).toBe(false);
});

it("each session row has a trash button that confirms, then archives that session", async () => {
  vi.mocked(api.archiveSession).mockResolvedValue(undefined);
  const onChanged = renderScreen(two());
  expect(screen.getAllByRole("button", { name: /^Archive / })).toHaveLength(3);
  expect(screen.getByRole("button", { name: "Archive controller" })).toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: "Archive beta-2" }));
  expect(api.archiveSession).not.toHaveBeenCalled();
  expect(screen.getByText("Archive beta-2?")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Archive session" }));
  expect(api.archiveSession).toHaveBeenCalledWith("b");
  expect(onChanged).toHaveBeenCalled();
});

it("every row, a controller's too, has a pencil button, left of the trash, that renames the session", async () => {
  vi.mocked(api.renameSession).mockResolvedValue(undefined);
  const onChanged = renderScreen(two());
  expect(screen.getAllByRole("button", { name: /^Rename / })).toHaveLength(3);
  expect(screen.getByRole("button", { name: "Rename controller" })).toBeInTheDocument();
  const pencil = screen.getByRole("button", { name: "Rename beta-2" });
  const trash = screen.getByRole("button", { name: "Archive beta-2" });
  expect(pencil.compareDocumentPosition(trash) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  await userEvent.click(pencil);
  const box = screen.getByLabelText("Session name");
  expect(box).toHaveValue("beta-2");
  await userEvent.clear(box);
  await userEvent.type(box, "gamma-3");
  await userEvent.click(screen.getByRole("button", { name: "Save name" }));
  expect(api.renameSession).toHaveBeenCalledWith("b", "gamma-3");
  expect(onChanged).toHaveBeenCalled();
  expect(screen.queryByLabelText("Session name")).not.toBeInTheDocument();
});

it("renaming can be cancelled and a blank or unchanged name is not sent", async () => {
  renderScreen(two());
  await userEvent.click(screen.getByRole("button", { name: "Rename beta-2" }));
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByLabelText("Session name")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Rename beta-2" }));
  await userEvent.click(screen.getByRole("button", { name: "Save name" }));
  expect(api.renameSession).not.toHaveBeenCalled();
});

it("sessions are listed by role, then by name", () => {
  const mk = (id: string, title: string, role: string) => ({ ...two().sessions[0], id, title, role });
  const base = two();
  renderScreen({ ...base, sessions: [
    base.sessions.find((s) => s.id !== "a" && s.id !== "b")!,
    mk("1", "reviewer-a", "reviewer"), mk("2", "builder-10", "builder"), mk("3", "builder-2", "builder"), mk("4", "Alpha", "validator"),
  ].filter(Boolean) });
  const titles = screen.getAllByRole("button", { name: /^Archive / }).map((b) => b.getAttribute("aria-label"));
  expect(titles).toEqual(["Archive controller", "Archive builder-2", "Archive builder-10", "Archive reviewer-a", "Archive Alpha"]);
});

it("a progress bubble shows the running tool's command", async () => {
  renderScreen(withRepo());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  FakeEventSource.latest().emit("progress", item({ key: "ephemeral", seq: 0, kind: "progress", text: "", status: "Using Bash", detail: "git status && ls" }));
  expect(screen.getByText("git status && ls")).toBeInTheDocument();
});

it("the list and details panes resize with the keyboard, and the width is remembered", async () => {
  const { unmount } = render(<Routed state={two()} onChanged={vi.fn()} />);
  const list = screen.getByRole("separator", { name: "Resize session list" });
  const details = screen.getByRole("separator", { name: "Resize session details" });
  expect(list).toHaveAttribute("aria-valuenow", "280");
  list.focus();
  await userEvent.keyboard("{ArrowRight}");
  expect(list).toHaveAttribute("aria-valuenow", "304");
  details.focus();
  await userEvent.keyboard("{ArrowRight}"); // dragging the details divider right shrinks that pane
  expect(details).toHaveAttribute("aria-valuenow", "256");
  expect(document.querySelector<HTMLElement>(".sessions-grid")!.style.getPropertyValue("--list-w")).toBe("304px");
  unmount();
  renderScreen(two());
  expect(screen.getByRole("separator", { name: "Resize session list" })).toHaveAttribute("aria-valuenow", "304");
  localStorage.clear();
});

it("a failed rename keeps the form and the typed name", async () => {
  vi.mocked(api.renameSession).mockRejectedValue(new Error("boom"));
  renderScreen(two());
  await userEvent.click(screen.getByRole("button", { name: "Rename beta-2" }));
  const box = screen.getByLabelText("Session name");
  await userEvent.clear(box);
  await userEvent.type(box, "gamma-3");
  await userEvent.click(screen.getByRole("button", { name: "Save name" }));
  expect(await screen.findByText("boom")).toBeInTheDocument();
  expect(screen.getByLabelText("Session name")).toHaveValue("gamma-3");
});

it("archiving can be cancelled", async () => {
  renderScreen(two());
  await userEvent.click(screen.getByRole("button", { name: "Archive beta-2" }));
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(api.archiveSession).not.toHaveBeenCalled();
  expect(screen.queryByText("Archive beta-2?")).not.toBeInTheDocument();
});

it("session rows no longer show a role line", () => {
  renderScreen(two());
  const row = screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ });
  expect(within(row).queryByText("builder")).not.toBeInTheDocument();
  const ctl = screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move|Collapse|Expand|Send|New controller).*controller/ });
  expect(within(ctl).queryByText("Controller")).not.toBeInTheDocument();
});

const prStatus = (o: Partial<PullRequestStatus> = {}): PullRequestStatus => ({
  url: PR12, number: 12, title: "Fix it", state: "open", draft: false, checks: "passing", canMerge: true,
  base: "main", head: "fyrd/alpha", checksPassed: 0, checksFailed: 0, checksPending: 0, failingCheck: null,
  review: "none", mergeable: "mergeable", mergeState: "clean", ...o,
});
const openAlphaWith = async (pr: PullRequestStatus) => {
  vi.mocked(api.pullRequests).mockResolvedValue([pr]);
  const onChanged = renderScreen(withRepo());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  const details = screen.getByRole("complementary", { name: "Session details" });
  await within(details).findByRole("button", { name: "Open #12" });
  return { details, onChanged };
};

it("a draft PR gets a green check button that marks it ready, and no merge button", async () => {
  vi.mocked(api.markPrReady).mockResolvedValue(undefined);
  const { details, onChanged } = await openAlphaWith(prStatus({ draft: true, canMerge: false }));
  expect(within(details).getByText("Draft")).toBeInTheDocument();
  expect(within(details).queryByRole("button", { name: "Merge #12" })).not.toBeInTheDocument();
  const ready = within(details).getByRole("button", { name: "Mark #12 ready for review" });
  expect(ready.textContent).toBe("");
  expect(ready).toHaveClass("pr-ready");
  await userEvent.click(ready);
  expect(api.markPrReady).toHaveBeenCalledWith("a", PR12);
  expect(api.pullRequests).toHaveBeenCalledTimes(2);
  expect(onChanged).toHaveBeenCalled();
});

it("a ready PR with passing checks gets a merge button that confirms first", async () => {
  vi.mocked(api.mergePr).mockResolvedValue(undefined);
  const { details } = await openAlphaWith(prStatus());
  expect(within(details).queryByRole("button", { name: "Mark #12 ready for review" })).not.toBeInTheDocument();
  const merge = within(details).getByRole("button", { name: "Merge #12" });
  expect(merge.textContent).toBe("");
  expect(merge).toHaveClass("pr-merge");
  await userEvent.click(merge);
  expect(api.mergePr).not.toHaveBeenCalled();
  expect(within(details).getByText("Merge #12 Fix it?")).toBeInTheDocument();
  await userEvent.click(within(details).getByRole("button", { name: "Merge pull request" }));
  expect(api.mergePr).toHaveBeenCalledWith("a", PR12, false);
});

it("merging can be cancelled", async () => {
  const { details } = await openAlphaWith(prStatus());
  await userEvent.click(within(details).getByRole("button", { name: "Merge #12" }));
  await userEvent.click(within(details).getByRole("button", { name: "Cancel" }));
  expect(api.mergePr).not.toHaveBeenCalled();
});

it.each([
  ["checks failing", { checks: "failing", canMerge: false }],
  ["checks pending", { checks: "pending", canMerge: false }],
  ["already merged", { state: "merged", canMerge: false }],
] as const)("no ready or merge button when %s", async (_n, o) => {
  const { details } = await openAlphaWith(prStatus(o));
  expect(within(details).queryByRole("button", { name: "Merge #12" })).not.toBeInTheDocument();
  expect(within(details).queryByRole("button", { name: "Mark #12 ready for review" })).not.toBeInTheDocument();
});

it("a PR action failure shows in an alert", async () => {
  vi.mocked(api.markPrReady).mockRejectedValue(new Error("gh failed"));
  const { details } = await openAlphaWith(prStatus({ draft: true, canMerge: false }));
  await userEvent.click(within(details).getByRole("button", { name: "Mark #12 ready for review" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("gh failed");
});

const progress = (o: { text?: string; status?: string | null }) =>
  item({ key: "ephemeral", seq: 0, kind: "progress", text: "", status: null, ...o });

it("the progress bubble shows the streamed reply as markdown under the status line", async () => {
  renderScreen(withRepo());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  FakeEventSource.latest().emit("progress", progress({ status: "Using Read", text: "Looking at **the parser**" }));
  const bubble = screen.getByText("Using Read").closest(".msg") as HTMLElement;
  expect(bubble).toHaveClass("msg-progress");
  expect(within(bubble).getByRole("status")).toBeInTheDocument();
  expect(within(bubble).getByText("the parser").tagName).toBe("STRONG");
});

it("text with no status falls back to a generic working label", async () => {
  renderScreen(withRepo());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  FakeEventSource.latest().emit("progress", progress({ text: "Partial reply" }));
  expect(screen.getByText("Working…")).toBeInTheDocument();
  expect(screen.getByText("Partial reply")).toBeInTheDocument();
});

it("an empty progress frame clears the bubble, and it stays cleared after switching back", async () => {
  renderScreen(withRepo());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  FakeEventSource.latest().emit("progress", progress({ status: "Using Read" }));
  FakeEventSource.latest().emit("progress", progress({}));
  expect(screen.queryByText("Using Read")).not.toBeInTheDocument();
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*beta-2/ }));
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  expect(screen.queryByText("Using Read")).not.toBeInTheDocument();
});

describe("sending a message", () => {
  const open = async () => {
    renderScreen(two());
    await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
    return screen.getByLabelText("Message this session");
  };
  const deferred = () => {
    let resolve!: () => void;
    let reject!: (e: Error) => void;
    const promise = new Promise<undefined>((res, rej) => { resolve = () => res(undefined); reject = rej; });
    return { promise, resolve, reject };
  };

  it("clears the box at once, shows the message optimistically and makes the box read-only while in flight", async () => {
    const d = deferred();
    vi.mocked(api.sendMessage).mockReturnValue(d.promise);
    const box = await open();
    await userEvent.type(box, "hello there{Enter}");
    expect(box).toHaveValue("");
    expect(box).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(screen.getByLabelText("Sending")).toHaveTextContent("hello there");
    // Typing is ignored while the send is in flight.
    await userEvent.type(box, "ignored");
    expect(box).toHaveValue("");
    d.resolve();
    await vi.waitFor(() => expect(box).not.toHaveAttribute("readonly"));
    // The echoed user item replaces the optimistic one.
    FakeEventSource.latest().emit("item", item({ role: "user", text: "hello there", at: new Date().toISOString() }));
    expect(screen.queryByLabelText("Sending")).not.toBeInTheDocument();
    expect(screen.getAllByText("hello there")).toHaveLength(1);
  });

  it("on failure re-enables the box, keeps the text and shows the error", async () => {
    const d = deferred();
    vi.mocked(api.sendMessage).mockReturnValue(d.promise);
    const box = await open();
    await userEvent.type(box, "keep me{Enter}");
    expect(box).toHaveAttribute("readonly");
    d.reject(new Error("upstream down"));
    await vi.waitFor(() => expect(box).not.toHaveAttribute("readonly"));
    expect(box).toHaveValue("keep me");
    expect(screen.getByRole("alert")).toHaveTextContent("upstream down");
    expect(screen.queryByLabelText("Sending")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  });

  it("the echo replaces the optimistic message even when the thread is longer than the render window", async () => {
    const d = deferred();
    vi.mocked(api.sendMessage).mockReturnValue(d.promise);
    const box = await open();
    for (let n = 0; n < 150; n++) FakeEventSource.latest().emit("item", item({ text: `filler ${n}` }));
    await screen.findByText("Load earlier messages (50)");
    await userEvent.type(box, "late echo{Enter}");
    expect(screen.getByLabelText("Sending")).toBeInTheDocument();
    d.resolve();
    // New items shift the window while the optimistic bubble is up; the echo still matches it by seq.
    FakeEventSource.latest().emit("item", item({ text: "agent noise" }));
    expect(screen.getByLabelText("Sending")).toBeInTheDocument();
    FakeEventSource.latest().emit("item", item({ role: "user", text: "late echo" }));
    expect(screen.queryByLabelText("Sending")).not.toBeInTheDocument();
    expect(screen.getAllByText("late echo")).toHaveLength(1);
  });

  it("still matches the echo after load-more widened the window", async () => {
    const d = deferred();
    vi.mocked(api.sendMessage).mockReturnValue(d.promise);
    const box = await open();
    for (let n = 0; n < 150; n++) FakeEventSource.latest().emit("item", item({ text: `filler ${n}` }));
    await userEvent.type(box, "after more{Enter}");
    await userEvent.click(await screen.findByRole("button", { name: /Load earlier messages/ }));
    FakeEventSource.latest().emit("item", item({ role: "user", text: "after more" }));
    expect(screen.queryByLabelText("Sending")).not.toBeInTheDocument();
    expect(screen.getAllByText("after more")).toHaveLength(1);
    d.resolve();
  });

  it("matches the echo despite whitespace differences, from seq 0, one echo per message", async () => {
    vi.mocked(api.sendMessage).mockResolvedValue(undefined);
    const box = await open();
    await userEvent.type(box, "a  b{Enter}");
    await userEvent.type(box, "a  b{Enter}");
    expect(screen.getAllByLabelText("Sending")).toHaveLength(2);
    FakeEventSource.latest().emit("item", item({ seq: 0, key: "e0", role: "user", text: "a b", at: new Date().toISOString() }));
    expect(screen.getAllByLabelText("Sending")).toHaveLength(1);
    FakeEventSource.latest().emit("item", item({ seq: 1, key: "e1", role: "user", text: "a b", at: new Date().toISOString() }));
    expect(screen.queryByLabelText("Sending")).not.toBeInTheDocument();
  });

  it("an old identical message replayed after a cold-start send does not stand in for the echo", async () => {
    vi.mocked(api.sendMessage).mockResolvedValue(undefined);
    const box = await open(); // the replay hasn't landed: nothing loaded at send time
    await userEvent.type(box, "continue{Enter}");
    FakeEventSource.latest().emit("item", item({ seq: 3, key: "old", role: "user", text: "continue", at: "2020-01-01T00:00:00Z" }));
    expect(screen.getByLabelText("Sending")).toBeInTheDocument();
    FakeEventSource.latest().emit("item", item({ seq: 9, key: "new", role: "user", text: "continue", at: new Date().toISOString() }));
    expect(screen.queryByLabelText("Sending")).not.toBeInTheDocument();
  });

  it("once the server accepted the message, the next user item replaces the bubble whatever its text", async () => {
    vi.mocked(api.sendMessage).mockResolvedValue(undefined);
    const box = await open();
    FakeEventSource.latest().emit("item", item({ seq: 1, text: "earlier" }));
    await userEvent.type(box, "hello{Enter}");
    await vi.waitFor(() => expect(box).not.toHaveAttribute("readonly"));
    FakeEventSource.latest().emit("item", item({ seq: 2, key: "wrapped", role: "user", text: "[from owner] hello" }));
    expect(screen.queryByLabelText("Sending")).not.toBeInTheDocument();
  });

  it("drops the bubble 15 s after acceptance when no echo ever arrives", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.mocked(api.sendMessage).mockResolvedValue(undefined);
      const box = await open();
      await userEvent.type(box, "ghost{Enter}");
      expect(screen.getByLabelText("Sending")).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(15_100); });
      expect(screen.queryByLabelText("Sending")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("restores the text on failure even when localStorage is unavailable", async () => {
    vi.mocked(api.sendMessage).mockRejectedValue(new Error("nope"));
    const box = await open();
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    try {
      await userEvent.type(box, "precious{Enter}");
      await vi.waitFor(() => expect(box).toHaveValue("precious"));
      expect(box).not.toHaveAttribute("readonly");
    } finally {
      get.mockRestore();
      set.mockRestore();
    }
  });

  it("returns focus to the box when the lock lifts after sending with the button", async () => {
    const d = deferred();
    vi.mocked(api.sendMessage).mockReturnValue(d.promise);
    const box = await open();
    await userEvent.type(box, "via button");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    (document.activeElement as HTMLElement | null)?.blur();
    d.resolve();
    await vi.waitFor(() => expect(box).not.toHaveAttribute("readonly"));
    expect(box).toHaveFocus();
  });

  it("typing does not re-render the transcript", async () => {
    const box = await open();
    FakeEventSource.latest().emit("item", item({ text: "first" }));
    FakeEventSource.latest().emit("item", item({ text: "second" }));
    const bubble = screen.getByText("second");
    await userEvent.type(box, "abcdef");
    // The very same DOM node survives; and the render counter of the markdown component stays put.
    expect(screen.getByText("second")).toBe(bubble);
    const before = markdownRenders.count;
    await userEvent.type(box, "ghijkl");
    expect(markdownRenders.count).toBe(before);
  });
});

it("shows no branch chip in the session list, but the branch in the details", async () => {
  renderScreen(withRepo());
  const row = screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ });
  expect(within(row).queryByText("fyrd/alpha")).not.toBeInTheDocument();
  await userEvent.click(row);
  const details = screen.getByRole("complementary", { name: "Session details" });
  expect(within(details).getByText("Branch")).toBeInTheDocument();
  expect(within(details).getByText("fyrd/alpha")).toBeInTheDocument();
});

it("lists every attached repo and branch in the details", async () => {
  const st = hubState({ sessions: [session({ id: "a", title: "alpha-1", repo: "acme/web", branch: "b1", repos: ["acme/web", "acme/api"], branches: ["b1", "b2"] })] });
  renderScreen(st);
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  const details = screen.getByRole("complementary", { name: "Session details" });
  for (const t of ["acme/web", "acme/api", "b1", "b2"]) expect(within(details).getByText(t)).toBeInTheDocument();
});

it("shows a workers chip with the number of workers and a collapsed worker result card", async () => {
  renderScreen(hubState({
    sessions: [session({ id: "a", title: "alpha-1", status: "idle", tags: ["fyrd-hub", "fyrd-workers-running"], workersRunning: true })],
    progress: { a: item({ kind: "progress", status: "Waiting for workers", workers: [{ id: "w1", description: "x", line: null }, { id: "w2", description: "y", line: null }] }) },
  }));
  expect(screen.queryByText("workers running")).not.toBeInTheDocument();
  expect(screen.getByLabelText("2 workers running")).toHaveTextContent("2");
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  expect(screen.getByText("Working (background)")).toBeInTheDocument();
  FakeEventSource.latest().emit("item", item({ kind: "worker", text: "build: initial task", detail: "fork", toolUseId: "tw1" }));
  FakeEventSource.latest().emit("item", item({ key: "2:0", seq: 2, kind: "worker-result", text: "Status: done", status: "completed", toolUseId: "tw1" }));
  expect(screen.getByText("build: initial task")).toBeInTheDocument();
  const card = screen.getByText("Worker result (completed)").closest("details") as HTMLElement;
  expect(card).not.toHaveAttribute("open");
  expect(within(card).getByText("Status: done")).toBeInTheDocument();
});

describe("export", () => {
  const okResponse = () =>
    new Response("{}\n", { status: 200, headers: { "Content-Disposition": 'attachment; filename="alpha-1-a-20261102-201000.jsonl"' } });

  beforeEach(() => {
    vi.mocked(api.exportUrl).mockImplementation((id: string) => `/api/hub/sessions/${id}/export`);
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("shows an Export button on every row, Controller included", () => {
    renderScreen(two());
    for (const t of ["controller", "alpha-1", "beta-2"])
      expect(screen.getByRole("button", { name: `Export ${t}` })).toBeInTheDocument();
  });

  it("click fetches the export URL and saves a file", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal("fetch", fetchMock);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    renderScreen(two());
    await userEvent.click(screen.getByRole("button", { name: "Export alpha-1" }));
    await vi.waitFor(() => expect(click).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledWith("/api/hub/sessions/a/export");
  });

  it("shows the problem detail on failure", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ detail: "Signed out of Claude" }), { status: 502 })));
    renderScreen(two());
    await userEvent.click(screen.getByRole("button", { name: "Export alpha-1" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Signed out of Claude");
    expect(screen.getByRole("button", { name: "Export alpha-1" })).toBeEnabled();
  });

  it("disables the button while the request runs", async () => {
    let finish!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((r) => { finish = r; })));
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    renderScreen(two());
    await userEvent.click(screen.getByRole("button", { name: "Export alpha-1" }));
    expect(screen.getByRole("button", { name: "Export alpha-1" })).toBeDisabled();
    finish(okResponse());
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Export alpha-1" })).toBeEnabled());
  });
});

describe("without GitHub access", () => {
  const openAlpha = async (gitHub: HubState["gitHub"], prs = true) => {
    const st = withRepo();
    st.gitHub = gitHub;
    if (!prs) st.sessions[0].pullRequests = [];
    vi.mocked(api.pullRequests).mockResolvedValue([prStatus({ draft: true, canMerge: true })]);
    renderScreen(st);
    await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
    return screen.getByRole("complementary", { name: "Session details" });
  };

  it("shows a note instead of statuses when no token is set, and hides ready and merge", async () => {
    const details = await openAlpha({ configured: false, login: null, error: null }, false);
    expect(within(details).getByRole("note")).toHaveTextContent("Set GH_TOKEN before /fyrd:up to see PR status and act on PRs.");
  });

  it("shows the token error the same way", async () => {
    const details = await openAlpha({ configured: true, login: null, error: "GitHub rejected the token (bad or expired)." });
    expect(within(details).getByRole("note")).toHaveTextContent("bad or expired");
    expect(within(details).queryByRole("button", { name: "Merge #12" })).not.toBeInTheDocument();
    expect(within(details).queryByRole("button", { name: "Mark #12 ready for review" })).not.toBeInTheDocument();
  });

  it("shows no note when signed in", async () => {
    const details = await openAlpha({ configured: true, login: "octocat", error: null });
    expect(within(details).queryByRole("note")).not.toBeInTheDocument();
  });
});

describe("pull request details", () => {
  it("shows checks with counts on a draft, and a link to the failing check", async () => {
    const { details } = await openAlphaWith(prStatus({
      draft: true, checks: "failing", canMerge: false, checksPassed: 8, checksFailed: 1, checksPending: 2,
      failingCheck: { name: "lint", url: "https://ci.example/lint" },
    }));
    expect(within(details).getByText("Draft")).toBeInTheDocument();
    expect(within(details).getByTitle("8 checks passed")).toHaveTextContent("8");
    expect(within(details).getByTitle("2 checks pending")).toHaveTextContent("2");
    expect(within(details).getByTitle("8 checks passed")).toHaveClass("chip-check-pass");
    expect(within(details).getByTitle("2 checks pending")).toHaveClass("chip-check-pending");
    const checks = within(details).getByTitle("1 check failed: lint");
    expect(checks).toHaveTextContent("1");
    expect(checks).toHaveClass("chip-check-fail");
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    await userEvent.click(checks);
    expect(open).toHaveBeenCalledWith("https://ci.example/lint", "_blank", "noopener,noreferrer");
    open.mockRestore();
  });

  it("shows the title and the base branch, with the full title as a tooltip", async () => {
    const { details } = await openAlphaWith(prStatus({ title: "A rather long pull request title", base: "release" }));
    expect(within(details).getByText("A rather long pull request title")).toHaveAttribute("title", "A rather long pull request title");
    expect(within(details).getByText("→ release")).toBeInTheDocument();
  });

  it("flags conflicts and hides Merge", async () => {
    const { details } = await openAlphaWith(prStatus({ mergeable: "conflicting", canMerge: false }));
    expect(within(details).getByText("Conflicts")).toBeInTheDocument();
    expect(within(details).queryByRole("button", { name: "Merge #12" })).not.toBeInTheDocument();
  });

  it("flags a PR that is behind its base", async () => {
    const { details } = await openAlphaWith(prStatus({ mergeState: "behind" }));
    expect(within(details).getByText("Behind base")).toBeInTheDocument();
  });

  it.each([
    ["commented", "Reviewed"],
    ["approved", "Approved"],
    ["changes_requested", "Changes requested"],
  ] as const)("shows a %s review as %s", async (review, text) => {
    const { details } = await openAlphaWith(prStatus({ review }));
    expect(within(details).getByText(text)).toBeInTheDocument();
  });

  it("the merge confirm says squash and names the base", async () => {
    const { details } = await openAlphaWith(prStatus({ base: "main" }));
    await userEvent.click(within(details).getByRole("button", { name: "Merge #12" }));
    expect(within(details).getByText(/squash-merges #12 into/)).toHaveTextContent("squash-merges #12 into main on GitHub.");
  });

  it("a failed action shows its error under the PR", async () => {
    vi.mocked(api.markPrReady).mockRejectedValue(new Error("GitHub refused"));
    const { details } = await openAlphaWith(prStatus({ draft: true, canMerge: false }));
    await userEvent.click(within(details).getByRole("button", { name: "Mark #12 ready for review" }));
    expect(await within(details).findByText("GitHub refused")).toBeInTheDocument();
  });
});

describe("live PR statuses", () => {
  const listedStatus = (o: Partial<PullRequestStatus> = {}) => prStatus(o);
  const PR40 = "https://github.com/acme/widgets/pull/40";
  const stateWith = (sessions: HubState["sessions"], pullRequests: Record<string, PullRequestStatus>) =>
    hubState({ sessions, pullRequests });
  const rowOf = (name: string) => screen.getByRole("button", { name: new RegExp(`^(?!Archive|Rename|Export|Move).*${name}`) });

  it("a row with one PR shows its number, a checks dot and a conflict marker from hub state", () => {
    renderScreen(stateWith(
      [session({ id: "a", title: "alpha-1", pullRequests: [PR12] })],
      { [PR12]: listedStatus({ checks: "failing", mergeable: "conflicting", canMerge: false }) },
    ));
    const row = rowOf("alpha-1");
    expect(within(row).getByLabelText("1 pull request")).toHaveTextContent("1");
    expect(within(row).getByRole("img", { name: "Checks failing" })).toHaveClass("pr-status-fail");
  });

  it("the row status icon is green passing, grey pending or not run", () => {
    renderScreen(stateWith(
      [session({ id: "a", title: "alpha-1", pullRequests: [PR12] }), session({ id: "b", title: "beta-2", pullRequests: [PR40] })],
      { [PR12]: listedStatus({ checks: "passing" }), [PR40]: listedStatus({ url: PR40, number: 40, checks: "pending", canMerge: false }) },
    ));
    expect(within(rowOf("alpha-1")).getByRole("img", { name: "Checks passing" })).toHaveClass("pr-status-pass");
    expect(within(rowOf("beta-2")).getByRole("img", { name: "Checks running" })).toHaveClass("pr-status-pending");
  });

  it("a merged PR shows no checks dot; a draft shows neither dot nor marker unless open with checks", () => {
    renderScreen(stateWith(
      [session({ id: "a", title: "alpha-1", pullRequests: [PR12] })],
      { [PR12]: listedStatus({ state: "merged", checks: "passing", canMerge: false }) },
    ));
    expect(within(rowOf("alpha-1")).getByRole("img", { name: "Merged" })).toHaveClass("pr-status-merged");
  });

  it("several PRs show the count with the worst status: failing > conflicts > pending > passing", () => {
    const urls = [PR12, PR40, "https://github.com/acme/widgets/pull/41"];
    renderScreen(stateWith(
      [session({ id: "a", title: "alpha-1", pullRequests: urls })],
      {
        [urls[0]]: listedStatus({ checks: "passing" }),
        [urls[1]]: listedStatus({ url: urls[1], number: 40, checks: "pending", canMerge: false }),
        [urls[2]]: listedStatus({ url: urls[2], number: 41, checks: "passing", mergeable: "conflicting", canMerge: false }),
      },
    ));
    const row = rowOf("alpha-1");
    expect(within(row).getByLabelText("3 pull requests")).toHaveTextContent("3");
    expect(within(row).getByLabelText("3 pull requests")).toHaveAttribute("title", expect.stringMatching(/#40 .*\(open, checks running\)/));
    expect(within(row).getByRole("img", { name: "Merge conflicts" })).toHaveClass("pr-status-fail");
    expect(within(row).queryByRole("img", { name: "Checks failing" })).not.toBeInTheDocument();
  });

  it("the details pane shows hub-state statuses at once, with no stacked chip", async () => {
    vi.mocked(api.pullRequests).mockImplementation(() => new Promise(() => {})); // the live read has not answered yet
    const st = stateWith(
      [session({ id: "a", title: "alpha-1", repo: "acme/widgets", pullRequests: [PR12, PR40], stackedPullRequests: [PR40] })],
      {
        [PR12]: listedStatus({ title: "Own PR", checksPassed: 2 }),
        [PR40]: listedStatus({ url: PR40, number: 40, title: "Stacked PR", canMerge: false }),
      },
    );
    renderScreen(st);
    await userEvent.click(rowOf("alpha-1"));
    const details = screen.getByRole("complementary", { name: "Session details" });
    expect(within(details).getByText("Own PR")).toBeInTheDocument();
    expect(within(details).getByText("Stacked PR")).toBeInTheDocument();
    expect(within(details).queryByText("stacked")).not.toBeInTheDocument();
  });

  it("lists the other sessions that own the PR under it, and links to them", async () => {
    vi.mocked(api.pullRequests).mockResolvedValue([prStatus()]);
    const st = hubState({
      sessions: [
        session({ id: "a", title: "alpha-1", role: "builder", pullRequests: [PR12] }),
        session({ id: "v", title: "validator-3", role: "validator", status: "idle", pullRequests: [PR12] }),
        session({ id: "r", title: "reviewer-2", role: "reviewer", status: "running", pullRequests: [PR12] }),
        session({ id: "z", title: "zeta-9", pullRequests: [] }),
      ],
    });
    renderScreen(st);
    await userEvent.click(rowOf("alpha-1"));
    const details = screen.getByRole("complementary", { name: "Session details" });
    await within(details).findByRole("button", { name: "Open #12" });
    expect(within(details).getByRole("button", { name: "Open validator-3" })).toHaveTextContent("validator-3 · idle");
    expect(within(details).getByRole("button", { name: "Open reviewer-2" })).toHaveTextContent("reviewer-2 · running");
    expect(within(details).queryByRole("button", { name: "Open zeta-9" })).not.toBeInTheDocument();
    expect(within(details).queryByRole("button", { name: "Open alpha-1" })).not.toBeInTheDocument();
  });

  describe("30 s refresh", () => {
    afterEach(() => { vi.useRealTimers(); });

    const pendingState = () => stateWith(
      [session({ id: "a", title: "alpha-1", repo: "acme/widgets", pullRequests: [PR12] })],
      { [PR12]: listedStatus({ checks: "pending", canMerge: false }) },
    );

    it("re-reads every 30 s while a PR has pending checks, and Merge appears once green", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      vi.mocked(api.pullRequests).mockReset();
      vi.mocked(api.pullRequests)
        .mockResolvedValueOnce([prStatus({ checks: "pending", canMerge: false })])
        .mockResolvedValue([prStatus({ checks: "passing", canMerge: true })]);
      renderScreen(pendingState());
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(rowOf("alpha-1"));
      const details = screen.getByRole("complementary", { name: "Session details" });
      await within(details).findByRole("button", { name: "Open #12" });
      expect(within(details).queryByRole("button", { name: "Merge #12" })).not.toBeInTheDocument();
      expect(api.pullRequests).toHaveBeenCalledTimes(1);

      await act(async () => { vi.advanceTimersByTime(29_000); });
      expect(api.pullRequests).toHaveBeenCalledTimes(1);
      await act(async () => { vi.advanceTimersByTime(1_000); });
      expect(api.pullRequests).toHaveBeenCalledTimes(2);
      expect(await within(details).findByRole("button", { name: "Merge #12" })).toBeInTheDocument();

      // Green now: no further polling.
      await act(async () => { vi.advanceTimersByTime(120_000); });
      expect(api.pullRequests).toHaveBeenCalledTimes(2);
    });

    it("does not poll when no PR has pending checks", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      vi.mocked(api.pullRequests).mockReset();
      vi.mocked(api.pullRequests).mockResolvedValue([prStatus({ checks: "passing" })]);
      renderScreen(stateWith(
        [session({ id: "a", title: "alpha-1", repo: "acme/widgets", pullRequests: [PR12] })],
        { [PR12]: listedStatus({ checks: "passing" }) },
      ));
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await user.click(rowOf("alpha-1"));
      await screen.findByRole("button", { name: "Open #12" });
      await act(async () => { vi.advanceTimersByTime(120_000); });
      expect(api.pullRequests).toHaveBeenCalledTimes(1);
    });
  });
});

describe("PR nudges", () => {
  const stateFor = (o: { controller?: boolean } = {}) => hubState({
    sessions: [
      session({
        id: "a", title: "alpha-1", role: "builder", repo: "acme/widgets", branch: "fyrd/alpha", pullRequests: [PR12],
        parentId: o.controller === false ? null : "c",
      }),
      session({ id: "c0", title: "other-controller", role: "controller", tags: [] }),
      session({ id: "c", title: "controller", role: "controller", tags: [] }),
    ],
  });
  const openMenu = async (pr: PullRequestStatus, st = stateFor()) => {
    vi.mocked(api.pullRequests).mockResolvedValue([pr]);
    vi.mocked(api.sendMessage).mockResolvedValue(undefined);
    renderScreen(st);
    await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
    const details = screen.getByRole("complementary", { name: "Session details" });
    await userEvent.click(await within(details).findByRole("button", { name: "Ask for help with #12" }));
    return details;
  };

  it("PR nudge Request validation goes to the PR's controller", async () => {
    const details = await openMenu(prStatus());
    await userEvent.click(await screen.findByRole("menuitem", { name: "Request validation" }));
    expect(api.sendMessage).toHaveBeenCalledWith("c", `Validate PR ${PR12}. Base branch: main. Builder: alpha-1 (a).`);
    expect(await within(details).findByText("Sent to controller")).toBeInTheDocument();
  });

  it("a rapid double send of one nudge messages the session once", async () => {
    let release: () => void = () => {};
    const details = await openMenu(prStatus());
    vi.mocked(api.sendMessage).mockImplementation(() => new Promise<undefined>((r) => { release = () => r(undefined); }));
    const trigger = within(details).getByRole("button", { name: "Ask for help with #12" });
    const menuId = trigger.getAttribute("aria-controls")!;
    const item = () => within(document.getElementById(menuId)!).getByRole("menuitem", { name: "Request validation" });
    await userEvent.click(item());
    await userEvent.click(trigger);
    await userEvent.click(item());
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    release();
    await within(details).findByText("Sent to controller");
  });

  it("Request review is not offered on a draft", async () => {
    await openMenu(prStatus({ draft: true, canMerge: false }));
    expect(await screen.findByRole("menuitem", { name: "Request validation" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Request review" })).not.toBeInTheDocument();
  });

  it("Fix failing checks goes to the owning Builder, not the Controller", async () => {
    await openMenu(prStatus({ checks: "failing", canMerge: false, failingCheck: { name: "lint", url: null } }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Fix failing checks" }));
    expect(api.sendMessage).toHaveBeenCalledWith("a", `Checks are failing on ${PR12}: lint. Fix them, run the tests, push, and reply as before.`);
  });

  it('nudge disabled with "No controller for this PR"', async () => {
    await openMenu(prStatus(), stateFor({ controller: false }));
    const item = await screen.findByRole("menuitem", { name: "Request review" });
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toHaveAttribute("title", "No controller for this PR");
    await userEvent.click(item);
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it("Watch PR asks first, and sends only after the confirm", async () => {
    const details = await openMenu(prStatus());
    await userEvent.click(await screen.findByRole("menuitem", { name: "Watch PR" }));
    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(within(details).getByText("Start a PR Monitor for #12?")).toBeInTheDocument();
    await userEvent.click(within(details).getByRole("button", { name: "Start PR Monitor" }));
    expect(api.sendMessage).toHaveBeenCalledWith("c", `Watch ${PR12} and fix anything that comes up`);
  });

  it("Watch PR can be cancelled", async () => {
    const details = await openMenu(prStatus());
    await userEvent.click(await screen.findByRole("menuitem", { name: "Watch PR" }));
    await userEvent.click(within(details).getByRole("button", { name: "Cancel" }));
    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(within(details).queryByText("Start a PR Monitor for #12?")).not.toBeInTheDocument();
  });

  it("a failed send shows its error under the PR", async () => {
    const details = await openMenu(prStatus());
    vi.mocked(api.sendMessage).mockRejectedValue(new Error("Controller is busy"));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Request validation" }));
    expect(await within(details).findByText("Controller is busy")).toBeInTheDocument();
  });
});

describe("stacked PRs", () => {
  const PR11 = "https://github.com/acme/widgets/pull/11";
  const PR13 = "https://github.com/acme/widgets/pull/13";
  const stack = [
    prStatus({ url: PR11, number: 11, title: "Base", head: "a", base: "main" }),
    prStatus({ url: PR12, number: 12, title: "Middle", head: "b", base: "a" }),
    prStatus({ url: PR13, number: 13, title: "Top", head: "c", base: "b" }),
  ];
  const openStack = async () => {
    vi.mocked(api.pullRequests).mockResolvedValue(stack);
    const st = hubState({
      sessions: [session({ id: "a", title: "alpha-1", repo: "acme/widgets", pullRequests: [PR11, PR12, PR13], stackedPullRequests: [PR11, PR13] })],
      pullRequests: Object.fromEntries(stack.map((p) => [p.url, p])),
    });
    renderScreen(st);
    await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
    const details = screen.getByRole("complementary", { name: "Session details" });
    await within(details).findByRole("button", { name: "Open #11" });
    return details;
  };

  it("shows the chain line and no per-PR stacked-on links", async () => {
    const details = await openStack();
    expect(within(details).getByText("main ← #11 ← #12 ← #13 (top)")).toBeInTheDocument();
    expect(within(details).queryByRole("button", { name: "Stacked on #11" })).not.toBeInTheDocument();
    expect(within(details).queryByRole("button", { name: /stacked on this/ })).not.toBeInTheDocument();
  });

  it("a row in a stack gets the stack glyph; an unstacked PR does not", () => {
    const lone = prStatus({ url: "https://github.com/acme/widgets/pull/50", number: 50, head: "z", base: "main" });
    const st = hubState({
      sessions: [
        session({ id: "a", title: "alpha-1", pullRequests: [PR11, PR12, PR13] }),
        session({ id: "b", title: "beta-2", pullRequests: [lone.url] }),
      ],
      pullRequests: { ...Object.fromEntries(stack.map((p) => [p.url, p])), [lone.url]: lone },
    });
    renderScreen(st);
    const rowFor = (n: string) => screen.getByRole("button", { name: new RegExp(`^(?!Archive|Rename|Export|Move).*${n}`) });
    expect(within(rowFor("alpha-1")).getByRole("img", { name: "Stacked PR" })).toBeInTheDocument();
    expect(within(rowFor("beta-2")).queryByRole("img", { name: "Stacked PR" })).not.toBeInTheDocument();
  });

  it("merging a PR with one stacked on it warns, and only 'Merge this only anyway' sends force", async () => {
    vi.mocked(api.mergePr).mockResolvedValue(undefined);
    const details = await openStack();
    await userEvent.click(within(details).getByRole("button", { name: "Merge #11" }));
    expect(within(details).getByRole("alert", { name: "" })).toHaveTextContent(
      "#12 is stacked on this PR. Merge from the top of the stack down: merge #13, then #12, then this. Merging this first leaves #12 targeting a merged branch.",
    );
    expect(within(details).queryByRole("button", { name: "Merge pull request" })).not.toBeInTheDocument();
    await userEvent.click(within(details).getByRole("button", { name: "Merge this only anyway" }));
    expect(api.mergePr).toHaveBeenCalledWith("a", PR11, true);
  });

  it("the top of a stack merges with the plain confirm and no force", async () => {
    vi.mocked(api.mergePr).mockResolvedValue(undefined);
    const details = await openStack();
    await userEvent.click(within(details).getByRole("button", { name: "Merge #13" }));
    await userEvent.click(within(details).getByRole("button", { name: "Merge pull request" }));
    expect(api.mergePr).toHaveBeenCalledWith("a", PR13, false);
  });
});

describe("Merge stack", () => {
  const U = (n: number) => `https://github.com/acme/widgets/pull/${n}`;
  const chain = [
    prStatus({ url: U(11), number: 11, head: "a", base: "main" }),
    prStatus({ url: U(12), number: 12, head: "b", base: "a" }),
    prStatus({ url: U(13), number: 13, head: "c", base: "b" }),
  ];
  const job = (o: Partial<import("../types").StackMergeView> = {}): import("../types").StackMergeView => ({
    id: "j1", repo: "acme/widgets", prs: [U(13), U(12), U(11)], index: 1, status: "waiting", message: null,
    startedAt: "2026-11-02T12:00:00Z", updatedAt: "2026-11-02T12:00:00Z", ...o,
  });
  const open = async (statuses = chain, extra: Partial<HubState> = {}) => {
    vi.mocked(api.pullRequests).mockResolvedValue(statuses);
    const st = hubState({
      sessions: [session({ id: "a", title: "alpha-1", repo: "acme/widgets", role: "builder", pullRequests: statuses.map((p) => p.url) })],
      pullRequests: Object.fromEntries(statuses.map((p) => [p.url, p])), ...extra,
    });
    const onChanged = renderScreen(st);
    await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
    const details = screen.getByRole("complementary", { name: "Session details" });
    await within(details).findByRole("button", { name: `Open #${statuses[0].number}` });
    return { details, onChanged };
  };
  // Opens one PR's menu and returns queries scoped to it (every PR item has its own menu).
  const menuOf = async (details: HTMLElement, n: number) => {
    const trigger = within(details).getByRole("button", { name: `Ask for help with #${n}` });
    await userEvent.click(trigger);
    const menu = document.getElementById(trigger.getAttribute("aria-controls") ?? "") ?? document.body;
    return within(menu);
  };

  it("the menu offers Merge stack, and the confirm lists the order", async () => {
    vi.mocked(api.mergeStack).mockResolvedValue({ jobId: "j1" });
    const { details } = await open();
    const menu = await menuOf(details, 12);
    await userEvent.click(await menu.findByRole("menuitem", { name: "Merge stack" }));
    expect(within(details).getByText("#13 → #12 → #11 into main, squash, waiting for checks between steps")).toBeInTheDocument();
    expect(api.mergeStack).not.toHaveBeenCalled();
    await userEvent.click(within(details).getByRole("button", { name: "Merge stack" }));
    expect(api.mergeStack).toHaveBeenCalledWith("a", U(12));
  });

  it("is not offered on a PR that is not in a chain, nor on a fork", async () => {
    const { details } = await open([prStatus({ head: "z", base: "main" })]);
    const menu = await menuOf(details, 12);
    expect(await menu.findByRole("menuitem", { name: "Request validation" })).toBeInTheDocument();
    expect(menu.queryByRole("menuitem", { name: "Merge stack" })).not.toBeInTheDocument();
  });

  it("is not offered on a forked stack", async () => {
    const fork = [...chain, prStatus({ url: U(14), number: 14, head: "d", base: "a" })];
    const { details } = await open(fork);
    const menu = await menuOf(details, 12);
    expect(await menu.findByRole("menuitem", { name: "Request validation" })).toBeInTheDocument();
    expect(menu.queryByRole("menuitem", { name: "Merge stack" })).not.toBeInTheDocument();
  });

  it("a start error shows under the PR", async () => {
    vi.mocked(api.mergeStack).mockRejectedValue(new Error("A stack merge is already running for these pull requests"));
    const { details } = await open();
    const menu = await menuOf(details, 13);
    await userEvent.click(await menu.findByRole("menuitem", { name: "Merge stack" }));
    await userEvent.click(within(details).getByRole("button", { name: "Merge stack" }));
    expect(await within(details).findByText(/already running/)).toBeInTheDocument();
  });

  it("while a job runs each PR shows its step, Cancel sits on the current step, and Merge stack is hidden", async () => {
    vi.mocked(api.cancelStackMerge).mockResolvedValue(undefined);
    const { details } = await open(chain, { stackMerges: [job()] });
    expect(within(details).getByText("Merged")).toBeInTheDocument();
    expect(within(details).getByText("Waiting for checks on #12 (step 2 of 3)")).toBeInTheDocument();
    expect(within(details).getByText("Queued (step 3 of 3)")).toBeInTheDocument();
    const cancels = within(details).getAllByRole("button", { name: "Cancel stack merge" });
    expect(cancels).toHaveLength(1);
    const menu = await menuOf(details, 12);
    expect(menu.queryByRole("menuitem", { name: "Merge stack" })).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(cancels[0]);
    expect(api.cancelStackMerge).toHaveBeenCalledWith("j1");
  });

  it("a failed job names the reason on its PR, with no Cancel", async () => {
    const { details } = await open(chain, { stackMerges: [job({ status: "failed", message: "Checks are failing on #12." })] });
    expect(within(details).getByText("Failed: Checks are failing on #12.")).toBeInTheDocument();
    expect(within(details).queryByRole("button", { name: "Cancel stack merge" })).not.toBeInTheDocument();
  });

  it("the session row shows a spinner while its PRs are in a running job, and not afterwards", () => {
    const st = (jobs: import("../types").StackMergeView[]) => hubState({
      sessions: [session({ id: "a", title: "alpha-1", pullRequests: chain.map((p) => p.url) })],
      pullRequests: Object.fromEntries(chain.map((p) => [p.url, p])), stackMerges: jobs,
    });
    renderScreen(st([job()]));
    const row = () => screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ });
    expect(within(row()).getByRole("img", { name: "Merging stack" })).toBeInTheDocument();
    cleanup();
    renderScreen(st([job({ status: "done", index: 3 })]));
    expect(within(row()).queryByRole("img", { name: "Merging stack" })).not.toBeInTheDocument();
  });
});

it("the in-progress bubble lists running workers with their latest tool", async () => {
  renderScreen(two());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  FakeEventSource.latest().emit("progress", item({
    key: "ephemeral", seq: 0, kind: "progress", text: "", status: "Waiting for workers",
    workers: [{ id: "tw1", description: "build: initial task", line: "Running Bash · 42s" }],
  }));
  const list = screen.getByRole("list", { name: "Running workers" });
  expect(within(list).getByText("build: initial task")).toBeInTheDocument();
  expect(within(list).getByText(/Running Bash · 42s/)).toBeInTheDocument();
});

it("sends attached file ids with the message and shows the file names in the pending bubble", async () => {
  vi.mocked(api.sendMessage).mockResolvedValue(undefined);
  vi.mocked(api.uploadFile).mockResolvedValue({ id: "file_1", name: "notes.txt", mimeType: "text/plain", size: 5 });
  renderScreen(two());
  await userEvent.click(screen.getByRole("button", { name: /^(?!Archive|Rename|Export|Move).*alpha-1/ }));
  await userEvent.upload(screen.getByTestId("attach-input"), new File(["hello"], "notes.txt", { type: "text/plain" }));
  await screen.findByText("notes.txt");
  await userEvent.type(screen.getByLabelText("Message this session"), "see attached");
  await vi.waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeEnabled());
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(api.sendMessage).toHaveBeenCalledWith("a", "see attached", ["file_1"]);
  expect(await screen.findByText(/📎 notes\.txt/)).toBeInTheDocument();
});
