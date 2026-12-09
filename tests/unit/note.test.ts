import { describe, expect, it } from "vitest";
import { bodyClipPath } from "@/marketing/components/Note";

describe("note geometry", () => {
  it("matches the design source's peel curve", () => {
    // Values from docs/design/stickhire-design/reference/design-source/Main.dc.html (0.5em peel).
    const clip = bodyClipPath(0.5);
    expect(clip).toContain("100% calc(100% - 0.5em)");
    expect(clip).toContain("calc(100% - 0.082em) calc(100% - 0.382em)");
    expect(clip).toContain("calc(100% - 0.174em) calc(100% - 0.274em)");
    expect(clip).toContain("calc(100% - 0.382em) calc(100% - 0.082em)");
    expect(clip.endsWith("calc(100% - 0.5em) 100%,0 100%)")).toBe(true);
  });

  it("scales with the peel size", () => {
    // The headline highlight uses a 0.4em peel.
    expect(bodyClipPath(0.4)).toContain("calc(100% - 0.066em) calc(100% - 0.306em)");
  });
});
