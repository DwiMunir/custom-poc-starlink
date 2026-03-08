import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Database } from "bun:sqlite";
import type { NormalizedCustomer, SyncMode } from "./customer-normalizer";

export type LocalCustomerListQuery = {
  page: number;
  pageSize: number;
  search?: string;
  status?: string;
  verified?: string;
  salesId?: string;
  billing?: string;
  isActive?: number;
  expiredDate?: string;
  expiredDateStart?: string;
  expiredDateEnd?: string;
  dueDays?: number;
};

type WhereClause = {
  sql: string;
  params: unknown[];
};

export class CustomerSqliteRepository {
  private readonly db: Database;
  private readonly upsertStmt;
  private readonly insertSyncRunStmt;

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL;");

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS customers (
        remote_id TEXT PRIMARY KEY,
        name TEXT,
        email TEXT,
        phone TEXT,
        status TEXT,
        billing TEXT,
        verified TEXT,
        sales_id TEXT,
        expired_date TEXT,
        is_active INTEGER NOT NULL DEFAULT 0,
        raw_json TEXT NOT NULL,
        synced_at TEXT NOT NULL
      );
    `);

    const existingColumns = this.db
      .query("PRAGMA table_info(customers);")
      .all() as Array<{ name: string }>;
    if (!existingColumns.some((column) => column.name === "expired_date")) {
      this.db.exec("ALTER TABLE customers ADD COLUMN expired_date TEXT;");
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sync_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sync_type TEXT NOT NULL,
        pages_synced INTEGER NOT NULL,
        fetched_count INTEGER NOT NULL,
        upserted_count INTEGER NOT NULL,
        synced_at TEXT NOT NULL
      );
    `);

    this.db.exec("CREATE INDEX IF NOT EXISTS idx_customers_status ON customers(status);");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_customers_sales_id ON customers(sales_id);");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_customers_is_active ON customers(is_active);");
    this.db.exec("CREATE INDEX IF NOT EXISTS idx_customers_expired_date ON customers(expired_date);");

    this.upsertStmt = this.db.query(`
      INSERT INTO customers (
        remote_id, name, email, phone, status, billing, verified, sales_id, expired_date, is_active, raw_json, synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(remote_id) DO UPDATE SET
        name = excluded.name,
        email = excluded.email,
        phone = excluded.phone,
        status = excluded.status,
        billing = excluded.billing,
        verified = excluded.verified,
        sales_id = excluded.sales_id,
        expired_date = excluded.expired_date,
        is_active = excluded.is_active,
        raw_json = excluded.raw_json,
        synced_at = excluded.synced_at;
    `);

    this.insertSyncRunStmt = this.db.query(`
      INSERT INTO sync_runs (sync_type, pages_synced, fetched_count, upserted_count, synced_at)
      VALUES (?, ?, ?, ?, ?);
    `);
  }

  upsertMany(rows: NormalizedCustomer[]): number {
    if (rows.length === 0) {
      return 0;
    }

    const transaction = this.db.transaction((items: NormalizedCustomer[]) => {
      for (const item of items) {
        this.upsertStmt.run(
          item.remoteId,
          item.name,
          item.email,
          item.phone,
          item.status,
          item.billing,
          item.verified,
          item.salesId,
          item.expiredDate,
          item.isActive,
          item.rawJson,
          item.syncedAt,
        );
      }
    });

    transaction(rows);
    return rows.length;
  }

  recordSyncRun(
    syncType: SyncMode,
    pagesSynced: number,
    fetchedCount: number,
    upsertedCount: number,
    syncedAt: string,
  ): void {
    this.insertSyncRunStmt.run(syncType, pagesSynced, fetchedCount, upsertedCount, syncedAt);
  }

  list(query: LocalCustomerListQuery) {
    const page = query.page > 0 ? query.page : 1;
    const pageSize = query.pageSize > 0 ? query.pageSize : 20;
    const offset = (page - 1) * pageSize;

    const where = this.buildWhere(query);
    const rows = this.db
      .query(
        `
          SELECT
            remote_id,
            name,
            email,
            phone,
            status,
            billing,
            verified,
            sales_id,
            expired_date,
            is_active,
            synced_at
          FROM customers
          ${where.sql}
          ORDER BY synced_at DESC, remote_id ASC
          LIMIT ? OFFSET ?;
        `,
      )
      .all(...where.params, pageSize, offset);

    const count = this.db
      .query(`SELECT COUNT(*) as total FROM customers ${where.sql};`)
      .get(...where.params) as { total: number } | undefined;

    return {
      page,
      pageSize,
      total: count?.total ?? 0,
      data: rows,
    };
  }

  getSyncStatus() {
    const totalCustomers = this.db
      .query("SELECT COUNT(*) as total FROM customers;")
      .get() as { total: number } | undefined;
    const totalActive = this.db
      .query("SELECT COUNT(*) as total FROM customers WHERE is_active = 1;")
      .get() as { total: number } | undefined;
    const lastSynced = this.db
      .query("SELECT MAX(synced_at) as value FROM customers;")
      .get() as { value: string | null } | undefined;
    const lastRuns = this.db
      .query(
        `
          SELECT sync_type, pages_synced, fetched_count, upserted_count, synced_at
          FROM sync_runs
          ORDER BY id DESC
          LIMIT 10;
        `,
      )
      .all() as Array<{
      sync_type: string;
      pages_synced: number;
      fetched_count: number;
      upserted_count: number;
      synced_at: string;
    }>;

    return {
      customers_total: totalCustomers?.total ?? 0,
      customers_active_total: totalActive?.total ?? 0,
      customers_last_synced_at: lastSynced?.value ?? null,
      recent_sync_runs: lastRuns,
    };
  }

  private buildWhere(query: LocalCustomerListQuery): WhereClause {
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (query.search && query.search.trim().length > 0) {
      const keyword = `%${query.search.trim()}%`;
      clauses.push("(remote_id LIKE ? OR name LIKE ? OR email LIKE ? OR phone LIKE ?)");
      params.push(keyword, keyword, keyword, keyword);
    }

    if (query.status && query.status.trim().length > 0) {
      clauses.push("status = ?");
      params.push(query.status.trim());
    }

    if (query.verified && query.verified.trim().length > 0) {
      clauses.push("verified = ?");
      params.push(query.verified.trim());
    }

    if (query.salesId && query.salesId.trim().length > 0) {
      clauses.push("sales_id = ?");
      params.push(query.salesId.trim());
    }

    if (query.billing && query.billing.trim().length > 0) {
      clauses.push("billing = ?");
      params.push(query.billing.trim());
    }

    if (query.isActive === 0 || query.isActive === 1) {
      clauses.push("is_active = ?");
      params.push(query.isActive);
    }

    if (query.expiredDateStart && query.expiredDateStart.trim().length > 0) {
      clauses.push("date(expired_date) >= date(?)");
      params.push(query.expiredDateStart.trim());
    }

    if (query.expiredDateEnd && query.expiredDateEnd.trim().length > 0) {
      clauses.push("date(expired_date) <= date(?)");
      params.push(query.expiredDateEnd.trim());
    }

    if (query.expiredDate && query.expiredDate.trim().length > 0) {
      clauses.push("date(expired_date) = date(?)");
      params.push(query.expiredDate.trim());
    }

    if (typeof query.dueDays === "number" && query.dueDays >= 0) {
      const today = new Date();
      const dueEnd = new Date(today);
      dueEnd.setDate(dueEnd.getDate() + query.dueDays);

      const todayIso = today.toISOString().slice(0, 10);
      const dueEndIso = dueEnd.toISOString().slice(0, 10);

      clauses.push("date(expired_date) >= date(?) AND date(expired_date) <= date(?)");
      params.push(todayIso, dueEndIso);
    }

    if (clauses.length === 0) {
      return { sql: "", params };
    }

    return {
      sql: `WHERE ${clauses.join(" AND ")}`,
      params,
    };
  }
}
