// k6 Script - Order Create (주문 생성)
// POST /order/mypage/orders
// ※ 선행: 좌석 선점(seat-holds 또는 rec-assign) 완료 상태에서 실행
// ※ matchSeatIds는 Hold된 좌석의 matchSeatId
import http from 'k6/http';
import { sleep } from 'k6';
import {
  BASE_URL, VUS, DURATION,
  getRequestData, getAuthTokens, getCycledItem, getAuthHeader,
  generateOptions, checkAndRecord, createSummaryHandler, logRequest
} from '../common/base.js';

const requestData = getRequestData();
const authTokens = getAuthTokens();
const authMode = __ENV.AUTH_MODE || 'multiple';

export const options = generateOptions(VUS, DURATION);

export default function() {
  const vu = __VU;
  const data = getCycledItem(requestData, vu) || {
    matchId: 1,
    matchSeatIds: [149801, 149802],
    totalPrice: 42000,
  };
  const headers = getAuthHeader(authTokens, vu, authMode);

  const url = `${BASE_URL}/order/mypage/orders`;

  const payload = JSON.stringify({
    matchId: data.matchId,
    matchSeatIds: data.matchSeatIds || [149801, 149802],
    totalPrice: data.totalPrice || 42000,
    ordererName: data.ordererName || '테스트유저',
    ordererEmail: data.ordererEmail || `loadtest_vu${vu}@test.com`,
    ordererPhone: data.ordererPhone || '01012341234',
    ordererBirthDate: data.ordererBirthDate || '020117',
  });

  const res = http.post(url, payload, {
    headers: headers,
    tags: { name: 'order-create' },
  });

  logRequest('POST', url, JSON.parse(payload), headers, res);
  checkAndRecord(res, 'order-create');

  sleep(Math.random() * 0.5 + 0.5);
}

export const handleSummary = createSummaryHandler('order', 'create');
