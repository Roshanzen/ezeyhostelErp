import fs from 'node:fs';
import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';

dotenv.config();

const sqlHost = process.env.SQL_HOST;
const sqlDbName = process.env.SQL_DB_NAME;
const user = process.env.SQL_ADMIN_USER || process.env.SQL_USER;
const password = process.env.SQL_ADMIN_PASSWORD || process.env.SQL_PASSWORD;

if (!sqlHost) {
  throw new Error('SQL_HOST must be set in environment variables.');
}
if (!sqlDbName) {
  throw new Error('SQL_DB_NAME must be set in environment variables.');
}
if (!user) {
  throw new Error('SQL_ADMIN_USER or SQL_USER must be set in environment variables.');
}
if (!password) {
  throw new Error('SQL_ADMIN_PASSWORD or SQL_PASSWORD must be set in environment variables.');
}

const useSsl = (process.env.SQL_SSL || '').toLowerCase() === 'true';
const sslCaPath = process.env.SQL_SSL_CA_PATH?.trim();

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'mysql',
  dbCredentials: {
    host: sqlHost,
    port: Number(process.env.SQL_PORT) || 3306,
    user,
    password,
    database: sqlDbName,
    ...(useSsl
      ? {
          ssl: sslCaPath
            ? { ca: fs.readFileSync(sslCaPath, 'utf8'), rejectUnauthorized: true }
            : { rejectUnauthorized: true },
        }
      : { allowPublicKeyRetrieval: true }),
  },
  verbose: true,
});
