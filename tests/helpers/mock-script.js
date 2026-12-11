/* A stand-in for the Google Apps Script web app (Code.gs) + the "ExamHub DB" sheet.
   It only knows the protocol the app speaks (see callScript/syncNow in js/app.js):
     POST {action:"ping", token}                -> {ok:true}
     POST {action:"sync", token, since, tables} -> {ok:true, serverTime, tables:{Sheet:{cols, rows}}}
   Rows are merged last-writer-wins on updatedAt; every write gets a server stamp, and a sync
   returns the rows stamped after `since`. Nothing here is the real Code.gs, and there is no real data. */
"use strict";

class MockScript {
  constructor({ token = "test-token", coerceNumbers = false } = {}) {
    this.token = token;
    this.coerceNumbers = coerceNumbers; // Google Sheets turns "1500000" into a number
    this.sheets = {};                   // name -> { cols: [], rows: Map(id -> {row, srv}) }
    this.clock = 0;
    this.requests = [];                 // every parsed request body, for assertions
    this.offline = false;
  }

  now() { this.clock = Math.max(Date.now(), this.clock + 1); return this.clock; }

  sheet(name) {
    if (!this.sheets[name]) this.sheets[name] = { cols: ["id"], rows: new Map() };
    return this.sheets[name];
  }

  // rows as a sheet would show them (for assertions)
  rows(name) { return [...(this.sheets[name]?.rows.values() || [])].map(x => ({ ...x.row })); }
  row(name, id) { const x = this.sheets[name]?.rows.get(id); return x ? { ...x.row } : undefined; }

  // put rows straight into the sheet, as if typed by hand / left from an old version of the app
  seed(name, rows) {
    const sh = this.sheet(name);
    for (const r of rows) {
      for (const c of Object.keys(r)) if (!sh.cols.includes(c)) sh.cols.push(c);
      sh.rows.set(String(r.id), { row: this.cell(r), srv: this.now() });
    }
  }

  cell(row) {
    if (!this.coerceNumbers) return { ...row };
    const out = {};
    for (const [k, v] of Object.entries(row)) out[k] = typeof v === "string" && /^\d+(\.\d+)?$/.test(v) ? Number(v) : v;
    return out;
  }

  handle(body) {
    this.requests.push(body);
    if (body.token !== this.token) return { ok: false, error: "unauthorized" };
    if (body.action === "ping") return { ok: true };
    if (body.action !== "sync") return { ok: false, error: "unknown action" };

    const since = Number(body.since) || 0;
    const stamp = this.now();
    for (const [name, t] of Object.entries(body.tables || {})) {
      const sh = this.sheet(name);
      for (const c of t.cols || []) if (!sh.cols.includes(c)) sh.cols.push(c);
      for (const r of t.rows || []) {
        const id = String(r.id || "");
        if (!id) continue;
        const cur = sh.rows.get(id);
        if (cur && String(cur.row.updatedAt || "") >= String(r.updatedAt || "")) continue; // older or same: ignore
        // a tombstone keeps the rest of the row, as clearing cells would lose history
        const row = r.deleted === "TRUE" && cur ? { ...cur.row, ...r } : { ...r };
        sh.rows.set(id, { row: this.cell(row), srv: stamp });
      }
    }
    const serverTime = this.now();
    const tables = {};
    for (const [name, sh] of Object.entries(this.sheets)) {
      tables[name] = { cols: [...sh.cols], rows: [...sh.rows.values()].filter(x => x.srv > since).map(x => ({ ...x.row })) };
    }
    return { ok: true, serverTime, tables };
  }
}

module.exports = { MockScript };
