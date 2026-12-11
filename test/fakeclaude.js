// 가짜 Claude API: 요청 형식을 검사하고 정해진 답을 돌려줍니다.
'use strict';
const DRAFTS = {
  receipt: { direction: '구매', kind: '신품', store: '쿠팡', store_other: '', date: '2026-12-05', order_no: '31000123456789', counterparty_id: '', counterparty_contact: '', place: '', method: '해당없음', shipping_fee: 0, warranty_months: 12,
    items: [{ name: '갤럭시 버즈3 프로', brand: 'Samsung', model: 'Galaxy Buds3 Pro', category: '음향기기', price: 239000, qty: 1, search_keywords: ['버즈3 프로', 'Galaxy Buds3 Pro', '버즈3프로', '갤럭시버즈3'] },
      { name: '버즈3 프로 실리콘 케이스', brand: '', model: '', category: '음향기기', price: 12900, qty: 1, search_keywords: ['버즈3 케이스'] }], confidence: 0.93, note: '' },
  chat: { direction: '구매', kind: '중고', store: '당근', store_other: '', date: '2026-12-07', order_no: '', counterparty_id: '라떼한잔', counterparty_contact: '', place: '선릉역 5번 출구', method: '직거래', shipping_fee: 0, warranty_months: 0,
    items: [{ name: '다이슨 에어랩 멀티 스타일러', brand: 'Dyson', model: 'Airwrap HS05', category: '디지털·가전', price: 380000, qty: 1, search_keywords: ['다이슨 에어랩', 'Dyson Airwrap', '에어랩'] }], confidence: 0.88, note: '구성품(브러시 개수)은 채팅에 없어 확인 필요' },
  sale: { direction: '판매', kind: '중고', store: '번개장터', store_other: '', date: '2026-12-08', order_no: '', counterparty_id: '캠핑초보', counterparty_contact: '', place: '', method: '택배', shipping_fee: 0, warranty_months: 0,
    items: [{ name: '헬리녹스 체어원', brand: 'Helinox', model: 'Chair One', category: '캠핑', price: 70000, qty: 1, search_keywords: ['헬리녹스 체어원'] }], confidence: 0.9, note: '' },
  text: { direction: '구매', kind: '중고', store: '당근', store_other: '', date: '', order_no: '', counterparty_id: '사과농장', counterparty_contact: '', place: '역삼역', method: '직거래', shipping_fee: 0, warranty_months: 0,
    items: [{ name: '에어팟 프로 2세대', brand: 'Apple', model: 'AirPods Pro 2세대', category: '음향기기', price: 180000, qty: 1, search_keywords: ['에어팟 프로 2', 'AirPods Pro 2', '에어팟프로2'] }], confidence: 0.95, note: '' }
};
const RESALE = { price_recommended: 115000, price_low: 105000, price_high: 125000, quick_sale_price: 99000,
  reasoning: '18만 원에 사서 1년 9개월 썼습니다. 감가 계산(약 10만8천 원)에 더해, 전에 1세대를 11개월 쓰고 산 값의 79%에 판 기록이 있어 11만 원대 중반이 무난합니다. 실제 시세 확인 필요.',
  title: '에어팟 프로 2세대 · 풀박스 · 케이스 잔기스',
  body: '2025년 3월에 들여와 1년 9개월 썼어요.\n노이즈 캔슬링과 주변음 듣기 모두 잘 됩니다.\n케이스에 잔기스가 조금 있고 이어팁은 새것으로 바꿔 두었어요.\n박스, 케이블, 여분 이어팁까지 같이 드려요.\n역삼역 근처 직거래 원해요. 가격 제안은 조금 받아요.',
  hashtags: ['에어팟프로2', '에어팟', '무선이어폰', '애플'], checklist: ['나의 찾기에서 기기 제거 후 초기화', '이어팁·케이스 닦기', '박스·케이블·여분 이어팁 챙기기', '거래 전 작동 영상 찍어 두기'] };

const ALLOWED_TOP = ['model', 'max_tokens', 'messages', 'system', 'output_config', 'tools', 'metadata', 'stop_sequences', 'tool_choice', 'thinking'];
function checkSchema(s, where) {
  if (s.type === 'object') {
    if (s.additionalProperties !== false) throw new Error(where + ': additionalProperties false 아님');
    const keys = Object.keys(s.properties || {});
    if (JSON.stringify((s.required || []).slice().sort()) !== JSON.stringify(keys.slice().sort())) throw new Error(where + ': required와 properties 불일치');
    keys.forEach(k => checkSchema(s.properties[k], where + '.' + k));
  } else if (s.type === 'array') checkSchema(s.items, where + '[]');
  ['minimum', 'maximum', 'minLength', 'maxLength', 'anyOf', 'pattern', 'format'].forEach(k => { if (k in s) throw new Error(where + ': 지원 안 하는 ' + k); });
  if (s.enum && (!s.enum.length || s.enum.some(v => typeof v !== 'string'))) throw new Error(where + ': enum 오류');
}
function conforms(data, s, where) {
  if (s.type === 'object') { Object.keys(s.properties).forEach(k => { if (!(k in data)) throw new Error(where + ': ' + k + ' 없음'); conforms(data[k], s.properties[k], where + '.' + k); }); }
  else if (s.type === 'array') data.forEach((x, i) => conforms(x, s.items, where + '[' + i + ']'));
  else if (s.enum && !s.enum.includes(data)) throw new Error(where + ': ' + data + ' 이(가) enum에 없음');
}
function validateRequest(body, headers) {
  if (headers['anthropic-version'] !== '2026-10-21') throw new Error('anthropic-version 오류');
  if (!headers['x-api-key']) throw new Error('키 없음');
  Object.keys(body).forEach(k => { if (!ALLOWED_TOP.includes(k)) throw new Error('보내면 안 되는 필드: ' + k); });
  if (!['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'].includes(body.model)) throw new Error('모델 이름 오류 ' + body.model);
  if (!(body.max_tokens > 0)) throw new Error('max_tokens');
  if (body.messages.length !== 1 || body.messages[0].role !== 'user') throw new Error('messages');
  body.messages[0].content.forEach(b => {
    if (b.type === 'image' || b.type === 'document') {
      if (b.source.type !== 'base64') throw new Error('source.type');
      if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'].includes(b.source.media_type)) throw new Error('media_type ' + b.source.media_type);
      if (/[^A-Za-z0-9+/=]/.test(b.source.data)) throw new Error('base64에 공백 등');
      if (b.type === 'document' && b.source.media_type !== 'application/pdf') throw new Error('document는 pdf');
    } else if (b.type !== 'text') throw new Error('블록 종류 ' + b.type);
  });
  if (body.output_config) checkSchema(body.output_config.format.schema, 'schema');
  if (body.tools) body.tools.forEach(t => { if (t.type !== 'web_search_20250305' || t.name !== 'web_search') throw new Error('도구 정의'); if (t.user_location && t.user_location.type !== 'approximate') throw new Error('user_location'); });
  if (body.output_config && body.tools) throw new Error('웹 검색(인용)과 JSON 형식 강제를 함께 쓰면 400');
}

function make(state) {
  state.queue = state.queue || [];
  return function (body, n, headers) {
    validateRequest(body, headers);
    if (state.queue.length) { const q = state.queue.shift(); if (q) return q; }
    const content = body.messages[0].content;
    const imgs = content.filter(b => b.type === 'image' || b.type === 'document').length;
    const textLen = JSON.stringify(body.system || '').length + JSON.stringify(content.filter(b => b.type === 'text')).length;
    const inTok = Math.round(textLen / 2.2) + imgs * 1600;
    const sch = body.output_config && body.output_config.format.schema;
    const ok = (obj, out) => ({ code: 200, body: { id: 'msg_test', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(obj) }], usage: { input_tokens: inTok, output_tokens: out || Math.round(JSON.stringify(obj).length / 2) } } });
    if (sch && sch.properties.direction) {
      const mode = imgs ? (state.mode || 'receipt') : 'text';
      const d = JSON.parse(JSON.stringify(DRAFTS[mode]));
      if (mode === 'text') { const t = new Date(Date.now() - 864e5 + 9 * 3600e3); d.date = t.toISOString().slice(0, 10); }
      conforms(d, sch, 'draft');
      return ok(d);
    }
    if (sch && sch.properties.price_recommended) { conforms(RESALE, sch, 'resale'); return ok(RESALE); }
    if (sch && sch.properties.category) {
      const txt = content.map(b => b.text || '').join(' ');
      const d = /제빙기/.test(txt) ? { category: '생활·주방', brand: '', model: '', search_keywords: ['제빙기', '아이스메이커'] } : { category: '기타', brand: '', model: '', search_keywords: [] };
      return ok(d, 40);
    }
    if (body.tools) {
      return { code: 200, body: { stop_reason: 'end_turn', model: body.model, content: [
        { type: 'text', text: '시세를 찾아볼게요.' },
        { type: 'server_tool_use', id: 'srvtoolu_01', name: 'web_search', input: { query: '헬리녹스 체어원 중고 시세' } },
        { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_01', content: [{ type: 'web_search_result', url: 'https://example.com/used-1', title: '중고 매물 검색 결과 (예시)', page_age: '3 days ago', encrypted_content: 'x' }] },
        { type: 'text', text: '중고 시세: 약 60,000~80,000원 (근거 4건)\n', citations: [{ type: 'web_search_result_location', url: 'https://example.com/used-1', title: '중고 매물 검색 결과 (예시)', encrypted_index: 'e', cited_text: '...' }] },
        { type: 'text', text: '신품 현재가: 약 125,000원\n참고: 색상·수납 가방 유무에 따라 1만 원 안팎 차이', citations: [{ type: 'web_search_result_location', url: 'https://example.com/new-1', title: '신품 가격 비교 (예시)', encrypted_index: 'e', cited_text: '...' }] }
      ], usage: { input_tokens: 14200, output_tokens: 160, server_tool_use: { web_search_requests: 2 } } } };
    }
    return { code: 400, body: { error: { message: '알 수 없는 요청' } } };
  };
}
module.exports = { make, DRAFTS, RESALE };
