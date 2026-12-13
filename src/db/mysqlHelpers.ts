import crypto from 'node:crypto';
import { and, eq, type SQL } from 'drizzle-orm';
import type { MySqlColumn, MySqlTableWithColumns } from 'drizzle-orm/mysql-core';
import type { db as DbInstance } from './index.ts';

type DbTransaction = Parameters<Parameters<typeof DbInstance.transaction>[0]>[0];
export type DbExecutor = typeof DbInstance | DbTransaction;

export type AnyIdTable = MySqlTableWithColumns<any> & {
  id: MySqlColumn<any>;
};

export interface AffectedResultHeader {
  affectedRows?: number;
}

/**
 * Return true when an error represents a unique/duplicate-key constraint violation
 * in MySQL (`ER_DUP_ENTRY` / errno 1062) or legacy PostgreSQL (`23505`).
 */
export function isDuplicateKeyError(error: unknown): boolean {
  const err = error as
    | { code?: string; errno?: number; cause?: { code?: string; errno?: number } }
    | null
    | undefined;
  const code = err?.code || err?.cause?.code;
  const errno = err?.errno ?? err?.cause?.errno;
  return code === 'ER_DUP_ENTRY' || errno === 1062 || code === '23505';
}

/**
 * Extract MySQL affectedRows from a Drizzle execute/update/insert result tuple.
 */
export function getAffectedRows(result: unknown): number {
  if (Array.isArray(result) && result[0] && typeof result[0] === 'object') {
    const header = result[0] as AffectedResultHeader;
    return Number(header.affectedRows ?? 0);
  }
  if (result && typeof result === 'object' && 'affectedRows' in result) {
    return Number((result as AffectedResultHeader).affectedRows ?? 0);
  }
  return 0;
}

/**
 * Insert a single row with a deterministic pre-assigned UUID and return the hydrated row.
 */
export async function insertOneAndFetch<TTable extends AnyIdTable>(
  executor: DbExecutor,
  table: TTable,
  values: TTable['$inferInsert']
): Promise<TTable['$inferSelect']> {
  const id = (values as { id?: string }).id ?? crypto.randomUUID();
  await executor.insert(table).values({ ...values, id });
  const [inserted] = await executor.select().from(table).where(eq(table.id, id)).limit(1);
  if (!inserted) {
    throw new Error(`Inserted row lookup failed for ${String(id)}.`);
  }
  return inserted as TTable['$inferSelect'];
}

/**
 * Atomically update a single row by primary key (with optional guard condition)
 * and return the refreshed row only if affectedRows > 0.
 */
export async function updateOneAndFetch<TTable extends AnyIdTable>(
  executor: DbExecutor,
  table: TTable,
  id: string,
  setValues: Partial<TTable['$inferInsert']>,
  guard?: SQL
): Promise<TTable['$inferSelect'] | null> {
  const condition = guard ? and(eq(table.id, id), guard) : eq(table.id, id);
  const res = await executor.update(table).set(setValues).where(condition);
  if (getAffectedRows(res) === 0) {
    return null;
  }
  const [updated] = await executor.select().from(table).where(eq(table.id, id)).limit(1);
  return (updated as TTable['$inferSelect'] | undefined) ?? null;
}

/**
 * Fetch the updated row matching an arbitrary WHERE clause after ensuring affectedRows > 0.
 */
export async function updateWhereAndFetch<TTable extends AnyIdTable>(
  executor: DbExecutor,
  table: TTable,
  whereClause: SQL,
  setValues: Partial<TTable['$inferInsert']>
): Promise<TTable['$inferSelect'][]> {
  const res = await executor.update(table).set(setValues).where(whereClause);
  if (getAffectedRows(res) === 0) {
    return [];
  }
  const rows = await executor.select().from(table).where(whereClause);
  return rows as TTable['$inferSelect'][];
}
