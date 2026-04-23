// k6 Script - Loadtest Signup (부하테스트 회원가입)
// POST /auth/loadtest/signup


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
  const iter = __ITER;
  const data = getCycledItem(requestData, vu) || {};

  // Generate unique loginId per VU and iteration
  const loginId = data.loginId || `loadtest_vu${vu}_${iter}_${Date.now()}`;
  const password = data.password || 'test1234';

  const url = `${BASE_URL}/loadtest/signup`;
  const payload = JSON.stringify({
    loginId: loginId,
    password: password,
  });

  const res = http.post(url, payload, {
    headers: {
      'Content-Type': 'application/json',
      'X-Internal-Api-Key': __ENV.INTERNAL_API_KEY || '',
    },
    tags: { name: 'loadtest-signup' },
  });

  logRequest('POST', url, { loginId, password: '***' }, { 'Content-Type': 'application/json' }, res);
  checkAndRecord(res, 'loadtest-signup');

  sleep(Math.random() * 0.5 + 0.5); // 0.5-1s random sleep
}

export const handleSummary = createSummaryHandler('auth', 'loadtest-signup');
