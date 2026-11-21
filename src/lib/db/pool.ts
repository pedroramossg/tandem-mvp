import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";
import { runInTransaction } from "./tx";

const globalForDb = globalThis as unknown as {
  __tandemPgPool?: Pool;
};

function parsePoolMax(): number {
  const raw = process.env.DB_POOL_MAX;
  if (!raw) return 10;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return 10;
  }
  return parsed;
}

/**
 * Returns the singleton pg.Pool configured from `DATABASE_URL` and `DB_POOL_MAX`.
 */
export function getPool(): Pool {
  if (globalForDb.__tandemPgPool) {
    return globalForDb.__tandemPgPool;
  }

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL environment variable is not configured");
  }

  const pool = new Pool({
    connectionString,
    max: parsePoolMax(),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });

  pool.on("error", (err: Error & { code?: string }) => {
    console.error("[db:pool] unexpected idle client error", {
      message: err.message,
      code: err.code ?? "UNKNOWN",
    });
  });

  globalForDb.__tandemPgPool = pool;
  return pool;
}

/**
 * Executes a parameterized SQL query against the singleton connection pool.
 */
export async function query<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params: unknown[] = []
): Promise<QueryResult<T>> {
  return getPool().query<T>(sql, params);
}

/**
 * Acquires a pooled client and runs `fn` inside a `BEGIN`/`COMMIT`/`ROLLBACK` transaction.
 */
export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await getPool().connect();
  return runInTransaction(client, async (tx) => fn(tx as PoolClient));
}

/**
 * Gracefully drains and closes the singleton connection pool.
 */
export async function closePool(): Promise<void> {
  if (globalForDb.__tandemPgPool) {
    const pool = globalForDb.__tandemPgPool;
    globalForDb.__tandemPgPool = undefined;
    await pool.end();
  }
}
