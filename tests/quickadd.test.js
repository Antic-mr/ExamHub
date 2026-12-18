/* Quick add: one sentence -> exam fields (js/quickadd.js). Pure functions, no browser needed. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
globalThis.window = globalThis.window || globalThis;
require("../js/jalali.js");
const Q = require("../js/quickadd.js");

const P = (names, id, phone) => ({ id, names, phone });
const ctx = {
  today: [1405, 9, 27], // 2026-12-18
  types: ["TOEFL", "سایر", "Duolingo", "GRE", "IELTS online", "CENT-S", "NATTI", "TOLC", "Language Cert", "IELTS center"],
  applicants: [P(["علی رضایی", "Ali Rezaei"], "a1", "09121112233"), P(["Farzad Fotouhi", "فرزاد فتوحی"], "a2"), P(["سارا رضایی"], "a3")],
  teachers: [P(["مهرداد شیبانی", "Mr Sheibani"], "t1"), P(["مهدی ربانی", "Mr Rabani"], "t2"), P(["رضا غلامی", "Mr Gholami"], "t3")],
  referrers: [P(["مهدی ربانی", "Mr Rabani"], "r1"), P(["دکتر شیبانی افق روشن", "Dr Sheibani"], "r2"), P(["مهرداد شیبانی"], "r3"), P(["پدرام فرصت صفایی", "Mr Pedram"], "r4")],
};
const run = (t) => { const p = Q.parseLocal(t, ctx); return { p, r: Q.resolve(p, ctx) }; };

test("full Persian sentence with Persian digits", () => {
  const { p, r } = run("علی رضایی رو برای آیلتس آنلاین ۵ دی ساعت ۱۰ صبح ثبت کن، استاد شیبانی، معرف ربانی، ۲ میلیون تومان");
  assert.equal(p.examType, "IELTS online");
  assert.deepEqual(p.dateJ, [1405, 10, 5]);
  assert.equal(p.time, "10:00");
  assert.equal(p.amount, 2000000);
  assert.equal(p.currency, "");
  assert.equal(p.status, "registered");
  assert.deepEqual([r.applicant.ids[0], r.applicant.sure], ["a1", true]);
  assert.deepEqual([r.teacher.ids[0], r.teacher.sure], ["t1", true]);
  assert.deepEqual([r.referrer.ids[0], r.referrer.sure], ["r1", true]);
});

test("new applicant, Jalali numeric date, grouped amount", () => {
  const { p, r } = run("ثبت نام محمد حسینی تافل 1405/10/20 ساعت 14:30 استاد غلامی مبلغ 3,500,000");
  assert.equal(p.applicantName, "محمد حسینی");
  assert.equal(p.examType, "TOEFL");
  assert.deepEqual(p.dateJ, [1405, 10, 20]);
  assert.equal(p.time, "14:30");
  assert.equal(p.amount, 3500000);
  assert.equal(r.applicant.ids.length, 0);
  assert.equal(r.teacher.ids[0], "t3");
});

test("English sentence, Gregorian date, dollars", () => {
  const { p } = run("Register Sara Ahmadi for IELTS center on 26 Dec at 9am teacher Gholami 200 dollars");
  assert.equal(p.applicantName, "Sara Ahmadi");
  assert.equal(p.examType, "IELTS center");
  assert.deepEqual(p.dateJ, [1405, 10, 5]); // 2026-12-26
  assert.equal(p.time, "09:00");
  assert.deepEqual([p.amount, p.currency], [200, "usd"]);
});

test("relative days, afternoon, phone, «یک و نیم میلیون»", () => {
  let { p, r } = run("فرزاد فتوحی سنت اس فردا ساعت ۳ بعدازظهر معرف پدرام ۱۵۰ دلار");
  assert.equal(p.examType, "CENT-S");
  assert.deepEqual(p.dateJ, [1405, 9, 28]);
  assert.equal(p.time, "15:00");
  assert.equal(r.applicant.ids[0], "a2");
  assert.equal(r.referrer.ids[0], "r4");
  ({ p } = run("دولینگو برای نیما کریمی 0915 123 4567 پس فردا یک و نیم میلیون"));
  assert.equal(p.applicantName, "نیما کریمی");
  assert.equal(p.applicantPhone, "09151234567");
  assert.deepEqual(p.dateJ, [1405, 9, 29]);
  assert.equal(p.amount, 1500000);
});

test("«دکتر شیبانی» is the referrer called Dr Sheibani, not Mehrdad", () => {
  const { r } = run("ثبت آزمون IELTS online برای Reza Moradi تاریخ 2027-01-10 ساعت 8:30 معرف دکتر شیبانی");
  assert.equal(r.referrer.ids[0], "r2");
});

test("a surname shared by two applicants is not guessed", () => {
  const { r } = run("رضایی تافل");
  assert.equal(r.applicant.sure, false);
  assert.deepEqual(r.applicant.ids.sort(), ["a1", "a3"]);
});

test("a date without a year that has passed goes to next year", () => {
  const { p } = run("سارا رضایی تافل ۱۰ مهر");
  assert.deepEqual(p.dateJ, [1406, 7, 10]);
});

test("AI answer is normalised the same way", () => {
  const p = Q.fromAi({ applicantName: "Reza Moradi", examType: "toefl", date: "2027-01-10", calendar: "gregorian", time: "8:30", amount: "2000000", currency: "toman", status: "registered" }, ctx);
  assert.equal(p.examType, "TOEFL");
  assert.deepEqual(p.dateJ, [1405, 10, 20]);
  assert.equal(p.time, "08:30");
  assert.equal(p.amount, 2000000);
  const j = Q.fromAi({ applicantName: "x", date: "1405-10-05", calendar: "jalali", status: "weird" }, ctx);
  assert.deepEqual(j.dateJ, [1405, 10, 5]);
  assert.equal(j.status, "registered");
});
