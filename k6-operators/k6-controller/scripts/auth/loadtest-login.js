// k6 Script - Loadtest Login (부하테스트 로그인)
// POST /auth/loadtest/login

import {
  http, sleep,
  BASE_URL, VUS, DURATION,
  getRequestData, getCycledItem,
  generateOptions, checkAndRecord, createSummaryHandler, logRequest
} from '../common/base.js';

const requestData = getRequestData();

export const options = generateOptions(VUS, DURATION);

export default function() {
  const vu = __VU;
  const data = getCycledItem(requestData, vu) || {};

  const loginId = data.loginId || `${vu}`;
  const password = data.password || '1234';

  const url = `${BASE_URL}/auth/loadtest/login`;
  const payload = JSON.stringify({
    loginId: loginId,
    password: password,
  });

  const res = http.post(url, payload, {
    headers: {
      'Content-Type': 'application/json',
      'X-Internal-Api-Key': __ENV.INTERNAL_API_KEY || '',
    },
    tags: { name: 'loadtest-login' },
  });

  logRequest('POST', url, { loginId, password: '***' }, { 'Content-Type': 'application/json' }, res);
  checkAndRecord(res, 'loadtest-login');

  sleep(Math.random() * 0.5 + 0.5);
}

export const handleSummary = createSummaryHandler('auth', 'loadtest-login');
