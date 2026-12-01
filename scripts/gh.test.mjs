import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { run, parseArgs, ghExec, reviewPayload, COMMANDS, REFUSAL, UsageError } from "../skills/github/gh.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bin = path.join(root, "bin", "fyrd");
const SHA = "0123456789abcdef0123456789abcdef01234567";

/** An api that records its calls and answers from `answer(call)`; one that must never be called throws. */
const recorder = (answer = () => ({})) => {
  const calls = [];
  return { calls, api: (c) => { calls.push(c); return answer(c); } };
};
const neverCalled = () => { throw new Error("gh must not be called"); };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "fyrd gh ü '\" "));

test("parseArgs takes only the listed flags, written --name, once, with their values", () => {
  const spec = { "--a": "value", "--b": "bool" };
  assert.deepEqual(parseArgs(["x", "--a", "v w", "--b"], spec, 1), { flags: { "--a": "v w", "--b": true }, pos: ["x"] });
  for (const bad of [["x", "--a=1"], ["x", "-a", "1"], ["x", "--A", "1"], ["x", "--a"], ["x", "--a", "1", "--a", "2"], ["x", "--c"], ["x", "y"], []])
    assert.throws(() => parseArgs(bad, spec, 1), UsageError, JSON.stringify(bad));
  // A value that looks like a flag is that flag's value, not the flag.
  assert.deepEqual(parseArgs(["x", "--a", "--b"], spec, 1), { flags: { "--a": "--b" }, pos: ["x"] });
  // Inherited names are no flags.
  assert.throws(() => parseArgs(["x", "--constructor"], spec, 1), UsageError);
});

test("every subcommand checks its repo and number before anything is sent", () => {
  for (const bad of ["", "o", "o/", "/r", "o/r/x", "o r/x", "o/r x", "o/r\"x", "o/r'x", "ö/r", "o/ü", "o/..", "o/.", "-o/r", "o/r;ls", "o/r\n"]) {
    const r = run(["pr", bad, "5"], { api: neverCalled });
    assert.equal(r.code, 2, JSON.stringify(bad));
  }
  for (const bad of ["0", "-1", "05", "1.5", "5 ", "five", "99999999999999999", "5;6", "../5", ""]) {
    assert.equal(run(["pr", "o/r", bad], { api: neverCalled }).code, 2, JSON.stringify(bad));
  }
  assert.equal(run(["pr", "o/r"], { api: neverCalled }).code, 2);
  assert.equal(run(["pr", "o/r", "5", "6"], { api: neverCalled }).code, 2);
});

test("an unknown subcommand, a different case, or none is refused", () => {
  for (const args of [[], ["Merge"], ["PR", "o/r", "5"], ["pr "], ["__proto__"], ["constructor"], ["toString"]])
    assert.equal(run(args, { api: neverCalled }).code, 2, JSON.stringify(args));
});

for (const sub of ["merge", "auto-merge"]) {
  const base = [sub, "o/r", "5", "--expected-head", SHA];

  test(`${sub} refuses without --owner-approved and calls nothing`, () => {
    const r = run(base, { api: neverCalled });
    assert.equal(r.code, 1);
    assert.equal(r.err, `fyrd gh ${sub}: ${REFUSAL}\n`);
    assert.equal(r.out, "");
  });

  test(`${sub} refuses every other form of the flag, even with --dry-run`, () => {
    const forms = [
      ["--owner-approved=true"], ["--owner-approved=1"], ["--Owner-Approved"], ["--owner_approved"], ["--owner-approve"], ["-owner-approved"],
      ["--owner-approved=false"], ["--owner-approved", "--owner-approved"],
    ];
    for (const f of forms) {
      for (const extra of [[], ["--dry-run"]]) {
        const r = run([...base, ...f, ...extra], { api: neverCalled });
        assert.notEqual(r.code, 0, JSON.stringify(f));
        assert.equal(r.out, "", JSON.stringify(f));
        assert.ok(r.err.includes(REFUSAL) || /--owner-approved given twice/.test(r.err), `${JSON.stringify(f)}: ${r.err}`);
      }
    }
    // The flag as the value of another flag is not the flag.
    const asValue = [sub, "o/r", "5", "--expected-head", "--owner-approved"];
    const r = run(asValue, { api: neverCalled });
    assert.notEqual(r.code, 0);
    assert.ok(r.err.includes(REFUSAL));
  });

  test(`${sub} with the flag makes exactly its one call`, () => {
    const { api, calls } = recorder(() => ({ head: { sha: SHA } }));
    const r = run([...base, "--owner-approved", "--merge-method", "squash"], { api });
    assert.equal(r.code, 0, r.err);
    if (sub === "merge") {
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0], { method: "PUT", path: "repos/o/r/pulls/5/merge", input: { sha: SHA, merge_method: "squash" } });
    } else {
      // The head is read again right before the queue call.
      assert.equal(calls.length, 2);
      assert.deepEqual(calls[0], { method: "GET", path: "repos/o/r/pulls/5", query: undefined, headers: undefined });
      assert.deepEqual(calls[1], { method: "POST", path: "repos/o/r/pulls/5/ccr/auto_merge", input: { merge_method: "squash" } });
    }
  });

  test(`${sub} --dry-run with the flag prints the call and makes none`, () => {
    const r = run([...base, "--owner-approved", "--dry-run"], { api: neverCalled });
    assert.equal(r.code, 0);
    assert.equal(JSON.parse(r.out).dryRun, true);
  });
}

test("auto-merge is bound to the head: it needs --expected-head and queues nothing when the head moved or can't be read", () => {
  const ok = ["auto-merge", "o/r", "5", "--owner-approved"];
  const missing = run(ok, { api: neverCalled });
  assert.equal(missing.code, 1);
  assert.match(missing.err, /needs --expected-head/);
  for (const sha of ["abc1234", SHA + "0", "HEAD", ""]) assert.equal(run([...ok, "--expected-head", sha], { api: neverCalled }).code, 2, JSON.stringify(sha));
  const other = "f".repeat(40);
  for (const answer of [{ head: { sha: other } }, { head: { sha: "main" } }, {}, null]) {
    const { api, calls } = recorder(() => answer);
    const r = run([...ok, "--expected-head", SHA], { api });
    assert.equal(r.code, 1, JSON.stringify(answer));
    assert.equal(calls.length, 1, "only the read, never the queue call");
    assert.equal(calls[0].method, "GET");
  }
  const { api, calls } = recorder(() => ({ head: { sha: SHA.toUpperCase() } }));
  assert.equal(run([...ok, "--expected-head", SHA.toUpperCase()], { api }).code, 0);
  assert.equal(calls.length, 2);
  const dry = run([...ok, "--expected-head", SHA, "--dry-run"], { api: neverCalled });
  assert.deepEqual(JSON.parse(dry.out).calls.map((c) => c.method), ["GET", "POST"]);
});

test("merge needs the full head SHA of the commit that was validated", () => {
  const ok = ["merge", "o/r", "5", "--owner-approved"];
  const missing = run(ok, { api: neverCalled });
  assert.equal(missing.code, 1);
  assert.match(missing.err, /needs --expected-head/);
  for (const sha of ["abc1234", SHA.slice(1), SHA + "0", "g" + SHA.slice(1), "HEAD", "main", `${SHA} `, ""]) {
    const r = run([...ok, "--expected-head", sha], { api: neverCalled });
    assert.equal(r.code, 2, JSON.stringify(sha));
  }
  const { api, calls } = recorder();
  assert.equal(run([...ok, "--expected-head", SHA.toUpperCase()], { api }).code, 0);
  assert.equal(calls[0].input.sha, SHA, "lower-cased");
  assert.equal(run([...ok, "--expected-head", SHA, "--merge-method", "fast-forward"], { api: neverCalled }).code, 2);
});

test("a review is posted as one call, with event COMMENT, from a file in a folder with spaces and non-ASCII", () => {
  const dir = tmp();
  try {
    const file = path.join(dir, "rev ü.json");
    fs.writeFileSync(file, JSON.stringify({ commit_id: SHA, body: "Summary \"quoted\" 'x' ü", comments: [{ path: "a b/ü.cs", line: 3, body: "**Minor** x" }] }));
    const { api, calls } = recorder();
    const r = run(["review", "o/r", "7", "--file", file], { api });
    assert.equal(r.code, 0, r.err);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], { method: "POST", path: "repos/o/r/pulls/7/reviews", input: { commit_id: SHA, body: "Summary \"quoted\" 'x' ü", event: "COMMENT", comments: [{ path: "a b/ü.cs", line: 3, body: "**Minor** x" }] } });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a review never approves or requests changes, and a file it can't read or wasn't written for is refused", () => {
  const good = { commit_id: SHA, body: "b", comments: [] };
  for (const event of ["APPROVE", "REQUEST_CHANGES", "approve", "", null]) assert.throws(() => reviewPayload({ ...good, event }), (e) => !(e instanceof UsageError) && /COMMENT only/.test(e.message), String(event));
  assert.equal(reviewPayload({ ...good, event: "COMMENT" }).event, "COMMENT");
  for (const bad of [null, [], "x", 3, { ...good, extra: 1 }, { ...good, commit_id: "abc" }, { body: "b" }, { ...good, body: "" }, { ...good, body: 5 },
    { ...good, comments: "x" }, { ...good, comments: [null] }, { ...good, comments: [{ path: "a", line: 0, body: "x" }] }, { ...good, comments: [{ path: "a", line: 1.5, body: "x" }] },
    { ...good, comments: [{ path: "", line: 1, body: "x" }] }, { ...good, comments: [{ path: "a", line: 1, body: "" }] }, { ...good, comments: [{ path: "a", line: 1, body: "x", side: "MIDDLE" }] },
    { ...good, comments: [{ path: "a", line: 1, body: "x", position: 3 }] }, { ...good, comments: [{ path: "a", line: 2, start_line: 3, body: "x" }] },
    { ...good, comments: Array.from({ length: 101 }, () => ({ path: "a", line: 1, body: "x" })) }])
    assert.throws(() => reviewPayload(bad), UsageError, JSON.stringify(bad)?.slice(0, 80));
  assert.equal(run(["review", "o/r", "7", "--file", path.join(os.tmpdir(), "no such ü file.json")], { api: neverCalled }).code, 2);
  assert.equal(run(["review", "o/r", "7"], { api: neverCalled }).code, 2);
  const dir = tmp();
  try {
    const f = path.join(dir, "x.json");
    fs.writeFileSync(f, "{not json");
    assert.equal(run(["review", "o/r", "7", "--file", f], { api: neverCalled }).code, 2);
    fs.writeFileSync(f, JSON.stringify({ ...good, event: "APPROVE" }));
    assert.equal(run(["review", "o/r", "7", "--file", f], { api: neverCalled }).code, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("reply, resolve, ready, draft and rerun-failed make their one call", () => {
  const expect = (args, call) => {
    const { api, calls } = recorder();
    const r = run(args, { api });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(calls, [call]);
  };
  expect(["reply", "o/r", "7", "99", "--body", "Fixed in abc \"x\" ü"], { method: "POST", path: "repos/o/r/pulls/7/comments/99/replies", input: { body: "Fixed in abc \"x\" ü" } });
  expect(["resolve", "o/r", "7", "99"], { method: "POST", path: "repos/o/r/pulls/7/ccr/comments/99/resolve" });
  expect(["ready", "o/r", "7"], { method: "POST", path: "repos/o/r/pulls/7/ccr/ready_for_review" });
  expect(["draft", "o/r", "7"], { method: "POST", path: "repos/o/r/pulls/7/ccr/convert_to_draft" });
  expect(["rerun-failed", "o/r", "42"], { method: "POST", path: "repos/o/r/actions/runs/42/rerun-failed-jobs" });
  expect(["stack", "o/r", "7"], { method: "GET", path: "repos/o/r/stacks", query: { pull_request: "7" }, headers: ["X-GitHub-Api-Version: 2026-03-10"] });
  for (const args of [["reply", "o/r", "7", "99"], ["reply", "o/r", "7", "99", "--body", "x", "--body-file", "y"], ["reply", "o/r", "7", "99", "--body", "  "], ["reply", "o/r", "7", "x", "--body", "b"], ["resolve", "o/r", "7", "9;9"]])
    assert.equal(run(args, { api: neverCalled }).code, 2, JSON.stringify(args));
});

test("open-draft always opens a draft, and takes only branch names", () => {
  const { api, calls } = recorder();
  const args = ["open-draft", "o/r", "--head", "fyrd/builder-1", "--base", "main", "--title", "Title \"q\" ü", "--body", "Body"];
  assert.equal(run(args, { api }).code, 0);
  assert.deepEqual(calls[0], { method: "POST", path: "repos/o/r/pulls", input: { title: "Title \"q\" ü", head: "fyrd/builder-1", base: "main", body: "Body", draft: true } });
  for (const head of ["", "-x", "a b", "a..b", "a~1", "a:b:c", "a\nb", "a.lock", "a/", "a[", "a\\b"]) {
    const bad = ["open-draft", "o/r", "--head", head, "--base", "main", "--title", "t", "--body", "b"];
    assert.equal(run(bad, { api: neverCalled }).code, 2, JSON.stringify(head));
  }
  assert.equal(run(["open-draft", "o/r", "--head", "a", "--base", "b", "--body", "b"], { api: neverCalled }).code, 2);
  assert.equal(run(["open-draft", "o/r", "--head", "me:feature", "--base", "main", "--title", "t", "--body", "b"], { api }).code, 0);
});

test("reads page with per_page=100 and page=N until a short page, and never return a truncated list", () => {
  const rows = (n) => Array.from({ length: n }, (_, i) => ({ i }));
  const pages = [rows(100), rows(100), rows(3)];
  const { api, calls } = recorder((c) => (c.path.endsWith("/threads") || c.path.includes("review_threads") ? pages[Number(c.query.page) - 1] : {}));
  const r = run(["threads", "o/r", "7"], { api });
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(r.out).length, 203);
  assert.deepEqual(calls.map((c) => c.query), [1, 2, 3].map((page) => ({ per_page: "100", page: String(page) })));
  // Exactly one full page still asks for the next, which is empty.
  const full = recorder((c) => (c.query.page === "1" ? rows(100) : []));
  assert.equal(JSON.parse(run(["threads", "o/r", "7"], { api: full.api }).out).length, 100);
  assert.equal(full.calls.length, 2);
  // Never-ending full pages fail: no silent cut-off.
  const endless = recorder(() => rows(100));
  const e = run(["threads", "o/r", "7"], { api: endless.api });
  assert.equal(e.code, 1);
  assert.match(e.err, /more than 3000 items/);
  assert.equal(endless.calls.length, 30);
  // A non-list answer fails.
  assert.equal(run(["threads", "o/r", "7"], { api: () => ({ message: "x" }) }).code, 1);
});

test("pr reads the pull request with its files, commits, reviews, comments and timeline", () => {
  const { api, calls } = recorder((c) => (c.query ? [] : { number: 7, changed_files: 0, commits: 0 }));
  const r = run(["pr", "o/r", "7"], { api });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(Object.keys(JSON.parse(r.out)), ["pull", "files", "commits", "reviews", "reviewComments", "comments", "timeline"]);
  assert.deepEqual(calls.map((c) => c.path), ["pulls/7", "pulls/7/files", "pulls/7/commits", "pulls/7/reviews", "pulls/7/comments", "issues/7/comments", "issues/7/timeline"].map((p) => `repos/o/r/${p}`));
});

test("pr fails when a list is not the whole diff or branch", () => {
  const answer = (pull, n) => (c) => (c.path.endsWith("/files") ? (c.query.page === "1" ? Array.from({ length: n.files }, () => ({})) : []) : c.path.endsWith("/commits") ? (c.query.page === "1" ? Array.from({ length: n.commits }, () => ({})) : []) : c.query ? [] : pull);
  const good = run(["pr", "o/r", "7"], { api: answer({ changed_files: 2, commits: 3 }, { files: 2, commits: 3 }) });
  assert.equal(good.code, 0, good.err);
  const files = run(["pr", "o/r", "7"], { api: answer({ changed_files: 5, commits: 3 }, { files: 2, commits: 3 }) });
  assert.equal(files.code, 1);
  assert.match(files.err, /read 2 files but .* 5/);
  const commits = run(["pr", "o/r", "7"], { api: answer({ changed_files: 2, commits: 4 }, { files: 2, commits: 3 }) });
  assert.equal(commits.code, 1);
  assert.match(commits.err, /read 3 commits but .* 4/);
  assert.equal(run(["pr", "o/r", "7"], { api: answer({}, { files: 0, commits: 0 }) }).code, 1, "no counts to check against: fail closed");
});

test("checks reads the head commit's check runs and its combined legacy statuses", () => {
  const { api, calls } = recorder((c) => (c.path.endsWith("/check-runs") ? { total_count: 1, check_runs: [{ name: "build" }] } : c.path.endsWith("/status") ? { state: "failure", total_count: 1, statuses: [{ context: "ci/legacy", state: "failure" }] } : { head: { sha: SHA } }));
  const r = run(["checks", "o/r", "7"], { api });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(JSON.parse(r.out), { head_sha: SHA, total_count: 1, check_runs: [{ name: "build" }], status: { state: "failure", total_count: 1, statuses: [{ context: "ci/legacy", state: "failure" }] } });
  assert.equal(calls[1].path, `repos/o/r/commits/${SHA}/check-runs`);
  assert.equal(calls[2].path, `repos/o/r/commits/${SHA}/status`);
  // A pull request answer without a usable head SHA fails instead of reading some other ref.
  assert.equal(run(["checks", "o/r", "7"], { api: () => ({ head: { sha: "main" } }) }).code, 1);
});

test("search sends the query as a field (spaces, quotes and non-ASCII intact) and says when the results are cut at 1000", () => {
  const q = "repo:o/r is:pr \"a b\" 'c' ü";
  const { api, calls } = recorder((c) => ({ total_count: 5000, items: Array.from({ length: 100 }, () => ({})) }));
  const r = run(["search", "issues", "--query", q], { api });
  assert.equal(r.code, 0, r.err);
  assert.equal(calls.length, 10);
  assert.equal(calls[0].query.q, q);
  const out = JSON.parse(r.out);
  assert.equal(out.incomplete, true);
  assert.equal(out.total_count, 5000);
  assert.equal(out.incomplete_results, false);
  // The API's own incomplete_results (a timed-out search) is passed on.
  const slow = JSON.parse(run(["search", "code", "--query", "x"], { api: () => ({ total_count: 1, incomplete_results: true, items: [{}] }) }).out);
  assert.equal(slow.incomplete_results, true);
  assert.equal(slow.incomplete, false);
  for (const args of [["search", "users", "--query", "x"], ["search", "issues"], ["search", "issues", "--query", " "], ["search", "issues", "--query", "x".repeat(257)], ["search", "o/r", "--query", "x"]])
    assert.equal(run(args, { api: neverCalled }).code, 2, JSON.stringify(args));
});

test("--dry-run prints the plan of every subcommand and calls nothing", () => {
  const dir = tmp();
  try {
    const review = path.join(dir, "r.json");
    fs.writeFileSync(review, JSON.stringify({ commit_id: SHA, body: "b" }));
    const argsOf = {
      pr: ["o/r", "7"], review: ["o/r", "7", "--file", review], reply: ["o/r", "7", "9", "--body", "x"], threads: ["o/r", "7"], resolve: ["o/r", "7", "9"],
      "open-draft": ["o/r", "--head", "a", "--base", "b", "--title", "t", "--body", "x"], ready: ["o/r", "7"], draft: ["o/r", "7"],
      "auto-merge": ["o/r", "7", "--owner-approved", "--expected-head", SHA], merge: ["o/r", "7", "--owner-approved", "--expected-head", SHA], checks: ["o/r", "7"],
      "rerun-failed": ["o/r", "9"], stack: ["o/r", "7"], search: ["issues", "--query", "x"],
    };
    assert.deepEqual(Object.keys(argsOf).sort(), Object.keys(COMMANDS).sort(), "a case for every subcommand");
    for (const [name, args] of Object.entries(argsOf)) {
      const r = run([name, ...args, "--dry-run"], { api: neverCalled });
      assert.equal(r.code, 0, `${name}: ${r.err}`);
      const plan = JSON.parse(r.out);
      assert.equal(plan.dryRun, true);
      assert.ok(plan.calls.length >= 1);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("gh is started with an argument list, never a shell, and a body goes in on stdin", () => {
  const seen = [];
  const fake = (cmd, args, opts) => { seen.push({ cmd, args, opts }); return { status: 0, stdout: "{\"ok\":true}", stderr: "" }; };
  const q = "a b \"c\" 'd' ü ; $(x) `y`";
  assert.deepEqual(ghExec({ method: "GET", path: "search/issues", query: { q, per_page: "100", page: "1" } }, fake), { ok: true });
  assert.deepEqual(seen[0].args, ["api", "--method", "GET", "search/issues", "-f", `q=${q}`, "-f", "per_page=100", "-f", "page=1"]);
  assert.equal(seen[0].cmd, "gh");
  assert.ok(!seen[0].opts.shell, "no shell");
  assert.ok(!seen[0].args.includes("--paginate"));
  ghExec({ method: "POST", path: "repos/o/r/pulls", input: { body: "x \"y\" ü" }, headers: ["X-GitHub-Api-Version: 2026-03-10"] }, fake);
  assert.deepEqual(seen[1].args, ["api", "--method", "POST", "repos/o/r/pulls", "-H", "X-GitHub-Api-Version: 2026-03-10", "--input", "-"]);
  assert.equal(seen[1].opts.input, JSON.stringify({ body: "x \"y\" ü" }));
});

test("gh failing, missing or answering something other than JSON is an error, and an empty answer is null", () => {
  const status = (s, stdout = "", stderr = "") => () => ({ status: s, stdout, stderr });
  assert.throws(() => ghExec({ method: "GET", path: "p" }, status(1, "", "HTTP 404")), /failed \(exit 1\): HTTP 404/);
  assert.throws(() => ghExec({ method: "GET", path: "p" }, () => ({ error: new Error("ENOENT"), status: null })), /could not run gh: ENOENT/);
  assert.throws(() => ghExec({ method: "GET", path: "p" }, status(0, "<html>")), /other than JSON/);
  assert.equal(ghExec({ method: "POST", path: "p" }, status(0, "")), null);
  // The exit code of the command follows.
  const r = run(["ready", "o/r", "7"], { api: () => { throw new Error("boom"); } });
  assert.equal(r.code, 1);
  assert.match(r.err, /boom/);
});

// The command as a session runs it: through bin/fyrd, from another working directory, with arguments that need quoting.
const fyrd = (args, opts = {}) => spawnSync(process.execPath, [bin, ...args], { encoding: "utf8", cwd: os.tmpdir(), ...opts });

test("bin/fyrd gh refuses a merge without the flag, from another working directory", () => {
  const r = fyrd(["gh", "merge", "o/r", "5", "--expected-head", SHA]);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, `fyrd gh merge: ${REFUSAL}\n`);
  assert.equal(fyrd(["gh", "auto-merge", "o/r", "5"]).status, 1);
  assert.equal(fyrd(["gh", "merge", "o/r", "5", "--owner-approved=true", "--expected-head", SHA]).status, 2);
});

test("bin/fyrd gh --dry-run keeps spaces, quotes and non-ASCII in an argument whole", () => {
  const body = "Body with \"quotes\", 'single', spaces and ü ✓";
  const r = fyrd(["gh", "reply", "o/r", "7", "99", "--body", body, "--dry-run"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).calls[0].input.body, body);
  const dir = tmp();
  try {
    const file = path.join(dir, "ü body.md");
    fs.writeFileSync(file, body);
    const f = fyrd(["gh", "open-draft", "o/r", "--head", "h", "--base", "main", "--title", "T ü", "--body-file", file, "--dry-run"]);
    assert.equal(f.status, 0, f.stderr);
    assert.equal(JSON.parse(f.stdout).calls[0].input.body, body);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("bin/fyrd with another command hands it to the next fyrd on PATH, or says there is none", { skip: process.platform === "win32" && "the stub is a shell script" }, () => {
  const none = fyrd(["up"], { env: { ...process.env, PATH: path.dirname(process.execPath) } });
  assert.equal(none.status, 2);
  assert.match(none.stderr, /No other `fyrd` command/);
  const dir = tmp();
  try {
    const stub = path.join(dir, "fyrd");
    fs.writeFileSync(stub, "#!/bin/sh\nprintf 'other:%s\\n' \"$*\"\nexit 7\n", { mode: 0o755 });
    const r = fyrd(["up", "a b"], { env: { ...process.env, PATH: `${path.dirname(bin)}${path.delimiter}${dir}${path.delimiter}${path.dirname(process.execPath)}` } });
    assert.equal(r.status, 7);
    assert.equal(r.stdout, "other:up a b\n");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("bin/fyrd with two plugin copies on PATH skips the other copy, and refuses when the guard is already set", { skip: process.platform === "win32" && "the stub is a shell script" }, () => {
  const dir = tmp(), copy = tmp(), real = tmp();
  try {
    fs.mkdirSync(path.join(copy, "bin"));
    const second = path.join(copy, "bin", "fyrd");
    fs.copyFileSync(bin, second);
    fs.chmodSync(second, 0o755);
    fs.writeFileSync(path.join(real, "fyrd"), "#!/bin/sh\nprintf 'real:%s:%s\\n' \"$FYRD_BIN_SHIM\" \"$*\"\n", { mode: 0o755 });
    const env = { ...process.env, PATH: [path.dirname(bin), path.dirname(second), real, path.dirname(process.execPath)].join(path.delimiter) };
    const r = spawnSync(process.execPath, [bin, "up"], { encoding: "utf8", cwd: dir, env, timeout: 20000 });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "real:1:up\n");
    // Only copies on PATH: no other fyrd, no loop.
    const only = { ...process.env, PATH: [path.dirname(bin), path.dirname(second), path.dirname(process.execPath)].join(path.delimiter) };
    const n = spawnSync(process.execPath, [bin, "up"], { encoding: "utf8", cwd: dir, env: only, timeout: 20000 });
    assert.equal(n.status, 2);
    assert.match(n.stderr, /No other `fyrd` command/);
    // The env guard alone refuses, and gh is unaffected.
    const g = spawnSync(process.execPath, [bin, "up"], { encoding: "utf8", cwd: dir, env: { ...env, FYRD_BIN_SHIM: "1" }, timeout: 20000 });
    assert.equal(g.status, 2);
    assert.match(g.stderr, /refusing to loop/);
    const gh = spawnSync(process.execPath, [bin, "gh", "pr", "o/r", "5", "--dry-run"], { encoding: "utf8", cwd: dir, env: { ...env, FYRD_BIN_SHIM: "1" }, timeout: 20000 });
    assert.equal(gh.status, 0, gh.stderr);
  } finally { for (const d of [dir, copy, real]) fs.rmSync(d, { recursive: true, force: true }); }
});
