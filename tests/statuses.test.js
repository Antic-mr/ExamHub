/* The 11 exam statuses («ثبت‌نام شده» removed, «ناموفق» added): form, filters, dashboard counts, stale exams, reschedule, sheet labels. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot, wait } = require("./helpers/device");
const { MockScript } = require("./helpers/mock-script");

const STATUSES = {
  requested: ["متقاضی آزمون", "hold"], upcoming: ["پیش‌رو", "open"],
  rescheduled: ["تغییر تاریخ", "open"], done: ["آزمون داده", "past"], awaiting: ["منتظر نتیجه", "past"],
  success: ["موفق", "past"], failed: ["ناموفق", "past"], suspended: ["معلق", "hold"], banned: ["بن شده", "bad"],
  cancelled: ["کنسل شده", "bad"], cancelled_by: ["کنسل کرده", "bad"],
};

const devices = [];
async function device(opts) { const d = await boot(opts); devices.push(d); return d; }
test.afterEach(() => { while (devices.length) devices.pop().close(); });

async function withApplicant(d) {
  await d.addPerson({ first: "نگار", last: "موسوی", phone: "09127778899" });
  return (await d.live("applicants"))[0].id;
}
const examById = async (d, id) => (await d.live("exams")).find(e => e.id === id);
const newest = async (d) => (await d.live("exams")).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
const listed = (d) => [...new Set(d.$$("#examsList [data-open-exam]").map(r => r.dataset.openExam))];

test("all 11 statuses are offered in the form and the filters, with their labels", async () => {
  const d = await device();
  d.click('.tab-btn[data-view="exams"]');
  d.click("#btnAddExamPage");
  const opts = d.$$('#examForm [name="status"] option').map(o => [o.value, o.textContent]);
  assert.deepEqual(opts, Object.entries(STATUSES).map(([k, [l]]) => [k, l]));
  const filter = d.$$("#examStatusFilter option").map(o => o.value);
  assert.deepEqual(filter, ["", "__stale", "__noscore", "__nopay", "__conflict", "__noperson", ...Object.keys(STATUSES)]);
  assert.deepEqual(d.$$("#repStatus option").map(o => o.value).filter(Boolean), Object.keys(STATUSES));
});

test("dashboard counts by kind: open+ahead is upcoming, past is taken, money adds up", async () => {
  const d = await device();
  const a = await withApplicant(d);
  d.confirmAnswer = true; // same applicant, same day: accept the duplicate warning
  for (const st of Object.keys(STATUSES)) await d.addExam({ status: st, examDateJStr: d.jDate(10), amount: "1000" }, { applicantId: a });
  d.click('.tab-btn[data-view="dashboard"]');
  const open = Object.values(STATUSES).filter(([, k]) => k === "open").length;
  const past = Object.values(STATUSES).filter(([, k]) => k === "past").length;
  assert.equal(d.$("#statUpcoming").textContent, String(open));
  assert.equal(d.$("#statDone").textContent, String(past));
  assert.equal(d.$("#statApplicants").textContent, "1");
  assert.equal(d.$("#overdueNote").style.display, "none");
});

test("each status filters the exam list to itself", async () => {
  const d = await device();
  const a = await withApplicant(d);
  for (const st of Object.keys(STATUSES)) await d.addExam({ status: st, examDateJStr: d.jDate(5) }, { applicantId: a });
  const all = await d.live("exams");
  d.click('.tab-btn[data-view="exams"]');
  for (const st of Object.keys(STATUSES)) {
    const sel = d.$("#examStatusFilter");
    sel.value = st; sel.dispatchEvent(new d.window.Event("change"));
    assert.deepEqual(listed(d), [all.find(e => e.status === st).id], st);
  }
});

test("an open exam with a past date: saving offers «آزمون داده»", async () => {
  const d = await device();
  const a = await withApplicant(d);
  d.confirmAnswer = true;
  await d.addExam({ status: "upcoming", examDateJStr: d.jDate(-3) }, { applicantId: a });
  assert.equal((await newest(d)).status, "done");

  await wait(5);
  d.confirmAnswer = false; // keep it as it is
  await d.addExam({ status: "rescheduled", examDateJStr: d.jDate(-4) }, { applicantId: a });
  const stale = await newest(d);
  assert.equal(stale.status, "rescheduled");

  // kept out of the upcoming count, the red banner warns, and its button opens the filtered list
  d.click('.tab-btn[data-view="dashboard"]');
  assert.equal(d.$("#statUpcoming").textContent, "0");
  assert.equal(d.$("#overdueBanner").hidden, false);
  assert.match(d.$("#overdueBanner").textContent, /۱ آزمون تاریخش گذشته/);
  d.click("#btnShowOverdue");
  assert.equal(d.$("#examStatusFilter").value, "__stale");
  assert.deepEqual(listed(d), [stale.id]);
  assert.ok(d.$(`#examsList [data-open-exam="${stale.id}"] .chip.stale`), "warning chip");
});

test("past-kind and hold statuses with an old date are not stale", async () => {
  const d = await device();
  const a = await withApplicant(d);
  let asked = 0;
  d.confirmAnswer = () => { asked++; return false; };
  // a day apart each, so no duplicate warning is asked either
  for (const [i, st] of ["done", "awaiting", "success", "failed", "suspended", "banned", "cancelled", "cancelled_by"].entries())
    await d.addExam({ status: st, examDateJStr: d.jDate(-40 - i) }, { applicantId: a });
  assert.equal(asked, 0, "no question for these statuses");
  d.click('.tab-btn[data-view="dashboard"]');
  assert.equal(d.$("#overdueBanner").hidden, true);
});

test("changing the date of an upcoming exam marks it «تغییر تاریخ» and keeps history", async () => {
  const d = await device();
  const a = await withApplicant(d);
  const first = d.jDate(20);
  await d.addExam({ status: "upcoming", examDateJStr: first }, { applicantId: a });
  const e = await newest(d);
  await wait(5);
  await d.editExam(e.id, { examDateJStr: d.jDate(27) });
  const after = await examById(d, e.id);
  assert.equal(after.status, "rescheduled");
  assert.equal(after.history.length, 1);
  assert.equal(after.history[0].previousDate, first);

  // a taken exam keeps its status when only the date is corrected
  await d.editExam(e.id, { status: "awaiting" });
  await d.editExam(e.id, { examDateJStr: d.jDate(28) });
  const last = await examById(d, e.id);
  assert.equal(last.status, "awaiting");
  assert.equal(last.history.length, 2);
});

test("every status survives the round trip through the sheet as its Persian label", async () => {
  const s = new MockScript();
  const A = await device({ server: s });
  const a = await withApplicant(A);
  A.confirmAnswer = true;
  for (const st of Object.keys(STATUSES)) await A.addExam({ status: st, examDateJStr: A.jDate(15), notes: st }, { applicantId: a });
  await A.connect();
  const labels = Object.fromEntries(s.rows("Exams").map(r => [r.notes, r.status]));
  for (const [k, [label]] of Object.entries(STATUSES)) assert.equal(labels[k], label, k);

  const B = await device({ server: s });
  await B.connect();
  const got = await B.live("exams");
  assert.equal(got.length, 11);
  for (const e of got) assert.equal(e.status, e.notes);
});
