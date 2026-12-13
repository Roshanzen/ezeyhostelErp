import fs from 'node:fs';
import { drizzle, type MySql2Database } from 'drizzle-orm/mysql2';
import mysql from 'mysql2/promise';
import * as schema from './schema.ts';

declare global {
  // eslint-disable-next-line no-var
  var _mysqlPool: mysql.Pool | undefined;
  // eslint-disable-next-line no-var
  var _mysqlDb: MySql2Database<typeof schema> | undefined;
}

export function buildMySqlSslConfig(): mysql.SslOptions | undefined {
  const sslEnabled = (process.env.SQL_SSL || '').toLowerCase() === 'true';
  if (!sslEnabled) {
    return undefined;
  }
  const caPath = process.env.SQL_SSL_CA_PATH?.trim();
  const rejectUnauthorized =
    (process.env.SQL_SSL_REJECT_UNAUTHORIZED || 'true').toLowerCase() !== 'false';
  return {
    ...(caPath ? { ca: fs.readFileSync(caPath, 'utf8') } : {}),
    rejectUnauthorized,
  };
}

export const createPool = () => {
  if (!global._mysqlPool) {
    const ssl = buildMySqlSslConfig();
    global._mysqlPool = mysql.createPool({
      host: process.env.SQL_HOST,
      port: Number(process.env.SQL_PORT) || 3306,
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB_NAME,
      waitForConnections: true,
      connectionLimit: Number(process.env.SQL_POOL_SIZE) || 10,
      maxIdle: Number(process.env.SQL_POOL_MAX_IDLE) || 5,
      idleTimeout: Number(process.env.SQL_POOL_IDLE_TIMEOUT_MS) || 180_000,
      connectTimeout: Number(process.env.SQL_CONNECT_TIMEOUT_MS) || 15_000,
      enableKeepAlive: true,
      keepAliveInitialDelay: 10_000,
      charset: 'utf8mb4',
      timezone: 'Z',
      decimalNumbers: false,
      supportBigNumbers: true,
      bigNumberStrings: true,
      allowPublicKeyRetrieval: !ssl,
      ...(ssl ? { ssl } : {}),
    });
  }
  return global._mysqlPool;
};

export const getDb = (): MySql2Database<typeof schema> => {
  if (!global._mysqlDb) {
    global._mysqlDb = drizzle(createPool(), { schema, mode: 'default' });
  }
  return global._mysqlDb;
};

// Lazy proxies ensure unit tests/modules importing db/pool do not allocate mysql2 timers unless queried
export const pool: mysql.Pool = new Proxy({} as mysql.Pool, {
  get(_target, prop) {
    const target = createPool() as unknown as Record<PropertyKey, unknown>;
    const value = Reflect.get(target, prop, target);
    return typeof value === 'function' ? value.bind(target) : value;
  },
});

export const db: MySql2Database<typeof schema> = new Proxy(
  {} as MySql2Database<typeof schema>,
  {
    get(_target, prop) {
      const target = getDb() as unknown as Record<PropertyKey, unknown>;
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }
);

export async function closePool(): Promise<void> {
  global._mysqlDb = undefined;
  if (global._mysqlPool) {
    await global._mysqlPool.end();
    global._mysqlPool = undefined;
  }
}
