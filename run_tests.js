// Code.gs 흐름 시험 (가짜 Apps Script + 가짜 Claude). 실행: TZ=Asia/Seoul node run_tests.js
'use strict';
const path = require('path');
const assert = require('assert');
const { makeEnv } = require('./gasmock');
const fake = require('./fakeclaude');
const ROOT = path.join(__dirname, '..');

const results = [];
function test(name, fn) {
  try { fn(); results.push([true, name]); console.log('  통과  ' + name); }
  catch (e) { results.push([false, name, e]); console.log('  실패  ' + name + '\n        ' + (e.stack || e).toString().split('\n').slice(0, 4).join('\n        ')); }
}
const state = {};
const env = makeEnv({ root: ROOT, responder: fake.make(state) });
const H = name => env.sheet(name).getRange(1, 1, 1, env.sheet(name).getLastColumn()).getValues()[0];
const col = (name, header) => H(name).indexOf(header) + 1;
let KEY;
const P = (action, body) => env.post(Object.assign({ k: KEY, action }, body || {}));
const ok = r => { assert.ok(r.ok, '실패 응답: ' + r.error); return r; };
const setSetting = (k, v) => { const sh = env.sheet('설정'); const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues(); const i = rows.findIndex(r => r[0] === k); sh.getRange(i + 2, 2).setValue(v); };
const items = () => ok(P('bootstrap')).items;
const byName = n => items().find(x => x.name === n);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64').toString('base64');

test('1. setup: 탭 6개·머리글·기본값·접근 키·영수증 폴더', () => {
  env.run('setup()');
  ['물품', '거래상대', '카테고리', '구매처', '설정', 'AI사용량'].forEach(n => assert.ok(env.sheet(n), n + ' 탭 없음'));
  assert.strictEqual(H('물품').length, 32);
  assert.strictEqual(env.sheet('카테고리').getLastRow(), 20);
  assert.strictEqual(env.sheet('구매처').getLastRow(), 15);
  KEY = env.props.ACCESS_KEY; assert.ok(/^[0-9a-f]{16}$/.test(KEY));
  const folderId = env.sheet('설정').getRange(2, 1, 12, 2).getValues().find(r => r[0] === '영수증 폴더 ID')[1];
  assert.ok(env.drive.folders[folderId], '폴더 없음');
  env.run('setup()');
  assert.strictEqual(env.sheet('카테고리').getLastRow(), 20, '다시 실행 시 중복');
  assert.strictEqual(env.sheet('설정').getLastRow(), 11, '설정 중복');
  assert.strictEqual(env.props.ACCESS_KEY, KEY, '키가 바뀜');
});

test('2. 접근 키가 틀리면 거부(POST·GET·대시보드)', () => {
  const r = env.post({ k: 'wrong', action: 'bootstrap' });
  assert.strictEqual(r.ok, false); assert.ok(/접근 키/.test(r.error));
  const g = env.get({ action: 'lookup', q: '에어팟', k: 'nope', format: 'text' });
  assert.ok(/^오류: 접근 키/.test(g.getContent()));
  const h = env.get({ k: 'nope' });
  assert.ok(/접근 키가 필요합니다/.test(h.getContent()));
  assert.ok(!/GAS_KEY/.test(h.getContent()));
});

test('3. 예시 10건 + 계산 열 수식(R1C1) + 거래상대 자동 집계', () => {
  env.run('seedSample()');
  const list = items();
  assert.strictEqual(list.length, 10);
  const sh = env.sheet('물품');
  const c = col('물품', '손익');
  const f = sh.getF(2, c);
  assert.ok(/^=IF\(RC\[-5\]="","",RC\[-5\]-N\(RC\[-4\]\)-N\(RC\[-17\]\)-N\(RC\[-16\]\)\)$/.test(f), '손익 수식: ' + f);
  assert.ok(/TODAY\(\)/.test(sh.getF(2, col('물품', '보유일수'))));
  const p = ok(P('bootstrap')).partners;
  const apple = p.find(x => x.partnerId === '사과농장');
  assert.deepStrictEqual([apple.platform, apple.bought, apple.sold], ['당근', 1, 1]);
  assert.ok(p.find(x => x.partnerId === '민트초코' && x.platform === '번개장터' && x.sold === 1));
});

test('4. 손익·보유일수·월 사용비용 계산', () => {
  const sw = byName('닌텐도 스위치 OLED');
  assert.strictEqual(sw.profit, 250000 - 4000 - 280000);
  assert.strictEqual(sw.holdDays, 421);
  assert.strictEqual(sw.monthlyCost, Math.round(34000 / (421 / 30.4)));
  const ip = byName('아이패드 에어 5세대 64GB');
  assert.strictEqual(ip.profit, 520000 - 929000);
  const air = byName('에어팟 프로 2세대');
  assert.strictEqual(air.profit, ''); assert.ok(air.holdDays > 600);
});

test('5. 연락처·주문번호는 글자로 저장(앞자리 0 유지), 수식 주입 막기', () => {
  const r = ok(P('saveItem', { item: { name: '테스트 물건', price: '12,000', kind: '중고', store: '당근', buyDate: '2026.11.3', sellerId: '0123', sellerContact: '01055556666', orderNo: '000123', memo: '=IMPORTXML("http://x","//a")' } }));
  const it = r.items[0];
  assert.strictEqual(it.sellerContact, '01055556666');
  assert.strictEqual(it.orderNo, '000123');
  assert.strictEqual(it.sellerId, '0123');
  assert.strictEqual(it.memo, '=IMPORTXML("http://x","//a")');
  assert.strictEqual(it.buyDate, '2026-11-03');
  assert.strictEqual(it.price, 12000);
  assert.ok(!env.ss.formulaWrites.some(f => /IMPORTXML/.test(f)), '메모가 수식으로 들어감');
  ok(P('deleteItem', { id: it.id }));
});

test('6. 샀던 값 찾기(앱·단축어 글자 응답·영문 별칭)', () => {
  const r = ok(P('lookup', { q: '에어팟' }));
  assert.strictEqual(r.matches.length, 2);
  assert.strictEqual(r.matches[0].name, '에어팟 프로 2세대');
  assert.ok(r.matches[0].estimate && r.matches[0].estimate.low > 0);
  const t = env.get({ action: 'lookup', q: '에어팟 프로', k: KEY, format: 'text' }).getContent();
  assert.ok(/샀던 값 180,000원/.test(t) && /되팔기 참고/.test(t) && /95,000원에 판매/.test(t), t);
  assert.strictEqual(ok(P('lookup', { q: 'airpods pro 2' })).matches[0].name, '에어팟 프로 2세대');
  assert.ok(/기록이 없습니다/.test(ok(P('lookup', { q: '냉장고' })).text));
});

test('7. 빠른 기록(단축어·AI 없이): 9만 → 90,000, 키워드로 카테고리', () => {
  const r = ok(P('quickAdd', { name: '갤럭시 버즈2 프로', price: '9만', store: '번개장터', kind: '중고', sellerId: 'buds_man' }));
  const it = r.items[0];
  assert.deepStrictEqual([it.price, it.category, it.source, it.status, it.buyDate], [90000, '음향기기', '단축어', '보유중', env.run('todayStr_()')]);
  assert.ok(/기록함: 갤럭시 버즈2 프로 · 90,000원/.test(r.message));
  assert.strictEqual(ok(P('quickAdd', { name: '아이폰 15 프로', price: 800000 })).items[0].category, '휴대폰·태블릿');
  assert.strictEqual(ok(P('quickAdd', { name: '루이비통 가방', price: 900000 })).items[0].category, '명품');
});

test('8. AI 꺼짐·키 없음 안내', () => {
  const r = P('aiDraft', { text: '어제 당근에서 에어팟 18만' });
  assert.ok(!r.ok && /AI가 꺼져/.test(r.error));
  setSetting('AI 사용', '켜기');
  const r2 = P('aiDraft', { text: '어제 당근에서 에어팟 18만' });
  assert.ok(!r2.ok && /API 키가 없습니다/.test(r2.error));
  env.props.ANTHROPIC_API_KEY = 'sk-ant-test';
});

let receiptDraft;
test('9. 영수증 사진 → 초안(품목 2개·신품·보증 12개월) → 저장 시 증빙 공유·파일 이름 정리', () => {
  state.mode = 'receipt';
  const r = ok(P('aiDraft', { image: PNG + '\n', mime: 'image/png' }));
  receiptDraft = r;
  assert.strictEqual(r.draft.items.length, 2);
  assert.ok(/쿠팡/.test(r.message) && /239,000원/.test(r.message));
  const req = env.fetches[env.fetches.length - 1];
  assert.strictEqual(req.body.model, 'claude-haiku-5-5');
  assert.ok(req.body.output_config.format.schema.properties.store.enum.includes('네이버 플리마켓'));
  assert.ok(!('temperature' in req.body));
  const files = Object.values(env.drive.files).filter(f => !f.trashed);
  assert.ok(files.some(f => /^draft_\d{8}_\d{6}_갤럭시 버즈3 프로\.png$/.test(f.name)), files.map(f => f.name).join());
  const c = ok(P('confirmDraft', { draftId: r.draftId }));
  assert.strictEqual(c.items.length, 2);
  const [a, b] = c.items;
  assert.strictEqual(a.proof, b.proof); assert.ok(a.proofCount === 1);
  assert.deepStrictEqual([a.kind, a.store, a.buyDate, a.warrantyEnd, a.orderNo, a.source], ['신품', '쿠팡', '2026-12-05', '2027-12-05', '31000123456789', 'AI']);
  assert.ok(/Galaxy Buds3 Pro/.test(a.keywords));
  assert.ok(!Object.values(env.drive.files).some(f => /^draft_/.test(f.name) && !f.trashed), '이름 정리 안 됨');
  const u = env.sheet('AI사용량'); assert.strictEqual(u.getLastRow(), 2);
  assert.ok(u.getRange(2, 7).getValue() > 0);
  assert.ok(!P('confirmDraft', { draftId: r.draftId }).ok, '같은 초안이 두 번 저장됨');
});

test('10. 중고 채팅 캡처 → 상대 아이디·장소 → 거래상대 탭 반영 / 취소하면 임시 파일 휴지통', () => {
  state.mode = 'chat';
  const r = ok(P('aiDraft', { images: [{ data: 'data:image/jpeg;base64,' + PNG, mime: 'image/jpg' }] }));
  assert.strictEqual(r.draft.counterparty_id, '라떼한잔');
  const g = ok(P('getDraft', { draftId: r.draftId }));
  assert.strictEqual(g.draft.items[0].name, '다이슨 에어랩 멀티 스타일러');
  const before = Object.values(env.drive.files).filter(f => !f.trashed).length;
  ok(P('cancelDraft', { draftId: r.draftId }));
  assert.strictEqual(Object.values(env.drive.files).filter(f => !f.trashed).length, before - 1);
  assert.ok(!P('confirmDraft', { draftId: r.draftId }).ok);
  const r2 = ok(P('aiDraft', { images: [{ data: PNG, mime: 'image/jpeg' }] }));
  const it = ok(P('confirmDraft', { draftId: r2.draftId })).items[0];
  assert.deepStrictEqual([it.sellerId, it.place, it.method, it.kind], ['라떼한잔', '선릉역 5번 출구', '직거래', '중고']);
  assert.ok(ok(P('bootstrap')).partners.some(p => p.partnerId === '라떼한잔' && p.bought === 1));
});

test('11. 판매 화면 캡처 → 판매 후보(보유 물건) 제시, 구매로 저장 막기', () => {
  state.mode = 'sale';
  const r = ok(P('aiDraft', { image: PNG }));
  assert.strictEqual(r.draft.direction, '판매');
  assert.strictEqual(r.saleCandidate.matches[0].name, '헬리녹스 체어원');
  assert.strictEqual(r.saleCandidate.soldPrice, 70000);
  const c = P('confirmDraft', { draftId: r.draftId });
  assert.ok(!c.ok && /판매 화면/.test(c.error));
  ok(P('cancelDraft', { draftId: r.draftId }));
});

test('12. 판매 기록(단축어 목록 고르기) → 손익 메시지·상태·구매자', () => {
  const h = ok(P('holding'));
  const line = h.lines.find(l => /^헬리녹스 체어원/.test(l));
  assert.ok(/ #it_[0-9a-f]{8}$/.test(line), line);
  const r = ok(P('sellItem', { pick: line, soldPrice: '7만', soldStore: '번개장터', soldCost: 3500, buyerId: '캠핑초보' }));
  assert.ok(/손익 -18,500원/.test(r.message), r.message);
  assert.strictEqual(r.item.status, '판매완료');
  assert.ok(ok(P('bootstrap')).partners.some(p => p.partnerId === '캠핑초보' && p.sold === 1));
  const u = ok(P('setStatus', { id: r.item.id, status: '보유중', clearSale: true })).item;
  assert.deepStrictEqual([u.status, u.soldPrice, u.profit], ['보유중', '', '']);
  assert.ok(!ok(P('bootstrap')).partners.some(p => p.partnerId === '캠핑초보'));
});

test('13. 되팔기 도우미: 규칙(무료) → AI(글쓰기 모델·연락처 안 보냄)', () => {
  const air = byName('에어팟 프로 2세대');
  const r = ok(P('resale', { id: air.id }));
  assert.ok(r.rule.low < r.rule.mid && r.rule.mid < r.rule.high);
  assert.strictEqual(r.rule.breakEven, 180000);
  assert.strictEqual(r.rule.similar[0].name, '에어팟 프로 1세대');
  const n0 = env.fetches.length;
  const a = ok(P('resale', { id: air.id, useAi: true, condition: 'A급 사용감 적음', components: '풀박스', platform: '당근', note: '배터리 92%' }));
  assert.strictEqual(env.fetches.length, n0 + 1);
  const req = env.fetches[n0];
  assert.strictEqual(req.body.model, 'claude-sonnet-5-5');
  const sent = JSON.stringify(req.body);
  assert.ok(/120,000원에 사서/.test(sent) && /배터리 92%/.test(sent));
  const sony = byName('소니 A7C 바디');
  ok(P('resale', { id: sony.id, useAi: true }));
  assert.ok(!/010-1234-5678/.test(JSON.stringify(env.fetches[env.fetches.length - 1].body)), '연락처가 AI로 감');
  assert.ok(a.ai.price_low <= a.ai.price_recommended && a.ai.price_recommended <= a.ai.price_high);
  assert.ok(a.ai.hashtags.every(h => !h.startsWith('#')));
});

test('14. 웹 시세 검색: 꺼짐 안내 → 켜면 도구 정의·출처·6시간 저장 → 되팔기 프롬프트에 포함', () => {
  const air = byName('헬리녹스 체어원');
  assert.ok(/꺼져 있습니다/.test(P('market', { id: air.id }).error));
  setSetting('웹 시세 검색', '켜기');
  const r = ok(P('market', { id: air.id }));
  const req = env.fetches[env.fetches.length - 1].body;
  assert.deepStrictEqual(req.tools[0], { type: 'web_search_20250305', name: 'web_search', max_uses: 2, user_location: { type: 'approximate', country: 'KR', timezone: 'Asia/Seoul' } });
  assert.ok(!req.output_config);
  assert.ok(/^중고 시세: 약 60,000~80,000원/.test(r.text), r.text);
  assert.strictEqual(r.sources.length, 2);
  assert.ok(r.costKrw > 26 && r.costKrw < 30, '비용 ' + r.costKrw);
  ok(P('resale', { id: air.id, useAi: true }));
  assert.ok(/웹 시세 메모\] 중고 시세: 약 60,000/.test(env.fetches[env.fetches.length - 1].body.messages[0].content[0].text));
});

test('15. 오류 처리: 401·529 재시도·크레딧 부족·길이 초과 재시도·거절', () => {
  state.mode = 'receipt';
  state.queue.push({ code: 401, body: { error: { type: 'authentication_error', message: 'invalid x-api-key' } } });
  assert.ok(/API 키가 맞지 않습니다/.test(P('aiDraft', { image: PNG }).error));
  state.queue.push({ code: 529, body: { error: { message: 'Overloaded' } } }, { code: 529, body: { error: { message: 'Overloaded' } } });
  const r = ok(P('aiDraft', { image: PNG })); ok(P('cancelDraft', { draftId: r.draftId }));
  state.queue.push({ code: 400, body: { error: { message: 'Your credit balance is too low to access the Anthropic API.' } } });
  assert.ok(/크레딧이 부족/.test(P('aiDraft', { image: PNG }).error));
  const n0 = env.fetches.length;
  state.queue.push({ code: 200, body: { stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"direction":"구' }], usage: { input_tokens: 2000, output_tokens: 1500 } } });
  const r2 = ok(P('aiDraft', { image: PNG })); ok(P('cancelDraft', { draftId: r2.draftId }));
  assert.strictEqual(env.fetches[n0 + 1].body.max_tokens, 3000);
  state.queue.push({ code: 200, body: { stop_reason: 'refusal', content: [], usage: { input_tokens: 100, output_tokens: 0 } } });
  assert.ok(/처리하지 않았습니다/.test(P('aiDraft', { image: PNG }).error));
});

test('16. 월 호출 한도', () => {
  const used = ok(P('bootstrap')).usage.calls;
  setSetting('AI 월 호출 한도', used);
  assert.ok(/한도\(\d+회\)를 다 썼습니다/.test(P('aiDraft', { text: 'x' }).error));
  setSetting('AI 월 호출 한도', 0);
  assert.ok(/0이라/.test(P('aiDraft', { text: 'x' }).error));
  setSetting('AI 월 호출 한도', 200);
});

test('17. 키워드에 없는 물건은 AI 분류(빠른 기록)', () => {
  const n0 = env.fetches.length;
  const it = ok(P('quickAdd', { name: '미니 제빙기', price: 79000 })).items[0];
  assert.strictEqual(env.fetches.length, n0 + 1);
  assert.deepStrictEqual([it.category, it.keywords], ['생활·주방', '제빙기, 아이스메이커']);
  ok(P('quickAdd', { name: '레고 스타워즈', price: 90000 }));
  assert.strictEqual(env.fetches.length, n0 + 1, '키워드로 정해지는데 AI를 부름');
});

test('18. 시트에 직접 넣은 줄: id·수식 자동, 열을 끼워 넣어도 동작', () => {
  const sh = env.sheet('물품');
  const r = sh.getLastRow() + 1;
  sh.setCell(r, col('물품', '물품명'), '직접 넣은 선풍기'); sh.setCell(r, col('물품', '구매가'), 30000); sh.setCell(r, col('물품', '구매일'), new Date(2026, 5, 1));
  const it = byName('직접 넣은 선풍기');
  assert.ok(/^it_/.test(it.id)); assert.strictEqual(it.status, '보유중');
  assert.ok(sh.getF(r, col('물품', '손익')));
  sh.insertColumnAt(12); sh.setCell(1, 12, '사진 메모');
  env.run('repairSheet()');
  const c = col('물품', '손익');
  assert.ok(/RC\[-5\]-N\(RC\[-4\]\)-N\(RC\[-18\]\)-N\(RC\[-17\]\)/.test(sh.getF(2, c)), sh.getF(2, c));
  const n = ok(P('saveItem', { item: { name: '열 추가 뒤 기록', price: 5000 } })).items[0];
  assert.strictEqual(byName('열 추가 뒤 기록').price, 5000);
  assert.strictEqual(byName('닌텐도 스위치 OLED').profit, -34000);
  ok(P('deleteItem', { id: n.id }));
});

test('19. 증빙 첨부·보기·삭제(공유 증빙은 남김)', () => {
  const air = byName('에어팟 프로 2세대');
  ok(P('attachProof', { id: air.id, data: PNG, mime: 'image/png' }));
  const g = ok(P('getProof', { id: air.id }));
  assert.strictEqual(g.data, PNG); assert.strictEqual(g.mime, 'image/png');
  const buds = byName('갤럭시 버즈3 프로'), cs = byName('버즈3 프로 실리콘 케이스');
  ok(P('deleteItem', { id: cs.id }));
  const fid = env.run('proofIds_')(buds.proof)[0];
  assert.strictEqual(env.drive.files[fid].trashed, false, '공유 증빙이 지워짐');
});

test('20. 대시보드 페이지: 접근 키 템플릿, 허용된 메타태그만', () => {
  const h = env.get({ k: KEY });
  assert.ok(h.getContent().includes('window.GAS_KEY = "' + KEY + '";'));
  assert.deepStrictEqual(h.metas.map(m => m[0]), ['viewport']);
  assert.strictEqual(h.xfo, 'ALLOWALL');
});

test('21. 휴대폰 연결 QR 창, AI 연결 시험, 임시 증빙 정리', () => {
  setSetting('GitHub Pages 주소', 'https://myid.github.io/georae-note/');
  env.run('showConnect()');
  const d = env.dialogs[env.dialogs.length - 1].html;
  assert.ok(d.includes('https://myid.github.io/georae-note/#u=' + encodeURIComponent(env.execUrl) + '&amp;k=' + KEY));
  const draft = env.run('testAi()');
  assert.strictEqual(draft.items[0].price, 180000);
  state.mode = 'chat';
  const r = ok(P('aiDraft', { image: PNG }));
  const f = Object.values(env.drive.files).find(x => /^draft_/.test(x.name) && !x.trashed);
  f.created = new Date(Date.now() - 2 * 864e5);
  assert.strictEqual(env.run('cleanupDrafts()'), 1);
  assert.ok(r.draftId);
});

test('22. 사용량 요약(이번 달 호출·원화)', () => {
  const u = ok(P('bootstrap')).usage;
  assert.ok(u.calls >= 10, 'calls ' + u.calls);
  assert.ok(u.krw > 0);
});

test('23. GET 요청에 JSON 본문(body) 붙여 보내기 (POST가 막힌 기기용)', () => {
  const g = JSON.parse(env.get({ action: 'lookup', k: KEY, body: JSON.stringify({ q: '에어팟' }) }).getContent());
  assert.ok(g.ok && g.matches.length === 2, JSON.stringify(g).slice(0, 200));
  const bad = JSON.parse(env.get({ action: 'lookup', k: KEY, body: '{oops' }).getContent());
  assert.ok(!bad.ok && /JSON/.test(bad.error));
  const nokey = JSON.parse(env.get({ action: 'bootstrap', k: 'x', body: JSON.stringify({ k: KEY }) }).getContent());
  assert.ok(!nokey.ok, 'body 안의 k로 접근 키를 바꿔치기하면 안 됨');
});

const pass = results.filter(r => r[0]).length;
console.log('\n결과: ' + pass + ' / ' + results.length + ' 통과');
process.exit(pass === results.length ? 0 : 1);
