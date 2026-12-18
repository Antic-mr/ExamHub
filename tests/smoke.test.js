/* Smoke test: the real page boots, every section renders, and the main flows work without errors. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { boot } = require("./helpers/device");

const ROOT = path.join(__dirname, "..");
const VIEWS = ["dashboard", "people", "exams", "calendar", "reports", "settings"];

let d;
test.before(async () => { d = await boot(); });
test.after(() => d.close());

test("boots with no errors, sync off, default exam types", async () => {
  assert.deepEqual(d.errors.map(String), []);
  assert.equal(d.syncIcon(), "☁️");
  assert.deepEqual((await d.live("examTypes")).map(t => t.name).sort(), ["Duolingo", "GRE", "IELTS", "TOEFL", "سایر"]);
  assert.equal(d.document.documentElement.getAttribute("dir"), "rtl");
});

test("every tab opens and renders", () => {
  for (const v of VIEWS) {
    d.click(`.tab-btn[data-view="${v}"]`);
    assert.ok(d.$(`#view-${v}`).classList.contains("active"), v);
    assert.equal(d.$$(".view.active").length, 1, v);
  }
  assert.deepEqual(d.errors.map(String), []);
});

test("people: a person with three roles, a teacher, a referrer", async () => {
  await d.addPerson({ first: "امیر", last: "نوری", phone: "0912 345 6789", roles: ["applicants", "teachers", "referrers"] });
  await d.addPerson({ first: "استاد", last: "کاظمی", phone: "09351234567", roles: ["teachers"] });
  assert.equal((await d.live("applicants")).length, 1);
  assert.equal((await d.live("teachers")).length, 2);
  assert.equal((await d.live("referrers")).length, 1);

  // same number in the same role is refused
  await d.addPerson({ first: "تکراری", phone: "+98 912 345 6789", roles: ["applicants"] }).catch(() => {});
  assert.match(d.toast(), /قبلاً/);
  d.click("#mClose");
  assert.equal((await d.live("applicants")).length, 1);

  // live search with Persian digits
  d.click('.tab-btn[data-view="people"]');
  const q = d.$("#searchApplicant");
  q.value = "۰۹۱۲ ۳۴۵"; q.dispatchEvent(new d.window.Event("input"));
  assert.equal(d.$$("#applicantsList [data-open-applicant]").length > 0, true);
  q.value = "کسی نیست"; q.dispatchEvent(new d.window.Event("input"));
  assert.equal(d.$$("#applicantsList [data-open-applicant]").length, 0);
  q.value = ""; q.dispatchEvent(new d.window.Event("input"));
});

test("exams: add through the applicant search box, with teacher and referrer", async () => {
  const [a] = await d.live("applicants");
  const t = (await d.live("teachers")).find(x => x.name === "استاد کاظمی");
  const [r] = await d.live("referrers");
  d.click('.tab-btn[data-view="exams"]');
  d.click("#btnAddExamPage");
  const f = d.$("#examForm");
  const q = f.querySelector(".ap-q");
  q.value = "امیر"; q.dispatchEvent(new d.window.Event("input"));
  d.click(f.querySelector(`.ap-item[data-id="${a.id}"]`));
  assert.equal(f.querySelector('[name="applicantId"]').value, a.id);
  d.fill(f, { examType: "TOEFL", status: "upcoming", examDateJStr: d.jDate(0), examTime: "10:00", teacherId: t.id, referrerId: r.id, amount: "2500000", notes: "اولین آزمون" });
  await d.submit("#examForm");
  const [e] = await d.live("exams");
  assert.equal(e.applicantId, a.id);
  assert.equal(e.teacherId, t.id);
  assert.equal(e.amount, 2500000);

  d.click('.tab-btn[data-view="dashboard"]');
  assert.ok(d.$(`#todayExams [data-open-exam="${e.id}"]`), "today's exam on the dashboard");
  // morning-of reminder with a ready message
  assert.ok(d.$(`#smartList [data-msg-exam="${e.id}"][data-msg-kind="morning"]`), "reminder for today's exam");
  d.click(d.$(`#smartList [data-msg-exam="${e.id}"]`));
  assert.match(d.$("#msgQuick").value, /امروز برگزار می‌شود/);
  d.click("#mClose");
});

test("an exam without an applicant is not saved", async () => {
  const n = (await d.live("exams")).length;
  d.click('.tab-btn[data-view="exams"]');
  d.click("#btnAddExamPage");
  d.$("#examForm").requestSubmit();
  await d.wait(30);
  assert.match(d.toast(), /متقاضی/);
  assert.equal((await d.live("exams")).length, n);
  d.click("#mClose");
});

test("person pages for applicant and teacher", async () => {
  const [a] = await d.live("applicants");
  d.click('.tab-btn[data-view="people"]');
  d.click(d.$(`#applicantsList [data-open-applicant="${a.id}"]`));
  assert.ok(d.$("#view-person").classList.contains("active"));
  assert.match(d.$("#personPage").textContent, /امیر نوری/);
  assert.match(d.$("#personPage").textContent, /TOEFL/);

  const t = (await d.live("teachers")).find(x => x.name === "استاد کاظمی");
  d.click('.tab-btn[data-view="people"]');
  d.click('[data-people-tab="teachers"]');
  d.click(d.$(`#teachersList [data-open-teacher="${t.id}"]`));
  assert.match(d.$("#personPage").textContent, /استاد کاظمی/);
  assert.match(d.$("#personPage").textContent, /امیر نوری/, "lists the teacher's applicants");
  assert.deepEqual(d.errors.map(String), []);
});

test("calendar, report and messages show the exam", async () => {
  const [e] = await d.live("exams");
  d.click('.tab-btn[data-view="calendar"]');
  assert.ok(d.$$("#calGrid *").length > 28, "calendar grid drawn");

  d.click('.tab-btn[data-view="reports"]');
  d.click("#btnRunReport");
  assert.equal(d.$$("#reportTable tbody tr").length, 1);
  assert.match(d.$("#reportTable").textContent, /امیر نوری/);

  d.openMessages();
  const sel = d.$("#msgExamSelect");
  sel.value = e.id; sel.dispatchEvent(new d.window.Event("change"));
  assert.equal(d.$("#msgArea").style.display, "block");
  const msg = d.$("#msgApplicant").value;
  assert.match(msg, /امیر نوری گرامی/);
  assert.match(msg, /پیش‌رو/);
  assert.match(msg, /📅 (شنبه|یکشنبه|دوشنبه|سه‌شنبه|چهارشنبه|پنج‌شنبه|جمعه) [۰-۹]+ \S+ [۰-۹]{4}/, "weekday + Shamsi date");
  assert.match(msg, /🗓 (Sun|Mon|Tues|Wednes|Thurs|Fri|Satur)day, \d{1,2} [A-Z][a-z]+ \d{4}/, "weekday + Gregorian date");
  assert.match(msg, /⏰ ساعت: ۱۰:۰۰/);
  assert.doesNotMatch(msg, /\n\n\n/);
  const kind = d.$("#msgKind");
  kind.value = "dayBefore"; kind.dispatchEvent(new d.window.Event("change"));
  assert.match(d.$("#msgApplicant").value, /آزمون TOEFL شما فردا برگزار خواهد شد/);
  assert.match(d.$("#msgTeacher").value, /استاد کاظمی/);
  assert.match(d.$("#msgReferrer").value, /امیر نوری/);
  assert.deepEqual(d.errors.map(String), []);
});

test("settings: add an exam type", async () => {
  d.click('.tab-btn[data-view="settings"]');
  d.click("#btnAddExamType");
  d.fill(d.$("#typeForm"), { name: "PTE" });
  await d.submit("#typeForm");
  assert.ok((await d.live("examTypes")).some(t => t.name === "PTE"));
  assert.match(d.$("#examTypesList").textContent, /PTE/);
});

test("no errors in the whole run", () => {
  assert.deepEqual(d.errors.map(String), []);
});

test("service worker pre-caches every script the page loads", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  const srcs = [...html.matchAll(/<(?:script|link)\b[^>]*(?:src|href)="\.\/([^"]+)"/g)].map(m => m[1]);
  assert.ok(srcs.length >= 6);
  for (const s of srcs) assert.ok(sw.includes(`"./${s}"`), `sw.js precache is missing ./${s}`);
  for (const s of srcs) assert.ok(fs.existsSync(path.join(ROOT, s)), `missing file ${s}`);
  assert.match(sw, /examhub-cache-v\d+/);
});
