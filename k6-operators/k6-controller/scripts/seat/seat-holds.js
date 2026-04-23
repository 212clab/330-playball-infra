// k6 Script - Seat Holds (좌석 선점)
// POST /seat/matches/{matchId}/seat-holds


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
  const data = getCycledItem(requestData, vu) || { matchId: 1, seatIds: [149801, 149802] };
  const headers = getAuthHeader(authTokens, vu, authMode);

  const url = `${BASE_URL}/seat/matches/${data.matchId}/seat-holds`;

  const payload = JSON.stringify({
    seatIds: data.seatIds || [149801, 149802],
  });

  const res = http.post(url, payload, {
    headers: headers,
    tags: { name: 'seat-holds' },
  });

  logRequest('POST', url, { matchId: data.matchId, seatIds: data.seatIds }, headers, res);
  checkAndRecord(res, 'seat-holds');

  sleep(Math.random() * 0.5 + 0.5);
}

export const handleSummary = createSummaryHandler('seat', 'seat-holds');
