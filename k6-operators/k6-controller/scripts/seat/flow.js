// k6 Script - Seat Direct Selection Full Flow (직접선택 전체 플로우)
// 매치옵션(OFF) → 큐진입 → 폴링(READY까지) → 포도알 → 섹션블럭 → 좌석선점


import {
  http, sleep,
  BASE_URL, VUS, DURATION,
  getRequestData, getAuthTokens, getCycledItem, getAuthHeader,
  generateOptions, checkAndRecord, logRequest
} from '../common/base.js';
import { createFlowMetrics } from '../common/flow-metrics.js';

const PHASES = ['booking-options-off', 'queue-enter', 'queue-status', 'seat-groups', 'section-blocks', 'seat-holds'];
const { recordPhase, createFlowSummary } = createFlowMetrics(PHASES);

const requestData = getRequestData();
const authTokens = getAuthTokens();
const authMode = __ENV.AUTH_MODE || 'multiple';
const MAX_POLL_COUNT = parseInt(__ENV.MAX_POLL_COUNT) || 60;
const POLL_INTERVAL_MS = parseInt(__ENV.POLL_INTERVAL_MS) || 1000;

export const options = generateOptions(VUS, DURATION);

export default function () {
  const vu = __VU;
  const data = getCycledItem(requestData, vu) || { matchId: 1 };
  const headers = getAuthHeader(authTokens, vu, authMode);
  const matchId = data.matchId || 1;

  // === Phase 1: 매치 옵션 저장 (추천 OFF) ===
  const optBody = JSON.stringify({
    recommendationEnabled: false,
    ticketCount: null,
    nearAdjacentToggle: false,
  });
  const optRes = http.post(`${BASE_URL}/seat/matches/${matchId}/booking-options`, optBody, {
    headers: headers,
    tags: { name: 'booking-options-off' },
  });
  recordPhase('booking-options-off', optRes);
  checkAndRecord(optRes, 'booking-options-off');

  sleep(0.3);

  // === Phase 2: 큐 진입 (1회만) ===
  const enterRes = http.post(`${BASE_URL}/queue/matches/${matchId}/enter`, null, {
    headers: headers,
    tags: { name: 'queue-enter' },
  });
  recordPhase('queue-enter', enterRes);

  const enterOk = enterRes.status >= 200 && enterRes.status < 300;
  if (enterOk) {
    checkAndRecord(enterRes, 'queue-enter');
  }

  // === Phase 3: 큐 폴링 (READY까지, 서버 pollingMs 기반) ===
  let admissionToken = '';
  let isReady = false;

  // enter 응답에서 초기 pollingMs 추출 (기본값 3초 - 백엔드 정책 중간값)
  let pollIntervalSec = 3;
  try {
    const enterBody = JSON.parse(enterRes.body);
    const enterData = enterBody.data || enterBody;
    if (enterData.pollingMs && enterData.pollingMs > 0) {
      pollIntervalSec = enterData.pollingMs / 1000;
    }
  } catch (e) {
    // enter 응답 파싱 실패시 기본 3초
  }

  for (let i = 0; i < MAX_POLL_COUNT; i++) {
    // 백엔드가 지정한 간격만큼 대기 후 폴링
    sleep(pollIntervalSec);

    const statusRes = http.get(`${BASE_URL}/queue/matches/${matchId}/status`, {
      headers: headers,
      tags: { name: 'queue-status' },
    });
    recordPhase('queue-status', statusRes);

    const setCookie = statusRes.headers['Set-Cookie'] || '';
    const tokenMatch = setCookie.match(/admissionToken=([^;]+)/);
    if (tokenMatch) {
      admissionToken = tokenMatch[1];
    }

    // 429 rate limit → 백오프 후 재시도
    if (statusRes.status === 429) {
      pollIntervalSec = Math.min(pollIntervalSec * 1.5, 10);
      continue;
    }

    // 404 등 서버 에러 → 폴링 종료
    if (statusRes.status >= 400) {
      console.log(`[VU:${vu}] READY 실패 — 폴링 종료`);
      break;
    }

    try {
      const body = JSON.parse(statusRes.body);
      const d = body.data || body;

      if (d.status === 'READY') {
        isReady = true;
        break;
      }
      if (d.status !== 'WAITING') {
        console.log(`[VU:${vu}] 큐 상태: ${d.status} — 폴링 종료`);
        break;
      }

      // 서버가 내려준 pollingMs 사용 (rank 기반: 1~100→1.5s, 101~1000→3s, 1001+→5s)
      if (d.pollingMs && d.pollingMs > 0) {
        pollIntervalSec = d.pollingMs / 1000;
      }
    } catch (e) {
      // parse error - 기본 간격 유지
    }
  }

  if (!isReady || !admissionToken) {
    console.log(`[VU:${vu}] 큐 대기 실패 — isReady:${isReady}, hasToken:${!!admissionToken}`);
    return;
  }

  const seatHeaders = Object.assign({}, headers);
  const cookieJar = http.cookieJar();
  const baseHost = BASE_URL.replace(/^https?:\/\//, '').split('/')[0];
  cookieJar.set(`https://${baseHost}`, 'admissionToken', admissionToken);

  sleep(0.5);

  // === Phase 4: 좌석 그룹 조회 (포도알) ===
  const groupsRes = http.get(`${BASE_URL}/seat/matches/${matchId}/seat-groups`, {
    headers: seatHeaders,
    tags: { name: 'seat-groups' },
  });
  recordPhase('seat-groups', groupsRes);
  checkAndRecord(groupsRes, 'seat-groups');

  // 첫 번째 섹션 ID 추출
  let sectionId = data.sectionId || 1;
  try {
    const groupsBody = JSON.parse(groupsRes.body);
    if (groupsBody.data && groupsBody.data.seatGroups) {
      const groups = groupsBody.data.seatGroups;
      for (const group of groups) {
        if (group.sections && group.sections.length > 0) {
          sectionId = group.sections[0].sectionId;
          break;
        }
      }
    }
  } catch (e) {
    // fallback
  }

  sleep(0.3);

  // === Phase 5: 섹션별 블럭 조회 ===
  const blocksRes = http.get(`${BASE_URL}/seat/matches/${matchId}/sections/${sectionId}/blocks`, {
    headers: seatHeaders,
    tags: { name: 'section-blocks' },
  });
  recordPhase('section-blocks', blocksRes);
  checkAndRecord(blocksRes, 'section-blocks');

  // AVAILABLE 좌석 2개 랜덤 추출
  let seatIds = data.seatIds || [];
  try {
    const blocksBody = JSON.parse(blocksRes.body);
    if (blocksBody.data && blocksBody.data.blocks) {
      const availableSeats = [];
      for (const block of blocksBody.data.blocks) {
        for (const row of (block.rows || [])) {
          for (const seat of (row.seats || [])) {
            if (seat.saleStatus === 'AVAILABLE') {
              availableSeats.push(seat.seatId);
            }
          }
        }
      }
      // 랜덤으로 2개 선택
      if (availableSeats.length >= 2) {
        const shuffled = availableSeats.sort(() => Math.random() - 0.5);
        seatIds = shuffled.slice(0, 2);
      } else if (availableSeats.length > 0) {
        seatIds = availableSeats;
      }
    }
  } catch (e) {
    // fallback
  }

  if (seatIds.length === 0) {
    console.log(`[VU:${vu}] 사용 가능한 좌석 없음 — matchId:${matchId}, sectionId:${sectionId}`);
    return;
  }

  sleep(0.3);

  // === Phase 6: 좌석 선점 ===
  const holdBody = JSON.stringify({ seatIds: seatIds });
  const holdRes = http.post(`${BASE_URL}/seat/matches/${matchId}/seat-holds`, holdBody, {
    headers: seatHeaders,
    tags: { name: 'seat-holds' },
  });
  recordPhase('seat-holds', holdRes);
  checkAndRecord(holdRes, 'seat-holds');

  sleep(1);
}

export const handleSummary = createFlowSummary('seat/flow');