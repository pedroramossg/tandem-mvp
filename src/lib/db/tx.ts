import type { QueryResultRow } from "pg";

/**
 * Minimal PoolClient-compatible interface so transaction logic can be tested
 * cleanly with a mock client or backed by a real pg.PoolClient.
 */
export interface TransactionClient {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[]
  ): Promise<{ rows: R[] }>;
  release(err?: Error | boolean): void;
}

/**
 * Executes `fn` inside a database transaction (`BEGIN` -> `COMMIT`, or `ROLLBACK` on error)
 * and always releases the client back to the pool.
 */
export async function runInTransaction<T>(
  client: TransactionClient,
  fn: (tx: TransactionClient) => Promise<T>
): Promise<T> {
  let began = false;
  let releaseWithDestroy = false;
  try {
    await client.query("BEGIN");
    began = true;
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    if (!began) {
      releaseWithDestroy = true;
    } else {
      try {
        await client.query("ROLLBACK");
      } catch {
        // ROLLBACK failed — destroy the dirty/broken client instead of reusing it.
        releaseWithDestroy = true;
      }
    }
    throw error;
  } finally {
    client.release(releaseWithDestroy ? true : undefined);
  }
}
