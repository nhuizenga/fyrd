import { expect, test, type Page } from "@playwright/test";
import { SESSIONS, mockApi, session } from "./mockApi";

const S = [
  ...SESSIONS,
  session({ id: "session_c2", title: "controller-2612010915", role: "controller", parentId: null, summary: "fix dbt lint", lastActivity: new Date(Date.now() - 3 * 3600_000).toISOString() }),
  // Older than the other swarm's sessions, so the default order (most recent first) is fixed.
  session({ id: "session_r2", title: "reviewer-b1", role: "reviewer", parentId: "session_c2", lastActivity: new Date(Date.now() - 3 * 3600_000).toISOString() }),
  session({ id: "session_t", title: "tuner", role: "tuner", parentId: null, standing: true }),
  session({ id: "session_o", title: "builder-old", parentId: null }),
];

test("controllers nest their children; Standing and Unassigned sit below", async ({ page }) => {
  await mockApi(page, { sessions: S });
  await page.goto("/#/sessions");
  const list = page.getByRole("complementary", { name: "Session list" });
  const swarms = list.locator("section.swarm");
  await expect(swarms).toHaveCount(2);
  await expect(swarms.first()).toHaveAttribute("aria-label", "Controller role swarm");
  const children = list.getByRole("list", { name: "Controller role sessions" });
  await expect(children.locator(".row-btn")).toHaveText([/builder-docs/, /builder-prime-sieve/, /reviewer-api/, /validator-web/]);
  const groups = list.locator("section.session-group");
  await expect(groups.nth(0)).toHaveAttribute("aria-label", "Standing sessions");
  await expect(groups.nth(1)).toHaveAttribute("aria-label", "Unassigned sessions");
  await expect(groups.nth(1)).toContainText("builder-old");
  await list.getByRole("button", { name: /^(?!Export|Archive|Rename|Collapse|Expand|Send).*reviewer-b1/ }).click();
  await expect(page).toHaveURL(/#\/sessions\/session_r2$/);
  await expect(page.getByRole("heading", { name: "reviewer-b1" })).toBeVisible();
});

test("several swarms nest each controller's own children, orphans stay out of every swarm", async ({ page }) => {
  const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  const controller = (n: number, summary: string) =>
    session({ id: `session_ctl${n}`, title: `controller-${n}`, role: "controller", parentId: null, summary, tags: ["fyrd-hub", "fyrd-role-controller"], lastActivity: ago(n) });
  const child = (n: number, role: string, name: string) =>
    session({ id: `session_k${n}${role}${name}`, title: `${role}-${name}`, role, parentId: `session_ctl${n}`, lastActivity: ago(n) });
  const sessions = [
    controller(1, "Ship the prime sieve"), child(1, "builder", "sieve-core"), child(1, "builder", "sieve-docs"), child(1, "reviewer", "sieve"),
    controller(2, "Fix the dbt lint"), child(2, "builder", "lint-rules"), child(2, "validator", "lint"),
    controller(3, "Migrate the billing job"), child(3, "builder", "billing-a"), child(3, "builder", "billing-b"), child(3, "investigator", "billing"),
    session({ id: "session_orphan1", title: "builder-legacy", parentId: null }),
    session({ id: "session_orphan2", title: "reviewer-handmade", role: "reviewer", parentId: null }),
    session({ id: "session_gone", title: "builder-lost", parentId: "session_archivedctl" }),
    session({ id: "session_tuner", title: "tuner", role: "tuner", parentId: null, standing: true }),
  ];
  await mockApi(page, { sessions });
  await page.goto("/#/sessions");
  const list = page.getByRole("complementary", { name: "Session list" });
  await expect(list.locator("section.swarm")).toHaveCount(3);
  const titles = (name: string) => list.getByRole("list", { name: `${name} sessions` }).locator(".session-row-title").allTextContents();
  expect((await titles("controller-1")).sort()).toEqual(["builder-sieve-core", "builder-sieve-docs", "reviewer-sieve"]);
  expect((await titles("controller-2")).sort()).toEqual(["builder-lint-rules", "validator-lint"]);
  expect((await titles("controller-3")).sort()).toEqual(["builder-billing-a", "builder-billing-b", "investigator-billing"]);
  // Nothing is flat: every session row sits in a swarm, Standing or Unassigned, and only the controllers sit outside a child list.
  await expect(list.locator("section.session-group").nth(1).locator(".session-row-title")).toHaveText(["builder-legacy", "builder-lost", "reviewer-handmade"]);
  await expect(list.locator("section.swarm ul.swarm-children")).toHaveCount(3);
});

test("a collapsed controller shows its child count, remembered across reloads", async ({ page }) => {
  await mockApi(page, { sessions: S });
  await page.goto("/#/sessions");
  const list = page.getByRole("complementary", { name: "Session list" });
  const toggle = list.getByRole("button", { name: "Collapse controller-2612010915" });
  await toggle.click();
  await expect(list.getByText("reviewer-b1")).toBeHidden();
  await expect(list.locator(".swarm-count")).toHaveText("(1)");
  await page.reload();
  await expect(list.getByRole("button", { name: "Expand controller-2612010915" })).toHaveAttribute("aria-expanded", "false");
  await expect(list.getByText("reviewer-b1")).toBeHidden();
});

test("New controller is a session-like view: send launches with the chosen model and opens the session once listed", async ({ page }) => {
  const { sent } = await mockApi(page, { sessions: S, launchListsSession: true });
  await page.goto("/#/sessions");
  const list = page.getByRole("complementary", { name: "Session list" });
  const first = list.locator(".row-btn").first();
  await expect(first).toContainText("New controller");
  await expect(first).toContainText("Start a new swarm");
  await first.click();
  await expect(page).toHaveURL(/#\/sessions\/new$/);
  await expect(first).toHaveAttribute("aria-current", "true");
  const thread = page.getByRole("region", { name: "Conversation" });
  await expect(thread.getByRole("heading", { name: "New controller" })).toBeVisible();
  await expect(thread.getByText("Not started")).toBeVisible();
  const model = thread.getByRole("combobox", { name: "Model" });
  await expect(model).toContainText("Opus 5.5");
  await expect(thread.getByRole("button", { name: /Attach/ })).toHaveCount(0);
  await model.click();
  await page.getByRole("option", { name: /^Sonnet 5\.5/ }).click();
  await expect(page.getByRole("complementary", { name: "Session details" }).locator("dd")).toHaveText(["Controller", "claude-sonnet-5-5"]);
  const box = thread.getByLabel("Message a new controller");
  await box.fill("Ship the docs");
  await box.press("Enter");
  await expect.poll(() => sent).toContainEqual({ url: "/api/hub/controllers", body: { model: "claude-sonnet-5-5", instructions: "Ship the docs" } });
  await expect(page).toHaveURL(/#\/sessions\/session_launched$/);
  await expect(page.getByRole("heading", { name: "controller-2612011500" })).toBeVisible();
});

test("a launch shows as starting… in the list and in the New controller view", async ({ page }) => {
  await mockApi(page, { sessions: S });
  await page.goto("/#/sessions/new");
  const box = page.getByLabel("Message a new controller");
  await box.fill("Ship the docs");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(box).toHaveValue("");
  await expect(page.getByRole("list", { name: "Starting controllers" })).toContainText("starting…");
  await expect(page.getByText("Starting controller-2612011500; it opens here when it's ready.")).toBeVisible();
});

test("at the session cap the thread pane shows the server's text and the message stays", async ({ page }) => {
  await mockApi(page, { sessions: S, launchRefused: "20/20 sessions live" });
  await page.goto("/#/sessions/new");
  const box = page.getByLabel("Message a new controller");
  await box.fill("One more");
  await box.press("Enter");
  await expect(page.getByRole("region", { name: "Conversation" }).getByRole("alert")).toHaveText("20/20 sessions live");
  await expect(box).toHaveValue("One more");
});

const li = (page: Page, id: string) => page.locator(`li[data-session-id="${id}"]`);

test.describe("reordering", () => {
  const swarmNames = (page: Page) =>
    page.getByRole("complementary", { name: "Session list" }).locator("section.swarm").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
  const childNames = (page: Page) =>
    page.getByRole("list", { name: "Controller role sessions" }).locator(".session-row-title").allTextContents();

  test("dragging a controller moves its whole swarm, and the order survives a reload", async ({ page }) => {
    const { savedOrder } = await mockApi(page, { sessions: S });
    await page.goto("/#/sessions");
    await expect.poll(() => swarmNames(page)).toEqual(["Controller role swarm", "controller-2612010915 swarm"]);
    await li(page, "session_c2").dragTo(li(page, "session_ctl"));
    await expect.poll(() => swarmNames(page)).toEqual(["controller-2612010915 swarm", "Controller role swarm"]);
    await expect.poll(() => savedOrder().sessions.slice(0, 3)).toEqual(["session_c2", "session_r2", "session_ctl"]);
    // Its child moved with it.
    await expect(page.getByRole("list", { name: "controller-2612010915 sessions" })).toContainText("reviewer-b1");
    await page.reload();
    await expect.poll(() => swarmNames(page)).toEqual(["controller-2612010915 swarm", "Controller role swarm"]);
  });

  test("dragging a child reorders it within its own swarm, and survives a reload", async ({ page }) => {
    await mockApi(page, { sessions: S });
    await page.goto("/#/sessions");
    await expect.poll(() => childNames(page)).toEqual(["builder-docs", "builder-prime-sieve", "reviewer-api", "validator-web"]);
    await li(page, "session_b2").dragTo(li(page, "session_b3"));
    await expect.poll(() => childNames(page)).toEqual(["builder-prime-sieve", "reviewer-api", "builder-docs", "validator-web"]);
    await page.reload();
    await expect.poll(() => childNames(page)).toEqual(["builder-prime-sieve", "reviewer-api", "builder-docs", "validator-web"]);
  });

  test("a drop across swarms or groups is refused", async ({ page }) => {
    const { sent } = await mockApi(page, { sessions: S });
    await page.goto("/#/sessions");
    await expect(li(page, "session_r2")).toBeVisible();
    await li(page, "session_r2").dragTo(li(page, "session_b2"));
    await li(page, "session_t").dragTo(li(page, "session_o"));
    await li(page, "session_ctl").dragTo(li(page, "session_r2"));
    await expect(page.getByRole("list", { name: "controller-2612010915 sessions" }).locator(".session-row-title")).toHaveText(["reviewer-b1"]);
    expect(await childNames(page)).toEqual(["builder-docs", "builder-prime-sieve", "reviewer-api", "validator-web"]);
    expect(await swarmNames(page)).toEqual(["Controller role swarm", "controller-2612010915 swarm"]);
    expect(sent.filter((x) => x.url === "/api/session-order")).toEqual([]);
  });

  test("Move up is the keyboard way, and reordering is off while a search is active", async ({ page }) => {
    await mockApi(page, { sessions: S });
    await page.goto("/#/sessions");
    await li(page, "session_c2").locator(".row-btn").focus();
    // Keyboard only: Tab-reachable from the row, and Enter moves it.
    const up = page.getByRole("button", { name: "Move controller-2612010915 up" });
    await up.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => swarmNames(page)).toEqual(["controller-2612010915 swarm", "Controller role swarm"]);
    await page.getByLabel("Search sessions").fill("builder");
    await expect(page.getByRole("button", { name: /^Move / })).toHaveCount(0);
    await expect(li(page, "session_b2")).toHaveAttribute("draggable", "false");
  });
});

test("a controller can be renamed", async ({ page }) => {
  const { sent } = await mockApi(page, { sessions: S });
  await page.goto("/#/sessions");
  const list = page.getByRole("complementary", { name: "Session list" });
  await li(page, "session_c2").locator(".row-btn").focus();
  await list.getByRole("button", { name: "Rename controller-2612010915" }).click();
  await list.getByLabel("Session name").fill("dbt lint fixes");
  await list.getByRole("button", { name: "Save name" }).click();
  await expect.poll(() => sent).toContainEqual({ url: "/api/hub/sessions/session_c2/rename", body: { title: "dbt lint fixes" } });
  await expect(list.locator("section.swarm").nth(1)).toHaveAttribute("aria-label", "dbt lint fixes swarm");
});
