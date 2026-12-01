#!/usr/bin/env node
// `fyrd gh`: the GitHub operations Fyrd sessions use, each a thin wrapper over `gh api` (REST only). Used by the
// fyrd:github skill through bin/fyrd. Reads page with per_page=100&page=N (never `gh api --paginate`) and print JSON.
//
//   node gh.mjs <subcommand> <owner/repo> ... [--dry-run]
//
// Every value is checked before it reaches `gh` (owner/repo, numbers, SHAs, methods), gh is started with an argument
// list and never through a shell, bodies go to it on stdin as JSON, and anything this tool wasn't written for (an
// unknown subcommand or flag, a flag written `--name=value`, a duplicate flag, a missing value) is refused, never guessed.
// `merge` and `auto-merge` refuse unless the owner-approval flag is passed: see Merge guard in skills/github/SKILL.md.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

export const API_VERSION = "2026-03-10";
export const OWNER_FLAG = "--owner-approved";
export const REFUSAL = "merging needs the owner's plain turn: pass --owner-approved";
const PER_PAGE = 100;
const MAX_PAGES = 30;
const SEARCH_MAX_PAGES = 10; // the search API returns at most 1000 results
const MAX_BODY = 65536;
const MAX_REVIEW_COMMENTS = 100;

export class UsageError extends Error {}
export class Refusal extends Error {}

const REPO = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/;
const NUMBER = /^[1-9][0-9]{0,15}$/;
const SHA = /^[0-9a-f]{40}$/i;
const REF = /^(?:[A-Za-z0-9][A-Za-z0-9-]*:)?[^\s\x00-\x1f\x7f~^:?*[\\-][^\s\x00-\x1f\x7f~^:?*[\\]*$/;
const METHODS = ["merge", "squash", "rebase"];
const SEARCH_TYPES = ["issues", "code", "repositories", "commits"];

function repoArg(v) {
  if (!REPO.test(v ?? "") || v.split("/")[1] === "." || v.split("/")[1] === "..") throw new UsageError(`not an owner/repo: ${JSON.stringify(v)}`);
  return v;
}
function numberArg(v, what) {
  if (!NUMBER.test(v ?? "")) throw new UsageError(`${what} must be a positive whole number: ${JSON.stringify(v)}`);
  return v;
}
function shaArg(v, what) {
  if (!SHA.test(v ?? "")) throw new UsageError(`${what} must be the full 40-character commit SHA: ${JSON.stringify(v)}`);
  return v.toLowerCase();
}
function methodArg(v) {
  if (!METHODS.includes(v)) throw new UsageError(`--merge-method must be one of ${METHODS.join(", ")}: ${JSON.stringify(v)}`);
  return v;
}
function refArg(v, what) {
  if (!REF.test(v ?? "") || v.includes("..") || v.endsWith(".lock") || v.endsWith("/") || v.endsWith(".")) throw new UsageError(`${what} is not a branch name: ${JSON.stringify(v)}`);
  return v;
}
function textArg(v, what) {
  if (typeof v !== "string" || v.trim() === "") throw new UsageError(`${what} must not be empty`);
  if (v.length > MAX_BODY) throw new UsageError(`${what} is longer than ${MAX_BODY} characters`);
  return v;
}

/**
 * Strict flag parser. `spec` maps each flag (written `--name`) to "bool" or "value"; a bool flag takes no value. A token
 * that starts with `-` and isn't a listed flag (a short flag, `--name=value`, another case, a typo), a repeated flag, a
 * value flag with no value and the wrong number of positionals are all usage errors.
 */
export function parseArgs(argv, spec, positionals) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t.startsWith("-")) {
      const kind = Object.hasOwn(spec, t) ? spec[t] : undefined;
      if (!kind) throw new UsageError(`unknown flag ${JSON.stringify(t)}`);
      if (Object.hasOwn(flags, t)) throw new UsageError(`${t} given twice`);
      if (kind === "bool") flags[t] = true;
      else {
        if (i + 1 >= argv.length) throw new UsageError(`${t} needs a value`);
        flags[t] = argv[++i];
      }
    } else pos.push(t);
  }
  if (pos.length !== positionals) throw new UsageError(`expected ${positionals} argument${positionals === 1 ? "" : "s"} before the flags, got ${pos.length}`);
  return { flags, pos };
}

/** Runs `gh api` with an argument list (never a shell); a body is sent as JSON on stdin. Returns the parsed JSON, or null for an empty answer. */
export function ghExec(call, run = spawnSync) {
  const args = ["api", "--method", call.method, call.path];
  for (const [k, v] of Object.entries(call.query ?? {})) args.push("-f", `${k}=${v}`);
  for (const h of call.headers ?? []) args.push("-H", h);
  if (call.input !== undefined) args.push("--input", "-");
  const r = run("gh", args, { input: call.input === undefined ? undefined : JSON.stringify(call.input), encoding: "utf8", maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  if (r.error) throw new Error(`could not run gh: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`gh api ${call.method} ${call.path} failed (exit ${r.status}): ${(r.stderr || r.stdout || "").trim().slice(0, 2000)}`);
  const out = (r.stdout ?? "").trim();
  if (out === "") return null;
  try { return JSON.parse(out); } catch { throw new Error(`gh api ${call.method} ${call.path} answered something other than JSON`); }
}

const get = (path, query, headers) => ({ method: "GET", path, query, headers });
const versioned = [`X-GitHub-Api-Version: ${API_VERSION}`];

/** Every item of a list endpoint, page by page (`per_page=100&page=N`); fails rather than return a truncated list. */
function readAll(api, path, { key, query = {}, headers, maxPages = MAX_PAGES } = {}) {
  const items = [];
  let total = null, first = null, incompleteResults = false;
  for (let page = 1; page <= maxPages; page++) {
    const body = api(get(path, { ...query, per_page: String(PER_PAGE), page: String(page) }, headers));
    const rows = key ? body?.[key] : body;
    if (!Array.isArray(rows)) throw new Error(`${path} page ${page} did not answer a list`);
    if (key && body.total_count !== undefined) total = body.total_count;
    if (page === 1) first = body;
    if (key && body.incomplete_results === true) incompleteResults = true;
    items.push(...rows);
    if (rows.length < PER_PAGE) return { items, total, first, incompleteResults, complete: true };
  }
  return { items, total, first, incompleteResults, complete: false };
}
function readEvery(api, path, opts) {
  const r = readAll(api, path, opts);
  if (!r.complete) throw new Error(`${path} has more than ${MAX_PAGES * PER_PAGE} items: narrow the question`);
  return r.items;
}

function readJsonFile(file, what) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (e) { throw new UsageError(`cannot read ${what} ${JSON.stringify(file)}: ${e.code ?? e.message}`); }
  try { return JSON.parse(text); } catch { throw new UsageError(`${what} ${JSON.stringify(file)} is not valid JSON`); }
}
function readTextFile(file, what) {
  try { return fs.readFileSync(file, "utf8"); } catch (e) { throw new UsageError(`cannot read ${what} ${JSON.stringify(file)}: ${e.code ?? e.message}`); }
}
function bodyOf(flags) {
  const hasText = Object.hasOwn(flags, "--body"), hasFile = Object.hasOwn(flags, "--body-file");
  if (hasText === hasFile) throw new UsageError("give exactly one of --body or --body-file");
  return textArg(hasText ? flags["--body"] : readTextFile(flags["--body-file"], "--body-file"), "the body");
}

/** The review file: { commit_id, body, comments: [{ path, line, body, side?, start_line?, start_side? }] }, event COMMENT only. */
export function reviewPayload(doc) {
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) throw new UsageError("the review file must be a JSON object");
  for (const k of Object.keys(doc)) if (!["commit_id", "body", "comments", "event"].includes(k)) throw new UsageError(`the review file has an unknown key ${JSON.stringify(k)}`);
  if (doc.event !== undefined && doc.event !== "COMMENT") throw new Refusal("a review is posted with event COMMENT only: never approve or request changes");
  const comments = doc.comments ?? [];
  if (!Array.isArray(comments) || comments.length > MAX_REVIEW_COMMENTS) throw new UsageError(`comments must be a list of at most ${MAX_REVIEW_COMMENTS}`);
  const out = comments.map((c, i) => {
    if (c === null || typeof c !== "object" || Array.isArray(c)) throw new UsageError(`comments[${i}] must be an object`);
    for (const k of Object.keys(c)) if (!["path", "line", "body", "side", "start_line", "start_side"].includes(k)) throw new UsageError(`comments[${i}] has an unknown key ${JSON.stringify(k)}`);
    if (typeof c.path !== "string" || c.path === "") throw new UsageError(`comments[${i}].path must be a file path`);
    if (!Number.isInteger(c.line) || c.line < 1) throw new UsageError(`comments[${i}].line must be a positive whole number`);
    for (const k of ["start_line"]) if (c[k] !== undefined && (!Number.isInteger(c[k]) || c[k] < 1 || c[k] > c.line)) throw new UsageError(`comments[${i}].${k} must be a whole number from 1 to line`);
    for (const k of ["side", "start_side"]) if (c[k] !== undefined && !["LEFT", "RIGHT"].includes(c[k])) throw new UsageError(`comments[${i}].${k} must be LEFT or RIGHT`);
    textArg(c.body, `comments[${i}].body`);
    return c;
  });
  return { commit_id: shaArg(doc.commit_id, "commit_id (the head commit reviewed)"), body: textArg(doc.body, "the review body"), event: "COMMENT", comments: out };
}

const COMMON = { "--dry-run": "bool" };

/**
 * The subcommands. Each takes the parsed flags and positionals and returns { plan, run }: the calls it would make, and a
 * function that makes them (with `api`) and returns the JSON to print. `--dry-run` prints only the plan.
 */
export const COMMANDS = {
  pr: {
    usage: "pr <owner/repo> <number>", positionals: 2, flags: {}, merges: false,
    build([repo, n]) {
      const base = `repos/${repo}`;
      return {
        plan: [get(`${base}/pulls/${n}`), ...["pulls/%/files", "pulls/%/commits", "pulls/%/reviews", "pulls/%/comments", "issues/%/comments", "issues/%/timeline"].map((p) => get(`${base}/${p.replace("%", n)}`, { per_page: "100", page: "N" }))],
        run(api) {
          const pull = api(get(`${base}/pulls/${n}`));
          const files = readEvery(api, `${base}/pulls/${n}/files`);
          const commits = readEvery(api, `${base}/pulls/${n}/commits`);
          // The lists must be the whole PR: a count that differs from the PR's own is an error, never a shorter list.
          if (files.length !== pull?.changed_files) throw new Error(`read ${files.length} files but the pull request says it changed ${pull?.changed_files}: the list is not the whole diff`);
          if (commits.length !== pull?.commits) throw new Error(`read ${commits.length} commits but the pull request says it has ${pull?.commits}: the list is not the whole branch`);
          return {
            pull, files, commits,
            reviews: readEvery(api, `${base}/pulls/${n}/reviews`),
            reviewComments: readEvery(api, `${base}/pulls/${n}/comments`),
            comments: readEvery(api, `${base}/issues/${n}/comments`),
            timeline: readEvery(api, `${base}/issues/${n}/timeline`),
          };
        },
      };
    },
  },
  review: {
    usage: "review <owner/repo> <number> --file <review.json>", positionals: 2, flags: { "--file": "value" }, merges: false,
    build([repo, n], flags) {
      if (!Object.hasOwn(flags, "--file")) throw new UsageError("--file <review.json> is required");
      const input = reviewPayload(readJsonFile(flags["--file"], "--file"));
      const call = { method: "POST", path: `repos/${repo}/pulls/${n}/reviews`, input };
      return { plan: [call], run: (api) => api(call) };
    },
  },
  reply: {
    usage: "reply <owner/repo> <number> <comment-id> (--body <text> | --body-file <file>)", positionals: 3, flags: { "--body": "value", "--body-file": "value" }, merges: false,
    build([repo, n, id], flags) {
      const call = { method: "POST", path: `repos/${repo}/pulls/${n}/comments/${numberArg(id, "the comment id")}/replies`, input: { body: bodyOf(flags) } };
      return { plan: [call], run: (api) => api(call) };
    },
  },
  threads: {
    usage: "threads <owner/repo> <number>", positionals: 2, flags: {}, merges: false,
    build([repo, n]) {
      const path = `repos/${repo}/pulls/${n}/ccr/review_threads`;
      return { plan: [get(path, { per_page: "100", page: "N" })], run: (api) => readEvery(api, path) };
    },
  },
  resolve: {
    usage: "resolve <owner/repo> <number> <comment-id>", positionals: 3, flags: {}, merges: false,
    build([repo, n, id]) {
      const call = { method: "POST", path: `repos/${repo}/pulls/${n}/ccr/comments/${numberArg(id, "the comment id")}/resolve` };
      return { plan: [call], run: (api) => api(call) };
    },
  },
  "open-draft": {
    usage: "open-draft <owner/repo> --head <branch> --base <branch> --title <text> (--body <text> | --body-file <file>)", positionals: 1,
    flags: { "--head": "value", "--base": "value", "--title": "value", "--body": "value", "--body-file": "value" }, merges: false,
    build([repo], flags) {
      for (const f of ["--head", "--base", "--title"]) if (!Object.hasOwn(flags, f)) throw new UsageError(`${f} is required`);
      const input = { title: textArg(flags["--title"], "--title"), head: refArg(flags["--head"], "--head"), base: refArg(flags["--base"], "--base"), body: bodyOf(flags), draft: true };
      const call = { method: "POST", path: `repos/${repo}/pulls`, input };
      return { plan: [call], run: (api) => api(call) };
    },
  },
  ready: {
    usage: "ready <owner/repo> <number>", positionals: 2, flags: {}, merges: false,
    build([repo, n]) {
      const call = { method: "POST", path: `repos/${repo}/pulls/${n}/ccr/ready_for_review` };
      return { plan: [call], run: (api) => api(call) };
    },
  },
  draft: {
    usage: "draft <owner/repo> <number>", positionals: 2, flags: {}, merges: false,
    build([repo, n]) {
      const call = { method: "POST", path: `repos/${repo}/pulls/${n}/ccr/convert_to_draft` };
      return { plan: [call], run: (api) => api(call) };
    },
  },
  "auto-merge": {
    usage: `auto-merge <owner/repo> <number> ${OWNER_FLAG} --expected-head <40-char sha> [--merge-method merge|squash|rebase]`, positionals: 2,
    flags: { "--expected-head": "value", "--merge-method": "value" }, merges: true,
    build([repo, n], flags) {
      if (!Object.hasOwn(flags, "--expected-head")) throw new Refusal("auto-merge needs --expected-head <sha>: the head commit you validated and reviewed");
      const expected = shaArg(flags["--expected-head"], "--expected-head");
      const pull = get(`repos/${repo}/pulls/${n}`);
      const call = { method: "POST", path: `repos/${repo}/pulls/${n}/ccr/auto_merge` };
      if (Object.hasOwn(flags, "--merge-method")) call.input = { merge_method: methodArg(flags["--merge-method"]) };
      return {
        plan: [pull, call],
        run(api) {
          // The queue call takes no SHA, so the head is read again right before it and the call is refused (nothing is queued) on any difference.
          const head = api(pull)?.head?.sha;
          if (!SHA.test(head ?? "")) throw new Refusal("the pull request answer has no head SHA: nothing queued");
          if (head.toLowerCase() !== expected) throw new Refusal(`the head is ${head.toLowerCase()}, not the expected ${expected}: nothing queued`);
          return api(call);
        },
      };
    },
  },
  merge: {
    usage: `merge <owner/repo> <number> ${OWNER_FLAG} --expected-head <40-char sha> [--merge-method merge|squash|rebase]`, positionals: 2,
    flags: { "--expected-head": "value", "--merge-method": "value" }, merges: true,
    build([repo, n], flags) {
      if (!Object.hasOwn(flags, "--expected-head")) throw new Refusal("merge needs --expected-head <sha>: the head commit you validated and reviewed");
      const input = { sha: shaArg(flags["--expected-head"], "--expected-head") };
      if (Object.hasOwn(flags, "--merge-method")) input.merge_method = methodArg(flags["--merge-method"]);
      // GitHub refuses the merge (409) when the PR's head is no longer this SHA.
      const call = { method: "PUT", path: `repos/${repo}/pulls/${n}/merge`, input };
      return { plan: [call], run: (api) => api(call) };
    },
  },
  checks: {
    usage: "checks <owner/repo> <number>", positionals: 2, flags: {}, merges: false,
    build([repo, n]) {
      const pull = get(`repos/${repo}/pulls/${n}`);
      return {
        plan: [pull, get(`repos/${repo}/commits/<head sha>/check-runs`, { per_page: "100", page: "N" }), get(`repos/${repo}/commits/<head sha>/status`, { per_page: "100", page: "N" })],
        run(api) {
          const sha = api(pull)?.head?.sha;
          if (!SHA.test(sha ?? "")) throw new Error("the pull request answer has no head SHA");
          const all = readAll(api, `repos/${repo}/commits/${sha}/check-runs`, { key: "check_runs" });
          if (!all.complete) throw new Error(`more than ${MAX_PAGES * PER_PAGE} check runs: narrow the question`);
          // Legacy commit statuses (not check runs) are a separate API: the combined state plus each status.
          const st = readAll(api, `repos/${repo}/commits/${sha}/status`, { key: "statuses" });
          if (!st.complete) throw new Error(`more than ${MAX_PAGES * PER_PAGE} commit statuses: narrow the question`);
          return { head_sha: sha, total_count: all.total, check_runs: all.items, status: { state: st.first?.state ?? null, total_count: st.first?.total_count ?? st.items.length, statuses: st.items } };
        },
      };
    },
  },
  "rerun-failed": {
    usage: "rerun-failed <owner/repo> <run-id>", positionals: 2, flags: {}, merges: false,
    build([repo, id]) {
      const call = { method: "POST", path: `repos/${repo}/actions/runs/${numberArg(id, "the run id")}/rerun-failed-jobs` };
      return { plan: [call], run: (api) => api(call) };
    },
  },
  stack: {
    usage: "stack <owner/repo> <number>", positionals: 2, flags: {}, merges: false,
    build([repo, n]) {
      const call = get(`repos/${repo}/stacks`, { pull_request: n }, versioned);
      return { plan: [call], run: (api) => api(call) };
    },
  },
  search: {
    usage: `search <${SEARCH_TYPES.join("|")}> --query <text>`, positionals: 1, flags: { "--query": "value" }, merges: false, noRepo: true,
    build([type], flags) {
      if (!SEARCH_TYPES.includes(type)) throw new UsageError(`search type must be one of ${SEARCH_TYPES.join(", ")}: ${JSON.stringify(type)}`);
      if (!Object.hasOwn(flags, "--query")) throw new UsageError("--query is required");
      const q = textArg(flags["--query"], "--query");
      if (q.length > 256) throw new UsageError("--query is longer than 256 characters");
      const path = `search/${type}`;
      return {
        plan: [get(path, { q, per_page: "100", page: "N" })],
        run(api) {
          const r = readAll(api, path, { key: "items", query: { q }, maxPages: SEARCH_MAX_PAGES });
          return { total_count: r.total, incomplete: !r.complete, incomplete_results: r.incompleteResults, items: r.items };
        },
      };
    },
  },
};

export function usage() {
  return ["Usage: fyrd gh <subcommand> ... [--dry-run]", "", ...Object.values(COMMANDS).map((c) => `  fyrd gh ${c.usage}`),
    "", "--dry-run prints the gh api calls it would make and makes none. See the fyrd:github skill."].join("\n");
}

/**
 * Runs `fyrd gh <args>`; returns { code, out, err }. `api` makes one call (injected in tests), `cmds` is the table above.
 * A merge subcommand that doesn't get exactly the owner-approval flag, however it failed to parse, is refused.
 */
export function run(args, { api = ghExec, cmds = COMMANDS } = {}) {
  const [name, ...rest] = args;
  const cmd = name !== undefined && Object.hasOwn(cmds, name) ? cmds[name] : undefined;
  try {
    if (!cmd) throw new UsageError(name === undefined ? "a subcommand is required" : `unknown subcommand ${JSON.stringify(name)}`);
    const spec = { ...COMMON, ...cmd.flags, ...(cmd.merges ? { [OWNER_FLAG]: "bool" } : {}) };
    const { flags, pos } = parseArgs(rest, spec, cmd.positionals);
    // The guard comes first: nothing else about a merge is read, checked or sent without the flag.
    if (cmd.merges && flags[OWNER_FLAG] !== true) throw new Refusal(REFUSAL);
    // Every positional after the repo is a PR, comment or run number.
    const checked = cmd.noRepo ? pos : [repoArg(pos[0]), ...pos.slice(1).map((v) => numberArg(v, "the number"))];
    const { plan, run: go } = cmd.build(checked, flags);
    const result = flags["--dry-run"] ? { dryRun: true, calls: plan } : go(api);
    return { code: 0, out: JSON.stringify(result, null, 2) + "\n", err: "" };
  } catch (e) {
    if (e instanceof Refusal) return { code: 1, out: "", err: `fyrd gh ${name ?? ""}: ${e.message}\n` };
    if (e instanceof UsageError) {
      // A merge that failed to parse is still a refusal: say what the guard says when the exact flag isn't there.
      const guard = cmd?.merges && !rest.includes(OWNER_FLAG) ? `${REFUSAL}\n` : "";
      return { code: 2, out: "", err: `fyrd gh: ${e.message}\n${guard}${cmd ? `Usage: fyrd gh ${cmd.usage}` : usage()}\n` };
    }
    return { code: 1, out: "", err: `fyrd gh ${name ?? ""}: ${e.message}\n` };
  }
}

export function main(args) {
  const r = run(args);
  process.stdout.write(r.out);
  process.stderr.write(r.err);
  return r.code;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) process.exitCode = main(process.argv.slice(2));
