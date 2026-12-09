import type { Metadata } from "next";
import Image, { type StaticImageData } from "next/image";
import { Button } from "@/marketing/components/Button";
import { Highlight, Note, type NoteColour } from "@/marketing/components/Note";
import { SectionEyebrow } from "@/marketing/components/SectionEyebrow";
import styles from "@/marketing/pages.module.css";
import code from "@/marketing/photos/code.jpg";
import desk from "@/marketing/photos/desk.jpg";
import handshake from "@/marketing/photos/handshake.jpg";
import team from "@/marketing/photos/team.jpg";

// Copy from docs/design/stickhire-design/site-spec.md, word for word.

export const metadata: Metadata = {
  title: "StickHire: How it works",
  description: "One loop that gets smarter: a short practical task, a clear review, an outcome check and what to trust.",
};

interface Step {
  colour: NoteColour;
  title: string;
  text: string;
  image: StaticImageData;
  alt: string;
  focus: string;
}

const STEPS: Step[] = [
  {
    colour: "yellow",
    title: "Send a private link",
    text: "The agency sends the candidate a link to a short practical task. There is no account to create and no software to install. The link is single-use and expires.",
    image: handshake,
    alt: "A recruiter greeting a candidate",
    focus: "30% center",
  },
  {
    colour: "sky",
    title: "Review how the work unfolded",
    text: "The recruiter sees more than the final answer: how the candidate approached the task, in a clear summary built for a busy agency. It is evidence to weigh, never a verdict.",
    image: desk,
    alt: "A person working through a task with a notebook and laptop",
    focus: "58% center",
  },
  {
    colour: "mint",
    title: "Record the outcome",
    text: "Weeks later the agency records a simple fact: did the hire last through the rebate window? That one answer is the most valuable data in recruitment, and it is rarely captured.",
    image: team,
    alt: "Colleagues talking around a table",
    focus: "center",
  },
  {
    colour: "navy",
    title: "Learn what to trust",
    text: "As outcomes build up, StickHire compares them with the earlier assessments, so each agency can see which signals really went with hires that lasted.",
    image: code,
    alt: "A laptop screen",
    focus: "center 30%",
  },
];

export default function HowItWorks() {
  return (
    <>
      <section className={`${styles.container} ${styles.innerHero}`}>
        <div className={styles.introText}>
          <SectionEyebrow>How it works</SectionEyebrow>
          <h1 className={`${styles.h1} ${styles.h1Inner}`}>
            One loop that gets <Highlight rotate={-3}>smarter.</Highlight>
          </h1>
          <p className={styles.innerLead}>
            Most assessment tools stop at the test. StickHire carries on to what matters: whether the person you placed was
            still in the job when the rebate window closed.
          </p>
        </div>
      </section>

      {/* Text and photo swap sides on each row; on narrow screens they stack in source order. */}
      {STEPS.map((step, i) => {
        const text = (
          <div className={styles.rowText} key="text">
            <span className={styles.rowNumber} aria-hidden>
              <Note colour={step.colour} rotate={-4} padding="0.14em 0.4em 0.2em 0.4em">
                {i + 1}
              </Note>
            </span>
            <h2 className={`${styles.h2Small} ${styles.rowHeading}`}>
              <span className="visually-hidden">Step {i + 1}: </span>
              {step.title}
            </h2>
            <p>{step.text}</p>
          </div>
        );
        const photo = (
          <div className={styles.rowPhoto} key="photo">
            <div className={styles.landscape}>
              <Image
                src={step.image}
                alt={step.alt}
                fill
                sizes="(max-width: 900px) 100vw, 560px"
                className={styles.cover}
                style={{ objectPosition: step.focus }}
              />
            </div>
          </div>
        );
        return (
          <section key={step.title} className={`${styles.container} ${styles.row}`}>
            {i % 2 === 0 ? [text, photo] : [photo, text]}
          </section>
        );
      })}

      <section className={`${styles.container} ${styles.section}`} aria-labelledby="cta-heading">
        <div className={styles.ctaYellow}>
          <div className={styles.ctaText}>
            <h2 id="cta-heading" className={styles.h2Small}>
              Want to shape it with us?
            </h2>
            <p className={styles.ctaYellowLead}>
              StickHire is in development. Agencies who talk to us now help decide what gets built.
            </p>
          </div>
          <Button href="/contact">Talk to us</Button>
        </div>
      </section>
    </>
  );
}
