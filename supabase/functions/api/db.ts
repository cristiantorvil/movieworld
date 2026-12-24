import postgres from "npm:postgres@3.4.5";

export const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 4, idle_timeout: 20 });
export type Tx = postgres.TransactionSql;

// Los guardados pasan de a uno (como el LockService de Apps Script): dos dispositivos no se pisan.
export function write<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`set local lock_timeout = '15s'`;
    await tx`select pg_advisory_xact_lock(20261224)`;
    return await fn(tx);
  }) as Promise<T>;
}

export const str = (v: unknown) => String(v ?? "").trim();
