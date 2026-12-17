import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const BUSY_TIMEOUT_MS = 5000;
const WAL_RETRY_MS = 10;
const SQLITE_BUSY = 5;

// Rows with a schema in @dcd/contracts are kept whole as JSON in `data`, beside the columns that identify them.
const SCHEMA = `
  BEGIN IMMEDIATE;
  CREATE TABLE IF NOT EXISTS shifts (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS commands (
    id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, payload TEXT NOT NULL, createdAt TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS findings (
    repo TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (repo, key)
  );
  CREATE TABLE IF NOT EXISTS surveys (
    repo TEXT NOT NULL, commitId TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (repo, commitId)
  );
  CREATE TABLE IF NOT EXISTS units (key TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS prs (
    repo TEXT NOT NULL, number INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (repo, number)
  );
  CREATE TABLE IF NOT EXISTS decisions (unitKey TEXT PRIMARY KEY, decision TEXT NOT NULL, decidedAt TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS suppressions (
    repo TEXT NOT NULL, findingKey TEXT NOT NULL, codeHash TEXT NOT NULL, PRIMARY KEY (repo, findingKey)
  );
  CREATE TABLE IF NOT EXISTS heartbeat (id INTEGER PRIMARY KEY CHECK (id = 1), at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS uses (
    shiftId TEXT NOT NULL, kind TEXT NOT NULL, total INTEGER NOT NULL, PRIMARY KEY (shiftId, kind)
  );
  CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, shiftId TEXT NOT NULL, data TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS events_by_shift ON events (shiftId, seq);
  CREATE INDEX IF NOT EXISTS events_by_kind ON events (json_extract(data, '$.kind'), seq);
  CREATE INDEX IF NOT EXISTS events_by_ref ON events (json_extract(data, '$.ref'), seq);
  CREATE TABLE IF NOT EXISTS heads (repo TEXT PRIMARY KEY, commitId TEXT NOT NULL, checkedAt TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS pushes (
    repo TEXT NOT NULL, branch TEXT NOT NULL, pushed TEXT, intended TEXT NOT NULL, PRIMARY KEY (repo, branch)
  );
  COMMIT;
`;

function isBusy(error: unknown): boolean {
  // The low byte is the primary code; the rest says which kind of SQLITE_BUSY it was.
  return error instanceof Error && "errcode" in error && (Number(error.errcode) & 0xff) === SQLITE_BUSY;
}

/** SQLite does not apply the busy timeout when several processes switch a new file to WAL at once, so wait here. */
function enableWal(db: DatabaseSync): void {
  const deadline = Date.now() + BUSY_TIMEOUT_MS;
  for (;;) {
    try {
      db.exec("PRAGMA journal_mode = WAL");
      return;
    } catch (error) {
      if (!isBusy(error) || Date.now() > deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAL_RETRY_MS);
    }
  }
}

/** Opens `dir/app.sqlite`, creating the folder, the file and the tables if they are missing. */
export function openDatabase(dir: string): DatabaseSync {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, "app.sqlite"), {
    timeout: BUSY_TIMEOUT_MS,
    enableForeignKeyConstraints: true,
  });
  enableWal(db);
  db.exec(SCHEMA);
  return db;
}
