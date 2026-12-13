import 'dotenv/config';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { ensureBackupsDir } from './dbScriptHelpers.ts';

const execFileAsync = promisify(execFile);

async function main() {
  const host = process.env.SQL_HOST || 'localhost';
  const port = String(process.env.SQL_PORT || 3306);
  const database = process.env.SQL_DB_NAME || 'ezeyhostel';
  const user = process.env.SQL_USER;
  const password = process.env.SQL_PASSWORD;
  const useSsl = (process.env.SQL_SSL || '').toLowerCase() === 'true';
  const caPath = process.env.SQL_SSL_CA_PATH?.trim();

  if (!user || !password) {
    throw new Error('SQL_USER and SQL_PASSWORD must be configured to create MySQL backup.');
  }

  const backupsDir = await ensureBackupsDir();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dumpFile = path.join(backupsDir, `${database}_mysql8_${stamp}.sql`);

  const args = [
    `--host=${host}`,
    `--port=${port}`,
    `--user=${user}`,
    '--single-transaction',
    '--quick',
    '--hex-blob',
    '--default-character-set=utf8mb4',
    '--set-gtid-purged=OFF',
    useSsl ? '--ssl-mode=REQUIRED' : '--ssl-mode=PREFERRED',
    ...(useSsl && caPath ? [`--ssl-ca=${caPath}`] : []),
    `--result-file=${dumpFile}`,
    database,
  ];

  const mysqldumpBin =
    process.platform === 'win32'
      ? 'C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysqldump.exe'
      : 'mysqldump';

  await execFileAsync(mysqldumpBin, args, {
    env: { ...process.env, MYSQL_PWD: password },
    maxBuffer: 1024 * 1024 * 50,
  });

  const stat = await fs.stat(dumpFile);

  // Enforce retention policy (keep latest N backups, default 30)
  const retainCount = Math.max(3, Number(process.env.BACKUP_RETENTION_COUNT) || 30);
  const files = (await fs.readdir(backupsDir))
    .filter((f) => f.startsWith(`${database}_mysql8_`) && f.endsWith('.sql'))
    .sort()
    .reverse();

  for (const stale of files.slice(retainCount)) {
    await fs.unlink(path.join(backupsDir, stale));
  }

  console.log(
    JSON.stringify({
      status: 'BACKUP_CREATED',
      file: dumpFile,
      sizeBytes: stat.size,
      retainedCount: Math.min(files.length, retainCount),
    })
  );
}

main().catch((err) => {
  console.error('MySQL backup failed:', err);
  process.exit(1);
});
