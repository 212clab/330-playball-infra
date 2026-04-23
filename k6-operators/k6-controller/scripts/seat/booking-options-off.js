// k6 Script - Booking Options OFF (예매 옵션 저장 - 추천 OFF)
// POST /seat/matches/{matchId}/booking-options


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

  const url = `${BASE_URL}/seat/matches/${data.matchId}/booking-options`;

  // recommendationEnabled: false = 추천 OFF (직접 선택 모드)
  const payload = JSON.stringify({
    recommendationEnabled: false,
    ticketCount: data.ticketCount || 2,
    nearAdjacentToggle: false,
  });

  const res = http.post(url, payload, {
    headers: headers,
    tags: { name: 'booking-options-off' },
  });

  logRequest('POST', url, { matchId: data.matchId, recommendationEnabled: false }, headers, res);
  checkAndRecord(res, 'booking-options-off');

  sleep(Math.random() * 0.5 + 0.5);
}

export const handleSummary = createSummaryHandler('seat', 'booking-options-off');
