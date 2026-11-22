// D1-compatible database for Node: prepare().bind().first()/all()/run()/raw(), batch(), exec().
// Backend: node:sqlite (Node >= 22.5) when available, else the in-memory MiniDB (tests / demos).
import { readFileSync } from 'node:fs';
import { MiniDB } from './minisql.mjs';

const normParams = (ps) => ps.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));

class SqliteBackend {
  constructor(DatabaseSync, file) {
    this.db = new DatabaseSync(file);
    this.kind = 'node:sqlite';
    try { this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;'); } catch { /* memory db */ }
  }
  exec(sql) { this.db.exec(sql); }
  run(sql, params) {
    const st = this.db.prepare(sql);
    if (/^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql) || /\bRETURNING\b/i.test(sql)) {
      return { rows: st.all(...params), changes: 0, lastRowId: 0 };
    }
    const r = st.run(...params);
    return { rows: [], changes: Number(r.changes), lastRowId: Number(r.lastInsertRowid) };
  }
  begin() { this.db.exec('BEGIN'); }
  commit() { this.db.exec('COMMIT'); }
  rollback() { this.db.exec('ROLLBACK'); }
}

class MemoryBackend {
  constructor() { this.db = new MiniDB(); this.kind = 'memory'; }
  exec(sql) { this.db.exec(sql); }
  run(sql, params) { return this.db.run(sql, params); }
  begin() { this.snap = this.db.snapshot(); }
  commit() { this.snap = null; }
  rollback() { if (this.snap) this.db.restore(this.snap); this.snap = null; }
}

class Statement {
  constructor(d1, sql, params = []) { this.d1 = d1; this.sql = sql; this.params = params; }
  bind(...params) { return new Statement(this.d1, this.sql, normParams(params)); }
  _exec() {
    const t0 = Date.now();
    const r = this.d1.backend.run(this.sql, this.params);
    r.meta = { duration: Date.now() - t0, changes: r.changes, last_row_id: r.lastRowId, rows_read: r.rows.length, rows_written: r.changes, changed_db: r.changes > 0 };
    return r;
  }
  async first(col) {
    const r = this._exec();
    const row = r.rows[0];
    if (!row) return null;
    return col === undefined ? { ...row } : row[col] === undefined ? null : row[col];
  }
  async all() { const r = this._exec(); return { results: r.rows.map((x) => ({ ...x })), success: true, meta: r.meta }; }
  async run() { const r = this._exec(); return { results: [], success: true, meta: r.meta }; }
  async raw() { const r = this._exec(); return r.rows.map((x) => Object.values(x)); }
}

export class D1Shim {
  constructor(backend) { this.backend = backend; }
  get kind() { return this.backend.kind; }
  prepare(sql) { return new Statement(this, sql); }
  async exec(sql) { this.backend.exec(sql); return { count: 1, duration: 0 }; }
  async batch(statements) {
    this.backend.begin();
    try {
      const out = [];
      for (const s of statements) {
        const r = s._exec();
        out.push({ results: r.rows, success: true, meta: r.meta });
      }
      this.backend.commit();
      return out;
    } catch (e) {
      this.backend.rollback();
      throw e;
    }
  }
}

/**
 * openDatabase({ file, schemaPath, forceMemory })
 * file: path for node:sqlite (default ':memory:'); env PEEROVA_DB=memory forces the fallback engine.
 */
export async function openDatabase({ file = ':memory:', schemaPath, forceMemory = process.env.PEEROVA_DB === 'memory' } = {}) {
  let backend = null;
  if (!forceMemory) {
    const origEmit = process.emitWarning;
    try {
      process.emitWarning = (w, ...a) => (String(w).includes('SQLite') ? undefined : origEmit.call(process, w, ...a));
      const mod = await import('node:sqlite');
      backend = new SqliteBackend(mod.DatabaseSync, file);
    } catch { backend = null; } finally { process.emitWarning = origEmit; }
  }
  if (!backend) backend = new MemoryBackend();
  const d1 = new D1Shim(backend);
  if (schemaPath) await d1.exec(readFileSync(schemaPath, 'utf8'));
  return d1;
}
