// Flow 공통 Phase별 메트릭 수집 + handleSummary 생성
// 모든 flow 스크립트에서 사용: queue/flow, seat/flow, recommendation/flow, order/flow

import { Counter, Trend } from 'k6/metrics';

const STATUS_CODES = [200, 201, 401, 403, 404, 409, 410, 429, 500, 502, 503];

const SERVICE_META = {
  'Auth-Guard': { port: 8080, color: '#22C55E' },
  'Queue':      { port: 8081, color: '#3B82F6' },
  'Seat':       { port: 8082, color: '#F59E0B' },
  'Order-Core': { port: 8083, color: '#A78BFA' },
};

// Phase → 서비스 매핑
const PHASE_SERVICE = {
  'booking-options': 'Seat', 'booking-options-on': 'Seat', 'booking-options-off': 'Seat',
  'queue-enter': 'Queue', 'queue-status': 'Queue',
  'rec-seat-entry': 'Seat', 'rec-blocks': 'Seat', 'rec-assign': 'Seat', 'rec-seat-hold': 'Seat',
  'seat-groups': 'Seat', 'section-blocks': 'Seat', 'seat-holds': 'Seat',
  'order-sheet': 'Order-Core', 'order-create': 'Order-Core', 'order-payment': 'Order-Core',
};

// Phase 한글 라벨
const PHASE_LABELS = {
  'booking-options': '매치옵션', 'booking-options-on': '매치옵션(ON)', 'booking-options-off': '매치옵션(OFF)',
  'queue-enter': '큐 진입', 'queue-status': '큐 폴링',
  'rec-seat-entry': '추천좌석진입', 'rec-blocks': '추천블럭조회', 'rec-assign': '좌석배정', 'rec-seat-hold': '좌석배정',
  'seat-groups': '포도알조회', 'section-blocks': '섹션블럭조회', 'seat-holds': '좌석선점',
  'order-sheet': '주문서조회', 'order-create': '주문생성', 'order-payment': '결제처리',
};

/**
 * Flow 메트릭 트래커 생성
 * @param {string[]} phases - Phase 이름 배열 (e.g., ['booking-options', 'queue-enter', ...])
 * @returns {{ recordPhase, createFlowSummary }}
 */
export function createFlowMetrics(phases) {
  // Phase별 k6 커스텀 메트릭 생성
  const counters = {};
  const trends = {};

  for (const phase of phases) {
    counters[phase] = {};
    for (const code of STATUS_CODES) {
      counters[phase][code] = new Counter(`phase_${phase.replace(/-/g,'_')}_${code}`);
    }
    counters[phase]['5xx'] = new Counter(`phase_${phase.replace(/-/g,'_')}_5xx`);
    trends[phase] = new Trend(`phase_${phase.replace(/-/g,'_')}_latency`);
  }

  /**
   * Phase 메트릭 기록
   */
  function recordPhase(phase, res) {
    const status = res.status;
    if (trends[phase]) trends[phase].add(res.timings.duration);
    if (counters[phase]) {
      if (counters[phase][status]) counters[phase][status].add(1);
      if (status >= 500 && status < 600 && counters[phase]['5xx']) counters[phase]['5xx'].add(1);
    }
  }

  /**
   * Flow handleSummary 생성
   * @param {string} flowName - Flow 이름 (e.g., 'order/flow')
   * @param {object} extraData - 추가 데이터 (queue, recommendation 등)
   */
  function createFlowSummary(flowName, extraData) {
    return function handleSummary(data) {
      const m = data.metrics;

      // Phase별 데이터 수집
      const phasesData = {};
      const serviceAgg = {};
      let overallTotal = 0;
      const overallStatusCodes = {};

      for (const phase of phases) {
        const phaseKey = phase.replace(/-/g, '_');
        let phaseTotal = 0;
        const statusCodes = {};

        for (const code of STATUS_CODES) {
          const count = m[`phase_${phaseKey}_${code}`]?.values?.count || 0;
          if (count > 0) statusCodes[String(code)] = count;
          phaseTotal += count;
          overallStatusCodes[String(code)] = (overallStatusCodes[String(code)] || 0) + count;
        }

        const latVals = m[`phase_${phaseKey}_latency`]?.values || {};
        const successCount = (statusCodes['200'] || 0) + (statusCodes['201'] || 0);
        const successRate = phaseTotal > 0 ? parseFloat(((successCount / phaseTotal) * 100).toFixed(1)) : 0;

        const svc = PHASE_SERVICE[phase] || 'Unknown';
        const label = PHASE_LABELS[phase] || phase;

        phasesData[phase] = {
          name: phase, label, service: svc,
          method: phase.includes('enter') || phase.includes('create') || phase.includes('payment') || phase.includes('assign') || phase.includes('hold') || phase.includes('booking') ? 'POST' : 'GET',
          total: phaseTotal, statusCodes, successRate,
          latency: {
            avg: +(latVals.avg || 0).toFixed(1), min: +(latVals.min || 0).toFixed(1), max: +(latVals.max || 0).toFixed(1),
            p50: +(latVals['p(50)'] || latVals.med || 0).toFixed(1),
            p85: +(latVals['p(85)'] || 0).toFixed(1), p90: +(latVals['p(90)'] || 0).toFixed(1),
            p95: +(latVals['p(95)'] || 0).toFixed(1), p99: +(latVals['p(99)'] || 0).toFixed(1),
          },
        };

        overallTotal += phaseTotal;

        // 서비스별 집계
        if (!serviceAgg[svc]) serviceAgg[svc] = { totalRequests: 0, phases: [], latencyValues: [] };
        serviceAgg[svc].totalRequests += phaseTotal;
        serviceAgg[svc].phases.push(label);
        if (latVals.avg) serviceAgg[svc].latencyValues.push({ avg: latVals.avg, total: phaseTotal, vals: latVals });
      }

      // 서비스별 데이터 빌드 (4개 전부)
      const services = {};
      for (const [svcName, meta] of Object.entries(SERVICE_META)) {
        const agg = serviceAgg[svcName];
        if (!agg || agg.totalRequests === 0) {
          services[svcName.toLowerCase().replace(/-/g, '')] = {
            name: svcName, port: meta.port, color: meta.color, totalRequests: 0, phases: '',
            latency: { avg: 0, p50: 0, p85: 0, p90: 0, p95: 0, p99: 0 },
          };
          continue;
        }

        // 가중 평균 latency
        const svcLat = {};
        for (const pct of ['avg', 'p50', 'p85', 'p90', 'p95', 'p99']) {
          const pctKey = pct === 'avg' ? 'avg' : pct === 'p50' ? 'p(50)' : `p(${pct.slice(1)})`;
          let wSum = 0, wTotal = 0;
          for (const lv of agg.latencyValues) {
            const val = pctKey === 'avg' ? (lv.avg || 0) : (lv.vals[pctKey] || lv.vals.med || 0);
            wSum += val * lv.total;
            wTotal += lv.total;
          }
          svcLat[pct] = wTotal > 0 ? +(wSum / wTotal).toFixed(1) : 0;
        }

        services[svcName.toLowerCase().replace(/-/g, '')] = {
          name: svcName, port: meta.port, color: meta.color,
          totalRequests: agg.totalRequests, phases: agg.phases.join(' → '),
          latency: svcLat,
        };
      }

      // Overall latency
      const httpD = m.http_req_duration?.values || {};
      const overallLatency = {
        avg: +(httpD.avg || 0).toFixed(1), min: +(httpD.min || 0).toFixed(1), max: +(httpD.max || 0).toFixed(1),
        p50: +(httpD['p(50)'] || httpD.med || 0).toFixed(1),
        p85: +(httpD['p(85)'] || 0).toFixed(1), p90: +(httpD['p(90)'] || 0).toFixed(1),
        p95: +(httpD['p(95)'] || 0).toFixed(1), p99: +(httpD['p(99)'] || 0).toFixed(1),
      };
      const rps = +(m.http_reqs?.values?.rate || 0).toFixed(1);

      // Dashboard JSON
      const dashboard = {
        overall: { totalRequests: overallTotal, rps, latency: overallLatency, statusCodes: overallStatusCodes },
        services, phases: phasesData,
        ...(extraData || {}),
      };

      // 텍스트 요약
      const pad = (s, len) => String(s).padStart(len);
      const fmt = (n) => typeof n === 'number' ? n.toLocaleString() : String(n);
      const lines = [
        '', '=' .repeat(80),
        `  K6 테스트 결과: ${flowName}`,
        '='.repeat(80), '',
        `  총 요청: ${fmt(overallTotal)}  |  RPS: ${rps}  |  P95: ${overallLatency.p95}ms  |  P99: ${overallLatency.p99}ms`,
        '',
      ];

      // Phase별 표
      lines.push('  [ Phase별 상세 ]');
      lines.push('  ' + '-'.repeat(76));
      for (const phase of phases) {
        const p = phasesData[phase];
        if (!p || p.total === 0) continue;
        const codes = Object.entries(p.statusCodes).map(([c, n]) => `${c}:${n}`).join(' ');
        lines.push(`  ${p.label.padEnd(16)} | ${p.service.padEnd(10)} | ${pad(p.total, 5)}건 | ${pad(p.successRate, 5)}% | Avg:${pad(p.latency.avg, 4)}ms P95:${pad(p.latency.p95, 4)}ms P99:${pad(p.latency.p99, 4)}ms | ${codes}`);
      }
      lines.push('');

      // 서비스별 표
      lines.push('  [ 서비스별 ]');
      for (const [, svc] of Object.entries(services)) {
        if (svc.totalRequests === 0) continue;
        lines.push(`  ${svc.name.padEnd(12)} :${svc.port} | ${pad(svc.totalRequests, 5)}건 | P95:${pad(svc.latency.p95, 4)}ms P99:${pad(svc.latency.p99, 4)}ms`);
      }
      lines.push('');
      lines.push('='.repeat(80));
      lines.push('');
      lines.push('[STATS_DASHBOARD]' + JSON.stringify(dashboard));

      return { 'stdout': lines.join('\n') };
    };
  }

  return { recordPhase, createFlowSummary };
}
