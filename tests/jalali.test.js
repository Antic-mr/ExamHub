/* js/jalali.js (pure) and DatePick's Jalali/Gregorian pairing. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { boot } = require("./helpers/device");

const ctx = { window: {} };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", "jalali.js"), "utf8"), ctx);
const { Jalali, toLatinDigits } = ctx.window;
const arr = (x) => [...x]; // values come from another realm

// independent reference: the Persian calendar built into Node's ICU
const icu = new Intl.DateTimeFormat("en-u-ca-persian-nu-latn", { year: "numeric", month: "numeric", day: "numeric", timeZone: "UTC" });
function icuJalali(gy, gm, gd) {
  const p = Object.fromEntries(icu.formatToParts(new Date(Date.UTC(gy, gm - 1, gd))).map(x => [x.type, x.value]));
  return [parseInt(p.year, 10), +p.month, +p.day];
}

test("known Nowruz and year-end dates", () => {
  const known = [
    [[1399, 12, 30], [2021, 3, 20]], // 1399 is a leap year
    [[1400, 1, 1], [2021, 3, 21]],
    [[1403, 1, 1], [2024, 3, 20]],
    [[1403, 12, 30], [2025, 3, 20]],
    [[1404, 1, 1], [2025, 3, 21]],
    [[1405, 1, 1], [2026, 3, 21]],
    [[1405, 9, 20], [2026, 12, 11]],
    [[1357, 11, 22], [1979, 2, 11]],
    [[1348, 10, 11], [1970, 1, 1]],
  ];
  for (const [j, g] of known) {
    assert.deepEqual(arr(Jalali.toGregorian(...j)), g, `${j} -> ${g}`);
    assert.deepEqual(arr(Jalali.toJalali(...g)), j, `${g} -> ${j}`);
  }
});

test("matches the ICU Persian calendar every day from 1990 to 2060", () => {
  const start = Date.UTC(1990, 0, 1), end = Date.UTC(2060, 11, 31);
  for (let t = start; t <= end; t += 864e5) {
    const d = new Date(t);
    const g = [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
    const j = arr(Jalali.toJalali(...g));
    assert.deepEqual(j, icuJalali(...g), g.join("-"));
    assert.deepEqual(arr(Jalali.toGregorian(...j)), g, "round trip " + j.join("/"));
  }
});

test("leap years and month lengths", () => {
  for (const y of [1395, 1399, 1403, 1408]) assert.equal(Jalali.isLeapJalaliYear(y), true, y);
  for (const y of [1400, 1401, 1402, 1404, 1405, 1406, 1407]) assert.equal(Jalali.isLeapJalaliYear(y), false, y);
  assert.equal(Jalali.jalMonthLength(1404, 1), 31);
  assert.equal(Jalali.jalMonthLength(1404, 6), 31);
  assert.equal(Jalali.jalMonthLength(1404, 7), 30);
  assert.equal(Jalali.jalMonthLength(1404, 11), 30);
  assert.equal(Jalali.jalMonthLength(1404, 12), 29);
  assert.equal(Jalali.jalMonthLength(1403, 12), 30);
});

test("parse accepts Persian/Arabic digits and - or / and rejects junk", () => {
  assert.deepEqual(arr(Jalali.parse("1404/02/05")), [1404, 2, 5]);
  assert.deepEqual(arr(Jalali.parse("۱۴۰۴/۰۲/۰۵")), [1404, 2, 5]);
  assert.deepEqual(arr(Jalali.parse("١٤٠٤-٢-٥")), [1404, 2, 5]);
  assert.deepEqual(arr(Jalali.parse(" 1404-2-5 ")), [1404, 2, 5]);
  for (const bad of ["", null, undefined, "1404/02", "abc", "1404/02/05 10:00", "14040205"]) assert.equal(Jalali.parse(bad), null, String(bad));
});

test("format pads month and day", () => {
  assert.equal(Jalali.format(1404, 2, 5), "1404/02/05");
  assert.equal(Jalali.format(1404, 12, 29), "1404/12/29");
  assert.equal(toLatinDigits("۰۹:۳۰ و ٧"), "09:30 و 7");
});

test("fromDate / toDate use local calendar days", () => {
  assert.deepEqual(arr(Jalali.fromDate(new Date(2025, 2, 21, 23, 30))), [1404, 1, 1]);
  const d = Jalali.toDate(1404, 1, 1);
  assert.deepEqual([d.getFullYear(), d.getMonth() + 1, d.getDate()], [2025, 3, 21]);
  assert.equal(Jalali.MONTH_NAMES.length, 12);
  assert.equal(Jalali.MONTH_NAMES[0], "فروردین");
});

test("date field: typing Jalali fills the Gregorian box and the other way round", async () => {
  const d = await boot();
  try {
    assert.equal(d.window.DatePick.gregorianOf([1404, 1, 1]), "2025-03-21");
    d.click('.tab-btn[data-view="exams"]');
    d.click("#btnAddExamPage");
    const jin = d.$('#examForm [name="examDateJStr"]'), gout = d.$("#examForm .dp-g");
    jin.value = "۱۴۰۴/۰۱/۰۱";
    jin.dispatchEvent(new d.window.Event("change", { bubbles: true }));
    assert.match(gout.textContent, /جمعه/);
    assert.match(gout.textContent, /Friday, 21 Mar 2025|Friday, 21 March 2025/);
    jin.value = "1404/12/30"; // 1404 is not leap: no such day
    jin.dispatchEvent(new d.window.Event("change", { bubbles: true }));
    assert.equal(gout.textContent, "");
    // picking a day in the pop-up calendar writes the Jalali date
    d.click(jin);
    d.click(d.$('#examForm .dp-pop [data-today="1"]'));
    assert.equal(jin.value, d.jDate(0));
    assert.deepEqual(d.errors.map(String), []);
  } finally { d.close(); }
});
