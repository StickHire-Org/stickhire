// Reference implementation of the StickHire note. Rebuild to fit the project, but keep the geometry.
// Everything is sized in `em`, so the note scales with the font-size of whatever it sits in.
import type { CSSProperties, ReactNode } from "react";

type Colour = "yellow" | "sky" | "mint" | "navy";
const COLOURS: Record<Colour, { fill: string; peel: string; ink: string }> = {
  yellow: { fill: "var(--note-yellow)", peel: "var(--peel)", ink: "var(--navy)" },
  sky: { fill: "var(--sky)", peel: "var(--sky-peel)", ink: "var(--navy)" },
  mint: { fill: "var(--mint)", peel: "var(--mint-peel)", ink: "var(--navy)" },
  navy: { fill: "var(--navy)", peel: "var(--navy-peel)", ink: "#fff" },
};

// The cut is a quadratic curve from (100%, 100%-c) to (100%-c, 100%) with its control point
// at 0.39c in from the corner. We sample it at 4 points to build a clip-path polygon.
function curve(c: number, t: number) {
  const x = 2 * (1 - t) * t * 0.39 * c + t * t * c;
  const y = (1 - t) ** 2 * c + 2 * (1 - t) * t * 0.39 * c;
  return { x, y }; // offsets in em from the right and bottom edges
}
const TS = [0.2, 0.4, 0.6, 0.8];

export function Note({
  children, colour = "yellow", peel = 0.5, rotate = 0, style,
}: { children: ReactNode; colour?: Colour; peel?: number; rotate?: number; style?: CSSProperties }) {
  const c = peel;
  const pts = TS.map((t) => curve(c, t));
  const bodyClip = `polygon(0 0,100% 0,100% calc(100% - ${c}em),${pts
    .map((p) => `calc(100% - ${p.x.toFixed(3)}em) calc(100% - ${p.y.toFixed(3)}em)`)
    .join(",")},calc(100% - ${c}em) 100%,0 100%)`;
  const flapClip = `polygon(100% 0,${pts
    .map((p) => `${(((c - p.x) / c) * 100).toFixed(1)}% ${(((c - p.y) / c) * 100).toFixed(1)}%`)
    .join(",")},0 100%,13% 30%,35% 9%)`;
  const k = COLOURS[colour];
  const flap: CSSProperties = { position: "absolute", right: 0, bottom: 0, width: `${c}em`, height: `${c}em`, clipPath: flapClip };
  return (
    <span style={{ position: "relative", display: "inline-block", transform: `rotate(${rotate}deg)`, ...style }}>
      <span style={{ display: "block", background: k.fill, color: k.ink, borderRadius: "0.12em 0.12em 0 0.12em",
        padding: "0.16em 0.36em 0.2em", clipPath: bodyClip, lineHeight: 1.1, whiteSpace: "nowrap" }}>
        {children}
      </span>
      <span aria-hidden style={{ ...flap, background: "var(--peel-shadow)", opacity: 0.4, transform: "translate(-0.06em,-0.06em)" }} />
      <span aria-hidden style={{ ...flap, background: k.peel }} />
    </span>
  );
}

// Logo: "StickHire" written on a yellow note. "Stick" weight 800, "Hire" weight 600, tracking -0.03em, tilt -2deg.
export function Logo({ size = 24 }: { size?: number }) {
  return (
    <span style={{ fontFamily: "var(--font-display)", fontWeight: 800, letterSpacing: "-0.03em", fontSize: size }}>
      <Note rotate={-2} style={{}}>Stick<span style={{ fontWeight: 600 }}>Hire</span></Note>
    </span>
  );
}
