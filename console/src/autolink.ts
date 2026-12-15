import { createContext } from "react";

/**
 * Turns GitHub references in message text into links: `#123` (PR or issue), commit hashes and branch names.
 * It runs as a remark plugin over markdown text nodes, so the links are rendered by React and never nest inside
 * an existing link, code block or image. See docs/plans/2026-12-15-autolinks.md.
 */

/**
 * What the text may refer to: the session's repositories (the first is its primary repo), its branches and its
 * pull request URLs (in the order the server lists them: see the plan), and the head and base branch of each PR the console has a status for.
 */
export interface RepoRefs {
  repos: string[];
  branches: string[];
  pullRequests: string[];
  prBranches?: { url: string; head?: string; base?: string }[];
  /** Branches the server confirmed exist, per repo (`owner/repo` as the session names it): see `useVerifiedBranches.tsx`. */
  verified?: Record<string, string[]>;
}

/** The refs for one session; `status` looks up a PR's head and base from whatever statuses the console holds. */
export function refsForSession(
  s: { repo: string | null; branch: string | null; repos?: string[]; branches?: string[]; pullRequests: string[] },
  status: (url: string) => { head?: string; base?: string } | undefined = () => undefined,
): RepoRefs {
  const prBranches: NonNullable<RepoRefs["prBranches"]> = [];
  for (const url of s.pullRequests) {
    const st = status(url);
    if (st && (st.head || st.base)) prBranches.push({ url, head: st.head, base: st.base });
  }
  return {
    repos: s.repos?.length ? s.repos : s.repo ? [s.repo] : [],
    branches: s.branches?.length ? s.branches : s.branch ? [s.branch] : [],
    pullRequests: s.pullRequests,
    prBranches,
  };
}

export const NO_REFS: RepoRefs = { repos: [], branches: [], pullRequests: [] };
export const RepoLinkContext = createContext<RepoRefs>(NO_REFS);

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const PR_URL = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/;
/** First path segments that mark a name as a branch (`fyrd/foo-1`, `feature/x`). */
const BRANCH_PREFIXES = new Set(["fyrd", "feature", "fix", "bugfix", "hotfix", "chore", "release", "claude"]);
/** One-word branch names that are also ordinary words: linked only when a whole inline code span is the name. */
const CODE_ONLY = /^[A-Za-z]+$/;

export function validRepo(slug: string): { owner: string; repo: string } | null {
  const [owner, repo, ...rest] = slug.split("/");
  if (rest.length > 0 || !owner || !repo || !OWNER.test(owner) || !REPO.test(repo)) return null;
  return { owner, repo };
}

/** Branch name as a list of encoded path segments, or null when it is not a safe, plain branch name. */
function branchPath(name: string): string | null {
  if (name.length > 200) return null;
  const parts = name.split("/");
  for (const p of parts) {
    if (!SEGMENT.test(p) || p.includes("..") || p.endsWith(".") || p.endsWith(".lock")) return null;
  }
  return parts.map(encodeURIComponent).join("/");
}

const base = (r: { owner: string; repo: string }) =>
  `https://github.com/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.repo)}`;

type Repo = { owner: string; repo: string };
interface Index { candidates: Repo[]; byPr: Map<number, Repo[]>; byBranch: Map<string, Repo[]> }
const indexes = new WeakMap<RepoRefs, Index>();
const key = (r: Repo) => `${r.owner}/${r.repo}`.toLowerCase();

/** What the session's data says about repositories: candidates in primary-first order, and which repos own which PR numbers and branches. */
function indexOf(refs: RepoRefs): Index {
  const hit = indexes.get(refs);
  if (hit) return hit;
  const candidates = new Map<string, Repo>();
  for (const slug of refs.repos) { const r = validRepo(slug); if (r && !candidates.has(key(r))) candidates.set(key(r), r); }
  const byPr = new Map<number, Repo[]>();
  const byBranch = new Map<string, Repo[]>();
  const add = <K,>(m: Map<K, Repo[]>, k: K, r: Repo) => { const l = m.get(k) ?? []; if (!l.some((x) => key(x) === key(r))) m.set(k, [...l, r]); };
  const prRepos = new Map<string, Repo>();
  for (const url of refs.pullRequests) {
    const m = PR_URL.exec(url);
    const r = m && validRepo(`${m[1]}/${m[2]}`);
    if (m && r) { prRepos.set(url, r); add(byPr, Number(m[3]), r); }
  }
  // Repos named only by a PR URL come after the session's own; with none of its own, the last listed PR's repo is the primary.
  const fromPrs = [...prRepos.values()].reverse();
  for (const r of fromPrs) if (!candidates.has(key(r))) candidates.set(key(r), r);
  for (const p of refs.prBranches ?? []) {
    const r = prRepos.get(p.url);
    if (r) for (const b of [p.head, p.base]) if (b) add(byBranch, b, r);
  }
  // A branch the server found in a repo of this session links like a PR head or base: a known branch of that repo.
  for (const [slug, names] of Object.entries(refs.verified ?? {})) {
    const r = validRepo(slug);
    if (r && candidates.has(key(r))) for (const n of names) add(byBranch, n, candidates.get(key(r))!);
  }
  const index = { candidates: [...candidates.values()], byPr, byBranch };
  indexes.set(refs, index);
  return index;
}

/** How many distinct repos the session's data names (its own and its PR URLs'): what the server will check a name in. */
export function repoCount(refs: RepoRefs): number {
  return indexOf(refs).candidates.length;
}

/**
 * The repository a bare reference belongs to. Evidence first: a `#N` goes to a repo with a session PR numbered N, a branch to
 * a repo whose PR has it as head or base. Several repos with the evidence, or none: the primary repo (the first of the
 * session's repos; with none, the last PR's in the list), so a reference is never left unlinked while the session has any repo.
 */
function repoFor(refs: RepoRefs, evidence: Repo[] = []): Repo | null {
  const { candidates } = indexOf(refs);
  return candidates.find((c) => evidence.some((e) => key(e) === key(c))) ?? candidates[0] ?? null;
}

/** Hex that reads as a number in scientific notation (`1e100000`, `1e10e10`): digit runs joined by `e` only, so not a commit. */
const NUMERIC = /^\d+(?:e\d+)+$/;
const isCommit = (s: string) =>
  /^[0-9a-f]{40}$/.test(s) || (/^[0-9a-f]{7,12}$/.test(s) && /\d/.test(s) && /[a-f]/.test(s) && !NUMERIC.test(s));

/** The link a whole token stands for (a branch, commit or `#N`), or null. `code` is true for an inline code span. */
export function refUrl(token: string, refs: RepoRefs, code = false): string | null {
  const pr = /^(?:([\w.-]+\/[\w.-]+))?#(\d{1,7})$/.exec(token);
  if (pr) {
    const r = pr[1] ? validRepo(pr[1]) : repoFor(refs, indexOf(refs).byPr.get(Number(pr[2])));
    return r && `${base(r)}/pull/${Number(pr[2])}`;
  }
  if (isCommit(token)) {
    const r = repoFor(refs);
    return r && `${base(r)}/commit/${token}`;
  }
  const known = refs.branches.includes(token) || indexOf(refs).byBranch.has(token);
  const prefixed = token.includes("/") && BRANCH_PREFIXES.has(token.split("/")[0]);
  const plainWord = !token.includes("/") && CODE_ONLY.test(token);
  if (!(known || prefixed) || (plainWord && !code)) return null;
  const path = branchPath(token);
  const r = path && repoFor(refs, indexOf(refs).byBranch.get(token));
  return r && path ? `${base(r)}/tree/${path}` : null;
}

/** The first path segments that are directories of a project: a name starting with one (`src/index.ts`, `docs/plans`) is `pathLike`, so it is sent to the existence check last and under its own cap, and links only when the server confirms such a branch exists (or it is already a known branch of the session: its own, or a PR head or base). */
const PATH_ROOTS = new Set([
  "src", "docs", "doc", "console", "runtime", "skills", "tests", "test", "e2e", "lib", "bin", "api", "node_modules", "usr", "etc", "home",
  "tmp", "var", "opt", "dev", "proc", "public", "dist", "build", "scripts", "assets", "components", "screens", "plugins", "hooks",
]);
const FILE_EXT = /\.[A-Za-z0-9]{1,5}$/;
const VERSION = /^v?\d[\d.]*$/;
/** The most characters of a candidate: longer text is a sentence-like token, not a branch worth a lookup. */
const MAX_CANDIDATE = 100;

/**
 * True for a candidate that may as well be a file path: its first segment is a project directory (`src/a.ts`, `docs/x`) or its last
 * segment ends in a 1-5 character extension (`a/b-1.2`, `index.ts`). Such names are still sent to the existence check (a branch can be
 * named so) and link only when the server confirms them (a known branch of the session, its own or a PR head or base, links at once without a check), but they are the last to be sent and have their own smaller cap
 * (`MAX_PATH_LIKE` in `useVerifiedBranches.tsx`), so file-path text cannot use up the candidates of ordinary branch names.
 */
export function pathLike(name: string): boolean {
  return (name.includes("/") && PATH_ROOTS.has(name.split("/")[0].toLowerCase())) || FILE_EXT.test(name);
}

/**
 * The token as a branch name worth asking the server about, or null. Conservative: only tokens that look like a branch name and do
 * not link already, and are not a commit or a version. A name with `/` (including file-path-like ones, see `pathLike`), or one word holding `-`, `_`, `.` or a digit. A
 * one-word name of letters only (`develop`) is a candidate only as a whole inline code span (`code`): in plain text it is an
 * ordinary word, and stays unlinked even when it exists (see `refUrl`).
 */
export function branchCandidate(token: string, refs: RepoRefs, code = false): string | null {
  if (token.length < 2 || token.length > MAX_CANDIDATE || !/[A-Za-z]/.test(token)) return null;
  if (token.includes("#") || isCommit(token) || branchPath(token) === null || refUrl(token, refs, code)) return null;
  if (VERSION.test(token) || NUMERIC.test(token)) return null;
  if (token.includes("/")) return token;
  if (CODE_ONLY.test(token)) return code ? token : null;
  return /[-_.\d]/.test(token) ? token : null;
}

/** `abc1234..def5678` or `abc1234...def5678`: when both halves are commits, each links to its own commit; when either is not, neither links. */
const COMMIT_RANGE = /^([0-9a-f]{7,40})(\.{2,3})([0-9a-f]{7,40})$/;

/** The two halves, the dots and the two commit URLs of a whole token that is a commit range of two commits, else null. */
function commitRange(token: string, refs: RepoRefs): { a: string; dots: string; b: string; ua: string; ub: string } | null {
  const m = COMMIT_RANGE.exec(token);
  if (!m || !isCommit(m[1]) || !isCommit(m[3])) return null;
  const ua = refUrl(m[1], refs);
  const ub = refUrl(m[3], refs);
  return ua && ub ? { a: m[1], dots: m[2], b: m[3], ua, ub } : null;
}

// Alternatives: owner/repo#N, #N, then any slash/dot/dash-joined token (a branch or hash, decided in code).
// The third may follow a `:` (`sha:abc1234`, decided in code: only a commit or commit range links there and nothing after it is a candidate, so `host:1234567` and `a:b/c` do not).
const TOKEN = new RegExp(
  String.raw`(?:(?<![\w/&#.@:-])([\w.-]+\/[\w.-]+#\d{1,7})(?!\w)|(?<![\w&/#])(#\d{1,7})(?!\w)|(?<![\w/.@#&-])([\w.-]+(?:\/[\w.-]+)*))`,
  "g",
);

interface Node { type: string; value?: string; url?: string; children?: Node[] }
const SKIP = new Set(["link", "linkReference", "definition", "code", "image", "imageReference", "html"]);

type Collect = (names: string[]) => void;

function splitText(value: string, refs: RepoRefs, collect?: Set<string>): Node[] | null {
  const out: Node[] = [];
  let last = 0;
  for (const m of value.matchAll(TOKEN)) {
    let token = m[1] ?? m[2] ?? m[3];
    // A trailing dot or dash is punctuation (`fyrd/foo-1.`), not part of the name.
    token = token.replace(/[.-]+$/, "");
    const range = m[3] ? commitRange(token, refs) : null;
    // After a `:` only a commit (or a range of two) links, and nothing after it is ever a candidate (commits never are): ports are digits only, and isCommit needs a letter and a digit.
    if (m[3] && value[m.index! - 1] === ":" && !isCommit(token) && !range) continue;
    if (range) {
      const start = m.index!;
      if (start > last) out.push({ type: "text", value: value.slice(last, start) });
      out.push({ type: "link", url: range.ua, children: [{ type: "text", value: range.a }] });
      out.push({ type: "text", value: range.dots });
      out.push({ type: "link", url: range.ub, children: [{ type: "text", value: range.b }] });
      last = start + token.length;
      continue;
    }
    const url = token ? refUrl(token, refs) : null;
    if (!url) {
      const c = collect && m[3] && token ? branchCandidate(token, refs) : null;
      if (c) collect!.add(c);
      continue;
    }
    const start = m.index!;
    if (start > last) out.push({ type: "text", value: value.slice(last, start) });
    out.push({ type: "link", url, children: [{ type: "text", value: token }] });
    last = start + token.length;
  }
  if (last === 0) return null;
  if (last < value.length) out.push({ type: "text", value: value.slice(last) });
  return out;
}

function walk(node: Node, refs: RepoRefs, collect?: Set<string>): void {
  if (!node.children || SKIP.has(node.type)) return;
  const next: Node[] = [];
  for (const child of node.children) {
    if (child.type === "text" && child.value) {
      next.push(...(splitText(child.value, refs, collect) ?? [child]));
    } else if (child.type === "inlineCode" && child.value) {
      // A span that is entirely one commit range links each half, like the same text outside a span.
      const range = commitRange(child.value, refs);
      if (range) {
        next.push(
          { type: "link", url: range.ua, children: [{ type: "inlineCode", value: range.a }] },
          { type: "inlineCode", value: range.dots },
          { type: "link", url: range.ub, children: [{ type: "inlineCode", value: range.b }] },
        );
        continue;
      }
      const url = refUrl(child.value, refs, true);
      const c = !url && collect ? branchCandidate(child.value, refs, true) : null;
      if (c) collect!.add(c);
      next.push(url ? { type: "link", url, children: [child] } : child);
    } else {
      walk(child, refs, collect);
      next.push(child);
    }
  }
  node.children = next;
}

/**
 * remark plugin: `.use(remarkAutolink, refs, onCandidates)`. `onCandidates` receives the names found in this text that look like
 * branches but do not link (see `branchCandidate`), for the server to verify; they are never linked until `refs.verified` has them.
 */
export function remarkAutolink(refs: RepoRefs = NO_REFS, onCandidates?: Collect) {
  return (tree: Node) => {
    const collect = onCandidates ? new Set<string>() : undefined;
    walk(tree, refs, collect);
    if (collect && collect.size > 0) onCandidates!([...collect]);
  };
}
