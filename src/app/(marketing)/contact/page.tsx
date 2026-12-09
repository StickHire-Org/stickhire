import type { Metadata } from "next";
import Image from "next/image";
import { Button } from "@/marketing/components/Button";
import { FloatingNote } from "@/marketing/components/FloatingNote";
import { Highlight } from "@/marketing/components/Note";
import { SectionEyebrow } from "@/marketing/components/SectionEyebrow";
import styles from "@/marketing/pages.module.css";
import team from "@/marketing/photos/team.jpg";

// Copy from docs/design/stickhire-design/site-spec.md, word for word.
// The only way to contact us is email: no contact form (claims policy).

export const metadata: Metadata = {
  title: "StickHire: Contact",
  description:
    "Talk to us about how you assess candidates. StickHire is in development for boutique UK tech recruitment agencies.",
};

const TOPICS = [
  { className: styles.blockYellow, title: "How you assess candidates today", text: "Take-home tasks, live calls, tests, or something else." },
  { className: styles.blockSky, title: "Where a hire went wrong", text: "What you wish you had seen before the offer." },
  { className: styles.blockMint, title: "What you would want to see", text: "The evidence that would help you trust a candidate." },
];

export default function Contact() {
  return (
    <>
      <section className={`${styles.container} ${styles.innerHero} ${styles.split}`}>
        <div className={styles.contactText}>
          <SectionEyebrow>Contact</SectionEyebrow>
          <h1 className={`${styles.h1} ${styles.h1Contact}`}>
            Let&apos;s talk about how you <Highlight rotate={-3}>assess.</Highlight>
          </h1>
          <p className={styles.contactLead}>
            If you run or work in a tech recruitment agency, we would like a short conversation about how you assess
            candidates today.
          </p>
          <div className={styles.contactActions}>
            <Button href="mailto:hello@stickhire.com">Email hello@stickhire.com</Button>
          </div>
          <p className={styles.contactSmall}>StickHire is in development. We are not selling anything yet.</p>
        </div>
        <div className={styles.contactPhoto}>
          <div className={styles.square}>
            <Image
              src={team}
              alt="Colleagues laughing together around a table with laptops"
              fill
              preload
              sizes="(max-width: 900px) 100vw, 560px"
              className={styles.cover}
            />
          </div>
          <FloatingNote rotate={-4} size={26} padding="0.3em 0.5em 0.5em 0.45em" className={styles.noteContact}>
            Tell us what
            <br />
            you do today.
          </FloatingNote>
        </div>
      </section>

      <section className={`${styles.container} ${styles.section}`} aria-labelledby="topics-heading">
        <SectionEyebrow>What we would like to hear</SectionEyebrow>
        <h2 id="topics-heading" className={styles.h2Small}>
          Three things.
        </h2>
        <ul className={styles.blocks}>
          {TOPICS.map((t) => (
            <li key={t.title} className={`${styles.block} ${t.className}`}>
              <h3>{t.title}</h3>
              <p>{t.text}</p>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
