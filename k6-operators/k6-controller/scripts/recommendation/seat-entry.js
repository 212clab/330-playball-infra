// k6 Script - Recommendation Seat Entry (추천 좌석 진입)
// GET /seat/matches/{matchId}/recommendations/seat-entry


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
  const data = getCycledItem(requestData, vu) || { matchId: 1 };
  const headers = getAuthHeader(authTokens, vu, authMode);

  const url = `${BASE_URL}/seat/matches/${data.matchId}/recommendations/seat-entry`;

  const res = http.get(url, {
    headers: headers,
    tags: { name: 'recommendation-seat-entry' },
  });

  logRequest('GET', url, { matchId: data.matchId }, headers, res);
  checkAndRecord(res, 'recommendation-seat-entry');

  sleep(Math.random() * 1 + 1); // 1~2초 랜덤 (rate limit 방지)
}

export const handleSummary = createSummaryHandler('recommendation', 'seat-entry');
