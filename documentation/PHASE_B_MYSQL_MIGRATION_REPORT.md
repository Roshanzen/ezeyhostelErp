# Phase B – PostgreSQL to Free MySQL Migration: Compatibility Report

**Status**: ✅ Codebase already MySQL-native — only infrastructure provisioning needed  
**Date**: 2026-12-09  
**Drizzle ORM**: v0.45.4 (mysql2 dialect)  
**Migration Script**: `scripts/migrate-pg-to-mysql.ts` (one-time ETL only)

---

## 1. Current Architecture Audit

### 1.1 Database Layer (Verified MySQL-Native)
| Component | Package | Version | Notes |
|-----------|---------|---------|-------|
| ORM | `drizzle-orm` | 0.45.4 | `mysql2` dialect configured |
| Driver | `mysql2` | 3.26.4 | Promise-based pool, TLS support |
| Migrations | `drizzle-kit` | 0.31.11 | `dialect: 'mysql'` in config |
| Schema | `src/db/schema.ts` | 40 tables | `mysql-core` definitions only |
| ETL Script | `scripts/migrate-pg-to-mysql.ts` | — | Uses `pg` ONLY for source reads |

### 1.2 No Active PostgreSQL Dependencies
- **Runtime**: Zero PostgreSQL connections in production code
- **`pg` package**: Only imported in `scripts/dbScriptHelpers.ts` → `createSourcePgPoolFromEnv()`
- **Drizzle config**: `dialect: 'mysql'` (not `postgresql`)
- **Connection pool**: `mysql2/promise` with `allowPublicKeyRetrieval: true` for local dev

### 1.3 Migration SQL (Already Generated)
File: `drizzle/0000_loving_rattler.sql` — 856 lines, 40 `CREATE TABLE` + all FKs
- MySQL 8.0 compatible: `DATETIME(3)`, `CHAR(36)` UUIDs, `ENUM`, `JSON`, `DECIMAL(12,2)`
- `utf8mb4` charset, `InnoDB` implied
- No PostgreSQL-specific types (`SERIAL`, `TIMESTAMPTZ`, `UUID` type, `ARRAY`)

---

## 2. Free MySQL Hosting Options (Genuine Free Tiers)

| Provider | Free Tier Specs | Connections | Storage | TLS | Backups | Notes |
|----------|-----------------|-------------|---------|-----|---------|-------|
| **PlanetScale** ⭐ **RECOMMENDED** | 1 database, 5 GB, 1B rows read/mo, 10M rows written/mo | 1,000 | 5 GB | ✅ Enforced | ✅ Daily, point-in-time | MySQL-compatible (Vitess), branching, schema deployments, no `foreign_key_checks` by default |
| **Railway** | $5 credit/mo ≈ 1 small DB | Shared | ~1 GB | ✅ | ❌ Manual | Credit-based, simple UI, auto-sleep |
| **TiDB Cloud** | 1 cluster, 5 GB, 50 connections | 50 | 5 GB | ✅ | ✅ 7-day PITR | MySQL-compatible, HTAP, serverless |
| **Aiven** | 30-day trial only | 100 | 1 GB | ✅ | ✅ | Not permanently free |
| **Clever Cloud** | 20 MB (!) | 20 | 20 MB | ✅ | ❌ | Too small |
| **Local + Tunnel** | Unlimited | Your hardware | Your disk | ✅ | ✅ Manual | Cloudflare Tunnel / ngrok for external access |

### 2.1 PlanetScale Specifics (Critical for Ezeyhostel)
| Feature | Impact | Mitigation |
|---------|--------|------------|
| **No `FOREIGN KEY` enforcement** by default | FK constraints in migration are advisory | Enable `foreign_key_checks=1` in connection string or rely on app-level integrity (Drizzle enforces) |
| **No `TRIGGER` support** | Not used in schema | ✅ No triggers in migration |
| **No `stored_procedures`** | Not used | ✅ None in schema |
| **`AUTO_INCREMENT` vs UUID** | Schema uses `CHAR(36)` UUIDs | ✅ Compatible |
| **Branching** | Schema changes via deploy requests | ✅ CI/CD friendly |
| **Connection pooling** | Built-in (1000 conn limit) | ✅ Configure pool size ≤ 10 in app |

---

## 3. Connection Configuration for PlanetScale

### 3.1 Required `.env` Values
```env
# PlanetScale (replace with actual values from dashboard)
SQL_HOST=aws.connect.psdb.cloud
SQL_PORT=3306
SQL_DB_NAME=ezeyhostel
SQL_USER=<username>
SQL_PASSWORD=<password>
SQL_SSL=true
SQL_SSL_CA_PATH=  # PlanetScale uses public CA, no custom CA needed
SQL_POOL_SIZE=10
SQL_CONNECT_TIMEOUT_MS=15000
```

### 3.2 Drizzle Config Compatibility
Current `src/db/drizzle.config.ts` already supports this:
```typescript
const useSsl = (process.env.SQL_SSL || '').toLowerCase() === 'true';
// ...
dbCredentials: {
  host: sqlHost,
  port: Number(process.env.SQL_PORT) || 3306,
  user,
  password,
  database: sqlDbName,
  ...(useSsl
    ? { ssl: sslCaPath ? { ca: fs.readFileSync(sslCaPath, 'utf8'), rejectUnauthorized: true } : { rejectUnauthorized: true } }
    : { allowPublicKeyRetrieval: true }),  // Only for local dev without SSL
}
```

### 3.3 Connection String Format (PlanetScale)
```
mysql://<username>:<password>@aws.connect.psdb.cloud/<dbname>?sslaccept=strict
```

---

## 4. Migration Execution Plan

### 4.1 Pre-Migration Checklist
- [ ] PlanetScale account created, database `ezeyhostel` provisioned
- [ ] Connection credentials added to `.env`
- [ ] `SQL_SSL=true` set
- [ ] Local MySQL stopped (to avoid port conflicts)
- [ ] Backup of any local data (if exists)

### 4.2 Migration Commands
```bash
# 1. Verify connection
cd C:\Users\acer\Documents\Erp\ezeyhostelErp
npm run db:generate   # Should report "No schema changes" (schema matches)

# 2. Run migration (creates tables if not exist)
npm run db:migrate

# 3. Verify integrity
npm run db:verify     # Runs scripts/verify-mysql-integrity.ts

# 4. Start server
npm run dev
```

### 4.3 Post-Migration Verification
| Test | Expected Result |
|------|-----------------|
| `GET /api/v1/health` | `200 OK` + `"database": "connected"` |
| `GET /api/v1/auth/me` (with valid Firebase token) | `200 OK` + user profile |
| `npm run db:verify` | All tables exist, FKs valid, row counts match |

---

## 5. Compatibility Matrix: Current Schema → PlanetScale

| Schema Feature | MySQL 8.0 | PlanetScale | Status |
|----------------|-----------|-------------|--------|
| `CHAR(36)` UUID PK | ✅ | ✅ | OK |
| `ENUM` columns | ✅ | ✅ | OK |
| `JSON` columns | ✅ | ✅ | OK |
| `DECIMAL(12,2)` | ✅ | ✅ | OK |
| `DATETIME(3)` | ✅ | ✅ | OK |
| `FOREIGN KEY` constraints | ✅ | ⚠️ Advisory only | App-level enforced |
| `UNIQUE` indexes | ✅ | ✅ | OK |
| `ON DUPLICATE KEY UPDATE` | ✅ | ✅ | Used in helpers |
| `utf8mb4` charset | ✅ | ✅ | Default |
| `InnoDB` | ✅ | ✅ (Vitess) | OK |
| Connection pooling | ✅ | Built-in | Configure app pool ≤ 10 |

**No schema changes required** for PlanetScale compatibility.

---

## 6. Cost Analysis (Free Tier Limits vs Ezeyhostel Usage)

| Metric | PlanetScale Free | Ezeyhostel Estimate | Headroom |
|--------|------------------|---------------------|----------|
| Storage | 5 GB | ~50 MB (40 tables, minimal data) | 99% |
| Rows read/mo | 1B | ~10M (typical hostel ops) | 99% |
| Rows written/mo | 10M | ~100K | 99% |
| Connections | 1,000 | 10 (pool) × 2 (dev + prod) | 98% |
| Backups | Daily + PITR | ✅ Covered | — |

**Verdict**: PlanetScale free tier is **more than sufficient** for development and small production deployments.

---

## 7. Rollback Plan (If Needed)

Since migration is **additive only** (no destructive changes):
1. Keep local MySQL running on `localhost:3306`
2. Switch `.env` back to local credentials
3. Run `npm run dev` — zero downtime rollback

No data loss possible because:
- Migration uses `CREATE TABLE IF NOT EXISTS` semantics (via Drizzle)
- ETL script (`db:etl`) is separate, opt-in, and uses transactions

---

## 8. Next Steps (Approval Required)

### Option A: PlanetScale (Recommended)
1. Create PlanetScale account → New database `ezeyhostel` → Get credentials
2. Update `.env` with PlanetScale credentials
3. Run `npm run db:migrate`
4. Verify health endpoint

### Option B: Local MySQL + Cloudflare Tunnel (Zero Cost, Full Control)
1. Ensure local MySQL 8 running on `127.0.0.1:3306`
2. Create database: `CREATE DATABASE ezeyhostel CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`
3. Create user: `CREATE USER 'ezeyhostel_user'@'%' IDENTIFIED BY 'strong_password'; GRANT ALL ON ezeyhostel.* TO 'ezeyhostel_user'@'%';`
4. Update `.env` with local credentials
5. Run `npm run db:migrate`
6. For external access: `cloudflared tunnel --url http://localhost:3001`

### Option C: TiDB Cloud (Alternative MySQL-Compatible)
1. Sign up → Create serverless cluster
2. Update `.env` with TiDB credentials
3. Run migration

---

## 9. Decision Request

**Please confirm**: Which option to proceed with?

- [ ] **PlanetScale** (easiest, managed, generous free tier)
- [ ] **Local MySQL + Tunnel** (zero cost, full control, requires local MySQL 8)
- [ ] **TiDB Cloud** (MySQL-compatible, HTAP, 5GB free)

Once confirmed, I'll:
1. Guide credential setup
2. Execute migration
3. Run full verification suite

**No destructive operations will be performed without explicit approval.**