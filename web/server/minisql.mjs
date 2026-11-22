// Tiny in-memory SQL engine: just enough SQLite for web/src/app.js + schema.sql.
// Used as a fallback when node:sqlite is unavailable (Node < 22.5), mainly for tests.
// Supported: CREATE TABLE/INDEX, INSERT [OR IGNORE|OR REPLACE], SELECT (no JOIN/GROUP BY),
// UPDATE, DELETE, WHERE with AND/OR/NOT, = != <> < <= > >= LIKE IN IS [NOT] NULL, + - * / ||,
// aggregates COUNT/SUM/MIN/MAX/AVG, ORDER BY, LIMIT/OFFSET, ? parameters.

const KEYWORDS = new Set(['SELECT', 'FROM', 'WHERE', 'AND', 'OR', 'NOT', 'IN', 'IS', 'NULL', 'LIKE', 'ORDER', 'BY', 'ASC', 'DESC',
  'LIMIT', 'OFFSET', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'CREATE', 'TABLE', 'INDEX', 'IF', 'EXISTS',
  'PRIMARY', 'KEY', 'UNIQUE', 'DEFAULT', 'AS', 'DISTINCT', 'AUTOINCREMENT', 'ON', 'IGNORE', 'REPLACE', 'REFERENCES']);

function tokenize(sql) {
  const out = [];
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '-' && sql[i + 1] === '-') { while (i < sql.length && sql[i] !== '\n') i++; continue; }
    if (ch === "'") {
      let s = ''; i++;
      while (i < sql.length) {
        if (sql[i] === "'") { if (sql[i + 1] === "'") { s += "'"; i += 2; continue; } break; }
        s += sql[i++];
      }
      i++; out.push({ t: 'str', v: s }); continue;
    }
    if (/[0-9]/.test(ch)) { let s = ''; while (i < sql.length && /[0-9.]/.test(sql[i])) s += sql[i++]; out.push({ t: 'num', v: Number(s) }); continue; }
    if (/[A-Za-z_]/.test(ch)) {
      let s = ''; while (i < sql.length && /[A-Za-z0-9_]/.test(sql[i])) s += sql[i++];
      const up = s.toUpperCase();
      out.push(KEYWORDS.has(up) ? { t: 'kw', v: up } : { t: 'id', v: s.toLowerCase() }); continue;
    }
    if (ch === '"' || ch === '`') { const q = ch; let s = ''; i++; while (i < sql.length && sql[i] !== q) s += sql[i++]; i++; out.push({ t: 'id', v: s.toLowerCase() }); continue; }
    const two = sql.substr(i, 2);
    if (['!=', '<>', '<=', '>=', '||', '=='].includes(two)) { out.push({ t: 'op', v: two === '<>' ? '!=' : two === '==' ? '=' : two }); i += 2; continue; }
    if ('=<>+-*/(),;?.'.includes(ch)) { out.push({ t: ch === '?' ? 'param' : 'op', v: ch }); i++; continue; }
    throw new Error('minisql: unexpected char ' + ch);
  }
  return out;
}

class Parser {
  constructor(tokens) { this.t = tokens; this.i = 0; this.pi = 0; }
  peek(o = 0) { return this.t[this.i + o]; }
  next() { return this.t[this.i++]; }
  isKw(v, o = 0) { const x = this.peek(o); return x && x.t === 'kw' && x.v === v; }
  isOp(v, o = 0) { const x = this.peek(o); return x && x.t === 'op' && x.v === v; }
  acceptKw(v) { if (this.isKw(v)) { this.i++; return true; } return false; }
  acceptOp(v) { if (this.isOp(v)) { this.i++; return true; } return false; }
  expectKw(v) { if (!this.acceptKw(v)) throw new Error(`minisql: expected ${v} near ${JSON.stringify(this.peek())}`); }
  expectOp(v) { if (!this.acceptOp(v)) throw new Error(`minisql: expected '${v}' near ${JSON.stringify(this.peek())}`); }
  ident() { const x = this.next(); if (!x || (x.t !== 'id' && x.t !== 'kw')) throw new Error('minisql: expected identifier'); return x.v.toLowerCase(); }

  // ---- expressions
  expr() { return this.or(); }
  or() { let l = this.and(); while (this.acceptKw('OR')) l = { k: 'or', l, r: this.and() }; return l; }
  and() { let l = this.not(); while (this.acceptKw('AND')) l = { k: 'and', l, r: this.not() }; return l; }
  not() { if (this.acceptKw('NOT')) return { k: 'not', e: this.not() }; return this.cmp(); }
  cmp() {
    const l = this.add();
    const x = this.peek();
    if (x && x.t === 'op' && ['=', '!=', '<', '<=', '>', '>='].includes(x.v)) { this.i++; return { k: 'cmp', op: x.v, l, r: this.add() }; }
    let neg = false;
    if (this.isKw('NOT') && (this.isKw('IN', 1) || this.isKw('LIKE', 1))) { this.i++; neg = true; }
    if (this.acceptKw('LIKE')) return { k: 'like', l, r: this.add(), neg };
    if (this.acceptKw('IN')) {
      this.expectOp('(');
      const items = [];
      if (!this.isOp(')')) do items.push(this.expr()); while (this.acceptOp(','));
      this.expectOp(')');
      return { k: 'in', l, items, neg };
    }
    if (this.acceptKw('IS')) { const n = this.acceptKw('NOT'); this.expectKw('NULL'); return { k: 'isnull', e: l, neg: n }; }
    return l;
  }
  add() {
    let l = this.mul();
    for (;;) {
      const x = this.peek();
      if (x && x.t === 'op' && (x.v === '+' || x.v === '-' || x.v === '||')) { this.i++; l = { k: 'bin', op: x.v, l, r: this.mul() }; } else return l;
    }
  }
  mul() {
    let l = this.unary();
    for (;;) {
      const x = this.peek();
      if (x && x.t === 'op' && (x.v === '*' || x.v === '/')) { this.i++; l = { k: 'bin', op: x.v, l, r: this.unary() }; } else return l;
    }
  }
  unary() { if (this.acceptOp('-')) return { k: 'neg', e: this.unary() }; return this.primary(); }
  primary() {
    const x = this.next();
    if (!x) throw new Error('minisql: unexpected end');
    if (x.t === 'num') return { k: 'lit', v: x.v };
    if (x.t === 'str') return { k: 'lit', v: x.v };
    if (x.t === 'param') return { k: 'param', i: this.pi++ };
    if (x.t === 'kw' && x.v === 'NULL') return { k: 'lit', v: null };
    if (x.t === 'op' && x.v === '(') { const e = this.expr(); this.expectOp(')'); return e; }
    if (x.t === 'id' || x.t === 'kw') {
      const name = x.v.toLowerCase();
      if (this.acceptOp('(')) {
        const fn = name.toUpperCase();
        if (this.acceptOp('*')) { this.expectOp(')'); return { k: 'fn', fn, star: true, args: [] }; }
        const distinct = this.acceptKw('DISTINCT');
        const args = [];
        if (!this.isOp(')')) do args.push(this.expr()); while (this.acceptOp(','));
        this.expectOp(')');
        return { k: 'fn', fn, args, distinct };
      }
      if (this.acceptOp('.')) return { k: 'col', name: this.ident() };
      return { k: 'col', name };
    }
    throw new Error('minisql: unexpected token ' + JSON.stringify(x));
  }

  // ---- statements
  statement() {
    let st;
    if (this.acceptKw('SELECT')) st = this.select();
    else if (this.acceptKw('INSERT')) st = this.insert();
    else if (this.acceptKw('UPDATE')) st = this.update();
    else if (this.acceptKw('DELETE')) st = this.del();
    else if (this.acceptKw('CREATE')) st = this.create();
    else throw new Error('minisql: unsupported statement ' + JSON.stringify(this.peek()));
    this.acceptOp(';');
    return st;
  }
  select() {
    const cols = [];
    do {
      if (this.acceptOp('*')) { cols.push({ star: true }); continue; }
      const e = this.expr();
      let alias = null;
      if (this.acceptKw('AS')) alias = this.ident();
      else if (this.peek() && this.peek().t === 'id') alias = this.ident();
      cols.push({ e, alias });
    } while (this.acceptOp(','));
    let table = null;
    if (this.acceptKw('FROM')) table = this.ident();
    const st = { type: 'select', cols, table, where: null, order: [], limit: null, offset: null };
    if (this.acceptKw('WHERE')) st.where = this.expr();
    if (this.acceptKw('ORDER')) {
      this.expectKw('BY');
      do { const e = this.expr(); let desc = false; if (this.acceptKw('DESC')) desc = true; else this.acceptKw('ASC'); st.order.push({ e, desc }); } while (this.acceptOp(','));
    }
    if (this.acceptKw('LIMIT')) { st.limit = this.expr(); if (this.acceptKw('OFFSET')) st.offset = this.expr(); }
    return st;
  }
  insert() {
    let conflict = 'abort';
    if (this.acceptKw('OR')) { if (this.acceptKw('IGNORE')) conflict = 'ignore'; else { this.expectKw('REPLACE'); conflict = 'replace'; } }
    this.expectKw('INTO');
    const table = this.ident();
    this.expectOp('(');
    const cols = [];
    do cols.push(this.ident()); while (this.acceptOp(','));
    this.expectOp(')');
    this.expectKw('VALUES');
    this.expectOp('(');
    const vals = [];
    do vals.push(this.expr()); while (this.acceptOp(','));
    this.expectOp(')');
    return { type: 'insert', table, cols, vals, conflict };
  }
  update() {
    const table = this.ident();
    this.expectKw('SET');
    const sets = [];
    do { const c = this.ident(); this.expectOp('='); sets.push({ c, e: this.expr() }); } while (this.acceptOp(','));
    let where = null;
    if (this.acceptKw('WHERE')) where = this.expr();
    return { type: 'update', table, sets, where };
  }
  del() {
    this.expectKw('FROM');
    const table = this.ident();
    let where = null;
    if (this.acceptKw('WHERE')) where = this.expr();
    return { type: 'delete', table, where };
  }
  create() {
    if (this.acceptKw('INDEX') || (this.acceptKw('UNIQUE') && this.acceptKw('INDEX'))) { this.i = this.t.length; return { type: 'noop' }; }
    this.expectKw('TABLE');
    if (this.acceptKw('IF')) { this.expectKw('NOT'); this.expectKw('EXISTS'); }
    const name = this.ident();
    this.expectOp('(');
    const columns = [], uniques = [];
    let pk = null;
    for (;;) {
      if (this.isKw('UNIQUE') || this.isKw('PRIMARY')) {
        const isPk = this.acceptKw('PRIMARY');
        if (isPk) this.expectKw('KEY'); else this.expectKw('UNIQUE');
        this.expectOp('(');
        const cs = [];
        do cs.push(this.ident()); while (this.acceptOp(','));
        this.expectOp(')');
        if (isPk) pk = cs; else uniques.push(cs);
      } else {
        const col = { name: this.ident(), type: '', notNull: false, def: undefined, pk: false, auto: false, unique: false };
        while (!this.isOp(',') && !this.isOp(')')) {
          if (this.acceptKw('PRIMARY')) { this.expectKw('KEY'); col.pk = true; }
          else if (this.acceptKw('AUTOINCREMENT')) col.auto = true;
          else if (this.acceptKw('NOT')) { this.expectKw('NULL'); col.notNull = true; }
          else if (this.acceptKw('UNIQUE')) col.unique = true;
          else if (this.acceptKw('DEFAULT')) { const e = this.unary(); col.def = evalExpr(e, {}, []); }
          else if (this.acceptKw('REFERENCES')) { this.ident(); if (this.acceptOp('(')) { while (!this.acceptOp(')')) this.next(); } }
          else { const x = this.next(); if (x.t === 'id' && !col.type) col.type = x.v.toUpperCase(); else if (x.t === 'op' && x.v === '(') { while (!this.acceptOp(')')) this.next(); } }
        }
        columns.push(col);
      }
      if (this.acceptOp(',')) continue;
      this.expectOp(')');
      break;
    }
    return { type: 'create', name, columns, uniques, pk };
  }
}

function splitStatements(sql) {
  const parts = [];
  let cur = '', inStr = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (!inStr && ch === '-' && sql[i + 1] === '-') { while (i < sql.length && sql[i] !== '\n') i++; cur += '\n'; continue; }
    if (ch === "'") inStr = !inStr;
    if (ch === ';' && !inStr) { if (cur.trim()) parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

const AGG = new Set(['COUNT', 'SUM', 'MIN', 'MAX', 'AVG', 'TOTAL']);
function hasAgg(e) {
  if (!e || typeof e !== 'object') return false;
  if (e.k === 'fn' && AGG.has(e.fn) && (e.star || e.args.length === 1)) return true;
  return ['l', 'r', 'e'].some((k) => hasAgg(e[k])) || (e.items || []).some(hasAgg) || (e.args || []).some(hasAgg);
}

function cmpVals(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'number') return -1; // SQLite: numbers sort before text
  if (typeof b === 'number') return 1;
  a = String(a); b = String(b);
  return a < b ? -1 : a > b ? 1 : 0;
}

function likeRe(p) {
  return new RegExp('^' + String(p).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.') + '$', 'is');
}

function evalExpr(e, row, params, group) {
  switch (e.k) {
    case 'lit': return e.v;
    case 'param': {
      if (e.i >= params.length) throw new Error('minisql: missing parameter ' + (e.i + 1));
      const v = params[e.i];
      return v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v;
    }
    case 'col': {
      if (!(e.name in row)) throw new Error('minisql: no such column ' + e.name);
      return row[e.name];
    }
    case 'neg': { const v = evalExpr(e.e, row, params, group); return v === null ? null : -v; }
    case 'not': { const v = evalExpr(e.e, row, params, group); return v === null ? null : v ? 0 : 1; }
    case 'and': { const l = evalExpr(e.l, row, params, group); if (l !== null && !l) return 0; const r = evalExpr(e.r, row, params, group); if (r !== null && !r) return 0; return l === null || r === null ? null : 1; }
    case 'or': { const l = evalExpr(e.l, row, params, group); if (l) return 1; const r = evalExpr(e.r, row, params, group); if (r) return 1; return l === null || r === null ? null : 0; }
    case 'isnull': { const v = evalExpr(e.e, row, params, group); return (v === null) !== e.neg ? 1 : 0; }
    case 'cmp': {
      const l = evalExpr(e.l, row, params, group), r = evalExpr(e.r, row, params, group);
      if (l === null || r === null) return null;
      const c = cmpVals(l, r);
      return ({ '=': c === 0, '!=': c !== 0, '<': c < 0, '<=': c <= 0, '>': c > 0, '>=': c >= 0 })[e.op] ? 1 : 0;
    }
    case 'like': {
      const l = evalExpr(e.l, row, params, group), r = evalExpr(e.r, row, params, group);
      if (l === null || r === null) return null;
      return likeRe(r).test(String(l)) !== e.neg ? 1 : 0;
    }
    case 'in': {
      const l = evalExpr(e.l, row, params, group);
      if (l === null) return null;
      const found = e.items.some((it) => { const v = evalExpr(it, row, params, group); return v !== null && cmpVals(l, v) === 0; });
      return found !== e.neg ? 1 : 0;
    }
    case 'bin': {
      const l = evalExpr(e.l, row, params, group), r = evalExpr(e.r, row, params, group);
      if (l === null || r === null) return null;
      if (e.op === '||') return String(l) + String(r);
      const a = Number(l), b = Number(r);
      if (e.op === '+') return a + b;
      if (e.op === '-') return a - b;
      if (e.op === '*') return a * b;
      if (e.op === '/') return b === 0 ? null : Number.isInteger(a) && Number.isInteger(b) ? Math.trunc(a / b) : a / b;
      break;
    }
    case 'fn': {
      if (AGG.has(e.fn) && (e.star || e.args.length === 1)) {
        if (!group) throw new Error('minisql: aggregate outside select');
        if (e.star) return group.length;
        let vals = group.map((r) => evalExpr(e.args[0], r, params)).filter((v) => v !== null);
        if (e.distinct) vals = [...new Set(vals)];
        if (e.fn === 'COUNT') return vals.length;
        if (e.fn === 'TOTAL') return vals.reduce((a, b) => a + Number(b), 0);
        if (!vals.length) return null;
        if (e.fn === 'SUM') return vals.reduce((a, b) => a + Number(b), 0);
        if (e.fn === 'AVG') return vals.reduce((a, b) => a + Number(b), 0) / vals.length;
        return vals.reduce((a, b) => ((e.fn === 'MIN' ? cmpVals(b, a) < 0 : cmpVals(b, a) > 0) ? b : a));
      }
      const args = e.args.map((a) => evalExpr(a, row, params, group));
      switch (e.fn) {
        case 'COALESCE': case 'IFNULL': return args.find((v) => v !== null) ?? null;
        case 'MAX': return args.some((v) => v === null) ? null : args.reduce((a, b) => (cmpVals(b, a) > 0 ? b : a));
        case 'MIN': return args.some((v) => v === null) ? null : args.reduce((a, b) => (cmpVals(b, a) < 0 ? b : a));
        case 'LOWER': return args[0] === null ? null : String(args[0]).toLowerCase();
        case 'UPPER': return args[0] === null ? null : String(args[0]).toUpperCase();
        case 'LENGTH': return args[0] === null ? null : String(args[0]).length;
        case 'ABS': return args[0] === null ? null : Math.abs(args[0]);
        default: throw new Error('minisql: unsupported function ' + e.fn);
      }
    }
  }
  throw new Error('minisql: bad expression ' + e.k);
}

const truthy = (v) => v !== null && v !== undefined && v !== 0 && v !== '' && v !== '0';

function exprName(e) {
  if (e.k === 'col') return e.name;
  if (e.k === 'fn') return `${e.fn}(${e.star ? '*' : e.args.map(exprName).join(', ')})`;
  if (e.k === 'lit') return String(e.v);
  return '?column?';
}

export class MiniDB {
  constructor() { this.tables = new Map(); this.cache = new Map(); }

  exec(sql) {
    for (const part of splitStatements(sql)) this.run(part, []);
  }

  parse(sql) {
    let st = this.cache.get(sql);
    if (!st) {
      const p = new Parser(tokenize(sql));
      st = p.statement();
      if (p.peek()) throw new Error('minisql: trailing tokens near ' + JSON.stringify(p.peek()));
      this.cache.set(sql, st);
    }
    return st;
  }

  table(name) {
    const t = this.tables.get(name);
    if (!t) throw new Error('minisql: no such table ' + name);
    return t;
  }

  /** returns { rows, changes, lastRowId } */
  run(sql, params = []) {
    const st = this.parse(sql);
    switch (st.type) {
      case 'noop': return { rows: [], changes: 0, lastRowId: 0 };
      case 'create': {
        if (!this.tables.has(st.name)) {
          const pkCols = st.pk || st.columns.filter((c) => c.pk).map((c) => c.name);
          const uniques = [...st.uniques];
          if (pkCols.length) uniques.unshift(pkCols);
          for (const c of st.columns) if (c.unique) uniques.push([c.name]);
          const rowidCol = st.columns.find((c) => c.pk && c.type === 'INTEGER');
          this.tables.set(st.name, { name: st.name, columns: st.columns, uniques, rowidCol: rowidCol ? rowidCol.name : null, rows: [], seq: 0 });
        }
        return { rows: [], changes: 0, lastRowId: 0 };
      }
      case 'insert': return this.insert(st, params);
      case 'select': return { rows: this.select(st, params), changes: 0, lastRowId: 0 };
      case 'update': return this.update(st, params);
      case 'delete': {
        const t = this.table(st.table);
        const before = t.rows.length;
        t.rows = t.rows.filter((r) => !(st.where ? truthy(evalExpr(st.where, r, params)) : true));
        return { rows: [], changes: before - t.rows.length, lastRowId: 0 };
      }
    }
    throw new Error('minisql: bad statement');
  }

  conflict(t, row, skip) {
    for (const cols of t.uniques) {
      if (cols.some((c) => row[c] === null || row[c] === undefined)) continue;
      const hit = t.rows.find((r) => r !== skip && cols.every((c) => cmpVals(r[c], row[c]) === 0));
      if (hit) return { hit, cols };
    }
    return null;
  }

  insert(st, params) {
    const t = this.table(st.table);
    const row = {};
    for (const c of t.columns) row[c.name] = c.def === undefined ? null : c.def;
    st.cols.forEach((c, i) => {
      if (!t.columns.some((x) => x.name === c)) throw new Error(`minisql: table ${t.name} has no column ${c}`);
      row[c] = evalExpr(st.vals[i], {}, params);
    });
    if (t.rowidCol && (row[t.rowidCol] === null || row[t.rowidCol] === undefined)) row[t.rowidCol] = t.seq + 1;
    for (const c of t.columns) if (c.notNull && row[c.name] === null) throw new Error(`NOT NULL constraint failed: ${t.name}.${c.name}`);
    const cf = this.conflict(t, row);
    if (cf) {
      if (st.conflict === 'ignore') return { rows: [], changes: 0, lastRowId: 0 };
      if (st.conflict === 'replace') t.rows = t.rows.filter((r) => r !== cf.hit);
      else throw new Error(`UNIQUE constraint failed: ${t.name}.${cf.cols.join(', ')}`);
    }
    if (t.rowidCol) t.seq = Math.max(t.seq, Number(row[t.rowidCol]));
    t.rows.push(row);
    return { rows: [], changes: 1, lastRowId: t.rowidCol ? row[t.rowidCol] : t.rows.length };
  }

  select(st, params) {
    let rows = st.table ? this.table(st.table).rows : [{}];
    if (st.where) rows = rows.filter((r) => truthy(evalExpr(st.where, r, params)));
    const agg = st.cols.some((c) => !c.star && hasAgg(c.e));
    let out;
    if (agg) {
      const o = {};
      for (const c of st.cols) o[c.alias || exprName(c.e)] = evalExpr(c.e, rows[0] || {}, params, rows);
      out = [o];
    } else {
      let src = rows;
      if (st.order.length) {
        src = [...rows].sort((a, b) => {
          for (const o of st.order) {
            const x = evalExpr(o.e, a, params), y = evalExpr(o.e, b, params);
            let c = x === null && y === null ? 0 : x === null ? -1 : y === null ? 1 : cmpVals(x, y);
            if (o.desc) c = -c;
            if (c) return c;
          }
          return 0;
        });
      }
      out = src.map((r) => {
        const o = {};
        for (const c of st.cols) {
          if (c.star) Object.assign(o, r);
          else o[c.alias || exprName(c.e)] = evalExpr(c.e, r, params);
        }
        return o;
      });
    }
    const off = st.offset ? Number(evalExpr(st.offset, {}, params)) : 0;
    if (st.limit) out = out.slice(off, off + Number(evalExpr(st.limit, {}, params)));
    else if (off) out = out.slice(off);
    return out;
  }

  update(st, params) {
    const t = this.table(st.table);
    let changes = 0;
    for (const r of t.rows) {
      if (st.where && !truthy(evalExpr(st.where, r, params))) continue;
      const next = { ...r };
      for (const s of st.sets) {
        if (!(s.c in r)) throw new Error('minisql: no such column ' + s.c);
        next[s.c] = evalExpr(s.e, r, params);
      }
      if (this.conflict(t, next, r)) throw new Error(`UNIQUE constraint failed: ${t.name}`);
      Object.assign(r, next);
      changes++;
    }
    return { rows: [], changes, lastRowId: 0 };
  }

  snapshot() {
    const s = new Map();
    for (const [k, t] of this.tables) s.set(k, { rows: t.rows.map((r) => ({ ...r })), seq: t.seq });
    return s;
  }
  restore(s) {
    for (const [k, v] of s) { const t = this.tables.get(k); if (t) { t.rows = v.rows; t.seq = v.seq; } }
  }
}
