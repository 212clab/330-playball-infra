// k6 Base Script - Common utilities for all test scripts
import httpModule from 'k6/http';
import { check, sleep as k6Sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

// Re-export k6 modules so scripts can import everything from base.js
export const http = httpModule;
export const sleep = k6Sleep;
export { check };

// Custom metrics
export const errorRate = new Rate('errors');
export const apiLatency = new Trend('api_latency');
export const businessOKTransactions = new Counter('business_ok_transactions');

// Status code counters (개별 수집)
export const status200 = new Counter('status_200');
export const status201 = new Counter('status_201');
export const status2xx = new Counter('status_2xx_other');
export const status401 = new Counter('status_401');
export const status403 = new Counter('status_403');
export const status404 = new Counter('status_404');
export const status409 = new Counter('status_409');
export const status410 = new Counter('status_410');
export const status429 = new Counter('status_429');
export const status4xx = new Counter('status_4xx_other');
export const status500 = new Counter('status_500');
export const status502 = new Counter('status_502');
export const status503 = new Counter('status_503');
export const status5xx = new Counter('status_5xx_other');
export const bizErrorCodes = new Counter('biz_error_codes');

// Environment variables
const TARGET_URL = __ENV.TARGET_URL || 'https://api.staging.example.com';
const LOADTEST_PREFIX = '/load-test';
export const BASE_URL = TARGET_URL + LOADTEST_PREFIX;
export const VUS = parseInt(__ENV.VUS) || 100;
export const DURATION = __ENV.DURATION || '1m';
export const VERBOSE = __ENV.VERBOSE === 'true';
export const LOG_SAMPLE_RATE = parseInt(__ENV.LOG_SAMPLE_RATE) || 10;

export function getRequestData() {
  try { return JSON.parse(__ENV.REQUEST_DATA || '[]'); } catch (e) { return []; }
}

// SharedArray for large token sets (memory efficient)
import { SharedArray } from 'k6/data';

let _authTokensCache = null;

export function getAuthTokens() {
  if (_authTokensCache !== null) return _authTokensCache;

  // Large token sets: load from file using SharedArray
  const tokenFile = __ENV.AUTH_TOKENS_FILE;
  if (tokenFile) {
    _authTokensCache = new SharedArray('auth-tokens', function() {
      return JSON.parse(open(tokenFile));
    });
    return _authTokensCache;
  }

  // Small token sets: parse from env var
  try {
    _authTokensCache = JSON.parse(__ENV.AUTH_TOKENS || '[]');
  } catch (e) {
    _authTokensCache = [];
  }
  return _authTokensCache;
}

export function getCycledItem(arr, vu) {
  if (!arr || arr.length === 0) return null;
  return arr[(vu - 1) % arr.length];
}

// iter 별로 다른 index 반환 — duration 모드에서 VU 가 반복 실행할 때 매 iter 마다 다른 토큰/데이터 로테이션
// totalVus 기본값 VUS. __VU=1..totalVus, __ITER=0..∞
export function getCycledItemByIter(arr, vu, iter, totalVus) {
  if (!arr || arr.length === 0) return null;
  const step = totalVus || VUS || 1;
  const idx = ((vu - 1) + iter * step) % arr.length;
  return arr[idx];
}

// Istio rate-limit 우회용 내부 키 (staging/dev 에서 envoy lua 필터가 이 헤더로 bypass 판단)
const INTERNAL_API_KEY = __ENV.INTERNAL_API_KEY || '';

function withInternalKey(headers) {
  if (INTERNAL_API_KEY) headers['X-Internal-Api-Key'] = INTERNAL_API_KEY;
  return headers;
}

export function getAuthHeader(tokens, vu, mode) {
  if (!tokens || tokens.length === 0) return withInternalKey({});
  let token = mode === 'single' ? tokens[0] : getCycledItem(tokens, vu);
  return withInternalKey({ 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' });
}

// duration 모드에서 매 iter 마다 다른 토큰 사용 (큐 재진입 방지)
export function getAuthHeaderByIter(tokens, vu, iter, totalVus, mode) {
  if (!tokens || tokens.length === 0) return withInternalKey({});
  let token = mode === 'single' ? tokens[0] : getCycledItemByIter(tokens, vu, iter, totalVus);
  return withInternalKey({ 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' });
}

export function generateOptions(vus, duration) {
  const commonOpts = {
    summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(85)', 'p(90)', 'p(95)', 'p(99)'],
    thresholds: { http_req_duration: ['p(95)<30000', 'p(99)<60000'], errors: ['rate<0.5'] },  // 30초/1분
  };

  // STAGES_JSON 환경변수 = ramping-vus 스케줄 (stress / spike / soak 등)
  // 형식: [{"duration":"2m","target":500}, {"duration":"3m","target":1000}, ...]
  const stagesJson = __ENV.STAGES_JSON;
  if (stagesJson) {
    try {
      const stages = JSON.parse(stagesJson);
      if (Array.isArray(stages) && stages.length > 0) {
        return {
          ...commonOpts,
          scenarios: {
            load_test: {
              executor: 'ramping-vus',
              startVUs: parseInt(__ENV.START_VUS) || 0,
              stages: stages,
              gracefulRampDown: '10s',
            }
          }
        };
      }
    } catch (e) {
      // invalid JSON → fallback 아래 경로
    }
  }

  // "1x" = VU당 1회 실행 (iterations 모드)
  if (duration === '1x') {
    return { ...commonOpts, scenarios: { load_test: { executor: 'shared-iterations', vus: vus, iterations: vus } } };
  }
  return { ...commonOpts, scenarios: { load_test: { executor: 'constant-vus', vus: vus, duration: duration } } };
}

export function hasBusinessSuccessCode(res) {
  if (!res || !res.body) return false;
  try { const p = JSON.parse(res.body); return p && (p.code === 'OK' || p.code === 'CREATED'); }
  catch (e) { return /"code"\s*:\s*"(OK|CREATED)"/.test(res.body); }
}

// 에러 로깅용 카운터 (VU별 첫 N개만 상세 출력)
const errorLogCount = {};
const MAX_ERROR_LOGS_PER_VU = 3;

export function checkAndRecord(res, name, url) {
  const success = check(res, { [`${name} status 2xx`]: (r) => r.status >= 200 && r.status < 300 });
  const businessSuccess = hasBusinessSuccessCode(res);

  // 실시간 통계용 로그 (모든 요청)
  console.log(`${name} Status: ${res.status} D:${res.timings.duration.toFixed(0)}ms`);

  errorRate.add(!success);
  apiLatency.add(res.timings.duration);
  businessOKTransactions.add(businessSuccess ? 1 : 0, { name });

  // 상태코드별 개별 수집
  const sc = res.status;
  if (sc === 200)      status200.add(1);
  else if (sc === 201) status201.add(1);
  else if (sc >= 200 && sc < 300) status2xx.add(1);
  else if (sc === 401) status401.add(1);
  else if (sc === 403) status403.add(1);
  else if (sc === 404) status404.add(1);
  else if (sc === 409) status409.add(1);
  else if (sc === 410) status410.add(1);
  else if (sc === 429) status429.add(1);
  else if (sc >= 400 && sc < 500) status4xx.add(1);
  else if (sc === 500) status500.add(1);
  else if (sc === 502) status502.add(1);
  else if (sc === 503) status503.add(1);
  else if (sc >= 500)  status5xx.add(1);

  // 비즈니스 에러코드 수집
  if (sc >= 400) {
    try { const b = JSON.parse(res.body); if (b && b.code) bizErrorCodes.add(1, { code: b.code }); }
    catch (e) { /* non-JSON */ }
  }

  // 실패 시 상세 로깅
  if (!success) {
    const truncate = (str, len) => str && str.length > len ? str.substring(0, len) + '...' : str;

    // API 에러 응답에서 message 파싱 (ApiResult 포맷: {"code":"CLIENT_ERROR","message":"..."})
    let errMsg = '';
    let errCode = '';
    try {
      const errBody = JSON.parse(res.body);
      errMsg = errBody.message || '';
      errCode = errBody.code || '';
    } catch (e) { /* non-JSON (CDN 등) */ }

    // 간결한 에러 로그 (대시보드 파싱용)
    const msgPart = errMsg ? ` | ${errMsg}` : (res.body ? ` | ${truncate(res.body, 100)}` : '');
    console.log(`[FAIL] ${name} | Status: ${sc}${msgPart}`);

    // 429 디버깅: CDN vs App 구분
    if (sc === 429) {
      const h = res.headers || {};
      const server = h['Server'] || h['server'] || '-';
      const via = h['Via'] || h['via'] || '-';
      const xCache = h['X-Cache'] || h['x-cache'] || '-';
      const cfReqId = h['X-Amz-Cf-Id'] || h['x-amz-cf-id'] || '-';
      console.log(`[429-DEBUG] ${name} | Server: ${server} | Via: ${via} | X-Cache: ${xCache} | CF-Id: ${cfReqId}`);
    }

    // VU별 상세 로그 (첫 N개만)
    const vuKey = `vu_${__VU}`;
    errorLogCount[vuKey] = (errorLogCount[vuKey] || 0) + 1;
    if (errorLogCount[vuKey] <= MAX_ERROR_LOGS_PER_VU) {
      console.log(`[ERR ${sc}] VU:${__VU} ${name} — ${errMsg || truncate(res.body, 200) || '(empty body)'}`);
    } else if (errorLogCount[vuKey] === MAX_ERROR_LOGS_PER_VU + 1) {
      console.log(`[VU:${__VU}] 추가 에러 로그 생략됨`);
    }
  }

  return success && businessSuccess;
}

let requestCounter = 0;
export function logRequest(method, url, body, headers, res) {
  requestCounter++;
  if (!VERBOSE) return;
  if (requestCounter % LOG_SAMPLE_RATE !== 0) return;
  const truncate = (str, len) => str && str.length > len ? str.substring(0, len) + '...' : str;
  console.log(`\n===== Request #${requestCounter} [VU:${__VU}] =====`);
  console.log(`${method} ${url}`);
  if (body) console.log(`Body: ${truncate(JSON.stringify(body), 200)}`);
  console.log(`Status: ${res.status}`);
  console.log(`Duration: ${res.timings.duration.toFixed(0)}ms`);
  if (res.status < 200 || res.status >= 300) console.log(`[NON-2XX] Response: ${truncate(res.body, 300)}`);
  console.log(`==============================\n`);
}

// Summary handler - 한글 결과 출력
export function createSummaryHandler(service, endpoint) {
  return function handleSummary(data) {
    const m = data.metrics;
    const cnt = (n) => m[n]?.values?.count || 0;

    const s200=cnt('status_200'), s201=cnt('status_201'), s2xxO=cnt('status_2xx_other');
    const s401=cnt('status_401'), s403=cnt('status_403'), s404=cnt('status_404');
    const s409=cnt('status_409'), s410=cnt('status_410'), s429=cnt('status_429'), s4xxO=cnt('status_4xx_other');
    const s500=cnt('status_500'), s502=cnt('status_502'), s503=cnt('status_503'), s5xxO=cnt('status_5xx_other');
    const totalOK = s200+s201+s2xxO;
    const total4xx = s401+s403+s404+s409+s410+s429+s4xxO;
    const total5xx = s500+s502+s503+s5xxO;
    const total = totalOK+total4xx+total5xx;

    const d = m.http_req_duration?.values || {};
    const rps = +(m.http_reqs?.values?.rate||0).toFixed(1);
    const errRate = total > 0 ? (((total4xx+total5xx)/total)*100).toFixed(1) : '0.0';
    const successRate = total > 0 ? ((totalOK/total)*100).toFixed(1) : '0.0';

    // 서비스 매핑
    const svcMap = {
      'auth': {name:'Auth-Guard',port:8080,color:'#22C55E'},
      'queue': {name:'Queue',port:8081,color:'#3B82F6'},
      'seat': {name:'Seat',port:8082,color:'#F59E0B'},
      'recommendation': {name:'Seat',port:8082,color:'#F59E0B'},
      'order': {name:'Order-Core',port:8083,color:'#A78BFA'},
    };
    const si = svcMap[service] || {name:service,port:0,color:'#60A5FA'};
    const svcKey = si.name.toLowerCase().replace(/[^a-z]/g,'-');

    const statusCodes = {
      '200':s200,'201':s201,'2xx_other':s2xxO,
      '401':s401,'403':s403,'404':s404,'409':s409,'410':s410,'429':s429,'4xx_other':s4xxO,
      '500':s500,'502':s502,'503':s503,'5xx_other':s5xxO, total
    };

    const fmt = (n) => n.toLocaleString();
    const pad = (s, len) => s.toString().padStart(len);

    const lines = [
      '',
      '================================================================================',
      `                         K6 테스트 결과: ${service}/${endpoint}`,
      '================================================================================',
      '',
      '[ 요청 통계 ]',
      `  총 요청 수      : ${fmt(total)}`,
      `  처리량 (RPS)    : ${rps} req/s`,
      `  성공률          : ${successRate}%`,
      '',
      '[ 응답 상태 ]',
      `  2xx (성공)      : ${pad(fmt(totalOK), 8)}  (${((totalOK/total||0)*100).toFixed(1)}%)`,
      `  4xx (클라이언트): ${pad(fmt(total4xx), 8)}  (${((total4xx/total||0)*100).toFixed(1)}%)`,
      `  5xx (서버)      : ${pad(fmt(total5xx), 8)}  (${((total5xx/total||0)*100).toFixed(1)}%)`,
      '',
      '[ 응답 시간 ]',
      `  평균            : ${pad((d.avg||0).toFixed(0), 6)} ms`,
      `  P50 (중앙값)    : ${pad((d['p(50)']||d.med||0).toFixed(0), 6)} ms`,
      `  P90             : ${pad((d['p(90)']||0).toFixed(0), 6)} ms`,
      `  P95             : ${pad((d['p(95)']||0).toFixed(0), 6)} ms`,
      `  P99             : ${pad((d['p(99)']||0).toFixed(0), 6)} ms`,
      '',
    ];

    // 상세 상태코드 (0이 아닌 것만)
    const details = [];
    if (s200 > 0) details.push(`200: ${fmt(s200)}`);
    if (s201 > 0) details.push(`201: ${fmt(s201)}`);
    if (s401 > 0) details.push(`401: ${fmt(s401)}`);
    if (s403 > 0) details.push(`403: ${fmt(s403)}`);
    if (s404 > 0) details.push(`404: ${fmt(s404)}`);
    if (s409 > 0) details.push(`409: ${fmt(s409)}`);
    if (s410 > 0) details.push(`410: ${fmt(s410)}`);
    if (s429 > 0) details.push(`429: ${fmt(s429)}`);
    if (s500 > 0) details.push(`500: ${fmt(s500)}`);
    if (s502 > 0) details.push(`502: ${fmt(s502)}`);
    if (s503 > 0) details.push(`503: ${fmt(s503)}`);

    if (details.length > 0) {
      lines.push('[ 상세 상태코드 ]');
      lines.push(`  ${details.join('  |  ')}`);
      lines.push('');
    }

    lines.push('================================================================================');
    lines.push('');

    const lat = {
      avg: +(d.avg||0).toFixed(0), p50: +(d['p(50)']||d.med||0).toFixed(0),
      p85: +(d['p(85)']||0).toFixed(0), p90: +(d['p(90)']||0).toFixed(0),
      p95: +(d['p(95)']||0).toFixed(0), p99: +(d['p(99)']||0).toFixed(0),
    };
    const dashboard = {
      overall: { totalRequests: total, rps, latency: lat, statusCodes, successRate: +successRate, errorRate: +errRate },
      services: { [svcKey]: { name: si.name, port: si.port, color: si.color, totalRequests: total, phases: [endpoint], latency: lat } },
    };

    lines.push('[STATS_DASHBOARD]' + JSON.stringify(dashboard));
    return { 'stdout': lines.join('\n') };
  };
}
