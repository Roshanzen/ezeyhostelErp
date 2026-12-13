import 'dotenv/config';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import mysql from 'mysql2/promise';
import { buildMySqlSslConfig } from '../src/db/index.ts';
import { ORDERED_MIGRATION_TABLES, ensureBackupsDir } from './dbScriptHelpers.ts';

const execFileAsync = promisify(execFile);

async function main() {
  const host = process.env.SQL_HOST || 'localhost';
  const port = Number(process.env.SQL_PORT) || 3306;
  const database = process.env.SQL_DB_NAME || 'ezeyhostel';
  const adminUser = process.env.SQL_ADMIN_USER || process.env.SQL_USER;
  const adminPassword = process.env.SQL_ADMIN_PASSWORD || process.env.SQL_PASSWORD;
  const useSsl = (process.env.SQL_SSL || '').toLowerCase() === 'true';
  const caPath = process.env.SQL_SSL_CA_PATH?.trim();

  if (!adminUser || !adminPassword) {
    throw new Error('SQL_ADMIN_USER / SQL_USER and password are required for restore verification.');
  }

  const backupsDir = await ensureBackupsDir();
  const dumps = (await fs.readdir(backupsDir))
    .filter((f) => f.startsWith(`${database}_mysql8_`) && f.endsWith('.sql'))
    .sort()
    .reverse();

  if (dumps.length === 0) {
    throw new Error('No MySQL backup .sql files found in backups/. Run scripts/backup-mysql.ts first.');
  }

  const latestDumpPath = path.join(backupsDir, dumps[0]);
  const verifyDb = `${database}_restore_verify_${Date.now().toString(36)}`;
  const ssl = buildMySqlSslConfig();
  const conn = await mysql.createConnection({
    host,
    port,
    user: adminUser,
    password: adminPassword,
    charset: 'utf8mb4',
    ...(ssl ? { ssl } : {}),
  });

  try {
    await conn.query(
      `CREATE DATABASE \`${verifyDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );

    const mysqlBin =
      process.platform === 'win32'
        ? 'C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe'
        : 'mysql';

    const dumpSql = await fs.readFile(latestDumpPath, 'utf8');
    await new Promise<void>((resolve, reject) => {
      const child = execFile(
        mysqlBin,
        [
          `--host=${host}`,
          `--port=${port}`,
          `--user=${adminUser}`,
          '--default-character-set=utf8mb4',
          useSsl ? '--ssl-mode=REQUIRED' : '--ssl-mode=PREFERRED',
          ...(useSsl && caPath ? [`--ssl-ca=${caPath}`] : []),
          verifyDb,
        ],
        {
          env: { ...process.env, MYSQL_PWD: adminPassword },
          maxBuffer: 1024 * 1024 * 50,
        },
        (err) => (err ? reject(err) : resolve())
      );
      child.stdin?.write(dumpSql);
      child.stdin?.end();
    });

    const [restoredTables] = await conn.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?`,
      [verifyDb]
    );
    const restoredSet = new Set(
      (restoredTables as Array<{ TABLE_NAME: string }>).map((r) => r.TABLE_NAME)
    );
    const missing = ORDERED_MIGRATION_TABLES.filter((t) => !restoredSet.has(t));
    if (missing.length > 0) {
      throw new Error(`Restored backup missing tables: ${missing.join(', ')}`);
    }

    console.log(
      JSON.stringify({
        status: 'RESTORE_VERIFIED',
        dumpTested: latestDumpPath,
        restoredTablesCount: restoredSet.size,
      })
    );
  } finally {
    await conn.query(`DROP DATABASE IF EXISTS \`${verifyDb}\``);
    await conn.end();
  }
}

main().catch((err) => {
  console.error('MySQL backup restore verification failed:', err);
  process.exit(1);
});
