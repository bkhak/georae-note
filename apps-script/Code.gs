/**
 * 거래수첩 — 중고·신품 구매 이력 관리
 * Google Apps Script 서버 (구글 시트에 붙은 스크립트) · v1.1 · 2026-12-10
 *
 * 구성
 *   구글 시트      데이터 (탭 6개: 물품 · 거래상대 · 카테고리 · 구매처 · 설정 · AI사용량)
 *   Code.gs        웹 앱 API (대시보드 google.script.run, GitHub Pages·단축어 doPost/doGet)
 *   Dashboard.html 화면 (Apps Script 주소 …/exec?k=접근키 로 열기)
 *   구글 드라이브  영수증·거래 캡처 보관 폴더
 *   Claude API     캡처·영수증 읽기, 분류, 되팔기 도우미, (선택) 웹 시세 검색
 *
 * 처음 설치: 시트 메뉴 › 거래수첩 › 처음 설정 → 배포 › 새 배포 › 웹 앱(실행: 나 / 액세스: 모든 사용자)
 */

const APP_NAME = '거래수첩';
const APP_VERSION = '1.1';
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2026-10-21';     // temperature 등은 보내지 않음(이 버전에서 제거됨)
const PRICES = {                             // USD / 100만 토큰 (2026-12 공식 가격표)
  'claude-haiku-5-5': [0.10, 0.50],
  'claude-sonnet-5-5': [2, 10],
  'claude-opus-5-5': [4, 20]
};
const SEARCH_PRICE_USD = 0.01;               // 웹 검색 1회 ($10 / 1,000회)
const MAX_UPLOAD_B64 = 8 * 1024 * 1024;      // 이미지·PDF 한 개 최대 (base64 글자 수)

const SH = { items: '물품', partners: '거래상대', cats: '카테고리', stores: '구매처', settings: '설정', usage: 'AI사용량' };

/** 물품 탭 열: [키, 머리글]. 머리글 이름으로 찾으므로 열 순서를 바꿔도 동작합니다. */
const ITEM_FIELDS = [
  ['id', 'id'], ['status', '상태'], ['name', '물품명'], ['brand', '브랜드'], ['model', '모델'],
  ['category', '카테고리'], ['kind', '구분'], ['store', '구매처'], ['price', '구매가'], ['extraCost', '부대비용'],
  ['buyDate', '구매일'], ['method', '거래방식'], ['sellerId', '상대 아이디'], ['sellerContact', '상대 연락처'],
  ['place', '거래장소'], ['orderNo', '주문번호'], ['proof', '영수증·증빙'], ['warrantyEnd', '보증만료'],
  ['soldDate', '판매일'], ['soldStore', '판매처'], ['soldPrice', '판매가'], ['soldCost', '판매비용'],
  ['buyerId', '구매자 아이디'], ['buyerContact', '구매자 연락처'],
  ['holdDays', '보유일수'], ['profit', '손익'], ['monthlyCost', '월 사용비용'],
  ['memo', '메모'], ['keywords', '검색어'], ['source', '입력방식'], ['createdAt', '등록시각'], ['updatedAt', '수정시각']
];
const FORMULA_FIELDS = ['holdDays', 'profit', 'monthlyCost'];
const DATE_FIELDS = ['buyDate', 'warrantyEnd', 'soldDate'];
const TEXT_FIELDS = ['sellerId', 'sellerContact', 'buyerId', 'buyerContact', 'orderNo'];
const EDITABLE = ['status', 'name', 'brand', 'model', 'category', 'kind', 'store', 'price', 'extraCost', 'buyDate',
  'method', 'sellerId', 'sellerContact', 'place', 'orderNo', 'warrantyEnd', 'soldDate', 'soldStore', 'soldPrice',
  'soldCost', 'buyerId', 'buyerContact', 'memo', 'keywords', 'source'];
const STATUSES = ['보유중', '판매중', '판매완료', '처분'];
const KINDS = ['신품', '중고'];
const METHODS = ['직거래', '택배', '안전결제', '편의점택배'];
const RATINGS = ['좋음', '보통', '주의'];
const PARTNER_HEADERS = ['플랫폼', '아이디', '연락처', '산 횟수', '판 횟수', '마지막 거래일', '평가', '메모'];

/** 카테고리: 이름, 연 감가율(%·참고값), 키워드. 시트에서 고치면 바로 반영됩니다. */
const DEFAULT_CATS = [
  ['휴대폰·태블릿', 25, '아이폰,iphone,갤럭시,galaxy,아이패드,ipad,갤럭시탭,폴드,플립,휴대폰,스마트폰'],
  ['컴퓨터·주변기기', 30, '맥북,macbook,노트북,모니터,키보드,마우스,맥미니,아이맥,그래픽카드,ssd,공유기,프린터,데스크탑'],
  ['음향기기', 25, '에어팟,airpods,갤럭시버즈,버즈,헤드폰,이어폰,스피커,앰프,턴테이블,사운드바'],
  ['카메라·렌즈', 15, '카메라,렌즈,미러리스,dslr,캐논,니콘,후지필름,소니a,고프로,gopro,삼각대,짐벌'],
  ['디지털·가전', 30, '냉장고,세탁기,건조기,청소기,다이슨,에어컨,tv,티비,공기청정기,전자레인지,제습기,가습기,선풍기,로봇청소기,애플워치,갤럭시워치,스마트워치,스탠바이미'],
  ['게임·취미', 20, '닌텐도,스위치,플스,ps5,플레이스테이션,xbox,엑스박스,레고,lego,피규어,보드게임,드론'],
  ['생활·주방', 35, '커피머신,네스프레소,밥솥,프라이팬,냄비,에어프라이어,믹서기,정수기,식기,텀블러'],
  ['가구·인테리어', 30, '의자,책상,소파,침대,매트리스,조명,수납장,선반,커튼,러그,행거'],
  ['유아동', 40, '유모차,카시트,아기,유아,아동,장난감,범보,바운서,아기띠,키즈'],
  ['의류', 50, '패딩,코트,자켓,재킷,셔츠,바지,니트,원피스,티셔츠,후드'],
  ['패션잡화', 25, '가방,지갑,시계,신발,운동화,모자,벨트,선글라스'],
  ['명품', 10, '샤넬,루이비통,에르메스,구찌,프라다,롤렉스,오메가,디올'],
  ['스포츠·레저', 25, '골프,테니스,요가,덤벨,러닝머신,헬스,스노보드,수영'],
  ['캠핑', 20, '텐트,캠핑,버너,랜턴,타프,캠핑의자,헬리녹스,쿨러,침낭'],
  ['자전거·킥보드', 20, '자전거,킥보드,브롬톤,전기자전거,로드바이크'],
  ['도서·음반', 50, '책,도서,전집,앨범,lp,음반,만화'],
  ['자동차용품', 30, '블랙박스,타이어,카시트커버,하이패스,차량용'],
  ['반려동물', 40, '강아지,고양이,캣타워,켄넬,펫'],
  ['기타', 30, '']
];
/** 구매처: 이름, 유형(신품·중고·둘다), 판매 수수료(%·직접 입력) */
const DEFAULT_STORES = [
  ['쿠팡', '신품', ''], ['네이버쇼핑', '신품', ''], ['11번가', '신품', ''], ['G마켓·옥션', '신품', ''],
  ['SSG·이마트', '신품', ''], ['공식몰', '신품', ''], ['오프라인 매장', '신품', ''], ['해외직구', '신품', ''],
  ['당근', '중고', ''], ['중고나라', '중고', ''], ['번개장터', '중고', ''], ['네이버 플리마켓', '중고', ''],
  ['지인·기타 중고', '중고', ''], ['기타', '둘다', '']
];
const DEFAULT_SETTINGS = [
  ['AI 사용', '끄기', '켜기로 바꾸면 Claude API 기능(캡처·영수증 읽기, 분류, 되팔기 도우미)을 씁니다'],
  ['AI 모델', 'claude-haiku-5-5', '캡처·영수증 읽기, 말로 기록, 카테고리 분류'],
  ['AI 글쓰기 모델', 'claude-sonnet-5-5', '되팔기 도우미(가격 제안·판매글). 아끼려면 claude-haiku-5-5'],
  ['AI 월 호출 한도', 200, '모든 AI 기능 합산. 0이면 AI를 쓰지 않습니다'],
  ['웹 시세 검색', '끄기', '켜면 되팔기 도우미에 [웹 시세 참고] 버튼이 생깁니다(검색 1회 약 13원 추가)'],
  ['시세 검색 최대 횟수', 2, '버튼 한 번에 웹 검색을 최대 몇 번 할지'],
  ['환율(원/달러)', 1330, 'AI 비용 표시용'],
  ['영수증 폴더 ID', '', '처음 설정이 드라이브에 폴더를 만들고 채웁니다'],
  ['GitHub Pages 주소', '', '예: https://아이디.github.io/georae-note/'],
  ['정리 후보 기준(일)', 365, '보유중이고 이만큼 지난 물건을 통계 탭 정리 후보로 보여 줍니다']
];

/* ───────────────────────── 메뉴·설치 ───────────────────────── */

function onOpen() {
  SpreadsheetApp.getUi().createMenu(APP_NAME)
    .addItem('처음 설정 (setup)', 'setup')
    .addItem('예시 데이터 넣기', 'seedSample')
    .addSeparator()
    .addItem('휴대폰·웹앱 연결 (QR)', 'showConnect')
    .addItem('AI 연결 시험', 'testAi')
    .addItem('수식·서식 다시 적용', 'repairSheet')
    .addItem('임시 증빙 파일 정리', 'cleanupDrafts')
    .addSeparator()
    .addItem('접근 키 새로 만들기', 'resetAccessKey')
    .addToUi();
}

/** 처음 한 번 실행: 탭·기본값·접근 키·영수증 폴더·서식을 만듭니다. 다시 실행해도 데이터는 그대로입니다. */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  try { ss.setSpreadsheetTimeZone('Asia/Seoul'); } catch (e) { /* 권한·환경에 따라 무시 */ }
  ensureSchema_(true);
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('ACCESS_KEY')) props.setProperty('ACCESS_KEY', newKey_());
  receiptFolder_();
  repairSheet();
  const msg = '처음 설정을 마쳤습니다.\n접근 키: ' + props.getProperty('ACCESS_KEY') +
    '\n다음: 배포 › 새 배포 › 웹 앱(실행: 나 / 액세스: 모든 사용자)';
  Logger.log(msg);
  toast_('처음 설정을 마쳤습니다. 이제 웹 앱으로 배포하세요.');
  return msg;
}

/** 물품 탭의 계산 열(보유일수·손익·월 사용비용) 수식과 서식, 입력 목록을 다시 적용합니다. */
function repairSheet() {
  ensureSchema_(false);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SH.items);
  const m = headerMap_(sh);
  const rows = Math.max(sh.getMaxRows() - 1, 1);
  FORMULA_FIELDS.forEach(function (k) {
    if (m[k] === undefined) return;
    const f = formulaFor_(m, k);
    const n = Math.max(sh.getLastRow() - 1, 0);
    if (n > 0) sh.getRange(2, m[k] + 1, n, 1).setFormulasR1C1(repeat_([f], n));
    sh.getRange(2, m[k] + 1, rows, 1).setBackground('#eef2f1').setFontColor('#4b5b59');
  });
  const fmt = function (key, f) { if (m[key] !== undefined) sh.getRange(2, m[key] + 1, rows, 1).setNumberFormat(f); };
  DATE_FIELDS.forEach(function (k) { fmt(k, 'yyyy-mm-dd'); });
  ['price', 'extraCost', 'soldPrice', 'soldCost', 'monthlyCost'].forEach(function (k) { fmt(k, '#,##0'); });
  fmt('profit', '+#,##0;[Red]-#,##0;0');
  fmt('holdDays', '0');
  TEXT_FIELDS.forEach(function (k) { fmt(k, '@'); });
  ['createdAt', 'updatedAt'].forEach(function (k) { fmt(k, 'yyyy-mm-dd hh:mm'); });

  const list = function (key, values) {
    if (m[key] === undefined) return;
    const rule = SpreadsheetApp.newDataValidation().requireValueInList(values, true).setAllowInvalid(true).build();
    sh.getRange(2, m[key] + 1, rows, 1).setDataValidation(rule);
  };
  list('status', STATUSES); list('kind', KINDS); list('method', METHODS);
  const fromTab = function (key, tab) {
    if (m[key] === undefined) return;
    const src = ss.getSheetByName(tab).getRange(2, 1, 200, 1);
    const rule = SpreadsheetApp.newDataValidation().requireValueInRange(src, true).setAllowInvalid(true).build();
    sh.getRange(2, m[key] + 1, rows, 1).setDataValidation(rule);
  };
  fromTab('category', SH.cats); fromTab('store', SH.stores); fromTab('soldStore', SH.stores);
  sh.setFrozenRows(1);
  try { sh.setFrozenColumns(3); } catch (e) { /* 병합 셀이 있으면 실패할 수 있음 */ }
  const widths = { name: 200, proof: 160, memo: 220, keywords: 200, id: 90 };
  Object.keys(widths).forEach(function (k) { if (m[k] !== undefined) sh.setColumnWidth(m[k] + 1, widths[k]); });
  toast_('수식·서식을 다시 적용했습니다.');
}

function resetAccessKey() {
  const key = newKey_();
  PropertiesService.getScriptProperties().setProperty('ACCESS_KEY', key);
  const msg = '새 접근 키: ' + key + '\n휴대폰 웹앱·단축어에 새 키를 다시 넣어야 합니다(메뉴 › 휴대폰·웹앱 연결).';
  Logger.log(msg); alert_(msg);
  return key;
}

/** 휴대폰·웹앱 연결: GitHub Pages 주소(+웹 앱 주소·접근 키)와 대시보드 주소를 QR로 보여 줍니다. */
function showConnect() {
  const key = PropertiesService.getScriptProperties().getProperty('ACCESS_KEY') || '';
  let exec = '';
  try { exec = ScriptApp.getService().getUrl() || ''; } catch (e) { exec = ''; }
  const pages = String(settings_()['GitHub Pages 주소'] || '').trim();
  const dash = exec ? exec + '?k=' + key : '';
  const app = pages && exec ? pages.replace(/#.*$/, '') + '#u=' + encodeURIComponent(exec) + '&k=' + key : '';
  const esc = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'); };
  const html = '<div style="font:14px/1.5 sans-serif;color:#1d2b2a">' +
    (exec ? '' : '<p style="color:#b42318"><b>아직 웹 앱으로 배포하지 않았습니다.</b> 배포 › 새 배포 › 웹 앱을 먼저 하세요.</p>') +
    '<p><b>1. 홈 화면 앱 (GitHub Pages)</b><br>휴대폰 카메라로 찍고 Safari에서 공유 › 홈 화면에 추가</p>' +
    (app ? '<div id="q1"></div><p style="word-break:break-all;font-size:12px"><a target="_blank" href="' + esc(app) + '">' + esc(app) + '</a></p>'
      : '<p style="color:#b42318">설정 탭의 \'GitHub Pages 주소\'를 먼저 넣으세요.</p>') +
    '<p><b>2. 대시보드 (Apps Script 주소)</b></p>' +
    (dash ? '<div id="q2"></div><p style="word-break:break-all;font-size:12px"><a target="_blank" href="' + esc(dash) + '">' + esc(dash) + '</a></p>' : '') +
    '<p><b>3. 단축어에 넣을 값</b><br>웹 앱 주소: <code style="word-break:break-all">' + esc(exec || '(배포 후 표시)') +
    '</code><br>접근 키: <code>' + esc(key) + '</code></p></div>' +
    '<script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"></script><script>' +
    (app ? 'new QRCode(document.getElementById("q1"),{text:' + JSON.stringify(app) + ',width:180,height:180});' : '') +
    (dash ? 'new QRCode(document.getElementById("q2"),{text:' + JSON.stringify(dash) + ',width:150,height:150});' : '') +
    '</script>';
  SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutput(html).setWidth(440).setHeight(640), '휴대폰·웹앱 연결');
}

/** AI 연결 시험: 문장 하나를 읽혀 봅니다(약 0.3원). */
function testAi() {
  const r = aiExtract_([], '어제 당근에서 에어팟 프로 2세대 18만원에 샀어. 판매자 닉네임은 사과농장, 역삼역에서 직거래');
  const msg = 'AI 연결 성공 (' + r.model + ', 약 ' + r.costKrw + '원)\n' + JSON.stringify(r.draft, null, 1);
  Logger.log(msg); alert_(msg.slice(0, 1500));
  return r.draft;
}

/** 확인하지 않고 남은 임시 증빙(이름이 draft_로 시작, 하루 지난 것)을 휴지통으로 옮깁니다. */
function cleanupDrafts() {
  const folder = receiptFolder_();
  const it = folder.getFiles();
  const limit = Date.now() - 24 * 3600 * 1000;
  let n = 0;
  while (it.hasNext()) {
    const f = it.next();
    if (/^draft_/.test(f.getName()) && f.getDateCreated().getTime() < limit) { f.setTrashed(true); n++; }
  }
  toast_('임시 증빙 ' + n + '개를 휴지통으로 옮겼습니다.');
  return n;
}

/** 예시 데이터 10건 (물품 탭이 비어 있을 때만) */
function seedSample() {
  ensureSchema_(false);
  if (readItems_().length) { alert_('물품 탭에 이미 기록이 있어 예시를 넣지 않았습니다.'); return 0; }
  const S = [
    { name: '에어팟 프로 2세대', brand: 'Apple', model: 'AirPods Pro 2세대', category: '음향기기', kind: '중고', store: '당근', price: 180000, buyDate: '2025-03-02', method: '직거래', sellerId: '사과농장', place: '역삼역 3번 출구', keywords: '에어팟 프로 2, AirPods Pro 2, 에어팟프로2', memo: '케이스 기스 조금' },
    { name: '다이슨 V12 무선청소기', brand: 'Dyson', model: 'V12 Detect Slim', category: '디지털·가전', kind: '신품', store: '쿠팡', price: 799000, buyDate: '2025-11-20', orderNo: '2025112012345678', warrantyEnd: '2027-11-20', keywords: '다이슨 V12, Dyson V12, 다이슨청소기' },
    { name: '닌텐도 스위치 OLED', brand: 'Nintendo', model: 'Switch OLED', category: '게임·취미', kind: '중고', store: '번개장터', price: 280000, buyDate: '2024-08-10', method: '안전결제', sellerId: 'game_lover', status: '판매완료', soldDate: '2025-10-05', soldStore: '번개장터', soldPrice: 250000, soldCost: 4000, buyerId: '민트초코', keywords: '스위치 OLED, Switch OLED, 닌텐도스위치' },
    { name: '소니 A7C 바디', brand: 'Sony', model: 'A7C', category: '카메라·렌즈', kind: '중고', store: '중고나라', price: 1250000, buyDate: '2024-04-18', method: '택배', sellerId: '카메라아저씨', sellerContact: '010-1234-5678', status: '판매중', keywords: '소니 a7c, Sony A7C, 소니a7c' },
    { name: '아이패드 에어 5세대 64GB', brand: 'Apple', model: 'iPad Air 5세대', category: '휴대폰·태블릿', kind: '신품', store: '공식몰', price: 929000, buyDate: '2023-06-01', warrantyEnd: '2024-06-01', status: '판매완료', soldDate: '2025-07-12', soldStore: '당근', soldPrice: 520000, buyerId: '봄날', keywords: '아이패드 에어 5, iPad Air 5, 아이패드에어5' },
    { name: '스토케 엑스플로리 유모차', brand: 'Stokke', model: 'Xplory X', category: '유아동', kind: '중고', store: '당근', price: 450000, buyDate: '2023-02-14', method: '직거래', sellerId: '하늘맘', status: '판매완료', soldDate: '2025-05-20', soldStore: '당근', soldPrice: 380000, buyerId: '새봄이네', keywords: '스토케 유모차, Stokke Xplory' },
    { name: '로지텍 MX Keys 키보드', brand: 'Logitech', model: 'MX Keys S', category: '컴퓨터·주변기기', kind: '신품', store: '네이버쇼핑', price: 139000, buyDate: '2026-11-28', orderNo: '2026112899001', warrantyEnd: '2027-11-28', keywords: 'MX Keys, 로지텍 키보드, mxkeys' },
    { name: '헬리녹스 체어원', brand: 'Helinox', model: 'Chair One', category: '캠핑', kind: '중고', store: '네이버 플리마켓', price: 85000, buyDate: '2026-09-03', method: '택배', sellerId: 'camp_day', keywords: '헬리녹스 체어원, Helinox Chair One' },
    { name: '에어팟 프로 1세대', brand: 'Apple', model: 'AirPods Pro 1세대', category: '음향기기', kind: '중고', store: '당근', price: 120000, buyDate: '2022-05-01', method: '직거래', sellerId: '귤농장', status: '판매완료', soldDate: '2023-04-10', soldStore: '당근', soldPrice: 95000, buyerId: '사과농장', keywords: '에어팟 프로 1, AirPods Pro 1, 에어팟프로' },
    { name: 'LG 스탠바이미', brand: 'LG', model: '27ART10', category: '디지털·가전', kind: '신품', store: '오프라인 매장', price: 1090000, buyDate: '2024-12-24', warrantyEnd: '2025-12-24', keywords: '스탠바이미, StanbyME, LG 스탠바이미' }
  ];
  S.forEach(function (x) { x.source = '예시'; });
  act_saveItem({ items: S });
  toast_('예시 10건을 넣었습니다.');
  return S.length;
}

/* ───────────────────────── 웹 앱 입구 ───────────────────────── */

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.action) {
    // POST가 막힌 기기용: 작은 요청은 GET ?action=…&k=…&body={JSON} 으로도 받습니다(v1.1).
    let q = p;
    if (p.body) {
      try { q = Object.assign({}, JSON.parse(p.body), { k: p.k, action: p.action, format: p.format }); }
      catch (err) { return json_({ ok: false, error: '요청 형식(JSON)이 올바르지 않습니다.' }); }
    }
    const out = route_(q.k, q.action, q);
    if (p.format === 'text') {
      return ContentService.createTextOutput(out.ok ? (out.text || out.message || '') : ('오류: ' + out.error));
    }
    return json_(out);
  }
  if (!validKey_(p.k)) {
    return HtmlService.createHtmlOutput('<div style="font:16px sans-serif;padding:32px"><h2>' + APP_NAME +
      '</h2><p>접근 키가 필요합니다. 시트 메뉴 › ' + APP_NAME + ' › 휴대폰·웹앱 연결의 주소로 여세요.</p></div>')
      .setTitle(APP_NAME).addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }
  const t = HtmlService.createTemplateFromFile('Dashboard');
  t.key = String(p.k);
  return t.evaluate().setTitle(APP_NAME)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function doPost(e) {
  let body;
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (err) { return json_({ ok: false, error: '요청 형식(JSON)이 올바르지 않습니다.' }); }
  return json_(route_(body.k, body.action, body));
}

/** 대시보드(google.script.run)에서 부르는 입구 */
function api(k, action, payload) {
  return route_(k, action, payload || {});
}

const ACTIONS = {
  bootstrap: act_bootstrap, saveItem: act_saveItem, sellItem: act_sellItem, setStatus: act_setStatus,
  deleteItem: act_deleteItem, attachProof: act_attachProof, getProof: act_getProof, lookup: act_lookup,
  holding: act_holding, quickAdd: act_quickAdd, aiDraft: act_aiDraft, confirmDraft: act_confirmDraft,
  cancelDraft: act_cancelDraft, getDraft: act_getDraft, resale: act_resale, market: act_market,
  savePartner: act_savePartner, ping: act_ping
};

function route_(k, action, p) {
  try {
    if (!validKey_(k)) return { ok: false, error: '접근 키가 맞지 않습니다. 메뉴 › 휴대폰·웹앱 연결에서 다시 연결하세요.' };
    const fn = ACTIONS[action];
    if (!fn) return { ok: false, error: '알 수 없는 요청: ' + action };
    ensureSchema_(false);
    const out = fn(p || {}) || {};
    out.ok = true;
    return out;
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/* ───────────────────────── 요청 처리 ───────────────────────── */

function act_ping() { return { version: APP_VERSION, message: APP_NAME + ' 연결됨 (v' + APP_VERSION + ')' }; }

function act_bootstrap() {
  const s = settings_();
  return {
    items: readItems_().map(publicItem_), cats: readCats_(), stores: readStores_(), partners: readPartners_(),
    settings: publicSettings_(s), usage: usageSummary_(s), version: APP_VERSION, today: todayStr_()
  };
}

/** 저장: {item} 하나(수정은 id 포함) 또는 {items:[…]} 여러 개. draftId·proof(새 증빙)를 함께 보낼 수 있습니다. */
function act_saveItem(p) {
  return withLock_(function () {
    const list = p.items || (p.item ? [p.item] : []);
    if (!list.length) throw new Error('저장할 물품이 없습니다.');
    let proofUrl = '';
    if (p.draftId) {
      const d = getDraft_(p.draftId);
      if (d && d.proofUrls && d.proofUrls.length) proofUrl = finalizeProofs_(d.proofUrls, list[0].name);
      removeDraft_(p.draftId);
    }
    if (p.proof && p.proof.data) proofUrl = saveProof_(p.proof, list[0].name || '증빙').url;
    const cats = readCats_();
    const existing = readItems_();
    const ids = [];
    list.forEach(function (src) {
      const isNew = !src.id;
      let it;
      if (isNew) it = {};
      else {
        it = existing.filter(function (x) { return x.id === src.id; })[0];
        if (!it) throw new Error('물품을 찾지 못했습니다: ' + src.id);
      }
      assignFields_(it, src);
      if (proofUrl && (isNew || !it.proof)) it.proof = proofUrl;
      if (!it.name) throw new Error('물품명을 넣어 주세요.');
      if (!it.category) it.category = ruleCategory_(it, cats) || '기타';
      if (!it.kind) it.kind = '중고';
      if (!it.buyDate) it.buyDate = todayStr_();
      if (src.warrantyMonths && !it.warrantyEnd) it.warrantyEnd = addMonths_(it.buyDate, toNum_(src.warrantyMonths, 0));
      if (it.soldPrice !== '' && it.soldPrice !== undefined && !it.status) it.status = '판매완료';
      if (!it.status) it.status = '보유중';
      if (!it.source) it.source = '앱';
      const now = nowStr_();
      if (isNew) { it.id = newId_(); it.createdAt = now; }
      it.updatedAt = now;
      writeItem_(it, isNew);
      ids.push(it.id);
    });
    refreshPartners_();
    const saved = readItems_().filter(function (x) { return ids.indexOf(x.id) >= 0; }).map(publicItem_);
    const one = saved[0];
    const message = saved.length === 1
      ? '기록함: ' + one.name + ' · ' + fmt_(one.price) + '원 (' + one.kind + ', ' + (one.store || '구매처 없음') + ', ' + one.buyDate + ')'
      : saved.length + '개 기록함: ' + saved.map(function (x) { return x.name; }).join(', ');
    return { items: saved, message: message };
  });
}

/** 판매 처리: {id 또는 pick, soldPrice, soldDate, soldStore, soldCost, buyerId, buyerContact} */
function act_sellItem(p) {
  return withLock_(function () {
    const id = p.id || pickId_(p.pick);
    const it = readItems_().filter(function (x) { return x.id === id; })[0];
    if (!it) throw new Error('물품을 찾지 못했습니다.');
    const price = toNum_(p.soldPrice, '');
    if (price === '') throw new Error('판매가를 넣어 주세요.');
    assignFields_(it, {
      soldPrice: price, soldDate: p.soldDate || todayStr_(), soldStore: p.soldStore || '', soldCost: toNum_(p.soldCost, 0),
      buyerId: p.buyerId || '', buyerContact: p.buyerContact || '', status: '판매완료'
    });
    if (p.memo) it.memo = [it.memo, String(p.memo)].filter(String).join(' / ');
    it.updatedAt = nowStr_();
    writeItem_(it, false);
    refreshPartners_();
    const x = publicItem_(readItems_().filter(function (y) { return y.id === id; })[0]);
    const sign = x.profit >= 0 ? '+' : '-';
    return {
      item: x,
      message: x.name + ' 판매 기록 · ' + fmt_(x.soldPrice) + '원 · 손익 ' + sign + fmt_(Math.abs(x.profit)) +
        '원 (샀던 값 ' + fmt_(x.price) + '원, 보유 ' + x.holdDays + '일)'
    };
  });
}

function act_setStatus(p) {
  return withLock_(function () {
    if (STATUSES.indexOf(p.status) < 0) throw new Error('상태는 ' + STATUSES.join('·') + ' 중 하나입니다.');
    const it = findItem_(p.id);
    it.status = p.status;
    if (p.status !== '판매완료' && p.clearSale) {
      ['soldDate', 'soldStore', 'soldPrice', 'buyerId', 'buyerContact'].forEach(function (k) { it[k] = ''; });
      it.soldCost = '';
    }
    it.updatedAt = nowStr_();
    writeItem_(it, false);
    if (p.clearSale) refreshPartners_();
    return { item: publicItem_(findItem_(p.id)), message: it.name + ' → ' + p.status };
  });
}

function act_deleteItem(p) {
  return withLock_(function () {
    const items = readItems_();
    const it = items.filter(function (x) { return x.id === p.id; })[0];
    if (!it) throw new Error('물품을 찾지 못했습니다.');
    const sh = sheet_(SH.items);
    sh.deleteRow(it._row);
    if (it.proof) {
      const shared = items.some(function (x) { return x.id !== it.id && x.proof === it.proof; });
      if (!shared) proofIds_(it.proof).forEach(function (fid) { try { DriveApp.getFileById(fid).setTrashed(true); } catch (e) { } });
    }
    refreshPartners_();
    return { id: it.id, message: it.name + ' 삭제함' };
  });
}

function act_attachProof(p) {
  return withLock_(function () {
    const it = findItem_(p.id);
    const f = saveProof_(p, it.name);
    it.proof = it.proof && p.append ? it.proof + '\n' + f.url : f.url;
    it.updatedAt = nowStr_();
    writeItem_(it, false);
    return { item: publicItem_(findItem_(p.id)), message: '증빙을 첨부했습니다.' };
  });
}

/** 증빙 보기: 이미지는 base64로, PDF 등은 드라이브 주소로 돌려줍니다. */
function act_getProof(p) {
  const it = findItem_(p.id);
  const ids = proofIds_(it.proof);
  const i = Math.min(toNum_(p.index, 0), Math.max(ids.length - 1, 0));
  if (!ids.length) throw new Error('첨부된 증빙이 없습니다.');
  const file = DriveApp.getFileById(ids[i]);
  const mime = file.getMimeType();
  const out = { count: ids.length, index: i, name: file.getName(), mime: mime, url: file.getUrl() };
  if (/^image\//.test(mime) && file.getSize() < 5 * 1024 * 1024) out.data = Utilities.base64Encode(file.getBlob().getBytes());
  return out;
}

/** 샀던 값 찾기: {q}. 단축어는 GET ?action=lookup&q=…&format=text 로 글자만 받을 수 있습니다. */
function act_lookup(p) {
  const q = String(p.q || '').trim();
  if (!q) throw new Error('찾을 물건 이름을 넣어 주세요.');
  const items = readItems_();
  const cats = readCats_();
  const matches = searchItems_(items, q).slice(0, 8).map(function (it) {
    const x = publicItem_(it);
    if (it.status !== '판매완료') x.estimate = resaleRule_(it, cats, items);
    return x;
  });
  const text = lookupText_(q, matches);
  return { query: q, matches: matches, text: text, message: text };
}

/** 단축어 '판매 기록'용 목록: 보유중·판매중 물건 */
function act_holding() {
  const list = readItems_().filter(function (x) { return x.status === '보유중' || x.status === '판매중'; })
    .sort(function (a, b) { return (a.status === '판매중' ? 0 : 1) - (b.status === '판매중' ? 0 : 1) || (b.buyDate > a.buyDate ? 1 : -1); });
  const lines = list.map(function (x) { return x.name + ' (' + fmt_(x.price) + '원' + (x.status === '판매중' ? ', 판매중' : '') + ') #' + x.id; });
  return { lines: lines, count: lines.length, message: lines.length ? lines.length + '개' : '보유 중인 물건이 없습니다.' };
}

/** 단축어 '빠른 기록': AI 없이 질문 몇 개로 저장. 카테고리는 키워드 규칙 → (AI 켜짐이면) AI 순서로 정합니다. */
function act_quickAdd(p) {
  const it = {
    name: p.name, price: p.price, store: p.store, kind: p.kind, buyDate: p.date || p.buyDate,
    sellerId: p.sellerId, sellerContact: p.sellerContact, place: p.place, memo: p.memo, source: '단축어'
  };
  if (!String(it.name || '').trim()) throw new Error('물품명이 비어 있습니다.');
  const cats = readCats_();
  if (!ruleCategory_(it, cats)) {
    const s = settings_();
    if (aiOn_(s)) {
      try {
        const c = aiClassify_(it, cats, s);
        it.category = c.category; it.brand = c.brand; it.model = c.model; it.keywords = c.keywords;
      } catch (e) { it.memo = [it.memo, 'AI 분류 실패: ' + e.message].filter(String).join(' / '); }
    }
  }
  return act_saveItem({ item: it, proof: p.image ? { data: p.image, mime: p.mime || 'image/jpeg' } : null });
}

/** AI로 읽기: {images:[{data,mime}]} 또는 {image, mime} 또는 {text}. 저장 전 초안(draft)을 돌려줍니다. */
function act_aiDraft(p) {
  const imgs = (p.images || []).slice(0, 3);
  if (p.image) imgs.push({ data: p.image, mime: p.mime || 'image/jpeg' });
  imgs.forEach(function (x) { x.data = String(x.data || '').replace(/^data:[^,]+,/, '').replace(/\s/g, ''); });
  const text = String(p.text || '').trim();
  if (!imgs.length && !text) throw new Error('사진이나 문장을 보내 주세요.');
  const r = aiExtract_(imgs, text);
  const d = r.draft;
  const base = (d.items[0] && d.items[0].name) || '기록';
  const proofUrls = imgs.map(function (x, i) { return saveProof_(x, base + (imgs.length > 1 ? '_' + (i + 1) : ''), true).url; });
  const draftId = newId_();
  CacheService.getScriptCache().put('draft_' + draftId, JSON.stringify({ draft: d, proofUrls: proofUrls }), 21600);
  const out = { draftId: draftId, draft: d, costKrw: r.costKrw, message: draftText_(d) };
  if (d.direction === '판매') {
    const q = (d.items[0] && (d.items[0].model || d.items[0].name)) || '';
    out.saleCandidate = {
      soldPrice: d.items.reduce(function (s, x) { return s + x.price; }, 0), soldDate: d.date, soldStore: d.store,
      buyerId: d.counterparty_id,
      matches: searchItems_(readItems_().filter(function (x) { return x.status !== '판매완료'; }), q).slice(0, 3)
        .map(function (x) { return { id: x.id, name: x.name, price: x.price, buyDate: x.buyDate }; })
    };
    out.message = '판매 화면으로 보여요. ' + draftText_(d) + '\n앱에서 판매 처리하거나 \'판매 기록\' 단축어를 쓰세요.';
  }
  return out;
}

/** 초안 확정 (단축어 '저장' 버튼) */
function act_confirmDraft(p) {
  const d = getDraft_(p.draftId);
  if (!d) throw new Error('초안이 만료되었습니다(6시간). 다시 읽혀 주세요.');
  if (d.draft.direction === '판매' && !p.force) throw new Error('판매 화면이라 구매로 저장하지 않았습니다. 판매 처리로 기록하세요.');
  return act_saveItem({ items: draftToItems_(d.draft), draftId: p.draftId });
}

/** 단축어 '앱에서 고치기' → 웹앱이 초안을 불러와 기록 화면에 채웁니다. */
function act_getDraft(p) {
  const d = getDraft_(p.draftId);
  if (!d) throw new Error('초안이 만료되었습니다(6시간). 다시 읽혀 주세요.');
  return { draftId: p.draftId, draft: d.draft, proofCount: (d.proofUrls || []).length };
}

function act_cancelDraft(p) {
  const d = getDraft_(p.draftId);
  if (d && d.proofUrls) d.proofUrls.forEach(function (u) { proofIds_(u).forEach(function (fid) { try { DriveApp.getFileById(fid).setTrashed(true); } catch (e) { } }); });
  removeDraft_(p.draftId);
  return { message: '취소했습니다.' };
}

/** 되팔기 도우미: 규칙 계산(무료) + (useAi) 가격 제안·판매글 */
function act_resale(p) {
  const items = readItems_();
  const it = items.filter(function (x) { return x.id === p.id; })[0];
  if (!it) throw new Error('물품을 찾지 못했습니다.');
  const cats = readCats_();
  const rule = resaleRule_(it, cats, items);
  const out = { item: publicItem_(it), rule: rule };
  const market = CacheService.getScriptCache().get('market_' + it.id);
  if (market) out.market = JSON.parse(market);
  if (p.useAi) {
    const s = settings_();
    const model = String(s['AI 글쓰기 모델'] || s['AI 모델'] || 'claude-sonnet-5-5').trim();
    const r = claude_('되팔기 도우미', {
      model: model, system: RESALE_SYSTEM, maxTokens: 2000, schema: RESALE_SCHEMA,
      content: [{ type: 'text', text: resalePrompt_(it, rule, p, out.market) }]
    }, s);
    out.ai = cleanResale_(r.data, rule);
    out.costKrw = r.costKrw;
    out.message = '추천 ' + fmt_(out.ai.price_recommended) + '원 (' + fmt_(out.ai.price_low) + '~' + fmt_(out.ai.price_high) + '원)';
  } else {
    out.message = '참고 ' + fmt_(rule.low) + '~' + fmt_(rule.high) + '원 · 본전 ' + fmt_(rule.breakEven) + '원';
  }
  return out;
}

/** (선택) 웹 시세 검색 — 설정 '웹 시세 검색'이 켜기일 때만. 결과는 6시간 저장되어 되팔기 도우미가 참고합니다. */
function act_market(p) {
  const s = settings_();
  if (!/^(켜기|on|true|사용|예)$/i.test(String(s['웹 시세 검색']).trim())) throw new Error('설정 탭의 \'웹 시세 검색\'이 꺼져 있습니다.');
  const it = findItem_(p.id);
  const query = [it.brand, it.model || it.name].filter(String).join(' ');
  const r = claude_('웹 시세 검색', {
    model: String(s['AI 모델'] || 'claude-haiku-5-5').trim(), maxTokens: 1200,
    tools: [{
      type: 'web_search_20250305', name: 'web_search', max_uses: Math.max(1, Math.min(5, toNum_(s['시세 검색 최대 횟수'], 2))),
      user_location: { type: 'approximate', country: 'KR', timezone: 'Asia/Seoul' }
    }],
    content: [{ type: 'text', text: MARKET_PROMPT.replace('{q}', query) }]
  }, s);
  const out = { query: query, text: r.text, sources: r.sources.slice(0, 5), costKrw: r.costKrw, at: nowStr_() };
  CacheService.getScriptCache().put('market_' + it.id, JSON.stringify(out), 21600);
  out.message = r.text;
  return out;
}

function act_savePartner(p) {
  return withLock_(function () {
    const sh = sheet_(SH.partners);
    const last = sh.getLastRow();
    const rows = last > 1 ? sh.getRange(2, 1, last - 1, PARTNER_HEADERS.length).getValues() : [];
    const i = rows.findIndex(function (r) { return String(r[0]) === String(p.platform || '') && String(r[1]) === String(p.partnerId || ''); });
    if (i < 0) throw new Error('거래상대를 찾지 못했습니다.');
    if (p.rating !== undefined && p.rating !== '' && RATINGS.indexOf(p.rating) < 0) throw new Error('평가는 ' + RATINGS.join('·') + ' 중 하나입니다.');
    const r = rows[i];
    if (p.contact !== undefined) r[2] = safeText_(p.contact);
    if (p.rating !== undefined) r[6] = p.rating;
    if (p.memo !== undefined) r[7] = safeText_(p.memo);
    sh.getRange(i + 2, 1, 1, PARTNER_HEADERS.length).setValues([r]);
    return { partners: readPartners_(), message: '저장했습니다.' };
  });
}

/* ───────────────────────── Claude API ───────────────────────── */

const EXTRACT_SYSTEM = [
  '너는 \'거래수첩\'의 기록 도우미다. 사용자가 보낸 이미지(영수증, 쇼핑몰 주문 상세 캡처, 중고거래 앱의 채팅·거래 완료 화면)나 문장에서 사용자의 거래 정보를 뽑아 JSON으로 답한다.',
  '오늘은 {today}(한국 시간)이다.',
  '규칙:',
  '- 화면에 보이거나 문장에 있는 값만 쓴다. 보이지 않으면 문자열은 "", 숫자는 0. 짐작으로 채우지 않는다(특히 가격·날짜·아이디).',
  '- 날짜는 YYYY-MM-DD. 연도가 없으면 오늘 이전의 가장 가까운 날짜. \'어제\', \'지난주 토요일\'은 오늘 기준으로 바꾼다.',
  '- 금액은 원 단위 정수. \'18만\'은 180000, \'1.2만\'은 12000. 할인·쿠폰·포인트를 뺀 실제 결제 금액을 쓴다.',
  '- 한 주문에 상품이 여러 개면 items에 하나씩 넣고 price는 그 상품에 낸 금액(수량 포함). 상품별 금액을 알 수 없으면 총액을 첫 상품에 넣고 note에 적는다.',
  '- 배송비는 shipping_fee에 한 번만 쓴다. 무료배송이면 0.',
  '- 중고거래 화면에서 counterparty_id는 \'나\'가 아닌 상대의 닉네임·아이디다. 전화번호는 화면·문장에 그대로 있을 때만 counterparty_contact에 쓴다.',
  '- 사용자가 판 거래(판매 완료 화면, 사용자가 판매자인 채팅, \'팔았어\')면 direction을 "판매", 산 거래면 "구매".',
  '- 쇼핑몰 주문·매장 영수증은 kind "신품", 당근·중고나라·번개장터·플리마켓 같은 개인 간 거래는 "중고".',
  '- store는 주어진 목록에서 고른다. 목록에 없으면 "기타"로 하고 store_other에 이름을 쓴다. category도 목록에서 가장 맞는 것을 고른다.',
  '- name은 알아보기 쉬운 짧은 상품명(색상·옵션은 빼되 용량·세대는 남김), model은 모델명·세대, brand는 제조사.',
  '- search_keywords에는 나중에 검색할 한글·영문 별칭과 붙여 쓴 형태를 3~6개 넣는다(예: "에어팟 프로 2", "AirPods Pro 2", "에어팟프로2").',
  '- warranty_months는 보증기간이 적혀 있을 때만, 아니면 0. confidence는 0~1(흐리거나 잘린 이미지면 낮게).',
  '- note에는 사용자가 확인해야 할 점을 한 줄로(없으면 "").'
].join('\n');

const RESALE_SYSTEM = [
  '너는 한국 중고거래 판매를 돕는 도우미다. 사용자가 예전에 산 물건을 다시 팔려고 한다.',
  '주어진 구매 기록, 규칙 계산값, 사용자의 과거 판매 기록, 상태 설명, (있으면) 웹 시세 메모만 근거로 판매 가격과 판매글을 만든다.',
  '- 가격은 원 단위 정수로, 천 원·만 원 단위로 끊는다. price_low ≤ price_recommended ≤ price_high. quick_sale_price는 빨리 팔 때 가격(보통 price_low 이하).',
  '- 현재 시세를 모르면 reasoning에 \'실제 시세 확인 필요\'라고 적는다. 모르는 시세를 지어내지 않는다. reasoning은 2~3문장.',
  '- title은 40자 이내(브랜드·모델·핵심 상태). body는 5~10줄: 구매 시기와 구매처(신품이면 정품, 영수증이 있으면 언급), 사용 기간, 상태, 구성품, 남은 보증(있을 때), 거래 방식, 가격 조정 여부. 과장하지 않고 사실만.',
  '- 전화번호, 계좌번호, 외부 메신저 아이디, 링크는 넣지 않는다.',
  '- 말투: 당근은 동네 이웃에게 말하듯 편하게, 번개장터·중고나라·네이버 플리마켓은 정보 위주로 깔끔하게.',
  '- hashtags는 3~6개(# 없이 단어만). checklist는 거래 전에 판매자가 챙길 것 3~5개(초기화·계정 로그아웃, 구성품 확인, 사진 등 물건에 맞게).'
].join('\n');

const RESALE_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['price_recommended', 'price_low', 'price_high', 'quick_sale_price', 'reasoning', 'title', 'body', 'hashtags', 'checklist'],
  properties: {
    price_recommended: { type: 'integer' }, price_low: { type: 'integer' }, price_high: { type: 'integer' },
    quick_sale_price: { type: 'integer' }, reasoning: { type: 'string' }, title: { type: 'string' }, body: { type: 'string' },
    hashtags: { type: 'array', items: { type: 'string' } }, checklist: { type: 'array', items: { type: 'string' } }
  }
};

const MARKET_PROMPT = [
  '\'{q}\'의 한국 중고 시세를 찾아줘. 번개장터·중고나라·당근 같은 중고거래 사이트의 최근 매물·거래 가격과,',
  '신품 현재 최저가(다나와·네이버쇼핑 등)를 찾아 아래 형식으로 5줄 이내 한국어로 답해.',
  '중고 시세: 약 ○○~○○원 (근거 n건)',
  '신품 현재가: 약 ○○원',
  '참고: 한 줄 (상태·구성품에 따른 차이 등)',
  '찾지 못한 값은 \'확인 못 함\'이라고 쓰고, 가격을 지어내지 마.'
].join('\n');

function extractSchema_(cats, stores) {
  const str = { type: 'string' };
  return {
    type: 'object', additionalProperties: false,
    required: ['direction', 'kind', 'store', 'store_other', 'date', 'order_no', 'counterparty_id', 'counterparty_contact',
      'place', 'method', 'shipping_fee', 'warranty_months', 'items', 'confidence', 'note'],
    properties: {
      direction: { type: 'string', enum: ['구매', '판매', '알수없음'] },
      kind: { type: 'string', enum: ['신품', '중고', '알수없음'] },
      store: { type: 'string', enum: stores.map(function (s) { return s.name; }).filter(function (n) { return n !== '기타'; }).concat(['기타']) },
      store_other: str, date: { type: 'string', description: 'YYYY-MM-DD 또는 빈 문자열' }, order_no: str,
      counterparty_id: str, counterparty_contact: str, place: str,
      method: { type: 'string', enum: METHODS.concat(['해당없음']) },
      shipping_fee: { type: 'integer' }, warranty_months: { type: 'integer' },
      items: {
        type: 'array', items: {
          type: 'object', additionalProperties: false,
          required: ['name', 'brand', 'model', 'category', 'price', 'qty', 'search_keywords'],
          properties: {
            name: str, brand: str, model: str,
            category: { type: 'string', enum: cats.map(function (c) { return c.name; }) },
            price: { type: 'integer', description: '이 상품에 실제로 낸 금액(원, 수량 포함)' },
            qty: { type: 'integer' }, search_keywords: { type: 'array', items: str }
          }
        }
      },
      confidence: { type: 'number' }, note: str
    }
  };
}

/** 이미지·문장 → 초안 */
function aiExtract_(imgs, text) {
  const s = settings_();
  const cats = readCats_(), stores = readStores_();
  const content = imgs.map(function (x) {
    if (x.data.length > MAX_UPLOAD_B64) throw new Error('파일이 너무 큽니다(최대 약 6MB). 단축어의 이미지 크기 조절을 확인하세요.');
    const mime = normMime_(x.mime);
    if (mime === 'application/pdf') return { type: 'document', source: { type: 'base64', media_type: mime, data: x.data } };
    return { type: 'image', source: { type: 'base64', media_type: mime, data: x.data } };
  });
  content.push({
    type: 'text', text: '구매처 목록: ' + stores.map(function (x) { return x.name; }).join(', ') +
      '\n카테고리 목록: ' + cats.map(function (x) { return x.name; }).join(', ') +
      (text ? '\n사용자 문장: ' + text : '\n위 이미지에서 거래 정보를 뽑아 줘.')
  });
  const model = String(s['AI 모델'] || 'claude-haiku-5-5').trim();
  const r = claude_(imgs.length ? '캡처·영수증 읽기' : '말로 기록', {
    model: model, system: EXTRACT_SYSTEM.replace('{today}', todayStr_()), content: content,
    schema: extractSchema_(cats, stores), maxTokens: 1500
  }, s);
  return { draft: cleanDraft_(r.data, cats, stores), costKrw: r.costKrw, model: model };
}

function aiClassify_(it, cats, s) {
  const r = claude_('분류', {
    model: String(s['AI 모델'] || 'claude-haiku-5-5').trim(), maxTokens: 400,
    system: '중고·신품 물건 이름을 보고 카테고리를 목록에서 고르고, 브랜드·모델과 검색 별칭(한글·영문·붙여 쓴 형태 3~6개)을 알려 줘. 모르면 빈 문자열.',
    content: [{ type: 'text', text: '물건: ' + it.name + '\n카테고리 목록: ' + cats.map(function (c) { return c.name; }).join(', ') }],
    schema: {
      type: 'object', additionalProperties: false, required: ['category', 'brand', 'model', 'search_keywords'],
      properties: {
        category: { type: 'string', enum: cats.map(function (c) { return c.name; }) }, brand: { type: 'string' },
        model: { type: 'string' }, search_keywords: { type: 'array', items: { type: 'string' } }
      }
    }
  }, s);
  const names = cats.map(function (c) { return c.name; });
  return {
    category: names.indexOf(r.data.category) >= 0 ? r.data.category : '기타',
    brand: clip_(r.data.brand, 60), model: clip_(r.data.model, 80),
    keywords: (r.data.search_keywords || []).slice(0, 6).map(function (k) { return clip_(k, 40); }).join(', ')
  };
}

/**
 * Claude API 호출. schema가 있으면 output_config.format으로 JSON 형식을 강제합니다.
 * 반환: {data | text, sources, costKrw}
 */
function claude_(feature, o, s) {
  s = s || settings_();
  if (!aiOn_(s)) throw new Error('AI가 꺼져 있습니다. 설정 탭 \'AI 사용\'을 켜기로 바꾸세요.');
  const key = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
  if (!key) throw new Error('API 키가 없습니다. 프로젝트 설정 › 스크립트 속성에 ANTHROPIC_API_KEY를 넣으세요.');
  checkQuota_(s);
  let maxTokens = o.maxTokens || 1024;
  for (let attempt = 0; attempt < 3; attempt++) {
    const body = { model: o.model, max_tokens: maxTokens, messages: [{ role: 'user', content: o.content }] };
    if (o.system) body.system = o.system;
    if (o.schema) body.output_config = { format: { type: 'json_schema', schema: o.schema } };
    if (o.tools) body.tools = o.tools;
    const res = UrlFetchApp.fetch(ANTHROPIC_URL, {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION }, payload: JSON.stringify(body)
    });
    const code = res.getResponseCode();
    let j = {};
    try { j = JSON.parse(res.getContentText()); } catch (e) { j = {}; }
    if (code !== 200) {
      const msg = (j.error && j.error.message) || '';
      if ((code === 429 || code >= 500) && attempt < 2) { Utilities.sleep(1500 * (attempt + 1)); continue; }
      logUsage_(feature, o.model, {}, 0, '오류 ' + code);
      if (code === 401) throw new Error('API 키가 맞지 않습니다(401). 스크립트 속성 ANTHROPIC_API_KEY를 확인하세요.');
      if (/credit balance/i.test(msg)) throw new Error('API 크레딧이 부족합니다. platform.claude.com에서 충전하세요.');
      if (/web search.*(not enabled|disabled)/i.test(msg)) throw new Error('조직 설정에서 웹 검색이 꺼져 있습니다(Claude Console).');
      if (code === 429) throw new Error('요청이 많아 잠시 막혔습니다(429). 1분 뒤 다시 하세요.');
      if (code >= 500) throw new Error('Claude 서버가 바쁩니다(' + code + '). 잠시 뒤 다시 하세요.');
      throw new Error('Claude API 오류(' + code + '): ' + msg.slice(0, 200));
    }
    const u = j.usage || {};
    const searches = (u.server_tool_use && u.server_tool_use.web_search_requests) || 0;
    const usd = costUsd_(o.model, u, searches);
    const krw = Math.round(usd * toNum_(s['환율(원/달러)'], 1330) * 10) / 10;
    if (j.stop_reason === 'max_tokens' && o.schema && attempt < 1) {
      logUsage_(feature, o.model, u, searches, '길이 초과 재시도', usd);
      maxTokens *= 2; continue;
    }
    if (j.stop_reason === 'refusal') { logUsage_(feature, o.model, u, searches, '거절', usd); throw new Error('AI가 이 요청을 처리하지 않았습니다.'); }
    const blocks = j.content || [];
    if (o.schema) {
      const t = blocks.filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('');
      let data;
      try { data = JSON.parse(t); } catch (e) { logUsage_(feature, o.model, u, searches, 'JSON 오류', usd); throw new Error('AI 응답을 읽지 못했습니다. 다시 시도하세요.'); }
      logUsage_(feature, o.model, u, searches, '성공', usd);
      return { data: data, costKrw: krw };
    }
    // 검색 결과 뒤의 글만 답으로 씁니다.
    let lastTool = -1;
    blocks.forEach(function (b, i) { if (b.type === 'web_search_tool_result') lastTool = i; });
    const tail = blocks.slice(lastTool + 1).filter(function (b) { return b.type === 'text'; });
    const seen = {}; const sources = [];
    tail.forEach(function (b) {
      (b.citations || []).forEach(function (c) { if (c.url && !seen[c.url]) { seen[c.url] = 1; sources.push({ title: c.title || c.url, url: c.url }); } });
    });
    if (!sources.length) blocks.filter(function (b) { return b.type === 'web_search_tool_result' && Array.isArray(b.content); })
      .forEach(function (b) { b.content.slice(0, 3).forEach(function (r) { if (r.url && !seen[r.url]) { seen[r.url] = 1; sources.push({ title: r.title || r.url, url: r.url }); } }); });
    logUsage_(feature, o.model, u, searches, '성공', usd);
    return { text: tail.map(function (b) { return b.text; }).join('').trim() || '결과를 찾지 못했습니다.', sources: sources, costKrw: krw };
  }
  throw new Error('Claude API 응답을 받지 못했습니다.');
}

function costUsd_(model, u, searches) {
  const p = PRICES[model] || PRICES['claude-sonnet-5-5'];
  const input = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
  return (input * p[0] + (u.output_tokens || 0) * p[1]) / 1e6 + searches * SEARCH_PRICE_USD;
}

function checkQuota_(s) {
  const limit = toNum_(s['AI 월 호출 한도'], 200);
  if (limit <= 0) throw new Error('AI 월 호출 한도가 0이라 AI를 쓰지 않습니다.');
  const used = usageSummary_(s).calls;
  if (used >= limit) throw new Error('이번 달 AI 호출 한도(' + limit + '회)를 다 썼습니다. 설정 탭에서 늘릴 수 있어요.');
}

function logUsage_(feature, model, u, searches, result, usd) {
  try {
    const input = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
    sheet_(SH.usage).appendRow([new Date(), feature, model, input, u.output_tokens || 0, searches || 0,
      Math.round((usd || 0) * 1e6) / 1e6, result]);
  } catch (e) { /* 기록 실패는 무시 */ }
}

function usageSummary_(s) {
  const sh = sheet_(SH.usage);
  const last = sh.getLastRow();
  const ym = todayStr_().slice(0, 7);
  let calls = 0, usd = 0;
  if (last > 1) sh.getRange(2, 1, last - 1, 7).getValues().forEach(function (r) {
    if (dateStr_(r[0]).slice(0, 7) === ym) { calls++; usd += toNum_(r[6], 0); }
  });
  const rate = toNum_(s['환율(원/달러)'], 1330);
  return { month: ym, calls: calls, limit: toNum_(s['AI 월 호출 한도'], 200), usd: Math.round(usd * 1e4) / 1e4, krw: Math.round(usd * rate) };
}

function cleanDraft_(d, cats, stores) {
  const catNames = cats.map(function (c) { return c.name; });
  const storeNames = stores.map(function (x) { return x.name; });
  const items = (d.items || []).slice(0, 10).map(function (x) {
    return {
      name: clip_(x.name, 80), brand: clip_(x.brand, 60), model: clip_(x.model, 80),
      category: catNames.indexOf(x.category) >= 0 ? x.category : '기타',
      price: Math.max(0, Math.round(toNum_(x.price, 0))), qty: Math.max(1, Math.round(toNum_(x.qty, 1))),
      search_keywords: (x.search_keywords || []).slice(0, 6).map(function (k) { return clip_(k, 40); })
    };
  }).filter(function (x) { return x.name; });
  if (!items.length) items.push({ name: '', brand: '', model: '', category: '기타', price: 0, qty: 1, search_keywords: [] });
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(d.date || '')) && d.date <= todayStr_() ? d.date : '';
  return {
    direction: ['구매', '판매'].indexOf(d.direction) >= 0 ? d.direction : '구매',
    kind: KINDS.indexOf(d.kind) >= 0 ? d.kind : '',
    store: storeNames.indexOf(d.store) >= 0 ? d.store : '기타', store_other: clip_(d.store_other, 40),
    date: date, order_no: clip_(d.order_no, 60), counterparty_id: clip_(d.counterparty_id, 60),
    counterparty_contact: clip_(d.counterparty_contact, 40), place: clip_(d.place, 80),
    method: METHODS.indexOf(d.method) >= 0 ? d.method : '',
    shipping_fee: Math.max(0, Math.round(toNum_(d.shipping_fee, 0))), warranty_months: Math.max(0, Math.min(120, Math.round(toNum_(d.warranty_months, 0)))),
    items: items, confidence: Math.max(0, Math.min(1, toNum_(d.confidence, 0.5))), note: clip_(d.note, 200)
  };
}

function draftToItems_(d) {
  const store = d.store === '기타' && d.store_other ? d.store_other : d.store;
  const date = d.date || todayStr_();
  return d.items.map(function (x, i) {
    return {
      name: x.name, brand: x.brand, model: x.model, category: x.category, price: x.price,
      extraCost: i === 0 ? d.shipping_fee : 0, kind: d.kind, store: store, buyDate: date, method: d.method,
      sellerId: d.counterparty_id, sellerContact: d.counterparty_contact, place: d.place, orderNo: d.order_no,
      warrantyMonths: d.warranty_months, keywords: x.search_keywords.join(', '),
      memo: [x.qty > 1 ? '수량 ' + x.qty : '', d.confidence < 0.6 ? 'AI 확신도 낮음 · 확인' : ''].filter(String).join(' / '),
      source: 'AI'
    };
  });
}

function draftText_(d) {
  const lines = d.items.map(function (x) { return '· ' + (x.name || '(이름 없음)') + ' ' + fmt_(x.price) + '원'; });
  const head = [d.kind || '구분?', d.store === '기타' ? (d.store_other || '기타') : d.store, d.date || '날짜?'].join(' · ');
  return head + '\n' + lines.join('\n') + (d.counterparty_id ? '\n상대: ' + d.counterparty_id : '') +
    (d.shipping_fee ? '\n배송비 ' + fmt_(d.shipping_fee) + '원' : '') + (d.note ? '\n확인: ' + d.note : '');
}

function cleanResale_(a, rule) {
  const n = function (v) { return Math.max(0, roundPrice_(toNum_(v, 0))); };
  let low = n(a.price_low), high = n(a.price_high), rec = n(a.price_recommended);
  if (!rec) rec = rule.mid;
  if (!low || low > rec) low = Math.min(rec, rule.low || rec);
  if (!high || high < rec) high = Math.max(rec, rule.high || rec);
  let quick = n(a.quick_sale_price) || low;
  if (quick > rec) quick = low;
  return {
    price_recommended: rec, price_low: low, price_high: high, quick_sale_price: quick,
    reasoning: clip_(a.reasoning, 400), title: clip_(a.title, 60), body: clip_(a.body, 1500),
    hashtags: (a.hashtags || []).slice(0, 6).map(function (h) { return clip_(String(h).replace(/^#/, ''), 20); }),
    checklist: (a.checklist || []).slice(0, 5).map(function (c) { return clip_(c, 80); })
  };
}

function resalePrompt_(it, rule, p, market) {
  const lines = [];
  lines.push('[물건] ' + it.name + (it.brand ? ' / 브랜드 ' + it.brand : '') + (it.model ? ' / 모델 ' + it.model : '') + ' / 카테고리 ' + it.category);
  lines.push('[구매] ' + it.buyDate + ' ' + (it.store || '') + '에서 ' + it.kind + '으로 ' + fmt_(it.price) + '원' +
    (it.extraCost ? ' (부대비용 ' + fmt_(it.extraCost) + '원)' : '') + ', 보유 ' + rule.days + '일');
  lines.push('[보증] ' + (it.warrantyEnd ? it.warrantyEnd + '까지' + (it.warrantyLeft > 0 ? ' (남은 ' + it.warrantyLeft + '일)' : ' (끝남)') : '정보 없음'));
  lines.push('[영수증·증빙] ' + (it.proof ? '있음' : '없음'));
  lines.push('[규칙 계산] 카테고리 연 ' + rule.rate + '% 감가 → 약 ' + fmt_(rule.mid) + '원 (범위 ' + fmt_(rule.low) + '~' + fmt_(rule.high) + '원), 본전 ' + fmt_(rule.breakEven) + '원');
  lines.push('[내 과거 판매] ' + (rule.similar.length ? rule.similar.map(function (x) {
    return x.name + ': ' + x.buyDate + ' ' + fmt_(x.price) + '원에 사서 ' + x.soldDate + ' ' + fmt_(x.soldPrice) + '원에 판매(보유 ' + x.holdDays + '일)';
  }).join(' | ') : '없음'));
  lines.push('[상태] ' + clip_(p.condition || '설명 없음', 40) + ' / [구성품] ' + clip_(p.components || '설명 없음', 40));
  lines.push('[추가 설명] ' + clip_(p.note || '없음', 300));
  lines.push('[판매할 곳] ' + clip_(p.platform || '당근', 20));
  lines.push('[웹 시세 메모] ' + (market && market.text ? market.text : '없음'));
  return lines.join('\n');
}

/* ───────────────────────── 계산 ───────────────────────── */

/** 규칙 기반 되팔기 참고값: 구매가 × (1 − 연 감가율)^보유연수, ±범위, 본전, 내 과거 판매 */
function resaleRule_(it, cats, items) {
  const cat = cats.filter(function (c) { return c.name === it.category; })[0];
  const rate = cat ? cat.rate : 30;
  const days = it.buyDate ? Math.max(0, daysBetween_(it.buyDate, todayStr_())) : 0;
  const est = it.price * Math.pow(1 - Math.min(rate, 95) / 100, days / 365);
  const similar = searchItems_(items.filter(function (x) { return x.id !== it.id && x.soldPrice !== ''; }), it.model || it.name)
    .slice(0, 5).map(function (x) { return { id: x.id, name: x.name, price: x.price, buyDate: x.buyDate, soldPrice: x.soldPrice, soldDate: x.soldDate, holdDays: x.holdDays }; });
  return {
    rate: rate, days: days, mid: roundPrice_(est), low: roundPrice_(est * 0.9), high: roundPrice_(est * 1.05),
    breakEven: it.price + it.extraCost, similar: similar,
    basis: '구매가 ' + fmt_(it.price) + '원, 연 ' + rate + '% 감가, 보유 ' + days + '일'
  };
}

function roundPrice_(v) {
  v = Number(v) || 0;
  if (v <= 0) return 0;
  const unit = v < 10000 ? 500 : v < 100000 ? 1000 : v < 1000000 ? 5000 : 10000;
  return Math.round(v / unit) * unit;
}

function searchItems_(items, q) {
  const toks = String(q || '').split(/\s+/).map(norm_).filter(String);
  const nq = norm_(q);
  if (!toks.length) return [];
  const need = Math.max(1, Math.ceil(toks.length * 0.5));
  return items.map(function (it) {
    const hay = norm_([it.name, it.brand, it.model, it.keywords, it.category].join(' '));
    let hit = 0;
    toks.forEach(function (t) { if (hay.indexOf(t) >= 0) hit++; });
    return { it: it, hit: hit, score: hit * 2 + (nq && hay.indexOf(nq) >= 0 ? 3 : 0) };
  }).filter(function (x) { return x.hit >= need; })
    .sort(function (a, b) { return b.score - a.score || (b.it.buyDate > a.it.buyDate ? 1 : b.it.buyDate < a.it.buyDate ? -1 : 0); })
    .map(function (x) { return x.it; });
}

function lookupText_(q, ms) {
  if (!ms.length) return '\'' + q + '\' 기록이 없습니다.';
  return '\'' + q + '\' ' + ms.length + '건\n' + ms.map(function (x, i) {
    let s = (i + 1) + ') ' + x.name + ' · ' + x.kind + ' · ' + (x.store || '-') + '\n   ' + x.buyDate + ' 샀던 값 ' + fmt_(x.price) + '원' +
      (x.extraCost ? ' (+' + fmt_(x.extraCost) + ')' : '') + ' · ' + x.status;
    if (x.status === '판매완료') s += '\n   ' + x.soldDate + ' ' + fmt_(x.soldPrice) + '원에 판매 · 손익 ' + (x.profit >= 0 ? '+' : '-') + fmt_(Math.abs(x.profit)) + '원';
    else {
      s += ' · 보유 ' + x.holdDays + '일';
      if (x.estimate) s += '\n   되팔기 참고 ' + fmt_(x.estimate.low) + '~' + fmt_(x.estimate.high) + '원 · 본전 ' + fmt_(x.estimate.breakEven) + '원';
    }
    if (x.sellerId) s += '\n   산 상대: ' + x.sellerId;
    return s;
  }).join('\n');
}

function ruleCategory_(it, cats) {
  const hay = norm_([it.name, it.brand, it.model].join(' '));
  let best = '', len = 0;
  cats.forEach(function (c) {
    c.keywords.forEach(function (k) { const n = norm_(k); if (n && hay.indexOf(n) >= 0 && n.length > len) { best = c.name; len = n.length; } });
  });
  return best;
}

/* ───────────────────────── 시트 읽기·쓰기 ───────────────────────── */

function sheet_(name) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) throw new Error('\'' + name + '\' 탭이 없습니다. 메뉴 › 처음 설정을 실행하세요.');
  return sh;
}

function ensureSchema_(force) {
  const props = PropertiesService.getScriptProperties();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!force && props.getProperty('SCHEMA') === APP_VERSION && ss.getSheetByName(SH.items)) return;
  withHeader_(ss, SH.items, ITEM_FIELDS.map(function (f) { return f[1]; }));
  const cats = withHeader_(ss, SH.cats, ['이름', '연 감가율(%)', '키워드(쉼표로 구분)']);
  if (cats.getLastRow() < 2) cats.getRange(2, 1, DEFAULT_CATS.length, 3).setValues(DEFAULT_CATS);
  const st = withHeader_(ss, SH.stores, ['이름', '유형', '판매 수수료(%)', '메모']);
  if (st.getLastRow() < 2) st.getRange(2, 1, DEFAULT_STORES.length, 4).setValues(DEFAULT_STORES.map(function (r) { return [r[0], r[1], r[2], '']; }));
  const pt = withHeader_(ss, SH.partners, PARTNER_HEADERS);
  pt.getRange(2, 3, Math.max(pt.getMaxRows() - 1, 1), 1).setNumberFormat('@');
  const set = withHeader_(ss, SH.settings, ['항목', '값', '설명']);
  const have = set.getLastRow() > 1 ? set.getRange(2, 1, set.getLastRow() - 1, 1).getValues().map(function (r) { return String(r[0]).trim(); }) : [];
  const add = DEFAULT_SETTINGS.filter(function (r) { return have.indexOf(r[0]) < 0; });
  if (add.length) set.getRange(set.getLastRow() + 1, 1, add.length, 3).setValues(add);
  withHeader_(ss, SH.usage, ['시각', '기능', '모델', '입력 토큰', '출력 토큰', '웹 검색', '비용(USD)', '결과']);
  props.setProperty('SCHEMA', APP_VERSION);
}

function withHeader_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  const lastCol = sh.getLastColumn();
  const cur = lastCol ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (v) { return String(v).trim(); }) : [];
  if (!cur.filter(String).length) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers])
      .setFontWeight('bold').setBackground('#1f3b3a').setFontColor('#ffffff');
    sh.setFrozenRows(1);
    return sh;
  }
  const missing = headers.filter(function (h) { return cur.indexOf(h) < 0; });
  if (missing.length) sh.getRange(1, cur.length + 1, 1, missing.length).setValues([missing])
    .setFontWeight('bold').setBackground('#1f3b3a').setFontColor('#ffffff');
  return sh;
}

function headerMap_(sh) {
  const lastCol = sh.getLastColumn();
  const h = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (v) { return String(v).trim(); });
  const m = { _width: lastCol };
  ITEM_FIELDS.forEach(function (f) { const i = h.indexOf(f[1]); if (i >= 0) m[f[0]] = i; });
  return m;
}

function readItems_() {
  const sh = sheet_(SH.items);
  const last = sh.getLastRow();
  if (last < 2) return [];
  const m = headerMap_(sh);
  const vals = sh.getRange(2, 1, last - 1, m._width).getValues();
  const out = [], fix = [];
  vals.forEach(function (r, i) {
    const it = { _row: i + 2 };
    ITEM_FIELDS.forEach(function (f) { if (m[f[0]] !== undefined) it[f[0]] = r[m[f[0]]]; });
    if (!String(it.name || '').trim()) return;
    normalizeItem_(it);
    if (!it.id) { it.id = newId_(); fix.push(it._row); sh.getRange(it._row, m.id + 1).setValue(it.id); }
    out.push(it);
  });
  // 시트에 직접 넣은 줄: id를 붙이고 계산 열 수식을 채웁니다.
  fix.forEach(function (row) { applyFormulas_(sh, m, row); });
  return out;
}

function normalizeItem_(it) {
  DATE_FIELDS.forEach(function (k) { it[k] = dateStr_(it[k]); });
  ['createdAt', 'updatedAt'].forEach(function (k) { it[k] = dateStr_(it[k], true); });
  it.price = toNum_(it.price, 0);
  it.extraCost = toNum_(it.extraCost, 0);
  it.soldPrice = toNum_(it.soldPrice, '');
  it.soldCost = toNum_(it.soldCost, 0);
  ['id', 'status', 'name', 'brand', 'model', 'category', 'kind', 'store', 'method', 'sellerId', 'sellerContact', 'place',
    'orderNo', 'proof', 'soldStore', 'buyerId', 'buyerContact', 'memo', 'keywords', 'source']
    .forEach(function (k) { it[k] = it[k] === undefined || it[k] === null ? '' : String(it[k]).trim(); });
  if (!it.status) it.status = it.soldPrice !== '' ? '판매완료' : '보유중';
  const today = todayStr_();
  it.holdDays = it.buyDate ? Math.max(0, daysBetween_(it.buyDate, it.soldDate || today)) : '';
  it.profit = it.soldPrice !== '' ? it.soldPrice - it.soldCost - it.price - it.extraCost : '';
  it.monthlyCost = it.profit !== '' ? Math.round(-it.profit / Math.max(1, (it.holdDays || 0) / 30.4)) : '';
  it.warrantyLeft = it.warrantyEnd ? daysBetween_(today, it.warrantyEnd) : '';
}

function publicItem_(it) {
  const o = {};
  Object.keys(it).forEach(function (k) { if (k !== '_row') o[k] = it[k]; });
  o.proofCount = proofIds_(it.proof).length;
  return o;
}

function findItem_(id) {
  const it = readItems_().filter(function (x) { return x.id === id; })[0];
  if (!it) throw new Error('물품을 찾지 못했습니다.');
  return it;
}

function assignFields_(it, src) {
  EDITABLE.forEach(function (k) {
    if (src[k] === undefined || src[k] === null) return;
    let v = src[k];
    if (['price', 'extraCost', 'soldCost'].indexOf(k) >= 0) v = toNum_(v, 0);
    else if (k === 'soldPrice') v = toNum_(v, '');
    else if (DATE_FIELDS.indexOf(k) >= 0) v = v ? dateStr_(v) : '';
    else v = clip_(v, k === 'memo' ? 1000 : 300);
    it[k] = v;
  });
  if (it.status && STATUSES.indexOf(it.status) < 0) it.status = '';
  if (it.kind && KINDS.indexOf(it.kind) < 0) it.kind = '';
  if (typeof it.price === 'number' && it.price < 0) throw new Error('가격은 0 이상이어야 합니다.');
}

function writeItem_(it, isNew) {
  const sh = sheet_(SH.items);
  const m = headerMap_(sh);
  let row = it._row;
  if (!isNew && !row) {
    const found = readItems_().filter(function (x) { return x.id === it.id; })[0];
    if (!found) throw new Error('물품을 찾지 못했습니다.');
    row = found._row;
  }
  if (isNew) row = sh.getLastRow() + 1;
  const arr = isNew ? repeat_('', m._width) : sh.getRange(row, 1, 1, m._width).getValues()[0];
  ITEM_FIELDS.forEach(function (f) {
    const k = f[0];
    if (m[k] === undefined || FORMULA_FIELDS.indexOf(k) >= 0 || it[k] === undefined) return;
    let v = it[k];
    if (DATE_FIELDS.indexOf(k) >= 0) v = v ? toDate_(v) : '';
    else if (k === 'createdAt' || k === 'updatedAt') v = v ? toDateTime_(v) : '';
    else if (typeof v === 'string') v = safeText_(v, TEXT_FIELDS.indexOf(k) >= 0);
    arr[m[k]] = v;
  });
  sh.getRange(row, 1, 1, m._width).setValues([arr]);
  applyFormulas_(sh, m, row);
  it._row = row;
}

function applyFormulas_(sh, m, row) {
  FORMULA_FIELDS.forEach(function (k) { if (m[k] !== undefined) sh.getRange(row, m[k] + 1).setFormulaR1C1(formulaFor_(m, k)); });
}

function formulaFor_(m, k) {
  const c = m[k];
  const ref = function (f) { return m[f] === undefined ? '""' : 'RC[' + (m[f] - c) + ']'; };
  if (k === 'holdDays') return '=IF(' + ref('buyDate') + '="","",IF(' + ref('soldDate') + '="",TODAY(),' + ref('soldDate') + ')-' + ref('buyDate') + ')';
  if (k === 'profit') return '=IF(' + ref('soldPrice') + '="","",' + ref('soldPrice') + '-N(' + ref('soldCost') + ')-N(' + ref('price') + ')-N(' + ref('extraCost') + '))';
  return '=IF(' + ref('profit') + '="","",ROUND(-' + ref('profit') + '/MAX(1,' + ref('holdDays') + '/30.4)))';
}

function readCats_() {
  const sh = sheet_(SH.cats);
  const last = sh.getLastRow();
  if (last < 2) return [{ name: '기타', rate: 30, keywords: [] }];
  const list = sh.getRange(2, 1, last - 1, 3).getValues().filter(function (r) { return String(r[0]).trim(); }).map(function (r) {
    return { name: String(r[0]).trim(), rate: toNum_(r[1], 30), keywords: String(r[2] || '').split(/[,，]/).map(function (s) { return s.trim(); }).filter(String) };
  });
  if (!list.some(function (c) { return c.name === '기타'; })) list.push({ name: '기타', rate: 30, keywords: [] });
  return list;
}

function readStores_() {
  const sh = sheet_(SH.stores);
  const last = sh.getLastRow();
  if (last < 2) return [{ name: '기타', type: '둘다', fee: 0 }];
  const list = sh.getRange(2, 1, last - 1, 3).getValues().filter(function (r) { return String(r[0]).trim(); }).map(function (r) {
    return { name: String(r[0]).trim(), type: String(r[1] || '둘다').trim(), fee: toNum_(r[2], 0) };
  });
  if (!list.some(function (x) { return x.name === '기타'; })) list.push({ name: '기타', type: '둘다', fee: 0 });
  return list;
}

function readPartners_() {
  const sh = sheet_(SH.partners);
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, PARTNER_HEADERS.length).getValues().filter(function (r) { return String(r[1]).trim(); }).map(function (r) {
    return { platform: String(r[0]), partnerId: String(r[1]), contact: String(r[2] || ''), bought: toNum_(r[3], 0), sold: toNum_(r[4], 0), last: dateStr_(r[5]), rating: String(r[6] || ''), memo: String(r[7] || '') };
  });
}

/** 거래상대 탭을 물품 기록으로 다시 계산합니다(평가·메모·직접 넣은 연락처는 유지). */
function refreshPartners_() {
  const sh = sheet_(SH.partners);
  const old = {};
  readPartners_().forEach(function (p) { old[p.platform + '|' + p.partnerId] = p; });
  const map = {};
  const touch = function (platform, id, contact, date, role) {
    id = String(id || '').trim();
    if (!id) return;
    platform = String(platform || '').trim();
    const key = platform + '|' + id;
    const o = map[key] || (map[key] = { platform: platform, partnerId: id, contact: '', bought: 0, sold: 0, last: '', rating: '', memo: '' });
    o[role]++;
    if (contact) o.contact = contact;
    if (date && date > o.last) o.last = date;
  };
  readItems_().forEach(function (it) {
    touch(it.store, it.sellerId, it.sellerContact, it.buyDate, 'bought');
    touch(it.soldStore, it.buyerId, it.buyerContact, it.soldDate, 'sold');
  });
  Object.keys(old).forEach(function (k) {
    const o = old[k];
    if (map[k]) { map[k].rating = o.rating; map[k].memo = o.memo; if (!map[k].contact) map[k].contact = o.contact; }
    else if (o.rating || o.memo) map[k] = { platform: o.platform, partnerId: o.partnerId, contact: o.contact, bought: 0, sold: 0, last: o.last, rating: o.rating, memo: o.memo };
  });
  const rows = Object.keys(map).map(function (k) { return map[k]; })
    .sort(function (a, b) { return b.last > a.last ? 1 : b.last < a.last ? -1 : 0; })
    .map(function (p) { return [p.platform, safeText_(p.partnerId, true), safeText_(p.contact, true), p.bought, p.sold, p.last ? toDate_(p.last) : '', p.rating, p.memo]; });
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, PARTNER_HEADERS.length).clearContent();
  if (rows.length) sh.getRange(2, 1, rows.length, PARTNER_HEADERS.length).setValues(rows);
}

function settings_() {
  const sh = sheet_(SH.settings);
  const last = sh.getLastRow();
  const o = {};
  DEFAULT_SETTINGS.forEach(function (r) { o[r[0]] = r[1]; });
  if (last > 1) sh.getRange(2, 1, last - 1, 2).getValues().forEach(function (r) { if (String(r[0]).trim()) o[String(r[0]).trim()] = r[1]; });
  return o;
}

function setSetting_(key, value) {
  const sh = sheet_(SH.settings);
  const last = sh.getLastRow();
  const keys = last > 1 ? sh.getRange(2, 1, last - 1, 1).getValues().map(function (r) { return String(r[0]).trim(); }) : [];
  const i = keys.indexOf(key);
  if (i >= 0) sh.getRange(i + 2, 2).setValue(value);
  else sh.appendRow([key, value, '']);
}

function publicSettings_(s) {
  return {
    ai: aiOn_(s), aiModel: String(s['AI 모델']), writeModel: String(s['AI 글쓰기 모델']),
    webSearch: /^(켜기|on|true|사용|예)$/i.test(String(s['웹 시세 검색']).trim()),
    rate: toNum_(s['환율(원/달러)'], 1330), pagesUrl: String(s['GitHub Pages 주소'] || ''),
    idleDays: toNum_(s['정리 후보 기준(일)'], 365), limit: toNum_(s['AI 월 호출 한도'], 200),
    hasKey: !!PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY')
  };
}

function aiOn_(s) { return /^(켜기|on|true|사용|예)$/i.test(String(s['AI 사용']).trim()); }

/* ───────────────────────── 드라이브 증빙 ───────────────────────── */

function receiptFolder_() {
  const s = settings_();
  const id = String(s['영수증 폴더 ID'] || '').trim();
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* 지워졌으면 새로 만듦 */ } }
  const f = DriveApp.createFolder(APP_NAME + ' 영수증·증빙');
  setSetting_('영수증 폴더 ID', f.getId());
  return f;
}

/** 증빙 저장. 초안(draft)은 이름 앞에 draft_를 붙였다가 저장하면 뗍니다. */
function saveProof_(x, baseName, isDraft) {
  const data = String(x.data || '').replace(/^data:[^,]+,/, '').replace(/\s/g, '');
  if (!data) throw new Error('파일 내용이 비어 있습니다.');
  if (data.length > MAX_UPLOAD_B64) throw new Error('파일이 너무 큽니다(최대 약 6MB).');
  const mime = normMime_(x.mime);
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf' }[mime] || 'bin';
  const name = (isDraft ? 'draft_' : '') + Utilities.formatDate(new Date(), tz_(), 'yyyyMMdd_HHmmss') + '_' + String(baseName || '증빙').replace(/[\\/:*?"<>|\n]/g, ' ').slice(0, 40) + '.' + ext;
  const file = receiptFolder_().createFile(Utilities.newBlob(Utilities.base64Decode(data), mime, name));
  return { id: file.getId(), url: file.getUrl() };
}

/** 초안 확정 시 draft_ 이름을 정식 이름으로 바꿉니다. */
function finalizeProofs_(urls, name) {
  urls.forEach(function (u) {
    proofIds_(u).forEach(function (fid) {
      try { const f = DriveApp.getFileById(fid); f.setName(f.getName().replace(/^draft_/, '')); } catch (e) { }
    });
  });
  return urls.join('\n');
}

function proofIds_(proof) {
  const out = [];
  String(proof || '').split(/\s+/).forEach(function (u) {
    const m = u.match(/\/d\/([A-Za-z0-9_-]{10,})/) || u.match(/[?&]id=([A-Za-z0-9_-]{10,})/);
    if (m) out.push(m[1]);
  });
  return out;
}

function getDraft_(id) {
  if (!id) return null;
  const v = CacheService.getScriptCache().get('draft_' + id);
  return v ? JSON.parse(v) : null;
}
function removeDraft_(id) { if (id) CacheService.getScriptCache().remove('draft_' + id); }

/* ───────────────────────── 작은 도구들 ───────────────────────── */

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}
function validKey_(k) {
  const key = PropertiesService.getScriptProperties().getProperty('ACCESS_KEY');
  return !!key && String(k || '') === key;
}
function newKey_() { return Utilities.getUuid().replace(/-/g, '').slice(0, 16); }
function newId_() { return 'it_' + Utilities.getUuid().replace(/-/g, '').slice(0, 8); }
function pickId_(s) { const m = String(s || '').match(/#(it_[0-9a-f]{8})/); return m ? m[1] : ''; }
function tz_() { return Session.getScriptTimeZone() || 'Asia/Seoul'; }
function todayStr_() { return Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd'); }
function nowStr_() { return Utilities.formatDate(new Date(), tz_(), 'yyyy-MM-dd HH:mm'); }
function repeat_(v, n) { const a = []; for (let i = 0; i < n; i++) a.push(Array.isArray(v) ? v.slice() : v); return a; }
function clip_(v, n) { return String(v === undefined || v === null ? '' : v).trim().slice(0, n); }
function fmt_(n) { return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
function toast_(msg) { try { SpreadsheetApp.getActiveSpreadsheet().toast(msg, APP_NAME, 6); } catch (e) { } }
function alert_(msg) { try { SpreadsheetApp.getUi().alert(msg); } catch (e) { Logger.log(msg); } }

function toNum_(v, blank) {
  if (v === '' || v === null || v === undefined) return blank;
  if (typeof v === 'number') return isFinite(v) ? v : blank;
  let s = String(v).replace(/[,\s원₩]/g, '');
  let mul = 1;
  if (/만$/.test(s)) { mul = 10000; s = s.slice(0, -1); }
  const n = Number(s);
  return isFinite(n) && s !== '' ? n * mul : blank;
}

/** Date 또는 '2026.12.9' 같은 글자 → 'yyyy-MM-dd' (withTime이면 'yyyy-MM-dd HH:mm') */
function dateStr_(v, withTime) {
  if (v === '' || v === null || v === undefined) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    return isNaN(v.getTime()) ? '' : Utilities.formatDate(v, tz_(), withTime ? 'yyyy-MM-dd HH:mm' : 'yyyy-MM-dd');
  }
  const s = String(v).trim();
  const m = s.match(/^(\d{4})[-./년\s]+(\d{1,2})[-./월\s]+(\d{1,2})/);
  if (!m) return '';
  const d = m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  if (!withTime) return d;
  const t = s.match(/(\d{1,2}):(\d{2})/);
  return d + (t ? ' ' + ('0' + t[1]).slice(-2) + ':' + t[2] : '');
}
function toDate_(s) { const p = String(s).split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
function toDateTime_(s) {
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}):(\d{2}))?/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)) : '';
}
function daysBetween_(a, b) {
  const p = String(a).split('-').map(Number), q = String(b).split('-').map(Number);
  return Math.round((Date.UTC(q[0], q[1] - 1, q[2]) - Date.UTC(p[0], p[1] - 1, p[2])) / 864e5);
}
function addMonths_(s, n) {
  const p = String(s).split('-').map(Number);
  const d = new Date(Date.UTC(p[0], p[1] - 1 + n, 1));
  const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + Math.min(p[2], end)).slice(-2);
}
function norm_(s) { return String(s || '').toLowerCase().replace(/[\s\-_.,()[\]/·'"+:]/g, ''); }
function normMime_(m) {
  m = String(m || '').toLowerCase();
  if (m === 'image/jpg' || m === 'jpg' || m === 'jpeg') return 'image/jpeg';
  if (['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'].indexOf(m) >= 0) return m;
  if (m === 'pdf') return 'application/pdf';
  if (m === 'png') return 'image/png';
  return 'image/jpeg';
}
/** 시트 수식으로 읽히지 않게(=로 시작), 번호가 숫자로 바뀌지 않게(010…) 앞에 ' 를 붙입니다. */
function safeText_(v, keepText) {
  let s = String(v === undefined || v === null ? '' : v);
  if (/^[=+@]/.test(s) || (/^-/.test(s) && s.length > 1 && !/^-\s/.test(s))) s = "'" + s;
  else if (keepText && /^[0-9][0-9\s-]*$/.test(s)) s = "'" + s;
  return s;
}
