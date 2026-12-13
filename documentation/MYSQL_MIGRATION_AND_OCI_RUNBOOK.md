# Ezeyhostel — PostgreSQL to MySQL 8.0+ Migration & Oracle Cloud HeatWave Runbook

> Applies to `ezeyhostelErp` using MySQL 8.0+ (InnoDB, `utf8mb4`, UTC `DATETIME(3)`).

---

## 1. Oracle Cloud Infrastructure (OCI) Always Free MySQL HeatWave Setup

1. **Provision Database System (OCI Console):**
   - Choose **Always Free** shape (`MySQL.Free` — 1 ECPU, 8 GB RAM, 50 GB DB storage + 50 GB automatic backup).
   - Enable **Automatic Backups** (point-in-time recovery + retention).
   - Deploy into a **Private Subnet** inside your VCN.
2. **Private Subnet Access (Bastion / SSH Tunnel):**
   - Spin up an Always Free Compute VM (`VM.Standard.A1.Flex` or `VM.Standard.E2.1.Micro`) in the **Public Subnet** of the same VCN, allowing Security List ingress on port `3306` strictly from the public subnet CIDR to the private MySQL subnet.
   - Open an encrypted SSH tunnel from the application host (or use OCI Bastion Service) if the Express backend runs outside the OCI VCN:
     ```powershell
     ssh -N -L 3306:<OCI_MYSQL_PRIVATE_IP>:3306 opc@<OCI_BASTION_PUBLIC_IP>
     ```
   - Best latency practice: Host the `ezeyhostelErp` Node.js container on an Always Free ARM VM inside the same VCN so backend->MySQL latency stays <1 ms inside private networking with TLS.
3. **Create Database & Dedicated Least-Privilege User (via `mysql` TLS shell):**
   ```sql
   CREATE DATABASE ezeyhostel CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
   CREATE USER 'ezeyhostel_user'@'%' IDENTIFIED BY '<STRONG_RANDOM_PASSWORD>' REQUIRE SSL;
   GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES, DROP ON ezeyhostel.* TO 'ezeyhostel_user'@'%';
   FLUSH PRIVILEGES;
   ```

---

## 2. Environment Configuration (`ezeyhostelErp/.env`)

Never commit `.env` or `.env.mysql` (`ezeyhostelErp/.gitignore` excludes `.env*`, `backups/`, and `*.dump`).

```env
SQL_HOST=127.0.0.1          # or OCI VCN private IP / SSH tunnel host
SQL_PORT=3306
SQL_DB_NAME=ezeyhostel
SQL_USER=ezeyhostel_user
SQL_PASSWORD=<YOUR_MYSQL_PASSWORD>
SQL_SSL=true                # Enforces TLS on all MySQL pool & migration connections
SQL_SSL_CA_PATH=            # Optional path to OCI MySQL CA bundle
SQL_ADMIN_USER=ezeyhostel_user
SQL_ADMIN_PASSWORD=<YOUR_MYSQL_PASSWORD>
```

React (`EzeyhostelApp/src`) and Kotlin Multiplatform (`EzeyhostelApp/composeApp`) **never** connect directly to MySQL and hold zero database credentials; they communicate solely with `/api/v1` over Firebase ID Tokens.

---

## 3. Safe 10-Step Cutover Procedure

1. **Snapshot Source PostgreSQL 16 (Pre-Flight Backup):**
   Already captured locally in `ezeyhostelErp/backups/ezeyhostel_pg16_pre_mysql_migration.dump` + `ezeyhostel_pg16_schema.sql`. Re-run `pg_dump -Fc` if any writes happened since backup.
2. **Apply MySQL Schema Migrations (Versioned Drizzle SQL):**
   ```powershell
   Push-Location ezeyhostelErp
   .\node_modules\.bin\drizzle-kit.cmd migrate --config=src/db/drizzle.config.ts
   ```
3. **Run ETL Data Migration & Integrity Comparison:**
   Set `PG_SOURCE_*` + `SQL_*` in `.env` and execute:
   ```powershell
   .\node_modules\.bin\tsx.cmd scripts/migrate-pg-to-mysql.ts
   .\node_modules\.bin\tsx.cmd scripts/verify-mysql-integrity.ts
   ```
   Confirm `mismatchedTables: []`, `financialMismatches: []`, `ENGINE=INNODB`, and `utf8mb4`.
4. **Execute Full Regression & Concurrency Test Suites Against MySQL:**
   Run all `tests/phase1*.test.ts` through `tests/phase11*.test.ts`.
5. **Freeze Production Writes During Final Cutover:**
   Put previous PostgreSQL backend instance in maintenance / read-only mode, take final `pg_dump`, run `scripts/migrate-pg-to-mysql.ts` delta sync (`ON DUPLICATE KEY UPDATE`), and switch backend deployment to the MySQL build (`PORT=3001` / production HTTPS).
6. **Verify Smoke Probes & Schedule Backups:**
   Verify `GET /api/v1/health` returns `"database":"connected"`, run `npx.cmd tsx scripts/backup-mysql.ts` daily (plus OCI HeatWave automatic snapshots).

---

## 4. Rollback Procedure & Point of No Return

- **PostgreSQL 16 Retention:** Keep the PostgreSQL 16 `ezeyhostel` database instance and `.dump` intact (read-only/frozen) until post-cutover sign-off.
- **Immediate Rollback (Before New MySQL Writes Accepted):** Revert backend container/checkout to pre-migration PostgreSQL commit + `.env` pointing to PostgreSQL `5432`. Zero data loss.
- **Point of No Return (After Production Writes Occur on MySQL):** Once live invoices, payments, bank proof approvals, or bed allocations are committed into MySQL after cutover, switching blindly back to PostgreSQL would discard post-cutover ledger transactions. Rollback after that threshold **requires** exporting post-cutover MySQL rows via `mysqldump` and reconciling `invoices`, `payments`, `bed_allocations`, and `audit_logs` before re-enabling PostgreSQL.
