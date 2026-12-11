// 가짜 Apps Script 환경: Code.gs를 고치지 않고 그대로 실행해 흐름을 시험합니다.
// 실제 구글 시트와 다른 점: 수식 값은 계산하지 않음(코드가 직접 계산), 서식·입력 목록은 기록만 함.
'use strict';
const fs = require('fs');
const vm = require('vm');
const crypto = require('crypto');
const path = require('path');

function chain(log, name) {
  // 서식 메서드처럼 아무 일도 안 하고 자기 자신을 돌려주는 객체
  const p = new Proxy({}, { get: (t, k) => k === 'then' ? undefined : (...a) => { log && log.push([name, String(k)]); return p; } });
  return p;
}

class Sheet {
  constructor(ss, name) { this.ss = ss; this.name = name; this.data = []; this.formulas = []; this.fmt = []; this.maxRows = 1000; }
  getName() { return this.name; }
  cell(r, c) { return (this.data[r - 1] || [])[c - 1]; }
  setCell(r, c, v) { while (this.data.length < r) this.data.push([]); const row = this.data[r - 1]; while (row.length < c) row.push(''); row[c - 1] = v; }
  setF(r, c, f) { while (this.formulas.length < r) this.formulas.push([]); this.formulas[r - 1][c - 1] = f; }
  getF(r, c) { return (this.formulas[r - 1] || [])[c - 1]; }
  getLastRow() {
    for (let r = Math.max(this.data.length, this.formulas.length); r >= 1; r--) {
      const row = this.data[r - 1] || [], fr = this.formulas[r - 1] || [];
      if (row.some(v => v !== '' && v !== undefined && v !== null) || fr.some(Boolean)) return r;
    }
    return 0;
  }
  getLastColumn() {
    let m = 0;
    this.data.forEach(row => row.forEach((v, i) => { if (v !== '' && v !== undefined && v !== null) m = Math.max(m, i + 1); }));
    this.formulas.forEach(row => row.forEach((v, i) => { if (v) m = Math.max(m, i + 1); }));
    return m;
  }
  getMaxRows() { return this.maxRows; }
  getRange(r, c, nr, nc) {
    if (typeof r === 'string') throw new Error('A1 표기는 이 시험 환경에서 쓰지 않습니다: ' + r);
    if (!(r >= 1 && c >= 1)) throw new Error('잘못된 범위 ' + r + ',' + c);
    return new Range(this, r, c, nr || 1, nc || 1);
  }
  appendRow(arr) { const r = this.getLastRow() + 1; arr.forEach((v, i) => this.setCell(r, i + 1, coerce(v))); return this; }
  deleteRow(r) { this.data.splice(r - 1, 1); this.formulas.splice(r - 1, 1); return this; }
  insertColumnAt(c) { // 시험용: c번째 열 앞에 빈 열 넣기(사용자가 열을 끼워 넣은 상황)
    this.data.forEach(row => { if (row.length >= c - 1) row.splice(c - 1, 0, ''); });
    this.formulas.forEach(row => { if (row && row.length >= c - 1) row.splice(c - 1, 0, undefined); });
  }
}
['setFrozenRows', 'setFrozenColumns', 'setColumnWidth', 'autoResizeColumns', 'setTabColor', 'hideColumns'].forEach(m => { Sheet.prototype[m] = function () { return this; }; });

// 실제 시트처럼: '로 시작하면 글자로, 숫자처럼 생긴 글자는 숫자로, =로 시작하면 수식으로 바뀜
function coerce(v) {
  if (typeof v !== 'string') return v;
  if (v.startsWith("'")) return v.slice(1);
  if (/^[+-]?\d+(\.\d+)?$/.test(v.trim())) return Number(v);
  return v;
}

class Range {
  constructor(sh, r, c, nr, nc) { this.sh = sh; this.r = r; this.c = c; this.nr = nr; this.nc = nc; }
  getValues() {
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = [];
      for (let j = 0; j < this.nc; j++) {
        const f = this.sh.getF(this.r + i, this.c + j);
        const v = this.sh.cell(this.r + i, this.c + j);
        row.push(f ? '' : (v === undefined ? '' : v));
      }
      out.push(row);
    }
    return out;
  }
  getValue() { return this.getValues()[0][0]; }
  setValues(vals) {
    if (!Array.isArray(vals) || vals.length !== this.nr) throw new Error('setValues 행 수 불일치: ' + (vals && vals.length) + ' vs ' + this.nr);
    vals.forEach((row, i) => {
      if (row.length !== this.nc) throw new Error('setValues 열 수 불일치: ' + row.length + ' vs ' + this.nc);
      row.forEach((v, j) => {
        if (typeof v === 'string' && v.startsWith('=')) { this.sh.ss.formulaWrites.push(v); this.sh.setF(this.r + i, this.c + j, v); this.sh.setCell(this.r + i, this.c + j, ''); return; }
        if (v !== null && typeof v === 'object' && Object.prototype.toString.call(v) !== '[object Date]') throw new Error('셀에 객체를 넣을 수 없습니다');
        this.sh.setF(this.r + i, this.c + j, undefined);
        this.sh.setCell(this.r + i, this.c + j, coerce(v));
      });
    });
    return this;
  }
  setValue(v) { return this.setValues([[v]]); }
  setFormulaR1C1(f) { if (!/^=/.test(f)) throw new Error('수식은 =로 시작'); checkR1C1(f, this.c); this.sh.setF(this.r, this.c, f); this.sh.setCell(this.r, this.c, ''); return this; }
  setFormulasR1C1(arr) { arr.forEach((row, i) => row.forEach((f, j) => { checkR1C1(f, this.c + j); this.sh.setF(this.r + i, this.c + j, f); this.sh.setCell(this.r + i, this.c + j, ''); })); return this; }
  clearContent() { for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) { this.sh.setCell(this.r + i, this.c + j, ''); this.sh.setF(this.r + i, this.c + j, undefined); } return this; }
  setDataValidation(rule) { this.sh.ss.validations.push([this.sh.name, this.c, rule]); return this; }
  setNumberFormat(f) { this.sh.ss.formats.push([this.sh.name, this.c, f]); return this; }
}
['setBackground', 'setFontWeight', 'setFontColor', 'setHorizontalAlignment', 'setWrap', 'setNumberFormats', 'setFontSize', 'setBorder'].forEach(m => { Range.prototype[m] = function () { return this; }; });
function checkR1C1(f, col) { // RC[n]이 1열보다 왼쪽을 가리키지 않는지
  (f.match(/RC\[(-?\d+)\]/g) || []).forEach(m => { const n = Number(m.slice(3, -1)); if (col + n < 1) throw new Error('R1C1 참조가 시트 밖: ' + f); });
}

class Spreadsheet {
  constructor() { this.sheets = []; this.formulaWrites = []; this.validations = []; this.formats = []; this.toasts = []; this.tz = 'Asia/Seoul'; }
  getSheetByName(n) { return this.sheets.find(s => s.name === n) || null; }
  insertSheet(n) { if (this.getSheetByName(n)) throw new Error('같은 이름 시트 있음: ' + n); const s = new Sheet(this, n); this.sheets.push(s); return s; }
  getSheets() { return this.sheets.slice(); }
  toast(m) { this.toasts.push(m); }
  setSpreadsheetTimeZone(t) { this.tz = t; }
  getId() { return 'SHEET_ID'; }
}

function formatDate(d, tz, fmt) {
  const parts = {};
  new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).forEach(p => { parts[p.type] = p.value; });
  return fmt.replace('yyyy', parts.year).replace('yy', parts.year.slice(2)).replace('MM', parts.month).replace('dd', parts.day)
    .replace('HH', parts.hour).replace('mm', parts.minute).replace('ss', parts.second);
}

function makeEnv(opts) {
  opts = opts || {};
  const ss = new Spreadsheet();
  const props = {};
  const cache = {};
  const drive = { files: {}, folders: {} };
  const logs = [];
  const fetches = [];
  let responder = opts.responder || (() => ({ code: 500, body: { error: { message: 'no responder' } } }));
  const env = { ss, props, cache, drive, logs, fetches, dialogs: [], alerts: [], execUrl: 'https://script.google.com/macros/s/TESTDEPLOYMENTID1234567890/exec' };

  const blob = (bytes, mime, name) => ({ bytes: Buffer.from(bytes), mime, name, getBytes() { return Array.from(this.bytes).map(b => (b > 127 ? b - 256 : b)); }, getContentType() { return this.mime; }, getName() { return this.name; }, setName(n) { this.name = n; return this; } });
  const newId = () => '1' + crypto.randomBytes(16).toString('hex');
  function makeFile(b) {
    const id = newId();
    const f = {
      id, blob: b, name: b.name, mime: b.mime, trashed: false, created: new Date(),
      getId() { return id; }, getUrl() { return 'https://drive.google.com/file/d/' + id + '/view?usp=drivesdk'; },
      getName() { return this.name; }, setName(n) { this.name = n; return this; }, getMimeType() { return this.mime; },
      getBlob() { return this.blob; }, getSize() { return this.blob.bytes.length; }, setTrashed(t) { this.trashed = t; return this; }, getDateCreated() { return this.created; }
    };
    drive.files[id] = f; return f;
  }
  function makeFolder(name) {
    const id = newId();
    const fo = { id, name, getId() { return id; }, createFile(b) { const f = makeFile(b); f.folder = id; return f; },
      getFiles() { const list = Object.values(drive.files).filter(f => f.folder === id && !f.trashed); let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; } };
    drive.folders[id] = fo; return fo;
  }

  const ctx = {
    console,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      newDataValidation: () => { const b = { rule: {} }; const p = new Proxy(b, { get: (t, k) => k === 'build' ? () => ({ ...t.rule }) : (...a) => { t.rule[k] = a; return p; } }); return p; },
      getUi: () => ({ createMenu: () => chain(null), alert: m => { env.alerts.push(m); }, showModalDialog: (h, t) => { env.dialogs.push({ title: t, html: h.getContent() }); } })
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: k => { delete props[k]; } }) },
    CacheService: { getScriptCache: () => ({
      get: k => (cache[k] && cache[k].exp > Date.now() ? cache[k].v : null),
      put: (k, v, s) => { if (String(v).length > 100 * 1024) throw new Error('캐시 값이 100KB를 넘음'); if (s > 21600) throw new Error('캐시 최대 6시간'); cache[k] = { v: String(v), exp: Date.now() + (s || 600) * 1000 }; },
      remove: k => { delete cache[k]; } }) },
    LockService: { getScriptLock: () => ({ waitLock: () => { }, releaseLock: () => { }, tryLock: () => true }) },
    Session: { getScriptTimeZone: () => 'Asia/Seoul' },
    Logger: { log: m => { logs.push(String(m)); } },
    Utilities: {
      formatDate, getUuid: () => crypto.randomUUID(), sleep: () => { },
      base64Encode: bytes => Buffer.from(bytes.map ? bytes.map(b => (b < 0 ? b + 256 : b)) : bytes).toString('base64'),
      base64Decode: s => { if (/[^A-Za-z0-9+/=]/.test(s)) throw new Error('base64Decode: 잘못된 글자'); return Array.from(Buffer.from(s, 'base64')).map(b => (b > 127 ? b - 256 : b)); },
      newBlob: (bytes, mime, name) => blob(Buffer.from(bytes.map(b => (b < 0 ? b + 256 : b))), mime, name)
    },
    DriveApp: {
      createFolder: makeFolder,
      getFolderById: id => { const f = drive.folders[id]; if (!f) throw new Error('폴더 없음'); return f; },
      getFileById: id => { const f = drive.files[id]; if (!f) throw new Error('파일 없음 ' + id); return f; }
    },
    UrlFetchApp: {
      fetch: (url, o) => {
        const body = JSON.parse(o.payload);
        fetches.push({ url, headers: o.headers, body });
        const r = responder(body, fetches.length, o.headers);
        return { getResponseCode: () => r.code || 200, getContentText: () => JSON.stringify(r.body) };
      }
    },
    ContentService: {
      MimeType: { JSON: 'application/json', TEXT: 'text/plain' },
      createTextOutput: s => ({ content: String(s), mime: 'text/plain', setMimeType(m) { this.mime = m; return this; }, getContent() { return this.content; } })
    },
    HtmlService: {
      XFrameOptionsMode: { ALLOWALL: 'ALLOWALL', DEFAULT: 'DEFAULT' },
      createHtmlOutput: h => htmlOut(String(h || '')),
      createTemplateFromFile: name => {
        const src = fs.readFileSync(path.join(opts.root, 'apps-script', name + '.html'), 'utf8');
        const t = { evaluate() {
          const vars = Object.assign({}, t); delete vars.evaluate;
          const out = src.replace(/<\?(!?=)([\s\S]*?)\?>/g, (m, kind, expr) => {
            const v = new Function(...Object.keys(vars), 'return (' + expr + ');')(...Object.values(vars));
            return kind === '!=' ? String(v) : String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
          });
          if (/<\?/.test(out)) throw new Error('처리되지 않은 템플릿 기호');
          return htmlOut(out);
        } };
        return t;
      }
    },
    ScriptApp: { getService: () => ({ getUrl: () => env.execUrl }) }
  };
  function htmlOut(h) {
    return { content: h, metas: [], getContent() { return this.content; }, setTitle(t) { this.title = t; return this; },
      addMetaTag(n, c) { if (!['viewport', 'apple-mobile-web-app-capable', 'mobile-web-app-capable'].includes(n)) throw new Error('지정한 메타태그는 이 컨텍스트에서 허용되지 않습니다: ' + n); this.metas.push([n, c]); return this; },
      setXFrameOptionsMode(m) { this.xfo = m; return this; }, setWidth() { return this; }, setHeight() { return this; } };
  }
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(opts.root, 'apps-script', 'Code.gs'), 'utf8'), ctx, { filename: 'Code.gs' });
  env.ctx = ctx;
  env.setResponder = f => { responder = f; };
  env.run = (expr) => vm.runInContext(expr, ctx);
  env.post = (body) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(body) } }).getContent());
  env.get = (params) => ctx.doGet({ parameter: params });
  env.sheet = n => ss.getSheetByName(n);
  return env;
}

module.exports = { makeEnv };
