/* Boots the real app (index.html + js/*.js, unchanged) inside jsdom, as one "device".
   Each device gets its own IndexedDB (fake-indexeddb) and talks to a MockScript instead of Google. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM, VirtualConsole } = require("jsdom");
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");

const ROOT = path.join(__dirname, "..", "..");
const SCRIPTS = ["js/jalali.js", "js/datepick.js", "js/list.js", "js/scores.js", "js/contacts.js", "js/quickadd.js", "js/app.js"];
const SYNC_URL = "https://script.google.com/macros/s/TEST/exec";

const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function until(fn, what = "condition", timeout = 4000) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out waiting for " + what);
    await wait(10);
  }
}

// a device that already has sync set up (as after a reload) — the app boots straight into sync
async function presetSync(idb, server) {
  const db = await new Promise((res, rej) => {
    const r = idb.open("examhub-db", 1);
    r.onupgradeneeded = () => {
      for (const s of ["applicants", "teachers", "referrers", "examTypes"]) r.result.createObjectStore(s, { keyPath: "id" });
      r.result.createObjectStore("exams", { keyPath: "id" }).createIndex("applicantId", "applicantId");
      r.result.createObjectStore("meta", { keyPath: "key" });
    };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  await new Promise((res, rej) => {
    const t = db.transaction("meta", "readwrite");
    t.objectStore("meta").put({ key: "syncCfg", value: { url: SYNC_URL, token: server.token } });
    t.oncomplete = res; t.onerror = () => rej(t.error);
  });
  db.close();
}

async function boot({ server = null, idb = new IDBFactory(), confirmAnswer = true, syncOn = false } = {}) {
  if (syncOn) await presetSync(idb, server);
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push(e));
  vc.on("error", (...a) => errors.push(new Error(a.join(" "))));

  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8").replace(/<script\b[^>]*src=[^>]*><\/script>/g, "");
  const dom = new JSDOM(html, { url: "https://antic-mr.github.io/ExamHub/", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window;

  w.indexedDB = idb;
  w.IDBKeyRange = IDBKeyRange;
  w.addEventListener("error", (e) => errors.push(e.error || new Error(e.message)));
  w.addEventListener("unhandledrejection", (e) => errors.push(e.reason));
  w.confirm = () => (typeof dev.confirmAnswer === "function" ? dev.confirmAnswer() : dev.confirmAnswer);
  w.alert = () => {};
  w.Element.prototype.scrollIntoView = function () {}; // not in jsdom
  w.fetch = async (url, opts) => {
    if (!server || server.offline) throw new w.TypeError("Failed to fetch"); // what a browser throws offline
    const res = server.handle(JSON.parse(opts.body));
    const text = JSON.stringify(JSON.parse(JSON.stringify(res))); // round-trip like a real response
    return { ok: true, status: 200, text: async () => text };
  };

  const dev = {
    dom, window: w, document: w.document, idb, server, errors, confirmAnswer,
    $: (s) => w.document.querySelector(s),
    $$: (s) => [...w.document.querySelectorAll(s)],
    syncIcon: () => w.document.querySelector("#btnSync").textContent,
    toast: () => w.document.querySelector("#toast").textContent,
    close: () => w.close(),
  };

  for (const f of SCRIPTS) w.eval(fs.readFileSync(path.join(ROOT, f), "utf8") + `\n//# sourceURL=${f}`);
  // boot() ends by setting the sync button state, which writes an opacity
  await until(() => w.document.querySelector("#btnSync").style.opacity !== "", "app boot");
  await wait(20);
  return Object.assign(dev, helpers(dev));
}

function helpers(dev) {
  const { window: w } = dev;
  const click = (sel) => { const el = typeof sel === "string" ? dev.$(sel) : sel; if (!el) throw new Error("no element " + sel); el.click(); };
  const fill = (form, values) => {
    for (const [name, v] of Object.entries(values)) {
      const el = form.querySelector(`[name="${name}"]`);
      if (!el) throw new Error("no field " + name);
      el.value = v;
      el.dispatchEvent(new w.Event("input", { bubbles: true }));
      el.dispatchEvent(new w.Event("change", { bubbles: true }));
    }
  };
  // wait for a sync started by an action to finish (button leaves the 🔄 state)
  const afterSync = async (action) => {
    const n = dev.server ? dev.server.requests.length : 0;
    await action();
    await until(() => !dev.server || dev.server.requests.length > n || dev.syncIcon() === "⚠️", "sync request");
    await until(() => dev.syncIcon() !== "🔄", "sync to finish");
    await wait(20);
  };
  return {
    click, fill, until, wait,
    async connect(token = dev.server.token) {
      click('.tab-btn[data-view="settings"]');
      dev.$("#syncUrl").value = SYNC_URL;
      dev.$("#syncToken").value = token;
      const n = dev.server.requests.length;
      click("#btnSyncSave");
      await until(() => dev.server.requests.length > n, "ping");
      await until(() => dev.syncIcon() !== "🔄" && (dev.server.requests.length > n + 1 || dev.syncIcon() !== "✅"), "first sync");
      await until(() => dev.syncIcon() !== "🔄", "first sync to finish");
      await wait(20);
    },
    sync: () => afterSync(() => click("#btnSync")),
    // the forms submit through the real handlers; resolves after the record is stored
    // open the messages pane (a tab inside settings since PR 9)
    openMessages() { click('.tab-btn[data-view="settings"]'); click('[data-set-tab="messages"]'); },
    async submit(formSel) {
      const f = dev.$(formSel);
      f.requestSubmit();
      await until(() => !dev.$(formSel), "form " + formSel + " to close");
      await wait(20);
    },
    async addPerson({ first, last = "", phone = "", roles = ["applicants"], firstEn = "Test" }) {
      click('.tab-btn[data-view="people"]');
      click("#btnFab");
      const f = dev.$("#newPersonForm");
      fill(f, { first, last, phone, firstNameEn: firstEn });
      for (const cb of f.querySelectorAll('[name="role"]')) cb.checked = roles.includes(cb.value);
      await this.submit("#newPersonForm");
    },
    async addExam(fields, { applicantId } = {}) {
      click('.tab-btn[data-view="exams"]');
      click("#btnAddExamPage");
      const f = dev.$("#examForm");
      if (applicantId) f.querySelector('[name="applicantId"]').value = applicantId;
      fill(f, fields);
      await this.submit("#examForm");
    },
    async editExam(id, fields) {
      click('.tab-btn[data-view="exams"]');
      const row = dev.$(`[data-open-exam="${id}"]`);
      if (!row) throw new Error("exam row not listed: " + id);
      click(row);
      const f = dev.$("#examForm");
      fill(f, fields);
      await this.submit("#examForm");
    },
    // Jalali "YYYY/MM/DD" for today + `days`, so tests keep working whatever the date is
    jDate(days = 0) { const J = w.Jalali; return J.format(...J.fromDate(new Date(Date.now() + days * 864e5))); },
    all: (store) => idbAll(dev.idb, store),
    live: async (store) => (await idbAll(dev.idb, store)).filter(r => !r.deleted),
    put: (store, rec) => idbPut(dev.idb, store, rec),
  };
}

// read/write the device's IndexedDB directly (to check what the app stored)
function openRaw(idb) {
  return new Promise((res, rej) => { const r = idb.open("examhub-db"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
async function idbAll(idb, store) {
  const db = await openRaw(idb);
  try {
    return await new Promise((res, rej) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  } finally { db.close(); }
}
async function idbPut(idb, store, rec) {
  const db = await openRaw(idb);
  try {
    await new Promise((res, rej) => { const t = db.transaction(store, "readwrite"); t.objectStore(store).put(rec); t.oncomplete = res; t.onerror = () => rej(t.error); });
  } finally { db.close(); }
}

module.exports = { boot, until, wait, SYNC_URL, IDBFactory };
