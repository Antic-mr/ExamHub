/* Overdue exams, quick actions, reminders, clashes, payment warning, debts, «ثبت‌نام شده» migration. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot, wait } = require("./helpers/device");
const { MockScript } = require("./helpers/mock-script");

const devices = [];
async function device(opts) { const d = await boot(opts); devices.push(d); return d; }
test.afterEach(() => { while (devices.length) devices.pop().close(); });

async function people(d) {
  await d.addPerson({ first: "سارا", last: "احمدی", phone: "09121112233", firstEn: "Sara" });
  await d.addPerson({ first: "نیما", last: "کرمی", phone: "09121114455", firstEn: "Nima" });
  await d.addPerson({ first: "مهدی", last: "ربانی", phone: "09120003344", roles: ["teachers", "referrers"] });
  const [a, b] = (await d.live("applicants")).sort((x, y) => x.phone.localeCompare(y.phone));
  return { a, b, t: (await d.live("teachers"))[0], r: (await d.live("referrers"))[0] };
}
const byNote = async (d, n) => (await d.live("exams")).find(e => e.notes === n);

test("overdue: متقاضی آزمون / پیش‌رو / تغییر تاریخ with a past date get the red banner and quick actions", async () => {
  const d = await device();
  const { a } = await people(d);
  d.confirmAnswer = false; // keep the status as typed
  await d.addExam({ status: "requested", examDateJStr: d.jDate(-1), notes: "req" }, { applicantId: a.id });
  await d.addExam({ status: "upcoming", examDateJStr: d.jDate(-2), notes: "up" }, { applicantId: a.id });
  await d.addExam({ status: "rescheduled", examDateJStr: d.jDate(-3), notes: "res" }, { applicantId: a.id });
  await d.addExam({ status: "requested", examDateJStr: "", notes: "nodate" }, { applicantId: a.id });
  d.click('.tab-btn[data-view="dashboard"]');
  const banner = d.$("#overdueBanner");
  assert.equal(banner.hidden, false);
  assert.match(banner.textContent, /۳ آزمون تاریخش گذشته/);
  assert.equal(banner.querySelectorAll("[data-open-exam]").length, 3);

  const req = await byNote(d, "req");
  d.click(banner.querySelector(`[data-qa="done"][data-qa-id="${req.id}"]`));
  await d.until(async () => (await byNote(d, "req")).status === "done", "quick action");
  assert.equal((await byNote(d, "req")).history.at(-1).previousStatus, "requested");
  const up = await byNote(d, "up");
  d.click(d.$(`#overdueBanner [data-qa="failed"][data-qa-id="${up.id}"]`));
  await d.until(async () => (await byNote(d, "up")).status === "failed", "quick action failed");
  await d.until(() => /۱ آزمون/.test(d.$("#overdueBanner").textContent), "banner count to drop");

  // «تغییر تاریخ» opens the form with that status, and the form itself shows the quick actions too
  const res = await byNote(d, "res");
  d.click(d.$(`#overdueBanner [data-qa="reschedule"][data-qa-id="${res.id}"]`));
  assert.equal(d.$('#examForm [name="status"]').value, "rescheduled");
  assert.ok(d.$("#modalContent .alert-card [data-qa]"), "quick actions inside the exam form");
  d.fill(d.$("#examForm"), { examDateJStr: d.jDate(7) });
  await d.submit("#examForm");
  const moved = await byNote(d, "res");
  assert.equal(moved.status, "rescheduled");
  assert.equal(moved.examDateJ.join("/"), d.jDate(7).split("/").map(Number).join("/"));
  d.click('.tab-btn[data-view="dashboard"]');
  assert.equal(d.$("#overdueBanner").hidden, true);
  assert.deepEqual(d.errors.map(String), []);
});

test("reminders: tomorrow's exam and a score to record 10+ days after", async () => {
  const d = await device();
  const { a, b } = await people(d);
  await d.addExam({ examType: "IELTS", status: "upcoming", examDateJStr: d.jDate(1), examTime: "09:00", notes: "tomorrow" }, { applicantId: a.id });
  d.confirmAnswer = false;
  await d.addExam({ examType: "TOEFL", status: "done", examDateJStr: d.jDate(-12), notes: "noscore" }, { applicantId: b.id });
  await d.addExam({ examType: "TOEFL", status: "done", examDateJStr: d.jDate(-5), notes: "recent" }, { applicantId: b.id });
  d.click('.tab-btn[data-view="dashboard"]');
  const tm = await byNote(d, "tomorrow"), ns = await byNote(d, "noscore"), rc = await byNote(d, "recent");
  assert.equal(d.$("#smartCard").hidden, false);
  assert.ok(d.$(`#smartList [data-msg-exam="${tm.id}"][data-msg-kind="dayBefore"]`));
  assert.match(d.$("#smartList").textContent, /۱۲ روز از آزمون گذشته؛ نمره ثبت نشده/);
  assert.ok(d.$(`#smartList [data-open-exam="${ns.id}"]`));
  assert.ok(!d.$(`#smartList [data-open-exam="${rc.id}"]`), "not before 10 days");
  d.click(d.$(`#smartList [data-msg-exam="${tm.id}"]`));
  const msg = d.$("#msgQuick").value;
  assert.match(msg, /آزمون IELTS شما فردا/);
  assert.match(msg, /⏰ ساعت: ۰۹:۰۰/);
  assert.match(d.$("#modalContent a[href^='https://t.me/share']").href, /text=/);
});

test("clash: same teacher at the same time, and a duplicate exam, are asked before saving", async () => {
  const d = await device();
  const { a, b, t } = await people(d);
  await d.addExam({ examType: "IELTS", status: "upcoming", examDateJStr: d.jDate(3), examTime: "10:00", teacherId: t.id, notes: "first" }, { applicantId: a.id });
  let asked = "";
  d.confirmAnswer = () => false;
  d.window.confirm = (m) => { asked = m; return false; };
  // other applicant, same teacher, 30 minutes later: refused when the answer is no
  d.click('.tab-btn[data-view="exams"]'); d.click("#btnAddExamPage");
  const f = d.$("#examForm");
  f.querySelector('[name="applicantId"]').value = b.id;
  d.fill(f, { examType: "TOEFL", status: "upcoming", examDateJStr: d.jDate(3), examTime: "10:30", teacherId: t.id });
  assert.match(d.$("#clashBox").textContent, /تداخل استاد/, "shown live in the form");
  f.requestSubmit(); await wait(40);
  assert.match(asked, /تداخل استاد/);
  assert.equal((await d.live("exams")).length, 1);
  d.click("#mClose");
  // same applicant, same type, same day = duplicate
  asked = "";
  d.click("#btnAddExamPage");
  const g = d.$("#examForm");
  g.querySelector('[name="applicantId"]').value = a.id;
  d.fill(g, { examType: "IELTS", status: "upcoming", examDateJStr: d.jDate(3), examTime: "15:00" });
  g.requestSubmit(); await wait(40);
  assert.match(asked, /تکراری/);
  assert.equal((await d.live("exams")).length, 1);
  d.click("#mClose");
  // accepted: saved, and listed under the «تداخل یا تکراری» filter
  d.window.confirm = () => true;
  await d.addExam({ examType: "IELTS", status: "upcoming", examDateJStr: d.jDate(3), examTime: "15:00", notes: "dup" }, { applicantId: a.id });
  const sel = d.$("#examStatusFilter"); sel.value = "__conflict"; sel.dispatchEvent(new d.window.Event("change"));
  assert.equal(new Set(d.$$("#examsList [data-open-exam]").map(x => x.dataset.openExam)).size, 2);
});

test("success without an amount is flagged; report shows debts per referrer and teacher", async () => {
  const d = await device();
  const { a, b, t, r } = await people(d);
  await d.addExam({ examType: "IELTS", status: "success", examDateJStr: d.jDate(-3), referrerId: r.id, teacherId: t.id, notes: "nopay" }, { applicantId: a.id });
  assert.match(d.toast(), /مبلغ ثبت نشده/);
  await d.addExam({ examType: "TOEFL", status: "success", examDateJStr: d.jDate(-4), referrerId: r.id, teacherId: t.id, amount: "1500000" }, { applicantId: b.id });
  await d.addExam({ examType: "TOEFL", status: "upcoming", examDateJStr: d.jDate(4), referrerId: r.id, amount: "250", currency: "usd", referrerFee: "59" }, { applicantId: b.id });
  await d.addExam({ examType: "IELTS", status: "cancelled", examDateJStr: d.jDate(9), referrerId: r.id, amount: "999" }, { applicantId: a.id });
  d.click('.tab-btn[data-view="dashboard"]');
  assert.match(d.$("#smartList").textContent, /موفق است ولی مبلغ ثبت نشده/);
  d.click('.tab-btn[data-view="reports"]');
  d.click("#btnRunReport");
  const debts = d.$("#reportDebts").textContent;
  assert.match(debts, /بدهی\) هر معرف/);
  assert.match(debts, /مهدی ربانی۲1,500,000250/, "two paid exams, toman and dollars apart, cancelled left out");
  assert.match(debts, /بدهی\) هر استاد/);
  assert.match(debts, /59 دلار/, "referrer's share in the referrer table");
  const fee = (await d.live("exams")).find(e => e.referrerFee);
  assert.equal(fee.referrerFee, 59);
});

test("«ثبت‌نام شده» is gone: old exams on the device and rows from the sheet become «پیش‌رو»", async () => {
  const s = new MockScript();
  s.seed("Exams", [{ id: "s1", applicantId: "x", examType: "IELTS", status: "ثبت‌نام شده", examDate: "1405/10/10", updatedAt: "2026-01-01T00:00:00.000Z", deleted: "" }]);
  const d = await device({ server: s });
  await d.put("exams", { id: "local1", applicantId: "x", examType: "TOEFL", status: "registered", examDateJ: [1405, 10, 11], updatedAt: "2026-01-01T00:00:00.000Z" });
  const d2 = await device({ server: s, idb: d.idb });
  assert.equal((await d2.live("exams")).find(e => e.id === "local1").status, "upcoming");
  await d2.connect();
  const got = await d2.live("exams");
  assert.equal(got.find(e => e.id === "s1").status, "upcoming");
  assert.equal(s.row("Exams", "local1").status, "پیش‌رو", "the fix reaches the sheet");
  assert.ok(!d2.$$('#examStatusFilter option').some(o => o.value === "registered" || o.textContent.includes("ثبت‌نام")));
});

test("«📨 پیام» on an exam opens the messages page on it, the type chosen by status and date", async () => {
  const d = await device();
  const { a, b } = await people(d);
  await d.addExam({ examType: "IELTS", status: "upcoming", examDateJStr: d.jDate(1), examTime: "09:00", notes: "tomorrow" }, { applicantId: a.id });
  await d.addExam({ examType: "TOEFL", status: "success", examDateJStr: d.jDate(-20), sc_R: "5.5", sc_L: "6", sc_S: "3.5", sc_W: "5.5", amount: "10", notes: "result" }, { applicantId: b.id });
  const tm = await byNote(d, "tomorrow"), rs = await byNote(d, "result");

  // from the exams list
  d.click('.tab-btn[data-view="exams"]');
  d.click(d.$(`#examsList [data-goto-msg="${tm.id}"]`));
  assert.ok(d.$("#view-settings").classList.contains("active"));
  assert.ok(d.$('[data-set-pane="messages"]').classList.contains("active"));
  assert.equal(d.$("#msgExamSelect").value, tm.id);
  assert.equal(d.$("#msgArea").style.display, "block");
  assert.match(d.$("#msgApplicant").value, /آزمون IELTS شما فردا/, "day-before reminder chosen by date");
  assert.equal(d.$("#modalOverlay").classList.contains("open"), false, "no exam form opened");

  // from the exam form
  d.click('.tab-btn[data-view="exams"]');
  d.click(d.$(`#examsList [data-open-exam="${rs.id}"]`));
  d.click(d.$(`#modalContent [data-goto-msg="${rs.id}"]`));
  assert.equal(d.$("#modalOverlay").classList.contains("open"), false, "form closed");
  assert.equal(d.$("#msgExamSelect").value, rs.id);
  assert.match(d.$("#msgApplicant").value, /تبریک/);
  assert.match(d.$("#msgApplicant").value, /Overall 5\.0/);

  // from the applicant's page
  d.click('.tab-btn[data-view="people"]');
  d.click(d.$(`#applicantsList [data-open-applicant="${a.id}"]`));
  d.click(d.$(`#personPage [data-goto-msg="${tm.id}"]`));
  assert.equal(d.$("#msgExamSelect").value, tm.id);
  // and from the dashboard
  d.click('.tab-btn[data-view="dashboard"]');
  d.click(d.$(`#upcomingExams [data-goto-msg="${tm.id}"]`));
  assert.equal(d.$("#msgExamSelect").value, tm.id);
  assert.deepEqual(d.errors.map(String), []);
});

test("«📤 اشتراک» opens the phone's share sheet with the message, or copies where there is none", async () => {
  const d = await device();
  const { a } = await people(d);
  await d.addExam({ examType: "IELTS", status: "upcoming", examDateJStr: d.jDate(5), notes: "x" }, { applicantId: a.id });
  const e = await byNote(d, "x");
  d.click('.tab-btn[data-view="exams"]');
  d.click(d.$(`#examsList [data-goto-msg="${e.id}"]`));
  for (const k of ["msgApplicant", "msgTeacher", "msgReferrer"]) assert.ok(d.$(`[data-share="${k}"]`), k);
  const shared = [];
  Object.defineProperty(d.window.navigator, "share", { value: async (o) => { shared.push(o); }, configurable: true });
  d.click('[data-share="msgApplicant"]');
  await wait(20);
  assert.equal(shared.length, 1);
  assert.equal(shared[0].text, d.$("#msgApplicant").value);
  // no share sheet: copied instead
  delete d.window.navigator.share;
  const copied = [];
  Object.defineProperty(d.window.navigator, "clipboard", { value: { writeText: async (t) => { copied.push(t); } }, configurable: true });
  d.click('[data-share="msgApplicant"]');
  await wait(20);
  assert.equal(copied[0], d.$("#msgApplicant").value);
  assert.match(d.toast(), /کپی شد/);
});

test("reminder to tell the applicant and the teacher: marks per person, reset by a new date, synced", async () => {
  const s = new MockScript();
  const d = await device({ server: s });
  const { a, t } = await people(d);
  await d.addExam({ examType: "IELTS", status: "upcoming", examDateJStr: d.jDate(1), examTime: "09:00", teacherId: t.id, notes: "n" }, { applicantId: a.id });
  let e = await byNote(d, "n");
  d.click('.tab-btn[data-view="dashboard"]');
  assert.match(d.$("#smartList .notify-alert").textContent, /۲ پیام/);
  assert.equal(d.$$(`#smartList [data-notify-share="${e.id}"]`).length, 2, "applicant and teacher");

  // sharing the applicant message marks it sent
  const shared = [];
  Object.defineProperty(d.window.navigator, "share", { value: async (o) => { shared.push(o.text); }, configurable: true });
  d.click(d.$(`#smartList [data-notify-share="${e.id}"][data-who="a"]`));
  await d.until(async () => (await byNote(d, "n")).notified?.a === d.jDate(1), "applicant marked");
  assert.match(shared[0], /سارا احمدی گرامی/);
  assert.match(shared[0], /آزمون IELTS شما فردا/);
  await d.until(() => /۱ پیام/.test(d.$("#smartList").textContent), "count drops");

  // the teacher by hand ("✓ فرستادم"), then nothing left
  d.click(d.$(`#smartList [data-notify-toggle="${e.id}"][data-who="t"]`));
  await d.until(async () => !!(await byNote(d, "n")).notified?.t, "teacher marked");
  await d.until(() => !d.$("#smartList .notify-alert"), "alert gone");

  // the messages page shows the same ticks
  d.click(d.$(`#upcomingExams [data-goto-msg="${e.id}"]`));
  assert.equal(d.$("#sentA").checked, true);
  assert.equal(d.$("#sentT").checked, true);

  // goes to the sheet and back
  await d.connect();
  assert.deepEqual(JSON.parse(s.row("Exams", e.id).notified), { a: d.jDate(1), t: d.jDate(1) });

  // a new date asks again
  await d.editExam(e.id, { examDateJStr: d.jDate(2) });
  d.click('.tab-btn[data-view="dashboard"]');
  assert.match(d.$("#smartList .notify-alert").textContent, /۲ پیام/);
  assert.deepEqual(d.errors.map(String), []);
});

test("applicant (داوطلب) message is formal, in the layout of Mahdi's sample", async () => {
  const d = await device();
  const { a, t } = await people(d);
  await d.addExam({ examType: "TOEFL", status: "upcoming", examDateJStr: d.jDate(5), examTime: "19:30", teacherId: t.id, notes: "s" }, { applicantId: a.id });
  const e = await byNote(d, "s");
  d.click('.tab-btn[data-view="exams"]');
  d.click(d.$(`#examsList [data-goto-msg="${e.id}"]`));
  const text = d.$("#msgApplicant").value, lines = text.split("\n");
  assert.deepEqual(lines.slice(0, 5), ["با سلام و احترام", "سارا احمدی گرامی", "", "جزئیات آزمون شما به شرح زیر است:", ""]);
  assert.equal(lines[5], "📝 آزمون: TOEFL");
  assert.match(lines[6], /^📅 \S+ [۰-۹]+ \S+ [۰-۹]{4}$/);
  assert.match(lines[7], /^🗓 [A-Z][a-z]+day, \d{1,2} [A-Z][a-z]+ \d{4}$/);
  assert.equal(lines[8], "⏰ ساعت: ۱۹:۳۰");
  assert.equal(lines[9], "📌 وضعیت: پیش‌رو");
  assert.deepEqual(lines.slice(10), ["", "✅ خواهشمند است ۳۰ دقیقه پیش از شروع آزمون آماده باشید.", "🛂 لطفاً گذرنامهٔ خود را در دسترس داشته باشید.", "", "با آرزوی موفقیت 🌹"]);
  // no casual wording in any applicant message
  const casual = /عزیز|داری|بذار|اومد|میشه|حالت|آزمونت|می‌ترکونی|باش(\s|$)/m;
  for (const k of ["auto", "dayBefore", "morning", "score"]) {
    const sel = d.$("#msgKind"); sel.value = k; sel.dispatchEvent(new d.window.Event("change"));
    const m = d.$("#msgApplicant").value;
    assert.doesNotMatch(m, casual, k);
    assert.match(m, /^با سلام و احترام\nسارا احمدی گرامی/, k);
  }
  // teacher and referrer messages are unchanged
  assert.match(d.$("#msgTeacher").value, /^سلام استاد /);
});
