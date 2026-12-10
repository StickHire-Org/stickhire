import type { Language } from "@/db/schema";

/**
 * How each task language is run in the sandbox. Both use the test runner
 * that ships with the language, so the container images need nothing
 * extra installed and nothing is downloaded at run time.
 */
export interface LanguageConfig {
  label: string;
  /**
   * Docker image, pinned by digest (the multi-platform index), so a
   * changed or tampered tag can never be pulled. To update: look up the new
   * digest with `docker buildx imagetools inspect <tag>`, change it here,
   * and run the sandbox tests.
   */
  image: string;
  solutionFile: string;
  testsFile: string;
  hiddenTestsFile: string;
  /** The command that runs one test file. */
  command: (testsFile: string) => string[];
  /** Reads pass and fail counts from the runner's output; null if it did not get as far as running tests. */
  parse: (output: string) => { passed: number; failed: number } | null;
}

export const LANGUAGE_CONFIG: Record<Language, LanguageConfig> = {
  python: {
    label: "Python 3.12",
    image: "python:3.12-alpine@sha256:f78d4aeebc7903c6a445e7480e2d765dc0f67e6d235564e66f1f556172e60612",
    solutionFile: "solution.py",
    testsFile: "test_solution.py",
    hiddenTestsFile: "test_hidden.py",
    command: (file) => ["python", "-m", "unittest", "-v", file.replace(/\.py$/, "")],
    parse(output) {
      // unittest ends with "Ran 3 tests in 0.001s" then "OK" or "FAILED (failures=1, errors=1)".
      const ran = output.match(/^Ran (\d+) tests? in /m);
      if (!ran) return null;
      const total = Number(ran[1]);
      // Counts come only from the final status line, so anything the
      // candidate's code prints cannot change them.
      const status = output.slice(ran.index).match(/^FAILED \(([^)]*)\)/m)?.[1] ?? "";
      const failures = Number(status.match(/failures=(\d+)/)?.[1] ?? 0);
      const errors = Number(status.match(/errors=(\d+)/)?.[1] ?? 0);
      const failed = failures + errors;
      return { passed: Math.max(total - failed, 0), failed };
    },
  },
  javascript: {
    label: "JavaScript (Node.js 22)",
    image: "node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498",
    solutionFile: "solution.js",
    testsFile: "solution.test.js",
    hiddenTestsFile: "hidden.test.js",
    command: (file) => ["node", "--test", "--test-reporter=tap", file],
    parse(output) {
      // node:test's TAP reporter ends with "# pass N" and "# fail N".
      const pass = output.match(/^# pass (\d+)/m);
      const fail = output.match(/^# fail (\d+)/m);
      if (!pass || !fail) return null;
      return { passed: Number(pass[1]), failed: Number(fail[1]) };
    },
  },
};
