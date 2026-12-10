import { test as plain } from "@playwright/test";
import { expect, test } from "./fixtures";

/** Security headers, the health check and the CSP check itself (ADR 011). */

test("app pages get a fresh nonce policy per request; marketing pages a static one; both report violations", async ({ request }) => {
  const header = process.env.CSP_MODE === "enforce" ? "content-security-policy" : "content-security-policy-report-only";
  const one = (await request.get("/signin")).headers()[header]!;
  const two = (await request.get("/signin")).headers()[header]!;
  expect(one).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
  expect(one).not.toContain("unsafe-inline");
  expect(one.match(/nonce-([^']+)/)![1]).not.toBe(two.match(/nonce-([^']+)/)![1]);
  expect(one).toContain("report-uri /api/csp-report");

  const marketing = (await request.get("/")).headers()[header]!;
  expect(marketing).toContain("script-src 'self' 'unsafe-inline'");
  expect(marketing).toContain("frame-ancestors 'none'");
});

test("the health check answers without details, and CSP reports are accepted", async ({ request }) => {
  const health = await request.get("/api/health");
  expect(health.status()).toBe(200);
  expect(await health.json()).toEqual({ ok: true });

  const report = await request.post("/api/csp-report", {
    headers: { "content-type": "application/csp-report" },
    data: JSON.stringify({ "csp-report": { "document-uri": "http://localhost/a/secret-token", "violated-directive": "script-src", "blocked-uri": "inline" } }),
  });
  expect(report.status()).toBe(204);
});

// Without the fixture: proves the detector the fixture relies on sees a real
// violation, so a clean run of the other tests means something. The probe page
// is served on the app's origin with the app's own policy; its inline script
// has no nonce, so the policy must flag it.
plain("an inline script without the nonce is reported as a violation", async ({ page, request }) => {
  const header = process.env.CSP_MODE === "enforce" ? "content-security-policy" : "content-security-policy-report-only";
  const policy = (await request.get("/signin")).headers()[header]!;
  await page.route("**/csp-probe", (route) =>
    route.fulfill({
      contentType: "text/html",
      headers: { [header]: policy },
      body: "<!DOCTYPE html><html><body><script>window.__ran = true</script></body></html>",
    }),
  );
  // An init script runs outside the page's policy, so it can listen under enforce.
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      (window as unknown as { __seen?: string }).__seen = e.effectiveDirective;
    });
  });
  await page.goto("/csp-probe");
  await plain.expect.poll(() => page.evaluate(() => (window as unknown as { __seen?: string }).__seen)).toBe("script-src-elem");
});
