// k6 Script - Auth Me (내 정보 조회)
// GET /auth/me


import {
  http, sleep,
  BASE_URL, VUS, DURATION,
  getAuthTokens, getCycledItem, getAuthHeader,
  generateOptions, checkAndRecord, createSummaryHandler, logRequest
} from '../common/base.js';

const authTokens = getAuthTokens();
const authMode = __ENV.AUTH_MODE || 'multiple';

export const options = generateOptions(VUS, DURATION);

export default function() {
  const vu = __VU;
  const headers = getAuthHeader(authTokens, vu, authMode);

  const url = `${BASE_URL}/auth/me`;

  const res = http.get(url, {
    headers: headers,
    tags: { name: 'auth-me' },
  });

  logRequest('GET', url, null, headers, res);
  checkAndRecord(res, 'auth-me');

  sleep(Math.random() * 0.5 + 0.5); // 0.5-1s random sleep
}

export const handleSummary = createSummaryHandler('auth', 'me');
