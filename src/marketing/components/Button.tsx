import Link from "next/link";
import type { ReactNode } from "react";
import styles from "./Button.module.css";

interface ButtonProps {
  href: string;
  children: ReactNode;
  /** navy on light backgrounds; yellow on navy. */
  variant?: "navy" | "yellow";
  size?: "regular" | "small";
  className?: string;
}

/** A pill-shaped link styled as a button. The site has no forms, so every button is a link. */
export function Button({ href, children, variant = "navy", size = "regular", className: extra }: ButtonProps) {
  const className = [styles.button, styles[variant], styles[size], extra].filter(Boolean).join(" ");
  // mailto: and other non-page links use a plain anchor.
  if (!href.startsWith("/")) {
    return (
      <a href={href} className={className}>
        {children}
      </a>
    );
  }
  return (
    <Link href={href} className={className}>
      {children}
    </Link>
  );
}
