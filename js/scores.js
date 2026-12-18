/* ExamHub - scores.js
   Per-exam-type score fields (IELTS, TOEFL, CENT-S, Duolingo, Language Cert, GRE, other).
   An exam keeps them as `scores` = { key: value, …, overall } ; `overall` is the main score
   (for CENT-S it is the number of correct answers, the only number that counts).
   Pure functions, no DOM state: window.Scores in the page, module.exports in Node tests. */
(function (root) {
"use strict";

const fa = (s) => String(s).replace(/\d/g, d => "۰۱۲۳۴۵۶۷۸۹"[d]);
const latin = (s) => String(s ?? "").replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/[٫,]/g, ".");
const roundHalf = (n) => Math.round(n * 2) / 2;

const CENTS_SECTIONS = [
  ["rc", "Reading Comprehension"], ["math", "Mathematics"], ["rtd", "Reasoning on Text and Data"],
  ["bio", "Biology"], ["chem", "Chemistry"], ["phys", "Physics"],
];
const CEFR = ["A1", "A2", "B1", "B2", "C1", "C2"];

// skill fields: [key, label, short]
const SCHEMES = {
  ielts: {
    name: "IELTS", min: 0, max: 9, step: 0.5,
    skills: [["L", "Listening", "L"], ["R", "Reading", "R"], ["W", "Writing", "W"], ["S", "Speaking", "S"]],
    overall: (v) => roundHalf(mean(v)),
  },
  toefl: {
    name: "TOEFL", min: 1, max: 6, step: 0.5,
    skills: [["R", "Reading", "R"], ["L", "Listening", "L"], ["S", "Speaking", "S"], ["W", "Writing", "W"]],
    overall: (v) => roundHalf(mean(v)),
    extra: [["t120", "معادل از ۱۲۰", { min: 0, max: 120, step: 1 }], ["cefr", "سطح CEFR", { options: CEFR }]],
  },
  lcert: {
    name: "LanguageCert", min: 0, max: 100, step: 1,
    skills: [["L", "Listening", "L"], ["R", "Reading", "R"], ["W", "Writing", "W"], ["S", "Speaking", "S"]],
    overall: (v) => Math.round(mean(v)),
  },
  duolingo: {
    name: "Duolingo", min: 10, max: 160, step: 5, overallFirst: true,
    skills: [["lit", "Literacy", "Lit"], ["comp", "Comprehension", "Comp"], ["conv", "Conversation", "Conv"], ["prod", "Production", "Prod"]],
    overall: null, // the official overall is not a plain mean: typed by hand
  },
  gre: {
    name: "GRE",
    skills: [["V", "Verbal", "V", { min: 130, max: 170, step: 1 }], ["Q", "Quant", "Q", { min: 130, max: 170, step: 1 }], ["AW", "Writing", "AW", { min: 0, max: 6, step: 0.5 }]],
    overall: (v, s) => (isNum(s.V) && isNum(s.Q) ? s.V + s.Q : null),
    overallRange: { min: 260, max: 340, step: 1 }, overallLabel: "Total (V+Q)",
  },
  cents: { name: "CENT-S", cents: true },
  other: { name: "", generic: true },
};

function isNum(v) { return typeof v === "number" && isFinite(v); }
function mean(v) { return v.reduce((a, b) => a + b, 0) / v.length; }

// exam type name -> scheme key
function schemeOf(type) {
  const t = String(type || "").toLowerCase().replace(/[\s_-]+/g, "");
  if (t.includes("ielts")) return "ielts";
  if (t.includes("toefl")) return "toefl";
  if (t.includes("cent")) return "cents";
  if (t.includes("duolingo")) return "duolingo";
  if (t.includes("languagecert") || t.includes("lcert")) return "lcert";
  if (/^gre/.test(t)) return "gre";
  return "other";
}

const range = (sc, f) => (f && f[3]) || { min: sc.min, max: sc.max, step: sc.step };

// the auto Overall for the skills given (null when a skill is missing)
function autoOverall(key, s) {
  const sc = SCHEMES[key];
  if (sc.cents) return centsTotals(s).c;
  if (!sc.overall || !sc.skills) return null;
  const vals = sc.skills.map(f => s[f[0]]);
  if (key !== "gre" && !vals.every(isNum)) return null;
  return sc.overall(vals, s);
}

function centsTotals(s) {
  const t = { c: 0, i: 0, u: 0 };
  let any = false;
  for (const [k] of CENTS_SECTIONS) for (const x of ["c", "i", "u"]) { const v = s[`${k}_${x}`]; if (isNum(v)) { t[x] += v; any = true; } }
  t.any = any;
  return t;
}

const hasScores = (s) => !!s && Object.keys(s).some(k => s[k] !== "" && s[k] != null);

// short text for lists, messages, Excel
function summary(type, s) {
  if (!hasScores(s)) return "";
  const key = schemeOf(type), sc = SCHEMES[key];
  const n = (v) => (isNum(v) ? String(v) : "—");
  if (sc.cents) {
    const t = centsTotals(s);
    // per section: correct, then /incorrect when there are any
    const SHORT = { rc: "RC", math: "Math", rtd: "RTD", bio: "Bio", chem: "Chem", phys: "Phys" };
    const secs = CENTS_SECTIONS.filter(([k]) => isNum(s[`${k}_c`]) || isNum(s[`${k}_i`]))
      .map(([k]) => `${SHORT[k]} ${n(s[`${k}_c`] ?? 0)}${s[`${k}_i`] ? "/" + s[`${k}_i`] : ""}`);
    return `${n(isNum(s.overall) ? s.overall : t.c)} درست (${t.i} غلط، ${t.u} نزده)` + (secs.length ? " — " + secs.join(" · ") : "");
  }
  if (sc.generic) return isNum(s.overall) ? String(s.overall) : String(s.overall ?? "");
  const parts = sc.skills.filter(f => isNum(s[f[0]])).map(f => `${f[2]} ${n(s[f[0]])}`);
  let out = isNum(s.overall) ? `${key === "gre" ? "Total" : "Overall"} ${key === "ielts" || key === "toefl" ? s.overall.toFixed(1) : s.overall}` : "";
  if (parts.length) out += (out ? " · " : "") + parts.join(" · ");
  if (key === "toefl") {
    if (isNum(s.t120)) out += ` · ${s.t120}/120`;
    if (s.cefr) out += ` · ${s.cefr}`;
  }
  return out;
}

// the main number of an exam's scores (overall / correct count), or null
function mainScore(type, s) {
  if (!hasScores(s)) return null;
  if (isNum(s.overall)) return s.overall;
  const a = autoOverall(schemeOf(type), s);
  return isNum(a) ? a : null;
}

/* Old "result" text: "5=5.5/6/3.5/5.5" or "5.5/6/3.5/5.5=5" means Overall = R/L/S/W.
   A single number is the overall. Anything else is left alone (null). */
function parseLegacy(type, text) {
  const key = schemeOf(type), sc = SCHEMES[key];
  const t = latin(text).replace(/\s+/g, "");
  if (!t) return null;
  const num = "(\\d+(?:\\.\\d+)?)";
  const four = `${num}/${num}/${num}/${num}`;
  let m = new RegExp(`^${num}=${four}$`).exec(t), ov, r, l, sp, w;
  if (m) [, ov, r, l, sp, w] = m;
  else if ((m = new RegExp(`^${four}=${num}$`).exec(t))) [, r, l, sp, w, ov] = m;
  if (m && (key === "ielts" || key === "toefl" || key === "lcert")) {
    return { R: +r, L: +l, S: +sp, W: +w, overall: +ov };
  }
  if (/^\d+(?:\.\d+)?$/.test(t)) {
    if (sc.cents) return null; // a bare number is not enough to fill the sections
    return { overall: +t };
  }
  return null;
}

/* ---- form ---- */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const val = (v) => (v === null || v === undefined ? "" : esc(v));
function numInput(name, v, r, extra = "") {
  return `<input name="sc_${name}" type="number" inputmode="decimal" dir="ltr" ${r ? `min="${r.min}" max="${r.max}" step="${r.step}"` : 'step="any"'} value="${val(v)}" ${extra}>`;
}

function formHtml(type, s) {
  s = s || {};
  const key = schemeOf(type), sc = SCHEMES[key];
  if (sc.generic) {
    return `<div class="sc-box"><label>نمره (${esc(type || "آزمون")})</label><input name="sc_overall" dir="ltr" value="${val(s.overall)}" placeholder="نمرهٔ کل"></div>`;
  }
  if (sc.cents) {
    const t = centsTotals(s);
    return `<div class="sc-box sc-cents"><div class="sc-title">نمرهٔ CENT-S <span class="muted small">فقط «درست» نمره حساب می‌شود</span></div>
      <table class="sc-table"><thead><tr><th>بخش</th><th>درست</th><th>غلط</th><th>نزده</th></tr></thead><tbody>
      ${CENTS_SECTIONS.map(([k, label]) => `<tr><td dir="ltr">${label}</td>${["c", "i", "u"].map(x => `<td>${numInput(`${k}_${x}`, s[`${k}_${x}`], { min: 0, max: 50, step: 1 })}</td>`).join("")}</tr>`).join("")}
      </tbody><tfoot><tr><th>جمع</th><th data-sc-total="c">${t.c}</th><th data-sc-total="i">${t.i}</th><th data-sc-total="u">${t.u}</th></tr></tfoot></table>
      <div class="sc-overall"><label>نمره (تعداد درست)</label><input name="sc_overall" type="number" dir="ltr" readonly value="${val(t.any ? t.c : s.overall)}"></div></div>`;
  }
  const or = sc.overallRange || { min: sc.min, max: sc.max, step: sc.step };
  const overall = `<div class="sc-overall"><label>${sc.overallLabel || "Overall"} ${sc.overall ? '<span class="muted small">(خودکار، قابل ویرایش)</span>' : ""}</label>${numInput("overall", s.overall, or)}</div>`;
  const skills = `<div class="sc-grid">${sc.skills.map(f => `<div><label dir="ltr">${f[1]}</label>${numInput(f[0], s[f[0]], range(sc, f))}</div>`).join("")}</div>`;
  const extra = (sc.extra || []).map(([k, label, o]) => o.options
    ? `<div><label>${label}</label><select name="sc_${k}"><option value="">—</option>${o.options.map(x => `<option ${s[k] === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>`
    : `<div><label>${label}</label>${numInput(k, s[k], o)}</div>`).join("");
  return `<div class="sc-box"><div class="sc-title">نمرهٔ ${esc(sc.name)}</div>${sc.overallFirst ? overall + skills : skills + overall}${extra ? `<div class="sc-grid">${extra}</div>` : ""}</div>`;
}

// read the score inputs of a form back into an object (numbers where numeric)
function collect(type, form) {
  const out = {};
  for (const el of form.querySelectorAll('[name^="sc_"]')) {
    const k = el.name.slice(3), raw = latin(el.value).trim();
    if (raw === "") continue;
    out[k] = el.tagName === "SELECT" || (el.type !== "number" && !/^-?\d+(\.\d+)?$/.test(raw)) ? raw : Number(raw);
  }
  const key = schemeOf(type);
  if (SCHEMES[key].cents) { const t = centsTotals(out); if (t.any) out.overall = t.c; }
  return out;
}

// live: totals and the auto overall follow the skill inputs (the overall stays editable)
// `type` may be a function returning the current type (the form can change it)
function wire(type, form) {
  const cur = typeof type === "function" ? type : () => type;
  form.addEventListener("input", (ev) => {
    if (!ev.target.name || !ev.target.name.startsWith("sc_") || ev.target.name === "sc_overall") return;
    const t = cur(), key = schemeOf(t);
    const s = collect(t, form);
    if (SCHEMES[key].cents) {
      const t = centsTotals(s);
      for (const x of ["c", "i", "u"]) { const c = form.querySelector(`[data-sc-total="${x}"]`); if (c) c.textContent = t[x]; }
    }
    const a = autoOverall(key, s), o = form.querySelector('[name="sc_overall"]');
    if (o && a !== null && a !== undefined) o.value = a;
  });
}

const api = { SCHEMES, CENTS_SECTIONS, CEFR, schemeOf, autoOverall, centsTotals, summary, mainScore, parseLegacy, hasScores, formHtml, collect, wire, fa };
root.Scores = api;
if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
