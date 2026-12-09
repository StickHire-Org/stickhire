import Link from "next/link";
import styles from "./Footer.module.css";
import { Logo } from "./Note";

export function Footer() {
  return (
    <footer className={styles.footer}>
      <div className={styles.inner}>
        <div className={styles.columns}>
          <div className={styles.brand}>
            <Logo size={44} rotate={-3} />
            <p className={styles.tagline}>
              Assessments that show how candidates really work, and a check on whether the hire stuck.
            </p>
          </div>
          <div className={styles.column}>
            <h2 className={styles.heading}>Product</h2>
            <ul>
              <li>
                <Link href="/how-it-works">How it works</Link>
              </li>
              <li>
                <Link href="/#faq">Questions</Link>
              </li>
            </ul>
          </div>
          <div className={styles.column}>
            <h2 className={styles.heading}>Get in touch</h2>
            <ul>
              <li>
                <Link href="/contact">Talk to us</Link>
              </li>
              <li>
                <a href="mailto:hello@stickhire.com">hello@stickhire.com</a>
              </li>
            </ul>
          </div>
          <div className={styles.column}>
            <h2 className={styles.heading}>Company</h2>
            <ul>
              <li>In development, UK</li>
            </ul>
          </div>
        </div>
        <div className={styles.bottom}>
          <p>StickHire is in development and is not yet available to the public. Photos from Unsplash.</p>
          {/* Plain text until the privacy notice exists. */}
          <p>Privacy notice: coming soon</p>
        </div>
      </div>
    </footer>
  );
}
