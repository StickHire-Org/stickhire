import { expect, type Page } from "@playwright/test";
import { waitForSignInLink } from "./mailpit";

/** Signs in through the real magic-link flow, reading the email from Mailpit. */
export async function signIn(page: Page, email: string) {
  const since = new Date(Date.now() - 1000);
  await page.goto("/signin");
  await page.getByLabel("Email address").fill(email);
  await page.getByRole("button", { name: "Send sign-in link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await page.goto(await waitForSignInLink(email, since));
}
