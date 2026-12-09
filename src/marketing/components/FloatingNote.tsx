import type { CSSProperties, ReactNode } from "react";
import styles from "./FloatingNote.module.css";
import { Note, type NoteColour } from "./Note";

interface FloatingNoteProps {
  children: ReactNode;
  colour?: NoteColour;
  rotate: number;
  padding: string;
  /** Font size in px at full width. A parent can shrink it with --note-scale. */
  size: number;
  /** Seconds before it sticks on. */
  delay?: number;
  /** Positions it over the photo (left/right/top/bottom). */
  className?: string;
}

/**
 * A note over a photo that "sticks on" once when the page loads.
 * Decorative: hidden from screen readers. The animation is off for
 * prefers-reduced-motion.
 */
export function FloatingNote({ children, colour, rotate, padding, size, delay = 0, className }: FloatingNoteProps) {
  return (
    <div
      aria-hidden
      className={`${styles.floating} ${className ?? ""}`}
      style={{ "--note-size": `${size}px`, animationDelay: `${delay}s` } as CSSProperties}
    >
      <Note colour={colour} rotate={rotate} padding={padding}>
        {children}
      </Note>
    </div>
  );
}
