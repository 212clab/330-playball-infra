// k6 Script - Queue Status (대기열 상태 조회 - 폴링)
// GET /queue/matches/{matchId}/status
// 백엔드 pollingMs 정책을 준수하여 폴링


import {
  http, sleep,
  BASE_URL, VUS, DURATION,
  getRequestData, getAuthTokens, getCycledItem, getAuthHeader,
  generateOptions, checkAndRecord, createSummaryHandler, logRequest
} from '../common/base.js';

const requestData = getRequestData();
const authTokens = getAuthTokens();
const authMode = __ENV.AUTH_MODE || 'multiple';

// 폴링 최대 횟수 (무한루프 방지)
const MAX_POLL_COUNT = parseInt(__ENV.MAX_POLL_COUNT) || 60;

export const options = generateOptions(VUS, DURATION);

export default function() {
  const vu = __VU;
  const data = getCycledItem(requestData, vu) || { matchId: 1 };
  const headers = getAuthHeader(authTokens, vu, authMode);
  const matchId = data.matchId;

  let pollCount = 0;

  // 폴링 루프 - 백엔드 pollingMs 준수
  while (pollCount < MAX_POLL_COUNT) {
    pollCount++;
    const url = `${BASE_URL}/queue/matches/${matchId}/status`;

    const res = http.get(url, {
      headers: headers,
      tags: { name: 'queue-status' },
    });

    logRequest('GET', url, { matchId }, headers, res);
    checkAndRecord(res, 'queue-status');

  // 서버가 내려준 pollingMs 간격 사용 (기본 3초)
  let pollSec = 3;
  try {
    const body = JSON.parse(res.body);
    const d = body.data || body;
    if (d.pollingMs && d.pollingMs > 0) {
      pollSec = d.pollingMs / 1000;
    }
  } catch (e) { /* parse error */ }
  // 429 rate limit 시 백오프
  if (res.status === 429) pollSec = 5;
  sleep(pollSec);
    // 응답 파싱 및 상태 확인
    try {
      const body = res.json();
      const status = body.data?.status || body.status;
      const pollingMs = body.data?.pollingMs || body.pollingMs || 3000;

      // READY 상태면 폴링 종료
      if (status === 'READY') {
        console.log(`[VU ${vu}] queue-status READY after ${pollCount} polls`);
        break;
      }

      // 백엔드가 지정한 간격만큼 대기 (ms -> s)
      sleep(pollingMs / 1000);
    } catch (e) {
      // JSON 파싱 실패시 기본 3초 대기
      console.log(`[VU ${vu}] queue-status parse error, sleeping 3s`);
      sleep(3);
    }
  }
}

export const handleSummary = createSummaryHandler('queue', 'status');
