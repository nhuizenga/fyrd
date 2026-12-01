import { expect, test } from "@playwright/test";
import { SESSIONS, mockApi, session } from "./mockApi";

const S = [
  ...SESSIONS,
  session({ id: "session_c2", title: "controller-2612010915", role: "controller", parentId: null, summary: "fix dbt lint", lastActivity: new Date(Date.now() - 3 * 3600_000).toISOString() }),
  session({ id: "session_r2", title: "reviewer-b1", role: "reviewer", parentId: "session_c2" }),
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
