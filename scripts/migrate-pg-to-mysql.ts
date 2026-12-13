import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { closePool, pool as mysqlPool } from '../src/db/index.ts';
import {
  FINANCIAL_AUDIT_CHECKS,
  ORDERED_MIGRATION_TABLES,
  createSourcePgPoolFromEnv,
  ensureBackupsDir,
  normalizeCellForMySql,
  sumCentsMySql,
  sumCentsPg,
} from './dbScriptHelpers.ts';

interface TableMigrationStats {
  table: string;
  sourceCount: number;
  destCountBefore: number;
  migratedOrVerifiedRows: number;
  destCountAfter: number;
  status: 'MATCH' | 'MISMATCH';
}

async function main() {
  const pgPool = createSourcePgPoolFromEnv();
  const mysqlConn = await mysqlPool.getConnection();
  const reportRows: TableMigrationStats[] = [];
  const financialComparisons: Array<{
    table: string;
    column: string;
    pgCents: string;
    mysqlCents: string;
    match: boolean;
  }> = [];

  try {
    const [colMetaRows] = await mysqlConn.query(
      `SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()`
    );
    const columnTypes = new Map<string, string>();
    for (const r of colMetaRows as Array<{
      TABLE_NAME: string;
      COLUMN_NAME: string;
      DATA_TYPE: string;
    }>) {
      columnTypes.set(`${r.TABLE_NAME}.${r.COLUMN_NAME}`, r.DATA_TYPE.toLowerCase());
    }

    await mysqlConn.beginTransaction();

    for (const table of ORDERED_MIGRATION_TABLES) {
      const pgCountRes = await pgPool.query(`SELECT count(*)::int AS cnt FROM "${table}"`);
      const sourceCount = Number(pgCountRes.rows[0]?.cnt ?? 0);

      const [myBeforeRows] = await mysqlConn.query(`SELECT COUNT(*) AS cnt FROM \`${table}\``);
      const destCountBefore = Number((myBeforeRows as Array<{ cnt: number | string }>)[0]?.cnt ?? 0);

      let copied = 0;
      if (sourceCount > 0) {
        const pgData = await pgPool.query(`SELECT * FROM "${table}"`);
        const cols = pgData.fields.map((f) => f.name);
        const colListSql = cols.map((c) => `\`${c}\``).join(', ');
        const placeholders = cols.map(() => '?').join(', ');
        const updateSetSql = cols
          .filter((c) => c !== 'id')
          .map((c) => `\`${c}\` = VALUES(\`${c}\`)`)
          .join(', ');

        const sqlStmt = updateSetSql
          ? `INSERT INTO \`${table}\` (${colListSql}) VALUES (${placeholders}) ON DUPLICATE KEY UPDATE ${updateSetSql}`
          : `INSERT IGNORE INTO \`${table}\` (${colListSql}) VALUES (${placeholders})`;

        for (const row of pgData.rows) {
          const params = cols.map((c) =>
            normalizeCellForMySql(row[c], columnTypes.get(`${table}.${c}`))
          );
          await mysqlConn.query(sqlStmt, params);
          copied += 1;
        }
      }

      const [myAfterRows] = await mysqlConn.query(`SELECT COUNT(*) AS cnt FROM \`${table}\``);
      const destCountAfter = Number((myAfterRows as Array<{ cnt: number | string }>)[0]?.cnt ?? 0);

      reportRows.push({
        table,
        sourceCount,
        destCountBefore,
        migratedOrVerifiedRows: copied,
        destCountAfter,
        status: sourceCount === destCountAfter ? 'MATCH' : 'MISMATCH',
      });
    }

    await mysqlConn.commit();

    // Financial BigInt cent totals verification
    for (const chk of FINANCIAL_AUDIT_CHECKS) {
      const pgCents = await sumCentsPg(pgPool, chk.table, chk.column);
      const myCents = await sumCentsMySql(mysqlConn, chk.table, chk.column);
      financialComparisons.push({
        table: chk.table,
        column: chk.column,
        pgCents: pgCents.toString(),
        mysqlCents: myCents.toString(),
        match: pgCents === myCents,
      });
    }

    const backupsDir = await ensureBackupsDir();
    const reportPath = path.join(backupsDir, 'migration_validation_report.json');
    const summary = {
      executedAt: new Date().toISOString(),
      tablesChecked: reportRows.length,
      mismatchedTables: reportRows.filter((r) => r.status !== 'MATCH').map((r) => r.table),
      financialMismatches: financialComparisons.filter((f) => !f.match),
      tables: reportRows,
      financialComparisons,
    };

    await fs.writeFile(reportPath, JSON.stringify(summary, null, 2), 'utf8');
    console.log(JSON.stringify(summary, null, 2));

    if (summary.mismatchedTables.length > 0 || summary.financialMismatches.length > 0) {
      process.exitCode = 1;
    }
  } catch (error) {
    try {
      await mysqlConn.rollback();
    } catch {
      // ignore rollback error
    }
    throw error;
  } finally {
    mysqlConn.release();
    await pgPool.end();
    await closePool();
  }
}

main().catch((err) => {
  console.error('PostgreSQL to MySQL ETL migration failed:', err);
  process.exit(1);
});
