import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Button } from "@/marketing/components/Button";
import { FaqList } from "@/marketing/components/FaqItem";
import { FloatingNote } from "@/marketing/components/FloatingNote";
import { Highlight, Note, type NoteColour } from "@/marketing/components/Note";
import { PhotoPanel } from "@/marketing/components/PhotoPanel";
import { SectionEyebrow } from "@/marketing/components/SectionEyebrow";
import { StepCard } from "@/marketing/components/StepCard";
import code from "@/marketing/photos/code.jpg";
import desk from "@/marketing/photos/desk.jpg";
import handshake from "@/marketing/photos/handshake.jpg";
import team from "@/marketing/photos/team.jpg";
import styles from "@/marketing/pages.module.css";

// All copy is from docs/design/stickhire-design/site-spec.md, word for word.
// The claims policy there applies: no statistics, customers, testimonials,
// prices or forms.

export const metadata: Metadata = {
  title: "StickHire: Hires that stick.",
  description:
    "Assessments that show how candidates really work, and a check on whether the hire stuck. In development for boutique UK tech recruitment agencies.",
};

const STEPS: { colour: NoteColour; title: string; text: string }[] = [
  {
    colour: "yellow",
    title: "Send a link",
    text: "The agency sends the candidate a private link to a short practical task. No account to create.",
  },
  {
    colour: "sky",
    title: "Review the work",
    text: "The recruiter sees how the work unfolded, not only the final answer, and decides what it tells them.",
  },
  {
    colour: "mint",
    title: "Record the outcome",
    text: "Later, the agency records whether the hire lasted through the rebate window.",
  },
  {
    colour: "navy",
    title: "Learn what to trust",
    text: "Outcomes are compared with earlier assessments, so the signals worth trusting become clearer.",
  },
];

const PRINCIPLES: { colour: NoteColour; text: string }[] = [
  { colour: "yellow", text: "Candidates open a private link. No account, and no email address stored." },
  { colour: "sky", text: "Raw activity data is kept for a limited time, then deleted." },
  { colour: "mint", text: "Each agency's data is kept separate from every other agency's." },
  { colour: "yellow", text: "The recruiter decides. StickHire shows evidence, not verdicts." },
];

const FAQ = [
  {
    question: "Can I use StickHire today?",
    answer:
      "Not yet. StickHire is in development. We are speaking to boutique UK tech recruitment agencies about how they assess candidates, and we would like to hear from you.",
  },
  {
    question: "Who is it for?",
    answer: "Small and specialist UK agencies that place software and technology candidates, where one bad placement is costly.",
  },
  {
    question: "Do candidates need an account?",
    answer:
      "That is not how we are designing it. A candidate opens a private link from the agency and completes the task.",
  },
  {
    question: "Does StickHire decide who to hire?",
    answer: "No. It shows how the work unfolded. The recruiter makes the call.",
  },
  {
    question: "How do I get in touch?",
    answer:
      "Email hello@stickhire.com, or use the Talk to us button. We would like to hear how you assess candidates today.",
  },
];

export default function Home() {
  return (
    <>
      {/* 1. Hero */}
      <section className={`${styles.container} ${styles.hero}`}>
        <div className={styles.heroText}>
          <SectionEyebrow>For boutique UK tech recruitment agencies</SectionEyebrow>
          <h1 className={styles.h1}>
            Hires that <Highlight rotate={-3}>stick.</Highlight>
          </h1>
          <p className={styles.lead}>
            StickHire shows how a candidate really works on a practical task, then checks whether the hire lasted, so every
            assessment becomes more trustworthy.
          </p>
          <div className={styles.actions}>
            <Button href="/contact">Talk to us</Button>
            <Link href="/how-it-works" className={styles.textLink}>
              See how it works
            </Link>
          </div>
          <p className={styles.small}>In development. Not yet open to the public.</p>
        </div>
        <div className={styles.heroPhoto}>
          <div className={styles.portrait}>
            <Image
              src={desk}
              alt="A recruiter taking notes at a laptop in an office with sticky notes on the wall"
              fill
              preload
              sizes="(max-width: 900px) 100vw, 560px"
              className={styles.cover}
              style={{ objectPosition: "58% center" }}
            />
          </div>
          <FloatingNote rotate={-5} size={30} padding="0.3em 0.5em 0.5em 0.45em" className={styles.noteLeft}>
            Did the hire
            <br />
            stick?
          </FloatingNote>
          <FloatingNote
            colour="sky"
            rotate={4}
            size={17}
            padding="0.5em 0.7em 0.8em 0.7em"
            delay={0.25}
            className={styles.noteRight}
          >
            <span className={styles.boldNote}>
              Review the work,
              <br />
              not just the answer
            </span>
          </FloatingNote>
        </div>
      </section>

      {/* 2 and 3. Photo panels */}
      <section className={`${styles.container} ${styles.panels} on-navy`} aria-label="What StickHire does">
        <PhotoPanel image={handshake} alt="A recruiter shaking hands with a candidate across an interview table" focus="40% center">
          <h2 className={styles.panelHeading}>
            See <Highlight rotate={-2}>how they work,</Highlight> not just what they hand in.
          </h2>
          <p className={styles.panelText}>
            Candidates complete a short practical task. You see how the work unfolded, so a polished answer is no longer the
            whole story.
          </p>
          <Link href="/how-it-works" className={styles.panelLink}>
            See how it works &rarr;
          </Link>
        </PhotoPanel>
        <PhotoPanel image={code} alt="A laptop screen showing a terminal window" focus="center 25%">
          <h2 className={styles.panelHeading}>
            Then find out if the hire <Highlight rotate={-3}>stuck.</Highlight>
          </h2>
          <p className={styles.panelText}>
            Record whether each placement lasted through the rebate window, and let those outcomes show which assessment
            signals are worth trusting.
          </p>
        </PhotoPanel>
      </section>

      {/* 4. Steps */}
      <section className={`${styles.container} ${styles.section}`} aria-labelledby="steps-heading">
        <SectionEyebrow>How it works</SectionEyebrow>
        <h2 id="steps-heading" className={styles.h2}>
          One loop, four steps.
        </h2>
        <ol className={styles.steps}>
          {STEPS.map((s, i) => (
            <li key={s.title}>
              <StepCard number={i + 1} colour={s.colour} title={s.title} text={s.text} href="/how-it-works" />
            </li>
          ))}
        </ol>
      </section>

      {/* 5. How we are building it */}
      <section className={`${styles.container} ${styles.section} ${styles.split}`} aria-labelledby="building-heading">
        <div className={styles.splitPhoto}>
          <div className={styles.landscape}>
            <Image
              src={team}
              alt="Three colleagues laughing around a table with laptops"
              fill
              sizes="(max-width: 900px) 100vw, 560px"
              className={styles.cover}
            />
          </div>
        </div>
        <div className={styles.splitText}>
          <SectionEyebrow>How we are building it</SectionEyebrow>
          <h2 id="building-heading" className={styles.h2Small}>
            Careful with people&apos;s data, by design.
          </h2>
          <ul className={styles.principles}>
            {PRINCIPLES.map((p) => (
              <li key={p.text}>
                <span className={styles.bullet} aria-hidden>
                  <Note colour={p.colour} peel={0.45} shadow={false} padding="0.3em 0.5em 0.4em 0.5em">
                    {" "}
                  </Note>
                </span>
                <span>{p.text}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* 6. FAQ */}
      <section id="faq" className={`${styles.container} ${styles.section} ${styles.faq}`} aria-labelledby="faq-heading">
        <div className={styles.faqIntro}>
          <SectionEyebrow>Questions</SectionEyebrow>
          <h2 id="faq-heading" className={styles.h2Small}>
            Straight answers.
          </h2>
        </div>
        <div className={styles.faqList}>
          <FaqList items={FAQ} />
        </div>
      </section>

      {/* 7. Call to action */}
      <section className={`${styles.container} ${styles.section}`} aria-labelledby="cta-heading">
        <div className={`${styles.cta} on-navy`}>
          <div className={styles.ctaText}>
            <h2 id="cta-heading" className={styles.h2}>
              Run a tech recruitment agency?
            </h2>
            <p className={styles.ctaLead}>
              We are still building and want to hear how you assess candidates today. A short conversation is all we ask.
            </p>
          </div>
          <Button href="/contact" variant="yellow">
            Talk to us
          </Button>
        </div>
      </section>
    </>
  );
}
