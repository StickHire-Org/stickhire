import type { ReactNode } from "react";
import styles from "./SectionEyebrow.module.css";

/** The small uppercase label above a section heading. */
export function SectionEyebrow({ children }: { children: ReactNode }) {
  return <p className={styles.eyebrow}>{children}</p>;
}
