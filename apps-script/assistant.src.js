/* ===== ExamHub assistant (Apps Script side) =====
   ثبت سریع با هوش مصنوعی (Gemini) برای اپ + ربات تلگرام. کنار Code.gs در همان پروژهٔ Apps Script.
   Secrets live only in Script Properties, never here:
     GEMINI_API_KEY  کلید Gemini (aistudio.google.com/apikey)      GEMINI_MODEL  اختیاری، پیش‌فرض gemini-2.5-flash
     TG_BOT_TOKEN    توکن ربات از BotFather                          TG_OWNER_ID   شناسهٔ عددی تلگرام (چند شناسه: با کاما)
     EXAMHUB_TOKEN   همان توکن همگام‌سازی اپ                          TG_SECRET     خودکار با setupTelegram ساخته می‌شود
   In Code.gs, the first line inside doPost(e):
       var quick = examhubAssistant_(e); if (quick) return quick;
   Everything goes to the sheet through Code.gs's own "sync" action, exactly as the app sends it. */

var EH_STATUS_LABEL = { requested: 'متقاضی آزمون', upcoming: 'پیش‌رو', rescheduled: 'تغییر تاریخ', done: 'آزمون داده',
  awaiting: 'منتظر نتیجه', success: 'موفق', failed: 'ناموفق', suspended: 'معلق', banned: 'بن شده', cancelled: 'کنسل شده', cancelled_by: 'کنسل کرده' };
// same sheets and columns as SCHEMA in js/app.js
var EH_SCHEMA = {
  Applicants: ['id','firstName','lastName','phone','email','passportNumber','birthDateJ','nationality','notes','createdAt','updatedAt','deleted','firstNameEn','lastNameEn'],
  Exams: ['id','applicantId','applicantName','examType','status','examDate','examTime','teacherId','teacherName','referrerId','referrerName','amount','result','notes','history','createdAt','updatedAt','deleted','accountUser','accountPass','currency','scores','score','referrerFee','notified'],
  Teachers: ['id','name','phone','notes','updatedAt','deleted'],
  Referrers: ['id','name','phone','notes','updatedAt','deleted'],
  ExamTypes: ['id','name','updatedAt','deleted']
};

function ehProp_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }

function examhubAssistant_(e) {
  // Telegram webhook: the URL carries ?tg=<TG_SECRET>. Always answer 200 (HtmlService, not a 302) so Telegram does not retry.
  if (e && e.parameter && e.parameter.tg) {
    if (ehProp_('TG_SECRET') && e.parameter.tg === ehProp_('TG_SECRET')) {
      try { ehTelegram_(JSON.parse(e.postData.contents)); } catch (err) { console.error(err); }
    }
    return HtmlService.createHtmlOutput('ok');
  }
  var body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return null; }
  if (!body || body.action !== 'parse') return null;
  // same token check as sync: ask Code.gs itself with a ping
  var ping = JSON.parse(doPost({ parameter: {}, postData: { contents: JSON.stringify({ action: 'ping', token: body.token }) } }).getContent());
  if (!ping.ok) return ehJson_(ping);
  try { return ehJson_(ehParse_(String(body.text || '').slice(0, 1000), body.context || {})); }
  catch (err) { return ehJson_({ ok: false, error: String(err && err.message || err) }); }
}

function ehJson_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

function ehParse_(text, c) {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('GEMINI_API_KEY');
  if (!key) return { ok: false, error: 'no_ai_key' };
  var model = props.getProperty('GEMINI_MODEL') || 'gemini-2.5-flash';
  var prompt = [
    'You read one short note (Persian or English) by an agent who registers people for language exams, and return the exam it describes as JSON.',
    'Today is ' + c.todayJalali + ' (Jalali / Shamsi) = ' + c.todayGregorian + ' (Gregorian), ' + c.weekday + '.',
    'Exam types (examType must be exactly one of these, or empty): ' + JSON.stringify(c.examTypes || []),
    'Teachers (name / aliases): ' + JSON.stringify(c.teachers || []),
    'Referrers (name / aliases): ' + JSON.stringify(c.referrers || []),
    'Statuses (key: label): ' + JSON.stringify(c.statuses || {}),
    'Rules:',
    '- applicantName: the candidate (person taking the exam) exactly as written; applicantPhone if a phone number is given.',
    '- teacher / referrer: copy the best matching name from the lists above; if not in the lists, the name as written; empty if not mentioned. Words like استاد/معلم/teacher mean teacher, معرف/معرفی/referrer mean referrer.',
    '- date: YYYY-MM-DD. If the note uses Persian month names (فروردین…اسفند) or a Shamsi year (13xx/14xx), give the Jalali date and calendar "jalali"; if it uses Gregorian months or years (Dec, دسامبر, 2027), give the Gregorian date and calendar "gregorian". Relative days (فردا, پس‌فردا, شنبه آینده) count from today. Without a year, use the next such date from today. Empty if no date.',
    '- time: HH:MM 24-hour (عصر/بعدازظهر/شب = PM). Empty if none.',
    '- amount: a plain number (میلیون = 1000000, هزار = 1000). currency "usd" for dollars, otherwise "toman".',
    '- status: one of the status keys; "upcoming" when the note asks to register/book an exam with a date, "requested" when the person only wants an exam.',
    '- notes: anything else worth keeping (Persian), otherwise empty. Never invent values.',
    'Note: ' + text
  ].join('\n');
  var schema = {
    type: 'OBJECT',
    properties: {
      applicantName: { type: 'STRING' }, applicantPhone: { type: 'STRING' }, examType: { type: 'STRING' },
      date: { type: 'STRING' }, calendar: { type: 'STRING', enum: ['jalali', 'gregorian', ''] }, time: { type: 'STRING' },
      teacher: { type: 'STRING' }, referrer: { type: 'STRING' }, amount: { type: 'NUMBER' },
      currency: { type: 'STRING', enum: ['toman', 'usd'] }, status: { type: 'STRING' }, notes: { type: 'STRING' }
    },
    required: ['applicantName', 'examType', 'date', 'calendar', 'time', 'teacher', 'referrer', 'amount', 'currency', 'status', 'notes']
  };
  var res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-goog-api-key': key },
    payload: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: schema }
    })
  });
  if (res.getResponseCode() !== 200) return { ok: false, error: 'gemini_' + res.getResponseCode() };
  var out = JSON.parse(res.getContentText());
  var part = out.candidates && out.candidates[0] && out.candidates[0].content && out.candidates[0].content.parts[0];
  if (!part || !part.text) return { ok: false, error: 'gemini_empty' };
  return { ok: true, data: JSON.parse(part.text) };
}

/* ---------- sheet data, read the way the app reads it ---------- */
function ehRead_(name) {
  var sh = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sh) return [];
  var v = sh.getDataRange().getValues(), head = v[0] || [], out = [];
  for (var i = 1; i < v.length; i++) {
    var o = {};
    for (var c = 0; c < head.length; c++) o[head[c]] = v[i][c] === null || v[i][c] === undefined ? '' : String(v[i][c]);
    if (o.id && !/^(true|1|yes)$/i.test(o.deleted)) out.push(o);
  }
  return out;
}
function ehData_() {
  var aliases = function (r) { return [r.name].concat(String(r.notes || '').split(/[\/,،\n]/)).map(function (x) { return String(x || '').trim(); }).filter(String); };
  var apps = ehRead_('Applicants'), tch = ehRead_('Teachers'), ref = ehRead_('Referrers');
  var types = []; ehRead_('ExamTypes').forEach(function (t) { if (t.name && types.indexOf(t.name) < 0) types.push(t.name); });
  return {
    today: Jalali.fromDate(new Date()),
    types: types,
    applicants: apps.map(function (a) { return { id: a.id, phone: a.phone, names: [(a.firstName + ' ' + a.lastName).trim(), (a.firstNameEn + ' ' + a.lastNameEn).trim()].filter(String) }; }),
    teachers: tch.map(function (t) { return { id: t.id, phone: t.phone, names: aliases(t) }; }),
    referrers: ref.map(function (r) { return { id: r.id, phone: r.phone, names: aliases(r) }; })
  };
}
// same steps as quickUnderstand() in js/app.js: the AI when it works, the rules for anything it left empty
function ehUnderstand_(text, ctx) {
  var local = QuickAdd.parseLocal(text, ctx);
  if (!ehProp_('GEMINI_API_KEY')) return { parsed: local, how: 'local' };
  try {
    var t = ctx.today, g = Jalali.toGregorian(t[0], t[1], t[2]);
    var res = ehParse_(text, {
      todayJalali: Jalali.format(t[0], t[1], t[2]), todayGregorian: g[0] + '-' + ('0' + g[1]).slice(-2) + '-' + ('0' + g[2]).slice(-2),
      weekday: Jalali.WEEKDAYS[Jalali.toDate(t[0], t[1], t[2]).getDay()], examTypes: ctx.types, statuses: EH_STATUS_LABEL,
      teachers: ctx.teachers.map(function (p) { return p.names.join(' / '); }), referrers: ctx.referrers.map(function (p) { return p.names.join(' / '); })
    });
    if (!res.ok) return { parsed: local, how: 'local' };
    var ai = QuickAdd.fromAi(res.data, ctx);
    Object.keys(local).forEach(function (k) { if (!ai[k] && local[k]) ai[k] = local[k]; });
    if (!res.data.status && local.status) ai.status = local.status;
    return { parsed: ai, how: 'ai' };
  } catch (err) { return { parsed: local, how: 'local' }; }
}

/* ---------- Telegram ---------- */
function ehTg_(method, params) {
  var r = UrlFetchApp.fetch('https://api.telegram.org/bot' + ehProp_('TG_BOT_TOKEN') + '/' + method, {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(params), muteHttpExceptions: true });
  try { return JSON.parse(r.getContentText()); } catch (err) { return { ok: false }; }
}
var EH_ROLES = [['applicant', 'متقاضی'], ['teacher', 'استاد'], ['referrer', 'معرف']];
var EH_HELP = 'یک جمله بفرست، مثل:\nعلی رضایی آیلتس آنلاین ۵ دی ساعت ۱۰ صبح، استاد شیبانی، معرف ربانی، ۲ میلیون\n' +
  'پیش‌نمایش می‌آید؛ اگر کسی مشخص نبود می‌پرسم؛ با ✅ در شیت ثبت می‌شود و اپ با همگام‌سازی بعدی آن را می‌گیرد.';

function ehTelegram_(u) {
  var cache = CacheService.getScriptCache();
  if (u.update_id !== undefined) { // Telegram may send an update twice
    if (cache.get('tgu' + u.update_id)) return;
    cache.put('tgu' + u.update_id, '1', 21600);
  }
  var msg = u.message, cb = u.callback_query;
  var from = (msg && msg.from) || (cb && cb.from); if (!from) return;
  var chat = msg ? msg.chat.id : cb.message.chat.id;
  var owner = ehProp_('TG_OWNER_ID');
  if (!owner) { ehTg_('sendMessage', { chat_id: chat, text: 'شناسهٔ تلگرام تو: ' + from.id + '\nآن را در Script Properties با نام TG_OWNER_ID بگذار.' }); return; }
  // only the owners: TG_OWNER_ID may hold several ids, separated by commas or spaces
  if (String(owner).split(/[\s,]+/).indexOf(String(from.id)) < 0) { if (cb) ehTg_('answerCallbackQuery', { callback_query_id: cb.id }); return; }
  if (msg) {
    var text = String(msg.text || '').trim();
    if (!text || /^\/(start|help)/.test(text)) { ehTg_('sendMessage', { chat_id: chat, text: EH_HELP }); return; }
    var d = ehNewDraft_(text.slice(0, 1000));
    cache.put('tgd' + d.id, JSON.stringify(d), 21600);
    var v = ehView_(d);
    ehTg_('sendMessage', { chat_id: chat, text: v.text, reply_markup: { inline_keyboard: v.keys } });
    return;
  }
  // buttons: "<draftId>|<what>|<value>"
  var p = String(cb.data || '').split('|'), raw = cache.get('tgd' + p[0]);
  var done = function (text) { ehTg_('editMessageText', { chat_id: chat, message_id: cb.message.message_id, text: text }); };
  if (!raw) { ehTg_('answerCallbackQuery', { callback_query_id: cb.id, text: 'این پیش‌نویس منقضی شده؛ جمله را دوباره بفرست.' }); return; }
  var dr = JSON.parse(raw);
  if (p[1] === 'no') { cache.remove('tgd' + dr.id); done('❌ لغو شد.\n«' + dr.text + '»'); }
  else if (p[1] === 'ok') {
    var lock = LockService.getScriptLock(); lock.waitLock(20000);
    try {
      if (!cache.get('tgd' + dr.id)) return; // already saved by a double tap
      var r = ehSave_(dr);
      cache.remove('tgd' + dr.id);
      done(r.ok ? '✅ ثبت شد.\n' + ehView_(dr).summary + '\nدر اپ با همگام‌سازی بعدی دیده می‌شود.' : '⚠️ ثبت نشد: ' + r.error);
    } finally { lock.releaseLock(); }
  } else {
    dr.pick[p[1]].chosen = p[2] === '-' ? '' : p[2];
    cache.put('tgd' + dr.id, JSON.stringify(dr), 21600);
    var v2 = ehView_(dr);
    ehTg_('editMessageText', { chat_id: chat, message_id: cb.message.message_id, text: v2.text, reply_markup: { inline_keyboard: v2.keys } });
  }
  ehTg_('answerCallbackQuery', { callback_query_id: cb.id });
}

function ehNewDraft_(text) {
  var ctx = ehData_(), u = ehUnderstand_(text, ctx), found = QuickAdd.resolve(u.parsed, ctx);
  var names = {};
  [['applicant', 'applicants'], ['teacher', 'teachers'], ['referrer', 'referrers']].forEach(function (x) {
    ctx[x[1]].forEach(function (p) { if (found[x[0]].ids.indexOf(p.id) >= 0) names[p.id] = p.names[0]; });
  });
  var pick = {};
  EH_ROLES.forEach(function (r) {
    var f = found[r[0]];
    // null = still to ask; '' = nobody; 'new' = make this person; else a person's id
    pick[r[0]] = { name: f.name, ids: f.ids.slice(0, 4), chosen: f.sure ? f.ids[0] : (f.name ? null : '') };
  });
  return { id: Utilities.getUuid().slice(0, 8), text: text, how: u.how, parsed: u.parsed, pick: pick, names: names, phone: u.parsed.applicantPhone || '' };
}

function ehView_(d) {
  var p = d.parsed, lines = [];
  var who = function (k) { var c = d.pick[k]; return c.chosen === null ? '❓ ' + c.name : c.chosen === 'new' ? c.name + ' (جدید)' : c.chosen ? d.names[c.chosen] : '—'; };
  lines.push('👤 متقاضی: ' + who('applicant'));
  lines.push('📝 آزمون: ' + (p.examType || '❗ پیدا نشد'));
  var g = p.dateJ ? Jalali.toGregorian(p.dateJ[0], p.dateJ[1], p.dateJ[2]) : null;
  lines.push('📅 تاریخ: ' + (p.dateJ ? Jalali.format(p.dateJ[0], p.dateJ[1], p.dateJ[2]) + ' (' + g[0] + '-' + ('0' + g[1]).slice(-2) + '-' + ('0' + g[2]).slice(-2) + ')' : '—') + (p.time ? ' ساعت ' + p.time : ''));
  lines.push('👨‍🏫 استاد: ' + who('teacher'));
  lines.push('🤝 معرف: ' + who('referrer'));
  lines.push('💰 مبلغ: ' + (p.amount ? Number(p.amount).toLocaleString('en-US') + (p.currency === 'usd' ? ' دلار' : ' تومان') : '—'));
  lines.push('📌 وضعیت: ' + (EH_STATUS_LABEL[p.status] || p.status));
  var summary = lines.join('\n');
  lines.unshift('✨ ' + (d.how === 'ai' ? 'با هوش مصنوعی' : 'با قواعد ساده') + ' از: «' + d.text + '»', '');
  var keys = [], d0 = d.id + '|';
  var ask = EH_ROLES.filter(function (r) { return d.pick[r[0]].chosen === null; })[0];
  if (ask) {
    var c = d.pick[ask[0]];
    lines.push('', ask[1] + ' «' + c.name + '» کدام است؟');
    c.ids.forEach(function (id) { keys.push([{ text: d.names[id], callback_data: d0 + ask[0] + '|' + id }]); });
    keys.push([{ text: '➕ ' + ask[1] + ' جدید: ' + c.name, callback_data: d0 + ask[0] + '|new' }]);
    if (ask[0] !== 'applicant') keys.push([{ text: '— بدون ' + ask[1] + ' —', callback_data: d0 + ask[0] + '|-' }]);
    keys.push([{ text: '❌ لغو', callback_data: d0 + 'no' }]);
  } else if (!d.pick.applicant.chosen || !p.examType) {
    lines.push('', '❗ ' + (!d.pick.applicant.chosen ? 'نام متقاضی' : 'نوع آزمون') + ' در جمله نبود؛ جمله را کامل‌تر بفرست.');
    keys.push([{ text: '❌ لغو', callback_data: d0 + 'no' }]);
  } else {
    lines.push('', 'درست است؟');
    keys.push([{ text: '✅ ثبت', callback_data: d0 + 'ok' }, { text: '❌ لغو', callback_data: d0 + 'no' }]);
  }
  return { text: lines.join('\n'), keys: keys, summary: summary };
}

// rows exactly as toRow() in js/app.js makes them, pushed through Code.gs's "sync"
function ehSave_(d) {
  var now = new Date().toISOString(), p = d.parsed, ids = {}, names = {};
  var tables = {}; Object.keys(EH_SCHEMA).forEach(function (s) { tables[s] = { cols: EH_SCHEMA[s], rows: [] }; });
  EH_ROLES.forEach(function (r) {
    var k = r[0], c = d.pick[k];
    if (c.chosen !== 'new') { ids[k] = c.chosen || ''; names[k] = c.chosen ? d.names[c.chosen] : ''; return; }
    var id = Utilities.getUuid(), full = String(c.name).trim(), w = full.split(/\s+/);
    ids[k] = id; names[k] = full;
    if (k === 'applicant') {
      var latin = /[A-Za-z]/.test(full) && !/[\u0600-\u06FF]/.test(full), first = w[0] || '', last = w.slice(1).join(' ');
      tables.Applicants.rows.push({ id: id, firstName: latin ? '' : first, lastName: latin ? '' : last, phone: d.phone, email: '', passportNumber: '',
        birthDateJ: '', nationality: '', notes: '', createdAt: now, firstNameEn: latin ? first : '', lastNameEn: latin ? last : '', updatedAt: now, deleted: '' });
    } else {
      tables[k === 'teacher' ? 'Teachers' : 'Referrers'].rows.push({ id: id, name: full, phone: '', notes: '', updatedAt: now, deleted: '' });
    }
  });
  tables.Exams.rows.push({ id: Utilities.getUuid(), applicantId: ids.applicant, applicantName: names.applicant, examType: p.examType,
    status: EH_STATUS_LABEL[p.status] || EH_STATUS_LABEL.upcoming, examDate: p.dateJ ? Jalali.format(p.dateJ[0], p.dateJ[1], p.dateJ[2]) : '',
    examTime: p.time || '', teacherId: ids.teacher, teacherName: names.teacher, referrerId: ids.referrer, referrerName: names.referrer,
    amount: String(p.amount || 0), result: '', notes: p.notes || '', history: '[]', createdAt: now, accountUser: '', accountPass: '',
    currency: p.currency || '', referrerFee: '', scores: '', score: '', notified: '', updatedAt: now, deleted: '' });
  var res = JSON.parse(doPost({ parameter: {}, postData: { contents: JSON.stringify({ action: 'sync', token: ehProp_('EXAMHUB_TOKEN'), since: Date.now(), tables: tables }) } }).getContent());
  return res.ok ? { ok: true } : { ok: false, error: res.error === 'unauthorized' ? 'EXAMHUB_TOKEN با توکن همگام‌سازی یکی نیست' : (res.error || 'خطای ناشناخته') };
}

/* ---------- run these from the Apps Script editor ---------- */
// once, after TG_BOT_TOKEN is set and the web app is deployed: points the bot at this web app
function setupTelegram() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('TG_BOT_TOKEN')) throw new Error('اول TG_BOT_TOKEN را در Script Properties بگذار');
  if (!props.getProperty('TG_SECRET')) props.setProperty('TG_SECRET', Utilities.getUuid().replace(/-/g, ''));
  var url = props.getProperty('WEBAPP_URL') || ScriptApp.getService().getUrl();
  if (!/\/exec$/.test(url || '')) throw new Error('آدرس Web App (که به /exec ختم می‌شود) را در WEBAPP_URL بگذار');
  Logger.log(JSON.stringify(ehTg_('setWebhook', { url: url + '?tg=' + props.getProperty('TG_SECRET'), allowed_updates: ['message', 'callback_query'], drop_pending_updates: true })));
  Logger.log(JSON.stringify(ehTg_('getWebhookInfo', {})));
}
function testExamhubParse() {
  Logger.log(JSON.stringify(ehParse_('علی رضایی آیلتس آنلاین ۵ دی ساعت ۱۰ صبح، استاد شیبانی، معرف ربانی، ۲ میلیون', {
    todayJalali: '1405/09/27', todayGregorian: '2026-12-18', weekday: 'جمعه',
    examTypes: ['IELTS online', 'IELTS center', 'TOEFL'], teachers: ['مهرداد شیبانی / Mr Sheibani'], referrers: ['مهدی ربانی / Mr Rabani'] })));
}
