import Database from "better-sqlite3";
import { promises as fs } from "node:fs";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureDirectoryWithReadme } from "../infrastructure/directory-readme.js";

const migrationsDirectory = fileURLToPath(new URL("./migrations", import.meta.url));

export class KernelDatabase {
  readonly connection: Database.Database;

  private constructor(
    readonly databasePath: string,
    connection: Database.Database,
  ) {
    this.connection = connection;
  }

  static async open(databasePath: string): Promise<KernelDatabase> {
    if (databasePath !== ":memory:") {
      await ensureDirectoryWithReadme(path.dirname(databasePath), {
        title: "DashBear 内核数据",
        purpose: "保存科研内核 SQLite 数据库和本机运行数据。",
      });
    }
    return new KernelDatabase(databasePath, new Database(databasePath));
  }

  initialize(): void {
    this.connection.pragma("journal_mode = WAL");
    this.connection.pragma("foreign_keys = ON");
    this.connection.pragma("busy_timeout = 5000");
    this.runMigrations();
  }

  immediate<T>(work: () => T): T {
    this.connection.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.connection.exec("COMMIT");
      return result;
    } catch (error) {
      this.connection.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    if (this.connection.open) this.connection.close();
  }

  private runMigrations(): void {
    this.connection.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL
      )
    `);
    const applied = new Set(
      this.connection.prepare("SELECT name FROM schema_migrations").all()
        .map(row => (row as { name: string }).name),
    );
    const files = readdirSync(migrationsDirectory)
      .filter(file => file.endsWith(".sql"))
      .sort();

    for (const name of files) {
      if (applied.has(name)) continue;
      const sql = readFileSync(path.join(migrationsDirectory, name), "utf8");
      this.immediate(() => {
        // 同机多个内核可能同时读到旧迁移清单，取得写锁后再确认，避免重复建表。
        if (this.connection.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(name)) return;
        this.connection.exec(sql);
        this.connection.prepare(
          "INSERT INTO schema_migrations(name, applied_at) VALUES (?, ?)",
        ).run(name, new Date().toISOString());
      });
    }
  }
}
