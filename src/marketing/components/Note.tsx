import type { CSSProperties, ReactNode } from "react";
import styles from "./Note.module.css";

/**
 * The StickHire note: a sticky note with a curved peel on the bottom-right
 * corner. Geometry follows docs/design/stickhire-design/src-reference/Note.tsx.
 * Everything is in em, so a note scales with the font size it sits in.
 */
export type NoteColour = "yellow" | "sky" | "mint" | "navy";

// The peel is a quadratic curve from (100%, 100% - c) to (100% - c, 100%),
// with its control point 0.39c in from the corner, sampled at four points.
const SAMPLES = [0.2, 0.4, 0.6, 0.8];
function curve(c: number, t: number) {
  const x = 2 * (1 - t) * t * 0.39 * c + t * t * c;
  const y = (1 - t) ** 2 * c + 2 * (1 - t) * t * 0.39 * c;
  return { x, y }; // em in from the right and bottom edges
}

/** The note's outline, with the peeled corner cut away. */
export function bodyClipPath(peel: number): string {
  const pts = SAMPLES.map((t) => curve(peel, t))
    .map((p) => `calc(100% - ${p.x.toFixed(3)}em) calc(100% - ${p.y.toFixed(3)}em)`)
    .join(",");
  return `polygon(0 0,100% 0,100% calc(100% - ${peel}em),${pts},calc(100% - ${peel}em) 100%,0 100%)`;
}

interface NoteProps {
  children: ReactNode;
  colour?: NoteColour;
  /** Size of the peeled corner, in em. */
  peel?: number;
  /** Tilt in degrees. */
  rotate?: number;
  /** CSS padding inside the note, in em. */
  padding?: string;
  /** The shadow under the peel. Off for the small list bullets. */
  shadow?: boolean;
  className?: string;
  style?: CSSProperties;
}

export function Note({
  children,
  colour = "yellow",
  peel = 0.5,
  rotate = 0,
  padding = "0.16em 0.36em 0.2em",
  shadow = true,
  className,
  style,
}: NoteProps) {
  const vars = { "--peel-size": `${peel}em`, transform: rotate ? `rotate(${rotate}deg)` : undefined, ...style } as CSSProperties;
  return (
    <span className={[styles.note, styles[colour], className].filter(Boolean).join(" ")} style={vars}>
      <span className={styles.body} style={{ padding, clipPath: bodyClipPath(peel) }}>
        {children}
      </span>
      {shadow && <span aria-hidden className={`${styles.flap} ${styles.shadow}`} />}
      <span aria-hidden className={`${styles.flap} ${styles.peel}`} />
    </span>
  );
}

/** A phrase in a headline, set on a note. */
export function Highlight({ children, rotate = -3 }: { children: ReactNode; rotate?: number }) {
  return (
    <Note peel={0.4} rotate={rotate} padding="0.02em 0.2em 0.1em 0.18em" className={styles.highlight}>
      {children}
    </Note>
  );
}

/** The logo: "StickHire" written on a yellow note. */
export function Logo({ size = 24, rotate = -2 }: { size?: number; rotate?: number }) {
  return (
    <span className={styles.logo} style={{ fontSize: size }}>
      <Note rotate={rotate} padding="0.18em 0.38em 0.22em 0.36em">
        Stick<span className={styles.logoHire}>Hire</span>
      </Note>
    </span>
  );
}
