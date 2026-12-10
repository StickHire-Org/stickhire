import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * No page may call any StickHire data "anonymous" (ADR 010): the pooled
 * records are pseudonymous. The candidate notice's own text is checked in
 * agency-flow.test.ts; this checks every page and component file.
 */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    return statSync(p).isDirectory() ? files(p) : /\.(tsx|ts|md|mdx)$/.test(name) ? [p] : [];
  });
}

describe("wording", () => {
  it("no page or component says anonymous", () => {
    const root = path.resolve(import.meta.dirname, "../../src");
    const offenders = [...files(path.join(root, "app")), ...files(path.join(root, "components"))].filter((f) =>
      /anonym/i.test(readFileSync(f, "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
