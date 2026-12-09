import Image, { type StaticImageData } from "next/image";
import type { ReactNode } from "react";
import styles from "./PhotoPanel.module.css";

interface PhotoPanelProps {
  image: StaticImageData;
  alt: string;
  /** CSS object-position for the crop. */
  focus?: string;
  children: ReactNode;
}

/** A full-width rounded panel: a photo behind a navy gradient, with text on the left. */
export function PhotoPanel({ image, alt, focus = "center", children }: PhotoPanelProps) {
  return (
    <div className={styles.panel}>
      <Image src={image} alt={alt} fill sizes="(max-width: 1264px) 100vw, 1200px" className={styles.photo} style={{ objectPosition: focus }} />
      <div className={styles.shade} />
      <div className={styles.content}>{children}</div>
    </div>
  );
}
