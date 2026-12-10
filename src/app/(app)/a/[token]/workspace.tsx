"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTelemetry } from "./use-telemetry";
import { formatRemaining, splitReply } from "./helpers";

export interface WorkspaceProps {
  token: string;
  roleTitle: string;
  languageLabel: string;
  solutionFile: string;
  testsFile: string;
  deadlineAt: string;
  instructions: string;
  assistantEnabled: boolean;
  timingSignalsEnabled: boolean;
  files: { solution: string; tests: string; notes: string };
  messages: { sender: string; content: string }[];
  lastRun: RunView | null;
}

interface RunView {
  id: string;
  status: string;
  passCount: number | null;
  failCount: number | null;
  durationMs: number | null;
  output: string | null;
}

const AUTOSAVE_MS = 10_000;
const POLL_MS = 1000;

export function Workspace(props: WorkspaceProps) {
  const { token } = props;
  useTelemetry(token, props.timingSignalsEnabled);

  const [solution, setSolution] = useState(props.files.solution);
  const [tests, setTests] = useState(props.files.tests);
  const [notes, setNotes] = useState(props.files.notes);
  const [messages, setMessages] = useState(props.messages);
  const [run, setRun] = useState<RunView | null>(props.lastRun);
  const [running, setRunning] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string>("");
  const [confirming, setConfirming] = useState(false);
  const [remaining, setRemaining] = useState(() => new Date(props.deadlineAt).getTime() - Date.now());
  const dirty = useRef(false);
  const submitted = useRef(false);
  const solutionRef = useRef<HTMLTextAreaElement>(null);
  const files = useRef({ solution, tests, notes });
  files.current = { solution, tests, notes };

  /** Posts to the workspace API. A 409 means the session has ended: reload to show that. */
  const post = useCallback(
    async (path: string, body: unknown) => {
      const res = await fetch(`/a/${token}/api/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.status === 409 || res.status === 401) {
        window.location.reload();
        return null;
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Something went wrong.");
      return data;
    },
    [token],
  );

  const save = useCallback(async () => {
    if (!dirty.current) return;
    dirty.current = false;
    try {
      await post("save", files.current);
      setSaved(`Saved at ${new Date().toLocaleTimeString()}`);
    } catch {
      dirty.current = true;
      setSaved("Not saved yet: will retry.");
    }
  }, [post]);

  const submit = useCallback(async () => {
    if (submitted.current) return;
    submitted.current = true;
    try {
      await post("submit", files.current);
    } finally {
      window.location.reload();
    }
  }, [post]);

  // Autosave, and the countdown that submits automatically at the end.
  useEffect(() => {
    const autosave = setInterval(save, AUTOSAVE_MS);
    const tick = setInterval(() => {
      const left = new Date(props.deadlineAt).getTime() - Date.now();
      setRemaining(left);
      if (left <= 0) void submit();
    }, 1000);
    return () => {
      clearInterval(autosave);
      clearInterval(tick);
    };
  }, [save, submit, props.deadlineAt]);

  async function runTests() {
    setError(null);
    setRunning(true);
    try {
      const started = await post("run", files.current);
      if (!started) return;
      dirty.current = false;
      for (;;) {
        await new Promise((r) => setTimeout(r, POLL_MS));
        const res = await fetch(`/a/${token}/api/run/${started.runId}`);
        if (res.status === 409) return window.location.reload();
        const current: RunView | null = await res.json();
        if (current && current.status !== "queued" && current.status !== "running") {
          setRun(current);
          return;
        }
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setRunning(false);
    }
  }

  async function ask(e: React.FormEvent) {
    e.preventDefault();
    if (!prompt.trim()) return;
    setError(null);
    setAsking(true);
    try {
      const data = await post("assistant", { message: prompt });
      if (!data) return;
      setMessages((m) => [...m, { sender: "candidate", content: prompt }, { sender: "assistant", content: data.reply }]);
      setPrompt("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setAsking(false);
    }
  }

  /** Inserts an assistant suggestion at the cursor in the solution, and records that it was used. */
  function insert(code: string) {
    const el = solutionRef.current;
    const at = el?.selectionStart ?? solution.length;
    setSolution(solution.slice(0, at) + code + solution.slice(at));
    dirty.current = true;
    void post("assistant/insert", { length: code.length }).catch(() => undefined);
    el?.focus();
  }

  const lowTime = remaining < 5 * 60_000;

  return (
    <main className="workspace">
      <header className="workspace-bar">
        <h1>{props.roleTitle}</h1>
        <p role="timer" aria-live={lowTime ? "polite" : "off"} className={lowTime ? "error" : undefined}>
          Time left: {formatRemaining(remaining)}
        </p>
        <p aria-live="polite">{saved}</p>
      </header>

      <details open>
        <summary>Task ({props.languageLabel})</summary>
        <div className="instructions">{props.instructions}</div>
      </details>

      {!props.timingSignalsEnabled && <p>Timing signals are switched off for this assessment.</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      <div className="workspace-grid">
        <section aria-labelledby="code-heading">
          <h2 id="code-heading">Your code</h2>
          <label htmlFor="solution">{props.solutionFile}</label>
          <textarea
            id="solution"
            ref={solutionRef}
            data-area="editor"
            className="code"
            spellCheck={false}
            value={solution}
            onChange={(e) => {
              setSolution(e.target.value);
              dirty.current = true;
            }}
          />
          <label htmlFor="tests">{props.testsFile}</label>
          <textarea
            id="tests"
            data-area="editor"
            className="code"
            spellCheck={false}
            value={tests}
            onChange={(e) => {
              setTests(e.target.value);
              dirty.current = true;
            }}
          />
          <p>
            <button type="button" onClick={runTests} disabled={running}>
              {running ? "Running..." : "Run tests"}
            </button>
          </p>
          <div aria-live="polite">
            {run && (
              <>
                <p className="status">
                  Result: {run.status}
                  {run.passCount !== null && ` (${run.passCount} passed, ${run.failCount} failed)`}
                </p>
                <pre className="output">{run.output}</pre>
              </>
            )}
          </div>
        </section>

        {props.assistantEnabled && (
          <section aria-labelledby="assistant-heading">
            <h2 id="assistant-heading">AI assistant</h2>
            <ol className="chat" aria-label="Conversation">
              {messages.map((m, i) => (
                <li key={i} className={m.sender}>
                  <strong>{m.sender === "candidate" ? "You" : "Assistant"}:</strong>
                  {m.sender === "candidate" ? (
                    <div className="instructions">{m.content}</div>
                  ) : (
                    splitReply(m.content).map((part, j) =>
                      part.kind === "text" ? (
                        <div key={j} className="instructions">
                          {part.content}
                        </div>
                      ) : (
                        <div key={j}>
                          <pre className="output">{part.content}</pre>
                          <button type="button" className="secondary" onClick={() => insert(part.content)}>
                            Insert into {props.solutionFile}
                          </button>
                        </div>
                      ),
                    )
                  )}
                </li>
              ))}
            </ol>
            <form onSubmit={ask}>
              <label htmlFor="prompt">Message the assistant</label>
              <textarea id="prompt" data-area="assistant" value={prompt} maxLength={4000} onChange={(e) => setPrompt(e.target.value)} />
              <p>
                <button type="submit" disabled={asking}>
                  {asking ? "Waiting..." : "Send"}
                </button>
              </p>
            </form>
          </section>
        )}
      </div>

      <section aria-labelledby="notes-heading">
        <h2 id="notes-heading">Notes</h2>
        <p id="notes-help">
          Explain your approach and any trade-offs. The recruiter reads this with your code. Please do not include personal
          details such as your name, email address or phone number.
        </p>
        <label htmlFor="notes" className="visually-hidden">
          Notes
        </label>
        <textarea
          id="notes"
          data-area="notes"
          aria-describedby="notes-help"
          maxLength={10000}
          placeholder="For example: what caused the bug, how you fixed it, and how your test checks it. Please leave out personal details (name, email, phone)."
          value={notes}
          onChange={(e) => {
            setNotes(e.target.value);
            dirty.current = true;
          }}
        />
      </section>

      <section aria-labelledby="submit-heading">
        <h2 id="submit-heading">Finish</h2>
        {confirming ? (
          <p>
            Submit now? You cannot change your work afterwards.{" "}
            <button type="button" onClick={submit}>
              Yes, submit
            </button>{" "}
            <button type="button" className="secondary" onClick={() => setConfirming(false)}>
              Keep working
            </button>
          </p>
        ) : (
          <p>
            <button type="button" onClick={() => setConfirming(true)}>
              Submit my work
            </button>{" "}
            Your work is also submitted automatically when the time runs out.
          </p>
        )}
      </section>
    </main>
  );
}
