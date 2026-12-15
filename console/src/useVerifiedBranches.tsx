import { createContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as api from "./api";
import { RepoLinkContext, pathLike, repoCount, type RepoRefs } from "./autolink";

/** Where `Markdown` offers the names that look like branches but are not known (`branchCandidate` in autolink.ts). */
export const BranchCandidatesContext = createContext<((names: string[]) => void) | null>(null);

/** Names per request: the server's limit. */
const BATCH = 30;
/** The server checks at most this many (name, repo) pairs per request and at most this many repos; the rest of a request is reported incomplete. */
const SERVER_LOOKUPS = 60;
const SERVER_REPOS = 4;
/** Names per request for a session with `repos` repos: all of them are checked in every repo, so a request is never cut (floor(60 / repos), at most 30). */
const batchSize = (repos: number) => Math.min(BATCH, Math.floor(SERVER_LOOKUPS / Math.min(SERVER_REPOS, Math.max(1, repos))));
/** The most names one session view ever sends, so a long conversation cannot turn into a stream of GitHub lookups. */
const MAX_SENT = 150;
/** Of those, at most this many may be file-path-like names (`pathLike`): they are sent after the other names, and cannot use up the cap. */
const MAX_PATH_LIKE = 50;
/** How long to wait for more names to gather before one request. */
export const DEBOUNCE_MS = 300;
/** A name the server could not check (or a failed request) is offered again no sooner than this. */
export const RETRY_MS = 60_000;

/**
 * Links the branches that exist in the session's repos, not only the ones its data names. It collects the candidate names the
 * rendered messages offer (`BranchCandidatesContext`), batches them, debounces, asks the server which exist
 * (`GET /api/hub/sessions/{id}/branches`) and adds the confirmed ones to `RepoRefs.verified`, which `autolink.ts` links like a
 * PR head or base. Unavailable endpoint, errors and unknown answers change nothing: the text renders as it does without this, and a
 * name is asked again only after `RETRY_MS`. Mount it with `key={sessionId}` so a session's answers never carry to another.
 */
export function VerifiedRefs({ sessionId, refs, children }: { sessionId: string; refs: RepoRefs; children: ReactNode }) {
  const [verified, setVerified] = useState<Record<string, string[]>>({});
  const s = useRef({
    pending: new Set<string>(),
    retryAt: new Map<string, number>(), // name -> when it may be offered again (Infinity: answered)
    sent: 0,
    sentPath: 0,
    hasRepos: false,
    repos: 1,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    inflight: false,
    alive: true,
  });

  s.current.hasRepos = refs.repos.length > 0 || refs.pullRequests.length > 0;
  s.current.repos = repoCount(refs);

  const flush = useCallback(async () => {
    const st = s.current;
    st.timer = undefined;
    if (!st.alive || st.pending.size === 0) return;
    if (st.inflight) return; // the running request schedules the next one
    // Names that are not file-path-like go first.
    const queue = [...st.pending].sort((a, b) => Number(pathLike(a)) - Number(pathLike(b)));
    const batch = queue.slice(0, batchSize(st.repos));
    for (const n of batch) st.pending.delete(n);
    st.inflight = true;
    st.sent += batch.length;
    st.sentPath += batch.filter(pathLike).length;
    try {
      const res = await api.branches(sessionId, batch);
      if (!st.alive) return;
      const found = new Set(Object.values(res.repos).flat());
      const now = Date.now();
      for (const n of batch) st.retryAt.set(n, res.complete || found.has(n) ? Infinity : now + RETRY_MS);
      if (found.size > 0) {
        setVerified((prev) => {
          const next = { ...prev };
          for (const [repo, names] of Object.entries(res.repos)) next[repo] = [...new Set([...(prev[repo] ?? []), ...names])];
          return next;
        });
      }
    } catch {
      const now = Date.now();
      for (const n of batch) st.retryAt.set(n, now + RETRY_MS);
    } finally {
      st.inflight = false;
      if (st.alive && st.pending.size > 0) schedule();
    }
  }, [sessionId]);

  const schedule = useCallback(() => {
    const st = s.current;
    if (st.timer === undefined) st.timer = setTimeout(() => void flush(), DEBOUNCE_MS);
  }, [flush]);

  // Called while messages render, so it only records names and arms a timer: no state is set here.
  const offer = useCallback((names: string[]) => {
    const st = s.current;
    // The server checks the session's repos (its own and its PRs'): with none there is nothing to ask, so no request is made.
    if (!st.hasRepos) return;
    const now = Date.now();
    let added = false;
    for (const n of names) {
      if ((st.retryAt.get(n) ?? 0) > now || st.pending.has(n) || st.sent + st.pending.size >= MAX_SENT) continue;
      if (pathLike(n) && st.sentPath + [...st.pending].filter(pathLike).length >= MAX_PATH_LIKE) continue;
      st.pending.add(n);
      added = true;
    }
    if (added && st.alive) schedule();
  }, [schedule]);

  useEffect(() => {
    const st = s.current;
    st.alive = true;
    if (st.pending.size > 0) schedule();
    return () => {
      st.alive = false;
      clearTimeout(st.timer);
      st.timer = undefined;
    };
  }, [schedule]);

  const merged = useMemo<RepoRefs>(() => (Object.keys(verified).length > 0 ? { ...refs, verified } : refs), [refs, verified]);
  return (
    <RepoLinkContext.Provider value={merged}>
      <BranchCandidatesContext.Provider value={offer}>{children}</BranchCandidatesContext.Provider>
    </RepoLinkContext.Provider>
  );
}
