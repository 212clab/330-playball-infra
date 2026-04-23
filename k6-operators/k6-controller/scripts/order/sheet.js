// k6 Script - Order Sheet (주문서 조회)
// GET /order/mypage/orders/sheet?matchId={matchId}&seatIds={seatIds}


import {
  http, sleep,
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
  const data = getCycledItem(requestData, vu) || { matchId: 1, seatIds: '149801,149802' };
  const headers = getAuthHeader(authTokens, vu, authMode);

  // seatIds를 콤마 구분 문자열로 변환
  let seatIdsParam = data.seatIds;
  if (Array.isArray(data.seatIds)) {
    seatIdsParam = data.seatIds.join(',');
  }

  const url = `${BASE_URL}/order/mypage/orders/sheet?matchId=${data.matchId}&seatIds=${seatIdsParam}`;

  const res = http.get(url, {
    headers: headers,
    tags: { name: 'order-sheet' },
  });

  logRequest('GET', url, { matchId: data.matchId, seatIds: seatIdsParam }, headers, res);
  checkAndRecord(res, 'order-sheet');

  sleep(Math.random() * 1 + 1); // 1~2초 랜덤 (rate limit 방지)
}

export const handleSummary = createSummaryHandler('order', 'sheet');
