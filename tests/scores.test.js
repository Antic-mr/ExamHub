/* Per-exam-type scores (js/scores.js) and how the exam form, lists, sync and the legacy result text use them. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Scores = require("../js/scores.js");
const { boot } = require("./helpers/device");
const { MockScript } = require("./helpers/mock-script");

const devices = [];
async function device(opts) { const d = await boot(opts); devices.push(d); return d; }
test.afterEach(() => { while (devices.length) devices.pop().close(); });

/* ---- pure functions ---- */
test("exam type names map to their score scheme", () => {
  const m = { "IELTS online": "ielts", "IELTS center": "ielts", TOEFL: "toefl", "CENT-S": "cents", Duolingo: "duolingo",
    "Language Cert": "lcert", LanguageCert: "lcert", GRE: "gre", NATTI: "other", TOLC: "other", "سایر": "other", "": "other" };
  for (const [t, k] of Object.entries(m)) assert.equal(Scores.schemeOf(t), k, t);
});

test("IELTS and TOEFL overall: mean rounded to the nearest 0.5", () => {
  assert.equal(Scores.autoOverall("ielts", { L: 6, R: 6.5, W: 6.5, S: 6.5 }), 6.5); // 6.375
  assert.equal(Scores.autoOverall("ielts", { L: 6, R: 6, W: 6, S: 6.5 }), 6);       // 6.125
  assert.equal(Scores.autoOverall("ielts", { L: 7, R: 7, W: 6.5, S: 7 }), 7);        // 6.875
  assert.equal(Scores.autoOverall("ielts", { L: 7, R: 7 }), null, "needs all four");
  assert.equal(Scores.autoOverall("toefl", { R: 5.5, L: 6, S: 3.5, W: 5.5 }), 5);    // 5.125
  assert.equal(Scores.autoOverall("lcert", { L: 70, R: 81, W: 66, S: 75 }), 73);
  assert.equal(Scores.autoOverall("gre", { V: 155, Q: 165, AW: 4 }), 320);
  assert.equal(Scores.autoOverall("duolingo", { lit: 120, comp: 125 }), null, "Duolingo overall is typed");
});

test("CENT-S: totals per column, only the correct count is the score", () => {
  const s = { rc_c: 10, rc_i: 0, rc_u: 0, math_c: 14, math_i: 1, math_u: 0, rtd_c: 15, rtd_i: 0, rtd_u: 0,
    bio_c: 1, bio_i: 9, bio_u: 0, chem_c: 4, chem_i: 6, chem_u: 0, phys_c: 5, phys_i: 0, phys_u: 0 };
  const t = Scores.centsTotals(s);
  assert.deepEqual([t.c, t.i, t.u], [49, 16, 0]);
  assert.equal(Scores.autoOverall("cents", s), 49);
  assert.equal(Scores.mainScore("CENT-S", s), 49);
  assert.equal(Scores.summary("CENT-S", { ...s, overall: 49 }), "49 درست (16 غلط، 0 نزده) — RC 10 · Math 14/1 · RTD 15 · Bio 1/9 · Chem 4/6 · Phys 5");
});

test("old result text Overall=R/L/S/W is read in either order", () => {
  const want = { R: 5.5, L: 6, S: 3.5, W: 5.5, overall: 5 };
  assert.deepEqual(Scores.parseLegacy("TOEFL", "5=5.5/6/3.5/5.5"), want);
  assert.deepEqual(Scores.parseLegacy("TOEFL", "5.5/6/3.5/5.5=5"), want);
  assert.deepEqual(Scores.parseLegacy("TOEFL", "۵=۵٫۵/۶/۳٫۵/۵٫۵"), want, "Persian digits");
  assert.deepEqual(Scores.parseLegacy("IELTS online", "6.5"), { overall: 6.5 });
  assert.equal(Scores.parseLegacy("CENT-S", "49"), null);
  assert.equal(Scores.parseLegacy("TOEFL", "قبول شد"), null);
  assert.equal(Scores.summary("TOEFL", { ...want, t120: 100, cefr: "C1" }), "Overall 5.0 · R 5.5 · L 6 · S 3.5 · W 5.5 · 100/120 · C1");
});

/* ---- in the app ---- */
async function setup(d, types = []) {
  for (const name of types) {
    d.click('.tab-btn[data-view="settings"]'); d.click('[data-set-tab="types"]');
    d.click("#btnAddExamType"); d.fill(d.$("#typeForm"), { name }); await d.submit("#typeForm");
  }
  await d.addPerson({ first: "فرزاد", last: "فتوحی", phone: "09120001122", firstEn: "Farzad" });
  await d.addPerson({ first: "مهدی", last: "ربانی", phone: "09120003344", roles: ["teachers", "referrers"] });
  return { a: (await d.live("applicants"))[0], t: (await d.live("teachers"))[0], r: (await d.live("referrers"))[0] };
}

test("CENT-S form: section counts give totals and the score; entering it suggests «موفق»", async () => {
  const d = await device();
  const { a } = await setup(d, ["CENT-S"]);
  d.click('.tab-btn[data-view="exams"]'); d.click("#btnAddExamPage");
  const f = d.$("#examForm");
  f.querySelector('[name="applicantId"]').value = a.id;
  d.fill(f, { examType: "CENT-S", status: "done", examDateJStr: d.jDate(-1), examTime: "17:00" });
  assert.ok(f.querySelector('[name="sc_rc_c"]'), "CENT-S section fields shown");
  assert.equal(f.querySelector("#scoreHint").hidden, true);
  d.fill(f, { sc_rc_c: "10", sc_math_c: "14", sc_math_i: "1", sc_rtd_c: "15", sc_bio_c: "1", sc_bio_i: "9", sc_chem_c: "4", sc_chem_i: "6", sc_phys_c: "5" });
  assert.equal(f.querySelector('[data-sc-total="c"]').textContent, "49");
  assert.equal(f.querySelector('[data-sc-total="i"]').textContent, "16");
  assert.equal(f.querySelector('[name="sc_overall"]').value, "49");
  assert.equal(f.querySelector("#scoreHint").hidden, false, "hint to set the status");
  d.click(f.querySelector('[data-set-status="success"]'));
  assert.equal(f.querySelector('[name="status"]').value, "success");
  await d.submit("#examForm");
  const [e] = await d.live("exams");
  assert.equal(e.status, "success");
  assert.equal(e.scores.overall, 49);
  assert.equal(e.scores.math_i, 1);
  d.click('.tab-btn[data-view="exams"]');
  assert.match(d.$("#examsList").textContent, /49 درست/);
  assert.deepEqual(d.errors.map(String), []);
});

test("IELTS form: overall follows the skills and stays editable; changing type swaps the fields", async () => {
  const d = await device();
  const { a } = await setup(d);
  d.click('.tab-btn[data-view="exams"]'); d.click("#btnAddExamPage");
  const f = d.$("#examForm");
  f.querySelector('[name="applicantId"]').value = a.id;
  d.fill(f, { examType: "IELTS", status: "done", examDateJStr: d.jDate(-2), sc_L: "6", sc_R: "6.5", sc_W: "6.5", sc_S: "6.5" });
  assert.equal(f.querySelector('[name="sc_overall"]').value, "6.5");
  d.fill(f, { sc_overall: "7" }); // by hand
  d.fill(f, { examType: "TOEFL" });
  assert.ok(f.querySelector('[name="sc_t120"]') && f.querySelector('[name="sc_cefr"]'), "TOEFL extra fields");
  d.fill(f, { examType: "IELTS" });
  d.fill(f, { sc_L: "6", sc_R: "6.5", sc_W: "6.5", sc_S: "6.5", sc_overall: "7" });
  await d.submit("#examForm");
  const [e] = await d.live("exams");
  assert.deepEqual(e.scores, { L: 6, R: 6.5, W: 6.5, S: 6.5, overall: 7 });
});

test("scores go to the sheet as JSON plus the main score, and come back", async () => {
  const s = new MockScript({ coerceNumbers: true });
  const A = await device({ server: s });
  const { a } = await setup(A);
  await A.addExam({ examType: "TOEFL", status: "success", examDateJStr: A.jDate(-5), sc_R: "5.5", sc_L: "6", sc_S: "3.5", sc_W: "5.5", sc_t120: "100", sc_cefr: "C1", amount: "100" }, { applicantId: a.id });
  await A.connect();
  const [row] = s.rows("Exams");
  assert.deepEqual(JSON.parse(row.scores), { R: 5.5, L: 6, S: 3.5, W: 5.5, overall: 5, t120: 100, cefr: "C1" });
  assert.equal(String(row.score), "5");
  assert.equal(String(row.referrerFee), "", "no referrer share given");
  const B = await device({ server: s });
  await B.connect();
  const [e] = await B.live("exams");
  assert.equal(e.scores.overall, 5);
  assert.equal(e.scores.cefr, "C1");
});

test("legacy: the form reads old result text, and the settings button moves it into scores", async () => {
  const d = await device();
  const { a } = await setup(d);
  await d.addExam({ examType: "TOEFL", status: "success", examDateJStr: d.jDate(-5), result: "5=5.5/6/3.5/5.5", amount: "10" }, { applicantId: a.id });
  const [e0] = await d.live("exams");
  // the form saved what it read from the text, and kept the text
  assert.deepEqual(e0.scores, { R: 5.5, L: 6, S: 3.5, W: 5.5, overall: 5 });
  assert.equal(e0.result, "5=5.5/6/3.5/5.5");
  // an exam that only has the text (as from the sheet) is moved by the button
  await d.put("exams", { ...e0, id: "old-1", scores: {}, result: "5.5/6/3.5/5.5=5", examDateJ: [1405, 9, 22] });
  d.click('.tab-btn[data-view="settings"]'); d.click('[data-set-tab="legacy"]');
  await d.addPerson({ first: "x", phone: "0912999" }); // any save refreshes the in-memory data
  d.click('.tab-btn[data-view="settings"]'); d.click('[data-set-tab="legacy"]');
  d.click("#btnScoresFromResult");
  d.click("#cfYes");
  await d.until(async () => (await d.live("exams")).find(e => e.id === "old-1").scores.overall === 5, "migration");
  assert.equal((await d.live("exams")).find(e => e.id === "old-1").result, "5.5/6/3.5/5.5=5");
});
