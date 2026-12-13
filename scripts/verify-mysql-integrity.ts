import 'dotenv/config';
import assert from 'node:assert/strict';
import { closePool, pool } from '../src/db/index.ts';
import { ORDERED_MIGRATION_TABLES, moneyStringToCents } from './dbScriptHelpers.ts';

async function main() {
  const [versionRows] = await pool.query('SELECT VERSION() AS version');
  const mysqlVersion = String((versionRows as Array<{ version: string }>)[0]?.version ?? 'unknown');

  const [tableRows] = await pool.query(
    `SELECT TABLE_NAME, ENGINE, TABLE_COLLATION
     FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'`
  );
  const tableMap = new Map(
    (tableRows as Array<{ TABLE_NAME: string; ENGINE: string; TABLE_COLLATION: string }>).map(
      (r) => [r.TABLE_NAME, r]
    )
  );

  for (const expectedTable of ORDERED_MIGRATION_TABLES) {
    const info = tableMap.get(expectedTable);
    assert.ok(info, `Missing table ${expectedTable} in MySQL database.`);
    assert.equal(info.ENGINE.toUpperCase(), 'INNODB', `Table ${expectedTable} must use InnoDB.`);
    assert.ok(
      info.TABLE_COLLATION.toLowerCase().startsWith('utf8mb4_'),
      `Table ${expectedTable} must use UTF8MB4 collation (got ${info.TABLE_COLLATION}).`
    );
  }

  const [fkCountRows] = await pool.query(
    `SELECT COUNT(*) AS cnt
     FROM information_schema.TABLE_CONSTRAINTS
     WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_TYPE = 'FOREIGN KEY'`
  );
  const fkCount = Number((fkCountRows as Array<{ cnt: number | string }>)[0]?.cnt ?? 0);
  assert.ok(fkCount >= 165, `Expected ~170 foreign keys in MySQL schema, found ${fkCount}.`);

  const [sslRows] = await pool.query("SHOW SESSION STATUS LIKE 'Ssl_cipher'");
  const sslCipher = String((sslRows as Array<{ Value?: string }>)[0]?.Value ?? '');

  // Verify invoice financial equation invariant across all existing rows: base + adj - paid = balanceDue
  const [invRows] = await pool.query(
    `SELECT id, status, base_amount, adjustment_amount, total_amount, paid_amount, balance_due FROM invoices`
  );
  for (const inv of invRows as Array<Record<string, unknown>>) {
    if (inv.status === 'void') continue;
    const base = moneyStringToCents(inv.base_amount);
    const adj = moneyStringToCents(inv.adjustment_amount);
    const total = moneyStringToCents(inv.total_amount);
    const paid = moneyStringToCents(inv.paid_amount);
    const due = moneyStringToCents(inv.balance_due);
    assert.equal(total, base + adj, `Invoice ${inv.id} total mismatch`);
    assert.equal(due, total - paid, `Invoice ${inv.id} balance mismatch`);
  }

  const counts: Record<string, number> = {};
  for (const tbl of ORDERED_MIGRATION_TABLES) {
    const [cntRes] = await pool.query(`SELECT COUNT(*) AS cnt FROM \`${tbl}\``);
    counts[tbl] = Number((cntRes as Array<{ cnt: number | string }>)[0]?.cnt ?? 0);
  }

  console.log(
    JSON.stringify(
      {
        status: 'OK',
        mysqlVersion,
        tablesVerified: ORDERED_MIGRATION_TABLES.length,
        foreignKeysCount: fkCount,
        sslActiveCipher: sslCipher || 'none (local non-TLS)',
        tableRowCounts: counts,
      },
      null,
      2
    )
  );
}

main()
  .then(() => closePool())
  .catch(async (err) => {
    console.error('MySQL integrity verification failed:', err);
    await closePool();
    process.exit(1);
  });
