// k6 Script - Order Full E2E Flow (주문/결제 엔드투엔드)
// 매치옵션(ON) → 큐진입 → 폴링(READY) → 추천진입 → 추천블럭 → 1순위배정 → 주문서 → 주문생성 → 결제
//
// ※ 추천 배정으로 좌석 Hold를 획득한 뒤 주문/결제까지 전체 진행
// ※ paymentMethod: TOSS_PAY(기본), KAKAO_PAY, BANK_TRANSFER


import {
  http, sleep,
  BASE_URL, VUS, DURATION,
  getRequestData, getAuthTokens, getCycledItem, getAuthHeader,
  generateOptions, checkAndRecord, logRequest
} from '../common/base.js';
import { createFlowMetrics } from '../common/flow-metrics.js';

const PHASES = ['booking-options', 'queue-enter', 'queue-status', 'rec-seat-entry', 'rec-blocks', 'rec-assign', 'order-sheet', 'order-create', 'order-payment'];
const { recordPhase, createFlowSummary } = createFlowMetrics(PHASES);

const requestData = getRequestData();
const authTokens = getAuthTokens();
const authMode = __ENV.AUTH_MODE || 'multiple';
const MAX_POLL_COUNT = parseInt(__ENV.MAX_POLL_COUNT) || 60;

export const options = generateOptions(VUS, DURATION);

export default function () {
  const vu = __VU;
  const data = getCycledItem(requestData, vu) || { matchId: 1 };
  const headers = getAuthHeader(authTokens, vu, authMode);
  const matchId = data.matchId || 1;
  const paymentMethod = data.paymentMethod || 'TOSS_PAY';

  // ═══════════════════════════════════════════════
  // Phase 1~6: 추천 좌석 배정 (좌석 Hold 획득)
  // ═══════════════════════════════════════════════

  // === Phase 1: 매치옵션 저장 (추천 ON) ===
  const optBody = JSON.stringify({
    recommendationEnabled: true,
    ticketCount: data.ticketCount || 2,
    nearAdjacentToggle: data.nearAdjacentToggle !== undefined ? data.nearAdjacentToggle : true,
  });
  const optRes = http.post(`${BASE_URL}/seat/matches/${matchId}/booking-options`, optBody, {
    headers: headers,
    tags: { name: 'booking-options' },
  });
  recordPhase('booking-options', optRes);
  console.log(`[VU ${vu}] [매치옵션] booking-options ${optRes.status} ${optRes.timings.duration.toFixed(0)}ms`);
  checkAndRecord(optRes, 'booking-options');

  sleep(0.3);

  // === Phase 2: 큐 진입 ===
  const enterRes = http.post(`${BASE_URL}/queue/matches/${matchId}/enter`, null, {
    headers: headers,
    tags: { name: 'queue-enter' },
  });
  recordPhase('queue-enter', enterRes);
  console.log(`[VU ${vu}] [대기열진입] queue-enter ${enterRes.status} ${enterRes.timings.duration.toFixed(0)}ms`);
  checkAndRecord(enterRes, 'queue-enter');

  // === Phase 3: 큐 폴링 (READY까지) ===
  let admissionToken = '';
  let isReady = false;
  let pollIntervalSec = 3;
  try {
    const eb = JSON.parse(enterRes.body);
    const ed = eb.data || eb;
    if (ed.pollingMs && ed.pollingMs > 0) pollIntervalSec = ed.pollingMs / 1000;
  } catch (e) { /* fallback 3초 */ }

  for (let i = 0; i < MAX_POLL_COUNT; i++) {
    sleep(pollIntervalSec);
    const statusRes = http.get(`${BASE_URL}/queue/matches/${matchId}/status`, {
      headers: headers,
      tags: { name: 'queue-status' },
    });

    recordPhase('queue-status', statusRes);
    const setCookie = statusRes.headers['Set-Cookie'] || '';
    const tm = setCookie.match(/admissionToken=([^;]+)/);
    if (tm) admissionToken = tm[1];

    if (statusRes.status === 429) { pollIntervalSec = Math.min(pollIntervalSec * 1.5, 10); continue; }
    if (statusRes.status >= 400) { console.log(`[VU ${vu}] [대기열READY실패] ${statusRes.status}`); break; }

    try {
      const b = JSON.parse(statusRes.body);
      const d = b.data || b;
      if (d.status === 'READY') { isReady = true; console.log(`[VU ${vu}] [대기열READY] admissionToken: OK`); break; }
      if (d.status !== 'WAITING') { console.log(`[VU ${vu}] [대기열상태] ${d.status}`); break; }
      if (d.pollingMs && d.pollingMs > 0) pollIntervalSec = d.pollingMs / 1000;
    } catch (e) { /* parse error */ }
  }

  if (!isReady || !admissionToken) {
    console.log(`[VU ${vu}] [대기열실패] isReady:${isReady}, hasToken:${!!admissionToken}`);
    return;
  }

  // admissionToken 쿠키 세팅
  const seatHeaders = Object.assign({}, headers);
  const cookieJar = http.cookieJar();
  const baseHost = BASE_URL.replace(/^https?:\/\//, '').split('/')[0];
  cookieJar.set(`https://${baseHost}`, 'admissionToken', admissionToken);

  sleep(0.5);

  // === Phase 4: 추천 좌석 진입 ===
  const entryRes = http.get(`${BASE_URL}/seat/matches/${matchId}/recommendations/seat-entry`, {
    headers: seatHeaders,
    tags: { name: 'rec-seat-entry' },
  });
  recordPhase('rec-seat-entry', entryRes);
  console.log(`[VU ${vu}] [추천좌석진입] seat-entry ${entryRes.status} ${entryRes.timings.duration.toFixed(0)}ms`);
  checkAndRecord(entryRes, 'rec-seat-entry');

  sleep(0.3);

  // === Phase 5: 추천 블럭 조회 ===
  const blocksRes = http.get(`${BASE_URL}/seat/matches/${matchId}/recommendations/blocks`, {
    headers: seatHeaders,
    tags: { name: 'rec-blocks' },
  });
  recordPhase('rec-blocks', blocksRes);
  console.log(`[VU ${vu}] [추천블럭조회] rec-blocks ${blocksRes.status} ${blocksRes.timings.duration.toFixed(0)}ms`);
  checkAndRecord(blocksRes, 'rec-blocks');

  let rankedBlocks = [];
  try {
    const bb = JSON.parse(blocksRes.body);
    if (bb.data && bb.data.blocks && bb.data.blocks.length > 0) rankedBlocks = bb.data.blocks;
  } catch (e) { /* parse error */ }

  if (blocksRes.status === 404 || rankedBlocks.length === 0) {
    console.log(`[VU ${vu}] [추천블럭없음] 좌석 배정 불가 → 종료`);
    return;
  }

  sleep(0.3);

  // === Phase 6: 좌석 배정 (1순위부터 시도) ===
  let assignedSeatIds = [];
  let assignSuccess = false;

  for (let rank = 0; rank < rankedBlocks.length; rank++) {
    const block = rankedBlocks[rank];
    const blockId = block.blockId;
    const blockLabel = `${rank + 1}순위 ${block.blockCode || blockId}`;

    for (let attempt = 0; attempt < 2; attempt++) {
      const assignRes = http.post(
        `${BASE_URL}/seat/matches/${matchId}/recommendations/blocks/${blockId}/assign`,
        null, { headers: seatHeaders, tags: { name: 'rec-assign' } }
      );

      recordPhase('rec-assign', assignRes);
      const st = assignRes.status;
      let code = '', errMsg = '';
      try {
        const ab = JSON.parse(assignRes.body);
        code = ab.code || '';
        errMsg = ab.message || '';
        if (st >= 200 && st < 300 && (code === 'OK' || code === 'CREATED')) {
          if (ab.data && ab.data.assignedSeats) {
            assignedSeatIds = ab.data.assignedSeats.map(s => s.matchSeatId);
          }
          console.log(`[VU ${vu}] [좌석배정성공] ${blockLabel} seats:${JSON.stringify(assignedSeatIds)}`);
          assignSuccess = true;
          break;
        }
      } catch (e) { /* parse error */ }

      if (st === 409 && attempt === 0) {
        console.log(`[VU ${vu}] [경합409] ${blockLabel} → 재시도`);
        sleep(0.2);
        continue;
      } else if (st === 404) {
        console.log(`[VU ${vu}] [좌석없음404] ${blockLabel} → 다음 순위`);
        break;
      } else {
        console.log(`[VU ${vu}] [배정실패${st}] ${blockLabel} — ${errMsg || code}`);
        break;
      }
    }
    if (assignSuccess) break;
    sleep(0.2);
  }

  if (!assignSuccess || assignedSeatIds.length === 0) {
    console.log(`[VU ${vu}] [좌석배정실패] 주문 진행 불가`);
    return;
  }

  // ═══════════════════════════════════════════════
  // Phase 7~9: 주문/결제
  // ═══════════════════════════════════════════════

  const seatIdsParam = assignedSeatIds.join(',');

  sleep(0.5);

  // === Phase 7: 주문서 조회 ===
  const sheetRes = http.get(
    `${BASE_URL}/order/mypage/orders/sheet?matchId=${matchId}&seatIds=${seatIdsParam}`,
    { headers: seatHeaders, tags: { name: 'order-sheet' } }
  );
  recordPhase('order-sheet', sheetRes);
  console.log(`[VU ${vu}] [주문서조회] order-sheet ${sheetRes.status} ${sheetRes.timings.duration.toFixed(0)}ms`);
  checkAndRecord(sheetRes, 'order-sheet');

  let totalPrice = 0;
  let matchSeatIds = assignedSeatIds;
  try {
    const sb = JSON.parse(sheetRes.body);
    if (sb.data && sb.data.seats) {
      matchSeatIds = sb.data.seats.map(s => s.matchSeatId);
      totalPrice = sb.data.seats.reduce((sum, s) => sum + (s.adultPrice || 0), 0) + 2000;
    }
  } catch (e) { /* fallback */ }

  if (sheetRes.status >= 400 || totalPrice === 0) {
    console.log(`[VU ${vu}] [주문서실패] ${sheetRes.status} — Hold 만료 또는 가격 조회 실패`);
    return;
  }
  console.log(`[VU ${vu}] [주문서확인] ${matchSeatIds.length}석, ${totalPrice}원`);

  sleep(0.3);

  // === Phase 8: 주문 생성 ===
  const orderBody = JSON.stringify({
    matchId: matchId,
    matchSeatIds: matchSeatIds,
    totalPrice: totalPrice,
    ordererName: '테스트유저',
    ordererEmail: `loadtest_vu${vu}@test.com`,
    ordererPhone: '01012341234',
    ordererBirthDate: '020117',
  });
  const orderRes = http.post(`${BASE_URL}/order/mypage/orders`, orderBody, {
    headers: seatHeaders, tags: { name: 'order-create' },
  });
  recordPhase('order-create', orderRes);
  console.log(`[VU ${vu}] [주문생성] order-create ${orderRes.status} ${orderRes.timings.duration.toFixed(0)}ms`);
  checkAndRecord(orderRes, 'order-create');

  let orderId = null;
  try { orderId = JSON.parse(orderRes.body).data?.orderId; } catch (e) { /* parse error */ }

  if (!orderId) {
    console.log(`[VU ${vu}] [주문생성실패] orderId 없음`);
    return;
  }
  console.log(`[VU ${vu}] [주문생성완료] orderId: ${orderId}`);

  sleep(0.3);

  // === Phase 9: 결제 처리 ===
  const payRes = http.post(
    `${BASE_URL}/order/mypage/orders/${orderId}/payment`,
    JSON.stringify({ paymentMethod: paymentMethod }),
    { headers: seatHeaders, tags: { name: 'order-payment' } }
  );
  recordPhase('order-payment', payRes);
  console.log(`[VU ${vu}] [결제처리] order-payment ${payRes.status} ${payRes.timings.duration.toFixed(0)}ms (${paymentMethod})`);
  checkAndRecord(payRes, 'order-payment');

  try {
    const pd = JSON.parse(payRes.body);
    if (pd.data) console.log(`[VU ${vu}] [결제완료] orderId:${orderId} 상태:${pd.data.paymentStatus || pd.data.orderStatus}`);
  } catch (e) { /* parse error */ }

  sleep(1);
}

export const handleSummary = createFlowSummary('order/flow (E2E)');
