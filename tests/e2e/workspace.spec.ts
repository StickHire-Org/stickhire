import { expect, test } from "@playwright/test";
import { signIn } from "./sign-in";

// The seeded synthetic task: order_total subtracts the discount as an amount
// instead of a percentage. Runs use the real Docker sandbox via the worker.
const FIXED = `def order_total(prices, discount_percent):
    total = sum(prices)
    return round(total * (100 - discount_percent) / 100, 2)
`;
const FAILING_TEST = `import unittest
from solution import order_total


class OrderTotalTest(unittest.TestCase):
    def test_ten_percent(self):
        self.assertEqual(order_total([50], 10), 45)
`;

test("a candidate edits, runs tests, uses the assistant and submits; the recruiter reads and marks the report", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  await signIn(page, "recruiter@agency-a.example");
  await page.getByRole("link", { name: "Roles" }).click();
  await page.getByRole("link", { name: "Synthetic role: Backend Engineer" }).click();
  await page.getByRole("button", { name: "Invite candidate" }).first().click();
  const link = await page.getByLabel("Candidate link").inputValue();
  const ref = (await page.getByTestId("candidate-ref").textContent())!;

  const candidate = await browser.newContext();
  const c = await candidate.newPage();
  await c.goto(link);
  await c.getByLabel("I have read this notice").check();
  await c.getByRole("button", { name: "Start the assessment" }).click();
  await expect(c.getByRole("heading", { name: "Synthetic role: Backend Engineer", level: 1 })).toBeVisible();
  await expect(c.getByRole("timer")).toContainText(/Time left: (30:00|29:\d\d)/);

  // The starter code is loaded; hidden tests are never sent.
  await expect(c.getByLabel("solution.py", { exact: true })).toHaveValue(/return round\(total - discount_percent, 2\)/);
  await expect(c.locator("body")).not.toContainText("HiddenTest");

  // A test that exposes the bug fails in the sandbox.
  await c.getByLabel("test_solution.py").fill(FAILING_TEST);
  await c.getByRole("button", { name: "Run tests" }).click();
  await expect(c.getByText(/Result: failed \(0 passed, 1 failed\)/)).toBeVisible({ timeout: 60_000 });

  // The fix makes it pass.
  await c.getByLabel("solution.py", { exact: true }).fill(FIXED);
  await c.getByRole("button", { name: "Run tests" }).click();
  await expect(c.getByText(/Result: passed \(1 passed, 0 failed\)/)).toBeVisible({ timeout: 60_000 });

  // The assistant (a labelled placeholder until a provider is chosen).
  await c.getByLabel("Message the assistant").fill("How should I round?");
  await c.getByRole("button", { name: "Send" }).click();
  await expect(c.getByText(/\[Placeholder assistant\]/)).toBeVisible();
  await c.getByLabel("solution.py", { exact: true }).press("End");
  await c.getByRole("button", { name: "Insert into solution.py" }).click();
  await expect(c.getByLabel("solution.py", { exact: true })).toHaveValue(/def example\(value\)/);

  // Notes: the placeholder asks candidates to leave out personal details.
  await expect(c.getByRole("textbox", { name: "Notes" })).toHaveAttribute("placeholder", /leave out personal details/);
  await c.getByRole("textbox", { name: "Notes" }).fill("The discount was subtracted as an amount; it is a percentage.");

  // Put the fix back and submit; the hidden tests then run in the background.
  await c.getByLabel("solution.py", { exact: true }).fill(FIXED);
  await c.getByRole("button", { name: "Submit my work" }).click();
  await c.getByRole("button", { name: "Yes, submit" }).click();
  await expect(c.getByRole("heading", { name: "Assessment finished" })).toBeVisible();

  // The recruiter sees it completed.
  await page.reload();
  const row = page.getByRole("row", { name: new RegExp(ref) });
  await expect(row).toContainText("Completed");
  await candidate.close();

  // The report: banner first, then an incomplete work score with no total.
  await row.getByRole("link", { name: "View report" }).click();
  await expect(page.getByRole("note", { name: "About these results" })).toContainText(
    "Prototype rules, not validated. A person makes the decision.",
  );
  await expect(async () => {
    await page.reload();
    await expect(page.getByText("4 of 4 hidden tests passed.")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 60_000 });
  await expect(page.getByTestId("work-score")).toContainText("Incomplete: 50 from the criteria marked so far");
  await expect(page.getByTestId("notes")).toContainText("subtracted as an amount");

  // The recruiter marks their two criteria; the total appears.
  await page.getByLabel("Your mark for Testing").selectOption("4");
  await page.getByRole("form", { name: "Mark Testing" }).getByRole("button", { name: "Save mark" }).click();
  await expect(page.getByTestId("work-score")).toContainText("80 from the criteria marked so far");
  await page.getByLabel("Your mark for Explanation").selectOption("2");
  await page.getByRole("form", { name: "Mark Explanation" }).getByRole("button", { name: "Save mark" }).click();
  await expect(page.getByTestId("work-score")).toHaveText("Work score: 90 out of 100");

  // Nothing on the report says or implies cheating.
  await expect(page.locator("main")).not.toContainText(/cheat|suspicio|fraud/i);

  // The role report lists the candidate, unranked.
  await page.getByRole("link", { name: /^Report for / }).click();
  await expect(page.getByRole("row", { name: new RegExp(ref) })).toContainText("90 out of 100");
});
