import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { signIn } from "./sign-in";

// Synthetic accounts created by pnpm db:seed.
const ADMIN_A = "admin@agency-a.example";
const RECRUITER_A = "recruiter@agency-a.example";
const STAFF = "staff@stickhire.example";

test("an agency admin requests erasure; the job carries it out and only the request's ID and dates remain", async ({ page }) => {
  await signIn(page, ADMIN_A);
  await page.goto("/roles");
  await page.getByRole("link", { name: "Synthetic role: Backend Engineer" }).click();
  await page.getByRole("button", { name: "Invite candidate" }).first().click();
  const ref = (await page.getByTestId("candidate-ref").textContent())!;

  await page.getByRole("link", { name: "Erasure" }).click();
  await page.getByLabel("Candidate reference").fill(ref);
  await page.getByRole("button", { name: "Request erasure" }).click();
  const table = page.getByTestId("erasure-requests");
  await expect(table.getByRole("row").nth(1)).toContainText("Waiting");
  await expect(page.getByLabel("Candidate reference")).toHaveValue("");
  // Asking twice is refused while the first is waiting.
  await page.getByLabel("Candidate reference").fill(ref);
  await page.getByRole("button", { name: "Request erasure" }).click();
  await expect(page.getByText("already waiting to be carried out")).toBeVisible();

  // The hourly job, run directly here.
  execFileSync("pnpm", ["erasure:run"], { stdio: "inherit" });
  await page.goto("/erasure");
  await expect(table.getByRole("row").nth(1)).toContainText("Erased");
  await expect(page.locator("main")).not.toContainText(ref);
});

test("a recruiter cannot request erasure", async ({ page }) => {
  await signIn(page, RECRUITER_A);
  await expect(page.getByRole("link", { name: "Erasure" })).toHaveCount(0);
  await page.goto("/erasure");
  await expect(page.getByRole("heading", { name: "No access" })).toBeVisible();
});

test("StickHire staff see erasure requests as IDs and dates, and the pooled report only above its thresholds", async ({ page }) => {
  await signIn(page, STAFF);
  await page.goto("/erasure-requests");
  await expect(page.getByRole("heading", { name: "Erasure requests" })).toBeVisible();
  await expect(page.getByTestId("erasure-requests").getByRole("columnheader")).toHaveText([
    "Request ID",
    "Requested",
    "Due by",
    "Carried out",
    "Result",
  ]);

  await page.getByRole("link", { name: "Pooled report" }).click();
  await expect(page.getByText("The pooled records are pseudonymous")).toBeVisible();
  await expect(page.getByTestId("pooling-not-enough")).toContainText("Not enough data to show anything yet");
  await expect(page.locator("body")).not.toContainText(/anonym/i);

  // A settings change is recorded with who and why.
  const reason = `E2E check ${Date.now()}`;
  await page.getByLabel("Reason for the change").fill(reason);
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("row", { name: new RegExp(reason) })).toContainText(STAFF);

  // Agency pages stay closed.
  await page.goto("/erasure");
  await expect(page.getByRole("heading", { name: "No access" })).toBeVisible();
});
