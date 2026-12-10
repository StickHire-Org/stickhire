/** Pulls the sandbox images, pinned by digest. Usage: pnpm sandbox:pull */
import { pullImages } from "@/lib/sandbox/runner";

pullImages()
  .then(() => console.log("Sandbox images pulled"))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : "pull failed");
    process.exit(1);
  });
