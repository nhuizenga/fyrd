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

test("Send launches a controller that shows as starting…", async ({ page }) => {
  const { sent } = await mockApi(page, { sessions: S });
  await page.goto("/#/sessions");
  const form = page.getByRole("form", { name: "New controller" });
  await expect(form.getByRole("combobox", { name: "Model" })).toContainText("Opus 5.5");
  await form.getByLabel("Instructions").fill("Ship the docs");
  await form.getByRole("button", { name: "Send new controller" }).click();
  await expect(form.getByLabel("Instructions")).toHaveValue("");
  await expect(page.getByRole("list", { name: "Starting controllers" })).toContainText("starting…");
  expect(sent).toContainEqual({ url: "/api/hub/controllers", body: { model: "claude-opus-5-5", instructions: "Ship the docs" } });
});

test("at the session cap the form shows the server's text", async ({ page }) => {
  await mockApi(page, { sessions: S, launchRefused: "20/20 sessions live" });
  await page.goto("/#/sessions");
  const form = page.getByRole("form", { name: "New controller" });
  await form.getByLabel("Instructions").fill("One more");
  await form.getByRole("button", { name: "Send new controller" }).click();
  await expect(form.getByRole("alert")).toHaveText("20/20 sessions live");
});
