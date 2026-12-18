/* Calendar: the month's exams listed under the grid; tapping a day shows only that day. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { boot } = require("./helpers/device");

let d;
test.before(async () => { d = await boot(); });
test.after(() => d.close());

test("month summary by default, one day on tap, back with «کل ماه» or a second tap", async () => {
  await d.addPerson({ first: "سارا", last: "احمدی", phone: "09121112233", firstEn: "Sara" });
  await d.addPerson({ first: "نیما", last: "کرمی", phone: "09121114455", firstEn: "Nima" });
  const [a, b] = (await d.live("applicants")).sort((x, y) => x.phone.localeCompare(y.phone));
  // two exams on two days of the same Jalali month (the 10th and the 20th of this month)
  const J = d.window.Jalali, [y, m] = J.fromDate(new Date());
  await d.addExam({ examType: "IELTS", status: "upcoming", examDateJStr: J.format(y, m, 20), examTime: "15:00", notes: "late" }, { applicantId: a.id });
  await d.addExam({ examType: "TOEFL", status: "awaiting", examDateJStr: J.format(y, m, 10), examTime: "09:30", notes: "early" }, { applicantId: b.id });
  const exams = await d.live("exams");
  const early = exams.find(e => e.notes === "early"), late = exams.find(e => e.notes === "late");

  d.click('.tab-btn[data-view="calendar"]');
  const rows = () => d.$$("#calDayExams [data-open-exam]").map(r => r.dataset.openExam);
  assert.deepEqual(rows(), [early.id, late.id], "whole month, in date order");
  assert.match(d.$("#calSelectedTitle").textContent, /آزمون‌های/);
  const first = d.$(`#calDayExams [data-open-exam="${early.id}"]`).textContent;
  assert.match(first, /نیما کرمی/);
  assert.match(first, /TOEFL/);
  assert.match(first, /منتظر نتیجه/);
  assert.match(first, /۱۰/);
  assert.match(first, /۰۹:۳۰/);

  // tap the 20th: only that day, with «کل ماه»
  d.click(d.$('#calGrid [data-day="20"]'));
  assert.deepEqual(rows(), [late.id]);
  assert.ok(d.$("#calShowMonth"));
  d.click("#calShowMonth");
  assert.deepEqual(rows(), [early.id, late.id]);

  // tap twice = back to the month
  d.click(d.$('#calGrid [data-day="10"]'));
  assert.deepEqual(rows(), [early.id]);
  d.click(d.$('#calGrid [data-day="10"]'));
  assert.deepEqual(rows(), [early.id, late.id]);

  // another month: its own list
  d.click("#calNext");
  assert.deepEqual(rows(), []);
  assert.match(d.$("#calDayExams").textContent, /در این ماه آزمونی ثبت نشده/);
  d.click("#calPrev");
  assert.deepEqual(rows(), [early.id, late.id]);
  assert.deepEqual(d.errors.map(String), []);
});
