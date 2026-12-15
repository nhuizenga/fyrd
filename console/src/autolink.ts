import { createContext } from "react";

/**
 * Turns GitHub references in message text into links: `#123` (PR or issue), commit hashes and branch names.
 * It runs as a remark plugin over markdown text nodes, so the links are rendered by React and never nest inside
 * an existing link, code block or image. See docs/plans/2026-12-15-autolinks.md.
 */

/**
 * What the text may refer to: the session's repositories (the first is its primary repo), its branches and its
 * pull request URLs (oldest first), and the head and base branch of each PR the console has a status for.
 */
export interface RepoRefs {
  repos: string[];
  branches: string[];
  pullRequests: string[];
  prBranches?: { url: string; head?: string; base?: string }[];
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
  // Repos named only by a PR URL come after the session's own; with none of its own, the newest PR's repo is the primary.
  const fromPrs = [...prRepos.values()].reverse();
  for (const r of fromPrs) if (!candidates.has(key(r))) candidates.set(key(r), r);
  for (const p of refs.prBranches ?? []) {
    const r = prRepos.get(p.url);
    if (r) for (const b of [p.head, p.base]) if (b) add(byBranch, b, r);
  }
  const index = { candidates: [...candidates.values()], byPr, byBranch };
  indexes.set(refs, index);
  return index;
}

/**
 * The repository a bare reference belongs to. Evidence first: a `#N` goes to a repo with a session PR numbered N, a branch to
 * a repo whose PR has it as head or base. Several repos with the evidence, or none: the primary repo (the first of the
 * session's repos; with none, the newest PR's), so a reference is never left unlinked while the session has any repo.
 */
function repoFor(refs: RepoRefs, evidence: Repo[] = []): Repo | null {
  const { candidates } = indexOf(refs);
  return candidates.find((c) => evidence.some((e) => key(e) === key(c))) ?? candidates[0] ?? null;
}

const isCommit = (s: string) =>
  /^[0-9a-f]{40}$/.test(s) || (/^[0-9a-f]{7,12}$/.test(s) && /\d/.test(s) && /[a-f]/.test(s) && !/^\d+e\d+$/.test(s));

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

// Alternatives: owner/repo#N, #N, then any slash/dot/dash-joined token (a branch or hash, decided in code).
const TOKEN = new RegExp(
  String.raw`(?:(?<![\w/&#.@:-])([\w.-]+\/[\w.-]+#\d{1,7})(?!\w)|(?<![\w&/#])(#\d{1,7})(?!\w)|(?<![\w/.@:#&-])([\w.-]+(?:\/[\w.-]+)*))`,
  "g",
);

interface Node { type: string; value?: string; url?: string; children?: Node[] }
const SKIP = new Set(["link", "linkReference", "definition", "code", "image", "imageReference", "html"]);

function splitText(value: string, refs: RepoRefs): Node[] | null {
  const out: Node[] = [];
  let last = 0;
  for (const m of value.matchAll(TOKEN)) {
    let token = m[1] ?? m[2] ?? m[3];
    // A trailing dot or dash is punctuation (`fyrd/foo-1.`), not part of the name.
    token = token.replace(/[.-]+$/, "");
    const url = token ? refUrl(token, refs) : null;
    if (!url) continue;
    const start = m.index!;
    if (start > last) out.push({ type: "text", value: value.slice(last, start) });
    out.push({ type: "link", url, children: [{ type: "text", value: token }] });
    last = start + token.length;
  }
  if (last === 0) return null;
  if (last < value.length) out.push({ type: "text", value: value.slice(last) });
  return out;
}

function walk(node: Node, refs: RepoRefs): void {
  if (!node.children || SKIP.has(node.type)) return;
  const next: Node[] = [];
  for (const child of node.children) {
    if (child.type === "text" && child.value) {
      next.push(...(splitText(child.value, refs) ?? [child]));
    } else if (child.type === "inlineCode" && child.value) {
      const url = refUrl(child.value, refs, true);
      next.push(url ? { type: "link", url, children: [child] } : child);
    } else {
      walk(child, refs);
      next.push(child);
    }
  }
  node.children = next;
}

/** remark plugin: `.use(remarkAutolink, refs)`. */
export function remarkAutolink(refs: RepoRefs = NO_REFS) {
  return (tree: Node) => walk(tree, refs);
}
