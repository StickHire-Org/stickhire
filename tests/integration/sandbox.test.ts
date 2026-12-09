import { beforeAll, describe, expect, it } from "vitest";
import { pullImages, runInSandbox } from "@/lib/sandbox/runner";

/**
 * Runs real containers. These are the checks that candidate code cannot
 * reach the network, write outside /tmp, run as root, or exhaust the host.
 * Needs Docker (local and CI both have it).
 */
const py = (code: string) => ["python", "-c", code];
const probe = (command: string[], limits = {}) =>
  runInSandbox({ language: "python", solution: "", tests: "" }, { commandOverride: command, limits });

describe("sandbox", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    await pullImages();
  }, 300_000);

  it("runs Python tests and counts passes and failures", async () => {
    const r = await runInSandbox({
      language: "python",
      solution: "def add(a, b):\n    return a + b\n",
      tests:
        "import unittest\nfrom solution import add\n\nclass T(unittest.TestCase):\n    def test_ok(self):\n        self.assertEqual(add(1, 2), 3)\n    def test_wrong(self):\n        self.assertEqual(add(1, 1), 3)\n",
    });
    expect(r).toMatchObject({ status: "failed", passCount: 1, failCount: 1 });
  });

  it("runs JavaScript tests", async () => {
    const r = await runInSandbox({
      language: "javascript",
      solution: "module.exports = (a, b) => a + b;\n",
      tests:
        "const test = require('node:test');\nconst assert = require('node:assert');\nconst add = require('./solution');\ntest('adds', () => assert.equal(add(1, 2), 3));\n",
    });
    expect(r).toMatchObject({ status: "passed", passCount: 1, failCount: 0 });
  });

  it("reports a syntax error as an error, not a pass", async () => {
    const r = await runInSandbox({ language: "python", solution: "def broken(:\n", tests: "import unittest\nimport solution\n" });
    expect(r.status).not.toBe("passed");
  });

  it("runs hidden tests under their own file name", async () => {
    const r = await runInSandbox({
      language: "python",
      solution: "X = 1\n",
      tests: "import unittest\nimport solution\n\nclass H(unittest.TestCase):\n    def test_x(self):\n        self.assertEqual(solution.X, 1)\n",
      hidden: true,
    });
    expect(r).toMatchObject({ status: "passed", passCount: 1 });
    expect(r.output).toContain("test_hidden");
  });

  it("has no network", async () => {
    const r = await probe(py("import socket\ntry:\n    socket.create_connection(('1.1.1.1', 53), timeout=3)\n    print('CONNECTED')\nexcept OSError as e:\n    print('BLOCKED', e)"));
    expect(r.output).toContain("BLOCKED");
    expect(r.output).not.toContain("CONNECTED");
  });

  it("runs as an unprivileged user", async () => {
    const r = await probe(["id", "-u"]);
    expect(r.output.trim().split("\n")[0]).toBe("65534");
  });

  it("cannot write to the code folder or the root file system, only to /tmp", async () => {
    const r = await probe(
      py(
        "import os\nfor p in ['/work/x', '/x', '/tmp/x']:\n    try:\n        open(p, 'w').write('x')\n        print('WROTE', p)\n    except OSError:\n        print('DENIED', p)",
      ),
    );
    expect(r.output).toContain("DENIED /work/x");
    expect(r.output).toContain("DENIED /x");
    expect(r.output).toContain("WROTE /tmp/x");
  });

  it("stops an endless loop at the time limit", async () => {
    const started = Date.now();
    const r = await probe(py("while True:\n    pass"), { timeoutMs: 3000 });
    expect(r.status).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it("stops a run that uses too much memory", async () => {
    const r = await probe(py("x = bytearray(512 * 1024 * 1024)\nprint('ALLOCATED')"), { memoryMb: 128 });
    expect(r.output).not.toContain("ALLOCATED");
    expect(r.status).toBe("error");
  });

  it("limits the number of processes (fork bomb)", async () => {
    const r = await probe(
      py(
        "import os, time\nn = 0\ntry:\n    for _ in range(500):\n        if os.fork() == 0:\n            time.sleep(5)\n            os._exit(0)\n        n += 1\nexcept OSError:\n    pass\nprint('FORKED', n)",
      ),
      { pids: 32, timeoutMs: 10_000 },
    );
    const forked = Number(r.output.match(/FORKED (\d+)/)?.[1] ?? 0);
    expect(forked).toBeLessThan(32);
  });

  it("cuts off very large output", async () => {
    const r = await probe(py("print('x' * 1_000_000)"), { outputBytes: 10_000 });
    expect(r.output.length).toBeLessThan(11_000);
    expect(r.output).toContain("[Output cut off.]");
  });
});
