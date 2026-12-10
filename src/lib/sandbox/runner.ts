import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Language } from "@/db/schema";
import { LANGUAGE_CONFIG } from "./languages";

/**
 * Runs untrusted candidate code in a throwaway Docker container (ADR 005).
 *
 * Every run gets a fresh container that is removed afterwards, with:
 * - no network (--network none);
 * - a read-only file system, the code mounted read-only, and a small
 *   writable /tmp in memory;
 * - an unprivileged user (nobody), no Linux capabilities, and no way to
 *   gain privileges;
 * - limits on memory (no swap), CPU, number of processes, open files and
 *   wall-clock time. A run that hits the time limit is killed.
 *
 * Only the worker process calls this. The web app never talks to Docker.
 */

export interface SandboxLimits {
  timeoutMs: number;
  memoryMb: number;
  cpus: number;
  pids: number;
  outputBytes: number;
}

export const DEFAULT_LIMITS: SandboxLimits = {
  timeoutMs: 15_000,
  memoryMb: 256,
  cpus: 1,
  pids: 64,
  outputBytes: 64 * 1024,
};

export interface SandboxInput {
  language: Language;
  solution: string;
  tests: string;
  /** Run the tests under the hidden-tests file name (submission runs). */
  hidden?: boolean;
}

export interface SandboxResult {
  status: "passed" | "failed" | "error" | "timeout";
  passCount: number;
  failCount: number;
  durationMs: number;
  output: string;
}

export interface SandboxOptions {
  limits?: Partial<SandboxLimits>;
  /** Container runtime, e.g. "runsc" for gVisor in production. Default: Docker's own. */
  runtime?: string;
  /** Overrides the command, for the sandbox's own security tests. */
  commandOverride?: string[];
}

export function dockerArgs(name: string, workDir: string, image: string, command: string[], limits: SandboxLimits, runtime?: string) {
  return [
    "run",
    "--rm",
    "--name", name,
    "--network", "none",
    "--read-only",
    "--tmpfs", "/tmp:rw,nosuid,nodev,size=16m",
    "--memory", `${limits.memoryMb}m`,
    "--memory-swap", `${limits.memoryMb}m`,
    "--cpus", String(limits.cpus),
    "--pids-limit", String(limits.pids),
    "--ulimit", "nofile=64:64",
    "--user", "65534:65534",
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges",
    "-v", `${workDir}:/work:ro`,
    "-w", "/work",
    "-e", "HOME=/tmp",
    "-e", "PYTHONDONTWRITEBYTECODE=1",
    ...(runtime ? ["--runtime", runtime] : []),
    image,
    ...command,
  ];
}

export async function runInSandbox(input: SandboxInput, options: SandboxOptions = {}): Promise<SandboxResult> {
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const lang = LANGUAGE_CONFIG[input.language];
  const testsFile = input.hidden ? lang.hiddenTestsFile : lang.testsFile;

  // The code goes in a fresh temporary folder, readable (not writable) by the container's user.
  const workDir = await mkdtemp(path.join(tmpdir(), "stickhire-run-"));
  try {
    await chmod(workDir, 0o755);
    await writeFile(path.join(workDir, lang.solutionFile), input.solution, { mode: 0o644 });
    await writeFile(path.join(workDir, testsFile), input.tests, { mode: 0o644 });

    const name = `stickhire-run-${randomUUID()}`;
    const command = options.commandOverride ?? lang.command(testsFile);
    const started = Date.now();
    const { output, exitCode, timedOut } = await runDocker(
      dockerArgs(name, workDir, lang.image, command, limits, options.runtime),
      name,
      limits,
    );
    const durationMs = Date.now() - started;

    if (timedOut) {
      return { status: "timeout", passCount: 0, failCount: 0, durationMs, output: `${output}\n[Stopped: the run took longer than ${limits.timeoutMs / 1000} seconds.]` };
    }
    if (exitCode === 137) {
      return { status: "error", passCount: 0, failCount: 0, durationMs, output: `${output}\n[Stopped: the run used more than ${limits.memoryMb} MB of memory.]` };
    }
    const counts = lang.parse(output);
    if (!counts || counts.passed + counts.failed === 0) {
      return { status: "error", passCount: 0, failCount: 0, durationMs, output: `${output}\n[No tests ran.]` };
    }
    return {
      status: counts.failed === 0 ? "passed" : "failed",
      passCount: counts.passed,
      failCount: counts.failed,
      durationMs,
      output,
    };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

function runDocker(args: string[], name: string, limits: SandboxLimits) {
  return new Promise<{ output: string; exitCode: number | null; timedOut: boolean }>((resolve, reject) => {
    const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let truncated = false;
    let timedOut = false;

    const collect = (chunk: Buffer) => {
      if (truncated) return;
      output += chunk.toString("utf8");
      if (output.length > limits.outputBytes) {
        output = output.slice(0, limits.outputBytes) + "\n[Output cut off.]";
        truncated = true;
      }
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);

    const timer = setTimeout(() => {
      timedOut = true;
      spawn("docker", ["kill", name], { stdio: "ignore" });
    }, limits.timeoutMs);

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ output, exitCode: code, timedOut });
    });
  });
}

/** Pulls the language images, so the first candidate run is not slowed by a download. */
export async function pullImages(): Promise<void> {
  for (const { image } of Object.values(LANGUAGE_CONFIG)) {
    await new Promise<void>((resolve, reject) => {
      const p = spawn("docker", ["pull", "--quiet", image], { stdio: "ignore" });
      p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`docker pull ${image} failed`))));
      p.on("error", reject);
    });
  }
}

/** Pinned images that are not on this machine yet. */
export async function missingImages(): Promise<string[]> {
  const missing: string[] = [];
  for (const { image } of Object.values(LANGUAGE_CONFIG)) {
    const present = await new Promise<boolean>((resolve) => {
      const p = spawn("docker", ["image", "inspect", image], { stdio: "ignore" });
      p.on("close", (code) => resolve(code === 0));
      p.on("error", () => resolve(false));
    });
    if (!present) missing.push(image);
  }
  return missing;
}

/**
 * On a deployed server the sandbox must run under gVisor (ADR 011). Given
 * DEPLOY_ENV, SANDBOX_RUNTIME and the runtimes Docker reports, returns
 * what is wrong (empty when all is well). Locally and in CI, plain Docker
 * is allowed.
 */
export function sandboxProblems(deployEnv: string | undefined, runtime: string | undefined, available: string[]): string[] {
  if (!deployEnv) return [];
  const problems: string[] = [];
  if (runtime !== "runsc") problems.push("SANDBOX_RUNTIME must be runsc (gVisor) on a deployed server");
  if (!available.includes("runsc")) problems.push("Docker does not have the runsc (gVisor) runtime installed");
  return problems;
}

/** The container runtimes Docker has installed. */
export async function dockerRuntimes(): Promise<string[]> {
  return new Promise((resolve) => {
    const p = spawn("docker", ["info", "--format", "{{json .Runtimes}}"], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    p.stdout.on("data", (d) => (out += String(d)));
    p.on("close", () => {
      try {
        resolve(Object.keys(JSON.parse(out) as Record<string, unknown>));
      } catch {
        resolve([]);
      }
    });
  });
}
