import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "./api";
import Markdown from "./components/Markdown";
import type { RepoRefs } from "./autolink";
import { DEBOUNCE_MS, RETRY_MS, VerifiedRefs } from "./useVerifiedBranches";
import { FakeEventSource, item } from "./test/fakeEventSource";
import { clearTranscriptCache, useTranscript } from "./useTranscript";

vi.mock("./api");

const REFS: RepoRefs = { repos: ["acme/sieve"], branches: [], pullRequests: [] };
const GH = "https://github.com/acme/sieve";

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const ui = (texts: string[], sessionId = "s1") => (
  <VerifiedRefs key={sessionId} sessionId={sessionId} refs={REFS}>
    {texts.map((t, i) => <Markdown key={i} text={t} />)}
  </VerifiedRefs>
);

describe("VerifiedRefs", () => {
  it("renders the text unlinked at once, then links the names the server confirms", async () => {
    vi.mocked(api.branches).mockResolvedValue({ repos: { "acme/sieve": ["team/topic-x"] }, complete: true });
    render(ui(["on team/topic-x and team/missing"]));
    expect(screen.getByText(/team\/topic-x and team\/missing/)).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
    expect(api.branches).not.toHaveBeenCalled(); // debounced

    await tick(DEBOUNCE_MS);
    expect(api.branches).toHaveBeenCalledWith("s1", ["team/topic-x", "team/missing"]);
    expect(screen.getByRole("link", { name: "team/topic-x" })).toHaveAttribute("href", `${GH}/tree/team/topic-x`);
    expect(screen.queryByRole("link", { name: "team/missing" })).toBeNull();
  });

  it("batches the candidates of several messages into one request", async () => {
    vi.mocked(api.branches).mockResolvedValue({ repos: { "acme/sieve": [] }, complete: true });
    render(ui(["a team/one", "b my-two", "c `staging`", "d team/one again"]));
    await tick(DEBOUNCE_MS);
    expect(api.branches).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.branches).mock.calls[0][1].sort()).toEqual(["my-two", "staging", "team/one"]);
  });

  it("asks only 30 names at a time, then the rest", async () => {
    vi.mocked(api.branches).mockResolvedValue({ repos: { "acme/sieve": [] }, complete: true });
    render(ui([Array.from({ length: 40 }, (_, i) => `team/n${i}`).join(" ")]));
    await tick(DEBOUNCE_MS);
    await tick(DEBOUNCE_MS);
    expect(vi.mocked(api.branches).mock.calls.map((c) => c[1].length)).toEqual([30, 10]);
  });

  it("with several repos asks floor(60 / repos) names at a time, so the server's 60 checks cover every name in every repo", async () => {
    vi.mocked(api.branches).mockResolvedValue({ repos: {}, complete: true });
    const refs: RepoRefs = { repos: ["acme/a", "acme/b", "acme/c"], branches: [], pullRequests: [] };
    render(
      <VerifiedRefs sessionId="s1" refs={refs}>
        <Markdown text={Array.from({ length: 45 }, (_, i) => `team/n${i}`).join(" ")} />
      </VerifiedRefs>,
    );
    await tick(DEBOUNCE_MS);
    await tick(DEBOUNCE_MS);
    await tick(DEBOUNCE_MS);
    expect(vi.mocked(api.branches).mock.calls.map((c) => c[1].length)).toEqual([20, 20, 5]);
  });

  it("counts the repos a session's PR URLs name too, case-insensitively, when sizing a request", async () => {
    // The server checks the session's repos and its PR URLs' repos (acme/a, acme/b, acme/c here: ACME/A is acme/a), so floor(60 / 3) = 20.
    vi.mocked(api.branches).mockResolvedValue({ repos: {}, complete: true });
    const refs: RepoRefs = {
      repos: ["acme/a"],
      branches: [],
      pullRequests: ["https://github.com/acme/b/pull/1", "https://github.com/ACME/A/pull/2", "https://github.com/acme/c/pull/3"],
    };
    render(
      <VerifiedRefs sessionId="s1" refs={refs}>
        <Markdown text={Array.from({ length: 45 }, (_, i) => `team/n${i}`).join(" ")} />
      </VerifiedRefs>,
    );
    await tick(DEBOUNCE_MS);
    await tick(DEBOUNCE_MS);
    await tick(DEBOUNCE_MS);
    expect(vi.mocked(api.branches).mock.calls.map((c) => c[1].length)).toEqual([20, 20, 5]);
  });

  it("does not ask again about a name it already has an answer for", async () => {
    vi.mocked(api.branches).mockResolvedValue({ repos: { "acme/sieve": [] }, complete: true });
    const { rerender } = render(ui(["team/one"]));
    await tick(DEBOUNCE_MS);
    rerender(ui(["team/one", "and again team/one"]));
    await tick(5 * DEBOUNCE_MS);
    expect(api.branches).toHaveBeenCalledTimes(1);
  });

  it("an unavailable endpoint changes nothing: no links, no error, one retry after the wait", async () => {
    vi.mocked(api.branches).mockRejectedValue(Object.assign(new Error("503"), { status: 503 }));
    const { container, rerender } = render(ui(["on team/topic-x"]));
    const before = container.innerHTML;
    await tick(DEBOUNCE_MS);
    expect(api.branches).toHaveBeenCalledTimes(1);
    expect(container.innerHTML).toBe(before);

    rerender(ui(["on team/topic-x", "again"]));
    await tick(DEBOUNCE_MS);
    expect(api.branches).toHaveBeenCalledTimes(1); // too soon

    await tick(RETRY_MS);
    rerender(ui(["on team/topic-x", "again!"]));
    await tick(DEBOUNCE_MS);
    expect(api.branches).toHaveBeenCalledTimes(2);
  });

  it("an incomplete answer links what was found and offers the unknown names again later", async () => {
    vi.mocked(api.branches).mockResolvedValue({ repos: { "acme/sieve": ["team/a"] }, complete: false });
    const { rerender } = render(ui(["team/a team/b"]));
    await tick(DEBOUNCE_MS);
    expect(screen.getByRole("link", { name: "team/a" })).toBeInTheDocument();
    await tick(RETRY_MS);
    vi.mocked(api.branches).mockResolvedValue({ repos: { "acme/sieve": ["team/a", "team/b"] }, complete: true });
    rerender(ui(["team/a team/b", "more"]));
    await tick(DEBOUNCE_MS);
    expect(vi.mocked(api.branches).mock.calls[1][1]).toEqual(["team/b"]);
    expect(screen.getByRole("link", { name: "team/b" })).toBeInTheDocument();
  });

  it("a one-word name of letters in plain text stays unlinked even when the server says it exists", async () => {
    vi.mocked(api.branches).mockResolvedValue({ repos: { "acme/sieve": ["develop"] }, complete: true });
    render(ui(["merge into develop, or into `develop`"]));
    await tick(DEBOUNCE_MS);
    expect(api.branches).toHaveBeenCalledWith("s1", ["develop"]); // only the code span was offered
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute("href", `${GH}/tree/develop`);
    expect(links[0].querySelector("code")).not.toBeNull();
  });

  it("sends nothing when no text offers a candidate, and nothing after unmount", async () => {
    const { unmount } = render(ui(["plain words and #4 and fyrd/known-prefix"]));
    await tick(DEBOUNCE_MS);
    expect(api.branches).not.toHaveBeenCalled();
    render(ui(["team/late"], "s2")).unmount();
    unmount();
    await tick(DEBOUNCE_MS);
    expect(api.branches).not.toHaveBeenCalled();
  });

  it("stops after 150 names for one session", async () => {
    vi.mocked(api.branches).mockResolvedValue({ repos: { "acme/sieve": [] }, complete: true });
    render(ui([Array.from({ length: 200 }, (_, i) => `team/n${i}`).join(" ")]));
    for (let i = 0; i < 10; i++) await tick(DEBOUNCE_MS);
    expect(vi.mocked(api.branches).mock.calls.reduce((n, c) => n + c[1].length, 0)).toBe(150);
  });

  it("sends file-path-like candidates too, and links only the ones the server confirms", async () => {
    vi.mocked(api.branches).mockResolvedValue({ repos: { "acme/sieve": ["docs/x", "dependabot/npm_and_yarn/foo-1.2"] }, complete: true });
    render(ui(["see docs/x, src/a.ts and dependabot/npm_and_yarn/foo-1.2"]));
    await tick(DEBOUNCE_MS);
    expect(api.branches).toHaveBeenCalledWith("s1", ["docs/x", "src/a.ts", "dependabot/npm_and_yarn/foo-1.2"]);
    expect(screen.getByRole("link", { name: "docs/x" })).toHaveAttribute("href", `${GH}/tree/docs/x`);
    expect(screen.getByRole("link", { name: "dependabot/npm_and_yarn/foo-1.2" })).toHaveAttribute("href", `${GH}/tree/dependabot/npm_and_yarn/foo-1.2`);
    expect(screen.queryByRole("link", { name: "src/a.ts" })).toBeNull();
  });

  it("file-path-like text cannot use up the cap: ordinary names are still sent, after at most 50 path-like ones", async () => {
    vi.mocked(api.branches).mockResolvedValue({ repos: { "acme/sieve": [] }, complete: true });
    const paths = Array.from({ length: 120 }, (_, i) => `src/f${i}.ts`).join(" ");
    const names = Array.from({ length: 120 }, (_, i) => `team/n${i}`).join(" ");
    render(ui([paths, names]));
    for (let i = 0; i < 10; i++) await tick(DEBOUNCE_MS);
    const sent = vi.mocked(api.branches).mock.calls.flatMap((c) => c[1]);
    expect(sent).toHaveLength(150);
    expect(sent.filter((n) => n.startsWith("src/"))).toHaveLength(50);
    expect(sent.filter((n) => n.startsWith("team/"))).toHaveLength(100);
    expect(sent.slice(0, 30).every((n) => n.startsWith("team/"))).toBe(true);
  });

  it("makes no request when the session has no repos and no PRs", async () => {
    const none: RepoRefs = { repos: [], branches: [], pullRequests: [] };
    render(<VerifiedRefs sessionId="s1" refs={none}><Markdown text="on team/topic-x and docs/x" /></VerifiedRefs>);
    await tick(DEBOUNCE_MS * 3);
    expect(api.branches).not.toHaveBeenCalled();
  });

  it("asks when the session has only a PR", async () => {
    vi.mocked(api.branches).mockResolvedValue({ repos: {}, complete: true });
    const prOnly: RepoRefs = { repos: [], branches: [], pullRequests: ["https://github.com/acme/sieve/pull/3"] };
    render(<VerifiedRefs sessionId="s1" refs={prOnly}><Markdown text="on team/topic-x" /></VerifiedRefs>);
    await tick(DEBOUNCE_MS);
    expect(api.branches).toHaveBeenCalledTimes(1);
  });
});

describe("switching sessions", () => {
  // The session view feeds `useTranscript`'s items to a `VerifiedRefs` keyed by the session id. The first render after a switch used
  // to hold the previous session's items, so the new provider was offered the previous session's names and the new session's first
  // request carried them.
  function View({ id }: { id: string }) {
    const t = useTranscript(id);
    return (
      <VerifiedRefs key={id} sessionId={id} refs={REFS}>
        {t.items.map((i) => <Markdown key={i.key} text={i.text ?? ""} />)}
      </VerifiedRefs>
    );
  }

  it("a session's first request carries only that session's candidates", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    FakeEventSource.instances = [];
    clearTranscriptCache();
    vi.mocked(api.branches).mockResolvedValue({ repos: { "acme/sieve": [] }, complete: true });
    const { rerender } = render(<View id="a" />);
    act(() => FakeEventSource.latest().emit("item", item({ text: "see team/onlyA" })));
    await tick(DEBOUNCE_MS);
    expect(api.branches).toHaveBeenLastCalledWith("a", ["team/onlyA"]);

    rerender(<View id="b" />);
    act(() => FakeEventSource.latest().emit("item", item({ text: "and team/onlyB" })));
    await tick(DEBOUNCE_MS);
    expect(vi.mocked(api.branches).mock.calls.map((c) => [c[0], c[1]])).toEqual([["a", ["team/onlyA"]], ["b", ["team/onlyB"]]]);
    vi.unstubAllGlobals();
  });
});
