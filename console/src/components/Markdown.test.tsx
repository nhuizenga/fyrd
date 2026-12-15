import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RepoLinkContext } from "../autolink";
import Markdown from "./Markdown";

const refs = { repos: ["acme/sieve"], branches: ["fyrd/foo-1"], pullRequests: [] };
const renderMd = (text: string) => render(<RepoLinkContext.Provider value={refs}><Markdown text={text} /></RepoLinkContext.Provider>);

describe("Markdown autolinks", () => {
  it("renders PR, commit and branch references as external anchors", () => {
    renderMd("PR #12 at a1b2c3d on `fyrd/foo-1`, **bold #13**");
    expect(screen.getByRole("link", { name: "#12" })).toHaveAttribute("href", "https://github.com/acme/sieve/pull/12");
    expect(screen.getByRole("link", { name: "a1b2c3d" })).toHaveAttribute("href", "https://github.com/acme/sieve/commit/a1b2c3d");
    const branch = screen.getByRole("link", { name: "fyrd/foo-1" });
    expect(branch).toHaveAttribute("href", "https://github.com/acme/sieve/tree/fyrd/foo-1");
    expect(branch).toHaveAttribute("target", "_blank");
    expect(branch).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByRole("link", { name: "#13" })).toBeInTheDocument();
  });
  it("does not nest anchors or touch fenced code and existing links", () => {
    const { container } = renderMd("[see #5](https://example.com) and https://github.com/acme/sieve/pull/6\n\n```\n#7 fyrd/foo-1\n```");
    expect(container.querySelector("a a")).toBeNull();
    expect(screen.queryByRole("link", { name: "#7" })).toBeNull();
    expect(container.querySelector("pre a")).toBeNull();
    expect(screen.getByRole("link", { name: "see #5" })).toHaveAttribute("href", "https://example.com");
  });
  it("links nothing without repository context", () => {
    render(<Markdown text="PR #12" />);
    expect(screen.queryByRole("link")).toBeNull();
  });
  it("does not run injected HTML or javascript: links", () => {
    const { container } = renderMd("<img src=x onerror=alert(1)> [x](javascript:alert(1)) fyrd/<b>x</b>");
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
  });
  it("links references in several repositories to the repo the session data points at", () => {
    const multi = {
      repos: ["acme/a", "acme/b"], branches: [], pullRequests: ["https://github.com/acme/b/pull/7"],
      prBranches: [{ url: "https://github.com/acme/b/pull/7", head: "team/topic-x" }],
    };
    render(<RepoLinkContext.Provider value={multi}><Markdown text="#7 and #8, team/topic-x at a1b2c3d" /></RepoLinkContext.Provider>);
    expect(screen.getByRole("link", { name: "#7" })).toHaveAttribute("href", "https://github.com/acme/b/pull/7");
    expect(screen.getByRole("link", { name: "#8" })).toHaveAttribute("href", "https://github.com/acme/a/pull/8");
    expect(screen.getByRole("link", { name: "team/topic-x" })).toHaveAttribute("href", "https://github.com/acme/b/tree/team/topic-x");
    expect(screen.getByRole("link", { name: "a1b2c3d" })).toHaveAttribute("href", "https://github.com/acme/a/commit/a1b2c3d");
  });
});
