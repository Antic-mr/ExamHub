/* ExamHub - app.js
   Stage 3 build: Applicants, Exams, Teachers/Referrers, Dashboard, Jalali Calendar,
   Telegram message templates, Reports + Excel export, JSON Backup/Restore, PWA,
   and two-way sync with a Google Sheet (via a Google Apps Script web app).
   Not yet implemented (see Settings > About): passport OCR, Google Drive photos,
   encryption of sensitive fields, auto-lock with password.
*/

(() => {
"use strict";

const { toLatinDigits, Jalali } = window; // from js/jalali.js

/* ---------------------------------------------------------------------- */
/* Small utilities                                                        */
/* ---------------------------------------------------------------------- */
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : "id-" + Date.now() + "-" + Math.random().toString(16).slice(2));
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const nowIso = () => new Date().toISOString();
function esc(s) { return String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 2200);
}
// amount is toman unless the exam says currency "usd"; dollars are shown, never added to toman totals
const isUsd = (e) => e && e.currency === "usd";
const moneyText = (e) => fmtMoney(e.amount) + (isUsd(e) ? " دلار" : " تومان");
function fmtMoney(n) { n = Number(n) || 0; return n.toLocaleString("en-US"); }
// typed amount -> plain number: accepts Persian/Arabic digits and any thousands separators
function parseMoney(v) { return Number(toLatinDigits(String(v || "")).replace(/[^\d.]/g, "")) || 0; }
// live thousands separators in an amount field, keeping the caret after the same digit
document.addEventListener("input", (ev) => {
  const el = ev.target;
  if (!(el instanceof HTMLInputElement) || (el.name !== "amount" && el.name !== "referrerFee")) return;
  const raw = toLatinDigits(el.value), caret = el.selectionStart ?? raw.length;
  const digitsBefore = raw.slice(0, caret).replace(/\D/g, "").length;
  const digits = raw.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  const out = digits ? Number(digits).toLocaleString("en-US") : "";
  el.value = out;
  let pos = 0, seen = 0;
  while (pos < out.length && seen < digitsBefore) { if (/\d/.test(out[pos])) seen++; pos++; }
  try { el.setSelectionRange(pos, pos); } catch (_) {}
});
// Gregorian "YYYY-MM-DD" for a Jalali [y,m,d]
function gregStr(j) { try { return DatePick.gregorianOf(j); } catch (_) { return ""; } }
const dateBothHtml = (j) => j ? `${esc(Jalali.format(...j))} <small class="g" dir="ltr">${gregStr(j)}</small>` : "";
function todayJalaliStr() { const j = Jalali.fromDate(new Date()); return Jalali.format(...j); }

// Keys upcoming/done/cancelled/rescheduled are unchanged so existing data and sheet rows stay valid.
// «ثبت‌نام شده» (registered) was dropped (Dec 2026): such exams are now «پیش‌رو», see migrateStatuses()
const STATUS_LABEL = {
  requested: "متقاضی آزمون",
  upcoming: "پیش‌رو",
  rescheduled: "تغییر تاریخ",
  done: "آزمون داده",
  awaiting: "منتظر نتیجه",
  success: "موفق",
  failed: "ناموفق",
  suspended: "معلق",
  banned: "بن شده",
  cancelled: "کنسل شده",
  cancelled_by: "کنسل کرده",
};
// Older labels that may still sit in the Google Sheet.
const STATUS_ALIASES = { "انجام‌شده": "done", "لغوشده": "cancelled", "ثبت‌نام شده": "upcoming", "ثبت نام شده": "upcoming", registered: "upcoming" };
// kind drives dashboard counts and calendar colours: open = waiting for the exam day, past = exam taken,
// hold = not decided yet, bad = did not happen.
const STATUS_KIND = { requested: "hold", upcoming: "open", rescheduled: "open", done: "past", awaiting: "past", success: "past", failed: "past", suspended: "hold", banned: "bad", cancelled: "bad", cancelled_by: "bad" };
$("#examStatusFilter").insertAdjacentHTML("beforeend", `<option value="__stale">⚠ تاریخ گذشته، تعیین‌تکلیف نشده</option><option value="__noscore">نمره ثبت نشده (آزمون داده)</option><option value="__nopay">موفق بدون مبلغ</option><option value="__conflict">تداخل یا تکراری</option><option value="__noperson">بدون استاد یا معرف</option>` + Object.entries(STATUS_LABEL).map(([k, v]) => `<option value="${k}">${v}</option>`).join(""));
$("#repStatus").insertAdjacentHTML("beforeend", Object.entries(STATUS_LABEL).map(([k, v]) => `<option value="${k}">${v}</option>`).join(""));

/* ---------------------------------------------------------------------- */
/* IndexedDB layer                                                        */
/* ---------------------------------------------------------------------- */
const DB_NAME = "examhub-db";
const DB_VERSION = 1;
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains("applicants")) {
        db.createObjectStore("applicants", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("exams")) {
        const s = db.createObjectStore("exams", { keyPath: "id" });
        s.createIndex("applicantId", "applicantId");
      }
      if (!db.objectStoreNames.contains("teachers")) db.createObjectStore("teachers", { keyPath: "id" });
      if (!db.objectStoreNames.contains("referrers")) db.createObjectStore("referrers", { keyPath: "id" });
      if (!db.objectStoreNames.contains("examTypes")) db.createObjectStore("examTypes", { keyPath: "id" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}
function tx(storeNames, mode = "readonly") {
  return openDb().then(db => db.transaction(storeNames, mode));
}
function storeAll(storeName) {
  return tx([storeName]).then(t => new Promise((resolve, reject) => {
    const req = t.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}
// Stores that are mirrored to the Google Sheet. Deleting one of their records
// writes a tombstone ({id, deleted:true}) so the deletion can reach other devices.
const SYNC_STORES = ["applicants", "exams", "teachers", "referrers", "examTypes"];

function storePutRaw(storeName, value) {
  return tx([storeName], "readwrite").then(t => new Promise((resolve, reject) => {
    const req = t.objectStore(storeName).put(value);
    req.onsuccess = () => resolve(value);
    req.onerror = () => reject(req.error);
  }));
}
function storePut(storeName, value) {
  if (!SYNC_STORES.includes(storeName)) return storePutRaw(storeName, value);
  value.updatedAt = nowIso();
  return storePutRaw(storeName, value).then(v => { onLocalChange(); return v; });
}
function storeDelete(storeName, id) {
  if (SYNC_STORES.includes(storeName)) {
    return storePutRaw(storeName, { id, deleted: true, updatedAt: nowIso() }).then(() => onLocalChange());
  }
  return tx([storeName], "readwrite").then(t => new Promise((resolve, reject) => {
    const req = t.objectStore(storeName).delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  }));
}
function storeClear(storeName) {
  return tx([storeName], "readwrite").then(t => new Promise((resolve, reject) => {
    const req = t.objectStore(storeName).clear();
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  }));
}
function metaGet(key) {
  return tx(["meta"]).then(t => new Promise((resolve, reject) => {
    const req = t.objectStore("meta").get(key);
    req.onsuccess = () => resolve(req.result ? req.result.value : null);
    req.onerror = () => reject(req.error);
  }));
}
function metaSet(key, value) { return storePut("meta", { key, value }); }

/* ---------------------------------------------------------------------- */
/* In-memory cache (refreshed from IDB) for fast rendering                */
/* ---------------------------------------------------------------------- */
const DATA = { applicants: [], exams: [], teachers: [], referrers: [], examTypes: [] };

const isLive = (r) => !r.deleted;
const typeId = (name) => "etype:" + name.trim().toLowerCase();

async function refreshAll() {
  DATA.applicants = (await storeAll("applicants")).filter(isLive);
  DATA.exams = (await storeAll("exams")).filter(isLive);
  DATA.teachers = (await storeAll("teachers")).filter(isLive);
  DATA.referrers = (await storeAll("referrers")).filter(isLive);
  // exam types: one entry per name (older data may contain the same name twice)
  const seen = new Map();
  for (const t of (await storeAll("examTypes")).filter(isLive)) {
    const k = (t.name || "").trim().toLowerCase();
    if (k && !seen.has(k)) seen.set(k, t);
  }
  DATA.examTypes = [...seen.values()];
  if ($("#view-person")?.classList.contains("active")) renderPersonPage();
}

async function seedDefaultsIfEmpty() {
  if (DATA.examTypes.length === 0) {
    const defaults = ["IELTS", "TOEFL", "GRE", "Duolingo", "سایر"];
    for (const name of defaults) {
      await storePut("examTypes", { id: typeId(name), name });
    }
    await refreshAll();
  }
}

/* ---------------------------------------------------------------------- */
/* Modal helper                                                            */
/* ---------------------------------------------------------------------- */
function openModal(html) {
  $("#modalContent").innerHTML = html;
  DatePick.wire($("#modalContent"));
  $("#modalOverlay").classList.add("open");
}
let pendingReload = null; // set when a new app version arrived while a form was open
function closeModal() {
  $("#modalOverlay").classList.remove("open");
  $("#modalContent").innerHTML = "";
  if (pendingReload) setTimeout(pendingReload, 400);
}
$("#modalOverlay").addEventListener("click", (e) => { if (e.target.id === "modalOverlay") closeModal(); });

function confirmDialog(message, onYes) {
  openModal(`
    <div class="modal-head"><h3>تأیید</h3></div>
    <p>${esc(message)}</p>
    <div class="modal-actions">
      <button class="btn danger block" id="cfYes">تأیید</button>
      <button class="btn secondary block" id="cfNo">انصراف</button>
    </div>`);
  $("#cfYes").onclick = () => { closeModal(); onYes(); };
  $("#cfNo").onclick = closeModal;
}

/* ---------------------------------------------------------------------- */
/* Tabs / routing                                                          */
/* ---------------------------------------------------------------------- */
function showView(name) {
  $$(".view").forEach(v => v.classList.remove("active"));
  $(`#view-${name}`).classList.add("active");
  const tabName = name === "person" ? "people" : name;
  $$(".tab-btn").forEach(b => b.classList.toggle("active", b.dataset.view === tabName));
  render(name);
}
$$(".tab-btn").forEach(b => b.addEventListener("click", () => { pageStack = []; showView(b.dataset.view); }));

// Settings is split into tabs (messages live here too); the last tab is remembered
let activeSetTab = localStorage.getItem("examhub-set-tab") || "messages";
function setSettingsTab(name) {
  if (!$(`[data-set-pane="${name}"]`)) name = "messages";
  activeSetTab = name; localStorage.setItem("examhub-set-tab", name);
  $$("[data-set-tab]").forEach(b => { const on = b.dataset.setTab === name; b.classList.toggle("active", on); b.setAttribute("aria-selected", on); });
  $$("[data-set-pane]").forEach(p => p.classList.toggle("active", p.dataset.setPane === name));
  $(`[data-set-tab="${name}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  if (name === "messages") renderMessagesSetup();
}
$$("[data-set-tab]").forEach(b => b.addEventListener("click", () => setSettingsTab(b.dataset.setTab)));

function render(name) {
  if (name === "dashboard") renderDashboard();
  else if (name === "people") setPeopleTab(activePeopleTab);
  else if (name === "person") renderPersonPage();
  else if (name === "exams") renderExams();
  else if (name === "calendar") renderCalendar();
  else if (name === "reports") renderReportsSetup();
  else if (name === "settings") { renderSettings(); setSettingsTab(activeSetTab); }
}

/* ---------------------------------------------------------------------- */
/* Theme                                                                   */
/* ---------------------------------------------------------------------- */
function applyTheme(t) { document.documentElement.setAttribute("data-theme", t); localStorage.setItem("examhub-theme", t); }
$("#btnTheme").addEventListener("click", () => {
  const cur = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
  applyTheme(cur);
});
applyTheme(localStorage.getItem("examhub-theme") || "light");

/* ---------------------------------------------------------------------- */
/* DASHBOARD                                                               */
/* ---------------------------------------------------------------------- */
// Persian name is the main display name; the English name (firstNameEn/lastNameEn) is shown only when there is no Persian one
function applicantNameEn(a) { return a ? `${a.firstNameEn || ""} ${a.lastNameEn || ""}`.trim() : ""; }
function applicantName(a) { return a ? `${a.firstName || ""} ${a.lastName || ""}`.trim() || applicantNameEn(a) || "—" : "—"; }
// a contact name written only in Latin letters goes to the English fields, otherwise to the Persian ones
const isLatinName = (n) => /[A-Za-z]/.test(n || "") && !/[\u0600-\u06FF]/.test(n || "");
function contactNames(c) {
  const first = c.first || c.name || "", last = c.first ? (c.last || "") : "";
  return isLatinName(c.name || first) ? { first: "", last: "", firstEn: first, lastEn: last } : { first, last, firstEn: "", lastEn: "" };
}
function getApplicant(id) { return DATA.applicants.find(a => a.id === id); }
function getTeacher(id) { return DATA.teachers.find(t => t.id === id); }
function getReferrer(id) { return DATA.referrers.find(r => r.id === id); }

function examSortKey(e) {
  // sort by jalali date+time ascending; exams without a date go last
  if (!e.examDateJ) return Infinity;
  const [jy, jm, jd] = e.examDateJ;
  const t = e.examTime || "00:00";
  return jy * 100000000 + jm * 1000000 + jd * 10000 + parseInt(t.replace(":", ""), 10);
}

// an exam is "ahead" if it is dated today or later (undated ones count as ahead)
function isAhead(e) {
  if (!e.examDateJ) return true;
  return jalaliValue(e.examDateJ) >= jalaliValue(Jalali.fromDate(new Date()));
}
const noPerson = (e) => !e.teacherId || !e.referrerId;
function overdueFilterValue() { return DATA.exams.some(isStale) ? "__stale" : ""; }
const isOpen = (e) => STATUS_KIND[e.status] === "open";
// waiting for the exam day (متقاضی آزمون / پیش‌رو / تغییر تاریخ) but the date has already passed: must be settled
const OVERDUE_STATUSES = ["requested", "upcoming", "rescheduled"];
const isStale = (e) => OVERDUE_STATUSES.includes(e.status) && !!e.examDateJ && !isAhead(e);
const chipHtml = (e) => `<span class="chip ${e.status}${isStale(e) ? " stale" : ""}">${esc(STATUS_LABEL[e.status] || e.status)}${isStale(e) ? " ⚠ تاریخ گذشته" : ""}</span>`;
const scoreText = (e) => Scores.summary(e.examType, e.scores);
// «📨 پیام» on an exam: opens the messages page on that exam, the message type chosen by its status/date
const msgBtn = (e) => `<button type="button" class="btn sm ghost msg-btn" data-goto-msg="${e.id}" title="پیام این آزمون">📨 پیام</button>`;
// days from today to the exam (negative = past), null without a date
function daysUntil(e) {
  if (!e.examDateJ) return null;
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((Jalali.toDate(...e.examDateJ).setHours(0, 0, 0, 0) - t) / 864e5);
}
// exam taken 10+ days ago (up to ~6 weeks, older history is left alone) and still no score
const needsScore = (e) => ["done", "awaiting"].includes(e.status) && !Scores.hasScores(e.scores) && !e.result && (() => { const d = daysUntil(e); return d !== null && d <= -10 && d >= -45; })();
const successNoPay = (e) => e.status === "success" && !Number(e.amount);
const isBad = (e) => STATUS_KIND[e.status] === "bad";
const minutesOf = (t) => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ""); return m ? +m[1] * 60 + +m[2] : null; };
/* clashes of an exam with the others: same applicant + type + day = duplicate; same applicant the same day,
   or same teacher within 2 hours = conflict. Cancelled/banned exams are ignored. */
function clashesOf(rec, list = DATA.exams) {
  if (!rec.examDateJ || isBad(rec)) return [];
  const day = Jalali.format(...rec.examDateJ), t0 = minutesOf(rec.examTime), out = [];
  for (const x of list) {
    if (x.id === rec.id || isBad(x) || !x.examDateJ || Jalali.format(...x.examDateJ) !== day) continue;
    const t1 = minutesOf(x.examTime), near = t0 === null || t1 === null || Math.abs(t0 - t1) < 120;
    if (x.applicantId === rec.applicantId) {
      if (typeKeyOf(x.examType) === typeKeyOf(rec.examType)) out.push({ e: x, why: "تکراری: همان متقاضی، همان آزمون، همان روز" });
      else out.push({ e: x, why: "تداخل: همان متقاضی در همان روز" });
    } else if (rec.teacherId && x.teacherId === rec.teacherId && near && t0 !== null && t1 !== null) {
      out.push({ e: x, why: "تداخل استاد: همان ساعت" });
    }
  }
  return out;
}
const typeKeyOf = (s) => (s || "").trim().toLowerCase();
const hasClash = (e) => isAhead(e) && clashesOf(e).length > 0;

function suspiciousDateExams() {
  const y = Jalali.fromDate(new Date())[0];
  // a year after next is surely a typo; past years are real history (imported data starts in 1402), only absurd ones count
  return DATA.exams.filter(e => e.examDateJ && (e.examDateJ[0] > y + 1 || e.examDateJ[0] < y - 10));
}
function renderDashboard() {
  $("#statApplicants").textContent = DATA.applicants.length;
  $("#statUpcoming").textContent = DATA.exams.filter(e => isOpen(e) && isAhead(e)).length;
  renderOverdueBanner();
  renderSmartCard();
  const note = $("#overdueNote");
  const odd = suspiciousDateExams().length;
  note.style.display = odd ? "block" : "none";
  note.textContent = odd ? `⚠️ ${odd} آزمون سال مشکوک دارند (احتمالاً غلط تایپی) — برای بررسی بزنید` : "";
  $("#statDone").textContent = DATA.exams.filter(e => STATUS_KIND[e.status] === "past").length;
  $("#statSuccess").textContent = DATA.exams.filter(e => e.status === "success").length;

  const todayJ = Jalali.fromDate(new Date());
  const todayStr = Jalali.format(...todayJ);
  const todayList = DATA.exams.filter(e => e.examDateJ && Jalali.format(...e.examDateJ) === todayStr);
  $("#todayExams").innerHTML = todayList.length ? renderExamRows(todayList) : `<div class="empty">آزمونی برای امروز ثبت نشده.</div>`;

  const upcoming = DATA.exams
    .filter(e => isOpen(e) && isAhead(e))
    .sort((a, b) => examSortKey(a) - examSortKey(b))
    .slice(0, 8);
  $("#upcomingExams").innerHTML = upcoming.length ? renderExamRows(upcoming) : `<div class="empty">آزمونی ثبت نشده.</div>`;

  const recent = [...DATA.applicants].sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || "")).slice(0, 6);
  $("#recentApplicants").innerHTML = recent.length ? recent.map(a => `
    <div class="list-item" data-open-applicant="${a.id}">
      <div class="main"><div class="title">${esc(applicantName(a))}</div><div class="sub">${esc(a.phone || "")}</div></div>
      <span>›</span>
    </div>`).join("") : `<div class="empty">متقاضی‌ای ثبت نشده.</div>`;
}

function renderExamRows(list, { actions = false } = {}) {
  return list.map(e => {
    const a = getApplicant(e.applicantId), sc = scoreText(e);
    return `<div class="list-item${actions ? " with-actions" : ""}" data-open-exam="${e.id}">
      <div class="main">
        <div class="title">${esc(applicantName(a))} — ${esc(e.examType || "")}</div>
        <div class="sub">${e.examDateJ ? dateBothHtml(e.examDateJ) : "بدون تاریخ"} ${e.examTime ? "ساعت " + esc(e.examTime) : ""}</div>
        ${sc ? `<div class="sub score-line">📊 <bdi dir="ltr">${esc(sc)}</bdi></div>` : ""}
        ${actions ? quickActionsHtml(e) : ""}
      </div>
      <div class="row-side">${chipHtml(e)}${msgBtn(e)}</div>
    </div>`;
  }).join("");
}

/* ---- overdue exams: the app itself asks to settle them ---- */
const QUICK_ACTIONS = [["done", "✅ آزمون داده"], ["success", "🎉 موفق"], ["failed", "❌ ناموفق"], ["cancelled", "🚫 کنسل"], ["reschedule", "📅 تغییر تاریخ"]];
const quickActionsHtml = (e) => `<div class="qa-row">${QUICK_ACTIONS.map(([k, l]) => `<button type="button" class="btn sm ${k === "cancelled" ? "secondary" : "ghost"}" data-qa="${k}" data-qa-id="${e.id}">${l}</button>`).join("")}</div>`;
function renderOverdueBanner() {
  const list = DATA.exams.filter(isStale).sort((a, b) => examSortKey(a) - examSortKey(b));
  const el = $("#overdueBanner");
  el.hidden = !list.length;
  if (!list.length) { el.innerHTML = ""; return; }
  el.innerHTML = `<div class="flex-between"><h2>🚨 ${list.length.toLocaleString("fa-IR")} آزمون تاریخش گذشته و تعیین‌تکلیف نشده</h2>
      <button type="button" class="btn sm danger" id="btnShowOverdue">نمایش آزمون‌ها</button></div>
    <p class="small">وضعیت «متقاضی آزمون»، «پیش‌رو» یا «تغییر تاریخ» دارند ولی روزشان گذشته. با یک لمس وضعیت را درست کنید:</p>
    ${renderExamRows(list.slice(0, 6), { actions: true })}
    ${list.length > 6 ? `<div class="small muted">و ${(list.length - 6).toLocaleString("fa-IR")} آزمون دیگر…</div>` : ""}`;
}
async function quickAction(id, act) {
  const e = DATA.exams.find(x => x.id === id);
  if (!e) return;
  if (act === "reschedule") { openExamForm(id, null, null, { status: "rescheduled", focusDate: true }); return; }
  const rec = { ...e, status: act, history: [...(e.history || []), { at: nowIso(), previousStatus: e.status }] };
  await storePut("exams", rec);
  await refreshAll();
  if ($("#modalOverlay").classList.contains("open")) closeModal();
  toast(`وضعیت: ${STATUS_LABEL[act]}` + (act === "success" && !Number(rec.amount) ? " — مبلغ ثبت نشده!" : ""));
  render($(".tab-btn.active")?.dataset.view || "dashboard");
  if (act === "success" || act === "failed" || act === "done") {
    if (!Scores.hasScores(rec.scores)) setTimeout(() => toast("یادتان باشد نمره را هم ثبت کنید 📊"), 2300);
  }
}

/* ---- reminders and warnings on the dashboard ---- */
function smartItems() {
  const items = [];
  const byKey = (a, b) => examSortKey(a) - examSortKey(b);
  const active = DATA.exams.filter(e => OVERDUE_STATUSES.includes(e.status));
  // exams in the next NOTIFY_DAYS days: has the applicant / the teacher been told? (marks are per exam date)
  for (const e of active.filter(e => { const d = daysUntil(e); return d !== null && d >= 0 && d <= NOTIFY_DAYS; }).sort(byKey)) {
    const d = daysUntil(e), msg = d === 0 ? "morning" : d === 1 ? "dayBefore" : "auto";
    const when = d === 0 ? "امروز" : d === 1 ? "فردا" : `${d.toLocaleString("fa-IR")} روز دیگر`;
    items.push({ e, icon: d === 0 ? "☀️" : "⏰", text: `${when} آزمون دارد`, msg, notify: true });
  }
  for (const e of DATA.exams.filter(needsScore).sort(byKey)) items.push({ e, icon: "📊", text: `${(-daysUntil(e)).toLocaleString("fa-IR")} روز از آزمون گذشته؛ نمره ثبت نشده`, msg: "score", edit: true });
  for (const e of DATA.exams.filter(hasClash).sort(byKey)) items.push({ e, icon: "⚠️", text: clashesOf(e).map(c => c.why).join("، "), edit: true });
  for (const e of DATA.exams.filter(successNoPay).filter(e => (daysUntil(e) ?? -1) >= -60).sort(byKey)) items.push({ e, icon: "💰", text: "موفق است ولی مبلغ ثبت نشده", edit: true });
  return items;
}
function renderSmartCard() {
  const items = smartItems(), el = $("#smartCard");
  el.hidden = !items.length;
  const unsent = unsentCount();
  $("#smartList").innerHTML = (unsent ? `<div class="notify-alert">📣 ${unsent.toLocaleString("fa-IR")} پیام «آزمون دارید» هنوز فرستاده نشده</div>` : "")
    + (notifySupported() && Notification.permission === "default" ? `<button type="button" class="btn sm secondary" id="btnNotifyOn">🔔 اعلان یادآوری روی همین گوشی</button>` : "")
    + items.map(({ e, icon, text, msg, notify }) => `
    <div class="list-item smart-item${notify && notifyMissing(e).length ? " notify-due" : ""}" data-open-exam="${e.id}">
      <span class="smart-ic">${icon}</span>
      <div class="main"><div class="title">${esc(applicantName(getApplicant(e.applicantId)))} — ${esc(e.examType || "")}</div>
        <div class="sub">${esc(text)} · ${e.examDateJ ? esc(Jalali.format(...e.examDateJ)) : ""} ${e.examTime ? esc(e.examTime) : ""}</div>
        ${notify ? notifyRowsHtml(e, msg) : ""}</div>
      ${msg ? `<button type="button" class="btn sm ghost" data-msg-exam="${e.id}" data-msg-kind="${msg}">📨 پیام</button>` : ""}
    </div>`).join("");
  maybeDeviceNotify(unsent);
}

/* ---- «تو آزمون داری» messages: who has been told. exam.notified = { a: "1405/09/28", t: "1405/09/28" }
   (the exam date it was sent for, so a new date asks again). Synced as JSON in the sheet column `notified`. ---- */
const NOTIFY_DAYS = 2; // today, tomorrow and the day after
const NOTIFY_WHO = { a: "متقاضی", t: "استاد" };
const examDayStr = (e) => (e.examDateJ ? Jalali.format(...e.examDateJ) : "");
const isNotified = (e, who) => !!e.examDateJ && (e.notified || {})[who] === examDayStr(e);
const notifyWho = (e) => (e.teacherId && getTeacher(e.teacherId) ? ["a", "t"] : ["a"]);
const notifyMissing = (e) => notifyWho(e).filter(w => !isNotified(e, w));
function notifyDue(e) { const d = daysUntil(e); return OVERDUE_STATUSES.includes(e.status) && d !== null && d >= 0 && d <= NOTIFY_DAYS; }
const unsentCount = () => DATA.exams.filter(notifyDue).reduce((n, e) => n + notifyMissing(e).length, 0);
function notifyRowsHtml(e, kind) {
  return `<div class="notify-rows">${notifyWho(e).map(w => {
    const ok = isNotified(e, w), name = w === "a" ? applicantName(getApplicant(e.applicantId)) : getTeacher(e.teacherId)?.name || "";
    return `<div class="notify-row ${ok ? "ok" : "todo"}"><span>${ok ? "✅" : "⬜"} ${NOTIFY_WHO[w]}: ${esc(name)}</span>
      <span class="notify-btns"><button type="button" class="btn sm" data-notify-share="${e.id}" data-who="${w}" data-kind="${kind}">📤 ${ok ? "دوباره" : "ارسال"}</button>
      <button type="button" class="btn sm ghost" data-notify-toggle="${e.id}" data-who="${w}">${ok ? "↩︎ نشده" : "✓ فرستادم"}</button></span></div>`;
  }).join("")}</div>`;
}
async function setNotified(id, who, on) {
  const e = DATA.exams.find(x => x.id === id); if (!e) return;
  const notified = { ...(e.notified || {}) };
  if (on) notified[who] = examDayStr(e); else delete notified[who];
  await storePut("exams", { ...e, notified });
  await refreshAll();
  render($(".tab-btn.active")?.dataset.view || "dashboard");
  if ($("#msgExamSelect").value === id) syncSentBoxes();
}
// share sheet (or copy) for one person's message; a completed share marks it as sent
async function shareText(text) {
  if (navigator.share) {
    try { await navigator.share({ text }); return true; } catch (err) { if (err?.name !== "AbortError") toast("اشتراک ممکن نشد"); return false; }
  }
  try { await navigator.clipboard.writeText(text); toast("این مرورگر اشتراک ندارد؛ کپی شد"); return true; } catch (_) { toast("اشتراک ممکن نشد"); return false; }
}
async function notifyShare(id, who, kind) {
  const e = DATA.exams.find(x => x.id === id); if (!e) return;
  const m = buildMessages(e, kind || "auto");
  if (await shareText(who === "t" ? m.teacher : m.applicant)) await setNotified(id, who, true);
}
// optional phone notification, at most once a day, while the app is opened (no server push)
const notifySupported = () => typeof Notification !== "undefined" && "serviceWorker" in navigator;
function maybeDeviceNotify(unsent) {
  if (!unsent || !notifySupported() || Notification.permission !== "granted") return;
  const today = todayJalaliStr();
  if (localStorage.getItem("examhub-notified-day") === today) return;
  localStorage.setItem("examhub-notified-day", today);
  navigator.serviceWorker.ready.then(r => r.showNotification("ExamHub 📣", {
    body: `${unsent.toLocaleString("fa-IR")} پیام «آزمون دارید» برای متقاضی/استاد هنوز فرستاده نشده`, tag: "examhub-notify", icon: "./icon-192.png", lang: "fa", dir: "rtl",
  })).catch(() => {});
}
// ready Telegram message for one exam (reminders): copy or share
function openMessageModal(id, kind) {
  const e = DATA.exams.find(x => x.id === id); if (!e) return;
  const text = buildMessages(e, kind).applicant;
  openModal(`
    <div class="modal-head"><h3>پیام برای ${esc(applicantName(getApplicant(e.applicantId)))}</h3><button class="icon-btn" id="mClose">✕</button></div>
    <textarea class="msg" id="msgQuick">${esc(text)}</textarea>
    <div class="modal-actions">
      <button class="btn block" data-copy="msgQuick">📋 کپی</button>
      <button class="btn block" data-share="msgQuick">📤 اشتراک</button>
      <a class="btn secondary block" target="_blank" rel="noopener" href="https://t.me/share/url?url=%20&text=${encodeURIComponent(text)}">✈️ تلگرام</a>
    </div>`);
  $("#mClose").onclick = closeModal;
}

function phoneLink(p) {
  if (!p) return "";
  const d = toLatinDigits(String(p)).replace(/[^\d+]/g, "");
  return `<a class="tel" href="tel:${esc(d)}" dir="ltr">☎ ${esc(p)}</a>`;
}
document.addEventListener("click", (e) => {
  if (e.target.closest("a[href^='tel:'], input, label")) return; // phone links and checkboxes never open a row
  const imp = e.target.closest("[data-import-contacts]");
  if (imp) { importContacts(imp.dataset.importContacts); return; }
  const openT = e.target.closest("[data-open-teacher]");
  if (openT) { openPersonPage("teachers", openT.dataset.openTeacher); return; }
  const openR = e.target.closest("[data-open-referrer]");
  if (openR) { openPersonPage("referrers", openR.dataset.openReferrer); return; }
  const openA = e.target.closest("[data-open-applicant]");
  if (openA) { openPersonPage("applicants", openA.dataset.openApplicant); return; }
  const ns = e.target.closest("[data-notify-share]");
  if (ns) { notifyShare(ns.dataset.notifyShare, ns.dataset.who, ns.dataset.kind); return; }
  const nt = e.target.closest("[data-notify-toggle]");
  if (nt) { const ex = DATA.exams.find(x => x.id === nt.dataset.notifyToggle); if (ex) setNotified(ex.id, nt.dataset.who, !isNotified(ex, nt.dataset.who)); return; }
  if (e.target.closest("#btnNotifyOn")) { Notification.requestPermission().then(p => { toast(p === "granted" ? "اعلان روشن شد 🔔" : "اجازهٔ اعلان داده نشد"); renderDashboard(); }); return; }
  const gm = e.target.closest("[data-goto-msg]");
  if (gm) { openMessagesFor(gm.dataset.gotoMsg); return; }
  const qa = e.target.closest("[data-qa]");
  if (qa) { quickAction(qa.dataset.qaId, qa.dataset.qa); return; }
  const mb = e.target.closest("[data-msg-exam]");
  if (mb) { openMessageModal(mb.dataset.msgExam, mb.dataset.msgKind); return; }
  if (e.target.closest("#btnShowOverdue")) { $("#examStatusFilter").value = "__stale"; showView("exams"); return; }
  const openE = e.target.closest("[data-open-exam]");
  if (openE) { openExamModal(openE.dataset.openExam); return; }
});

/* ---------------------------------------------------------------------- */
/* APPLICANTS                                                              */
/* ---------------------------------------------------------------------- */
const examCountBy = (key, id) => DATA.exams.filter(e => e[key] === id).length;
const dashIfEmpty = (v) => (v === "" || v == null ? "" : esc(v));
const countLabel = (n, unit) => `${n.toLocaleString("fa-IR")} ${unit}`;
const normQ = (v) => toLatinDigits(String(v ?? "")).toLowerCase().replace(/ي/g, "ی").replace(/ك/g, "ک").replace(/\u200c/g, " ");
const matchQ = (q, ...vals) => { q = normQ(q).trim(); return !q || vals.some(v => normQ(v).includes(q)); };

const applicantsView = ListView($("#applicantsList"), {
  defaultSort: { key: "name", dir: "asc" },
  empty: "متقاضی‌ای یافت نشد.",
  rowAttrs: (a) => `data-open-applicant="${a.id}"`,
  rows: () => {
    const q = ($("#searchApplicant").value || "").trim().toLowerCase();
    return DATA.applicants.filter(a => matchQ(q, applicantName(a), applicantNameEn(a), a.phone, a.passportNumber, a.nationality));
  },
  columns: [
    { key: "name", label: "نام", primary: true, sort: (a) => applicantName(a), render: (a) => `<strong>${esc(applicantName(a))}</strong>` },
    { key: "phone", label: "شماره تماس", sort: (a) => a.phone || "", render: (a) => phoneLink(a.phone) },
    { key: "passport", label: "پاسپورت", sort: (a) => a.passportNumber || "", render: (a) => dashIfEmpty(a.passportNumber) },
    { key: "nationality", label: "ملیت", sort: (a) => a.nationality || "", render: (a) => dashIfEmpty(a.nationality) },
    { key: "exams", label: "آزمون‌ها", badge: true, sort: (a) => examCountBy("applicantId", a.id), render: (a) => `<span class="teacher-exam-count">${countLabel(examCountBy("applicantId", a.id), "آزمون")}</span>` },
    { key: "created", label: "تاریخ ثبت", sort: (a) => a.createdAt || "", render: (a) => a.createdAt ? esc(Jalali.format(...Jalali.fromDate(new Date(a.createdAt)))) : "" },
  ],
});
function renderApplicants() {
  const n = applicantsView.render();
  $("#applicantCount").textContent = countLabel(n, "نفر");
}
$("#searchApplicant").addEventListener("input", () => { applicantsView.resetPaging(); renderApplicants(); });
$("#btnAddApplicantPage").addEventListener("click", () => openNewPerson("applicants"));

function simplePeopleView(el, store, searchSel, countSel, unit, examKey, editAttr, label) {
  const view = ListView(el, {
    defaultSort: { key: "name", dir: "asc" },
    empty: `${label}ی ثبت نشده است. از دکمه «+» شروع کنید.`,
    rowAttrs: (r) => `${editAttr}="${r.id}"`,
    rows: () => {
      const q = ($(searchSel).value || "").trim().toLowerCase();
      return DATA[store].filter(r => matchQ(q, r.name, r.phone, r.notes));
    },
    columns: [
      { key: "name", label: "نام", primary: true, sort: (r) => r.name || "", render: (r) => `<strong>${esc(r.name)}</strong>` },
      { key: "phone", label: "شماره تماس", sort: (r) => r.phone || "", render: (r) => phoneLink(r.phone) },
      { key: "count", label: "آزمون‌ها", badge: true, sort: (r) => examCountBy(examKey, r.id), render: (r) => `<span class="teacher-exam-count">${countLabel(examCountBy(examKey, r.id), "آزمون")}</span>` },
      { key: "notes", label: "توضیحات", sort: (r) => r.notes || "", render: (r) => dashIfEmpty(r.notes) },
    ],
  });
  $(searchSel).addEventListener("input", () => { view.resetPaging(); render(); });
  function render() { $(countSel).textContent = countLabel(view.render(), unit); }
  return render;
}
const renderTeachers = simplePeopleView($("#teachersList"), "teachers", "#searchTeacher", "#teacherCount", "استاد", "teacherId", "data-open-teacher", "استاد");
const renderReferrers = simplePeopleView($("#referrersPeopleList"), "referrers", "#searchReferrer", "#referrerCount", "معرف", "referrerId", "data-open-referrer", "معرف");
$("#btnAddTeacherPage").addEventListener("click", () => openNewPerson("teachers"));
$("#btnAddReferrerPage").addEventListener("click", () => openNewPerson("referrers"));

let activePeopleTab = "applicants";
function setPeopleTab(name) {
  if (!["applicants", "teachers", "referrers"].includes(name)) name = "applicants";
  activePeopleTab = name;
  $$(".people-tab").forEach(b => {
    const active = b.dataset.peopleTab === name;
    b.classList.toggle("active", active);
    b.setAttribute("aria-selected", active ? "true" : "false");
  });
  $$(".people-panel").forEach(p => p.classList.toggle("active", p.id === `panel-${name}`));
  if (name === "applicants") renderApplicants();
  else if (name === "teachers") renderTeachers();
  else renderReferrers();
}
$$(".people-tab").forEach(b => b.addEventListener("click", () => setPeopleTab(b.dataset.peopleTab)));

function applicantFormHtml(a = {}) {
  return `
    <div class="modal-head"><h3>${a.id ? "ویرایش متقاضی" : "متقاضی جدید"}</h3>
      <button class="icon-btn" id="mClose">✕</button></div>
    ${a.id ? "" : contactBarHtml()}
    <form id="applicantForm">
      <div class="row">
        <div><label>نام</label><input name="firstName" required value="${esc(a.firstName||"")}"></div>
        <div><label>نام خانوادگی</label><input name="lastName" value="${esc(a.lastName||"")}"></div>
      </div>
      <div class="row">
        <div><label>نام انگلیسی</label><input name="firstNameEn" dir="ltr" required value="${esc(a.firstNameEn||"")}"></div>
        <div><label>نام خانوادگی انگلیسی</label><input name="lastNameEn" dir="ltr" value="${esc(a.lastNameEn||"")}"></div>
      </div>
      <div class="row">
        <div><label>شماره تماس</label><input name="phone" value="${esc(a.phone||"")}"></div>
        <div><label>ایمیل</label><input name="email" type="email" value="${esc(a.email||"")}"></div>
      </div>
      <div class="row">
        <div><label>شماره پاسپورت</label><input name="passportNumber" value="${esc(a.passportNumber||"")}"></div>
        <div><label>تاریخ تولد (شمسی / میلادی)</label>${DatePick.html("birthDateJ", a.birthDateJ || "", {placeholder: "1370/05/12"})}</div>
      </div>
      <label>ملیت / کشور</label><input name="nationality" value="${esc(a.nationality||"")}">
      <label>توضیحات</label><textarea name="notes">${esc(a.notes||"")}</textarea>
      ${a.id ? rolesHtml(ROLES.map(r => r[0]), a, "applicants") : ""}
      <div class="modal-actions">
        <button type="submit" class="btn block">ذخیره</button>
        ${a.id ? `<button type="button" class="btn danger block" id="mDelete">حذف</button>` : ""}
      </div>
    </form>`;
}

function openApplicantForm(id) {
  const a = id ? getApplicant(id) || {} : {};
  openModal(applicantFormHtml(a));
  $("#mClose").onclick = closeModal;
  wireContactBar((c) => {
    const f = $("#applicantForm"), n = contactNames(c);
    f.querySelector('[name="firstName"]').value = n.first; f.querySelector('[name="lastName"]').value = n.last;
    f.querySelector('[name="firstNameEn"]').value = n.firstEn; f.querySelector('[name="lastNameEn"]').value = n.lastEn;
    f.querySelector('[name="phone"]').value = c.mobiles[0] || "";
  });
  $("#applicantForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const rec = {
      id: a.id || uid(),
      firstName: fd.get("firstName").trim(),
      lastName: (fd.get("lastName") || "").trim(),
      firstNameEn: fd.get("firstNameEn").trim(),
      lastNameEn: (fd.get("lastNameEn") || "").trim(),
      phone: fd.get("phone").trim(),
      email: fd.get("email").trim(),
      passportNumber: fd.get("passportNumber").trim(),
      birthDateJ: fd.get("birthDateJ").trim(),
      nationality: fd.get("nationality").trim(),
      notes: fd.get("notes").trim(),
      createdAt: a.createdAt || nowIso(),
    };
    await storePut("applicants", rec);
    const msg = a.id ? await syncRoles(ev.target, "applicants", { first: rec.firstName || rec.firstNameEn, last: rec.firstName ? rec.lastName : rec.lastNameEn, phone: rec.phone, notes: rec.notes }) : "ذخیره شد";
    await refreshAll();
    closeModal(); toast(msg); refreshPeopleViews();
  });
  if (a.id) $("#mDelete").onclick = () => {
    const hasExams = DATA.exams.some(e => e.applicantId === a.id);
    confirmDialog(hasExams ? "این متقاضی دارای آزمون ثبت‌شده است. حذف پرونده او باعث قطع ارتباط با آزمون‌ها نمی‌شود اما توصیه نمی‌شود. حذف شود؟" : "پرونده این متقاضی حذف شود؟", async () => {
      await storeDelete("applicants", a.id);
      await refreshAll(); closeModal(); toast("حذف شد"); renderApplicants(); renderDashboard();
    });
  };
}

function openApplicantModal(id) {
  const a = getApplicant(id);
  if (!a) return;
  const exams = DATA.exams.filter(e => e.applicantId === id).sort((x,y) => examSortKey(y) - examSortKey(x));
  openModal(`
    <div class="modal-head"><h3>${esc(applicantName(a))}</h3><button class="icon-btn" id="mClose">✕</button></div>
    <p class="small muted">
      ${applicantNameEn(a) && a.firstName ? `<span dir="ltr">${esc(applicantNameEn(a))}</span><br>` : ""}
      ${a.phone ? "📞 " + esc(a.phone) + "<br>" : ""}
      ${a.email ? "✉️ " + esc(a.email) + "<br>" : ""}
      ${a.passportNumber ? "🛂 " + esc(a.passportNumber) + "<br>" : ""}
      ${a.nationality ? "🌍 " + esc(a.nationality) + "<br>" : ""}
      ${a.notes ? "📝 " + esc(a.notes) : ""}
    </p>
    <div class="modal-actions">
      <button class="btn secondary block" id="mEdit">ویرایش</button>
      <button class="btn block" id="mAddExam">+ آزمون جدید</button>
    </div>
    <h3 style="margin-top:16px">سوابق آزمون</h3>
    ${exams.length ? renderExamRows(exams) : `<div class="empty">آزمونی ثبت نشده.</div>`}
  `);
  $("#mClose").onclick = closeModal;
  $("#mEdit").onclick = () => openApplicantForm(id);
  $("#mAddExam").onclick = () => openExamForm(null, id);
}


/* ---------------------------------------------------------------------- */
/* Phone contacts                                                          */
/* ---------------------------------------------------------------------- */
function contactBarHtml() {
  return `<div class="contact-bar">
    ${PhoneContacts.supported() ? `<button type="button" class="btn secondary sm" id="btnPickContact">📇 از مخاطبین گوشی</button>` : ""}
    <label class="btn secondary sm file-btn">📎 فایل مخاطب (vCard)<input type="file" id="vcfInput" accept=".vcf,text/vcard,text/x-vcard" hidden></label>
  </div>`;
}
function wireContactBar(fill) {
  const pick = $("#btnPickContact");
  if (pick) pick.onclick = async () => {
    try { const c = await PhoneContacts.pickOne(); if (c) fill(c); } catch (err) { toast("دسترسی به مخاطبین ممکن نشد"); }
  };
  const f = $("#vcfInput");
  if (f) f.onchange = async () => {
    const list = f.files[0] ? await PhoneContacts.readVcfFile(f.files[0]) : [];
    if (list[0]) fill(list[0]); else toast("مخاطبی در فایل پیدا نشد");
  };
}
function importContacts(store) {
  if (PhoneContacts.supported()) {
    PhoneContacts.pickMany().then(l => addContacts(store, l)).catch(() => toast("دسترسی به مخاطبین ممکن نشد"));
    return;
  }
  const inp = document.createElement("input");
  inp.type = "file"; inp.accept = ".vcf,text/vcard,text/x-vcard"; inp.multiple = true;
  inp.onchange = async () => {
    let list = [];
    for (const f of inp.files) list = list.concat(await PhoneContacts.readVcfFile(f));
    addContacts(store, list);
  };
  inp.click();
}
// picked contacts -> ask which roles (current tab ticked by default), then add to each ticked role
function addContacts(store, list) {
  list = list.filter(c => c.name || c.mobiles[0]);
  if (!list.length) { toast("مخاطبی انتخاب نشد"); return; }
  openModal(`
    <div class="modal-head"><h3>افزودن ${list.length.toLocaleString("fa-IR")} مخاطب</h3><button class="icon-btn" id="mClose">✕</button></div>
    <form id="importRolesForm">
      ${rolesHtml(ROLES.map(r => r[0]), null, null).replace(`value="${store}"`, `value="${store}" checked`)}
      <p class="small muted">${list.slice(0, 5).map(c => esc(c.name || c.mobiles[0])).join("، ")}${list.length > 5 ? " و …" : ""}</p>
      <div class="modal-actions"><button type="submit" class="btn block">افزودن</button></div>
    </form>`);
  $("#mClose").onclick = closeModal;
  const f = $("#importRolesForm");
  f.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const roles = new FormData(f).getAll("role");
    if (!roles.length) { toast("حداقل یک گروه را تیک بزنید"); return; }
    closeModal();
    await importContactsTo(roles, list);
  });
}
// a contact whose number is already in a role is skipped for that role only
async function importContactsTo(roles, list) {
  const made = {}, dup = {};
  for (const st of roles) {
    made[st] = 0; dup[st] = 0;
    const have = new Set(DATA[st].map(r => last10(r.phone)).filter(Boolean));
    for (const c of list) {
      const ph = c.mobiles[0] || "", k = last10(ph);
      if (k && have.has(k)) { dup[st]++; continue; }
      if (k) have.add(k);
      const n = contactNames(c);
      await createRole(st, n.first || n.firstEn ? { ...n, phone: ph } : { first: ph, last: "", phone: ph });
      made[st]++;
    }
  }
  await refreshAll();
  setPeopleTab(activePeopleTab);
  const fa = (n) => n.toLocaleString("fa-IR");
  toast(roles.map(st => `${ROLE_LABEL[st]}: ${fa(made[st])}${dup[st] ? ` (${fa(dup[st])} تکراری)` : ""}`).join(" · "));
}

/* ---------------------------------------------------------------------- */
/* Person page (applicant / teacher / referrer): details, latest status, related lists */
/* ---------------------------------------------------------------------- */
let pageStack = [];
let prevView = "people";
const ROLE_LABEL = { applicants: "متقاضی", teachers: "استاد", referrers: "معرف" };
const getPerson = (store, id) => DATA[store].find(x => x.id === id);
const examTime = (e) => (e.examDateJ ? examSortKey(e) : -1);
const latestExam = (list) => [...list].sort((a, b) => examTime(b) - examTime(a))[0];
const examDateText = (e) => (e.examDateJ ? Jalali.format(...e.examDateJ) + " (" + gregStr(e.examDateJ) + ")" : "بدون تاریخ") + (e.examTime ? " · " + e.examTime : "");
const statusChip = chipHtml;
const personLink = (store, id, name) => name ? `<a class="plink" data-open-${store === "teachers" ? "teacher" : "referrer"}="${id}">${esc(name)}</a>` : "";

function openPersonPage(store, id) {
  if (!getPerson(store, id)) return;
  const cur = $(".view.active")?.id.replace("view-", "") || "people";
  if (cur !== "person") prevView = cur;
  pageStack.push({ store, id });
  history.pushState({ person: pageStack.length }, "", "#person");
  showView("person");
}
window.addEventListener("popstate", (e) => {
  if (!$("#view-person").classList.contains("active")) return;
  const depth = (e.state && e.state.person) || 0; // depth recorded at pushState; robust to stale events
  if (depth >= pageStack.length) return;
  pageStack.length = depth;
  if (pageStack.length) renderPersonPage();
  else { showView(prevView); if (prevView === "people") setPeopleTab(activePeopleTab); }
});

function infoField(label, html) { return html ? `<div class="lv-field"><span>${label}</span><b>${html}</b></div>` : ""; }

function renderPersonPage() {
  const top = pageStack[pageStack.length - 1], el = $("#personPage");
  if (!top) { el.innerHTML = ""; return; }
  const p = getPerson(top.store, top.id);
  if (!p) { pageStack = []; showView(prevView); return; } // deleted while open
  const isApplicant = top.store === "applicants";
  const name = isApplicant ? applicantName(p) : p.name;
  const exams = DATA.exams.filter(e => e[isApplicant ? "applicantId" : top.store === "teachers" ? "teacherId" : "referrerId"] === p.id)
    .sort((a, b) => examTime(b) - examTime(a));
  const last = latestExam(exams);

  const info = isApplicant
    ? infoField("نام انگلیسی", applicantNameEn(p) ? `<span dir="ltr">${esc(applicantNameEn(p))}</span>` : "<span class='muted'>ثبت نشده</span>") + infoField("شماره تماس", phoneLink(p.phone)) + infoField("ایمیل", esc(p.email)) + infoField("پاسپورت", esc(p.passportNumber)) +
      infoField("تاریخ تولد", esc(p.birthDateJ)) + infoField("ملیت", esc(p.nationality)) + infoField("توضیحات", esc(p.notes))
    : infoField("شماره تماس", phoneLink(p.phone)) + infoField("توضیحات", esc(p.notes));

  let body = "";
  if (isApplicant) {
    body += `<div class="card"><h3>آخرین وضعیت</h3>${last
      ? `<div class="pp-last">${statusChip(last)} <b>${esc(last.examType || "")}</b> <span class="muted">${esc(examDateText(last))}</span>
         <div class="small muted">${last.teacherId ? "استاد: " + personLink("teachers", last.teacherId, getTeacher(last.teacherId)?.name) : ""}
         ${last.referrerId ? " · معرف: " + personLink("referrers", last.referrerId, getReferrer(last.referrerId)?.name) : ""}${scoreText(last) ? ` · نمره: <bdi dir="ltr">${esc(scoreText(last))}</bdi>` : last.result ? " · نتیجه: " + esc(last.result) : ""}</div></div>`
      : `<div class="empty">هنوز آزمونی ثبت نشده.</div>`}</div>`;
    body += `<div class="card"><div class="flex-between"><h3>سوابق آزمون (${exams.length.toLocaleString("fa-IR")})</h3><button class="btn sm" id="ppAddExam">+ آزمون جدید</button></div>
      ${exams.length ? exams.map(e => `<div class="list-item" data-open-exam="${e.id}"><div class="main">
        <div class="title">${esc(e.examType || "")} ${statusChip(e)} ${msgBtn(e)}</div>
        <div class="sub">${esc(examDateText(e))}${e.teacherId ? " · استاد: " + personLink("teachers", e.teacherId, getTeacher(e.teacherId)?.name) : ""}${e.referrerId ? " · معرف: " + personLink("referrers", e.referrerId, getReferrer(e.referrerId)?.name) : ""}${Number(e.amount) ? " · " + moneyText(e) : ""}${Number(e.referrerFee) ? ` · سهم معرف: ${fmtMoney(e.referrerFee)}${isUsd(e) ? " دلار" : " تومان"}` : ""}</div>
        ${scoreText(e) ? `<div class="sub score-line">📊 <bdi dir="ltr">${esc(scoreText(e))}</bdi></div>` : e.result ? `<div class="sub">نتیجه: ${esc(e.result)}</div>` : ""}
        ${e.accountUser ? `<div class="sub">نام کاربری: <span dir="ltr">${esc(e.accountUser)}</span></div>` : ""}</div><span class="muted">‹</span></div>`).join("") : `<div class="empty">آزمونی ثبت نشده.</div>`}</div>`;
  } else {
    // teacher / referrer: status summary, applicants they are linked to, and the exams (bulk change of teacher/referrer)
    const counts = {};
    exams.forEach(e => counts[e.status] = (counts[e.status] || 0) + 1);
    body += `<div class="card"><h3>خلاصه وضعیت</h3>${exams.length
      ? `<div class="pp-summary">${Object.keys(STATUS_LABEL).filter(s => counts[s]).map(s => `<span class="chip ${s}">${esc(STATUS_LABEL[s])} ${counts[s].toLocaleString("fa-IR")}</span>`).join("")}</div>
         <div class="small muted" style="margin-top:6px">آخرین آزمون: ${esc(last.examType || "")} · ${esc(examDateText(last))}</div>`
      : `<div class="empty">هنوز آزمونی برای این ${ROLE_LABEL[top.store]} ثبت نشده.</div>`}</div>`;
    const byApplicant = new Map();
    exams.forEach(e => { if (!byApplicant.has(e.applicantId)) byApplicant.set(e.applicantId, []); byApplicant.get(e.applicantId).push(e); });
    const people = [...byApplicant.entries()].map(([aid, list]) => ({ a: getApplicant(aid), list, last: latestExam(list) }))
      .sort((x, y) => examTime(y.last) - examTime(x.last));
    body += `<div class="card"><h3>متقاضیان (${people.length.toLocaleString("fa-IR")})</h3>${people.length ? people.map(({ a, list, last: l }) => `
      <div class="list-item" ${a ? `data-open-applicant="${a.id}"` : ""}><div class="main">
        <div class="title">${esc(applicantName(a))}</div>
        <div class="sub">${a?.phone ? phoneLink(a.phone) + " · " : ""}${list.length.toLocaleString("fa-IR")} آزمون · آخرین: ${esc(l.examType || "")} ${esc(examDateText(l))}</div></div>
        ${statusChip(l)}<span class="muted">‹</span></div>`).join("") : `<div class="empty">متقاضی‌ای ندارد.</div>`}</div>`;
    const word = top.store === "teachers" ? "استاد" : "معرف";
    body += `<div class="card"><div class="flex-between"><h3>آزمون‌ها (${exams.length.toLocaleString("fa-IR")})</h3>
      ${exams.length ? `<label class="small"><input type="checkbox" id="ppSelAll"> همه</label>` : ""}</div>
      ${exams.length ? `<button class="btn secondary block" id="ppReassign" disabled>تغییر ${word} آزمون‌های انتخاب‌شده</button>` : ""}
      ${exams.map(e => `<div class="list-item" data-open-exam="${e.id}"><input type="checkbox" class="pp-sel" data-sel="${e.id}"><div class="main">
        <div class="title">${esc(applicantName(getApplicant(e.applicantId)))} — ${esc(e.examType || "")} ${statusChip(e)} ${msgBtn(e)}</div>
        <div class="sub">${esc(examDateText(e))}${top.store === "teachers" ? (e.referrerId ? " · معرف: " + esc(getReferrer(e.referrerId)?.name || "") : "") : (e.teacherId ? " · استاد: " + esc(getTeacher(e.teacherId)?.name || "") : "")}</div></div><span class="muted">‹</span></div>`).join("")}</div>`;
  }

  el.innerHTML = `
    <div class="pp-head">
      <button type="button" class="btn secondary sm" id="ppBack">‹ بازگشت</button>
      <button type="button" class="btn secondary sm" id="ppEdit">✎ ویرایش</button>
    </div>
    <div class="card pp-card">
      <div class="pp-title"><div class="row-avatar">${esc((name || "؟").trim().charAt(0))}</div><div><h2>${esc(name)}</h2><span class="role-pill ${top.store}">${ROLE_LABEL[top.store]}</span></div></div>
      <div class="lv-fields">${info}</div>
    </div>${body}`;
}

$("#personPage").addEventListener("click", (e) => {
  const top = pageStack[pageStack.length - 1];
  if (!top) return;
  if (e.target.closest("#ppBack")) { history.back(); return; }
  if (e.target.closest("#ppEdit")) { top.store === "applicants" ? openApplicantForm(top.id) : openPersonForm(top.store, top.id); return; }
  if (e.target.closest("#ppAddExam")) { openExamForm(null, top.id); return; }
  if (e.target.closest("#ppReassign")) { openReassign(top); return; }
});
$("#personPage").addEventListener("change", (e) => {
  if (e.target.id === "ppSelAll") $$("#personPage .pp-sel").forEach(c => c.checked = e.target.checked);
  if (e.target.id === "ppSelAll" || e.target.classList.contains("pp-sel")) {
    const n = $$("#personPage .pp-sel:checked").length, b = $("#ppReassign");
    if (b) { b.disabled = !n; b.textContent = `تغییر ${pageStack[pageStack.length - 1].store === "teachers" ? "استاد" : "معرف"} آزمون‌های انتخاب‌شده${n ? ` (${n.toLocaleString("fa-IR")})` : ""}`; }
  }
});
function openReassign(top) {
  const ids = $$("#personPage .pp-sel:checked").map(c => c.dataset.sel);
  if (!ids.length) return;
  const word = top.store === "teachers" ? "استاد" : "معرف";
  const options = DATA[top.store].filter(x => x.id !== top.id).sort((a, b) => (a.name || "").localeCompare(b.name || "", "fa"));
  openModal(`
    <div class="modal-head"><h3>تغییر ${word} برای ${ids.length.toLocaleString("fa-IR")} آزمون</h3><button class="icon-btn" id="mClose">✕</button></div>
    <label>${word} جدید</label>
    <select id="reassignTarget"><option value="">— بدون ${word} —</option>${options.map(o => `<option value="${o.id}">${esc(o.name)}</option>`).join("")}</select>
    <div class="modal-actions"><button class="btn block" id="reassignOk">اعمال تغییر</button></div>`);
  $("#mClose").onclick = closeModal;
  $("#reassignOk").onclick = async () => {
    const key = top.store === "teachers" ? "teacherId" : "referrerId", target = $("#reassignTarget").value;
    for (const id of ids) {
      const ex = DATA.exams.find(x => x.id === id);
      if (ex) await storePut("exams", { ...ex, [key]: target });
    }
    await refreshAll(); closeModal(); toast("تغییر اعمال شد");
  };
}

/* ---------------------------------------------------------------------- */
/* EXAMS                                                                   */
/* ---------------------------------------------------------------------- */
const STATUS_ORDER = Object.keys(STATUS_LABEL);
const EXAM_FILTERS = { __stale: isStale, __noperson: noPerson, __noscore: needsScore, __nopay: successNoPay, __conflict: hasClash };
const examsView = ListView($("#examsList"), {
  defaultSort: { key: "date", dir: "desc" },
  empty: "آزمونی یافت نشد.",
  rowAttrs: (e) => `data-open-exam="${e.id}"`,
  rows: () => {
    const q = ($("#searchExam").value || "").trim().toLowerCase();
    const st = $("#examStatusFilter").value, tp = $("#examTypeFilter").value.toLowerCase();
    return DATA.exams.filter(e =>
      (!st || (EXAM_FILTERS[st] ? EXAM_FILTERS[st](e) : e.status === st)) && (!tp || (e.examType || "").trim().toLowerCase() === tp) &&
      matchQ(q, applicantName(getApplicant(e.applicantId)), applicantNameEn(getApplicant(e.applicantId)), getTeacher(e.teacherId)?.name, getReferrer(e.referrerId)?.name, e.result, scoreText(e), e.notes, e.accountUser));
  },
  columns: [
    { key: "applicant", label: "متقاضی", primary: true, sort: (e) => applicantName(getApplicant(e.applicantId)), render: (e) => `<strong>${esc(applicantName(getApplicant(e.applicantId)))}</strong> ${msgBtn(e)}` },
    { key: "type", label: "آزمون", sort: (e) => e.examType || "", render: (e) => dashIfEmpty(e.examType) },
    { key: "date", label: "تاریخ", sort: (e) => examSortKey(e), render: (e) => dateBothHtml(e.examDateJ) },
    { key: "time", label: "ساعت", sort: (e) => e.examTime || "", render: (e) => dashIfEmpty(e.examTime) },
    { key: "status", label: "وضعیت", badge: true, sort: (e) => STATUS_ORDER.indexOf(e.status), render: chipHtml },
    { key: "teacher", label: "استاد", sort: (e) => getTeacher(e.teacherId)?.name || "", render: (e) => dashIfEmpty(getTeacher(e.teacherId)?.name) },
    { key: "referrer", label: "معرف", sort: (e) => getReferrer(e.referrerId)?.name || "", render: (e) => dashIfEmpty(getReferrer(e.referrerId)?.name) },
    { key: "amount", label: "مبلغ", sort: (e) => Number(e.amount) || 0, render: (e) => Number(e.amount) ? moneyText(e) : "" },
    { key: "result", label: "نتیجه", sort: (e) => Scores.mainScore(e.examType, e.scores) ?? -1, render: (e) => scoreText(e) ? `<bdi dir="ltr">${esc(scoreText(e))}</bdi>` : dashIfEmpty(e.result) },
  ],
});
function renderExams() {
  const sel = $("#examTypeFilter"), cur = sel.value;
  const names = [...new Set([...DATA.examTypes.map(t => t.name), ...DATA.exams.map(e => e.examType)].map(x => (x || "").trim()).filter(Boolean))];
  sel.innerHTML = `<option value="">همه آزمون‌ها</option>` + names.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
  sel.value = names.some(n => n === cur) ? cur : "";
  $("#examCount").textContent = countLabel(examsView.render(), "آزمون");
}
$("#searchExam").addEventListener("input", () => { examsView.resetPaging(); renderExams(); });
$("#examTypeFilter").addEventListener("change", () => { examsView.resetPaging(); renderExams(); });
$("#btnAddExamPage").addEventListener("click", () => openExamForm(null));
$("#examStatusFilter").addEventListener("change", renderExams);

function applicantPickerHtml(selectedId) {
  const a = selectedId ? getApplicant(selectedId) : null;
  return `<div class="ap" data-ap>
    <input type="hidden" name="applicantId" value="${esc(selectedId || "")}">
    <input class="ap-q" type="search" autocomplete="off" placeholder="جستجوی نام یا شماره تلفن…" value="${esc(a ? applicantName(a) : "")}">
    <div class="ap-list" hidden></div>
  </div>`;
}
function wireApplicantPicker(root) {
  const box = root.querySelector("[data-ap]"); if (!box) return;
  const hid = box.querySelector('[name="applicantId"]'), q = box.querySelector(".ap-q"), list = box.querySelector(".ap-list");
  let chosenName = q.value;
  const choose = (id, name) => { hid.value = id; q.value = name; chosenName = name; list.hidden = true; q.classList.add("picked"); hid.dispatchEvent(new Event("change", { bubbles: true })); };
  const draw = () => {
    const term = q.value.trim();
    const found = DATA.applicants.filter(a => matchQ(term, applicantName(a), applicantNameEn(a), a.phone))
      .sort((x, y) => applicantName(x).localeCompare(applicantName(y), "fa")).slice(0, 8);
    let h = found.map(a => `<button type="button" class="ap-item" data-id="${a.id}"><b>${esc(applicantName(a))}</b><small dir="ltr">${esc(a.phone || "")}</small></button>`).join("");
    if (term && !found.some(a => normQ(applicantName(a)) === normQ(term)))
      h += `<button type="button" class="ap-item ap-new" data-new="1">➕ ساخت متقاضی جدید «${esc(term)}»</button>`;
    if (!h) h = `<div class="empty">متقاضی‌ای ثبت نشده.</div>`;
    list.innerHTML = h; list.hidden = false;
  };
  q.addEventListener("focus", () => { if (q.value === chosenName && hid.value) q.select(); else draw(); });
  q.addEventListener("input", () => { if (q.value !== chosenName) { hid.value = ""; q.classList.remove("picked"); } draw(); });
  list.addEventListener("mousedown", (ev) => ev.preventDefault()); // keep focus while tapping
  list.addEventListener("click", async (ev) => {
    const t = ev.target.closest("button"); if (!t) return;
    if (t.dataset.id) { const a = getApplicant(t.dataset.id); choose(a.id, applicantName(a)); }
    else if (t.dataset.new) {
      const sp = PhoneContacts.splitName(q.value.trim()), nm = contactNames({ name: q.value.trim(), ...sp });
      const rec = { id: uid(), firstName: nm.first, lastName: nm.last, firstNameEn: nm.firstEn, lastNameEn: nm.lastEn, phone: "", createdAt: nowIso() };
      await storePut("applicants", rec); await refreshAll();
      choose(rec.id, applicantName(rec)); toast("متقاضی جدید ساخته شد");
    }
  });
  q.addEventListener("blur", () => { setTimeout(() => { list.hidden = true; }, 120); });
  if (hid.value) q.classList.add("picked");
}
function applicantOptions(selectedId) {
  return DATA.applicants
    .sort((a,b)=>applicantName(a).localeCompare(applicantName(b),"fa"))
    .map(a => `<option value="${a.id}" ${a.id===selectedId?"selected":""}>${esc(applicantName(a))}</option>`).join("");
}
function teacherOptions(selectedId) {
  return `<option value="">—</option>` + DATA.teachers.map(t => `<option value="${t.id}" ${t.id===selectedId?"selected":""}>${esc(t.name)}</option>`).join("");
}
function referrerOptions(selectedId) {
  return `<option value="">—</option>` + DATA.referrers.map(r => `<option value="${r.id}" ${r.id===selectedId?"selected":""}>${esc(r.name)}</option>`).join("");
}
function examTypeOptions(selected) {
  const sel = (selected || "").trim().toLowerCase();
  let names = DATA.examTypes.map(t => t.name);
  // keep a value that is not in the list (e.g. old data) instead of silently changing it
  if (selected && !names.some(n => n.trim().toLowerCase() === sel)) names = [selected, ...names];
  return names.map(n => `<option value="${esc(n)}" ${n.trim().toLowerCase()===sel?"selected":""}>${esc(n)}</option>`).join("");
}

// scores shown in the form: the saved ones, or the old result text read into fields (not saved until «ذخیره»)
function formScores(e) {
  if (Scores.hasScores(e.scores)) return e.scores;
  return (e.result && Scores.parseLegacy(e.examType, e.result)) || {};
}
function examFormHtml(e = {}, fixedApplicantId) {
  const dateStr = e.examDateJ ? Jalali.format(...e.examDateJ) : "";
  return `
    <div class="modal-head"><h3>${e.id ? "ویرایش آزمون" : "آزمون جدید"}</h3><span class="head-actions">${e.id ? msgBtn(e) : ""}<button class="icon-btn" id="mClose">✕</button></span></div>
    ${e.id && isStale(e) ? `<div class="alert-card small">🚨 تاریخ این آزمون گذشته؛ وضعیت را مشخص کنید:${quickActionsHtml(e)}</div>` : ""}
    <form id="examForm">
      <label>متقاضی</label>
      ${fixedApplicantId
        ? `<input type="hidden" name="applicantId" value="${fixedApplicantId}"><input disabled value="${esc(applicantName(getApplicant(fixedApplicantId)))}">`
        : applicantPickerHtml(e.applicantId)}
      <div class="row">
        <div><label>نوع آزمون</label><select name="examType">${examTypeOptions(e.examType)}</select></div>
        <div><label>وضعیت</label><select name="status">
          ${Object.entries(STATUS_LABEL).map(([k,v])=>`<option value="${k}" ${e.status===k?"selected":""}>${v}</option>`).join("")}
        </select></div>
      </div>
      <div class="row date-time">
        <div><label>تاریخ آزمون (شمسی / میلادی)</label>${DatePick.html("examDateJStr", dateStr)}</div>
        <div><label>ساعت</label><div class="copy-field"><input name="examTime" type="time" value="${esc(e.examTime||"")}"><button type="button" class="btn secondary dp-x" data-clear-input="examTime" aria-label="پاک کردن ساعت">✕</button></div></div>
      </div>
      <div class="row">
        <div><label>استاد</label><select name="teacherId">${teacherOptions(e.teacherId)}</select></div>
        <div><label>معرف</label><select name="referrerId">${referrerOptions(e.referrerId)}</select></div>
      </div>
      <div class="row">
        <div><label>نام کاربری (سایت آزمون)</label><div class="copy-field"><input name="accountUser" dir="ltr" autocomplete="off" value="${esc(e.accountUser||"")}"><button type="button" class="btn sm ghost" data-copy-input="accountUser">کپی</button></div></div>
        <div><label>رمز عبور</label><div class="copy-field"><input name="accountPass" dir="ltr" autocomplete="off" value="${esc(e.accountPass||"")}"><button type="button" class="btn sm ghost" data-copy-input="accountPass">کپی</button></div></div>
      </div>
      <label>مبلغ دریافتی</label><div class="copy-field"><input name="amount" type="text" inputmode="numeric" dir="ltr" value="${Number(e.amount) ? fmtMoney(e.amount) : ""}"><select name="currency" class="cur-sel"><option value="">تومان</option><option value="usd" ${isUsd(e) ? "selected" : ""}>دلار</option></select></div>
      <label>سهم معرف <span class="small muted">(به همان واحد مبلغ)</span></label><input name="referrerFee" type="text" inputmode="numeric" dir="ltr" value="${Number(e.referrerFee) ? fmtMoney(e.referrerFee) : ""}">
      <div id="scoreBox">${Scores.formHtml(e.examType || DATA.examTypes[0]?.name, formScores(e))}</div>
      <div id="scoreHint" class="hint-card small" hidden></div>
      <label>نتیجه (متن آزاد)</label><input name="result" value="${esc(e.result||"")}">
      <div id="clashBox" class="small" hidden></div>
      <label>توضیحات</label><textarea name="notes">${esc(e.notes||"")}</textarea>
      <div class="modal-actions">
        <button type="submit" class="btn block">ذخیره</button>
        ${e.id ? `<button type="button" class="btn danger block" id="mDelete">حذف</button>` : ""}
      </div>
    </form>`;
}

function openExamForm(id, fixedApplicantId, defaults, preset) {
  const e = id ? DATA.exams.find(x => x.id === id) || {} : { ...(defaults || {}) };
  openModal(examFormHtml(e, fixedApplicantId));
  $("#mClose").onclick = closeModal;
  const form = $("#examForm");
  wireApplicantPicker(form);
  wireExamAccount(form, e);
  wireExamScores(form, e, fixedApplicantId);
  if (preset?.status) form.querySelector('[name="status"]').value = preset.status;
  if (preset?.focusDate) { const d = form.querySelector('[name="examDateJStr"]'); d?.scrollIntoView?.({ block: "center" }); d?.click(); }
  $("#examForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const dateStrRaw = fd.get("examDateJStr").trim();
    const parsed = Jalali.parse(dateStrRaw);
    const prevDate = e.examDateJ ? Jalali.format(...e.examDateJ) : null;
    if (dateStrRaw && !parsed) { toast("تاریخ نامعتبر است (مثال: 1405/08/20)"); return; }
    if (parsed && Math.abs(parsed[0] - Jalali.fromDate(new Date())[0]) > 2 &&
        !confirm(`سال ${parsed[0]} با امسال فاصلهٔ زیادی دارد. درست است؟`)) return;
    // score fields; if empty, a result typed the old way ("5=5.5/6/3.5/5.5") fills them
    let scores = Scores.collect(fd.get("examType"), ev.target);
    if (!Scores.hasScores(scores)) scores = Scores.parseLegacy(fd.get("examType"), fd.get("result")) || {};
    const rec = {
      id: e.id || uid(),
      applicantId: fixedApplicantId || fd.get("applicantId"),
      examType: fd.get("examType"),
      status: fd.get("status"),
      examDateJ: parsed || null,
      examTime: fd.get("examTime") || "",
      teacherId: fd.get("teacherId") || "",
      referrerId: fd.get("referrerId") || "",
      amount: parseMoney(fd.get("amount")),
      referrerFee: parseMoney(fd.get("referrerFee")),
      currency: fd.get("currency") || "",
      result: fd.get("result").trim(),
      scores,
      notified: e.notified || {},
      accountUser: fd.get("accountUser").trim(),
      accountPass: fd.get("accountPass").trim(),
      notes: fd.get("notes").trim(),
      history: e.history || [],
      createdAt: e.createdAt || nowIso(),
    };
    if (prevDate && parsed && Jalali.format(...parsed) !== prevDate) {
      rec.history.push({ at: nowIso(), previousDate: prevDate });
      if (rec.status === "upcoming") rec.status = "rescheduled";
    }
    if (!rec.applicantId) { toast("لطفاً متقاضی را انتخاب کنید (از لیست جستجو انتخاب کن)"); return; }
    // open status with an already-past date: offer to mark it as taken (only when status/date was just touched)
    if (isStale(rec) && (!e.id || e.status !== rec.status || prevDate !== Jalali.format(...parsed)) &&
        confirm("تاریخ این آزمون گذشته است. وضعیت به «آزمون داده» تغییر کند؟\n(انصراف = همان وضعیت فعلی بماند)")) rec.status = "done";
    // duplicate / conflict: warn only when it is new (date, time, teacher, applicant or type just set)
    const touched = !e.id || ["applicantId", "examType", "examTime", "teacherId", "status"].some(k => (e[k] || "") !== (rec[k] || "")) || prevDate !== (parsed ? Jalali.format(...parsed) : null);
    const clashes = touched ? clashesOf(rec) : [];
    if (clashes.length && !confirm("⚠️ " + clashes.map(c => `${c.why} (${applicantName(getApplicant(c.e.applicantId))} — ${c.e.examType || ""} ${c.e.examTime || ""})`).join("\n") + "\n\nبا این حال ذخیره شود؟")) return;
    await storePut("exams", rec);
    await refreshAll();
    closeModal(); toast(successNoPay(rec) ? "ذخیره شد — ⚠️ وضعیت موفق است ولی مبلغ ثبت نشده" : "ذخیره شد");
    renderExams(); renderDashboard();
  });
  if (e.id) $("#mDelete").onclick = () => {
    confirmDialog("این آزمون لغو شود یا کاملاً حذف شود؟ (پیشنهاد: به‌جای حذف، وضعیت را «لغوشده» کنید)", async () => {
      await storeDelete("exams", e.id);
      await refreshAll(); closeModal(); toast("حذف شد"); renderExams(); renderDashboard();
    });
  };
}

// exam-site account: TOEFL and GRE share one ETS account; other types match by name
const accountKind = (t) => (/toefl|gre/i.test(t || "") ? "ets" : String(t || "").trim().toLowerCase());
function wireExamAccount(f, e) {
  f.addEventListener("click", (ev) => {
    const c = ev.target.closest("[data-clear-input]");
    if (c) { f.querySelector(`[name="${c.dataset.clearInput}"]`).value = ""; return; }
    const tm = ev.target.closest('input[type="time"]');
    if (tm) { try { tm.showPicker?.(); } catch (_) {} return; }
    const b = ev.target.closest("[data-copy-input]"); if (!b) return;
    const v = f.querySelector(`[name="${b.dataset.copyInput}"]`).value; if (!v) return;
    navigator.clipboard?.writeText(v).then(() => toast("کپی شد")).catch(() => toast("کپی نشد"));
  });
  if (e.id) return; // only a new exam is pre-filled
  const fill = () => {
    const appId = f.querySelector('[name="applicantId"]').value, kind = accountKind(f.querySelector('[name="examType"]').value);
    const u = f.querySelector('[name="accountUser"]'), pw = f.querySelector('[name="accountPass"]');
    if (!appId || u.value || pw.value) return;
    const prev = latestExam(DATA.exams.filter(x => x.applicantId === appId && accountKind(x.examType) === kind && (x.accountUser || x.accountPass)));
    if (prev) { u.value = prev.accountUser || ""; pw.value = prev.accountPass || ""; }
  };
  f.addEventListener("change", (ev) => { if (ev.target.name === "examType" || ev.target.name === "applicantId") fill(); });
  fill();
}

// score fields follow the exam type; entering a score suggests «موفق» / «ناموفق»; clashes are shown live
function wireExamScores(f, e, fixedApplicantId) {
  const typeSel = f.querySelector('[name="examType"]'), statusSel = f.querySelector('[name="status"]');
  let type = typeSel.value;
  Scores.wire(() => type, f);
  typeSel.addEventListener("change", () => {
    const keep = Scores.collect(type, f);
    type = typeSel.value;
    $("#scoreBox", f).innerHTML = Scores.formHtml(type, Scores.schemeOf(type) === Scores.schemeOf(e.examType) ? keep : (type === e.examType ? formScores(e) : {}));
    hint();
  });
  const hint = () => {
    const box = $("#scoreHint", f), has = Scores.hasScores(Scores.collect(type, f));
    const show = has && !["success", "failed", "cancelled", "cancelled_by", "banned"].includes(statusSel.value);
    box.hidden = !show;
    box.innerHTML = show ? `📊 نمره وارد شد؛ وضعیت را مشخص کنید: <button type="button" class="btn sm" data-set-status="success">🎉 موفق</button> <button type="button" class="btn sm secondary" data-set-status="failed">ناموفق</button>` : "";
  };
  const clash = () => {
    const box = $("#clashBox", f), fd = new FormData(f);
    const rec = { id: e.id, applicantId: fixedApplicantId || fd.get("applicantId"), examType: fd.get("examType"), status: fd.get("status"),
      examDateJ: Jalali.parse((fd.get("examDateJStr") || "").trim()), examTime: fd.get("examTime"), teacherId: fd.get("teacherId") };
    const list = rec.applicantId || rec.teacherId ? clashesOf(rec) : [];
    box.hidden = !list.length;
    box.innerHTML = list.map(c => `⚠️ ${esc(c.why)}: ${esc(applicantName(getApplicant(c.e.applicantId)))} — ${esc(c.e.examType || "")} ${esc(c.e.examTime || "")}`).join("<br>");
  };
  f.addEventListener("input", (ev) => { if (ev.target.name?.startsWith("sc_")) hint(); });
  f.addEventListener("change", (ev) => { if (ev.target.name === "status") hint(); if (["applicantId", "examType", "examDateJStr", "examTime", "teacherId", "status"].includes(ev.target.name)) clash(); });
  f.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-set-status]"); if (!b) return;
    statusSel.value = b.dataset.setStatus; hint(); toast(`وضعیت: ${STATUS_LABEL[b.dataset.setStatus]} (با «ذخیره» ثبت می‌شود)`);
  });
  hint(); clash();
}

function openExamModal(id) {
  openExamForm(id);
}

/* ---------------------------------------------------------------------- */
/* CALENDAR                                                                */
/* ---------------------------------------------------------------------- */
let calJY, calJM, calSelectedDay;
function renderCalendar() {
  if (!calJY) {
    const t = Jalali.fromDate(new Date());
    calJY = t[0]; calJM = t[1]; calSelectedDay = null; // null = the whole month is listed below the grid
  }
  const todayJ = Jalali.fromDate(new Date());
  const daysInMonth = Jalali.jalMonthLength(calJY, calJM);
  if (calSelectedDay && calSelectedDay > daysInMonth) calSelectedDay = null;
  $("#calTitle").textContent = `${Jalali.MONTH_NAMES[calJM-1]} ${String(calJY).replace(/\d/g, d => "۰۱۲۳۴۵۶۷۸۹"[d])}`;
  const firstOfMonthDate = Jalali.toDate(calJY, calJM, 1);
  const lastOfMonthDate = Jalali.toDate(calJY, calJM, daysInMonth);
  const GM = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  $("#calTitleG").textContent = firstOfMonthDate.getMonth() === lastOfMonthDate.getMonth()
    ? `${GM[firstOfMonthDate.getMonth()]} ${firstOfMonthDate.getFullYear()}`
    : `${GM[firstOfMonthDate.getMonth()]} – ${GM[lastOfMonthDate.getMonth()]} ${lastOfMonthDate.getFullYear()}`;
  const leading = (firstOfMonthDate.getDay() + 1) % 7;
  const examsByDay = {};
  DATA.exams.forEach(e => {
    if (e.examDateJ && e.examDateJ[0] === calJY && e.examDateJ[1] === calJM) {
      const d = e.examDateJ[2];
      (examsByDay[d] = examsByDay[d] || []).push(e);
    }
  });
  const monthTotal = Object.values(examsByDay).reduce((sum, day) => sum + day.length, 0);
  $("#monthExamCount").textContent = `${monthTotal.toLocaleString("fa-IR")} آزمون`;
  const dows = ["ش","ی","د","س","چ","پ","ج"];
  let html = dows.map(d => `<div class="dow">${d}</div>`).join("");
  for (let i = 0; i < leading; i++) html += `<div class="day empty"></div>`;
  for (let d = 1; d <= daysInMonth; d++) {
    const isToday = todayJ[0]===calJY && todayJ[1]===calJM && todayJ[2]===d;
    const list = examsByDay[d] || [];
    const hasAny = list.length > 0;
    const kinds = list.map(e => STATUS_KIND[e.status] || "open");
    const colorClass = !hasAny ? "" : kinds.every(k => k === "bad") ? "bad" : kinds.includes("open") ? "open" : kinds.includes("hold") ? "hold" : "past";
    html += `<button type="button" class="day ${isToday?"today":""} ${hasAny?"has-exam":""} ${calSelectedDay===d?"selected":""}" data-day="${d}" aria-label="${d} ${list.length ? "، " + list.length + " آزمون" : ""}">
      <span>${d.toLocaleString("fa-IR")}</span><small dir="ltr">${new Date(firstOfMonthDate.getFullYear(), firstOfMonthDate.getMonth(), firstOfMonthDate.getDate() + d - 1).getDate()}</small>${hasAny ? `<span class="dot ${colorClass}" style="background:${{open:"#0f766e",past:"#22c55e",hold:"#f59e0b",bad:"#e11d48"}[colorClass]}"></span>` : ""}
    </button>`;
  }
  $("#calGrid").innerHTML = html;
  // tap a day: only that day below; tap it again (or «کل ماه») for the whole month
  $$(".day[data-day]", $("#calGrid")).forEach(el => el.addEventListener("click", () => {
    const d = Number(el.dataset.day);
    calSelectedDay = calSelectedDay === d ? null : d;
    renderCalendar();
  }));
  const faY = faNum(calJY);
  if (!calSelectedDay) {
    const all = Object.values(examsByDay).flat().sort((x, y) => examSortKey(x) - examSortKey(y));
    $("#calSelectedTitle").textContent = `آزمون‌های ${Jalali.MONTH_NAMES[calJM-1]} ${faY}`;
    $("#calSelectedCount").textContent = `${all.length.toLocaleString("fa-IR")} آزمون`;
    $("#calDayExams").innerHTML = all.length ? calSummaryRows(all) : `<div class="empty">در این ماه آزمونی ثبت نشده است.</div>`;
    return;
  }
  const selected = examsByDay[calSelectedDay] || [];
  const dateLabel = `${calSelectedDay.toLocaleString("fa-IR")} ${Jalali.MONTH_NAMES[calJM-1]} ${faY}`;
  const selG = new Date(firstOfMonthDate.getFullYear(), firstOfMonthDate.getMonth(), firstOfMonthDate.getDate() + calSelectedDay - 1);
  $("#calSelectedTitle").innerHTML = `${esc(dateLabel)} · <bdi dir="ltr">${selG.getFullYear()}-${String(selG.getMonth()+1).padStart(2,"0")}-${String(selG.getDate()).padStart(2,"0")}</bdi>`;
  $("#calSelectedCount").innerHTML = `${selected.length.toLocaleString("fa-IR")} آزمون <button type="button" class="btn sm secondary" id="calShowMonth">کل ماه</button>`;
  selected.sort((x,y) => examSortKey(x)-examSortKey(y));
  $("#calDayExams").innerHTML = selected.length ? calSummaryRows(selected) : `<div class="empty">برای این روز آزمونی ثبت نشده است.</div>`;
}
// one short line per exam: day (and weekday), time, applicant — type, status
function calSummaryRows(list) {
  return list.map(e => {
    const [y, m, d] = e.examDateJ, wd = FA_WEEKDAY[Jalali.toDate(y, m, d).getDay()];
    return `<div class="list-item cal-row" data-open-exam="${e.id}">
      <div class="cal-when"><b>${faNum(d)}</b><small>${wd}</small>${e.examTime ? `<small dir="ltr">${faNum(e.examTime)}</small>` : ""}</div>
      <div class="main"><div class="title">${esc(applicantName(getApplicant(e.applicantId)))}</div>
        <div class="sub">${esc(e.examType || "")}${e.teacherId ? " · " + esc(getTeacher(e.teacherId)?.name || "") : ""}${scoreText(e) ? ` · <bdi dir="ltr">${esc(scoreText(e))}</bdi>` : ""}</div></div>
      ${chipHtml(e)}
    </div>`;
  }).join("");
}
$("#calSelectedCount").addEventListener("click", (e) => { if (e.target.closest("#calShowMonth")) { calSelectedDay = null; renderCalendar(); } });
$("#calPrev").addEventListener("click", () => { calJM--; if (calJM<1){calJM=12;calJY--;} calSelectedDay = null; renderCalendar(); });
$("#calNext").addEventListener("click", () => { calJM++; if (calJM>12){calJM=1;calJY++;} calSelectedDay = null; renderCalendar(); });

/* ---------------------------------------------------------------------- */
/* REPORTS                                                                 */
/* ---------------------------------------------------------------------- */
$("#repFromBox").innerHTML = DatePick.html("repFromJ", "", { id: "repFrom", placeholder: "1405/01/01" });
$("#repToBox").innerHTML = DatePick.html("repToJ", "", { id: "repTo", placeholder: "1405/12/29" });
DatePick.wire(document);
function renderReportsSetup() {
  $("#repType").innerHTML = `<option value="">همه</option>` + DATA.examTypes.map(t=>`<option value="${esc(t.name)}">${esc(t.name)}</option>`).join("");
  $("#repTeacher").innerHTML = `<option value="">همه</option>` + DATA.teachers.map(t=>`<option value="${t.id}">${esc(t.name)}</option>`).join("");
  $("#repReferrer").innerHTML = `<option value="">همه</option>` + DATA.referrers.map(r=>`<option value="${r.id}">${esc(r.name)}</option>`).join("");
}
function jalaliValue(j) { return j ? j[0]*10000+j[1]*100+j[2] : null; }
let lastReportRows = [];
function runReport() {
  const fromP = Jalali.parse($("#repFrom").value);
  const toP = Jalali.parse($("#repTo").value);
  const type = $("#repType").value, status = $("#repStatus").value, teacherId = $("#repTeacher").value, referrerId = $("#repReferrer").value;
  let list = DATA.exams.filter(e => {
    if (type && (e.examType || "").trim().toLowerCase() !== type.trim().toLowerCase()) return false;
    if (status && e.status !== status) return false;
    if (teacherId && e.teacherId !== teacherId) return false;
    if (referrerId && e.referrerId !== referrerId) return false;
    if (fromP && (!e.examDateJ || jalaliValue(e.examDateJ) < jalaliValue(fromP))) return false;
    if (toP && (!e.examDateJ || jalaliValue(e.examDateJ) > jalaliValue(toP))) return false;
    return true;
  }).sort((a,b)=>examSortKey(a)-examSortKey(b));
  lastReportRows = list;
  const totalAmount = list.filter(e=>!isUsd(e)).reduce((s,e)=>s+(Number(e.amount)||0),0);
  const totalUsd = list.filter(isUsd).reduce((s,e)=>s+(Number(e.amount)||0),0);
  $("#reportSummary").textContent = `تعداد: ${list.length} | مجموع دریافتی: ${fmtMoney(totalAmount)} تومان` + (totalUsd ? ` + ${fmtMoney(totalUsd)} دلار` : "");
  renderDebts(list);
  $("#reportTable thead").innerHTML = `<tr><th>متقاضی</th><th>نوع</th><th>تاریخ شمسی</th><th>تاریخ میلادی</th><th>وضعیت</th><th>استاد</th><th>معرف</th><th>مبلغ</th><th>نتیجه</th></tr>`;
  $("#reportTable tbody").innerHTML = list.map(e => `<tr>
    <td>${esc(applicantName(getApplicant(e.applicantId)))}</td>
    <td>${esc(e.examType||"")}</td>
    <td>${e.examDateJ?esc(Jalali.format(...e.examDateJ)):""}</td>
    <td dir="ltr">${e.examDateJ?gregStr(e.examDateJ):""}</td>
    <td>${STATUS_LABEL[e.status]||""}</td>
    <td>${esc(getTeacher(e.teacherId)?.name||"")}</td>
    <td>${esc(getReferrer(e.referrerId)?.name||"")}</td>
    <td>${Number(e.amount) ? moneyText(e) : ""}</td>
    <td>${scoreText(e) ? `<bdi dir="ltr">${esc(scoreText(e))}</bdi>` : esc(e.result||"")}</td>
  </tr>`).join("");
}
/* amounts per referrer and per teacher (what each owes) for the exams in the report; cancelled/banned are left out */
function debtTotals(list, key, getName) {
  const m = new Map();
  for (const e of list) {
    if (isBad(e) || !Number(e.amount)) continue;
    const id = e[key] || "";
    const row = m.get(id) || { name: id ? getName(id) || "؟" : "— بدون نام —", n: 0, toman: 0, usd: 0, feeToman: 0, feeUsd: 0 };
    row.n++; row[isUsd(e) ? "usd" : "toman"] += Number(e.amount);
    if (key === "referrerId" && Number(e.referrerFee)) row[isUsd(e) ? "feeUsd" : "feeToman"] = (row[isUsd(e) ? "feeUsd" : "feeToman"] || 0) + Number(e.referrerFee);
    m.set(id, row);
  }
  return [...m.values()].sort((a, b) => b.toman - a.toman || b.usd - a.usd);
}
function renderDebts(list) {
  // referrers also get their share («سهم معرف») per currency
  const feeText = (r) => [r.feeToman ? fmtMoney(r.feeToman) + " تومان" : "", r.feeUsd ? fmtMoney(r.feeUsd) + " دلار" : ""].filter(Boolean).join(" + ");
  const table = (title, rows, fee) => rows.length ? `<h3>${title}</h3><div class="table-wrap"><table><thead><tr><th>نام</th><th>تعداد</th><th>تومان</th><th>دلار</th>${fee ? "<th>سهم معرف</th>" : ""}</tr></thead><tbody>
    ${rows.map(r => `<tr><td>${esc(r.name)}</td><td>${r.n.toLocaleString("fa-IR")}</td><td dir="ltr">${r.toman ? fmtMoney(r.toman) : ""}</td><td dir="ltr">${r.usd ? fmtMoney(r.usd) : ""}</td>${fee ? `<td>${feeText(r)}</td>` : ""}</tr>`).join("")}</tbody></table></div>` : "";
  $("#reportDebts").innerHTML = table("💰 جمع مبلغ (بدهی) هر معرف", debtTotals(list, "referrerId", id => getReferrer(id)?.name), true)
    + table("💰 جمع مبلغ (بدهی) هر استاد", debtTotals(list, "teacherId", id => getTeacher(id)?.name));
}
$("#btnRunReport").addEventListener("click", runReport);

function loadSheetJs() {
  return new Promise((resolve, reject) => {
    if (window.XLSX) return resolve();
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js";
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("offline"));
    document.head.appendChild(s);
  });
}
$("#btnExportExcel").addEventListener("click", async () => {
  if (!lastReportRows.length) { toast("ابتدا گزارش را نمایش دهید"); return; }
  const rows = lastReportRows.map(e => ({
    "متقاضی": applicantName(getApplicant(e.applicantId)),
    "نام انگلیسی": applicantNameEn(getApplicant(e.applicantId)),
    "نوع آزمون": e.examType || "",
    "تاریخ شمسی": e.examDateJ ? Jalali.format(...e.examDateJ) : "",
    "تاریخ میلادی": e.examDateJ ? gregStr(e.examDateJ) : "",
    "وضعیت": STATUS_LABEL[e.status] || "",
    "استاد": getTeacher(e.teacherId)?.name || "",
    "معرف": getReferrer(e.referrerId)?.name || "",
    "مبلغ": e.amount || 0,
    "سهم معرف": e.referrerFee || 0,
    "واحد": isUsd(e) ? "دلار" : "تومان",
    "نمره": Scores.mainScore(e.examType, e.scores) ?? "",
    "جزئیات نمره": scoreText(e),
    "نتیجه": e.result || "",
    "نام کاربری": e.accountUser || "",
    "رمز عبور": e.accountPass || "",
    "توضیحات": e.notes || "",
  }));
  try {
    await loadSheetJs();
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "گزارش");
    XLSX.writeFile(wb, `examhub-report-${Date.now()}.xlsx`);
  } catch {
    // Offline fallback: CSV with UTF-8 BOM so Persian text opens correctly in Excel
    const headers = Object.keys(rows[0]);
    const csv = "﻿" + [headers.join(",")].concat(
      rows.map(r => headers.map(h => `"${String(r[h]).replace(/"/g,'""')}"`).join(","))
    ).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
    a.download = `examhub-report-${Date.now()}.csv`; a.click();
    toast("اتصال اینترنت نبود؛ خروجی CSV ساخته شد");
  }
});

/* ---------------------------------------------------------------------- */
/* TELEGRAM MESSAGE TEMPLATES                                             */
/* ---------------------------------------------------------------------- */
function renderMessagesSetup() {
  const q = ($("#msgSearch")?.value || "").trim();
  const list = [...DATA.exams].sort((a,b)=>examSortKey(b)-examSortKey(a))
    .filter(e => matchQ(q, applicantName(getApplicant(e.applicantId)), getApplicant(e.applicantId)?.phone, e.examType, getTeacher(e.teacherId)?.name));
  const keep = $("#msgExamSelect").value;
  $("#msgExamSelect").innerHTML = `<option value="">— یک آزمون انتخاب کنید${q ? ` (${list.length.toLocaleString("fa-IR")} نتیجه)` : ""} —</option>` + list.map(e => {
    const a = getApplicant(e.applicantId);
    const dateStr = e.examDateJ ? Jalali.format(...e.examDateJ) : "بدون تاریخ";
    return `<option value="${e.id}">${esc(applicantName(a))} — ${esc(e.examType||"")} — ${esc(dateStr)}</option>`;
  }).join("");
  if (keep && list.some(e => e.id === keep)) $("#msgExamSelect").value = keep; else $("#msgArea").style.display = "none";
}
$("#msgSearch")?.addEventListener("input", renderMessagesSetup);
/* Message text: weekday + Shamsi + Gregorian date, emoji-rich, the way Mahdi writes on Telegram.
   kind: auto (by status) | dayBefore | morning | score */
const FA_WEEKDAY = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنج‌شنبه", "جمعه", "شنبه"];
const EN_WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const EN_MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const faNum = (v) => String(v).replace(/\d/g, d => "۰۱۲۳۴۵۶۷۸۹"[d]);
function examDateLines(e) {
  if (!e.examDateJ) return ["📅 تاریخ: هنوز مشخص نشده"];
  const [y, m, d] = e.examDateJ, g = Jalali.toDate(y, m, d);
  return [
    `📅 ${FA_WEEKDAY[g.getDay()]} ${faNum(d)} ${Jalali.MONTH_NAMES[m - 1]} ${faNum(y)}`,
    `🗓 ${EN_WEEKDAY[g.getDay()]}, ${g.getDate()} ${EN_MONTH[g.getMonth()]} ${g.getFullYear()}`,
  ];
}
function buildMessages(e, kind = "auto") {
  const a = getApplicant(e.applicantId), t = getTeacher(e.teacherId), r = getReferrer(e.referrerId);
  const name = applicantName(a), type = e.examType || "", sc = scoreText(e);
  const st = STATUS_KIND[e.status];
  if (kind === "auto") {
    const dd = daysUntil(e), waiting = OVERDUE_STATUSES.includes(e.status);
    kind = ["success", "failed"].includes(e.status) || (st === "past" && (sc || e.result)) ? "score"
      : waiting && dd === 1 ? "dayBefore" : waiting && dd === 0 ? "morning" : "info";
  }
  const when = [...examDateLines(e), e.examTime ? `⏰ ساعت: ${faNum(e.examTime)}` : ""].filter(Boolean);
  const result = sc ? `📊 نمره: ${sc}` : e.result ? `📊 نتیجه: ${e.result}` : "";
  const center = /center|مرکز/i.test(type);
  /* The applicant (داوطلب) gets a formal message (Mahdi, Dec 2026): «شما», no casual wording, emojis only on the
     detail lines. Layout kept from his sample: greeting, intro, details, two tips (ready early, passport), wish. */
  const tips = center
    ? ["✅ خواهشمند است ۳۰ دقیقه پیش از شروع آزمون در محل آزمون حضور داشته باشید.", "🛂 لطفاً گذرنامهٔ خود را همراه داشته باشید."]
    : ["✅ خواهشمند است ۳۰ دقیقه پیش از شروع آزمون آماده باشید.", "🛂 لطفاً گذرنامهٔ خود را در دسترس داشته باشید."];
  const WISH = "با آرزوی موفقیت 🌹";
  let intro, outro, body = [];
  if (kind === "dayBefore") { intro = `یادآوری می‌شود که آزمون ${type} شما فردا برگزار خواهد شد. جزئیات آزمون به شرح زیر است:`; body = tips; outro = "خواهشمند است امشب به‌خوبی استراحت کنید.\n" + WISH; }
  else if (kind === "morning") { intro = `آزمون ${type} شما امروز برگزار می‌شود. جزئیات آزمون به شرح زیر است:`; body = tips; outro = WISH; }
  else if (kind === "score") {
    if (e.status === "success") { intro = `با کمال مسرت، نتیجهٔ آزمون ${type} شما اعلام شد. این موفقیت را صمیمانه به شما تبریک عرض می‌کنیم.`; outro = "با احترام"; }
    else if (e.status === "failed") { intro = `نتیجهٔ آزمون ${type} شما اعلام شد و به شرح زیر است:`; outro = "در صورت تمایل برای ثبت‌نام مجدد، در خدمت شما هستیم.\nبا احترام"; }
    else { intro = `نتیجهٔ آزمون ${type} شما به شرح زیر است:`; outro = "در صورت هرگونه پرسش، در خدمت شما هستیم.\nبا احترام"; }
  } else { intro = "جزئیات آزمون شما به شرح زیر است:"; body = isOpen(e) || e.status === "requested" ? tips : []; outro = WISH; }

  // null = line left out, "" = blank line; tidy() drops doubled blanks
  const tidy = (lines) => lines.filter(l => l !== null && l !== undefined)
    .filter((l, i, arr) => l !== "" || (i > 0 && arr[i - 1] !== "")).join("\n").trim();
  const opt = (v) => v || null;
  const applicant = tidy([
    "با سلام و احترام", `${name} گرامی`, "", intro, "",
    `📝 آزمون: ${type}`, ...when, `📌 وضعیت: ${STATUS_LABEL[e.status] || ""}`, opt(result),
    "", ...body, "", outro,
  ]);
  const teacher = t ? tidy([
    `سلام استاد ${t.name} عزیز 🌷`,
    kind === "dayBefore" ? "⏰ یادآوری آزمون فردا" : kind === "morning" ? "☀️ یادآوری آزمون امروز" : kind === "score" ? "📩 نتیجهٔ آزمون" : "📝 مشخصات آزمون",
    "",
    `👤 متقاضی: ${name}${applicantNameEn(a) && a?.firstName ? ` (${applicantNameEn(a)})` : ""}`,
    `📚 نوع آزمون: ${type}`, ...when, opt(result),
    opt(e.notes && `📝 توضیحات: ${e.notes}`), "", "🙏 ممنون از همکاری‌تون",
  ]) : "استادی برای این آزمون انتخاب نشده است.";
  const referrer = r ? tidy([
    `سلام ${r.name} عزیز 🌺`, "",
    `👤 متقاضی معرفی‌شده: ${name}`, `📚 آزمون: ${type}`, ...when,
    `📌 وضعیت: ${STATUS_LABEL[e.status] || ""}`, opt(result),
    opt(Number(e.amount) && `💰 مبلغ: ${moneyText(e)}`), "", "🙏 ممنون از معرفی‌تون 💐",
  ]) : "معرفی برای این آزمون ثبت نشده است.";
  return { applicant, teacher, referrer };
}
// «ارسال شد» ticks on the messages page (applicant and teacher), same marks as the reminders card
function syncSentBoxes() {
  const e = DATA.exams.find(x => x.id === $("#msgExamSelect").value);
  for (const [w, sel] of [["a", "#sentA"], ["t", "#sentT"]]) {
    const box = $(sel); if (!box) continue;
    box.disabled = !e || !e.examDateJ || (w === "t" && !e.teacherId);
    box.checked = !!e && isNotified(e, w);
  }
}
$("#sentA")?.addEventListener("change", (ev) => setNotified($("#msgExamSelect").value, "a", ev.target.checked));
$("#sentT")?.addEventListener("change", (ev) => setNotified($("#msgExamSelect").value, "t", ev.target.checked));
function showMessages() {
  const id = $("#msgExamSelect").value;
  if (!id) { $("#msgArea").style.display = "none"; return; }
  const e = DATA.exams.find(x => x.id === id);
  if (!e) return;
  const m = buildMessages(e, $("#msgKind").value);
  $("#msgApplicant").value = m.applicant;
  $("#msgTeacher").value = m.teacher;
  $("#msgReferrer").value = m.referrer;
  $("#msgArea").style.display = "block";
  syncSentBoxes();
}
$("#msgExamSelect").addEventListener("change", showMessages);
// jump from an exam straight to its messages (type «بر اساس وضعیت»)
function openMessagesFor(id) {
  if (!DATA.exams.some(x => x.id === id)) return;
  if ($("#modalOverlay").classList.contains("open")) closeModal();
  pageStack = [];
  $("#msgSearch").value = "";
  showView("settings");
  setSettingsTab("messages");
  $("#msgExamSelect").value = id;
  $("#msgKind").value = "auto";
  showMessages();
  $("#msgArea").scrollIntoView?.({ block: "start" });
}
$("#msgKind").addEventListener("change", showMessages);
// «اشتراک»: the phone's share sheet (send with any app); where there is none, copy instead
document.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-share]");
  if (!btn) return;
  const text = $("#" + btn.dataset.share)?.value || "";
  if (!text) return;
  const ok = await shareText(text);
  const who = { msgApplicant: "a", msgTeacher: "t" }[btn.dataset.share], id = $("#msgExamSelect").value;
  const ex = DATA.exams.find(x => x.id === id);
  if (ok && who && ex?.examDateJ && !isNotified(ex, who)) setNotified(id, who, true);
});
document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-copy]");
  if (!btn) return;
  const ta = $("#" + btn.dataset.copy);
  navigator.clipboard?.writeText(ta.value).then(() => toast("کپی شد")).catch(() => {
    ta.select(); document.execCommand("copy"); toast("کپی شد");
  });
});

/* ---------------------------------------------------------------------- */
/* SETTINGS: teachers / referrers / exam types / backup                   */
/* ---------------------------------------------------------------------- */
const typeKey = (s) => (s || "").trim().toLowerCase();
const typeUseCount = (name) => DATA.exams.filter(x => typeKey(x.examType) === typeKey(name)).length;
function renderSettings() {
  $("#examTypesList").innerHTML = DATA.examTypes.length ? DATA.examTypes.map(t => `
    <div class="list-item">
      <div class="main"><div class="title">${esc(t.name)}</div><div class="sub">${typeUseCount(t.name).toLocaleString("fa-IR")} آزمون</div></div>
      <div><button class="btn ghost sm" data-edit-examtype="${t.id}">ویرایش</button><button class="btn ghost sm" data-del-examtype="${t.id}">حذف</button></div>
    </div>`).join("") : `<div class="empty">نوع آزمونی ثبت نشده.</div>`;

  renderSyncCard();
  metaGet("lastBackupAt").then(v => {
    $("#lastBackupInfo").textContent = v ? `آخرین پشتیبان: ${new Date(v).toLocaleString("fa-IR")}` : "هنوز پشتیبانی تهیه نشده.";
  });
}
document.addEventListener("click", (e) => {
  const et = e.target.closest("[data-edit-teacher]");
  if (et) return openPersonForm("teachers", et.dataset.editTeacher);
  const er = e.target.closest("[data-edit-referrer]");
  if (er) return openPersonForm("referrers", er.dataset.editReferrer);
  const ed = e.target.closest("[data-edit-examtype]");
  if (ed) return openExamTypeRename(ed.dataset.editExamtype);
  const dt = e.target.closest("[data-del-examtype]");
  if (dt) {
    const id = dt.dataset.delExamtype;
    const shown = DATA.examTypes.find(t => t.id === id)?.name || "";
    const name = typeKey(shown);
    const used = typeUseCount(shown);
    if (used) { toast(`${used.toLocaleString("fa-IR")} آزمون از «${shown}» استفاده می‌کنند؛ حذف نمی‌شود. می‌توانید نامش را ویرایش کنید.`); return; }
    confirmDialog("این نوع آزمون حذف شود؟", async () => {
      // remove every entry with this name (older data may hold duplicates)
      for (const t of await storeAll("examTypes")) {
        if (!t.deleted && (t.name || "").trim().toLowerCase() === name) await storeDelete("examTypes", t.id);
      }
      await refreshAll(); renderSettings();
    });
  }
});
/* ---- roles: one person can be applicant + teacher + referrer ---- */
const ROLES = [["applicants", "متقاضی"], ["teachers", "استاد"], ["referrers", "معرف"]];
const last10 = (p) => toLatinDigits(String(p || "")).replace(/\D/g, "").slice(-10);
const nameOfRec = (store, r) => store === "applicants" ? applicantName(r) : (r.name || "");
function findTwin(store, name, phone) {
  const p = last10(phone);
  return DATA[store].find(r => p ? last10(r.phone) === p : normQ(nameOfRec(store, r)).trim() === normQ(name).trim());
}
// checkboxes for the roles in `stores`; the edited record's own role is locked, other roles it already has are ticked (untick = remove)
function rolesHtml(stores, rec, fromStore) {
  return `<label>گروه‌ها <span class="small muted">(یک شخص می‌تواند چند نقش داشته باشد)</span></label>
    <div class="roles">${stores.map(st => {
      const label = ROLES.find(r => r[0] === st)[1];
      const has = rec && fromStore !== st && findTwin(st, nameOfRec(fromStore, rec), rec.phone);
      const on = st === fromStore || !!has;
      return `<label class="role-opt"><input type="checkbox" name="role" value="${st}" ${on ? "checked" : ""} ${fromStore && st === fromStore ? "disabled" : ""} ${has ? `data-twin="${has.id}"` : ""}> ${label}</label>`;
    }).join("")}</div>`;
}
function createRole(store, p) {
  const full = `${p.first || ""} ${p.last || ""}`.trim() || `${p.firstEn || ""} ${p.lastEn || ""}`.trim();
  if (store === "applicants") {
    return storePut("applicants", { id: uid(), firstName: p.first || "", lastName: p.last || "", firstNameEn: p.firstEn || "", lastNameEn: p.lastEn || "", phone: p.phone || "", email: p.email || "", passportNumber: p.passportNumber || "", birthDateJ: p.birthDateJ || "", nationality: p.nationality || "", notes: p.notes || "", createdAt: nowIso() });
  }
  return storePut(store, { id: uid(), name: full, phone: p.phone || "", notes: p.notes || "" });
}
const EXAM_LINK = { applicants: "applicantId", teachers: "teacherId", referrers: "referrerId" };
// edit form: add the person to every newly ticked role, and remove the roles that were unticked
// (a role with exams linked to it is kept, so no exam loses its applicant/teacher/referrer)
async function syncRoles(form, fromStore, p) {
  const added = [], removed = [], kept = [];
  for (const cb of form.querySelectorAll('[name="role"]:not(:disabled)')) {
    const label = ROLES.find(r => r[0] === cb.value)[1], twin = cb.dataset.twin;
    if (cb.checked && !twin) {
      if (findTwin(cb.value, `${p.first || ""} ${p.last || ""}`.trim(), p.phone)) continue;
      await createRole(cb.value, p); added.push(label);
    } else if (!cb.checked && twin) {
      const n = DATA.exams.filter(e => e[EXAM_LINK[cb.value]] === twin).length;
      if (n) { kept.push(`${label} (${n.toLocaleString("fa-IR")} آزمون)`); continue; }
      await storeDelete(cb.value, twin); removed.push(label);
    }
  }
  return "ذخیره شد" + (added.length ? " · افزوده شد: " + added.join("، ") : "") + (removed.length ? " · برداشته شد: " + removed.join("، ") : "")
    + (kept.length ? " · برداشته نشد چون آزمون دارد: " + kept.join("، ") : "");
}
const refreshPeopleViews = () => { renderSettings(); renderTeachers(); renderReferrers(); renderApplicants(); renderDashboard(); };

function openNewPerson(defaultStore) {
  openModal(`
    <div class="modal-head"><h3>شخص جدید</h3><button class="icon-btn" id="mClose">✕</button></div>
    ${contactBarHtml()}
    <form id="newPersonForm">
      <div class="row">
        <div><label>نام</label><input name="first" required></div>
        <div><label>نام خانوادگی</label><input name="last"></div>
      </div>
      <label>شماره تماس</label><input name="phone" inputmode="tel">
      ${rolesHtml(ROLES.map(r => r[0]), null, null).replace(`value="${defaultStore}"`, `value="${defaultStore}" checked`)}
      <div id="appExtra" ${defaultStore === "applicants" ? "" : "hidden"}>
        <div class="row">
          <div><label>نام انگلیسی</label><input name="firstNameEn" dir="ltr"></div>
          <div><label>نام خانوادگی انگلیسی</label><input name="lastNameEn" dir="ltr"></div>
        </div>
        <div class="row">
          <div><label>ایمیل</label><input name="email" type="email"></div>
          <div><label>شماره پاسپورت</label><input name="passportNumber"></div>
        </div>
        <div class="row">
          <div><label>تاریخ تولد (شمسی / میلادی)</label>${DatePick.html("birthDateJ", "", { placeholder: "1370/05/12" })}</div>
          <div><label>ملیت / کشور</label><input name="nationality"></div>
        </div>
      </div>
      <label>توضیحات</label><textarea name="notes"></textarea>
      <div class="modal-actions"><button type="submit" class="btn block">ذخیره</button></div>
    </form>`);
  $("#mClose").onclick = closeModal;
  const f = $("#newPersonForm");
  const syncExtra = () => { $("#appExtra").hidden = !f.querySelector('[name="role"][value="applicants"]').checked; };
  f.querySelectorAll('[name="role"]').forEach(c => c.addEventListener("change", syncExtra));
  wireContactBar((c) => {
    const n = contactNames(c);
    f.querySelector('[name="first"]').value = n.first; f.querySelector('[name="last"]').value = n.last;
    f.querySelector('[name="firstNameEn"]').value = n.firstEn; f.querySelector('[name="lastNameEn"]').value = n.lastEn;
    f.querySelector('[name="phone"]').value = c.mobiles[0] || "";
  });
  f.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(f);
    const roles = fd.getAll("role");
    if (!roles.length) { toast("حداقل یک گروه را تیک بزنید"); return; }
    if (roles.includes("applicants") && !(fd.get("firstNameEn") || "").trim()) { toast("نام انگلیسی متقاضی را بنویسید"); f.querySelector('[name="firstNameEn"]').focus(); return; }
    const p = { first: fd.get("first").trim(), last: (fd.get("last") || "").trim(), firstEn: (fd.get("firstNameEn") || "").trim(), lastEn: (fd.get("lastNameEn") || "").trim(), phone: fd.get("phone").trim(), email: (fd.get("email") || "").trim(),
      passportNumber: (fd.get("passportNumber") || "").trim(), birthDateJ: (fd.get("birthDateJ") || "").trim(), nationality: (fd.get("nationality") || "").trim(), notes: fd.get("notes").trim() };
    const full = `${p.first} ${p.last}`.trim();
    const made = [], dup = [];
    for (const st of roles) {
      const label = ROLES.find(r => r[0] === st)[1];
      if (p.phone && findTwin(st, full, p.phone)) { dup.push(label); continue; }
      await createRole(st, p); made.push(label);
    }
    if (!made.length) { toast(`این شماره قبلاً در گروه ${dup.join("، ")} ثبت شده است`); return; }
    await refreshAll(); closeModal(); refreshPeopleViews();
    toast("ذخیره شد: " + made.join(" + ") + (dup.length ? ` (در ${dup.join("، ")} از قبل بود)` : ""));
  });
}

function openPersonForm(store, id) {
  const label = store === "teachers" ? "استاد" : "معرف";
  const rec = id ? DATA[store].find(x => x.id === id) : {};
  openModal(`
    <div class="modal-head"><h3>${id ? "ویرایش " + label : label + " جدید"}</h3><button class="icon-btn" id="mClose">✕</button></div>
    ${id ? "" : contactBarHtml()}
    <form id="personForm">
      <label>نام</label><input name="name" required value="${esc(rec?.name||"")}">
      <label>شماره تماس</label><input name="phone" value="${esc(rec?.phone||"")}">
      <label>توضیحات</label><textarea name="notes">${esc(rec?.notes||"")}</textarea>
      ${id ? rolesHtml(ROLES.map(r => r[0]), rec, store) : ""}
      <div class="modal-actions">
        <button type="submit" class="btn block">ذخیره</button>
        ${id ? `<button type="button" class="btn danger block" id="mDelete">حذف</button>` : ""}
      </div>
    </form>`);
  $("#mClose").onclick = closeModal;
  wireContactBar((c) => {
    const f = $("#personForm");
    f.querySelector('[name="name"]').value = c.name || "";
    f.querySelector('[name="phone"]').value = c.mobiles[0] || "";
  });
  $("#personForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const nm = fd.get("name").trim(), ph = fd.get("phone").trim(), nt = fd.get("notes").trim();
    await storePut(store, { id: rec?.id || uid(), name: nm, phone: ph, notes: nt });
    const sp = PhoneContacts.splitName(nm);
    const msg = id ? await syncRoles(ev.target, store, { first: sp.first, last: sp.last, phone: ph, notes: nt }) : "ذخیره شد";
    await refreshAll(); closeModal(); toast(msg); refreshPeopleViews();
  });
  if (id) $("#mDelete").onclick = () => confirmDialog(`این ${label} حذف شود؟`, async () => {
    await storeDelete(store, id); await refreshAll(); closeModal(); renderSettings(); renderTeachers(); renderReferrers();
  });
}

// rename a type and move every exam of that type to the new name (exams keep the type by name)
function openExamTypeRename(id) {
  const t = DATA.examTypes.find(x => x.id === id); if (!t) return;
  const used = typeUseCount(t.name);
  openModal(`
    <div class="modal-head"><h3>ویرایش نوع آزمون</h3><button class="icon-btn" id="mClose">✕</button></div>
    <form id="typeForm"><label>نام</label><input name="name" required value="${esc(t.name)}">
    <p class="small muted">${used ? `نام ${used.toLocaleString("fa-IR")} آزمونِ این نوع هم عوض می‌شود.` : "هنوز آزمونی از این نوع نیست."}</p>
    <div class="modal-actions"><button type="submit" class="btn block">ذخیره</button></div></form>`);
  $("#mClose").onclick = closeModal;
  $("#typeForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const name = new FormData(ev.target).get("name").trim();
    if (!name || name === t.name) { closeModal(); return; }
    const other = DATA.examTypes.find(x => x.id !== id && typeKey(x.name) === typeKey(name));
    if (other && !confirm(`نوع «${other.name}» از قبل هست. این دو یکی شوند؟`)) return;
    const old = typeKey(t.name);
    for (const x of DATA.exams.filter(x => typeKey(x.examType) === old)) await storePut("exams", { ...x, examType: other ? other.name : name });
    for (const r of await storeAll("examTypes")) {
      if (r.deleted || typeKey(r.name) !== old) continue;
      if (other || r.id !== id) await storeDelete("examTypes", r.id); else await storePut("examTypes", { ...r, name });
    }
    await refreshAll(); closeModal(); renderSettings(); toast("ذخیره شد");
  });
}

$("#btnAddExamType").addEventListener("click", () => {
  openModal(`
    <div class="modal-head"><h3>نوع آزمون جدید</h3><button class="icon-btn" id="mClose">✕</button></div>
    <form id="typeForm"><label>نام</label><input name="name" required>
    <div class="modal-actions"><button type="submit" class="btn block">ذخیره</button></div></form>`);
  $("#mClose").onclick = closeModal;
  $("#typeForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const name = new FormData(ev.target).get("name").trim();
    if (name) { await storePut("examTypes", { id: typeId(name), name }); await refreshAll(); closeModal(); renderSettings(); }
  });
});

/* Backup / Restore */
async function buildBackupObject() {
  return {
    appVersion: "examhub-stage2",
    exportedAt: nowIso(),
    applicants: (await storeAll("applicants")).filter(isLive),
    exams: (await storeAll("exams")).filter(isLive),
    teachers: (await storeAll("teachers")).filter(isLive),
    referrers: (await storeAll("referrers")).filter(isLive),
    examTypes: (await storeAll("examTypes")).filter(isLive),
  };
}
// old imported exams keep the exam-site login inside notes: "… کاربری=USER رمز=PASS | …"
function credsFromNotes(notes) {
  const m = /کاربری=(\S*)\s+رمز=(.*?)(?:\s+\|\s|$)/.exec(notes || "");
  return m ? { user: m[1].trim(), pass: m[2].trim() } : null;
}
$("#btnCredsFromNotes").addEventListener("click", () => {
  const todo = DATA.exams.map(e => ({ e, c: !e.accountUser && !e.accountPass && credsFromNotes(e.notes) })).filter(x => x.c && (x.c.user || x.c.pass));
  if (!todo.length) { toast("آزمونی برای انتقال پیدا نشد"); return; }
  confirmDialog(`نام کاربری و رمز ${todo.length.toLocaleString("fa-IR")} آزمون از توضیحات به فیلدها منتقل شود؟`, async () => {
    for (const { e, c } of todo) await storePut("exams", { ...e, accountUser: c.user, accountPass: c.pass });
    await refreshAll(); toast(`${todo.length.toLocaleString("fa-IR")} آزمون به‌روز شد`);
  });
});

// old result text ("5=5.5/6/3.5/5.5", Overall = R/L/S/W) -> score fields; the text itself is kept
$("#btnScoresFromResult").addEventListener("click", () => {
  const todo = DATA.exams.map(e => ({ e, s: !Scores.hasScores(e.scores) && e.result && Scores.parseLegacy(e.examType, e.result) })).filter(x => x.s);
  if (!todo.length) { toast("نتیجهٔ قابل انتقالی پیدا نشد"); return; }
  confirmDialog(`نتیجهٔ ${todo.length.toLocaleString("fa-IR")} آزمون به فیلدهای نمره منتقل شود؟`, async () => {
    for (const { e, s } of todo) await storePut("exams", { ...e, scores: s });
    await refreshAll(); toast(`${todo.length.toLocaleString("fa-IR")} آزمون به‌روز شد`);
  });
});

$("#btnBackup").addEventListener("click", async () => {
  const obj = await buildBackupObject();
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `examhub-backup-${new Date().toISOString().slice(0,10)}.json`;
  a.click();
  await metaSet("lastBackupAt", Date.now());
  toast("پشتیبان ذخیره شد");
  renderSettings();
});
$("#btnRestore").addEventListener("click", () => $("#fileRestore").click());
$("#fileRestore").addEventListener("change", async (ev) => {
  const file = ev.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const obj = JSON.parse(text);
    if (!obj || !Array.isArray(obj.applicants)) throw new Error("فرمت فایل نامعتبر است");
    confirmDialog(`این فایل شامل ${obj.applicants.length} متقاضی و ${obj.exams?.length||0} آزمون است. اطلاعات فعلی با این فایل ادغام می‌شود (رکوردهای هم‌شناسه به‌روزرسانی می‌شوند). ادامه می‌دهید؟`, async () => {
      for (const key of ["applicants","exams","teachers","referrers","examTypes"]) {
        for (const rec of (obj[key] || [])) await storePut(key, rec);
      }
      await refreshAll();
      toast("بازیابی با موفقیت انجام شد");
      renderSettings(); renderDashboard();
    });
  } catch (err) {
    toast("خطا در خوانش فایل پشتیبان: " + err.message);
  } finally {
    ev.target.value = "";
  }
});

/* ---------------------------------------------------------------------- */
/* SYNC with Google Sheets (through a Google Apps Script web app)         */
/* The phone/PC keeps working offline on IndexedDB; the Sheet is the      */
/* shared database. Rule: the record with the newer updatedAt wins.       */
/* ---------------------------------------------------------------------- */
const SCHEMA = {
  applicants: { sheet: "Applicants", cols: ["id","firstName","lastName","phone","email","passportNumber","birthDateJ","nationality","notes","createdAt","updatedAt","deleted","firstNameEn","lastNameEn"] },
  exams: { sheet: "Exams", cols: ["id","applicantId","applicantName","examType","status","examDate","examTime","teacherId","teacherName","referrerId","referrerName","amount","result","notes","history","createdAt","updatedAt","deleted","accountUser","accountPass","currency","scores","score","referrerFee","notified"] },
  teachers: { sheet: "Teachers", cols: ["id","name","phone","notes","updatedAt","deleted"] },
  referrers: { sheet: "Referrers", cols: ["id","name","phone","notes","updatedAt","deleted"] },
  examTypes: { sheet: "ExamTypes", cols: ["id","name","updatedAt","deleted"] },
};
const STATUS_KEY_BY_LABEL = Object.fromEntries(Object.entries(STATUS_LABEL).map(([k, v]) => [v, k]));
const EPOCH_ISO = "2000-01-01T00:00:00.000Z";

let syncCfg = null;          // { url, token } — kept in IndexedDB "meta", never in the code/repo
let syncing = false;
let syncTimer = null;
let syncInfo = { state: "off", msg: "", lastOkAt: 0 };

function toRow(store, r, ctx) {
  if (r.deleted) return { id: r.id, deleted: "TRUE", updatedAt: r.updatedAt || "" };
  const tail = { updatedAt: r.updatedAt || "", deleted: "" };
  if (store === "applicants") {
    return { id: r.id, firstName: r.firstName || "", lastName: r.lastName || "", phone: r.phone || "", email: r.email || "",
      passportNumber: r.passportNumber || "", birthDateJ: r.birthDateJ || "", nationality: r.nationality || "",
      notes: r.notes || "", createdAt: r.createdAt || "", firstNameEn: r.firstNameEn || "", lastNameEn: r.lastNameEn || "", ...tail };
  }
  if (store === "exams") {
    return { id: r.id, applicantId: r.applicantId || "", applicantName: applicantName(ctx.applicants.get(r.applicantId)),
      examType: r.examType || "", status: STATUS_LABEL[r.status] || r.status || "",
      examDate: r.examDateJ ? Jalali.format(...r.examDateJ) : "", examTime: r.examTime || "",
      teacherId: r.teacherId || "", teacherName: ctx.teachers.get(r.teacherId)?.name || "",
      referrerId: r.referrerId || "", referrerName: ctx.referrers.get(r.referrerId)?.name || "",
      amount: String(r.amount || 0), result: r.result || "", notes: r.notes || "",
      history: JSON.stringify(r.history || []), createdAt: r.createdAt || "",
      accountUser: r.accountUser || "", accountPass: r.accountPass || "", currency: r.currency || "", referrerFee: r.referrerFee ? String(r.referrerFee) : "",
      notified: r.notified && Object.keys(r.notified).length ? JSON.stringify(r.notified) : "",
      scores: Scores.hasScores(r.scores) ? JSON.stringify(r.scores) : "", score: String(Scores.mainScore(r.examType, r.scores) ?? ""), ...tail };
  }
  if (store === "examTypes") return { id: r.id, name: r.name || "", ...tail };
  return { id: r.id, name: r.name || "", phone: r.phone || "", notes: r.notes || "", ...tail };
}

function fromRow(store, row) {
  const id = String(row.id ?? "").trim();
  if (!id) return null;
  const updatedAt = String(row.updatedAt ?? "");
  if (/^(true|1|yes)$/i.test(String(row.deleted ?? "").trim())) return { id, deleted: true, updatedAt };
  const s = (k) => String(row[k] ?? "");
  if (store === "applicants") {
    return { id, firstName: s("firstName"), lastName: s("lastName"), phone: s("phone"), email: s("email"),
      passportNumber: s("passportNumber"), birthDateJ: s("birthDateJ"), nationality: s("nationality"),
      notes: s("notes"), createdAt: s("createdAt") || updatedAt, firstNameEn: s("firstNameEn"), lastNameEn: s("lastNameEn"), updatedAt };
  }
  if (store === "exams") {
    const st = s("status").trim();
    let history = [];
    try { const h = JSON.parse(s("history") || "[]"); if (Array.isArray(h)) history = h; } catch { /* keep [] */ }
    let notified = {};
    try { const o = JSON.parse(s("notified") || "{}"); if (o && typeof o === "object" && !Array.isArray(o)) notified = o; } catch { /* keep {} */ }
    let scores = {};
    try { const o = JSON.parse(s("scores") || "{}"); if (o && typeof o === "object" && !Array.isArray(o)) scores = o; } catch { /* keep {} */ }
    return { id, applicantId: s("applicantId"), examType: s("examType"),
      status: STATUS_KEY_BY_LABEL[st] || STATUS_ALIASES[st] || (STATUS_LABEL[st] ? st : "upcoming"),
      examDateJ: Jalali.parse(s("examDate")), examTime: toLatinDigits(s("examTime")).trim(),
      teacherId: s("teacherId"), referrerId: s("referrerId"),
      amount: Number(toLatinDigits(s("amount")).replace(/[,٬\s]/g, "")) || 0,
      result: s("result"), notes: s("notes"), history, createdAt: s("createdAt") || updatedAt,
      accountUser: s("accountUser"), accountPass: s("accountPass"), currency: s("currency").trim().toLowerCase(), scores, notified,
      referrerFee: Number(toLatinDigits(s("referrerFee")).replace(/[,٬\s]/g, "")) || 0, updatedAt };
  }
  if (store === "examTypes") return { id, name: s("name"), updatedAt };
  return { id, name: s("name"), phone: s("phone"), notes: s("notes"), updatedAt };
}

async function callScript(cfg, payload) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 90000);
  try {
    // text/plain avoids a CORS preflight, which Apps Script web apps do not answer
    const res = await fetch(cfg.url, {
      method: "POST", redirect: "follow", signal: ctl.signal,
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ ...payload, token: cfg.token }),
    });
    const text = await res.text();
    try { return JSON.parse(text); }
    catch { throw new Error("پاسخ نامعتبر از Google؛ آدرس Web App و دسترسی «Anyone» را بررسی کنید"); }
  } catch (e) {
    if (e.name === "AbortError") throw new Error("زمان انتظار تمام شد");
    if (e instanceof TypeError) throw new Error("عدم اتصال به اینترنت یا دسترسی به Google");
    throw e;
  } finally { clearTimeout(timer); }
}

async function countPending() {
  const lastPushAt = (await metaGet("lastPushAt")) || "";
  let n = 0;
  for (const st of SYNC_STORES) for (const r of await storeAll(st)) if (!r.updatedAt || r.updatedAt > lastPushAt) n++;
  return n;
}

const SYNC_ICON = { off: "☁️", ok: "✅", pending: "⏳", syncing: "🔄", error: "⚠️" };
const SYNC_TEXT = { off: "همگام‌سازی غیرفعال است", ok: "همگام‌سازی شده", pending: "در انتظار همگام‌سازی", syncing: "در حال همگام‌سازی…", error: "خطای همگام‌سازی" };

function setSyncState(state, msg = "") {
  syncInfo.state = state; syncInfo.msg = msg;
  if (state === "ok") syncInfo.lastOkAt = Date.now();
  const b = $("#btnSync");
  b.textContent = SYNC_ICON[state];
  b.title = SYNC_TEXT[state] + (msg ? " — " + msg : "");
  b.style.opacity = state === "off" ? ".5" : "1";
  renderSyncStatusText();
}
async function renderSyncStatusText() {
  const el = $("#syncStatusText");
  if (!el) return;
  let t = SYNC_TEXT[syncInfo.state];
  if (syncInfo.msg) t += " — " + syncInfo.msg;
  if (syncCfg) {
    const last = await metaGet("lastSyncAt");
    const pending = await countPending();
    if (last) t += `\nآخرین همگام‌سازی موفق: ${new Date(last).toLocaleString("fa-IR")}`;
    t += `\nرکورد در انتظار ارسال: ${pending}`;
  }
  el.textContent = t;
  el.style.whiteSpace = "pre-line";
}

function onLocalChange() {
  if (!syncCfg) return;
  setSyncState("pending");
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncNow(), 2500);
}

async function syncNow() {
  if (!syncCfg || syncing) return;
  syncing = true;
  clearTimeout(syncTimer);
  setSyncState("syncing");
  const startedAt = nowIso();
  try {
    const lastPushAt = (await metaGet("lastPushAt")) || "";
    const since = (await metaGet("lastServerTime")) || 0;

    // load everything once; give old records without updatedAt a (very old) one so they get pushed
    const all = {};
    for (const st of SYNC_STORES) {
      all[st] = await storeAll(st);
      for (const r of all[st]) if (!r.updatedAt) { r.updatedAt = r.createdAt || EPOCH_ISO; await storePutRaw(st, r); }
    }
    const ctx = {
      applicants: new Map(all.applicants.filter(isLive).map(r => [r.id, r])),
      teachers: new Map(all.teachers.filter(isLive).map(r => [r.id, r])),
      referrers: new Map(all.referrers.filter(isLive).map(r => [r.id, r])),
    };
    const tables = {};
    for (const st of SYNC_STORES) {
      tables[SCHEMA[st].sheet] = {
        cols: SCHEMA[st].cols,
        rows: all[st].filter(r => r.updatedAt > lastPushAt).map(r => toRow(st, r, ctx)),
      };
    }

    const res = await callScript(syncCfg, { action: "sync", since, tables });
    if (!res.ok) throw new Error(res.error === "unauthorized" ? "توکن اشتباه است" : (res.error || "خطای ناشناخته"));

    // apply what the sheet sent back (only if newer than our copy)
    for (const st of SYNC_STORES) {
      const incoming = res.tables?.[SCHEMA[st].sheet]?.rows || [];
      const local = new Map(all[st].map(r => [r.id, r]));
      for (const row of incoming) {
        const rec = fromRow(st, row);
        if (!rec) continue;
        const mine = local.get(rec.id);
        if (!mine || (rec.updatedAt || "") > (mine.updatedAt || "")) await storePutRaw(st, rec);
      }
    }
    await metaSet("lastPushAt", startedAt);
    await metaSet("lastServerTime", res.serverTime);
    await metaSet("lastSyncAt", Date.now());
    await refreshAll();
    if (DATA.examTypes.length === 0) await seedDefaultsIfEmpty();
    syncing = false;
    setSyncState((await countPending()) > 0 ? "pending" : "ok");
    render($(".tab-btn.active").dataset.view);
  } catch (e) {
    syncing = false;
    setSyncState("error", e.message);
  }
}

async function setSyncConfig(cfg) {
  syncCfg = cfg;
  if (cfg) await metaSet("syncCfg", cfg);
  else await storeDelete("meta", "syncCfg");
}

function renderSyncCard() {
  const urlEl = $("#syncUrl"), tokEl = $("#syncToken");
  if (!urlEl) return;
  urlEl.value = syncCfg?.url || "";
  tokEl.value = "";
  tokEl.placeholder = syncCfg ? "•••••• (ذخیره شده؛ برای تغییر دوباره وارد کنید)" : "توکن مخفی";
  renderSyncStatusText();
}

$("#btnSyncSave").addEventListener("click", async () => {
  const url = $("#syncUrl").value.trim();
  const token = $("#syncToken").value.trim() || syncCfg?.token || "";
  if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(url)) { toast("آدرس باید با https://script.google.com/ شروع شود"); return; }
  if (!token) { toast("توکن را وارد کنید"); return; }
  setSyncState("syncing", "تست اتصال…");
  try {
    const res = await callScript({ url, token }, { action: "ping" });
    if (!res.ok) throw new Error(res.error === "unauthorized" ? "توکن اشتباه است" : (res.error || "خطای ناشناخته"));
  } catch (e) {
    setSyncState(syncCfg ? "pending" : "off", e.message);
    toast("اتصال ناموفق: " + e.message);
    return;
  }
  await setSyncConfig({ url, token });
  toast("اتصال برقرار شد؛ در حال همگام‌سازی…");
  await syncNow();
});
$("#btnSyncNow").addEventListener("click", () => { if (!syncCfg) { toast("ابتدا آدرس و توکن را ذخیره کنید"); return; } syncNow(); });
$("#btnSyncOff").addEventListener("click", () => {
  if (!syncCfg) return;
  confirmDialog("اتصال به Google Sheets قطع شود؟ اطلاعات روی همین دستگاه و داخل شیت حذف نمی‌شوند.", async () => {
    await setSyncConfig(null);
    await metaSet("lastPushAt", ""); await metaSet("lastServerTime", 0);
    setSyncState("off"); renderSyncCard();
  });
});
$("#btnSync").addEventListener("click", () => {
  if (!syncCfg) { activeSetTab = "sync"; showView("settings"); toast("برای همگام‌سازی، آدرس و توکن را در تنظیمات وارد کنید"); return; }
  syncNow();
});
$("#statSuccessTile").addEventListener("click", () => { $("#examStatusFilter").value = "success"; showView("exams"); });
$("#overdueNote").addEventListener("click", () => { $("#examStatusFilter").value = overdueFilterValue(); showView("exams"); });
window.addEventListener("online", () => syncNow());
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && syncCfg && Date.now() - syncInfo.lastOkAt > 60000) syncNow();
});

/* ---------------------------------------------------------------------- */
/* FAB (context-aware "add" button)                                       */
/* ---------------------------------------------------------------------- */
$("#btnFab").addEventListener("click", () => {
  const top = pageStack[pageStack.length - 1];
  if (top && $("#view-person").classList.contains("active")) {
    if (top.store === "applicants") openExamForm(null, top.id);
    else openExamForm(null, null, { [top.store === "teachers" ? "teacherId" : "referrerId"]: top.id });
    return;
  }
  const active = $(".tab-btn.active")?.dataset.view;
  if (active === "people") {
    openNewPerson(activePeopleTab);
  } else if (active === "exams") openExamForm(null);
  else openNewPerson("applicants");
});

/* ---------------------------------------------------------------------- */
/* QUICK ADD: one sentence -> a pre-filled exam form (js/quickadd.js)      */
/* ---------------------------------------------------------------------- */
// The sentence is understood by Gemini through the Apps Script web app (action "parse", key kept in
// the script's properties) when that is set up; otherwise, or if it fails, by local rules. Only the
// sentence, exam types and teacher/referrer names go to the AI; applicants are matched on this device.
const QUICK_EXAMPLE = "مثال: علی رضایی آیلتس آنلاین ۵ دی ساعت ۱۰ صبح، استاد شیبانی، معرف ربانی، ۲ میلیون";
function quickCtx() {
  const names = (r, ...extra) => [r.name, ...extra, ...String(r.notes || "").split(/[\/,،\n]/)].map(x => String(x || "").trim()).filter(Boolean);
  return {
    today: Jalali.fromDate(new Date()),
    types: DATA.examTypes.map(t => t.name),
    applicants: DATA.applicants.map(a => ({ id: a.id, phone: a.phone, names: [applicantName(a), applicantNameEn(a)].filter(x => x && x !== "—") })),
    teachers: DATA.teachers.map(t => ({ id: t.id, phone: t.phone, names: names(t) })),
    referrers: DATA.referrers.map(r => ({ id: r.id, phone: r.phone, names: names(r) })),
  };
}
async function quickUnderstand(text, ctx) {
  const local = QuickAdd.parseLocal(text, ctx);
  if (!syncCfg || !navigator.onLine) return { parsed: local, how: "local" };
  try {
    const t = ctx.today, g = gregStr(t);
    const res = await callScript(syncCfg, { action: "parse", text, context: {
      todayJalali: Jalali.format(...t), todayGregorian: g, weekday: Jalali.WEEKDAYS[Jalali.toDate(...t).getDay()],
      examTypes: ctx.types, statuses: STATUS_LABEL,
      teachers: ctx.teachers.map(p => p.names.join(" / ")), referrers: ctx.referrers.map(p => p.names.join(" / ")) } });
    if (!res || !res.ok || !res.data) return { parsed: local, how: "local", why: res && res.error };
    const ai = QuickAdd.fromAi(res.data, ctx);
    // anything the AI left empty but the rules found is kept
    for (const k of Object.keys(local)) if (!ai[k] && local[k]) ai[k] = local[k];
    if (!res.data.status && local.status) ai.status = local.status;
    return { parsed: ai, how: "ai" };
  } catch (e) { return { parsed: local, how: "local", why: e.message }; }
}
function openQuickAdd(prefill = "") {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  openModal(`
    <div class="modal-head"><h3>✨ ثبت سریع آزمون</h3><button class="icon-btn" id="mClose">✕</button></div>
    <p class="small muted" style="margin-top:0">یک جمله بنویس${SR ? " یا 🎤 را بزن و بگو" : ""}؛ فرم آزمون پر می‌شود و با «ذخیره» ثبت می‌شود.</p>
    <textarea id="quickText" rows="4" placeholder="${esc(QUICK_EXAMPLE)}">${esc(prefill)}</textarea>
    <div class="modal-actions">
      <button type="button" class="btn block" id="quickGo">بررسی</button>
      ${SR ? `<button type="button" class="btn secondary" id="quickMic" aria-label="گفتن با صدا">🎤</button>` : ""}
    </div>
    <p class="small muted" id="quickHow">${syncCfg ? "" : "همگام‌سازی وصل نیست؛ جمله با قواعد ساده (بدون هوش مصنوعی) خوانده می‌شود."}</p>`);
  $("#mClose").onclick = closeModal;
  const ta = $("#quickText"); ta.focus();
  if (SR) {
    let rec = null;
    $("#quickMic").onclick = () => {
      if (rec) { rec.stop(); return; }
      rec = new SR(); rec.lang = "fa-IR"; rec.interimResults = false;
      rec.onresult = (ev) => { const said = Array.from(ev.results).map(r => r[0].transcript).join(" "); ta.value = (ta.value.trim() + " " + said).trim(); };
      rec.onerror = (ev) => toast(ev.error === "not-allowed" ? "اجازهٔ میکروفون داده نشده" : "صدا شنیده نشد");
      rec.onend = () => { rec = null; $("#quickMic") && ($("#quickMic").textContent = "🎤"); };
      $("#quickMic").textContent = "⏹"; rec.start();
    };
  }
  $("#quickGo").onclick = async () => {
    const text = ta.value.trim(); if (!text) { toast("جمله را بنویس"); return; }
    $("#quickGo").disabled = true; $("#quickGo").textContent = "در حال خواندن…";
    const ctx = quickCtx(), { parsed, how } = await quickUnderstand(text, ctx);
    if (!$("#quickText")) return; // closed meanwhile
    quickConfirm(text, parsed, QuickAdd.resolve(parsed, ctx), how);
  };
}
// who is who: pick an existing person or make a new one; skipped when everyone was found for sure
function quickConfirm(text, parsed, found, how) {
  const ROWS = [["applicant", "applicants", "متقاضی"], ["teacher", "teachers", "استاد"], ["referrer", "referrers", "معرف"]];
  const needs = ROWS.filter(([k]) => found[k].name && !found[k].sure);
  const pick = (k) => found[k].sure ? found[k].ids[0] : "";
  if (!needs.length) return quickOpenForm(text, parsed, { applicant: pick("applicant"), teacher: pick("teacher"), referrer: pick("referrer") }, how);
  const nameOf = (store, id) => nameOfRec(store, getPerson(store, id) || {});
  openModal(`
    <div class="modal-head"><h3>✨ این‌ها چه کسانی‌اند؟</h3><button class="icon-btn" id="mClose">✕</button></div>
    <p class="small muted" style="margin-top:0">«${esc(text)}»</p>
    <form id="quickWho">
      ${ROWS.map(([k, store, label]) => {
        const f = found[k]; if (!f.name && !(k === "applicant")) return "";
        const opts = f.ids.map((id, i) => `<option value="${id}" ${i === 0 && f.sure ? "selected" : ""}>${esc(nameOf(store, id))}</option>`).join("");
        return `<label>${label}${f.name ? ` <span class="small muted">(نوشته شده: ${esc(f.name)})</span>` : ""}</label>
          <select name="${k}">
            ${k === "applicant" ? "" : `<option value="">— بدون ${label} —</option>`}
            ${opts}
            ${f.name ? `<option value="new" ${!f.ids.length ? "selected" : ""}>➕ ${label} جدید: ${esc(f.name)}</option>` : ""}
            ${k === "applicant" && !f.name ? `<option value="" selected>— در فرم انتخاب می‌کنم —</option>` : ""}
          </select>`;
      }).join("")}
      <div class="modal-actions"><button type="submit" class="btn block">ادامه</button><button type="button" class="btn secondary" id="quickBack">برگشت</button></div>
    </form>`);
  $("#mClose").onclick = closeModal;
  $("#quickBack").onclick = () => openQuickAdd(text);
  $("#quickWho").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target), ids = {};
    for (const [k, store] of ROWS) {
      let v = fd.has(k) ? fd.get(k) : "";
      if (v === "new") {
        const sp = PhoneContacts.splitName(found[k].name), nm = contactNames({ name: found[k].name, ...sp });
        const before = new Set(DATA[store].map(r => r.id));
        await createRole(store, { ...nm, phone: k === "applicant" ? parsed.applicantPhone : "" });
        await refreshAll();
        v = (DATA[store].find(r => !before.has(r.id)) || {}).id || "";
      }
      ids[k] = v;
    }
    quickOpenForm(text, parsed, ids, how);
  });
}
function quickOpenForm(text, parsed, ids, how) {
  openExamForm(null, null, {
    applicantId: ids.applicant || "", teacherId: ids.teacher || "", referrerId: ids.referrer || "",
    examType: parsed.examType || "", examDateJ: parsed.dateJ, examTime: parsed.time || "",
    status: parsed.status || "upcoming", amount: parsed.amount || 0, currency: parsed.currency || "", notes: parsed.notes || "",
  });
  const missing = [!parsed.examType && "نوع آزمون", !parsed.dateJ && "تاریخ", !ids.applicant && "متقاضی"].filter(Boolean);
  $("#examForm").insertAdjacentHTML("afterbegin", `<div class="quick-src small">✨ ${how === "ai" ? "با هوش مصنوعی" : "با قواعد ساده"} از: «${esc(text)}»
    ${missing.length ? `<br><b>پیدا نشد: ${missing.join("، ")}</b> — دستی پر کن.` : ""} بررسی کن و «ذخیره» را بزن.</div>`);
  refreshAll().then(renderDashboard);
}
$("#btnQuick").addEventListener("click", () => openQuickAdd());
$("#quickCard").addEventListener("click", () => openQuickAdd());

/* ---------------------------------------------------------------------- */
/* Boot                                                                    */
/* ---------------------------------------------------------------------- */
// «ثبت‌نام شده» no longer exists: such exams become «پیش‌رو» (once, on each device; the change syncs)
async function migrateStatuses() {
  const old = (await storeAll("exams")).filter(e => !e.deleted && (e.status === "registered" || STATUS_ALIASES[e.status]));
  for (const e of old) await storePut("exams", { ...e, status: STATUS_ALIASES[e.status] || "upcoming" });
  if (old.length) await refreshAll();
}
(async function boot() {
  await openDb();
  await refreshAll();
  await migrateStatuses();
  syncCfg = await metaGet("syncCfg");
  // with sync on, a new device first receives the shared exam types instead of inventing its own
  if (!syncCfg) await seedDefaultsIfEmpty();
  renderDashboard();
  if (syncCfg) {
    setSyncState((await countPending()) > 0 ? "pending" : "ok");
    syncNow();
  } else {
    setSyncState("off");
  }
  if ("serviceWorker" in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" })
      .then((reg) => {
        reg.update();
        // the app often stays open on the phone: look for a new version each time it comes back, and every 15 minutes
        document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
        setInterval(() => reg.update().catch(() => {}), 15 * 60000);
      }).catch(() => {});
    // A new service worker took over: reload once so the new code runs now,
    // but never under an open form (that would lose what is being typed): then right after it closes.
    let reloaded = false;
    const reloadNow = () => { if (reloaded) return; reloaded = true; location.reload(); };
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || reloaded) return;
      if ($("#modalOverlay").classList.contains("open")) { pendingReload = reloadNow; toast("نسخهٔ جدید آماده است؛ بعد از بستن این پنجره بارگذاری می‌شود"); }
      else reloadNow();
    });
  }
})();

})();
