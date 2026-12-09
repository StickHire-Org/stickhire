import Link from "next/link";
import styles from "./StepCard.module.css";
import { Note, type NoteColour } from "./Note";

interface StepCardProps {
  number: number;
  colour: NoteColour;
  title: string;
  text: string;
  href: string;
}

/** One step of the loop. The whole card is a link and lifts on hover. */
export function StepCard({ number, colour, title, text, href }: StepCardProps) {
  return (
    <Link href={href} className={styles.card}>
      <span className={styles.number}>
        <Note colour={colour} rotate={-4} padding="0.14em 0.4em 0.2em 0.4em">
          {number}
        </Note>
      </span>
      <h3 className={styles.title}>{title}</h3>
      <p className={styles.text}>{text}</p>
      <span className={styles.more} aria-hidden>
        Learn more &rarr;
      </span>
    </Link>
  );
}
