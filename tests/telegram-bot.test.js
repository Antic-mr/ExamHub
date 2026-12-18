/* apps-script/Assistant.gs (Telegram bot + AI parse), run in a sandbox that stands in for Apps Script.
   Code.gs is not in the repo, so doPost here is: the one hook line + the mock sync server. */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const { MockScript } = require("./helpers/mock-script");
const { boot } = require("./helpers/device");

const SRC = fs.readFileSync(path.join(__dirname, "..", "apps-script", "Assistant.gs"), "utf8");
const OWNER = 111, SECRET = "s3cret";

function appsScript(server, props = {}) {
  const P = { TG_BOT_TOKEN: "bot-token", TG_SECRET: SECRET, EXAMHUB_TOKEN: server.token, ...props };
  const cache = new Map(), tg = [], gemini = [];
  const out = (s) => ({ s, setMimeType() { return this; }, getContent() { return this.s; } });
  const ctx = {
    console, JSON, Date, Math, Number, String, Object, Array, RegExp, Error, Set, Map,
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => P[k] ?? null, setProperty: (k, v) => { P[k] = v; } }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache.get(k) ?? null, put: (k, v) => cache.set(k, v), remove: (k) => cache.delete(k) }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: { getUuid: () => crypto.randomUUID() },
    HtmlService: { createHtmlOutput: out },
    ContentService: { createTextOutput: out, MimeType: { JSON: "json" } },
    Logger: { log() {} },
    UrlFetchApp: { fetch(url, o) {
      const body = JSON.parse(o.payload);
      if (url.includes("api.telegram.org")) { tg.push({ method: url.split("/").pop(), ...body }); return { getContentText: () => '{"ok":true,"result":{}}' }; }
      gemini.push(body);
      const r = ctx.geminiAnswer;
      return { getResponseCode: () => (r ? 200 : 500), getContentText: () => JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(r) }] } }] }) };
    } },
    SpreadsheetApp: { getActive: () => ({ getSheetByName: (n) => {
      const sh = server.sheets[n]; if (!sh) return null;
      return { getDataRange: () => ({ getValues: () => [sh.cols, ...[...sh.rows.values()].map(x => sh.cols.map(c => x.row[c] ?? ""))] }) };
    } }) },
    ScriptApp: { getService: () => ({ getUrl: () => "https://script.google.com/macros/s/X/exec" }) },
  };
  ctx.doPost = (e) => {
    const quick = ctx.examhubAssistant_(e); if (quick) return quick; // the line Mahdi adds to Code.gs
    return out(JSON.stringify(server.handle(JSON.parse(e.postData.contents))));
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx, { filename: "Assistant.gs" });
  let upd = 1;
  const post = (update, tgKey = SECRET) => ctx.doPost({ parameter: { tg: tgKey }, postData: { contents: JSON.stringify({ update_id: upd++, ...update }) } }).getContent();
  return {
    ctx, tg, gemini, P,
    say: (text, from = OWNER) => post({ message: { message_id: 1, from: { id: from }, chat: { id: from }, text } }),
    tap: (data, from = OWNER) => post({ callback_query: { id: "cb", from: { id: from }, data, message: { message_id: 9, chat: { id: from } } } }),
    post,
    last: (method) => [...tg].reverse().find(m => m.method === method),
    buttons: () => { const m = [...tg].reverse().find(x => x.reply_markup); return m ? m.reply_markup.inline_keyboard.flat() : []; },
  };
}
function seedPeople(server) {
  const now = new Date().toISOString();
  server.seed("Applicants", [
    { id: "a1", firstName: "سارا", lastName: "احمدی", phone: "09121112233", updatedAt: now, deleted: "" },
    { id: "a2", firstName: "علی", lastName: "رضایی", phone: "", updatedAt: now, deleted: "" },
    { id: "a3", firstName: "مریم", lastName: "رضایی", phone: "", updatedAt: now, deleted: "" },
  ]);
  server.seed("Teachers", [{ id: "t1", name: "مهدی ربانی", phone: "", notes: "Mr Rabani", updatedAt: now, deleted: "" }]);
  server.seed("Referrers", [{ id: "r1", name: "مهدی ربانی", phone: "", notes: "", updatedAt: now, deleted: "" }]);
  server.seed("ExamTypes", [{ id: "etype:toefl", name: "TOEFL", updatedAt: now, deleted: "" }, { id: "etype:gre", name: "GRE", updatedAt: now, deleted: "" }]);
}
const examRows = (server) => server.rows("Exams");

const devices = [];
test.afterEach(() => { while (devices.length) devices.pop().close(); });

test("bot: without TG_OWNER_ID it only tells you your id; strangers and a wrong secret are ignored", () => {
  const server = new MockScript(); seedPeople(server);
  const gs = appsScript(server);
  assert.equal(gs.say("سلام"), "ok");
  assert.match(gs.last("sendMessage").text, /111/);
  gs.P.TG_OWNER_ID = String(OWNER);
  const n = gs.tg.length;
  gs.say("سارا احمدی TOEFL فردا", 999);
  gs.post({ message: { from: { id: OWNER }, chat: { id: OWNER }, text: "سارا احمدی TOEFL فردا" } }, "wrong");
  assert.equal(gs.tg.length, n, "nothing sent");
  assert.equal(examRows(server).length, 0);
});

test("bot: TG_OWNER_ID can list several ids", () => {
  const server = new MockScript(); seedPeople(server);
  const gs = appsScript(server, { TG_OWNER_ID: "97399246, 5234590309" });
  for (const id of [97399246, 5234590309]) {
    gs.say("سارا احمدی TOEFL فردا", id);
    assert.equal(gs.last("sendMessage").chat_id, id);
    gs.tap(gs.buttons().find(b => b.text === "✅ ثبت").callback_data, id);
  }
  assert.equal(examRows(server).length, 2);
  const n = gs.tg.length;
  gs.say("سارا احمدی TOEFL فردا", 9739924); // a prefix of an owner id is not an owner
  assert.equal(gs.tg.length, n);
});

test("bot: a sentence -> preview with ✅ -> row in the sheet -> the app gets the exam", async () => {
  const server = new MockScript(); seedPeople(server);
  const gs = appsScript(server, { TG_OWNER_ID: String(OWNER) });
  gs.say("سارا احمدی TOEFL فردا ساعت ۱۰ صبح استاد ربانی معرف ربانی ۲ میلیون");
  const preview = gs.last("sendMessage");
  assert.match(preview.text, /سارا احمدی/);
  assert.match(preview.text, /TOEFL/);
  assert.match(preview.text, /2,000,000 تومان/);
  const ok = gs.buttons().find(b => b.text === "✅ ثبت");
  assert.ok(ok, "confirm button");
  assert.equal(examRows(server).length, 0, "nothing saved before ✅");
  gs.tap(ok.callback_data);
  gs.tap(ok.callback_data); // a double tap saves once
  assert.equal(examRows(server).length, 1);
  assert.match(gs.last("editMessageText").text, /✅ ثبت شد/);
  const [row] = examRows(server);
  assert.deepEqual([row.applicantId, row.applicantName, row.examType, row.status, row.examTime, row.teacherId, row.referrerId, row.amount],
    ["a1", "سارا احمدی", "TOEFL", "پیش‌رو", "10:00", "t1", "r1", "2000000"]);

  const d = await boot({ server, syncOn: true }); devices.push(d);
  await d.until(async () => (await d.live("exams")).length === 1, "exam on the phone");
  const [e] = await d.live("exams");
  assert.deepEqual([e.applicantId, e.status, e.teacherId, e.amount], ["a1", "upcoming", "t1", 2000000]);
  assert.equal(d.window.Jalali.format(...e.examDateJ), d.jDate(1));
});

test("bot: asks which «رضایی», can make a new applicant, ❌ cancels", () => {
  const server = new MockScript(); seedPeople(server);
  const gs = appsScript(server, { TG_OWNER_ID: String(OWNER) });
  gs.say("رضایی GRE پس فردا");
  assert.match(gs.last("sendMessage").text, /کدام است/);
  const names = gs.buttons().map(b => b.text);
  assert.ok(names.includes("علی رضایی") && names.includes("مریم رضایی"));
  gs.tap(gs.buttons().find(b => b.text === "مریم رضایی").callback_data);
  gs.tap(gs.buttons().find(b => b.text === "✅ ثبت").callback_data);
  assert.equal(examRows(server)[0].applicantId, "a3");

  gs.say("Nima Karimi GRE 2027-01-10 معرف پدرام");
  gs.tap(gs.buttons().find(b => /متقاضی جدید/.test(b.text)).callback_data);
  gs.tap(gs.buttons().find(b => /معرف جدید/.test(b.text)).callback_data);
  gs.tap(gs.buttons().find(b => b.text === "✅ ثبت").callback_data);
  const nima = server.rows("Applicants").find(a => a.firstNameEn === "Nima");
  assert.ok(nima && nima.lastNameEn === "Karimi");
  const ex = examRows(server).find(r => r.applicantId === nima.id);
  assert.equal(ex.examDate, "1405/10/20");
  assert.equal(server.rows("Referrers").find(r => r.id === ex.referrerId).name, "پدرام");

  gs.say("سارا احمدی TOEFL فردا");
  gs.tap(gs.buttons().find(b => b.text === "❌ لغو").callback_data);
  assert.match(gs.last("editMessageText").text, /لغو شد/);
  assert.equal(examRows(server).length, 2);
});

test("bot and app: Gemini answer is used when GEMINI_API_KEY is set; the app's parse needs the sync token", () => {
  const server = new MockScript(); seedPeople(server);
  const gs = appsScript(server, { TG_OWNER_ID: String(OWNER), GEMINI_API_KEY: "k" });
  gs.ctx.geminiAnswer = { applicantName: "سارا احمدی", applicantPhone: "", examType: "GRE", date: "2027-01-10", calendar: "gregorian", time: "", teacher: "", referrer: "", amount: 0, currency: "toman", status: "upcoming", notes: "" };
  gs.say("هر جمله‌ای");
  assert.match(gs.last("sendMessage").text, /با هوش مصنوعی/);
  assert.match(gs.last("sendMessage").text, /GRE/);
  assert.ok(!JSON.stringify(gs.gemini).includes("09121112233"), "applicants are not sent to Gemini");
  const call = (token) => JSON.parse(gs.ctx.doPost({ parameter: {}, postData: { contents: JSON.stringify({ action: "parse", token, text: "x", context: {} }) } }).getContent());
  assert.equal(call("bad").error, "unauthorized");
  assert.equal(call(server.token).data.examType, "GRE");
  gs.ctx.geminiAnswer = null; // Gemini down -> rules
  gs.say("سارا احمدی TOEFL فردا");
  assert.match(gs.last("sendMessage").text, /با قواعد ساده/);
});

test("Assistant.gs is up to date with js/quickadd.js (run npm run build:gs)", () => {
  const before = SRC;
  require("../apps-script/build.js");
  assert.equal(fs.readFileSync(path.join(__dirname, "..", "apps-script", "Assistant.gs"), "utf8"), before);
});

test("Assistant.gs uses the app's sheet columns and status labels", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "js", "app.js"), "utf8");
  const gs = appsScript(new MockScript());
  const schema = {};
  for (const m of app.matchAll(/sheet: "(\w+)", cols: (\[[^\]]*\])/g)) schema[m[1]] = JSON.parse(m[2]);
  assert.deepEqual(JSON.parse(JSON.stringify(gs.ctx.EH_SCHEMA)), schema);
  const labels = vm.runInNewContext("(" + app.match(/const STATUS_LABEL = (\{[^}]*\})/)[1] + ")");
  assert.deepEqual(JSON.parse(JSON.stringify(gs.ctx.EH_STATUS_LABEL)), JSON.parse(JSON.stringify(labels)));
});
