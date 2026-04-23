// k6 Script - Section Blocks (섹션별 블럭 좌석 현황 조회)
// GET /seat/matches/{matchId}/sections/{sectionId}/blocks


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
  const data = getCycledItem(requestData, vu) || { matchId: 1, sectionId: 1 };
  const headers = getAuthHeader(authTokens, vu, authMode);

  const url = `${BASE_URL}/seat/matches/${data.matchId}/sections/${data.sectionId}/blocks`;

  const res = http.get(url, {
    headers: headers,
    tags: { name: 'section-blocks' },
  });

  logRequest('GET', url, { matchId: data.matchId, sectionId: data.sectionId }, headers, res);
  checkAndRecord(res, 'section-blocks');

  sleep(Math.random() * 1 + 1);
}

export const handleSummary = createSummaryHandler('seat', 'section-blocks');
