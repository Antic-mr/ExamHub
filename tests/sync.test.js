/* Two-way sync with the Google Sheet, against the mock Apps Script server. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot, wait } = require("./helpers/device");
const { MockScript } = require("./helpers/mock-script");

const devices = [];
async function device(opts) { const d = await boot(opts); devices.push(d); return d; }
test.afterEach(() => { while (devices.length) devices.pop().close(); });

async function personAndExam(d, exam = {}) {
  await d.addPerson({ first: "سارا", last: "احمدی", phone: "09121112233" });
  const [a] = await d.live("applicants");
  await d.addExam({ examType: "IELTS", status: "registered", examDateJStr: d.jDate(30), examTime: "09:30", amount: "1500000", result: "", notes: "یادداشت", ...exam }, { applicantId: a.id });
  const [e] = await d.live("exams");
  return { a, e };
}

test("a wrong token is refused and nothing is saved", async () => {
  const s = new MockScript({ token: "right" });
  const d = await device({ server: s });
  await d.connect("wrong");
  assert.equal(s.requests.length, 1, "only the ping was sent");
  assert.match(d.toast(), /توکن اشتباه است/);
  assert.equal(d.syncIcon(), "☁️", "sync stays off");
  assert.equal((await d.all("meta")).find(m => m.key === "syncCfg"), undefined);
});

test("connect pushes local data as sheet rows", async () => {
  const s = new MockScript();
  const d = await device({ server: s });
  const { a, e } = await personAndExam(d);
  await d.connect();
  assert.equal(d.syncIcon(), "✅");
  assert.deepEqual(s.requests.map(r => r.action), ["ping", "sync"]);

  assert.equal(s.row("Applicants", a.id).firstName, "سارا");
  const row = s.row("Exams", e.id);
  assert.equal(row.applicantName, "سارا احمدی");
  assert.equal(row.status, "ثبت‌نام شده", "status goes to the sheet as its Persian label");
  assert.equal(row.examDate, d.jDate(30), "date goes as Jalali text");
  assert.equal(row.amount, "1500000");
  assert.equal(row.history, "[]");
  assert.equal(row.deleted, "");
  assert.deepEqual(s.rows("ExamTypes").map(t => t.name).sort(), ["Duolingo", "GRE", "IELTS", "TOEFL", "سایر"]);
  // the token never ends up in the sheet
  assert.ok(!JSON.stringify(s.sheets, (k, v) => v instanceof Map ? [...v.values()] : v).includes(s.token));
});

test("a second device receives everything", async () => {
  const s = new MockScript();
  const A = await device({ server: s });
  const { a, e } = await personAndExam(A);
  await A.connect();

  const B = await device({ server: s });
  await B.connect();
  const [b] = await B.live("applicants");
  assert.equal(b.id, a.id);
  assert.equal(b.phone, "09121112233");
  const [be] = await B.live("exams");
  for (const k of ["id", "applicantId", "examType", "status", "examTime", "amount", "notes", "createdAt", "updatedAt"]) assert.deepEqual(be[k], e[k], k);
  assert.deepEqual([...be.examDateJ], [...e.examDateJ]);
  assert.equal((await B.live("examTypes")).length, 5, "exam types are not doubled");
  // and it shows up in B's exam list
  B.click('.tab-btn[data-view="exams"]');
  assert.ok(B.$(`[data-open-exam="${e.id}"]`));
});

test("only changes since the last sync are sent and received", async () => {
  const s = new MockScript();
  const A = await device({ server: s });
  const { e } = await personAndExam(A);
  await A.connect();
  const B = await device({ server: s });
  await B.connect();

  await A.sync();
  const quiet = s.requests.at(-1);
  assert.equal(Object.values(quiet.tables).reduce((n, t) => n + t.rows.length, 0), 0, "nothing new to push");

  await wait(5);
  await A.editExam(e.id, { result: "7.5" });
  await A.sync();
  const pushed = s.requests.at(-1);
  assert.deepEqual(pushed.tables.Exams.rows.map(r => r.id), [e.id]);
  assert.equal(pushed.tables.Applicants.rows.length, 0);

  const before = s.requests.length;
  await B.sync();
  assert.equal(s.requests.length, before + 1);
  assert.equal((await B.live("exams"))[0].result, "7.5");
});

test("last writer wins on both devices", async () => {
  const s = new MockScript();
  const A = await device({ server: s });
  const { e } = await personAndExam(A);
  await A.connect();
  const B = await device({ server: s });
  await B.connect();

  await A.editExam(e.id, { notes: "از A" });
  await wait(10);
  await B.editExam(e.id, { notes: "از B (جدیدتر)" });
  await B.sync();
  await A.sync(); // A's older edit loses to B's newer one
  assert.equal(s.row("Exams", e.id).notes, "از B (جدیدتر)");
  assert.equal((await A.live("exams"))[0].notes, "از B (جدیدتر)");
  await B.sync();
  assert.equal((await B.live("exams"))[0].notes, "از B (جدیدتر)");
});

test("an older edit does not overwrite a newer one already on the sheet", async () => {
  const s = new MockScript();
  const A = await device({ server: s });
  const { e } = await personAndExam(A);
  await A.connect();
  const B = await device({ server: s });
  await B.connect();

  await A.editExam(e.id, { notes: "قدیمی" });
  await wait(10);
  await B.editExam(e.id, { notes: "جدید" });
  await A.sync(); // A pushes first, but its edit is older
  await B.sync();
  assert.equal(s.row("Exams", e.id).notes, "جدید");
  await A.sync();
  assert.equal((await A.live("exams"))[0].notes, "جدید");
});

test("an older row coming back from the sheet does not replace the newer local copy", async () => {
  const s = new MockScript();
  const d = await device({ server: s });
  const { e } = await personAndExam(d, { notes: "جدید" });
  await d.connect();
  // e.g. an old copy pasted back into the sheet by hand
  s.seed("Exams", [{ ...s.row("Exams", e.id), notes: "کهنه", updatedAt: "2020-01-01T00:00:00.000Z" }]);
  await d.sync();
  assert.equal((await d.live("exams"))[0].notes, "جدید");
});

test("a delete reaches the other device as a tombstone", async () => {
  const s = new MockScript();
  const A = await device({ server: s });
  const { e } = await personAndExam(A);
  await A.connect();
  const B = await device({ server: s });
  await B.connect();
  assert.equal((await B.live("exams")).length, 1);

  A.click('.tab-btn[data-view="exams"]');
  A.click(A.$(`[data-open-exam="${e.id}"]`));
  A.click("#mDelete");
  A.click("#cfYes");
  await A.until(async () => (await A.live("exams")).length === 0, "delete");
  await A.sync();
  assert.equal(s.row("Exams", e.id).deleted, "TRUE");
  assert.equal(s.row("Exams", e.id).applicantId, e.applicantId, "the sheet row keeps its data");

  await B.sync();
  assert.equal((await B.live("exams")).length, 0);
  assert.equal((await B.all("exams")).find(r => r.id === e.id).deleted, true);
  B.click('.tab-btn[data-view="exams"]');
  assert.equal(B.$(`[data-open-exam="${e.id}"]`), null);
});

test("offline: changes wait and go out once back online", async () => {
  const s = new MockScript();
  const d = await device({ server: s });
  await d.connect();
  s.offline = true;
  await d.addPerson({ first: "رضا", phone: "09350001122" });
  await d.sync();
  assert.equal(d.syncIcon(), "⚠️");
  assert.match(d.$("#btnSync").title, /عدم اتصال/);
  assert.equal(s.rows("Applicants").length, 0);

  s.offline = false;
  await d.sync();
  assert.equal(d.syncIcon(), "✅");
  assert.equal(s.rows("Applicants")[0].firstName, "رضا");
});

test("rows typed into the sheet by hand or by older versions are read correctly", async () => {
  const s = new MockScript({ coerceNumbers: true });
  s.seed("Applicants", [{ id: "a1", firstName: "مینا", lastName: "کریمی", phone: "09120000000", updatedAt: "2025-01-01T00:00:00.000Z", deleted: "" }]);
  s.seed("Exams", [
    { id: "x1", applicantId: "a1", examType: "TOEFL", status: "انجام‌شده", examDate: "۱۴۰۴/۰۲/۰۵", examTime: "۰۹:۳۰", amount: "۱٬۵۰۰٬۰۰۰", history: "", updatedAt: "2025-01-01T00:00:00.000Z", deleted: "" },
    { id: "x2", applicantId: "a1", examType: "IELTS", status: "لغوشده", examDate: "1404-3-7", amount: "2000000", updatedAt: "2025-01-01T00:00:00.000Z" },
    { id: "x3", applicantId: "a1", examType: "GRE", status: "چیز ناشناخته", examDate: "", amount: "", history: "not json", updatedAt: "2025-01-01T00:00:00.000Z" },
    { id: "x4", applicantId: "a1", examType: "GRE", status: "موفق", examDate: "1404/01/10", deleted: "TRUE", updatedAt: "2025-01-02T00:00:00.000Z" },
    { id: "", applicantId: "a1", examType: "row without id" },
  ]);
  const d = await device({ server: s });
  await d.connect();
  const ex = Object.fromEntries((await d.all("exams")).map(e => [e.id, e]));
  assert.equal(Object.keys(ex).length, 4, "the row without id is skipped");
  assert.equal(ex.x1.status, "done");
  assert.deepEqual([...ex.x1.examDateJ], [1404, 2, 5]);
  assert.equal(ex.x1.examTime, "09:30");
  assert.equal(ex.x1.amount, 1500000);
  assert.deepEqual([...ex.x1.history], []);
  assert.equal(ex.x2.status, "cancelled");
  assert.deepEqual([...ex.x2.examDateJ], [1404, 3, 7]);
  assert.equal(ex.x2.amount, 2000000, "a number cell from Sheets");
  assert.equal(ex.x3.status, "upcoming", "unknown labels fall back to upcoming");
  assert.equal(ex.x3.examDateJ, null);
  assert.equal(ex.x3.amount, 0);
  assert.equal(ex.x4.deleted, true);
  assert.equal((await d.live("exams")).length, 3);
  assert.equal((await d.live("applicants"))[0].createdAt, "2025-01-01T00:00:00.000Z", "createdAt falls back to updatedAt");
});

test("a new device with sync on takes the sheet's exam types instead of inventing its own", async () => {
  const s = new MockScript();
  s.seed("ExamTypes", [{ id: "etype:pte", name: "PTE", updatedAt: "2025-01-01T00:00:00.000Z", deleted: "" }]);
  const again = await device({ server: s, syncOn: true });
  await again.until(() => again.syncIcon() === "✅", "boot sync");
  assert.deepEqual((await again.live("examTypes")).map(t => t.name), ["PTE"]);
});

test("an empty sheet still ends with the default exam types", async () => {
  const s = new MockScript();
  const again = await device({ server: s, syncOn: true });
  await again.until(() => again.syncIcon() !== "🔄" && s.requests.length > 0, "boot sync");
  await again.until(async () => (await again.live("examTypes")).length > 0, "defaults");
  const names = (await again.live("examTypes")).map(t => t.name).sort();
  assert.deepEqual(names, ["Duolingo", "GRE", "IELTS", "TOEFL", "سایر"]);
});

test("a token that stops working during sync shows the error", async () => {
  const s = new MockScript();
  const d = await device({ server: s });
  await d.connect();
  s.token = "rotated";
  await d.sync();
  assert.equal(d.syncIcon(), "⚠️");
  assert.match(d.$("#btnSync").title, /توکن اشتباه است/);
});

test("old records without updatedAt are given one and pushed", async () => {
  const s = new MockScript();
  const d = await device({ server: s });
  await d.put("applicants", { id: "old1", firstName: "قدیمی", lastName: "", phone: "", createdAt: "2024-05-01T10:00:00.000Z" });
  await d.connect();
  assert.equal(s.row("Applicants", "old1").updatedAt, "2024-05-01T10:00:00.000Z");
  assert.equal((await d.all("applicants")).find(r => r.id === "old1").updatedAt, "2024-05-01T10:00:00.000Z");
});

test("no errors were thrown in the pages", async () => {
  const s = new MockScript();
  const d = await device({ server: s });
  await personAndExam(d);
  await d.connect();
  await d.sync();
  assert.deepEqual(d.errors.map(String), []);
});
