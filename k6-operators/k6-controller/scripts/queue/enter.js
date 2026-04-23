// k6 Script - Queue Enter (대기열 진입)
// POST /queue/matches/{matchId}/enter
import {
  http, sleep,
  BASE_URL, VUS, DURATION,
  getRequestData, getAuthTokens, getCycledItemByIter, getAuthHeaderByIter,
  generateOptions, checkAndRecord, createSummaryHandler, logRequest
} from '../common/base.js';

const requestData = getRequestData();
const authTokens = getAuthTokens();
const authMode = __ENV.AUTH_MODE || 'multiple';

export const options = generateOptions(VUS, DURATION);

export default function() {
  const vu = __VU;
  const iter = __ITER;
  // 매 iteration 마다 토큰/매치 로테이션 → duration 모드에서 큐 재진입 방지
  // Flow 패널 matchIds 우선 — 요청 데이터의 matchId 를 덮어씀
  const matchIdPool = (__ENV.MATCH_IDS || '').split(',').map(s => parseInt(s.trim())).filter(n => n > 0);
  const hasMatchPool = matchIdPool.length > 0;
  const rotatedMatchId = hasMatchPool
    ? matchIdPool[(vu - 1 + iter * VUS) % matchIdPool.length]
    : 100;
  const existing = getCycledItemByIter(requestData, vu, iter, VUS) || {};
  const data = hasMatchPool ? { ...existing, matchId: rotatedMatchId } : (existing.matchId ? existing : { ...existing, matchId: 100 });
  const headers = getAuthHeaderByIter(authTokens, vu, iter, VUS, authMode);

  const url = `${BASE_URL}/queue/matches/${data.matchId}/enter`;

  const res = http.post(url, null, {
    headers: headers,
    tags: { name: 'queue-enter' },
  });

  logRequest('POST', url, { matchId: data.matchId }, headers, res);
  checkAndRecord(res, 'queue-enter');

  sleep(Math.random() * 0.5 + 0.5); // 0.5-1s random sleep
}

export const handleSummary = createSummaryHandler('queue', 'enter');
