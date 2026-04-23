// k6 Script - Recommendation Full Flow (추천선택 전체 플로우)
// 매치옵션(ON) → 큐진입 → 폴링(READY까지) → seat-entry → blocks → assign
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import {
  BASE_URL, VUS, DURATION,
  getRequestData, getAuthTokens, getCycledItem, getAuthHeader,
  generateOptions, checkAndRecord, logRequest
} from '../common/base.js';

// ──────────────────────────────────────────────
// Phase definitions
// ──────────────────────────────────────────────
const PHASES = [
  'booking_options',
  'queue_enter',
  'queue_status',
  'rec_seat_entry',
  'rec_blocks',
  'rec_assign',
];

const STATUS_CODES = [200, 201, 401, 403, 404, 409, 410, 429, 500, 502, 503];

// ──────────────────────────────────────────────
// Phase-level metrics: per-phase counters for each status code + latency trend + biz error
// ──────────────────────────────────────────────
const phaseCounters = {};
const phaseTrends = {};
const phaseBizErrors = {};

for (const phase of PHASES) {
  phaseCounters[phase] = {};
  for (const code of STATUS_CODES) {
    phaseCounters[phase][code] = new Counter(`phase_${phase}_${code}`);
  }
  // catch-all 5xx bucket
  phaseCounters[phase]['5xx'] = new Counter(`phase_${phase}_5xx`);
  phaseTrends[phase] = new Trend(`phase_${phase}_latency`);
  phaseBizErrors[phase] = new Counter(`phase_${phase}_biz_error`);
}

// ──────────────────────────────────────────────
// Recommendation-specific metrics
// ──────────────────────────────────────────────
const recAssignSuccess = new Counter('rec_assign_success');
const recAssignContention = new Counter('rec_assign_contention');
const recAssignNoSeat = new Counter('rec_assign_no_seat');
const recAssignOtherFail = new Counter('rec_assign_other_fail');
const recBlocksEmpty = new Counter('rec_blocks_empty');
const recSemiConsecutive = new Counter('rec_semi_consecutive');
const recRealConsecutive = new Counter('rec_real_consecutive');
const recSuccessRate = new Rate('rec_success_rate');

// Queue metrics
const queueReadyCount = new Counter('queue_ready_count');
const queueFailCount = new Counter('queue_fail_count');
// 큐 진입 → READY 까지 실제 대기 시간 (각 사용자 관점)
const queueWaitTrend = new Trend('queue_wait_seconds', true);

// ──────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────
const requestData = getRequestData();
const authTokens = getAuthTokens();
const authMode = __ENV.AUTH_MODE || 'multiple';
const MAX_POLL_COUNT = parseInt(__ENV.MAX_POLL_COUNT) || 60;
const POLL_INTERVAL_MS = parseInt(__ENV.POLL_INTERVAL_MS) || 1000;

export const options = generateOptions(VUS, DURATION);

/**
 * recordPhase - Records status code counter, latency, and business error for a phase.
 */
function recordPhase(phase, res) {
  const status = res.status;
  const latency = res.timings.duration;

  // Record latency
  phaseTrends[phase].add(latency);

  // Record specific status code counter
  if (phaseCounters[phase][status]) {
    phaseCounters[phase][status].add(1);
  }

  // Record 5xx catch-all
  if (status >= 500 && status < 600) {
    phaseCounters[phase]['5xx'].add(1);
  }

  // Check for business error
  let isBizError = false;
  try {
    const body = JSON.parse(res.body);
    if (body && body.code && body.code !== 'OK') {
      isBizError = true;
    }
  } catch (e) {
    // not JSON or parse failure
  }
  if (isBizError) {
    phaseBizErrors[phase].add(1);
  }

  // 429 디버깅: CDN vs App 구분
  if (status === 429) {
    const truncate = (str, len) => str && str.length > len ? str.substring(0, len) + '...' : str;
    const h = res.headers || {};
    const server = h['Server'] || h['server'] || '-';
    const via = h['Via'] || h['via'] || '-';
    const xCache = h['X-Cache'] || h['x-cache'] || '-';
    console.log(`[429-DEBUG] ${phase} | Server: ${server} | Via: ${via} | X-Cache: ${xCache} | Body: ${truncate(res.body, 200)}`);
  }
}

// ──────────────────────────────────────────────
// Main flow
// ──────────────────────────────────────────────
export default function () {
  const vu = __VU;
  const data = getCycledItem(requestData, vu) || { matchId: 1 };
  const headers = getAuthHeader(authTokens, vu, authMode);
  const matchId = data.matchId || 1;

  // === Phase 1: 매치 옵션 저장 (추천 ON) ===
  // ticketCount: 2~8 랜덤, 연석(nearAdjacentToggle) 80% 확률
  const ticketCount = Math.floor(Math.random() * 7) + 2; // 2~8
  const nearAdjacent = Math.random() < 0.8; // 80% 연석
  const optBody = JSON.stringify({
    recommendationEnabled: true,
    ticketCount: ticketCount,
    nearAdjacentToggle: nearAdjacent,
  });
  let optRes;
  for (let retry = 0; retry < 3; retry++) {
    optRes = http.post(`${BASE_URL}/seat/matches/${matchId}/booking-options`, optBody, {
      headers: headers,
      tags: { name: 'booking-options-on' },
    });
    recordPhase('booking_options', optRes);
    if (optRes.status !== 429) break;
    sleep(1 + retry); // 429 → 1초, 2초, 3초 백오프
  }
  console.log(`[VU ${vu}] [매치옵션] booking-options ${optRes.status} ${optRes.timings.duration.toFixed(0)}ms`);
  checkAndRecord(optRes, 'booking-options-on');

  sleep(0.3);

  // === Phase 2: 큐 진입 (1회만) ===
  let enterRes;
  for (let retry = 0; retry < 3; retry++) {
    enterRes = http.post(`${BASE_URL}/queue/matches/${matchId}/enter`, null, {
      headers: headers,
      tags: { name: 'queue-enter' },
    });
    recordPhase('queue_enter', enterRes);
    if (enterRes.status !== 429) break;
    sleep(1 + retry);
  }
  console.log(`[VU ${vu}] [대기열진입] queue-enter ${enterRes.status} ${enterRes.timings.duration.toFixed(0)}ms`);

  // 진입 실패 시 (이미 진입 등) 상태 확인으로 넘어감
  const enterOk = enterRes.status >= 200 && enterRes.status < 300;
  if (enterOk) {
    checkAndRecord(enterRes, 'queue-enter');
  }

  // === Phase 3: 큐 폴링 (READY까지, 서버 pollingMs 기반) ===
  let admissionToken = '';
  let isReady = false;
  const queueEnterTs = Date.now(); // 큐 진입 시점 timestamp
  console.log(`[VU ${vu}] [큐대기시작] enter@${new Date(queueEnterTs).toISOString()}`);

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
    sleep(pollIntervalSec);

    const statusRes = http.get(`${BASE_URL}/queue/matches/${matchId}/status`, {
      headers: headers,
      tags: { name: 'queue-status' },
    });
    recordPhase('queue_status', statusRes);

    // Set-Cookie에서 admissionToken 추출
    const setCookie = statusRes.headers['Set-Cookie'] || '';
    const tokenMatch = setCookie.match(/admissionToken=([^;]+)/);
    if (tokenMatch) {
      admissionToken = tokenMatch[1];
    }

    // 429 rate limit → 백오프 후 재시도 (CDN/ALB에서 거절된 경우)
    if (statusRes.status === 429) {
      pollIntervalSec = Math.min(pollIntervalSec * 1.5, 10); // 점진적 백오프, 최대 10초
      continue;
    }

    // 404 등 서버 에러 → 폴링 종료
    if (statusRes.status >= 400) {
      console.log(`[VU ${vu}] [대기열READY실패] 폴링 종료`);
      break;
    }

    try {
      const body = JSON.parse(statusRes.body);
      const d = body.data || body;

      if (d.status === 'READY') {
        isReady = true;
        const readyTs = Date.now();
        const waitSec = (readyTs - queueEnterTs) / 1000;
        queueWaitTrend.add(waitSec);
        console.log(`[VU ${vu}] [큐READY] ready@${new Date(readyTs).toISOString()} wait=${waitSec.toFixed(1)}s`);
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
      // parse error — body 파싱 실패 시 기본 간격 유지
    }
  }

  // Track queue outcome
  if (isReady) {
    queueReadyCount.add(1);
  } else {
    queueFailCount.add(1);
  }

  if (!isReady || !admissionToken) {
    console.log(`[VU ${vu}] [대기열READY실패] isReady:${isReady}, hasToken:${!!admissionToken}`);
    return;
  }

  // admissionToken 쿠키를 포함한 헤더
  const seatHeaders = Object.assign({}, headers);
  const cookieJar = http.cookieJar();
  const baseHost = BASE_URL.replace(/^https?:\/\//, '').split('/')[0];
  cookieJar.set(`https://${baseHost}`, 'admissionToken', admissionToken);

  sleep(0.5);

  // === Phase 4: 추천 좌석 초기 조회 ===
  const entryRes = http.get(`${BASE_URL}/seat/matches/${matchId}/recommendations/seat-entry`, {
    headers: seatHeaders,
    tags: { name: 'rec-seat-entry' },
  });
  console.log(`[VU ${vu}] [추천좌석진입] seat-entry ${entryRes.status} ${entryRes.timings.duration.toFixed(0)}ms`);
  checkAndRecord(entryRes, 'rec-seat-entry');
  recordPhase('rec_seat_entry', entryRes);

  sleep(0.3);

  // === Phase 5: 추천 블럭 리스트 ===
  const blocksRes = http.get(`${BASE_URL}/seat/matches/${matchId}/recommendations/blocks`, {
    headers: seatHeaders,
    tags: { name: 'rec-blocks' },
  });
  console.log(`[VU ${vu}] [추천블럭조회] rec-blocks ${blocksRes.status} ${blocksRes.timings.duration.toFixed(0)}ms`);
  checkAndRecord(blocksRes, 'rec-blocks');
  recordPhase('rec_blocks', blocksRes);

  // 블럭 목록 추출 (순위순으로 내려옴)
  let rankedBlocks = [];
  let blocksErrMsg = '';
  try {
    const blocksBody = JSON.parse(blocksRes.body);
    blocksErrMsg = blocksBody.message || '';
    if (blocksBody.data && blocksBody.data.blocks && blocksBody.data.blocks.length > 0) {
      rankedBlocks = blocksBody.data.blocks;
    }
  } catch (e) {
    // parse error
  }

  // 404 또는 블럭 없음 → 추천블럭 없어서 종료 (좌석 배정 불가)
  if (blocksRes.status === 404 || rankedBlocks.length === 0) {
    recBlocksEmpty.add(1);
    recSuccessRate.add(false);
    console.log(`[VU ${vu}] [추천블럭없음] ${blocksRes.status} — ${blocksErrMsg || '선호 블럭 내 연석 불가'} → 종료`);
    return;
  }

  const blockSummary = rankedBlocks.map((b, i) => `${i+1}:${b.blockCode||b.blockId}`).join(', ');
  console.log(`[VU ${vu}] [추천블럭수신] ${rankedBlocks.length}개 [${blockSummary}] ticketCount:${ticketCount} 연석:${nearAdjacent}`);

  sleep(0.3);

  // === Phase 6: 좌석 배정 (순위별 시도) ===
  // 1순위부터 시도, 404(좌석없음) → 다음 순위, 409(경합) → 같은 순위 재시도 1회 후 다음 순위
  let assigned = false;
  let lastAssignRes = null;
  let assignedSeatIds = []; // 배정된 좌석 ID (주문/결제용)

  for (let rank = 0; rank < rankedBlocks.length; rank++) {
    const block = rankedBlocks[rank];
    const blockId = block.blockId;
    const blockLabel = `${rank + 1}순위 ${block.blockCode || blockId}`;
    let retried = false;

    for (let attempt = 0; attempt < 2; attempt++) {
      const assignRes = http.post(
        `${BASE_URL}/seat/matches/${matchId}/recommendations/blocks/${blockId}/assign`,
        null,
        {
          headers: seatHeaders,
          tags: { name: 'rec-seat-hold' },
        }
      );
      recordPhase('rec_assign', assignRes);
      lastAssignRes = assignRes;

      const status = assignRes.status;
      let code = '';
      let errMsg = '';
      try {
        const body = JSON.parse(assignRes.body);
        code = (body && body.code) || '';
        errMsg = (body && body.message) || '';
        if (status >= 200 && status < 300 && (code === 'OK' || code === 'CREATED')) {
          // 배정 성공 → assignedSeats에서 matchSeatId 추출 (주문/결제용)
          if (body.data) {
            if (body.data.semiConsecutive === true) recSemiConsecutive.add(1);
            else if (body.data.semiConsecutive === false) recRealConsecutive.add(1);
            if (body.data.assignedSeats && body.data.assignedSeats.length > 0) {
              assignedSeatIds = body.data.assignedSeats.map(s => s.matchSeatId);
            }
          }
          console.log(`[VU ${vu}] [좌석배정성공] ${blockLabel} seats:${JSON.stringify(assignedSeatIds)}`);
          assigned = true;
          break;
        }
      } catch (e) { /* parse error */ }

      if (status === 409) {
        // 경합 실패 (SEAT_LOCK_ACQUISITION_FAILED) → 같은 순위 1회 재시도
        recAssignContention.add(1);
        if (!retried) {
          retried = true;
          console.log(`[VU ${vu}] [경합409] ${blockLabel} — ${errMsg || '다른 사용자가 좌석 선택 중'} → 재시도`);
          sleep(0.2);
          continue;
        } else {
          console.log(`[VU ${vu}] [경합실패] ${blockLabel} — ${errMsg} → 다음 순위`);
          break;
        }
      } else if (status === 404) {
        // 좌석 없음 (NO_CONSECUTIVE_SEAT_AVAILABLE / BLOCK_NOT_FOUND) → 다음 순위
        recAssignNoSeat.add(1);
        console.log(`[VU ${vu}] [좌석없음404] ${blockLabel} — ${errMsg || '연석 가능 좌석 소진'} → 다음 순위`);
        break;
      } else if (status === 410) {
        // admissionToken 만료
        recAssignOtherFail.add(1);
        console.log(`[VU ${vu}] [토큰만료410] — ${errMsg || 'admissionToken 만료'}`);
        break;
      } else {
        // 기타 에러 (400: 세션 만료, ticketCount 오류 등)
        recAssignOtherFail.add(1);
        console.log(`[VU ${vu}] [배정실패${status}] ${blockLabel} — ${errMsg || code || '알 수 없는 오류'}`);
        break;
      }
    }

    if (assigned) break;
    sleep(0.2);
  }

  // 최종 결과 기록
  if (lastAssignRes) {
    // checkAndRecord handles error logging
    checkAndRecord(lastAssignRes, 'rec-seat-hold');
  }

  if (assigned) {
    recAssignSuccess.add(1);
    recSuccessRate.add(true);
  } else {
    recSuccessRate.add(false);
    console.log(`[VU ${vu}] [좌석배정실패] ${rankedBlocks.length}개 블럭 모두 시도 완료`);
  }

  sleep(1);
}

// ──────────────────────────────────────────────
// Phase metadata for summary
// ──────────────────────────────────────────────
const PHASE_META = {
  booking_options: { label: '매치옵션(추천ON)', method: 'POST', path: '/seat/matches/{matchId}/booking-options', service: 'seat' },
  queue_enter:     { label: '큐 진입',          method: 'POST', path: '/queue/matches/{matchId}/enter',           service: 'queue' },
  queue_status:    { label: '큐 폴링',          method: 'GET',  path: '/queue/matches/{matchId}/status',          service: 'queue' },
  rec_seat_entry:  { label: '추천 좌석 조회',   method: 'GET',  path: '/seat/matches/{matchId}/recommendations/seat-entry', service: 'seat' },
  rec_blocks:      { label: '추천 블럭 조회',   method: 'GET',  path: '/seat/matches/{matchId}/recommendations/blocks',     service: 'seat' },
  rec_assign:      { label: '좌석 배정 (순위별)', method: 'POST', path: '/seat/matches/{matchId}/recommendations/blocks/{blockId}/assign', service: 'seat' },
};

const SERVICE_META = {
  queue: { name: 'Queue',        port: 8081, color: '#3B82F6' },
  seat:  { name: 'Seat',         port: 8082, color: '#F59E0B' },
};

// ──────────────────────────────────────────────
// handleSummary
// ──────────────────────────────────────────────
export function handleSummary(data) {
  const m = data.metrics;

  // --- Collect phase data ---
  const phasesData = [];
  const serviceAgg = {};
  // Initialize service aggregation
  for (const svc of Object.keys(SERVICE_META)) {
    serviceAgg[svc] = { totalRequests: 0, phases: [], latencyValues: [] };
  }

  let overallTotal = 0;
  const overallStatusCodes = {};

  for (const phase of PHASES) {
    const statusCodes = {};
    let phaseTotal = 0;

    for (const code of STATUS_CODES) {
      const metricName = `phase_${phase}_${code}`;
      const count = m[metricName]?.values?.count || 0;
      if (count > 0) {
        statusCodes[code] = count;
      }
      phaseTotal += count;

      // Aggregate to overall
      overallStatusCodes[code] = (overallStatusCodes[code] || 0) + count;
    }

    const fiveXXMetric = `phase_${phase}_5xx`;
    const fiveXXCount = m[fiveXXMetric]?.values?.count || 0;
    // 5xx catch-all is already counted in individual 500/502/503
    // Only show it if there are 5xx codes not in our explicit list
    // We track it separately in statusCodes for display
    statusCodes['5xx_total'] = fiveXXCount;

    const latencyMetric = `phase_${phase}_latency`;
    const latencyVals = m[latencyMetric]?.values || {};
    const bizErrorMetric = `phase_${phase}_biz_error`;
    const bizErrorCount = m[bizErrorMetric]?.values?.count || 0;

    const successCount = (statusCodes[200] || 0) + (statusCodes[201] || 0);
    const successRate = phaseTotal > 0 ? (successCount / phaseTotal * 100).toFixed(1) : '0.0';

    const phaseInfo = {
      name: phase,
      label: PHASE_META[phase].label,
      method: PHASE_META[phase].method,
      path: PHASE_META[phase].path,
      service: PHASE_META[phase].service,
      total: phaseTotal,
      statusCodes: statusCodes,
      successRate: parseFloat(successRate),
      bizErrors: bizErrorCount,
      latency: {
        p50: (latencyVals['p(50)'] || 0).toFixed(1),
        p85: (latencyVals['p(85)'] || 0).toFixed(1),
        p90: (latencyVals['p(90)'] || 0).toFixed(1),
        p95: (latencyVals['p(95)'] || 0).toFixed(1),
        p99: (latencyVals['p(99)'] || 0).toFixed(1),
      },
    };

    phasesData.push(phaseInfo);
    overallTotal += phaseTotal;

    // Aggregate into service
    const svc = PHASE_META[phase].service;
    serviceAgg[svc].totalRequests += phaseTotal;
    serviceAgg[svc].phases.push(phaseInfo);
  }

  // --- Build services object (프론트엔드가 Object.entries()로 순회) ---
  const services = {};
  for (const svcKey of Object.keys(SERVICE_META)) {
    const meta = SERVICE_META[svcKey];
    const agg = serviceAgg[svcKey];
    if (agg.totalRequests === 0) continue; // 요청 없는 서비스 제외

    // Compute service-level latency from the service's phase latency trends
    const svcLatency = {};
    const percentiles = ['p50', 'p85', 'p90', 'p95', 'p99'];

    // Average the percentile values across phases weighted by request count
    for (const pct of percentiles) {
      let weightedSum = 0;
      let totalWeight = 0;
      for (const p of agg.phases) {
        const val = parseFloat(p.latency[pct]) || 0;
        weightedSum += val * p.total;
        totalWeight += p.total;
      }
      svcLatency[pct] = totalWeight > 0 ? (weightedSum / totalWeight).toFixed(1) : '0.0';
    }

    services[svcKey] = {
      name: meta.name,
      port: meta.port,
      color: meta.color,
      totalRequests: agg.totalRequests,
      phases: agg.phases.map(p => p.label).join(' → '),
      latency: svcLatency,
    };
  }

  // --- Overall latency ---
  const httpDuration = m.http_req_duration?.values || {};
  const overallLatency = {
    p50: (httpDuration['p(50)'] || 0).toFixed(1),
    p85: (httpDuration['p(85)'] || 0).toFixed(1),
    p90: (httpDuration['p(90)'] || 0).toFixed(1),
    p95: (httpDuration['p(95)'] || 0).toFixed(1),
    p99: (httpDuration['p(99)'] || 0).toFixed(1),
  };

  const rps = (m.http_reqs?.values?.rate || 0).toFixed(1);

  // --- Queue metrics ---
  const queueReady = m.queue_ready_count?.values?.count || 0;
  const queueFail = m.queue_fail_count?.values?.count || 0;
  const queueTotal = queueReady + queueFail;
  const queueSuccessRate = queueTotal > 0 ? (queueReady / queueTotal * 100).toFixed(1) : '0.0';

  // --- Recommendation metrics ---
  const assignSuccess = m.rec_assign_success?.values?.count || 0;
  const contention = m.rec_assign_contention?.values?.count || 0;
  const noSeat = m.rec_assign_no_seat?.values?.count || 0;
  const otherFail = m.rec_assign_other_fail?.values?.count || 0;
  const blocksEmptyCount = m.rec_blocks_empty?.values?.count || 0;
  const semiConsec = m.rec_semi_consecutive?.values?.count || 0;
  const realConsec = m.rec_real_consecutive?.values?.count || 0;
  const totalAttempts = assignSuccess + contention + noSeat + otherFail;
  const recSuccRate = totalAttempts > 0 ? (assignSuccess / totalAttempts * 100).toFixed(1) : '0.0';
  const contentionRate = totalAttempts > 0 ? (contention / totalAttempts * 100).toFixed(1) : '0.0';

  // Determine dominant seat type
  let seatTypeLabel = 'N/A';
  if (semiConsec > 0 || realConsec > 0) {
    seatTypeLabel = semiConsec > realConsec ? 'semi-consecutive' : 'consecutive';
  }

  // --- Build dashboard JSON ---
  const dashboard = {
    overall: {
      totalRequests: overallTotal,
      rps: parseFloat(rps),
      latency: overallLatency,
      statusCodes: overallStatusCodes,
    },
    services: services,
    phases: Object.fromEntries(phasesData.map(p => [p.name, p])),
    queue: {
      ready: queueReady,
      fail: queueFail,
      successRate: parseFloat(queueSuccessRate),
    },
    recommendation: {
      assignSuccess: assignSuccess,
      contention: contention,
      noSeatAvailable: noSeat,
      otherFail: otherFail,
      blocksEmpty: blocksEmptyCount,
      totalAttempts: totalAttempts,
      successRate: parseFloat(recSuccRate),
      contentionRate: parseFloat(contentionRate),
      seatType: {
        semiConsecutive: semiConsec,
        realConsecutive: realConsec,
        dominant: seatTypeLabel,
      },
    },
  };

  // --- Text summary ---
  const pct = (n, total) => total > 0 ? ((n / total) * 100).toFixed(1) : '0.0';

  const lines = [
    '',
    '================================================================================',
    '  K6 TEST SUMMARY - Recommendation Full Flow (추천선택)',
    '================================================================================',
    '',
    '  [Overall]',
    `    Total Requests : ${overallTotal}`,
    `    RPS            : ${rps}`,
    `    Latency p50    : ${overallLatency.p50} ms`,
    `    Latency p90    : ${overallLatency.p90} ms`,
    `    Latency p95    : ${overallLatency.p95} ms`,
    `    Latency p99    : ${overallLatency.p99} ms`,
    '',
    '  [Queue]',
    `    Ready  : ${queueReady}`,
    `    Fail   : ${queueFail}`,
    `    Success: ${queueSuccessRate}%`,
    '',
    '  [Recommendation Assign]',
    `    Success    : ${assignSuccess} (${recSuccRate}%)`,
    `    Contention : ${contention} (${contentionRate}%)`,
    `    No Seat    : ${noSeat}`,
    `    Other Fail : ${otherFail}`,
    `    Blocks Empty: ${blocksEmptyCount}`,
    `    Semi-Consecutive: ${semiConsec}  |  Real-Consecutive: ${realConsec}`,
    '',
    '  [Phase Breakdown]',
  ];

  for (const p of phasesData) {
    const codes = Object.entries(p.statusCodes)
      .filter(([k]) => k !== '5xx_total')
      .filter(([, v]) => v > 0)
      .map(([k, v]) => `${k}:${v}`)
      .join(' ');
    lines.push(`    ${p.label.padEnd(20)} | ${p.method.padEnd(4)} | total:${String(p.total).padStart(6)} | ${codes} | p95:${p.latency.p95}ms`);
  }

  lines.push('');
  lines.push('  [Services]');
  for (const svc of Object.values(services)) {
    lines.push(`    ${svc.name.padEnd(8)} | requests:${String(svc.totalRequests).padStart(6)} | p95:${svc.latency.p95}ms | p99:${svc.latency.p99}ms`);
  }

  lines.push('');
  lines.push('================================================================================');
  lines.push('');

  const textSummary = lines.join('\n');
  // [STATS_DASHBOARD] must be on a single line for frontend parsing
  const jsonStr = JSON.stringify(dashboard);

  return {
    'stdout': textSummary + '\n[STATS_DASHBOARD]' + jsonStr + '\n',
  };
}
