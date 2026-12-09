import { expect, test } from "@playwright/test";

// The marketing landing page (docs/design/stickhire-design/site-spec.md).

test("the landing page shows the spec's copy, with one h1 and no cookies", async ({ page, context }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("StickHire: Hires that stick.");
  await expect(page.locator('meta[name="description"]')).toHaveAttribute(
    "content",
    "Assessments that show how candidates really work, and a check on whether the hire stuck. In development for boutique UK tech recruitment agencies.",
  );
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Hires that stick.");
  // The app's prototype banner belongs to the app, not the marketing site.
  await expect(page.getByText("Prototype. Synthetic data only.")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "hello@stickhire.com" })).toHaveAttribute("href", "mailto:hello@stickhire.com");
  // No forms, and nothing stored in the browser.
  await expect(page.locator("form")).toHaveCount(0);
  expect(await context.cookies()).toEqual([]);
});

test("the FAQ opens one answer at a time, first open to start", async ({ page }) => {
  await page.goto("/#faq");
  const first = page.getByRole("button", { name: "Can I use StickHire today?" });
  const second = page.getByRole("button", { name: "Who is it for?" });
  await expect(first).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText(/^Not yet\. StickHire is in development/)).toBeVisible();

  await second.click();
  await expect(second).toHaveAttribute("aria-expanded", "true");
  await expect(first).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText(/^Not yet\. StickHire is in development/)).toBeHidden();

  await second.click();
  await expect(second).toHaveAttribute("aria-expanded", "false");
});

test("a skip link leads to the main content", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to main content" });
  await expect(skip).toBeFocused();
  await skip.press("Enter");
  await expect(page).toHaveURL(/#main$/);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the links collapse into a menu button, the header stays on one row, and nothing scrolls sideways", async ({ page }) => {
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Main" });
    await expect(nav.getByRole("link", { name: "How it works" })).toBeHidden();
    const menu = nav.getByRole("button", { name: "Menu" });
    const logoBox = (await page.getByRole("link", { name: "StickHire home" }).boundingBox())!;
    const menuBox = (await menu.boundingBox())!;
    expect(menuBox.y).toBeLessThan(logoBox.y + logoBox.height);
    await menu.click();
    await expect(nav.getByRole("button", { name: "Close" })).toHaveAttribute("aria-expanded", "true");
    await expect(nav.getByRole("link", { name: "How it works" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(nav.getByRole("link", { name: "How it works" })).toBeHidden();

    for (const path of ["/", "/how-it-works", "/contact"]) {
      await page.goto(path);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    }
  });
});

test("How it works and Contact have their own titles, one h1 each, and the spec's copy", async ({ page }) => {
  await page.goto("/how-it-works");
  await expect(page).toHaveTitle("StickHire: How it works");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("One loop that gets smarter.");
  for (const step of ["Send a private link", "Review how the work unfolded", "Record the outcome", "Learn what to trust"]) {
    await expect(page.getByRole("heading", { level: 2, name: step })).toBeVisible();
  }
  await page.getByRole("main").getByRole("link", { name: "Talk to us" }).click();

  await expect(page).toHaveURL(/\/contact$/);
  await expect(page).toHaveTitle("StickHire: Contact");
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Let's talk about how you assess.");
  await expect(page.getByRole("link", { name: "Email hello@stickhire.com" })).toHaveAttribute("href", "mailto:hello@stickhire.com");
  // Email only: no contact form.
  await expect(page.locator("form, input, textarea")).toHaveCount(0);
});
