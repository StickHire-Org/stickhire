import { expect, test } from "@playwright/test";
import { signIn } from "./sign-in";

const RECRUITER_A = "recruiter@agency-a.example";

test("a recruiter sets up a role and invites a candidate, who reads the notice and starts", async ({ page, browser }) => {
  await signIn(page, RECRUITER_A);

  // A task template with a two-criterion rubric.
  await page.getByRole("link", { name: "Task templates" }).click();
  await page.getByRole("link", { name: "New task template" }).click();
  const templateName = `E2E task ${Date.now()}`;
  await page.getByLabel("Template name").fill(templateName);
  await page.getByLabel("Instructions shown to the candidate").fill("Synthetic e2e task: reverse a string.");
  await page.getByLabel("Criterion 1 name").fill("Correctness");
  await page.getByLabel("Criterion 1 weight").fill("70");
  await page.getByLabel("Criterion 2 name").fill("Clarity");
  await page.getByLabel("Criterion 2 weight").fill("20");
  await page.getByRole("button", { name: "Create template" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("Rubric weights must add up to 100.");
  await page.getByLabel("Criterion 2 weight").fill("30");
  await page.getByRole("button", { name: "Create template" }).click();
  await expect(page.getByRole("heading", { name: templateName })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Version 1 (latest)" })).toBeVisible();

  // A role with an assessment using that template.
  await page.getByRole("link", { name: "Roles" }).click();
  const roleTitle = `E2E role ${Date.now()}`;
  await page.getByLabel("Job title").fill(roleTitle);
  await page.getByRole("button", { name: "Add role" }).click();
  await expect(page.getByRole("heading", { name: roleTitle })).toBeVisible();
  await page.getByLabel("Task template (latest version)").selectOption({ label: `${templateName} (version 1)` });
  await page.getByRole("button", { name: "Add assessment" }).click();
  await expect(page.getByRole("heading", { name: new RegExp(`${templateName}, version 1`) })).toBeVisible();

  // Invite: the link is shown once.
  await page.getByRole("button", { name: "Invite candidate" }).click();
  const link = await page.getByLabel("Candidate link").inputValue();
  const candidateRef = (await page.getByTestId("candidate-ref").textContent())!;
  expect(link).toMatch(/\/a\/[A-Za-z0-9_-]{43}$/);
  await expect(page.getByRole("table")).toContainText(candidateRef);
  await expect(page.getByRole("table")).toContainText("Not started");

  // The candidate, in their own browser with no account.
  const candidate = await browser.newContext();
  const cPage = await candidate.newPage();
  await cPage.goto(link);
  await expect(cPage.getByRole("heading", { name: "Before you start: how your data is used" })).toBeVisible();
  await expect(cPage.getByText(/Synthetic Agency A is asking you to take this assessment/)).toBeVisible();
  await expect(cPage.getByText(/privacy@agency-a\.example/)).toBeVisible();
  await cPage.getByLabel("Switch timing signals off for my assessment").check();
  await cPage.getByLabel("I have read this notice").check();
  await cPage.getByRole("button", { name: "Start the assessment" }).click();
  await expect(cPage.getByRole("heading", { name: `Your assessment: ${roleTitle}` })).toBeVisible();
  await expect(cPage.getByText("Synthetic e2e task: reverse a string.")).toBeVisible();
  await expect(cPage.getByText(/Timing signals are switched off/)).toBeVisible();

  // A refresh resumes the same session.
  await cPage.reload();
  await expect(cPage.getByRole("heading", { name: `Your assessment: ${roleTitle}` })).toBeVisible();

  // Someone else with the same link cannot start a second session.
  const other = await browser.newContext();
  const oPage = await other.newPage();
  await oPage.goto(link);
  await expect(oPage.getByRole("heading", { name: "Already started" })).toBeVisible();

  // The recruiter sees the session in progress.
  await page.reload();
  await expect(page.getByRole("row", { name: new RegExp(candidateRef) })).toContainText("In progress");

  await candidate.close();
  await other.close();
});

test("a recruiter can revoke a link and reissue it to the same candidate", async ({ page, browser }) => {
  await signIn(page, RECRUITER_A);
  await page.getByRole("link", { name: "Roles" }).click();
  await page.getByRole("link", { name: "Synthetic role: Backend Engineer" }).click();
  await page.getByRole("button", { name: "Invite candidate" }).first().click();
  const oldLink = await page.getByLabel("Candidate link").inputValue();
  const ref = (await page.getByTestId("candidate-ref").textContent())!;

  const reissueForm = page.getByRole("form", { name: `Reissue link for ${ref}` });
  await reissueForm.getByRole("button", { name: "Reissue link" }).click();
  // The old row is now revoked; its form shows the new link.
  const issued = page.getByRole("form", { name: `Reissue link for ${ref}` }).first();
  const newLink = await issued.getByLabel("Candidate link").inputValue();
  expect(newLink).not.toBe(oldLink);
  await expect(issued.getByTestId("candidate-ref")).toHaveText(ref);

  const c = await browser.newContext();
  const cPage = await c.newPage();
  await cPage.goto(oldLink);
  await expect(cPage.getByRole("heading", { name: "Link withdrawn" })).toBeVisible();
  await cPage.goto(newLink);
  await expect(cPage.getByRole("heading", { name: "Before you start: how your data is used" })).toBeVisible();
  await c.close();
});

test("only an agency admin sees settings; recruiters cannot open them", async ({ page }) => {
  await signIn(page, RECRUITER_A);
  await expect(page.getByRole("link", { name: "Settings" })).toHaveCount(0);
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "No access" })).toBeVisible();
});
