"use client";

import { useId, useState } from "react";
import styles from "./FaqItem.module.css";

export interface Faq {
  question: string;
  answer: string;
}

/** The FAQ accordion: one answer open at a time, the first open to start. */
export function FaqList({ items }: { items: Faq[] }) {
  const [open, setOpen] = useState(0);
  return (
    <div className={styles.list}>
      {items.map((item, i) => (
        <FaqItem key={item.question} item={item} open={open === i} onToggle={() => setOpen(open === i ? -1 : i)} />
      ))}
    </div>
  );
}

export function FaqItem({ item, open, onToggle }: { item: Faq; open: boolean; onToggle: () => void }) {
  const answerId = useId();
  return (
    <div className={styles.item}>
      <h3 className={styles.heading}>
        <button type="button" className={styles.question} aria-expanded={open} aria-controls={answerId} onClick={onToggle}>
          <span>{item.question}</span>
          <span className={styles.sign} aria-hidden>
            {open ? "−" : "+"}
          </span>
        </button>
      </h3>
      <div id={answerId} className={styles.answer} hidden={!open}>
        {item.answer}
      </div>
    </div>
  );
}
