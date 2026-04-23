// k6 Script - Recommendation Assign (추천 좌석 배정)
// POST /seat/matches/{matchId}/recommendations/blocks/{blockId}/assign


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
  const data = getCycledItem(requestData, vu) || { matchId: 1, blockId: 1 };
  const headers = getAuthHeader(authTokens, vu, authMode);

  const url = `${BASE_URL}/seat/matches/${data.matchId}/recommendations/blocks/${data.blockId}/assign`;

  const res = http.post(url, null, {
    headers: headers,
    tags: { name: 'recommendation-assign' },
  });

  logRequest('POST', url, { matchId: data.matchId, blockId: data.blockId }, headers, res);
  checkAndRecord(res, 'recommendation-assign');

  sleep(Math.random() * 0.5 + 0.5);
}

export const handleSummary = createSummaryHandler('recommendation', 'assign');
