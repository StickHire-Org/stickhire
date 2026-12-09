import { describe, expect, it } from "vitest";
import { formatRemaining, keyCategory, splitReply } from "@/app/(app)/a/[token]/helpers";
import { LANGUAGE_CONFIG } from "@/lib/sandbox/languages";

describe("keyCategory", () => {
  it("reduces every key to a category", () => {
    expect(["a", "Z", "1", "{", " ", "Backspace", "Delete", "Enter", "Shift", "ArrowLeft"].map(keyCategory)).toEqual([
      "letter",
      "letter",
      "digit",
      "symbol",
      "symbol",
      "delete",
      "delete",
      "enter",
      "other",
      "other",
    ]);
  });
});

describe("splitReply", () => {
  it("separates fenced code from text", () => {
    expect(splitReply("Try this:\n```python\nx = 1\n```\nDone.")).toEqual([
      { kind: "text", content: "Try this:\n" },
      { kind: "code", content: "x = 1\n" },
      { kind: "text", content: "\nDone." },
    ]);
  });

  it("leaves a reply without code as one text part", () => {
    expect(splitReply("no code")).toEqual([{ kind: "text", content: "no code" }]);
  });
});

describe("formatRemaining", () => {
  it("shows minutes and seconds, never negative", () => {
    expect(formatRemaining(61_500)).toBe("1:01");
    expect(formatRemaining(-5)).toBe("0:00");
  });
});

describe("test output parsers", () => {
  const py = LANGUAGE_CONFIG.python.parse;
  const js = LANGUAGE_CONFIG.javascript.parse;

  it("reads unittest results", () => {
    expect(py("...\n----\nRan 3 tests in 0.001s\n\nOK\n")).toEqual({ passed: 3, failed: 0 });
    expect(py("Ran 4 tests in 0.01s\n\nFAILED (failures=1, errors=1)\n")).toEqual({ passed: 2, failed: 2 });
    expect(py("Ran 1 test in 0.01s\n\nOK\n")).toEqual({ passed: 1, failed: 0 });
  });

  it("ignores counts printed by the candidate's own code", () => {
    expect(py("FAILED (failures=9)\nRan 2 tests in 0.01s\n\nOK\n")).toEqual({ passed: 2, failed: 0 });
  });

  it("returns null when the tests never ran", () => {
    expect(py("SyntaxError: invalid syntax\n")).toBeNull();
    expect(js("SyntaxError: Unexpected token\n")).toBeNull();
  });

  it("reads node:test TAP results", () => {
    expect(js("TAP version 13\n1..3\n# tests 3\n# pass 2\n# fail 1\n")).toEqual({ passed: 2, failed: 1 });
  });
});
