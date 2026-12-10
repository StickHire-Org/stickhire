import { test as base, expect } from "@playwright/test";

/**
 * Every end-to-end test runs through this fixture. It records any
 * Content-Security-Policy violation the browser reports, in report-only
 * or enforce mode, on every page and new browser context the test opens,
 * and fails the test if there was one. This is the "fix what it reports"
 * step before the policy is enforced (ADR 011).
 */
type Violation = { directive: string; blocked: string; page: string; sample: string };

export const test = base.extend<{ cspViolations: Violation[] }>({
  cspViolations: [
    async ({ browser, context }, use, testInfo) => {
      const found: Violation[] = [];
      const watch = async (ctx: typeof context) => {
        await ctx.exposeBinding("__cspViolation", (_src, v: Violation) => void found.push(v));
        await ctx.addInitScript(() => {
          document.addEventListener("securitypolicyviolation", (e) => {
            (window as unknown as { __cspViolation: (v: unknown) => void }).__cspViolation({
              directive: e.effectiveDirective,
              blocked: e.blockedURI,
              page: location.pathname,
              sample: e.sample,
            });
          });
        });
      };
      await watch(context);
      // Candidate and email-link pages often open in their own context.
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async (...args) => {
        const ctx = await newContext(...args);
        await watch(ctx);
        return ctx;
      };
      await use(found);
      browser.newContext = newContext;
      if (found.length) {
        await testInfo.attach("csp-violations", { body: JSON.stringify(found, null, 2), contentType: "application/json" });
      }
      expect(found, "Content-Security-Policy violations").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };
