import { comics, jobs, panels, promptStacks, projects, DEFAULT_ENDPOINT_SETTINGS, endpointSettingsSchema } from '@shared/schema';
import type { Comic, InsertComic, Job, InsertJob, Panel, InsertPanel, EndpointSettings, PromptStack, InsertPromptStack, Project, InsertProject } from '@shared/schema';
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import Database from "better-sqlite3";
import { eq, asc, desc, or, isNull, and, max } from "drizzle-orm";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

// Loading the native SQLite binding on older Node versions can terminate the
// process before JavaScript gets a chance to report the incompatible runtime.
if (Number(process.versions.napi || 0) < 10) {
  throw new Error("Panel Maker Studio needs Node-API 10. Use Node.js 22.14+, 24 or 26, or run 'nvm use' in the project folder.");
}
const sqlite = new Database("data.db");
sqlite.pragma("journal_mode = WAL");

export const db = drizzle(sqlite);

// Schema is managed by drizzle-kit migrations in ./migrations. To change the
// schema: edit shared/schema.ts, then run `npm run db:generate` to emit a new
// migration file, and the migrator below applies any pending ones on boot.
//
// Backwards-compat: earlier builds created these tables with raw CREATE TABLE
// statements and have no __drizzle_migrations ledger. If we detect that case
// (tables already exist but the ledger is missing), we stamp the baseline
// migration as applied so the migrator doesn't try to re-create existing
// tables and fail.
function runMigrations() {
  // Both `npm run dev` and `npm start` launch from the project root, so the
  // generated migrations live at <root>/migrations.
  const migrationsFolder = resolve(process.cwd(), "migrations");

  const hasLedger = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'")
    .get();
  const hasLegacyJobs = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='jobs'")
    .get();

  if (!hasLedger && hasLegacyJobs) {
    // Pre-migrations database. Stamp all migrations whose SQL would fail on
    // the existing schema (i.e. the tables/columns already exist) so that
    // migrate() skips them and only applies genuinely new migrations.
    sqlite.exec(
      "CREATE TABLE IF NOT EXISTS __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash text NOT NULL, created_at numeric)",
    );
    const journal = JSON.parse(
      readFileSync(resolve(migrationsFolder, "meta", "_journal.json"), "utf8"),
    ) as { entries: { tag: string; when: number }[] };
    // Determine which migrations are already effectively applied by checking
    // whether the tables/columns they would create already exist. We stamp
    // any migration whose SQL touches an already-present object so the
    // migrator doesn't try to re-run it.
    const existingTables = new Set<string>(
      (sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[])
        .map((r) => r.name),
    );
    // Collect existing columns per table for ALTER TABLE checks
    const existingColumns = new Map<string, Set<string>>();
    const tableNamesArr = Array.from(existingTables);
    for (const tableName of tableNamesArr) {
      const cols = sqlite
        .prepare(`PRAGMA table_info(${tableName})`)
        .all() as { name: string }[];
      existingColumns.set(tableName, new Set(cols.map((c) => c.name)));
    }

    for (const entry of journal.entries) {
      const sql = readFileSync(resolve(migrationsFolder, `${entry.tag}.sql`), "utf8");
      const hash = createHash("sha256").update(sql).digest("hex");
      const already = sqlite
        .prepare("SELECT id FROM __drizzle_migrations WHERE hash = ?")
        .get(hash);
      if (already) continue; // already stamped
      // Heuristic: if the SQL contains a CREATE TABLE for a table that
      // already exists, OR an ALTER TABLE ADD COLUMN for a column that
      // already exists, the migration was already applied. Stamp it.
      const createTableRe = /CREATE TABLE ["'`]?(\w+)["'`]?/gi;
      const alterAddColRe = /ALTER TABLE ["'`]?(\w+)["'`]? ADD COLUMN ["'`]?(\w+)["'`]?/gi;
      let wouldConflict = false;
      let ctMatch: RegExpExecArray | null;
      while ((ctMatch = createTableRe.exec(sql)) !== null) {
        if (existingTables.has(ctMatch[1])) { wouldConflict = true; break; }
      }
      if (!wouldConflict) {
        let acMatch: RegExpExecArray | null;
        while ((acMatch = alterAddColRe.exec(sql)) !== null) {
          const tableCols = existingColumns.get(acMatch[1]);
          if (tableCols && tableCols.has(acMatch[2])) { wouldConflict = true; break; }
        }
      }
      if (wouldConflict) {
        sqlite
          .prepare("INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)")
          .run(hash, entry.when);
      }
    }
  }

  migrate(db, { migrationsFolder });
}

runMigrations();

// Boot-time data adoption: ensure at least one comic exists, and adopt any
// orphaned panels/jobs (rows with NULL comic_id) into it. Idempotent.
async function adoptOrphanedData() {
  const existingComics = db.select().from(comics).orderBy(asc(comics.position)).all();
  let defaultComicId: number;

  if (existingComics.length === 0) {
    const now = Date.now();
    const created = db
      .insert(comics)
      .values({ name: "Comic 1", position: 0, snapshotJson: "{}", createdAt: now, updatedAt: now })
      .returning()
      .get();
    defaultComicId = created.id;
    console.log(`Created default comic "Comic 1" (id=${defaultComicId})`);
  } else {
    defaultComicId = existingComics[0].id;
  }

  // Adopt orphaned jobs (but NOT test jobs — they intentionally have null comicId)
  const orphanedJobsResult = sqlite
    .prepare("UPDATE jobs SET comic_id = ? WHERE comic_id IS NULL AND test_run_id IS NULL")
    .run(defaultComicId);
  if (orphanedJobsResult.changes > 0) {
    console.log(`Adopted ${orphanedJobsResult.changes} orphaned job(s) into comic ${defaultComicId}`);
  }

  // Adopt orphaned panels
  const orphanedPanelsResult = sqlite
    .prepare("UPDATE panels SET comic_id = ? WHERE comic_id IS NULL")
    .run(defaultComicId);
  if (orphanedPanelsResult.changes > 0) {
    console.log(`Adopted ${orphanedPanelsResult.changes} orphaned panel(s) into comic ${defaultComicId}`);
  }
}

// Run adoption synchronously at startup (better-sqlite3 is sync)
void adoptOrphanedData();

export interface IStorage {
  // Comics
  listComics(): Promise<Comic[]>;
  createComic(name: string): Promise<Comic>;
  getComic(id: number): Promise<Comic | undefined>;
  updateComic(id: number, patch: Partial<Pick<Comic, "name" | "snapshotJson" | "position" | "updatedAt">>): Promise<Comic | undefined>;
  deleteComic(id: number): Promise<void>;

  createJob(j: InsertJob): Promise<Job>;
  updateJob(id: number, patch: Partial<Job>): Promise<Job | undefined>;
  listJobs(comicId: number): Promise<Job[]>;
  listTestJobs(testRunId: number): Promise<Job[]>;
  getJob(id: number): Promise<Job | undefined>;
  resetStuckJobs(): Promise<number>;

  listPanels(comicId: number): Promise<Panel[]>;
  createPanel(p: InsertPanel): Promise<Panel>;
  updatePanel(id: number, patch: Partial<Panel>): Promise<Panel | undefined>;
  deletePanel(id: number): Promise<void>;
  reorderPanels(comicId: number, ids: number[]): Promise<Panel[]>;

  listPromptStacks(): Promise<PromptStack[]>;
  upsertPromptStack(stack: InsertPromptStack): Promise<PromptStack>;
  deletePromptStack(id: number): Promise<void>;

  listProjects(): Promise<Project[]>;
  upsertProject(project: InsertProject): Promise<Project>;
  deleteProject(id: number): Promise<void>;

  getEndpointSettings(): Promise<EndpointSettings>;
  updateEndpointSettings(settings: EndpointSettings): Promise<EndpointSettings>;
}

export class DatabaseStorage implements IStorage {
  // ---- Comics ----------------------------------------------------------------
  async listComics(): Promise<Comic[]> {
    return db.select().from(comics).orderBy(asc(comics.position)).all();
  }
  async createComic(name: string): Promise<Comic> {
    const now = Date.now();
    const result = db.select({ maxPos: max(comics.position) }).from(comics).get();
    const position = typeof result?.maxPos === "number" ? result.maxPos + 1 : 0;
    return db
      .insert(comics)
      .values({ name, position, snapshotJson: "{}", createdAt: now, updatedAt: now })
      .returning()
      .get();
  }
  async getComic(id: number): Promise<Comic | undefined> {
    return db.select().from(comics).where(eq(comics.id, id)).get();
  }
  async updateComic(id: number, patch: Partial<Pick<Comic, "name" | "snapshotJson" | "position" | "updatedAt">>): Promise<Comic | undefined> {
    return db.update(comics).set(patch).where(eq(comics.id, id)).returning().get();
  }
  async deleteComic(id: number): Promise<void> {
    // Cascade delete panels and jobs for this comic
    db.delete(panels).where(eq(panels.comicId, id)).run();
    db.delete(jobs).where(eq(jobs.comicId, id)).run();
    db.delete(comics).where(eq(comics.id, id)).run();
  }

  // ---- Jobs ------------------------------------------------------------------
  async createJob(j: InsertJob): Promise<Job> {
    return db.insert(jobs).values(j).returning().get();
  }
  async updateJob(id: number, patch: Partial<Job>): Promise<Job | undefined> {
    return db.update(jobs).set(patch).where(eq(jobs.id, id)).returning().get();
  }
  async listJobs(comicId: number): Promise<Job[]> {
    return db
      .select()
      .from(jobs)
      .where(and(eq(jobs.comicId, comicId), isNull(jobs.testRunId)))
      .orderBy(desc(jobs.createdAt))
      .limit(40)
      .all();
  }
  async listTestJobs(testRunId: number): Promise<Job[]> {
    return db
      .select()
      .from(jobs)
      .where(eq(jobs.testRunId, testRunId))
      .orderBy(asc(jobs.id))
      .all();
  }
  async getJob(id: number): Promise<Job | undefined> {
    return db.select().from(jobs).where(eq(jobs.id, id)).get();
  }
  // On boot, any job still marked 'queued' or 'running' was orphaned by a
  // server restart (jobs run in-process and don't survive a crash/restart).
  // Mark them as errored so the UI doesn't show a spinner forever.
  async resetStuckJobs(): Promise<number> {
    const stuck = db
      .select()
      .from(jobs)
      .where(or(eq(jobs.status, "queued"), eq(jobs.status, "running")))
      .all();
    for (const job of stuck) {
      db.update(jobs)
        .set({ status: "error", errorMessage: "Interrupted by a server restart. Re-queue to try again." })
        .where(eq(jobs.id, job.id))
        .run();
    }
    return stuck.length;
  }

  // ---- Panels ----------------------------------------------------------------
  async listPanels(comicId: number): Promise<Panel[]> {
    return db
      .select()
      .from(panels)
      .where(eq(panels.comicId, comicId))
      .orderBy(asc(panels.position))
      .all();
  }
  async createPanel(p: InsertPanel): Promise<Panel> {
    return db.insert(panels).values(p).returning().get();
  }
  async updatePanel(id: number, patch: Partial<Panel>): Promise<Panel | undefined> {
    return db.update(panels).set(patch).where(eq(panels.id, id)).returning().get();
  }
  async deletePanel(id: number): Promise<void> {
    db.delete(panels).where(eq(panels.id, id)).run();
  }
  async reorderPanels(comicId: number, ids: number[]): Promise<Panel[]> {
    ids.forEach((id, idx) => {
      db.update(panels).set({ position: idx }).where(eq(panels.id, id)).run();
    });
    return this.listPanels(comicId);
  }

  // ---- Prompt Stacks ---------------------------------------------------------
  async listPromptStacks(): Promise<PromptStack[]> {
    return db.select().from(promptStacks).orderBy(asc(promptStacks.name)).all();
  }
  async upsertPromptStack(stack: InsertPromptStack): Promise<PromptStack> {
    return db
      .insert(promptStacks)
      .values(stack)
      .onConflictDoUpdate({
        target: promptStacks.name,
        set: {
          sectionsJson: stack.sectionsJson,
          updatedAt: stack.updatedAt,
        },
      })
      .returning()
      .get();
  }
  async deletePromptStack(id: number): Promise<void> {
    db.delete(promptStacks).where(eq(promptStacks.id, id)).run();
  }

  // ---- Projects --------------------------------------------------------------
  async listProjects(): Promise<Project[]> {
    return db.select().from(projects).orderBy(desc(projects.updatedAt)).all();
  }
  async upsertProject(project: InsertProject): Promise<Project> {
    return db
      .insert(projects)
      .values(project)
      .onConflictDoUpdate({
        target: projects.name,
        set: {
          snapshotJson: project.snapshotJson,
          updatedAt: project.updatedAt,
        },
      })
      .returning()
      .get();
  }
  async deleteProject(id: number): Promise<void> {
    db.delete(projects).where(eq(projects.id, id)).run();
  }

  // ---- Endpoint Settings -----------------------------------------------------
  async getEndpointSettings(): Promise<EndpointSettings> {
    const row = sqlite
      .prepare("SELECT value FROM app_settings WHERE key = ?")
      .get("endpoints") as { value: string } | undefined;
    if (!row) return DEFAULT_ENDPOINT_SETTINGS;
    try {
      // Only expose supported settings, including when loading older databases.
      return endpointSettingsSchema.parse(JSON.parse(row.value));
    } catch {
      return DEFAULT_ENDPOINT_SETTINGS;
    }
  }

  async updateEndpointSettings(settings: EndpointSettings): Promise<EndpointSettings> {
    const next = endpointSettingsSchema.parse(settings);
    sqlite
      .prepare(`
        INSERT INTO app_settings (key, value)
        VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `)
      .run("endpoints", JSON.stringify(next));
    return next;
  }
}

export const storage = new DatabaseStorage();
