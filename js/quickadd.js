/* ExamHub - "quick add": one Persian/English sentence -> a draft exam.
   e.g. «علی رضایی آیلتس آنلاین ۵ دی ساعت ۱۰ استاد شیبانی معرف ربانی ۲ میلیون»
   Pure functions, no DOM: parseLocal() understands a sentence by rules (works offline, free);
   fromAi() normalises the JSON that Gemini returns (via the Apps Script web app);
   resolve() finds the applicant/teacher/referrer among existing people. */
(function (root) {
"use strict";
const Jalali = root.Jalali;
const latin = (s) => (root.toLatinDigits ? root.toLatinDigits(String(s ?? "")) : String(s ?? ""));

// lower-case, Latin digits, Persian ی/ک, ZWNJ as a space, one space between words
function norm(s) {
  return latin(s).toLowerCase().replace(/ي/g, "ی").replace(/ك/g, "ک").replace(/[\u200c\u200f\u200e]/g, " ")
    .replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/\s+/g, " ").trim();
}
// words of a name, without titles
const TITLES = new Set(["mr", "mrs", "ms", "miss", "dr", "آقای", "اقای", "آقا", "اقا", "خانم", "دکتر", "استاد", "مهندس", "جناب", "سرکار"]);
const words = (s) => norm(s).replace(/[^\p{L}\p{N}\s-]/gu, " ").split(/[\s-]+/).filter(w => w && !TITLES.has(w.replace(/\.$/, "")));

/* ---------- exam types ---------- */
const FAMILY = [
  ["ielts", /ielts|آیلتس|ایلتس|آیلس|ایلس/],
  ["toefl", /toefl|تافل|تافِل|تُفل/],
  ["gre", /\bgre\b|جی ?ار ?ای|جی‌آر‌ای/],
  ["duolingo", /duolingo|دولینگو|دیولینگو|دوولینگو|دولینگوو/],
  ["cents", /cent[- ]?s\b|سنت ?اس|سنتس|سنت-اس/],
  ["natti", /natti|ناتی/],
  ["tolc", /tolc|تولک/],
  ["langcert", /language ?cert|لنگو[ئی]ج ?سرت|لنگوئج|لنگویج/],
  ["pte", /\bpte\b|پی ?تی ?ای/],
  ["other", /سایر|other/],
];
const MODIFIER = [["online", /online|آنلاین|انلاین|اینترنتی/], ["center", /center|centre|سنتر|مرکز|حضوری|کاغذی|paper/]];
const tagsOf = (s) => { const n = norm(s); return { fam: (FAMILY.find(([, re]) => re.test(n)) || [])[0] || "", mods: MODIFIER.filter(([, re]) => re.test(n)).map(([k]) => k) }; };
function findType(text, types) {
  const t = tagsOf(text), n = norm(text);
  let best = "", bestScore = 0;
  for (const name of types || []) {
    const tt = tagsOf(name);
    let s = 0;
    if (tt.fam && tt.fam === t.fam && tt.fam !== "other") s = 10;
    else if (!tt.fam && norm(name).length >= 3 && n.includes(norm(name))) s = 10;
    if (!s) continue;
    for (const m of tt.mods) s += t.mods.includes(m) ? 2 : -1;
    if (s > bestScore) { best = name; bestScore = s; }
  }
  return best;
}

/* ---------- dates ---------- */
const J_MONTHS = ["فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"];
const J_MONTH_RE = new RegExp(`(\\d{1,2})\\s*(?:ام|م)?\\s*(${J_MONTHS.map(norm).join("|")})(?:\\s*ماه)?(?:\\s*(?:سال\\s*)?(\\d{4}))?(?![\\p{L}])`, "u");
const G_MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  "ژانویه": 1, "ژانویه‌": 1, "فوریه": 2, "مارس": 3, "آوریل": 4, "اوریل": 4, "ژوئن": 6, "ژوئیه": 7, "جولای": 7, "اوت": 8, "آگوست": 8, "اگوست": 8, "سپتامبر": 9, "اکتبر": 10, "نوامبر": 11, "دسامبر": 12 };
const G_KEYS = Object.keys(G_MONTHS).map(norm).sort((a, b) => b.length - a.length).join("|");
const G_DM_RE = new RegExp(`(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s*)?(${G_KEYS})[a-z]*\\.?(?:,?\\s*(\\d{4}))?`);
const G_MD_RE = new RegExp(`(${G_KEYS})[a-z]*\\.?\\s*(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*(\\d{4}))?`);
const validJ = (j) => j && j[1] >= 1 && j[1] <= 12 && j[2] >= 1 && j[2] <= Jalali.jalMonthLength(j[0], j[1]);
const jDays = (j) => Jalali.toDate(...j).getTime() / 864e5;
// a date written without a year: this year, or next year if that day is already well past
function withYear(m, d, today, toJ) {
  for (const y of [toJ.year(today), toJ.year(today) + 1]) {
    const j = toJ.make(y, m, d); if (!j) continue;
    if (jDays(j) >= jDays(today) - 60) return j;
  }
  return toJ.make(toJ.year(today) + 1, m, d);
}
const JAL = { year: (t) => t[0], make: (y, m, d) => (validJ([y, m, d]) ? [y, m, d] : null) };
const GREG = { year: (t) => Jalali.toGregorian(...t)[0], make: (y, m, d) => fromGreg(y, m, d) };
function fromGreg(y, m, d) {
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const dt = new Date(y, m - 1, d); if (dt.getMonth() !== m - 1) return null;
  return Jalali.toJalali(y, m, d);
}
function addDays(j, n) { const d = Jalali.toDate(...j); d.setDate(d.getDate() + n); return Jalali.fromDate(d); }

// first date in the text -> { j:[y,m,d], at, len } (index into the normalised text)
function findDate(n, today) {
  const tries = [
    [/(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})/, (m) => (+m[1] >= 1900 ? fromGreg(+m[1], +m[2], +m[3]) : JAL.make(+m[1], +m[2], +m[3]))],
    [/(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})/, (m) => (+m[3] >= 1900 ? fromGreg(+m[3], +m[2], +m[1]) : JAL.make(+m[3], +m[2], +m[1]))],
    [J_MONTH_RE, (m) => { const mo = J_MONTHS.map(norm).indexOf(m[2]) + 1; return m[3] ? JAL.make(+m[3], mo, +m[1]) : withYear(mo, +m[1], today, JAL); }],
    [G_DM_RE, (m) => { const mo = G_MONTHS[m[2]]; return m[3] ? fromGreg(+m[3], mo, +m[1]) : withYear(mo, +m[1], today, GREG); }],
    [G_MD_RE, (m) => { const mo = G_MONTHS[m[1]]; return m[3] ? fromGreg(+m[3], mo, +m[2]) : withYear(mo, +m[2], today, GREG); }],
    [/(?<![\d:\/])(\d{1,2})\/(\d{1,2})(?![\d\/:])/, (m) => withYear(+m[1], +m[2], today, JAL)],
    [/پس ?فردا|پسفردا/, () => addDays(today, 2)],
    [/فردا|tomorrow/, () => addDays(today, 1)],
    [/امروز|today/, () => today.slice()],
  ];
  for (const [re, fn] of tries) {
    const m = n.match(re);
    if (m) { const j = fn(m); if (j) return { j, at: m.index, len: m[0].length }; }
  }
  return null;
}

/* ---------- time ---------- */
function findTime(n) {
  let m = n.match(/(?<![\d\/.])(\d{1,2}):(\d{2})(?:\s*(am|pm|صبح|ظهر|بعد ?از ?ظهر|بعدازظهر|عصر|شب))?/);
  let h, mi = 0, part = "";
  if (m) { h = +m[1]; mi = +m[2]; part = m[3] || ""; }
  else {
    m = n.match(/(?:ساعت|at)\s*(\d{1,2})(?:\s*و\s*(نیم|ربع|\d{1,2}(?:\s*دقیقه)?))?(?:\s*(am|pm|صبح|ظهر|بعد ?از ?ظهر|بعدازظهر|عصر|شب))?/)
      || n.match(/(?<![\d\/.])(\d{1,2})()\s*(am|pm)\b/);
    if (!m) return null;
    h = +m[1]; part = m[3] || "";
    if (m[2] === "نیم") mi = 30; else if (m[2] === "ربع") mi = 15; else if (m[2]) mi = parseInt(m[2], 10);
  }
  if (/pm|عصر|شب|بعد/.test(part) && h < 12) h += 12;
  if (part === "ظهر" && h < 6) h += 12;
  if (/am|صبح/.test(part) && h === 12) h = 0;
  if (h > 23 || mi > 59) return null;
  return { time: `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`, at: m.index, len: m[0].length };
}

/* ---------- money ---------- */
const NUM_WORDS = { "یک": 1, "یه": 1, "دو": 2, "سه": 3, "چهار": 4, "پنج": 5, "شش": 6, "شیش": 6, "هفت": 7, "هشت": 8, "نه": 9, "ده": 10, "بیست": 20, "سی": 30, "چهل": 40, "پنجاه": 50, "صد": 100, "دویست": 200, "سیصد": 300, "پانصد": 500, "پونصد": 500 };
const NUM = `(\\d[\\d,]*(?:\\.\\d+)?|${Object.keys(NUM_WORDS).join("|")})`;
const numVal = (s) => (s in NUM_WORDS ? NUM_WORDS[s] : parseFloat(s.replace(/,/g, "")));
const SCALE = { "میلیارد": 1e9, "میلیون": 1e6, "ملیون": 1e6, "هزار": 1e3, "تومان": 1, "تومن": 1, "toman": 1, "دلار": 1, "usd": 1, "dollar": 1, "dollars": 1, "k": 1e3, "m": 1e6 };
function findAmount(n) {
  const re = new RegExp(`(?:\\$\\s*(\\d[\\d,]*(?:\\.\\d+)?))|(?:${NUM}(\\s*و\\s*نیم)?\\s*(میلیارد|میلیون|ملیون|هزار|تومان|تومن|toman|دلار|usd|dollars?|k\\b|m\\b|\\$)(?:\\s*و\\s*${NUM}\\s*(هزار))?(?:\\s*(تومان|تومن|دلار|\\$|usd))?)|(?:(?:مبلغ|amount|هزینه|پول)\\s*:?\\s*(\\d[\\d,]{3,}))`);
  const m = n.match(re); if (!m) return null;
  let amount = 0, usd = false;
  if (m[1]) { amount = numVal(m[1]); usd = true; }
  else if (m[8]) amount = numVal(m[8]);
  else {
    const unit = m[4];
    amount = (numVal(m[2]) + (m[3] ? 0.5 : 0)) * (SCALE[unit] || 1);
    if (m[5]) amount += numVal(m[5]) * 1e3;
    usd = /دلار|usd|dollar|\$/.test(unit + " " + (m[7] || ""));
  }
  if (!(amount > 0)) return null;
  return { amount: Math.round(amount), currency: usd ? "usd" : "", at: m.index, len: m[0].length };
}

/* ---------- phone ---------- */
function findPhone(n) {
  const m = n.replace(/(\d)[\s-](?=\d)/g, "$1").match(/(?:\+98|0098|0)?9\d{9}(?!\d)/);
  if (!m) return null;
  const phone = "0" + m[0].slice(-10);
  const raw = n.match(/(?:\+98|0098|0)?9[\d\s-]{9,14}/);
  return { phone, at: raw ? raw.index : -1, len: raw ? raw[0].trim().length : 0 };
}

/* ---------- status ---------- */
const STATUS_WORDS = [
  ["cancelled", /کنسل شد|لغو شد|cancel/], ["success", /قبول شد|موفق شد/], ["awaiting", /منتظر نتیجه/],
  ["failed", /رد شد|قبول نشد|ناموفق/], ["done", /امتحان داد|آزمون داد|ازمون داد/], ["rescheduled", /تغییر تاریخ/], ["requested", /متقاضی|می ?خواد|میخواهد|درخواست/],
  ["upcoming", /ثبت ?نام|ثبتنام|ثبت|رزرو|register|book/],
];

/* ---------- people ---------- */
const ROLE_WORDS = {
  teachers: /(?:استادش|استاد|معلمش|معلم|مدرس|کلاس|teacher|instructor)\s*:?\s*/g,
  referrers: /(?:معرفش|معرف|معرفی ?(?:شده)? ?(?:از|توسط)?|referrer|referred by|ref)\s*:?\s*/g,
};
const STOP = new Set(["و", "با", "برای", "به", "در", "از", "که", "تاریخ", "ساعت", "مبلغ", "روز", "را", "رو", "هست", "است", "باشه", "باشد", "استاد", "استادش", "معلم", "معرف", "معرفش", "teacher", "referrer", "and", "on", "at", "for", "with", "by", "date", "time", "amount", "ثبت", "کن", "بکن", "شده"]);
// up to 3 words after a role keyword, stopping at a keyword, a digit or punctuation
function phraseAfter(n, from) {
  const rest = n.slice(from).split(/[،,.؛;\n:()]/)[0];
  const out = [];
  for (const w of rest.split(" ")) {
    if (!w) continue;
    if (STOP.has(w) || /\d/.test(w) || FAMILY.some(([, re]) => re.test(w)) || out.length >= 3) break;
    out.push(w);
  }
  return out.join(" ");
}
// how well person `p` matches the words written: 10 per word when a whole name/alias is there,
// 4 for the surname alone, 3 for another word of the name; +5 when the text is part of the name as written ("دکتر شیبانی")
function personScore(p, phrase) {
  const tk = new Set(words(phrase)), np = norm(phrase); let best = 0;
  for (const name of (p.names || []).filter(Boolean)) {
    const a = words(name); if (!a.length) continue;
    let s = 0;
    if (a.every(w => tk.has(w))) s = a.length * 10;
    else if (a.length > 1 && a[a.length - 1].length >= 3 && tk.has(a[a.length - 1])) s = 4;
    else if (a.some(w => w.length >= 3 && tk.has(w))) s = 3;
    if (s && np.length >= 3 && norm(name).includes(np)) s += 5;
    best = Math.max(best, s);
  }
  return best;
}
function rank(list, phrase) {
  return (list || []).map(p => ({ p, s: personScore(p, phrase) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s);
}

/* ---------- main rule-based parser ---------- */
function parseLocal(text, ctx) {
  const n = norm(text), today = ctx.today;
  const used = []; // [start, end) spans already understood
  const take = (r) => { if (r && r.at >= 0) used.push([r.at, r.at + r.len]); return r; };
  const out = { applicantName: "", applicantPhone: "", examType: findType(n, ctx.types), dateJ: null, time: "", teacher: "", referrer: "", amount: 0, currency: "", status: "", notes: "" };

  const tm = take(findTime(n)); if (tm) out.time = tm.time;
  const masked = used.reduce((s, [a, b]) => s.slice(0, a) + " ".repeat(b - a) + s.slice(b), n);
  const dt = take(findDate(masked, today)); if (dt) out.dateJ = dt.j;
  const masked2 = used.reduce((s, [a, b]) => s.slice(0, a) + " ".repeat(b - a) + s.slice(b), n);
  const ph = take(findPhone(masked2)); if (ph) out.applicantPhone = ph.phone;
  const masked3 = used.reduce((s, [a, b]) => s.slice(0, a) + " ".repeat(b - a) + s.slice(b), n);
  const am = take(findAmount(masked3)); if (am) { out.amount = am.amount; out.currency = am.currency; }
  for (const [k, re] of STATUS_WORDS) if (re.test(n)) { out.status = k; break; }

  // teacher / referrer: the words after their keyword
  for (const [role, re] of Object.entries(ROLE_WORDS)) {
    re.lastIndex = 0; let m;
    while ((m = re.exec(n))) {
      const ph2 = phraseAfter(n, m.index + m[0].length);
      if (!ph2) continue;
      out[role === "teachers" ? "teacher" : "referrer"] = ph2;
      used.push([m.index, m.index + m[0].length + ph2.length]);
      break;
    }
  }
  // the applicant: a known applicant named in full, else the leftover words
  let leftover = used.reduce((s, [a, b]) => s.slice(0, a) + " ".repeat(b - a) + s.slice(b), n);
  for (const [, re] of [...FAMILY, ...MODIFIER]) leftover = leftover.replace(new RegExp(re.source, "g"), " ");
  for (const [, re] of STATUS_WORDS) leftover = leftover.replace(new RegExp(re.source, "g"), " ");
  const FILL = new Set([...STOP, "آزمون", "ازمون", "امتحان", "اسم", "نام", "کنید", "کردم", "بزن", "بنویس", "اضافه", "جدید", "یک", "یه", "اش", "رو", "برا", "واسه", "exam", "test", "new", "add", "please", "لطفا", "لطفاً", "add", "شد", "اون", "این", "تومان", "تومن", "دلار", "ماه", "سال", "مورخ", "نامش", "متقاضی"]);
  const runs = []; let cur = [];
  for (const w of leftover.replace(/[^\p{L}\p{N}\s]/gu, " ").split(" ")) {
    if (!w || FILL.has(w) || /\d/.test(w) || w.length < 2) { if (cur.length) runs.push(cur); cur = []; continue; }
    cur.push(w);
  }
  if (cur.length) runs.push(cur);
  const known = rank(ctx.applicants, leftover).filter(x => x.s >= 20);
  if (known.length) out.applicantName = (known[0].p.names || [])[0] || "";
  else if (runs.length) out.applicantName = runs.sort((a, b) => b.length - a.length)[0].slice(0, 4).join(" ");
  // keep the writer's spelling (case) of an English name
  if (out.applicantName && /^[a-z ]+$/.test(out.applicantName)) {
    const mm = String(text).match(new RegExp(out.applicantName.split(" ").join("\\s+"), "i"));
    if (mm) out.applicantName = mm[0];
  }
  if (!out.status) out.status = out.dateJ ? "upcoming" : "requested";
  return out;
}

/* ---------- AI answer -> same shape as parseLocal ---------- */
function fromAi(raw, ctx) {
  raw = raw || {};
  const s = (k) => String(raw[k] ?? "").trim();
  let dateJ = null;
  const d = latin(s("date")).match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (d) dateJ = s("calendar").toLowerCase().startsWith("g") || +d[1] >= 1900 ? fromGreg(+d[1], +d[2], +d[3]) : JAL.make(+d[1], +d[2], +d[3]);
  const t = latin(s("time")).match(/^(\d{1,2}):(\d{2})/);
  const STATUSES = ["requested", "upcoming", "rescheduled", "done", "awaiting", "success", "failed", "suspended", "banned", "cancelled", "cancelled_by"];
  const st = s("status") === "registered" ? "upcoming" : s("status");
  const type = (ctx.types || []).find(x => norm(x) === norm(s("examType"))) || findType(s("examType"), ctx.types);
  const phone = findPhone(norm(s("applicantPhone")));
  return {
    applicantName: s("applicantName"), applicantPhone: phone ? phone.phone : "",
    examType: type, dateJ, time: t ? `${t[1].padStart(2, "0")}:${t[2]}` : "",
    teacher: s("teacher"), referrer: s("referrer"),
    amount: Math.round(Number(latin(raw.amount).toString().replace(/[^\d.]/g, "")) || 0),
    currency: /usd|dollar|دلار/i.test(s("currency")) ? "usd" : "",
    status: STATUSES.includes(st) ? st : (dateJ ? "upcoming" : "requested"),
    notes: s("notes"),
  };
}

/* ---------- find the people ---------- */
const last10 = (p) => latin(p).replace(/\D/g, "").slice(-10);
function resolveOne(list, name, phone) {
  if (phone) {
    const byPhone = (list || []).filter(p => p.phone && last10(p.phone) === last10(phone));
    if (byPhone.length) return { name, ids: byPhone.map(p => p.id), sure: byPhone.length === 1 };
  }
  if (!name) return { name: "", ids: [], sure: false };
  const r = rank(list, name);
  if (!r.length) return { name, ids: [], sure: false };
  const top = r[0].s, second = r[1] ? r[1].s : 0;
  // sure = the whole written name matched one person, or only one person matched at all, or one clearly beat the rest
  const sure = top > second && (top >= words(name).length * 10 || r.length === 1 || top - second >= 4);
  return { name, ids: r.slice(0, 5).map(x => x.p.id), sure };
}
function resolve(parsed, ctx) {
  return {
    applicant: resolveOne(ctx.applicants, parsed.applicantName, parsed.applicantPhone),
    teacher: resolveOne(ctx.teachers, parsed.teacher),
    referrer: resolveOne(ctx.referrers, parsed.referrer),
  };
}

const api = { parseLocal, fromAi, resolve, norm, findType, findDate, findTime, findAmount, findPhone };
root.QuickAdd = api;
if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
