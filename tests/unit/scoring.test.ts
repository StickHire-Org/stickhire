import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { RubricCriterion } from "@/db/schema";
import { computeFeatures, definedNames, type FeatureInput, minWindowStdDev, type TelemetryRow } from "@/lib/scoring/features";
import {
  DECISION_LABELS,
  FLAG_GUIDANCE,
  FLAG_TITLES,
  flagSummary,
  innocentCauses,
  PASTE_MIN_CHARS,
  raiseFlags,
} from "@/lib/scoring/flags";
import { aiCollaborationScore, workScore } from "@/lib/scoring/scores";

const T0 = new Date("2026-01-01T10:00:00Z").getTime();
const at = (ms: number) => new Date(T0 + ms);

function ev(partial: Partial<TelemetryRow> & { eventType: string; ms: number }): TelemetryRow {
  const { ms, ...rest } = partial;
  return {
    eventTime: at(ms),
    keyCategory: null,
    flightMs: null,
    payloadSize: null,
    area: null,
    focusState: null,
    assistantAction: null,
    ...rest,
  };
}

const keys = (n: number, flight: (i: number) => number, area = "editor") =>
  Array.from({ length: n }, (_, i) => ev({ eventType: "KEY", ms: i * 200, keyCategory: "letter", flightMs: i === 0 ? null : flight(i), area }));

function input(over: Partial<FeatureInput> = {}): FeatureInput {
  return {
    timingSignalsEnabled: true,
    assistantEnabled: true,
    endedAt: at(3_600_000),
    events: [],
    assistantMessages: [],
    starterCode: "def order_total(prices, discount_percent):\n    return 0\n",
    finalSolution: "def order_total(prices, discount_percent):\n    return 0\n",
    hiddenTests: { status: "passed", passed: 4, failed: 0 },
    ...over,
  };
}

describe("minWindowStdDev", () => {
  it("returns no windows when there are too few values", () => {
    expect(minWindowStdDev([1, 2, 3], 5)).toEqual({ windows: 0, min: null });
  });
  it("finds the most even window", () => {
    const values = [10, 200, 30, 400, 50, 100, 100, 100, 100, 100];
    expect(minWindowStdDev(values, 5)).toEqual({ windows: 6, min: 0 });
  });
});

describe("timing features", () => {
  it("measures paste ratio in the code editor only", () => {
    const f = computeFeatures(
      input({
        events: [
          ...keys(100, () => 150),
          ev({ eventType: "PASTE", ms: 1, payloadSize: 300, area: "editor" }),
          ev({ eventType: "PASTE", ms: 2, payloadSize: 5000, area: "notes" }),
          ev({ eventType: "KEY", ms: 3, keyCategory: "letter", area: "assistant" }),
        ],
      }),
    );
    expect(f.timing).toMatchObject({ typedChars: 100, pastedChars: 300, pasteRatio: 0.75 });
  });

  it("does not count Backspace or arrow keys as typed characters", () => {
    const f = computeFeatures(
      input({
        events: [
          ev({ eventType: "KEY", ms: 1, keyCategory: "delete", area: "editor" }),
          ev({ eventType: "KEY", ms: 2, keyCategory: "other", area: "editor" }),
          ev({ eventType: "KEY", ms: 3, keyCategory: "enter", area: "editor" }),
        ],
      }),
    );
    expect(f.timing?.typedChars).toBe(1);
  });

  it("adds up time away from the page, counting a final hide until the end", () => {
    const f = computeFeatures(
      input({
        endedAt: at(100_000),
        events: [
          ev({ eventType: "FOCUS", ms: 10_000, focusState: "hidden" }),
          ev({ eventType: "FOCUS", ms: 25_000, focusState: "visible" }),
          ev({ eventType: "FOCUS", ms: 90_000, focusState: "hidden" }),
        ],
      }),
    );
    expect(f.timing).toMatchObject({ focusLeftCount: 2, focusAwayMs: 25_000 });
  });

  it("records no timing measures when timing signals were off", () => {
    const f = computeFeatures(input({ timingSignalsEnabled: false, events: keys(300, () => 100) }));
    expect(f.timing).toBeNull();
    expect(raiseFlags(f)).toEqual([]);
  });
});

describe("flags", () => {
  it("raises a paste-ratio flag above 40% once enough is pasted", () => {
    const f = computeFeatures(input({ events: [...keys(100, (i) => 100 + (i % 7) * 30), ev({ eventType: "PASTE", ms: 1, payloadSize: 200, area: "editor" })] }));
    expect(raiseFlags(f).map((x) => x.rule)).toEqual(["paste_ratio"]);
  });

  it("does not flag a small paste, however high the ratio", () => {
    const f = computeFeatures(input({ events: [ev({ eventType: "PASTE", ms: 1, payloadSize: PASTE_MIN_CHARS - 1, area: "editor" })] }));
    expect(f.timing?.pasteRatio).toBe(1);
    expect(raiseFlags(f)).toEqual([]);
  });

  it("raises a typing-rhythm flag for 100 key gaps that hardly vary", () => {
    const f = computeFeatures(input({ events: keys(150, (i) => 80 + (i % 2)) }));
    expect(raiseFlags(f).map((x) => x.rule)).toEqual(["typing_rhythm"]);
  });

  it("does not flag ordinary uneven typing", () => {
    const f = computeFeatures(input({ events: keys(300, (i) => 60 + ((i * 37) % 200)) }));
    expect(raiseFlags(f)).toEqual([]);
  });
});

describe("flag wording", () => {
  const banned = /cheat|suspicio|suspect|fraud|dishonest|misconduct|plagiar|caught|guilt|violation/i;
  const evidence = { pasteRatio: 0.8, pastedChars: 800, typedChars: 200, minWindowStdDevMs: 0.5, windows: 50 };

  it("says 'worth a look', lists innocent causes and never implies cheating", () => {
    for (const rule of ["paste_ratio", "typing_rhythm"] as const) {
      expect(FLAG_TITLES[rule]).toMatch(/^Worth a look/);
      const causes = innocentCauses(rule);
      for (const c of ["voice dictation", "assistive technology", "pasting from the candidate's own notes"]) expect(causes).toContain(c);
      const all = [FLAG_TITLES[rule], flagSummary(rule, evidence), causes.join(", "), FLAG_GUIDANCE, ...Object.values(DECISION_LABELS)];
      for (const text of all) expect(text).not.toMatch(banned);
    }
  });

  it("keeps banned words out of every report page and the scoring code", () => {
    const files = [
      "src/app/(app)/(staff)/candidates/[sessionId]/page.tsx",
      "src/app/(app)/(staff)/review/page.tsx",
      "src/app/(app)/(staff)/roles/[id]/report/page.tsx",
      "src/app/(app)/(staff)/report-format.tsx",
      "src/components/report-banner.tsx",
      "src/lib/scoring/flags.ts",
      "src/lib/scoring/scores.ts",
    ];
    for (const f of files) {
      // Comments may explain the rule itself ("never implies cheating"); only check what is shown.
      const shown = readFileSync(f, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      expect(shown, f).not.toMatch(banned);
    }
  });
});

describe("work score", () => {
  const rubric: RubricCriterion[] = [
    { name: "Correctness", description: "", weight: 50, scoredBy: "hidden_tests" },
    { name: "Testing", description: "", weight: 30, scoredBy: "recruiter" },
    { name: "Explanation", description: "", weight: 20 },
  ];

  it("is incomplete, with no total, until a recruiter marks their criteria", () => {
    const w = workScore(rubric, { status: "failed", passed: 3, failed: 1 }, new Map([[1, 4]]));
    expect(w.status).toBe("incomplete");
    expect(w).not.toHaveProperty("total");
    expect(w).toMatchObject({ partial: 68, partialOf: 80 });
    expect(w.criteria[2]).toMatchObject({ scoredBy: "recruiter", needsRecruiter: true, fraction: null });
  });

  it("adds up the weighted marks once every criterion is marked", () => {
    const w = workScore(rubric, { status: "failed", passed: 3, failed: 1 }, new Map([[1, 4], [2, 2]]));
    expect(w).toMatchObject({ status: "complete", total: 78 });
  });

  it("waits for the hidden tests", () => {
    const w = workScore(rubric, null, new Map([[1, 4], [2, 4]]));
    expect(w.status).toBe("incomplete");
    expect(w.criteria[0]).toMatchObject({ needsRecruiter: false, fraction: null });
  });

  it("hands a hidden-test criterion to a recruiter when the tests could not run", () => {
    for (const hidden of [{ status: "error", passed: 0, failed: 0 } as const, { status: "none" } as const]) {
      const w = workScore(rubric, hidden, new Map());
      expect(w.criteria[0]).toMatchObject({ needsRecruiter: true, fraction: null });
    }
  });
});

describe("AI collaboration", () => {
  const reply = "Try this:\n```python\ndef order_total(prices, discount_percent):\n    return round(sum(prices) * (1 - discount_percent / 100), 2)\n```\n";
  const block = reply.split("```python\n")[1]!.split("```")[0]!;

  const base = (over: Partial<FeatureInput>) =>
    computeFeatures(
      input({
        assistantMessages: [
          { sender: "candidate", content: "Why does order_total ignore the percent?" },
          { sender: "assistant", content: reply },
          { sender: "candidate", content: "thanks" },
        ],
        ...over,
      }),
    );

  it("scores testing after an insert and reworking the inserted code", () => {
    const f = base({
      events: [
        ev({ eventType: "ASSISTANT", ms: 1000, assistantAction: "insert", payloadSize: block.length }),
        ev({ eventType: "RUN", ms: 2000 }),
      ],
      finalSolution: "def order_total(prices, discount_percent):\n    total = sum(prices)\n    return round(total * (100 - discount_percent) / 100, 2)\n",
    });
    expect(f.assistant).toMatchObject({ prompts: 2, inserts: 1, insertsTestedAfter: 1, insertedBlocks: 1, insertedBlocksEdited: 1, promptsNamingCode: 1 });
    expect(aiCollaborationScore(f.assistant)).toMatchObject({ status: "scored", score: 100 });
  });

  it("scores lower when inserted code is kept unchanged and never tested", () => {
    const f = base({
      events: [ev({ eventType: "ASSISTANT", ms: 1000, assistantAction: "insert", payloadSize: block.length }), ev({ eventType: "RUN", ms: 500 })],
      finalSolution: block,
    });
    expect(aiCollaborationScore(f.assistant)).toMatchObject({ status: "scored", score: 0 });
  });

  it("does not let prompt specificity change the score", () => {
    const events = [ev({ eventType: "ASSISTANT", ms: 1000, assistantAction: "insert", payloadSize: block.length }), ev({ eventType: "RUN", ms: 2000 })];
    const a = aiCollaborationScore(base({ events, finalSolution: block }).assistant);
    const b = aiCollaborationScore({ ...base({ events, finalSolution: block }).assistant, promptsNamingCode: 0 });
    expect(a).toMatchObject({ status: "scored" });
    expect(a.status === "scored" && b.status === "scored" && a.score === b.score).toBe(true);
    expect(a.components.find((c) => c.name.startsWith("Prompts"))?.kind).toBe("info");
    expect(a.components.find((c) => c.name.startsWith("Handling"))?.kind).toBe("not_measured");
  });

  it("is not applicable when the assistant was not used, or its code not inserted", () => {
    expect(aiCollaborationScore(computeFeatures(input()).assistant)).toMatchObject({ status: "not_applicable" });
    expect(aiCollaborationScore(base({}).assistant)).toMatchObject({ status: "not_applicable" });
    expect(aiCollaborationScore(computeFeatures(input({ assistantEnabled: false })).assistant)).toMatchObject({
      status: "not_applicable",
      reason: "The assistant was not available in this task.",
    });
  });
});

describe("definedNames", () => {
  it("finds functions, classes and variables in Python and JavaScript", () => {
    expect(definedNames("def order_total(x):\n  total = 1\nclass Cart:\n  pass").sort()).toEqual(["Cart", "order_total", "total"]);
    expect(definedNames("function sumAll(a) {}\nconst rate = 2;").sort()).toEqual(["rate", "sumAll"]);
  });
});
