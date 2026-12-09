"use client";

import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { Button } from "./Button";
import styles from "./Header.module.css";
import { Logo } from "./Note";

const LINKS = [
  { href: "/how-it-works", label: "How it works" },
  { href: "/#faq", label: "Questions" },
  { href: "/contact", label: "Contact" },
];

export function Header() {
  const [open, setOpen] = useState(false);
  const menuId = useId();

  // Escape closes the menu on narrow screens.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <header className={`${styles.header} ${open ? styles.open : ""}`}>
      <Link href="/" aria-label="StickHire home" className={styles.home}>
        <Logo size={24} />
      </Link>
      <nav aria-label="Main" className={styles.nav}>
        {/* Shown only below about 720px wide. */}
        <button
          type="button"
          className={styles.menuButton}
          aria-expanded={open}
          aria-controls={menuId}
          onClick={() => setOpen(!open)}
        >
          {open ? "Close" : "Menu"}
        </button>
        <ul id={menuId} className={styles.links}>
          {LINKS.map((l) => (
            <li key={l.href}>
              <Link href={l.href} className={styles.link} onClick={() => setOpen(false)}>
                {l.label}
              </Link>
            </li>
          ))}
        </ul>
        <span className={styles.status}>In development</span>
        <Button href="/contact" size="small" className={styles.talk}>
          Talk to us
        </Button>
      </nav>
    </header>
  );
}
