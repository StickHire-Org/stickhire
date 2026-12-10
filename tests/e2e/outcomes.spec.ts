import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { waitForOutcomeLink } from "./mailpit";
import { signIn } from "./sign-in";

/** A London date n days before today, as YYYY-MM-DD. */
function londonDaysAgo(n: number): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

test("a placement is asked about by email; opening the link records nothing, a button press does", async ({ page, browser, request }) => {
  test.setTimeout(120_000);
  const recruiter = "recruiter@agency-a.example";
  await signIn(page, recruiter);

  // A candidate finishes an assessment.
  await page.goto("/roles");
  await page.getByRole("link", { name: "Synthetic role: Backend Engineer" }).click();
  await page.getByRole("button", { name: "Invite candidate" }).first().click();
  const link = await page.getByLabel("Candidate link").inputValue();
  const ref = (await page.getByTestId("candidate-ref").textContent())!;
  const candidate = await browser.newContext();
  const c = await candidate.newPage();
  await c.goto(link);
  await c.getByLabel("I have read this notice").check();
  await c.getByRole("button", { name: "Start the assessment" }).click();
  await c.getByRole("button", { name: "Submit my work" }).click();
  await c.getByRole("button", { name: "Yes, submit" }).click();
  await expect(c.getByRole("heading", { name: "Assessment finished" })).toBeVisible();
  await candidate.close();

  // The recruiter records a placement that started 100 days ago: the 90-day window has ended.
  await page.reload();
  await page.getByRole("row", { name: new RegExp(ref) }).getByRole("link", { name: "View report" }).click();
  await expect(page.getByRole("note", { name: "About these results" })).toContainText("Only candidates who were hired ever get an outcome");
  await page.getByLabel("Start date").fill(londonDaysAgo(100));
  await page.getByRole("button", { name: "Record placement" }).click();
  await expect(page.getByTestId("outcome-WINDOW_END")).toHaveText("Due: waiting for the email");

  // The morning job sends the email (run directly here instead of waiting for 08:00).
  execFileSync("pnpm", ["outcomes:send"], { stdio: "inherit" });
  const emailed = new URL(await waitForOutcomeLink(recruiter, ref));
  const path = emailed.pathname;

  // An email scanner opens the link: plain GETs. Nothing is recorded.
  for (let i = 0; i < 3; i++) expect((await request.get(path)).status()).toBe(200);
  await page.goto("/outcomes");
  const card = page.getByRole("region", { name: new RegExp(ref) });
  await expect(card.getByTestId("outcome-WINDOW_END")).toHaveText("Waiting for an answer (emailed)");
  await expect(page.getByTestId("reports-given")).toContainText("Reports given:");

  // The recruiter opens the link (no sign-in), reads the definitions and presses a button.
  const mail = await browser.newContext();
  const m = await mail.newPage();
  await m.goto(path);
  await expect(m.getByText("The person left within the rebate window and the agency gave the client a rebate or refund.")).toBeVisible();
  await m.getByRole("button", { name: "Stayed" }).click();
  await expect(m.getByRole("status")).toContainText("The outcome is recorded");
  await m.goto(path);
  await expect(m.getByText(/already recorded for this checkpoint/)).toBeVisible();
  await mail.close();

  await page.reload();
  await expect(card.getByTestId("outcome-WINDOW_END")).toHaveText("Stayed");
  await card.getByText("History (1)").click();
  await expect(card).toContainText("via email link");
});
