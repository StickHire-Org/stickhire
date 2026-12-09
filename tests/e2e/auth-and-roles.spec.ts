import { expect, type Page, test } from "@playwright/test";
import { countEmails, waitForSignInLink } from "./mailpit";

// Synthetic accounts created by pnpm db:seed.
const ADMIN_A = "admin@agency-a.example";
const RECRUITER_A = "recruiter@agency-a.example";
const ADMIN_B = "admin@agency-b.example";
const STAFF = "staff@stickhire.example";

async function signIn(page: Page, email: string) {
  const since = new Date(Date.now() - 1000);
  await page.goto("/signin");
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Send sign-in link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await page.goto(await waitForSignInLink(email, since));
}

test("pages need sign-in", async ({ page }) => {
  await page.goto("/team");
  await expect(page).toHaveURL(/\/signin/);
});

test("an agency admin signs in by magic link, manages the team and reads the audit log", async ({ page }) => {
  await signIn(page, ADMIN_A);
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();

  await page.getByRole("link", { name: "Team" }).click();
  const members = page.getByRole("table");
  await expect(members).toContainText(RECRUITER_A);
  await expect(members).not.toContainText(ADMIN_B);

  const newEmail = `new-${Date.now()}@agency-a.example`;
  await page.getByLabel("Email address").fill(newEmail);
  await page.getByRole("button", { name: "Add" }).click();
  await expect(members).toContainText(newEmail);

  await page.getByRole("link", { name: "Audit log" }).click();
  await expect(page.getByRole("table")).toContainText("team.user_invited");
  await expect(page.getByRole("table")).toContainText("auth.signed_in");
});

test("a recruiter cannot open team or audit pages", async ({ page }) => {
  await signIn(page, RECRUITER_A);
  await expect(page.getByRole("link", { name: "Team" })).toHaveCount(0);
  await page.goto("/team");
  await expect(page.getByRole("heading", { name: "No access" })).toBeVisible();
  await page.goto("/audit");
  await expect(page.getByRole("heading", { name: "No access" })).toBeVisible();
});

test("StickHire staff have no default access to agency pages", async ({ page }) => {
  await signIn(page, STAFF);
  await expect(page.getByRole("heading", { name: "No access" })).toBeVisible();
});

test("an unknown address sees the same page but no email is sent", async ({ page }) => {
  const since = new Date(Date.now() - 1000);
  const unknown = `nobody-${Date.now()}@agency-z.example`;
  await page.goto("/signin");
  await page.getByLabel("Email address").fill(unknown);
  await page.getByRole("button", { name: "Send sign-in link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await page.waitForTimeout(1000);
  expect(await countEmails(unknown, since)).toBe(0);
});
