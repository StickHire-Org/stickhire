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

test("a candidate edits, runs tests, uses the assistant and submits", async ({ page, browser }) => {
  test.setTimeout(120_000);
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

  // Put the fix back and submit; the hidden tests then run in the background.
  await c.getByLabel("solution.py", { exact: true }).fill(FIXED);
  await c.getByRole("button", { name: "Submit my work" }).click();
  await c.getByRole("button", { name: "Yes, submit" }).click();
  await expect(c.getByRole("heading", { name: "Assessment finished" })).toBeVisible();

  // The recruiter sees it completed.
  await page.reload();
  await expect(page.getByRole("row", { name: new RegExp(ref) })).toContainText("Completed");
  await candidate.close();
});
