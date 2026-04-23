// k6 Script - Queue Flow (매치옵션 + 큐진입)
// 매치옵션(booking-options) 저장 후 큐 진입(enter)을 순차 실행


import {
  http, sleep,
  BASE_URL, VUS, DURATION,
  getRequestData, getAuthTokens, getCycledItemByIter, getAuthHeaderByIter,
  generateOptions, checkAndRecord, logRequest
} from '../common/base.js';
import { createFlowMetrics } from '../common/flow-metrics.js';

const requestData = getRequestData();
const authTokens = getAuthTokens();
const authMode = __ENV.AUTH_MODE || 'multiple';

const PHASES = ['booking-options', 'queue-enter'];
const { recordPhase, createFlowSummary } = createFlowMetrics(PHASES);

export const options = generateOptions(VUS, DURATION);

export default function () {
  const vu = __VU;
  const iter = __ITER;
  // 매 iteration 마다 토큰/매치 로테이션 → duration 모드에서 큐 재진입 차단 회피
  // MATCH_IDS 는 "100" 또는 "100,101,102" 형태. 매 iter 로테이션
  // Flow 패널 입력이 있으면 무조건 그걸 우선 (요청 데이터의 matchId 덮어씀)
  const matchIdPool = (__ENV.MATCH_IDS || '').split(',').map(s => parseInt(s.trim())).filter(n => n > 0);
  const hasMatchPool = matchIdPool.length > 0;
  const rotatedMatchId = hasMatchPool
    ? matchIdPool[(vu - 1 + iter * VUS) % matchIdPool.length]
    : 100;
  const data = getCycledItemByIter(requestData, vu, iter, VUS) || {};
  const headers = getAuthHeaderByIter(authTokens, vu, iter, VUS, authMode);
  const matchId = hasMatchPool ? rotatedMatchId : (data.matchId || 100);

  // 첫 iteration에서만 랜덤 딜레이 (VU 분산)
  if (iter === 0) {
    sleep(Math.random() * 5);
  }

  // 1. 매치 옵션 저장
  const optBody = JSON.stringify({
    recommendationEnabled: data.recommendationEnabled !== undefined ? data.recommendationEnabled : false,
    ticketCount: data.ticketCount || 3,
    nearAdjacentToggle: data.nearAdjacentToggle !== undefined ? data.nearAdjacentToggle : true,
  });
  const optRes = http.post(`${BASE_URL}/seat/matches/${matchId}/booking-options`, optBody, {
    headers: headers,
    tags: { name: 'booking-options' },
  });
  recordPhase('booking-options', optRes);
  checkAndRecord(optRes, 'booking-options');

  // booking-options 가 DB에 반영될 시간 확보 (race 방지)
  sleep(0.5);

  // 2. 큐 진입
  const enterRes = http.post(`${BASE_URL}/queue/matches/${matchId}/enter`, null, {
    headers: headers,
    tags: { name: 'queue-enter' },
  });
  recordPhase('queue-enter', enterRes);
  checkAndRecord(enterRes, 'queue-enter');

  sleep(0.5);
}

export const handleSummary = createFlowSummary('queue/flow');
