import { defineConfig } from "drizzle-kit";

// Used only to generate SQL migration files from src/db/schema.ts.
// Applying migrations is done by scripts/migrate.ts.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
});
