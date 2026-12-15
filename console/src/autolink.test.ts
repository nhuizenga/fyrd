import { describe, expect, it } from "vitest";
import { branchCandidate, pathLike, refUrl, refsForSession, remarkAutolink, type RepoRefs } from "./autolink";

const ONE: RepoRefs = { repos: ["acme/sieve"], branches: ["fyrd/foo-1", "main", "release-2"], pullRequests: [] };
const GH = "https://github.com/acme/sieve";

/** Runs the plugin over a single paragraph of text and returns [text, url|null] pairs. */
function run(text: string, refs = ONE) {
  const tree = { type: "root", children: [{ type: "paragraph", children: [{ type: "text", value: text }] }] };
  remarkAutolink(refs)(tree);
  return tree.children[0].children.map((n: { type: string; value?: string; url?: string; children?: { value: string }[] }) =>
    n.type === "link" ? [n.children![0].value, n.url] : [n.value, null]);
}
const links = (text: string, refs = ONE) => run(text, refs).filter(([, u]) => u).map(([t, u]) => [t, u]);

describe("#N pull request references", () => {
  it.each([
    ["#12", "#12"],
    ["see #12", "#12"],
    ["PR #12 is up", "#12"],
    ["(#12)", "#12"],
    ["[#12]", "#12"],
    ["done in #12.", "#12"],
    ["#12, #13", "#12"],
    ["fixes:#12", "#12"],
    ["（#12）", "#12"],
    ["end #12", "#12"],
  ])("links %s", (text, token) => {
    expect(links(text)).toContainEqual([token, `${GH}/pull/${token.slice(1)}`]);
  });
  it("links several per line", () => {
    expect(links("#1 and #22, then (#333)").map(([t]) => t)).toEqual(["#1", "#22", "#333"]);
  });
  it("keeps the surrounding text", () => {
    expect(run("(#12)")).toEqual([["(", null], ["#12", `${GH}/pull/12`], [")", null]]);
  });
  it.each(["foo#12", "a/#12", "&#38;", "#12abc", "# 12", "#", "#12345678", "a #1_x"])("does not link %s", (t) => {
    expect(links(t)).toEqual([]);
  });
  it("links an explicit owner/repo#N, even with no context", () => {
    expect(links("see other/repo#5 now", { repos: [], branches: [], pullRequests: [] })).toEqual([["other/repo#5", "https://github.com/other/repo/pull/5"]]);
  });
  it("does not guess a repo without context", () => {
    expect(links("#12", { repos: [], branches: [], pullRequests: [] })).toEqual([]);
  });
  it("with several repos, uses the repo whose session PR has the number, else the primary repo", () => {
    const refs: RepoRefs = { repos: ["acme/a", "acme/b"], branches: [], pullRequests: ["https://github.com/acme/b/pull/7"] };
    expect(links("#7 and #8", refs)).toEqual([["#7", "https://github.com/acme/b/pull/7"], ["#8", "https://github.com/acme/a/pull/8"]]);
  });
  it("with the same number in two repos, the primary one wins", () => {
    const urls = ["https://github.com/acme/b/pull/7", "https://github.com/acme/a/pull/7"];
    expect(links("#7", { repos: ["acme/a", "acme/b"], branches: [], pullRequests: urls })).toEqual([["#7", "https://github.com/acme/a/pull/7"]]);
    expect(links("#7", { repos: ["acme/b", "acme/a"], branches: [], pullRequests: urls })).toEqual([["#7", "https://github.com/acme/b/pull/7"]]);
  });
  it("with no session repos, the repo of the last listed PR is the primary", () => {
    const refs: RepoRefs = { repos: [], branches: [], pullRequests: ["https://github.com/acme/a/pull/1", "https://github.com/acme/b/pull/2"] };
    expect(links("#9", refs)).toEqual([["#9", "https://github.com/acme/b/pull/9"]]);
    expect(links("#1", refs)).toEqual([["#1", "https://github.com/acme/a/pull/1"]]);
  });
});

describe("commit hashes", () => {
  const long = "0123456789abcdef0123456789abcdef01234567";
  it("links 7 to 12 hex characters with a digit and a letter, and 40 hex", () => {
    expect(links("fixed in a1b2c3d")).toEqual([["a1b2c3d", `${GH}/commit/a1b2c3d`]]);
    expect(links("(abcdef123456).")).toEqual([["abcdef123456", `${GH}/commit/abcdef123456`]]);
    expect(links(`at ${long}`)).toEqual([[long, `${GH}/commit/${long}`]]);
    expect(links("a".repeat(40))).toEqual([["a".repeat(40), `${GH}/commit/${"a".repeat(40)}`]]);
  });
  it("links both halves of a commit range, and a hash after a colon", () => {
    expect(links("see abc1234..def5678 now")).toEqual([["abc1234", `${GH}/commit/abc1234`], ["def5678", `${GH}/commit/def5678`]]);
    expect(links("abc1234...def5678.")).toEqual([["abc1234", `${GH}/commit/abc1234`], ["def5678", `${GH}/commit/def5678`]]);
    expect(run("a abc1234..def5678!").map(([t]) => t).join("")).toBe("a abc1234..def5678!");
    expect(links("sha:abc1234")).toEqual([["abc1234", `${GH}/commit/abc1234`]]);
    expect(links("commit:abc1234,")).toEqual([["abc1234", `${GH}/commit/abc1234`]]);
  });
  it.each(["http://host:1234567", "host:1234567", "a@abc1234", "a@b.c:abc1234x", "abc1234..1234567", "abc1234..x", "1234567..9876543", "a:b/c-1", "fe80::1"])(
    "does not link a port, an email or a non-commit range: %s", (t) => { expect(links(t)).toEqual([]); });
  it.each(["1234567", "deadbeef", "decade", "abcdef", "a1b2c3", "a1b2c3d4e5f6a", "1e100000", "A1B2C3D", "a1b2c3d-foo", "v1.a1b2c3d", "x/a1b2c3d"])(
    "does not link %s", (t) => { expect(links(t)).toEqual([]); });
});

describe("branch names", () => {
  it("links prefixed names and the session's own branches", () => {
    expect(links("pushed fyrd/foo-1.")).toEqual([["fyrd/foo-1", `${GH}/tree/fyrd/foo-1`]]);
    expect(links("on feature/x and fix/a.b_c")).toEqual([
      ["feature/x", `${GH}/tree/feature/x`], ["fix/a.b_c", `${GH}/tree/fix/a.b_c`]]);
    expect(links("from release-2 branch")).toEqual([["release-2", `${GH}/tree/release-2`]]);
    expect(links("(fyrd/a/b)")).toEqual([["fyrd/a/b", `${GH}/tree/fyrd/a/b`]]);
  });
  it("links a plain word like main only when it is a whole inline code span", () => {
    expect(links("merge into main now")).toEqual([]);
    expect(refUrl("main", ONE, true)).toBe(`${GH}/tree/main`);
    expect(refUrl("develop", ONE, true)).toBeNull();
  });
  it.each(["src/foo.ts", "docs/plans/x.md", "and/or", "docs/fyrd/foo", "github.com/acme/sieve", "https://github.com/fyrd/x", "a@fyrd/x", "fyrd/../x", "fyrd//x"])(
    "does not link %s", (t) => { expect(links(t)).toEqual([]); });
  it("needs a repo", () => {
    expect(links("fyrd/foo-1", { repos: [], branches: [], pullRequests: [] })).toEqual([]);
  });
});

describe("several repositories", () => {
  const MULTI: RepoRefs = {
    repos: ["acme/a", "acme/b"],
    branches: ["fyrd/mine"],
    pullRequests: ["https://github.com/acme/b/pull/7", "https://github.com/acme/a/pull/3"],
    prBranches: [
      { url: "https://github.com/acme/b/pull/7", head: "fyrd/in-b", base: "develop" },
      { url: "https://github.com/acme/a/pull/3", head: "fyrd/in-a", base: "main" },
    ],
  };
  it("sends a branch to the repo whose PR has it as head or base", () => {
    expect(links("fyrd/in-b and fyrd/in-a", MULTI)).toEqual([
      ["fyrd/in-b", "https://github.com/acme/b/tree/fyrd/in-b"], ["fyrd/in-a", "https://github.com/acme/a/tree/fyrd/in-a"]]);
    expect(refUrl("develop", MULTI, true)).toBe("https://github.com/acme/b/tree/develop");
  });
  it("sends a branch with no evidence, and any commit, to the primary repo", () => {
    expect(links("fyrd/mine and fyrd/other", MULTI)).toEqual([
      ["fyrd/mine", "https://github.com/acme/a/tree/fyrd/mine"], ["fyrd/other", "https://github.com/acme/a/tree/fyrd/other"]]);
    expect(links("fixed in a1b2c3d", MULTI)).toEqual([["a1b2c3d", "https://github.com/acme/a/commit/a1b2c3d"]]);
  });
  it("links a PR head that has no known prefix, and not an ordinary word", () => {
    const refs: RepoRefs = { ...MULTI, prBranches: [{ url: "https://github.com/acme/b/pull/7", head: "team/topic-x" }] };
    expect(links("on team/topic-x", refs)).toEqual([["team/topic-x", "https://github.com/acme/b/tree/team/topic-x"]]);
    expect(links("on team/other", refs)).toEqual([]);
    const word: RepoRefs = { ...MULTI, prBranches: [{ url: "https://github.com/acme/b/pull/7", base: "develop" }] };
    expect(links("we develop it", word)).toEqual([]);
  });
  it("ignores a PR branch whose URL is not a pull request URL", () => {
    expect(links("team/x", { ...MULTI, prBranches: [{ url: "https://evil.test/a/b/pull/1", head: "team/x" }] })).toEqual([]);
  });
});

describe("refsForSession", () => {
  const s = { repo: "a/b", branch: "x", pullRequests: ["https://github.com/a/b/pull/1"] };
  it("falls back to the single repo and branch, and takes PR heads from statuses", () => {
    const refs = refsForSession(s, (u) => (u.endsWith("/1") ? { head: "h", base: "main" } : undefined));
    expect(refs).toMatchObject({ repos: ["a/b"], branches: ["x"], prBranches: [{ url: s.pullRequests[0], head: "h", base: "main" }] });
    expect(refsForSession({ ...s, repos: ["c/d", "a/b"], branches: ["y", "z"] }).repos).toEqual(["c/d", "a/b"]);
    expect(refsForSession({ repo: null, branch: null, pullRequests: [] })).toMatchObject({ repos: [], branches: [] });
  });
});

describe("trust boundary", () => {
  it("only builds github.com URLs from validated, encoded pieces", () => {
    expect(refUrl("fyrd/a%2Fb", ONE)).toBeNull();
    expect(refUrl("fyrd/x?y", ONE)).toBeNull();
    expect(refUrl("fyrd/a.lock", ONE)).toBeNull();
    expect(refUrl("#1", { repos: ["javascript:alert(1)//x"], branches: [], pullRequests: [] })).toBeNull();
    expect(refUrl("#1", { repos: ["a/b/c"], branches: [], pullRequests: [] })).toBeNull();
    expect(refUrl("evil.com/x#1", ONE)).toBeNull();
    expect(refUrl("-x/y#1", ONE)).toBeNull();
    for (const t of ["fyrd/a'b", "fyrd/<x>", "fyrd/a b"]) expect(refUrl(t, ONE)).toBeNull();
    expect(refUrl("fyrd/ü", ONE)).toBeNull();
  });
});

describe("numbers that read as hex commits", () => {
  it.each(["1e10e10", "12e3e4e5", "1e100000", "0e1e2e3e4", "1e1e1e1e1"])("%s is a number, not a commit", (t) => {
    expect(links(t)).toEqual([]);
    expect(links(`see ${t} now`)).toEqual([]);
    expect(refUrl(t, ONE, true)).toBeNull();
    expect(branchCandidate(t, ONE)).toBeNull();
  });
  it.each(["1e10e1a", "1e1a2b3", "12e3e4f", "e1e2e3e4f", "a1e10e10"])("%s has a letter other than the exponent marks, so it still links", (t) => {
    expect(links(t)).toEqual([[t, `${GH}/commit/${t}`]]);
  });
});

describe("the colon rule (after `:` only a commit or a commit range links)", () => {
  // Deleting the `continue` in splitText makes `ref:fyrd/foo-1` and `x:release-2` link as branches and `a:b/c-1`, `k:my-topic` candidates.
  it.each(["ref:fyrd/foo-1", "x:release-2", "a:b/c-1", "k:my-topic"])("%s does not link as a branch", (t) => {
    expect(links(t)).toEqual([]);
  });
  it.each(["a:b/c-1", "k:my-topic", "ref:team/topic-x"])("%s makes no candidate", (t) => {
    const seen: string[][] = [];
    remarkAutolink(ONE, (n) => seen.push(n))({ type: "root", children: [{ type: "paragraph", children: [{ type: "text", value: t }] }] } as never);
    expect(seen).toEqual([]);
  });
  it("still links a commit after a colon, and a plain name without one is still a candidate", () => {
    expect(links("sha:abc1234")).toEqual([["abc1234", `${GH}/commit/abc1234`]]);
    const seen: string[][] = [];
    remarkAutolink(ONE, (n) => seen.push(n))({ type: "root", children: [{ type: "paragraph", children: [{ type: "text", value: "k my-topic" }] }] } as never);
    expect(seen).toEqual([["my-topic"]]);
  });
});

describe("structure", () => {
  it("links both halves of a commit range that is a whole inline code span, and nothing else in a span", () => {
    const code = (value: string) => {
      const t = { type: "root", children: [{ type: "paragraph", children: [{ type: "inlineCode", value }] }] };
      remarkAutolink(ONE)(t as never);
      return t.children[0].children as { type: string; url?: string; value?: string; children?: { type: string; value: string }[] }[];
    };
    expect(code("abc1234..def5678")).toEqual([
      { type: "link", url: `${GH}/commit/abc1234`, children: [{ type: "inlineCode", value: "abc1234" }] },
      { type: "inlineCode", value: ".." },
      { type: "link", url: `${GH}/commit/def5678`, children: [{ type: "inlineCode", value: "def5678" }] },
    ]);
    expect(code("abc1234...def5678").map((n) => n.type)).toEqual(["link", "inlineCode", "link"]);
    // A single hash in a span links as before.
    expect(code("abc1234")).toEqual([{ type: "link", url: `${GH}/commit/abc1234`, children: [{ type: "inlineCode", value: "abc1234" }] }]);
    // Not a range of two commits, or more than a range: the span stays as it is.
    for (const v of ["abc1234..1234567", "git diff abc1234..def5678", "abc1234..x", "1e10e10..def5678"]) {
      expect(code(v)).toEqual([{ type: "inlineCode", value: v }]);
    }
  });

  const tree = (children: unknown[]) => ({ type: "root", children: [{ type: "paragraph", children }] });
  it("never nests inside an existing link, code, image or link reference", () => {
    const t = tree([
      { type: "link", url: "https://x.test", children: [{ type: "text", value: "#1 fyrd/x" }] },
      { type: "linkReference", children: [{ type: "text", value: "#2" }] },
      { type: "image", alt: "#3" },
      { type: "inlineCode", value: "#4 and more" },
    ]);
    remarkAutolink(ONE)(t as never);
    expect(JSON.stringify(t)).not.toContain(`${GH}`);
  });
  it("links inside emphasis and an inline code span that is only a reference", () => {
    const t = tree([
      { type: "emphasis", children: [{ type: "text", value: "see #9" }] },
      { type: "inlineCode", value: "fyrd/foo-1" },
      { type: "inlineCode", value: "git log" },
    ]);
    remarkAutolink(ONE)(t as never);
    const kids = t.children[0].children as { type: string; url?: string; children?: { type: string }[] }[];
    expect(kids[0].children!.some((c) => c.type === "link")).toBe(true);
    expect(kids[1]).toMatchObject({ type: "link", url: `${GH}/tree/fyrd/foo-1`, children: [{ type: "inlineCode" }] });
    expect(kids[2].type).toBe("inlineCode");
  });
});

describe("branch candidates (names to verify with the server)", () => {
  const cand = (t: string, code = false) => branchCandidate(t, ONE, code);
  it.each(["team/topic-x", "alice/wip", "my-topic", "my_topic", "topic2", "v2-rewrite", "my.branch",
    "docs/x", "src/index.ts", "docs/plans/x", "console/src", "api/hub/state", // directory prefixes and file-like names: sent, linked only if verified
    "dependabot/npm_and_yarn/foo-1.2", "package.json", "hotfix-1.2",
  ])("%s is a candidate in plain text", (t) => {
    expect(cand(t)).toBe(t);
  });
  it.each([
    "develop", "main", "staging", // letters only: an ordinary word in plain text, even if it exists
    "v1.2.3", "1.2", "12", "#12", "a1b2c3d", // files, versions, numbers, PRs, commits
    "a/../b", "a b", "fyrd/a?x", "x", "-x", // not a branch name
    "fyrd/foo-1", "release-2", // already linked
    "a".repeat(101),
  ])("%s is not", (t) => {
    expect(cand(t)).toBeNull();
  });
  it("file-path-like candidates are flagged for the lower-priority queue", () => {
    for (const t of ["src/a.ts", "docs/x", "dependabot/npm_and_yarn/foo-1.2", "package.json"]) expect(pathLike(t)).toBe(true);
    for (const t of ["team/topic-x", "my-topic", "alice/wip"]) expect(pathLike(t)).toBe(false);
  });
  it("verified file-path-like names link, unverified ones stay plain", () => {
    const names = ["docs/x", "dependabot/npm_and_yarn/foo-1.2"];
    const withVerified: RepoRefs = { ...ONE, verified: { "acme/sieve": names } };
    for (const n of names) {
      expect(refUrl(n, ONE)).toBeNull();
      expect(refUrl(n, withVerified)).toBe(`${GH}/tree/${n.split("/").map(encodeURIComponent).join("/")}`);
    }
    expect(refUrl("src/a.ts", withVerified)).toBeNull();
  });
  it("a one-word name of letters is a candidate only as a whole code span", () => {
    expect(cand("develop", true)).toBe("develop");
    expect(cand("main", true)).toBeNull(); // known already: it links, nothing to verify
  });
  it("the plugin reports each candidate once per text, never one inside a link or code block", () => {
    const tree = { type: "root", children: [
      { type: "paragraph", children: [
        { type: "text", value: "try team/topic-x and team/topic-x, my-topic and src/a/b and #4 and develop" },
        { type: "inlineCode", value: "staging" },
        { type: "inlineCode", value: "git log" },
        { type: "link", url: "https://x.test", children: [{ type: "text", value: "other-topic" }] },
      ] },
      { type: "code", value: "never/seen-here" },
    ] };
    const seen: string[][] = [];
    remarkAutolink(ONE, (n) => seen.push(n))(tree as never);
    expect(seen).toEqual([["team/topic-x", "my-topic", "src/a/b", "staging"]]);
  });
  it("reports nothing when there is nothing to verify", () => {
    const seen: string[][] = [];
    remarkAutolink(ONE, (n) => seen.push(n))({ type: "root", children: [{ type: "paragraph", children: [{ type: "text", value: "plain words, #4" }] }] } as never);
    expect(seen).toEqual([]);
  });
});

describe("verified branches", () => {
  const verified = (v: Record<string, string[]>, repos = ["acme/sieve"]): RepoRefs => ({ repos, branches: [], pullRequests: [], verified: v });
  it("link like a known branch, in the repo that has them", () => {
    const r = verified({ "acme/sieve": ["team/topic-x", "my-topic", "develop"] });
    expect(links("on team/topic-x and my-topic", r)).toEqual([
      ["team/topic-x", `${GH}/tree/team/topic-x`], ["my-topic", `${GH}/tree/my-topic`],
    ]);
  });
  it("a one-word name of letters links only as a code span, even when verified", () => {
    const r = verified({ "acme/sieve": ["develop"] });
    expect(links("merge into develop now", r)).toEqual([]);
    expect(refUrl("develop", r, true)).toBe(`${GH}/tree/develop`);
  });
  it("go to the repo that has them when the session has several", () => {
    const r = verified({ "acme/b": ["team/x"] }, ["acme/a", "acme/b"]);
    expect(refUrl("team/x", r)).toBe("https://github.com/acme/b/tree/team/x");
    expect(refUrl("team/y", r)).toBeNull();
  });
  it("are ignored for a repo that is not one of the session's, or is not a valid slug", () => {
    expect(refUrl("team/x", verified({ "evil/repo": ["team/x"] }))).toBeNull();
    expect(refUrl("team/x", verified({ "javascript:alert(1)//x": ["team/x"] }))).toBeNull();
  });
  it("still pass the name through the strict branch-name check", () => {
    expect(refUrl("team/a%2Fb", verified({ "acme/sieve": ["team/a%2Fb"] }))).toBeNull();
    expect(refUrl("team/a..b", verified({ "acme/sieve": ["team/a..b"] }))).toBeNull();
  });
});
