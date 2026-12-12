/* ExamHub - date field showing Jalali + Gregorian together.
   DatePick.html(name, jalaliString, {id}) -> markup; DatePick.wire(root) activates every .dp inside root.
   The Jalali text input keeps the given `name`, so existing code that reads "YYYY/MM/DD" keeps working. */
(function () {
"use strict";
const fa = (n) => String(n).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]);
const pad = (n) => String(n).padStart(2, "0");
const FA_DAYS = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"]; // by Date.getDay()
const EN_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const GMON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function gregorianOf(j) { // [jy,jm,jd] -> "YYYY-MM-DD" or ""
  try { const [y, m, d] = Jalali.toGregorian(j[0], j[1], j[2]); return `${y}-${pad(m)}-${pad(d)}`; } catch (_) { return ""; }
}
function validJ(j) { return j && j[1] >= 1 && j[1] <= 12 && j[2] >= 1 && j[2] <= Jalali.jalMonthLength(j[0], j[1]); }

function html(name, value, opts = {}) {
  return `<div class="dp" data-dp>
    <div class="dp-row">
      <input name="${esc(name)}" ${opts.id ? `id="${esc(opts.id)}"` : ""} class="dp-j" readonly autocomplete="off" placeholder="${esc(opts.placeholder || "1405/09/20")}" value="${esc(value || "")}">
      <button type="button" class="btn secondary dp-x" aria-label="پاک کردن تاریخ">✕</button>
    </div>
    <div class="dp-g"></div>
    <div class="dp-pop" hidden></div>
  </div>`;
}

function wireOne(root) {
  if (root.dataset.dpReady) return;
  root.dataset.dpReady = "1";
  const jin = root.querySelector(".dp-j"), pop = root.querySelector(".dp-pop");
  let vy, vm; // month being viewed
  const gout = root.querySelector(".dp-g");
  const showG = () => { // weekday (Persian) + Gregorian equivalent with English weekday, under the field
    const j = Jalali.parse(jin.value);
    if (!validJ(j)) { gout.innerHTML = ""; return; }
    const g = Jalali.toDate(...j);
    gout.innerHTML = `<span>${FA_DAYS[g.getDay()]}</span><span dir="ltr">${EN_DAYS[g.getDay()]}, ${g.getDate()} ${GMON[g.getMonth()]} ${g.getFullYear()}</span>`;
  };
  jin.addEventListener("input", showG); jin.addEventListener("change", showG);
  showG();

  function draw() {
    const today = Jalali.fromDate(new Date());
    const cur = Jalali.parse(jin.value);
    const len = Jalali.jalMonthLength(vy, vm);
    const first = Jalali.toDate(vy, vm, 1), last = Jalali.toDate(vy, vm, len);
    const gTitle = first.getMonth() === last.getMonth()
      ? `${GMON[first.getMonth()]} ${first.getFullYear()}`
      : `${GMON[first.getMonth()]} – ${GMON[last.getMonth()]} ${last.getFullYear()}`;
    let cells = ["ش", "ی", "د", "س", "چ", "پ", "ج"].map((d) => `<div class="dow">${d}</div>`).join("");
    for (let i = 0; i < (first.getDay() + 1) % 7; i++) cells += `<div></div>`;
    for (let d = 1; d <= len; d++) {
      const g = Jalali.toDate(vy, vm, d);
      const isT = today[0] === vy && today[1] === vm && today[2] === d;
      const isS = cur && cur[0] === vy && cur[1] === vm && cur[2] === d;
      cells += `<button type="button" class="dp-day ${isT ? "today" : ""} ${isS ? "sel" : ""}" data-d="${d}"><b>${fa(d)}</b><small dir="ltr">${g.getDate()}</small></button>`;
    }
    pop.innerHTML = `<div class="dp-card"><div class="dp-head">
        <span class="dp-navs"><button type="button" dir="ltr" class="icon-btn" data-year="-1" aria-label="سال قبل">»</button><button type="button" dir="ltr" class="icon-btn" data-nav="-1" aria-label="ماه قبل">›</button></span>
        <div class="dp-title"><b>${Jalali.MONTH_NAMES[vm - 1]} ${fa(vy)}</b><small dir="ltr">${gTitle}</small></div>
        <span class="dp-navs"><button type="button" dir="ltr" class="icon-btn" data-nav="1" aria-label="ماه بعد">‹</button><button type="button" dir="ltr" class="icon-btn" data-year="1" aria-label="سال بعد">«</button></span>
      </div>
      <div class="dp-grid">${cells}</div>
      <div class="dp-foot"><button type="button" class="btn secondary" data-today="1">امروز</button><button type="button" class="btn secondary" data-clear="1">پاک کردن</button></div></div>`;
  }
  function open() {
    const cur = Jalali.parse(jin.value);
    const base = validJ(cur) ? cur : Jalali.fromDate(new Date());
    vy = base[0]; vm = base[1];
    draw(); pop.hidden = false;
  }
  function setJ(j) {
    jin.value = j ? Jalali.format(...j) : "";
    jin.dispatchEvent(new Event("change", { bubbles: true }));
    pop.hidden = true;
  }
  const xb = root.querySelector(".dp-x");
  const showX = () => { xb.hidden = !jin.value; };
  jin.addEventListener("input", showX); jin.addEventListener("change", showX); showX();
  xb.addEventListener("click", () => setJ(null));
  jin.addEventListener("click", open); // tapping the field opens the calendar
  pop.addEventListener("click", (ev) => {
    if (ev.target === pop) { pop.hidden = true; return; } // tap on the dimmed backdrop closes it
    const t = ev.target.closest("button"); if (!t) return;
    if (t.dataset.year) { vy += Number(t.dataset.year); draw(); }
    else if (t.dataset.nav) { vm += Number(t.dataset.nav); if (vm > 12) { vm = 1; vy++; } if (vm < 1) { vm = 12; vy--; } draw(); }
    else if (t.dataset.d) setJ([vy, vm, Number(t.dataset.d)]);
    else if (t.dataset.today) setJ(Jalali.fromDate(new Date()));
    else if (t.dataset.clear) setJ(null);
  });
}
function wire(scope) { (scope || document).querySelectorAll("[data-dp]").forEach(wireOne); }

window.DatePick = { html, wire, gregorianOf };
})();
