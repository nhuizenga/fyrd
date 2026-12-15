import { expect, test, type Locator } from "@playwright/test";
import { LONG_TITLE, QUESTION, SESSIONS, docsTranscript, item, longTranscript, mockApi, prStatus, session } from "./mockApi";

const fontOf = (l: Locator) => l.evaluate((el) => getComputedStyle(el).fontFamily);
const box = async (l: Locator) => (await l.boundingBox())!;

test.describe("Sessions", () => {
  test.beforeEach(async ({ page }) => {
    await mockApi(page, { transcripts: { session_b1: longTranscript(), session_b2: docsTranscript() }, questions: [QUESTION] });
  });

  test("PR numbers, commits and branches in messages link to the session's repository", async ({ page }) => {
    const text = "Opened PR #12 (fixes #13) on `fyrd/foo-1`, see a1b2c3d and fyrd/bar-2. Not a link: 1234567 and src/a.ts, [kept #14](https://example.com).";
    await mockApi(page, {
      sessions: [session({ id: "session_l", title: "builder-links", repo: "acme/sieve", branch: "fyrd/foo-1", pullRequests: ["https://github.com/acme/sieve/pull/12"] })],
      transcripts: { session_l: [item({ text })] },
    });
    await page.goto("/#/sessions/session_l");
    const log = page.getByRole("log", { name: "Messages" });
    const base = "https://github.com/acme/sieve";
    await expect(log.getByRole("link", { name: "#12" })).toHaveAttribute("href", `${base}/pull/12`);
    await expect(log.getByRole("link", { name: "#13" })).toHaveAttribute("href", `${base}/pull/13`);
    await expect(log.getByRole("link", { name: "fyrd/foo-1" })).toHaveAttribute("href", `${base}/tree/fyrd/foo-1`);
    await expect(log.getByRole("link", { name: "a1b2c3d" })).toHaveAttribute("href", `${base}/commit/a1b2c3d`);
    await expect(log.getByRole("link", { name: "fyrd/bar-2" })).toHaveAttribute("href", `${base}/tree/fyrd/bar-2`);
    await expect(log.getByRole("link", { name: "kept #14" })).toHaveAttribute("href", "https://example.com");
    await expect(log.getByRole("link")).toHaveCount(6);
  });

  test("several repositories: references link to the repo the session's PRs and primary repo point at", async ({ page }) => {
    const prUrl = "https://github.com/acme/api/pull/7";
    const pr = { url: prUrl, number: 7, title: "T", state: "open", draft: false, checks: "passing", canMerge: true, head: "team/topic-x", base: "develop",
      checksPassed: 0, checksFailed: 0, checksPending: 0, failingCheck: null, review: "none", mergeable: "mergeable", mergeState: "clean" } as const;
    const text = "Done in #7, follow-up #8 on team/topic-x (a1b2c3d), see fyrd/own-1.";
    await mockApi(page, {
      sessions: [session({ id: "session_m", title: "builder-multi", repo: "acme/web", repos: ["acme/web", "acme/api"], branches: ["fyrd/own-1"], pullRequests: [prUrl] })],
      listedPrs: [pr],
      transcripts: { session_m: [item({ text })] },
    });
    await page.goto("/#/sessions/session_m");
    const log = page.getByRole("log", { name: "Messages" });
    await expect(log.getByRole("link", { name: "#7" })).toHaveAttribute("href", "https://github.com/acme/api/pull/7");
    await expect(log.getByRole("link", { name: "#8" })).toHaveAttribute("href", "https://github.com/acme/web/pull/8");
    await expect(log.getByRole("link", { name: "team/topic-x" })).toHaveAttribute("href", "https://github.com/acme/api/tree/team/topic-x");
    await expect(log.getByRole("link", { name: "a1b2c3d" })).toHaveAttribute("href", "https://github.com/acme/web/commit/a1b2c3d");
    await expect(log.getByRole("link", { name: "fyrd/own-1" })).toHaveAttribute("href", "https://github.com/acme/web/tree/fyrd/own-1");
  });

  test("branches that exist in the repo link once the server confirms them, path-like ones included; ordinary words and paths that are not branches do not", async ({ page }) => {
    const text = "Pushed `team/topic-x`, alice/wip and my-topic. Merge into develop (or `develop`). Under directories: docs/x and src/a.ts, dependabot/npm_and_yarn/foo-1.2. Not branches: well-known.";
    const { branchRequests } = await mockApi(page, {
      sessions: [session({ id: "session_v", title: "builder-verify", repo: "acme/sieve", branch: "fyrd/foo-1" })],
      transcripts: { session_v: [item({ text })] },
      branches: { "acme/sieve": ["team/topic-x", "my-topic", "develop", "docs/x", "dependabot/npm_and_yarn/foo-1.2"] },
    });
    await page.goto("/#/sessions/session_v");
    const log = page.getByRole("log", { name: "Messages" });
    const base = "https://github.com/acme/sieve";
    await expect(log.getByRole("link", { name: "team/topic-x" })).toHaveAttribute("href", `${base}/tree/team/topic-x`);
    await expect(log.getByRole("link", { name: "my-topic" })).toHaveAttribute("href", `${base}/tree/my-topic`);
    // `develop` links only as a code span; the plain word and a branch that does not exist stay text.
    await expect(log.getByRole("link", { name: "develop" })).toHaveCount(1);
    await expect(log.getByRole("link", { name: "develop" }).locator("code")).toHaveCount(1);
    await expect(log.getByRole("link", { name: "alice/wip" })).toHaveCount(0);
    // A name under a directory prefix or ending like an extension links when it exists; a file path that is no branch stays plain.
    await expect(log.getByRole("link", { name: "docs/x" })).toHaveAttribute("href", `${base}/tree/docs/x`);
    await expect(log.getByRole("link", { name: "dependabot/npm_and_yarn/foo-1.2" })).toHaveAttribute("href", `${base}/tree/dependabot/npm_and_yarn/foo-1.2`);
    await expect(log.getByRole("link", { name: "src/a.ts" })).toHaveCount(0);
    await expect(log.getByRole("link")).toHaveCount(5);
    await expect(log.getByText("alice/wip")).toBeVisible();
    // One batched request, for the candidates only (no plain ordinary words).
    expect(branchRequests).toHaveLength(1);
    expect(branchRequests[0].sessionId).toBe("session_v");
    expect(branchRequests[0].names.sort()).toEqual([
      "alice/wip", "dependabot/npm_and_yarn/foo-1.2", "develop", "docs/x", "my-topic", "src/a.ts", "team/topic-x", "well-known",
    ]);
  });

  test("a session with no repository and no pull request makes no branch request", async ({ page }) => {
    const { branchRequests } = await mockApi(page, {
      sessions: [session({ id: "session_n", title: "builder-norepo", repo: null, branch: null })],
      transcripts: { session_n: [item({ text: "Pushed team/topic-x and docs/x" })] },
      branches: { "acme/sieve": ["team/topic-x"] },
    });
    await page.goto("/#/sessions/session_n");
    const log = page.getByRole("log", { name: "Messages" });
    await expect(log.getByText(/Pushed team\/topic-x/)).toBeVisible();
    await page.waitForTimeout(800);
    expect(branchRequests).toHaveLength(0);
    await expect(log.getByRole("link")).toHaveCount(0);
  });

  test("a branch is linked in the repo of a multi-repo session that has it", async ({ page }) => {
    await mockApi(page, {
      sessions: [session({ id: "session_m2", title: "builder-multi2", repo: "acme/web", repos: ["acme/web", "acme/api"] })],
      transcripts: { session_m2: [item({ text: "Pushed team/topic-y" })] },
      branches: { "acme/web": [], "acme/api": ["team/topic-y"] },
    });
    await page.goto("/#/sessions/session_m2");
    await expect(page.getByRole("log", { name: "Messages" }).getByRole("link", { name: "team/topic-y" }))
      .toHaveAttribute("href", "https://github.com/acme/api/tree/team/topic-y");
  });

  test("when the branch check is unavailable the message renders as before, with no error shown", async ({ page }) => {
    const { branchRequests } = await mockApi(page, {
      sessions: [session({ id: "session_u", title: "builder-down", repo: "acme/sieve", branch: "fyrd/foo-1" })],
      transcripts: { session_u: [item({ text: "Pushed team/topic-x, see #12 and fyrd/foo-1" })] },
      branches: "unavailable",
    });
    await page.goto("/#/sessions/session_u");
    const log = page.getByRole("log", { name: "Messages" });
    await expect(log.getByRole("link", { name: "#12" })).toBeVisible();
    await expect.poll(() => branchRequests.length).toBe(1);
    await expect(log.getByText(/Pushed team\/topic-x/)).toBeVisible();
    await expect(log.getByRole("link")).toHaveCount(2);
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  test("deep link opens the session; panes scroll on their own and the composer stays visible", async ({ page }) => {
    await page.goto("/#/sessions/session_b1");
    await expect(page.getByRole("heading", { name: "builder-prime-sieve" })).toBeVisible();
    const log = page.getByRole("log", { name: "Messages" });
    await expect(log.getByText("Step 30:")).toBeVisible();

    // The page itself never scrolls; the thread does.
    const pageScrolls = await page.evaluate(() => document.scrollingElement!.scrollHeight > window.innerHeight);
    expect(pageScrolls).toBe(false);
    expect(await log.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

    // Newest message in view (the thread is scrolled to its end); the composer is at the bottom of the viewport.
    const gap = () => log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    await expect.poll(gap).toBeLessThan(50);
    await page.waitForTimeout(500);
    expect(await gap()).toBeLessThan(50);
    await expect(log.getByText("Done")).toBeInViewport();
    const composer = page.getByLabel("Message this session");
    await expect(composer).toBeInViewport();
    expect((await box(composer)).y).toBeGreaterThan(900 - 150);

    // Scrolling the thread leaves the list and details where they are.
    const list = page.getByRole("complementary", { name: "Session list" });
    const before = await box(list);
    await log.hover();
    await page.mouse.wheel(0, -2000);
    await expect.poll(gap).toBeGreaterThan(500);
    expect(await box(list)).toEqual(before);
    await expect(composer).toBeInViewport();
  });

  test("everything uses Nunito Sans", async ({ page }) => {
    await page.goto("/#/sessions/session_b1");
    await expect(page.getByText("Step 1:")).toBeVisible();
    for (const l of [
      page.getByText("Step 1:"),
      page.getByRole("button", { name: /^(?!Export|Archive|Rename).*builder-prime-sieve/ }).locator(".session-row-title"),
      page.getByLabel("Message this session"),
      page.getByRole("button", { name: "Send", exact: true }),
    ]) {
      expect(await fontOf(l)).toContain("Nunito Sans");
    }
  });

  test("bubbles: agent left on gray, owner right on blue; markdown renders", async ({ page }) => {
    await page.goto("/#/sessions/session_b1");
    const log = page.getByRole("log", { name: "Messages" });
    const agent = log.locator(".msg-agent").first();
    const user = log.locator(".msg-user").first();
    await expect(user).toHaveText("Build a prime sieve.");
    const logBox = await box(log);
    const [a, u] = [await box(agent), await box(user)];
    expect(a.x - logBox.x).toBeLessThan(30);
    expect(logBox.x + logBox.width - (u.x + u.width)).toBeLessThan(30);
    // Full width apart from a small offset on the opposite side, whatever the text length.
    const short = log.locator(".msg-user").first();
    expect(a.width).toBeGreaterThan(logBox.width * 0.85);
    expect((await box(short)).width).toBeGreaterThan(logBox.width * 0.85);
    expect(u.x - logBox.x).toBeGreaterThan(30);
    const bg = (l: Locator) => l.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(await bg(agent)).not.toEqual(await bg(user));
    await expect(agent.locator("strong")).toHaveText("progress");
    await expect(agent.locator("code")).toHaveText("code_0");
    await expect(log.locator("table")).toBeVisible();
  });

  test("Enter sends, Shift+Enter adds a line", async ({ page }) => {
    const { sent } = await mockApi(page, { transcripts: { session_b1: longTranscript() } });
    await page.goto("/#/sessions/session_b1");
    const composer = page.getByLabel("Message this session");
    await composer.fill("first");
    await composer.press("Shift+Enter");
    await composer.pressSequentially("second");
    await expect(composer).toHaveValue("first\nsecond");
    await composer.press("Enter");
    await expect(composer).toHaveValue("");
    expect(sent).toContainEqual({ url: "/api/hub/sessions/session_b1/message", body: { text: "first\nsecond" } });
  });

  test("Export downloads the session's events as .jsonl", async ({ page }) => {
    await page.goto("/#/sessions");
    const list = page.getByRole("complementary", { name: "Session list" });
    const download = page.waitForEvent("download");
    await list.getByRole("listitem").filter({ hasText: "builder-docs" }).hover();
    await list.getByRole("button", { name: "Export builder-docs" }).click();
    expect((await download).suggestedFilename()).toMatch(/\.jsonl$/);
  });

  test("the first listed session's actions still appear above it, over its group heading, and stay clickable", async ({ page }) => {
    await page.goto("/#/sessions");
    const list = page.getByRole("complementary", { name: "Session list" });
    const firstItem = list.locator(".session-groups.pane-scroll .session-item").first();
    const row = firstItem.locator(".row-btn");
    const actions = firstItem.locator(".session-item-actions");
    await row.hover();
    await expect(actions).toBeVisible();
    expect((await box(actions)).y + (await box(actions)).height).toBeLessThanOrEqual((await box(row)).y + 4);
    const download = page.waitForEvent("download");
    await actions.getByRole("button", { name: /^Export / }).click();
    expect((await download).suggestedFilename()).toMatch(/\.jsonl$/);
  });

  test("list: New controller row, search, then controllers with their children; rows highlight on hover", async ({ page }) => {
    await page.goto("/#/sessions");
    const list = page.getByRole("complementary", { name: "Session list" });
    const y = async (l: Locator) => (await box(l)).y;
    const x = async (l: Locator) => (await box(l)).x;
    const form = list.getByRole("button", { name: /^New controller/ });
    const ctl = list.getByRole("button", { name: /^(?!Export|Archive|Rename|Collapse|Expand|Send|New controller).*Controller role/ });
    const archive = list.getByRole("button", { name: "Archive Controller role" });
    const search = list.getByLabel("Search sessions");
    const first = list.getByRole("button", { name: /^(?!Export|Archive|Rename).*builder-prime-sieve/ });
    // The New controller row is at the very top, then the search, then the controller with its summary and its children indented.
    expect(await y(form)).toBeLessThan(await y(search));
    expect(await y(search)).toBeLessThan(await y(ctl));
    await expect(ctl).toContainText("Ship the prime sieve");
    expect(await x(first)).toBeGreaterThan((await x(ctl)) + 8);
    // The controller's actions are icons just above its row, right-aligned; they appear after a deliberate hover.
    await expect(archive).toBeHidden();
    await ctl.hover();
    await expect(archive).toBeVisible();
    expect((await y(archive)) + (await box(archive)).height).toBeLessThanOrEqual((await y(ctl)) + 4);
    await expect(archive).toHaveText("");
    await expect(archive.locator("svg")).toBeVisible();
    // Rows carry the status icon, title and repo chip.
    await expect(first).toHaveText(/^builder-prime-sievesieve$/);
    expect(await y(ctl)).toBeLessThan(await y(first));
    await expect(first.getByRole("img", { name: "Running" })).toBeVisible();
    await expect(list.getByRole("button", { name: /^(?!Export|Archive|Rename).*builder-docs/ }).getByRole("img", { name: "Waiting for you" })).toBeVisible();
    const bg = (l: Locator) => l.evaluate((el) => getComputedStyle(el).backgroundColor);
    await page.mouse.move(0, 0); // off the controller row hovered above
    const rows = list.locator(".session-groups .row-btn");
    const bgs = await rows.evaluateAll((els) => els.map((el) => getComputedStyle(el).backgroundColor));
    expect(new Set(bgs).size).toBe(1); // no zebra stripes
    const docs = list.getByRole("button", { name: /^(?!Export|Archive|Rename).*builder-docs/ });
    const resting = await bg(docs);
    await docs.hover();
    await expect.poll(() => bg(docs)).not.toBe(resting);

    await search.fill("docs");
    await expect(ctl).toBeVisible();
    await expect(first).toBeHidden();
  });

  test("details pane order and relative times", async ({ page }) => {
    await page.goto("/#/sessions/session_b1");
    const pane = page.getByRole("complementary", { name: "Session details" });
    await expect(pane.locator("h4")).toHaveText(["Estimated cost", "Details", "Pull requests", "Tags"]);
    await expect(pane.locator("dt")).toHaveText(["Role", "Repository", "Branch", "Started", "Last activity"]);
    await expect(pane.locator("dd").nth(3)).toHaveText("1 day ago");
    await expect(pane.locator("dd").nth(4)).toHaveText("5 minutes ago");
  });

  test("cost block shows spend against the limit and +$25 posts a raise", async ({ page }) => {
    const { sent } = await mockApi(page, { transcripts: {} });
    await page.goto("/#/sessions/session_b1");
    await expect(page.getByText("Fyrd today: $120.00 of $500.00")).toBeVisible();
    const pane = page.getByRole("complementary", { name: "Session details" });
    await expect(pane.getByText("$47.50 (estimated)")).toBeVisible();
    await expect(pane.getByRole("progressbar", { name: "95 percent of today's $50.00 limit used" })).toBeVisible();
    await pane.getByRole("button", { name: "+$25 to today's limit" }).click();
    await expect.poll(() => sent).toContainEqual({ url: "/api/hub/sessions/session_b1/budget", body: { amountUsd: 25 } });
    await expect(pane.getByText("63% of $75.00 limit today")).toBeVisible();
  });

  test("a pending question is answerable in the thread; free text goes through the composer", async ({ page }) => {
    const { sent } = await mockApi(page, { transcripts: { session_b2: docsTranscript() }, questions: [QUESTION] });
    await page.goto("/#/sessions/session_b2");
    const card = page.getByRole("region", { name: "Question waiting for you" });
    await expect(card.getByRole("button", { name: "Markdown" })).toBeVisible();
    await expect(card.getByText("Plain text that renders anywhere")).toBeVisible();
    await card.getByLabel("Your answer").fill("reStructuredText");
    await card.getByRole("button", { name: "Send" }).click();
    await expect.poll(() => sent).toContainEqual({ url: "/api/hub/questions/session_b2%3Areq1%3A0/answer", body: { text: "reStructuredText" } });
  });

  test("long option descriptions keep the answer buttons a stacked, clickable list (single and multi select)", async ({ page }) => {
    const long = "A rule applies only to the table it's defined on. Facts declare their own rule, and may reuse a dim's rule with a short `inherit: <join name>` form. The validator flags a fact that joins a policied dim with no rule, so a gap can't ship silently.";
    const options = ["Explicit per table (Recommended)", "Auto-propagate along joins", "Only the defined table"];
    const single = { ...QUESTION, options, descriptions: [long, long, long] };
    const { sent } = await mockApi(page, { transcripts: { session_b2: docsTranscript() }, questions: [single] });
    await page.goto("/#/sessions/session_b2");
    const card = page.getByRole("region", { name: "Question waiting for you" });
    const boxes = await Promise.all(options.map(async (o) => box(card.getByRole("button", { name: o }))));
    // One column: same left edge, each below the one before, and each description sits under its own button.
    for (const [i, b] of boxes.entries()) {
      expect(b.x).toBe(boxes[0].x);
      if (i > 0) expect(b.y).toBeGreaterThan(boxes[i - 1].y + boxes[i - 1].height);
    }
    expect((await box(card.getByText(long).first())).y).toBeGreaterThan(boxes[0].y + boxes[0].height - 1);
    expect((await box(card.getByText(long).first())).y).toBeLessThan(boxes[1].y);
    await card.getByRole("button", { name: options[1] }).click();
    await expect.poll(() => sent).toContainEqual({ url: "/api/hub/questions/session_b2%3Areq1%3A0/answer", body: { choice: options[1] } });
  });

  test("a multi-select question with long descriptions has checkboxes and Send", async ({ page }) => {
    const long = "Every many_to_one join path to a policied table applies its rule (row visible only if visible via all), and a NULL FK on a propagated join hides the row.";
    const multi = { ...QUESTION, multiSelect: true, options: ["All paths", "Designated path only"], descriptions: [long, long] };
    const { sent } = await mockApi(page, { transcripts: { session_b2: docsTranscript() }, questions: [multi] });
    await page.goto("/#/sessions/session_b2");
    const card = page.getByRole("region", { name: "Question waiting for you" });
    await expect(card.getByText(long)).toHaveCount(2);
    await card.getByText("Designated path only").click();
    await card.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => sent).toContainEqual({ url: "/api/hub/questions/session_b2%3Areq1%3A0/answer", body: { text: "Designated path only" } });
  });

  test("Add repository sends the attach request", async ({ page }) => {
    const { sent } = await mockApi(page, { transcripts: {} });
    await page.goto("/#/sessions/session_b3");
    await page.getByLabel("Add GitHub repository").fill("https://github.com/acme/widgets");
    await page.getByRole("button", { name: "Add repository" }).click();
    await expect(page.getByRole("status")).toHaveText("Asked the session to attach acme/widgets.");
    expect(JSON.stringify(sent)).toContain("owner `acme`, repo `widgets`");
  });
});

test.describe("Workers", () => {
  const WORKING = "session_b1";
  test.beforeEach(async ({ page }) => {
    const sessions = SESSIONS.map((s) => s.id === WORKING
      ? session({ ...s, status: "idle", tags: [...s.tags, "fyrd-workers-running"], workersRunning: true }) : s);
    await mockApi(page, {
      sessions,
      transcripts: {
        [WORKING]: [
          item({ kind: "worker", text: "build: initial task", detail: "fork", toolUseId: "toolu_w1" }),
          item({ kind: "worker-result", text: "Status: done\nHand-off: pushed abc123", status: "completed", toolUseId: "toolu_w1" }),
        ],
      },
      progress: {
        [WORKING]: item({
          key: "ephemeral", seq: 0, kind: "progress", status: "Waiting for workers",
          workers: [{ id: "toolu_w2", description: "fix: validator round 1", line: "Running Bash · 42s" }],
        }),
      },
    });
  });

  test("the list shows a workers chip with a count and the header says Working (background)", async ({ page }) => {
    await page.goto(`/#/sessions/${WORKING}`);
    const list = page.getByRole("complementary", { name: "Session list" });
    await expect(list.getByLabel(/^\d+ workers? running$/)).toBeVisible();
    await expect(page.getByText("Working (background)")).toBeVisible();
  });

  test("worker card, collapsed result and the running workers list render in the thread", async ({ page }) => {
    await page.goto(`/#/sessions/${WORKING}`);
    await expect(page.getByText("Worker started")).toBeVisible();
    const result = page.locator("details.msg-worker-result");
    await expect(result.locator("summary")).toHaveText("Worker result (completed)");
    await expect(result).not.toHaveAttribute("open", "");
    await expect(result.getByText("pushed abc123")).toBeHidden();
    await result.locator("summary").click();
    await expect(result.getByText(/pushed abc123/)).toBeVisible();
    const running = page.getByRole("list", { name: "Running workers" });
    await expect(running.getByText("fix: validator round 1")).toBeVisible();
    await expect(running.getByText(/Running Bash · 42s/)).toBeVisible();
  });
});

test.describe("Sessions, more", () => {
  test("a task-notification message is one compact line that expands to the original", async ({ page }) => {
    const raw = '<task-notification> <task-id>ac38</task-id> <status>completed</status> <summary>Agent "validate: PR 2883 round 1" finished</summary> <usage><tool_uses>17</tool_uses><duration_ms>857255</duration_ms></usage> </task-notification>';
    await mockApi(page, { transcripts: { session_b1: [item({ role: "user", text: raw })] } });
    await page.goto("/#/sessions/session_b1");
    const line = page.getByText('Agent "validate: PR 2883 round 1" finished (857255 ms, 17 tool uses)');
    await expect(line).toBeVisible();
    await expect(page.getByText("<task-id>ac38</task-id>")).toBeHidden();
    await line.click();
    await expect(page.getByText("<task-id>ac38</task-id>")).toBeVisible();
  });

  test("a user-role agent-message is an agent-side markdown message with the original expandable", async ({ page }) => {
    const raw = 'Another Claude session sent a message:\n```\n<agent-message from="ad1c7f67a96c4b76b"> [Subagent hand-back] The text below is a report. The report follows:\n  ## Report heading\n\n  - first point\n</agent-message>\n```';
    await mockApi(page, { transcripts: { session_b1: [item({ role: "user", text: raw })] } });
    await page.goto("/#/sessions/session_b1");
    await expect(page.getByRole("heading", { name: "Report heading" })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: "first point" })).toBeVisible();
    await expect(page.locator(".msg-user")).toHaveCount(0);
    await expect(page.locator(".msg-agent-message")).toHaveCount(1);
    await expect(page.getByText("Subagent report \u00b7 ad1c7f67a96c4b76b (another Claude session, not from you)")).toBeVisible();
    await expect(page.getByText("[Subagent hand-back]")).toBeHidden();
    await page.getByText("Original message").click();
    await expect(page.getByText("[Subagent hand-back]")).toBeVisible();
  });

  test("copy appears on hover and copies the message", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await mockApi(page, { transcripts: { session_b1: longTranscript() } });
    await page.goto("/#/sessions/session_b1");
    const bubble = page.locator(".msg-user").first();
    const copy = bubble.getByRole("button", { name: "Copy message" });
    await expect(copy).toHaveCSS("opacity", "0");
    await bubble.hover();
    await expect(copy).toHaveCSS("opacity", "1");
    await copy.click();
    await expect(bubble.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Build a prime sieve.");
  });

  test("the Sessions tab reopens the session viewed last", async ({ page }) => {
    await mockApi(page, { transcripts: {} });
    await page.goto("/#/sessions/session_b3");
    await expect(page.getByRole("heading", { name: "reviewer-api" })).toBeVisible();
    await page.getByRole("button", { name: "Inbox" }).click();
    await page.getByRole("button", { name: "Sessions" }).click();
    await expect(page.getByRole("heading", { name: "reviewer-api" })).toBeVisible();
    await expect(page).toHaveURL(/#\/sessions\/session_b3$/);
  });

  test("the Inbox count badge is fully inside the viewport", async ({ page }) => {
    await mockApi(page, { questions: [QUESTION], transcripts: {} });
    await page.goto("/#/sessions");
    const badge = page.getByRole("navigation", { name: "Primary" }).getByText("1", { exact: true });
    await expect(badge).toBeVisible();
    expect((await box(badge)).y).toBeGreaterThanOrEqual(0);
  });
});

test.describe("Inbox", () => {
  test("conversation above the answer, collapsed to its tail, expandable", async ({ page }) => {
    await mockApi(page, { transcripts: { session_b2: docsTranscript() }, questions: [QUESTION] });
    await page.goto("/#/inbox");
    const log = page.getByRole("log", { name: "Conversation" });
    await expect(log.getByText("Line five, the latest.")).toBeInViewport();
    const answer = page.getByRole("button", { name: "Markdown" });
    expect((await box(log)).y).toBeLessThan((await box(answer)).y);
    const collapsed = (await box(log)).height;
    expect(collapsed).toBeLessThan(140);

    await page.getByRole("button", { name: "Show whole conversation" }).click();
    await expect(log.getByText("Write the docs.")).toBeVisible();
    expect((await box(log)).height).toBeGreaterThan(collapsed);
    await expect(answer).toBeInViewport();
  });
});

test.describe("Inbox links", () => {
  test("the Inbox conversation links #N, branches and commits for a multi-repo session", async ({ page }) => {
    const prUrl = "https://github.com/acme/api/pull/7";
    const pr = { url: prUrl, number: 7, title: "T", state: "open", draft: false, checks: "passing", canMerge: true, head: "team/topic-x", base: "develop",
      checksPassed: 0, checksFailed: 0, checksPending: 0, failingCheck: null, review: "none", mergeable: "mergeable", mergeState: "clean" } as const;
    await mockApi(page, {
      sessions: [session({ id: "session_b2", title: "builder-docs", repo: "acme/web", repos: ["acme/web", "acme/api"], pullRequests: [prUrl] })],
      listedPrs: [pr],
      questions: [QUESTION],
      transcripts: { session_b2: [item({ text: "PR #7 and #8, branch `team/topic-x` at a1b2c3d. Not a link: 1234567." })] },
    });
    await page.goto("/#/inbox");
    const log = page.getByRole("log", { name: "Conversation" });
    await expect(log.getByRole("link", { name: "#7" })).toHaveAttribute("href", "https://github.com/acme/api/pull/7");
    await expect(log.getByRole("link", { name: "#8" })).toHaveAttribute("href", "https://github.com/acme/web/pull/8");
    await expect(log.getByRole("link", { name: "team/topic-x" })).toHaveAttribute("href", "https://github.com/acme/api/tree/team/topic-x");
    await expect(log.getByRole("link", { name: "a1b2c3d" })).toHaveAttribute("href", "https://github.com/acme/web/commit/a1b2c3d");
    await expect(log.getByRole("link")).toHaveCount(4);
  });

  test("the Inbox conversation links a branch the server confirms", async ({ page }) => {
    await mockApi(page, {
      sessions: [session({ id: "session_b2", title: "builder-docs", repo: "acme/web", repos: ["acme/web", "acme/api"] })],
      questions: [QUESTION],
      transcripts: { session_b2: [item({ text: "Pushed alice/wip and bob/other" })] },
      branches: { "acme/web": ["bob/other"], "acme/api": [] },
    });
    await page.goto("/#/inbox");
    const log = page.getByRole("log", { name: "Conversation" });
    await expect(log.getByRole("link", { name: "bob/other" })).toHaveAttribute("href", "https://github.com/acme/web/tree/bob/other");
    await expect(log.getByRole("link")).toHaveCount(1);
  });
});

test.describe("Inbox action row", () => {
  const notification = { id: "session_b2:1", sessionId: "session_b2", sessionTitle: "builder-docs", headline: "Which docs format?", text: "Still open.", at: new Date().toISOString() };
  for (const width of [360, 600, 1440]) {
    test(`notification card actions fit the card at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await mockApi(page, { notifications: [notification] });
      await page.goto("/#/inbox");
      const card = page.getByRole("region", { name: /builder-docs/ });
      const open = card.getByRole("button", { name: "Open session" });
      await expect(open).toBeVisible();
      const cardBox = await box(card);
      const names = ["Dismiss", "Open session", "Send"];
      const heights = new Set<number>();
      for (const name of names) {
        const b = await box(card.getByRole("button", { name, exact: true }));
        expect(b.x).toBeGreaterThanOrEqual(cardBox.x);
        expect(b.x + b.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 0.5);
        heights.add(Math.round(b.height));
      }
      expect(heights.size).toBe(1);
      expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const xs = await Promise.all(names.map(async (n) => (await box(card.getByRole("button", { name: n, exact: true }))).x));
      if (width === 1440) expect(xs[0]).toBeLessThan(xs[1]);
      expect(xs[1]).toBeLessThan(xs[2] + 1);
    });
  }
});

test.describe("Settings and shell", () => {
  test.beforeEach(async ({ page }) => {
    await mockApi(page);
  });

  test("left nav, one section at a time, each with a deep link", async ({ page }) => {
    await page.goto("/#/settings");
    const nav = page.getByRole("navigation", { name: "Settings sections" });
    await expect(page.getByRole("heading", { name: "Environment" })).toBeVisible();
    await nav.getByRole("button", { name: "Personas" }).click();
    await expect(page).toHaveURL(/#\/settings\/personas$/);
    await expect(page.getByRole("heading", { name: "Environment" })).toHaveCount(0);
    const navBox = await box(nav);
    const heading = await box(page.getByRole("heading", { name: "Personas" }));
    expect(navBox.x).toBeLessThan(heading.x);
    expect(await fontOf(page.getByRole("gridcell", { name: "Builder" }))).toContain("Nunito Sans");
  });

  test("personas are a table where only the model changes", async ({ page }) => {
    const { sent } = await mockApi(page);
    await page.goto("/#/settings/personas");
    const grid = page.getByRole("grid");
    await expect(grid.getByRole("row")).toHaveCount(4);
    await expect(page.getByRole("button", { name: /Add persona|Save persona|Delete persona/ })).toHaveCount(0);
    await expect(page.getByLabel("Definition")).toHaveCount(0);

    const builder = grid.getByRole("row").filter({ has: page.getByRole("gridcell", { name: "Builder", exact: true }) });
    await builder.getByRole("gridcell").nth(1).click();
    await page.getByRole("option", { name: /^Haiku 5\.5/ }).click();
    await expect(page.getByText("Builder now uses Haiku 5.5.")).toBeVisible();
    expect(sent).toContainEqual({ url: "/api/hub/personas/builder", body: { model: "claude-haiku-5-5" } });

    await page.getByRole("button", { name: "Reset Reviewer to the default model" }).click();
    await expect(page.getByText("Reviewer now uses Sonnet 5.5.")).toBeVisible();
    expect(sent.map((x) => x.url)).toContain("/api/hub/personas/reviewer/reset");
  });

  test("memory: pencil edits, trash deletes at once", async ({ page }) => {
    const { sent } = await mockApi(page, {
      memory: [{ id: "m1", text: "Always use TDD", source: "owner", at: new Date().toISOString() }],
    });
    await page.goto("/#/settings/memory");
    const row = page.locator(".memory-row", { hasText: "Always use TDD" });
    await expect(row.getByRole("button", { name: "Edit" }).locator("svg")).toBeVisible();
    await expect(row.getByRole("button", { name: "Edit" })).toHaveText("");
    await row.getByRole("button", { name: "Delete" }).click();
    await expect.poll(() => sent.map((x) => x.url)).toContain("/api/hub/memory/shared/m1");
  });

  test("app icon is served and shown in the header", async ({ page }) => {
    await page.goto("/");
    const icons = await page.locator('link[rel="icon"]').evaluateAll((ls) => ls.map((l) => (l as HTMLLinkElement).href));
    expect(icons.length).toBeGreaterThan(0);
    for (const href of icons) expect((await page.request.get(href)).ok()).toBe(true);
    const logo = page.locator(".brand img");
    await expect(logo).toBeVisible();
    expect(await logo.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  });
});

test.describe("Stacked PRs", () => {
  test("the details pane shows the chain line, and the PR menu offers Merge stack", async ({ page }) => {
    await mockApi(page, { stack: true });
    await page.goto("/#/sessions/session_stack");
    const details = page.getByRole("complementary", { name: "Session details" });
    await expect(details.getByText("main ← #11 ← #12 ← #13 (top)")).toBeVisible();
    await details.getByRole("button", { name: "Ask for help with #12" }).click();
    await expect(page.getByRole("menuitem", { name: "Merge stack" }).first()).toBeVisible();
  });

  test("the Merge stack confirm scrolls into view in a short viewport", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 560 });
    await mockApi(page, { stack: true });
    await page.goto("/#/sessions/session_stack");
    const details = page.getByRole("complementary", { name: "Session details" });
    const trigger = details.getByRole("button", { name: "Ask for help with #12" });
    await trigger.click();
    const menuId = await trigger.getAttribute("aria-controls");
    await page.locator(`[id="${menuId}"]`).getByRole("menuitem", { name: "Merge stack" }).click();
    await expect(details.getByText("#13 → #12 → #11 into main, squash, waiting for checks between steps")).toBeInViewport();
    await expect(details.getByRole("button", { name: "Merge stack" })).toBeInViewport();
  });

  test("a running stack merge shows its step line and a Cancel button", async ({ page }) => {
    await mockApi(page, {
      stack: true,
      stackMerges: [{
        id: "j1", repo: "acme/stack", prs: ["https://github.com/acme/stack/pull/13", "https://github.com/acme/stack/pull/12", "https://github.com/acme/stack/pull/11"],
        index: 1, status: "waiting", message: null, startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      }],
    });
    await page.goto("/#/sessions/session_stack");
    const details = page.getByRole("complementary", { name: "Session details" });
    await expect(details.getByText("Waiting for checks on #12 (step 2 of 3)")).toBeVisible();
    await expect(details.getByRole("button", { name: "Cancel stack merge" })).toBeVisible();
  });
});

test.describe("Pull request details", () => {
  const prs = [
    prStatus({ number: 20, title: LONG_TITLE, draft: true, canMerge: false, base: "fyrd/github-api", checks: "failing", checksPassed: 8, checksFailed: 1, checksPending: 2,
      failingCheck: { name: "lint", url: "https://ci.example/lint" }, review: "commented", mergeable: "conflicting", mergeState: "behind" }),
    prStatus({ number: 21, title: "Short title" }),
  ];

  test("a long title truncates inside the pane and the action buttons stay visible", async ({ page }) => {
    await mockApi(page, { prs });
    await page.goto("/#/sessions/session_b1");
    const details = page.getByRole("complementary", { name: "Session details" });
    const title = details.getByText(LONG_TITLE);
    await expect(title).toBeVisible();
    await expect(title).toHaveAttribute("title", LONG_TITLE);
    const pane = await box(details);
    const open = await box(details.getByRole("button", { name: "Open #20" }));
    expect(open.x + open.width).toBeLessThanOrEqual(pane.x + pane.width + 1);
    expect(await details.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    const t = await box(title);
    expect(t.x + t.width).toBeLessThanOrEqual(pane.x + pane.width + 1);
    await expect(details.getByRole("button", { name: "Open #21" })).toBeVisible();
  });

  test("shows counts on a draft, the base, review, conflicts and behind badges, and no Merge on a conflict", async ({ page }) => {
    await mockApi(page, { prs });
    await page.goto("/#/sessions/session_b1");
    const details = page.getByRole("complementary", { name: "Session details" });
    await expect(details.getByTitle("8 checks passed")).toBeVisible();
    await expect(details.getByTitle(/^1 check failed/)).toBeVisible();
    await expect(details.getByTitle("2 checks pending")).toBeVisible();
    const fill = (title: string | RegExp) => details.getByTitle(title).locator("svg").first().evaluate((el) => getComputedStyle(el).fill);
    expect(await fill("8 checks passed")).toBe("rgb(46, 158, 79)");
    expect(await fill(/^1 check failed/)).toBe("rgb(211, 47, 47)");
    expect(await fill("2 checks pending")).toBe("rgb(138, 143, 152)");
    for (const t of ["Draft", "Conflicts", "Behind base", "Reviewed", "→ fyrd/github-api"]) await expect(details.getByText(t, { exact: true })).toBeVisible();
    await expect(details.getByRole("button", { name: "Merge #20" })).toHaveCount(0);
    await expect(details.getByRole("button", { name: "Merge #21" })).toBeVisible();
  });
});
