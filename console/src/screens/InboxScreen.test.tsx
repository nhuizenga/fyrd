import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import * as api from "../api";
import { FakeEventSource, item } from "../test/fakeEventSource";
import { hubState, notification, question, session } from "../test/fixtures";
import type { PullRequestStatus } from "../types";
import InboxScreen from "./InboxScreen";

vi.mock("../api");

beforeEach(() => {
  vi.resetAllMocks();
  window.location.hash = "";
});

const renderInbox = (qs = [question({ options: ["Apple", "Banana"] })]) => {
  const onChanged = vi.fn();
  render(<InboxScreen state={hubState({ questions: qs })} onChanged={onChanged} />);
  return onChanged;
};

it("empty shows caught up", () => {
  render(<InboxScreen state={hubState()} onChanged={vi.fn()} />);
  expect(screen.getByText("You're all caught up")).toBeInTheDocument();
});

it("option click answers", async () => {
  vi.mocked(api.answerQuestion).mockResolvedValue(undefined);
  const onChanged = renderInbox();
  await userEvent.click(screen.getByRole("button", { name: "Banana" }));
  expect(api.answerQuestion).toHaveBeenCalledWith("s1:r1:0", { choice: "Banana" });
  expect(onChanged).toHaveBeenCalled();
});

it("a free-text answer goes through the composer: Enter sends it, as for a message", async () => {
  vi.mocked(api.answerQuestion).mockResolvedValue(undefined);
  renderInbox();
  expect(screen.queryByRole("button", { name: "Other" })).not.toBeInTheDocument();
  await userEvent.type(screen.getByLabelText("Your answer"), "Something else{Enter}");
  expect(api.answerQuestion).toHaveBeenCalledWith("s1:r1:0", { text: "Something else" });
});

it("the Send button sends the typed answer", async () => {
  vi.mocked(api.answerQuestion).mockResolvedValue(undefined);
  renderInbox();
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  await userEvent.type(screen.getByLabelText("Your answer"), "Something else");
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(api.answerQuestion).toHaveBeenCalledWith("s1:r1:0", { text: "Something else" });
});

it("a question card shows Open session left of Send in the same row, and it opens the session", async () => {
  renderInbox();
  const open = screen.getByRole("button", { name: "Open session" });
  const send = screen.getByRole("button", { name: "Send" });
  expect(open.parentElement).toBe(send.parentElement);
  expect(open.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await userEvent.click(open);
  expect(window.location.hash).toBe("#/sessions/s1");
});

it("multi-select adds free text to the chosen labels", async () => {
  vi.mocked(api.answerQuestion).mockResolvedValue(undefined);
  renderInbox([question({ multiSelect: true, options: ["A", "B"] })]);
  await userEvent.click(screen.getByLabelText("A"));
  await userEvent.type(screen.getByLabelText("Your answer"), "Z");
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(api.answerQuestion).toHaveBeenCalledWith("s1:r1:0", { text: "A, Z" });
});

it("multi-select sends chosen labels joined", async () => {
  vi.mocked(api.answerQuestion).mockResolvedValue(undefined);
  renderInbox([question({ multiSelect: true, options: ["A", "B", "C"] })]);
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  await userEvent.click(screen.getByLabelText("A"));
  expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  await userEvent.click(screen.getByLabelText("C"));
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(api.answerQuestion).toHaveBeenCalledWith("s1:r1:0", { text: "A, C" });
});

it("409 shows no-longer-waiting message and an Open in claude.ai link", async () => {
  vi.mocked(api.answerQuestion).mockRejectedValue(new Error("This question is no longer waiting for an answer."));
  renderInbox();
  await userEvent.click(screen.getByRole("button", { name: "Apple" }));
  expect(await screen.findByText("This question is no longer waiting for an answer.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Open in claude.ai" })).toHaveAttribute("href", "https://claude.ai/code/s1");
});

it("a budget 409 on answer shows the server's reason, with no claude.ai link, and can be retried", async () => {
  vi.mocked(api.answerQuestion).mockRejectedValue(new Error("This session reached its daily spend limit."));
  renderInbox();
  await userEvent.click(screen.getByRole("button", { name: "Apple" }));
  expect(await screen.findByText("This session reached its daily spend limit.")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Open in claude.ai" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Apple" })).toBeEnabled();
});

it("a failed typed answer keeps its text in the box and shows the error", async () => {
  vi.mocked(api.answerQuestion).mockRejectedValue(new Error("This session reached its daily spend limit."));
  renderInbox();
  await userEvent.type(screen.getByLabelText("Your answer"), "Something else");
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByText("This session reached its daily spend limit.")).toBeInTheDocument();
  expect(screen.getByLabelText("Your answer")).toHaveValue("Something else");
});

it("card shows repo and age, and the live conversation above the answer buttons", async () => {
  const askedAt = new Date(Date.now() - 5 * 60_000).toISOString();
  render(
    <InboxScreen
      state={hubState({
        sessions: [session({ id: "s1", repo: "acme/web" })],
        questions: [question({ askedAt, toolUseId: "tu1" })],
      })}
      onChanged={vi.fn()}
    />,
  );
  expect(screen.getByText(/acme\/web/)).toBeInTheDocument();
  expect(screen.getByText(/5 minutes ago/)).toBeInTheDocument();
  expect(FakeEventSource.latest().url).toBe("/api/hub/sessions/s1/stream");
  FakeEventSource.latest().emit("item", item({ text: "Which DB should I use?" }));
  FakeEventSource.latest().emit("item", item({ kind: "question", text: "Which DB?", toolUseId: "tu1",
    questions: [{ question: "Which DB?", multiSelect: false, options: [{ label: "Postgres" }] }] }));
  const log = screen.getByRole("log", { name: "Conversation" });
  expect(log).toHaveTextContent("Which DB should I use?");
  // The pending question shows once, as answer buttons, not again in the conversation.
  expect(log).not.toHaveTextContent("Postgres");
  const answer = screen.getByRole("button", { name: "Postgres" });
  expect(log.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const toggle = screen.getByRole("button", { name: "Show whole conversation" });
  expect(log).not.toHaveClass("inbox-log-expanded");
  await userEvent.click(toggle);
  expect(log).toHaveClass("inbox-log-expanded");
  expect(toggle).toHaveAttribute("aria-expanded", "true");
});

it("202 marks the question answered and shows how many remain", async () => {
  vi.mocked(api.answerQuestion).mockResolvedValue({ waitingFor: 1 });
  renderInbox([
    question({ id: "s1:r1:0", question: "First?", options: ["Yes", "No"] }),
    question({ id: "s1:r1:1", question: "Second?", options: ["Red", "Blue"] }),
  ]);
  expect(screen.getAllByRole("region")).toHaveLength(1);
  await userEvent.click(screen.getAllByRole("button", { name: "Yes" })[0]);
  expect(api.answerQuestion).toHaveBeenCalledWith("s1:r1:0", { choice: "Yes" });
  expect(await screen.findByText("Answer the remaining 1 question(s) to send.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Yes" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Red" })).toBeInTheDocument();
});

describe("notifications", () => {
  const renderNotice = () => {
    const onChanged = vi.fn();
    render(<InboxScreen state={hubState({ sessions: [session({ repo: "acme/web" })], notifications: [notification()] })} onChanged={onChanged} />);
    return onChanged;
  };

  it("shows the headline, session and conversation, not the caught-up card", () => {
    renderNotice();
    const card = screen.getByRole("region", { name: "Notification from builder-ab12" });
    expect(card).toHaveTextContent("Who owns the titan-lens namespace?");
    expect(card).toHaveTextContent(/acme\/web/);
    expect(screen.queryByText("You're all caught up")).not.toBeInTheDocument();
    expect(FakeEventSource.latest().url).toBe("/api/hub/sessions/s1/stream");
  });

  it("Dismiss, Open session and Send share one row, in that order, and Open session navigates", async () => {
    renderNotice();
    const [dismiss, open, send] = ["Dismiss", "Open session", "Send"].map((name) => screen.getByRole("button", { name }));
    expect(screen.queryByRole("link", { name: "Open session" })).not.toBeInTheDocument();
    expect(dismiss.parentElement).toBe(send.parentElement);
    expect(open.parentElement).toBe(send.parentElement);
    expect(Array.from(send.parentElement!.children)).toEqual([dismiss, open, send]);
    await userEvent.click(open);
    expect(window.location.hash).toBe("#/sessions/s1");
  });

  it("reply sends an ordinary message to the session", async () => {
    vi.mocked(api.sendMessage).mockResolvedValue(undefined);
    const onChanged = renderNotice();
    await userEvent.type(screen.getByLabelText("Message this session"), "@servicetitan/lens{Enter}");
    expect(api.sendMessage).toHaveBeenCalledWith("s1", "@servicetitan/lens");
    expect(api.answerQuestion).not.toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalled();
  });

  it("dismiss clears it without a message", async () => {
    vi.mocked(api.dismissNotification).mockResolvedValue(undefined);
    const onChanged = renderNotice();
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(api.dismissNotification).toHaveBeenCalledWith("s1:r1");
    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalled();
  });

  it("a failed dismiss shows the error", async () => {
    vi.mocked(api.dismissNotification).mockRejectedValue(new Error("That notification is not showing."));
    renderNotice();
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That notification is not showing.");
  });
});

describe("GitHub references in the conversation", () => {
  const multi = session({
    repos: ["acme/web", "acme/api"], repo: "acme/web", branch: "fyrd/in-web",
    pullRequests: ["https://github.com/acme/api/pull/7"],
  });
  const apiPr: PullRequestStatus = {
    url: "https://github.com/acme/api/pull/7", number: 7, title: "T", state: "open", draft: false, checks: "passing", canMerge: true,
    base: "develop", head: "team/topic-x", checksPassed: 0, checksFailed: 0, checksPending: 0, failingCheck: null,
    review: "none", mergeable: "mergeable", mergeState: "clean",
  };
  const say = (text: string) => FakeEventSource.latest().emit("item", item({ text }));

  it("a notification links #N, commits and branches against the session's repos", () => {
    render(<InboxScreen state={hubState({ sessions: [multi], notifications: [notification()], pullRequests: { [apiPr.url]: apiPr } })} onChanged={vi.fn()} />);
    say("See #7 and #8 on team/topic-x at a1b2c3d");
    const log = screen.getByRole("log", { name: "Conversation" });
    expect(within(log).getByRole("link", { name: "#7" })).toHaveAttribute("href", "https://github.com/acme/api/pull/7");
    expect(within(log).getByRole("link", { name: "#8" })).toHaveAttribute("href", "https://github.com/acme/web/pull/8");
    expect(within(log).getByRole("link", { name: "team/topic-x" })).toHaveAttribute("href", "https://github.com/acme/api/tree/team/topic-x");
    expect(within(log).getByRole("link", { name: "a1b2c3d" })).toHaveAttribute("href", "https://github.com/acme/web/commit/a1b2c3d");
  });

  it("a question card links them too", () => {
    render(<InboxScreen state={hubState({ sessions: [session({ repo: "acme/web" })], questions: [question({ options: ["Yes"] })] })} onChanged={vi.fn()} />);
    say("Merge #12?");
    expect(within(screen.getByRole("log", { name: "Conversation" })).getByRole("link", { name: "#12" }))
      .toHaveAttribute("href", "https://github.com/acme/web/pull/12");
  });

  it("links a branch the server confirms exists in the session's repos, and only that one", async () => {
    vi.mocked(api.branches).mockResolvedValue({ repos: { "acme/web": ["team/other"], "acme/api": [] }, complete: true });
    render(<InboxScreen state={hubState({ sessions: [multi], notifications: [notification()], pullRequests: { [apiPr.url]: apiPr } })} onChanged={vi.fn()} />);
    say("Pushed team/other and team/missing");
    const log = screen.getByRole("log", { name: "Conversation" });
    expect(await within(log).findByRole("link", { name: "team/other" })).toHaveAttribute("href", "https://github.com/acme/web/tree/team/other");
    expect(within(log).queryByRole("link", { name: "team/missing" })).toBeNull();
    expect(api.branches).toHaveBeenCalledWith(multi.id, ["team/other", "team/missing"]);
  });

  it("keeps rendering when the branch check fails", async () => {
    vi.mocked(api.branches).mockRejectedValue(Object.assign(new Error("503"), { status: 503 }));
    render(<InboxScreen state={hubState({ sessions: [multi], notifications: [notification()] })} onChanged={vi.fn()} />);
    say("Pushed team/other and #8");
    await vi.waitFor(() => expect(api.branches).toHaveBeenCalled());
    const log = screen.getByRole("log", { name: "Conversation" });
    expect(within(log).getByRole("link", { name: "#8" })).toBeInTheDocument();
    expect(within(log).queryByRole("link", { name: "team/other" })).toBeNull();
    expect(within(log).getByText(/Pushed team\/other/)).toBeInTheDocument();
  });

  it("with no known session, only an explicit owner/repo#N links", () => {
    render(<InboxScreen state={hubState({ notifications: [notification()] })} onChanged={vi.fn()} />);
    say("#12 and other/repo#5");
    const links = within(screen.getByRole("log", { name: "Conversation" })).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["https://github.com/other/repo/pull/5"]);
  });
});
