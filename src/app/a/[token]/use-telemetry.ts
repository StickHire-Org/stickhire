"use client";

import { useEffect } from "react";
import { keyCategory } from "./helpers";

/**
 * Browser capture, following the draft in Product Architecture and Data
 * Schema ("Browser capture: what is recorded").
 *
 * - KEY: the key's category (letter, digit, symbol, delete, enter, other),
 *   how long it was held (dwell) and the gap since the previous key
 *   (flight). e.key is read only to work out the category here in the
 *   browser; it is never stored or sent.
 * - PASTE: the length of the pasted text, never the text.
 * - FOCUS: when the page is hidden or shown again.
 *
 * Events are sent in batches every 5 seconds and when the page closes.
 * When timing signals are switched off, nothing is captured at all.
 */

type Area = "editor" | "assistant" | "notes" | "unknown";
type CapturedEvent =
  | { type: "KEY"; t: number; cat: string; dwellMs: number; flightMs: number | null; area: Area }
  | { type: "PASTE"; t: number; size: number; area: Area }
  | { type: "FOCUS"; t: number; state: "hidden" | "visible" };

const FLUSH_MS = 5000;
const BATCH = 500;

function areaOf(target: EventTarget | null): Area {
  const area = (target as HTMLElement | null)?.dataset?.area;
  return area === "editor" || area === "assistant" || area === "notes" ? area : "unknown";
}

export function useTelemetry(token: string, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const queue: CapturedEvent[] = [];
    const down = new Map<string, number>();
    let lastKeyUp: number | null = null;
    // performance.now() is precise; timeOrigin turns it into a wall-clock time.
    const wall = (t: number) => Math.round(performance.timeOrigin + t);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      down.set(e.code, performance.now());
    };
    const onKeyUp = (e: KeyboardEvent) => {
      const t = performance.now();
      const start = down.get(e.code);
      down.delete(e.code);
      if (start === undefined) return;
      queue.push({
        type: "KEY",
        t: wall(start),
        cat: keyCategory(e.key),
        dwellMs: Math.round(t - start),
        flightMs: lastKeyUp === null ? null : Math.max(0, Math.round(start - lastKeyUp)),
        area: areaOf(e.target),
      });
      lastKeyUp = t;
    };
    const onPaste = (e: ClipboardEvent) => {
      const size = (e.clipboardData?.getData("text") ?? "").length;
      queue.push({ type: "PASTE", t: wall(performance.now()), size, area: areaOf(e.target) });
    };
    const onVisibility = () => {
      queue.push({ type: "FOCUS", t: wall(performance.now()), state: document.visibilityState === "hidden" ? "hidden" : "visible" });
      if (document.visibilityState === "hidden") flush();
    };

    function flush() {
      while (queue.length > 0) {
        const events = queue.splice(0, BATCH);
        void fetch(`/a/${token}/api/telemetry`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ events }),
          keepalive: true,
        }).catch(() => undefined);
      }
    }

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("paste", onPaste, true);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    const timer = setInterval(flush, FLUSH_MS);
    return () => {
      flush();
      clearInterval(timer);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("paste", onPaste, true);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
    };
  }, [token, enabled]);
}
