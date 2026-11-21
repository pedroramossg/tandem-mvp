import fs from "node:fs";
import path from "node:path";
import { closePool, query, withTransaction } from "./pool";

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

/**
 * Applies all pending `.sql` migrations from `sql/` in lexical order inside transactions.
 */
export async function runMigrations(
  migrationsDir: string = path.resolve(process.cwd(), "sql")
): Promise<MigrationResult> {
  await query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const existingResult = await query<{ id: string }>(
    `SELECT id FROM schema_migrations ORDER BY id ASC;`
  );
  const appliedSet = new Set(existingResult.rows.map((row) => row.id));

  const files = fs
    .readdirSync(migrationsDir)
    .filter((file) => file.endsWith(".sql"))
    .sort();

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const file of files) {
    if (appliedSet.has(file)) {
      skipped.push(file);
      continue;
    }

    const sqlText = fs.readFileSync(path.join(migrationsDir, file), "utf8");
    await withTransaction(async (client) => {
      await client.query(sqlText);
      await client.query(
        `INSERT INTO schema_migrations (id) VALUES ($1);`,
        [file]
      );
    });

    applied.push(file);
  }

  return { applied, skipped };
}

const isCliEntry =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === "string" &&
  /migrate\.(ts|js|mjs|cjs)$/.test(process.argv[1]);

if (isCliEntry) {
  runMigrations()
    .then(async ({ applied, skipped }) => {
      console.log(
        `Migrations complete. Applied: ${applied.length} (${applied.join(", ") || "none"}), Skipped: ${skipped.length}`
      );
      await closePool();
    })
    .catch(async (error: unknown) => {
      console.error("Migration failed:", error);
      await closePool();
      process.exit(1);
    });
}
