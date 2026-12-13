import fs from 'node:fs/promises';
import path from 'node:path';
import type mysql from 'mysql2/promise';
import { Pool as PgPool } from 'pg';

export const ORDERED_MIGRATION_TABLES = [
  'users',
  'organizations',
  'branches',
  'organization_memberships',
  'membership_branch_scopes',
  'secure_files',
  'notifications',
  'audit_logs',
  'accommodation_categories',
  'buildings',
  'floors',
  'rooms',
  'beds',
  'bed_allocations',
  'property_inventory_items',
  'admission_applications',
  'resident_profiles',
  'resident_guardian_links',
  'resident_lifecycle_events',
  'invoices',
  'invoice_adjustments',
  'payments',
  'expenses',
  'meal_schedules',
  'meal_menu_plans',
  'resident_dietary_preferences',
  'meal_opt_outs',
  'kitchen_stock_items',
  'kitchen_stock_movements',
  'resident_leave_requests',
  'attendance_records',
  'resident_movement_logs',
  'hostel_notices',
  'facility_maintenance_logs',
  'payment_proof_submissions',
  'facility_slots',
  'facility_reservations',
  'laundry_vendors',
  'laundry_orders',
  'sos_alerts',
] as const;

export type ManagedTableName = (typeof ORDERED_MIGRATION_TABLES)[number];

export interface FinancialAuditCheck {
  table: string;
  column: string;
}

export const FINANCIAL_AUDIT_CHECKS: FinancialAuditCheck[] = [
  { table: 'invoices', column: 'base_amount' },
  { table: 'invoices', column: 'adjustment_amount' },
  { table: 'invoices', column: 'total_amount' },
  { table: 'invoices', column: 'paid_amount' },
  { table: 'invoices', column: 'balance_due' },
  { table: 'invoice_adjustments', column: 'amount' },
  { table: 'invoice_adjustments', column: 'signed_delta' },
  { table: 'payments', column: 'amount' },
  { table: 'expenses', column: 'amount' },
  { table: 'payment_proof_submissions', column: 'amount' },
  { table: 'laundry_orders', column: 'total_amount' },
  { table: 'resident_profiles', column: 'security_deposit_held' },
];

export function createSourcePgPoolFromEnv(): PgPool {
  const host = process.env.PG_SOURCE_HOST || 'localhost';
  const port = Number(process.env.PG_SOURCE_PORT || 5432);
  const database = process.env.PG_SOURCE_DB_NAME || 'ezeyhostel';
  const user = process.env.PG_SOURCE_USER;
  const password = process.env.PG_SOURCE_PASSWORD;

  if (!user || !password) {
    throw new Error(
      'PG_SOURCE_USER and PG_SOURCE_PASSWORD must be set in environment variables to read from PostgreSQL.'
    );
  }

  return new PgPool({ host, port, database, user, password, max: 4, connectionTimeoutMillis: 15000 });
}

export function normalizeCellForMySql(value: unknown, dataType?: string): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value;
  if (dataType === 'json' && typeof value !== 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

export function moneyStringToCents(val: unknown): bigint {
  if (val === null || val === undefined) return 0n;
  const str = String(val).trim();
  if (!str) return 0n;
  const neg = str.startsWith('-');
  const clean = neg ? str.slice(1) : str;
  const [whole, frac = ''] = clean.split('.');
  const cents = BigInt(whole || '0') * 100n + BigInt(frac.padEnd(2, '0').slice(0, 2));
  return neg ? -cents : cents;
}

export async function sumCentsPg(pool: PgPool, table: string, column: string): Promise<bigint> {
  const res = await pool.query(`SELECT "${column}" AS v FROM "${table}"`);
  return res.rows.reduce((acc, r) => acc + moneyStringToCents(r.v), 0n);
}

export async function sumCentsMySql(
  conn: mysql.Pool | mysql.PoolConnection,
  table: string,
  column: string
): Promise<bigint> {
  const [rows] = await conn.query(`SELECT \`${column}\` AS v FROM \`${table}\``);
  return (rows as Array<{ v: unknown }>).reduce((acc, r) => acc + moneyStringToCents(r.v), 0n);
}

export async function ensureBackupsDir(): Promise<string> {
  const dir = path.resolve(process.cwd(), 'backups');
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  return dir;
}
