// k6 Script - CDN Traffic Macro (실시간 접속자 시뮬레이션)
// 목적: CloudFront 실시간 로그 파이프라인에 서로 다른 클라이언트처럼 보이는
//       트래픽을 주입해 대시보드 (HyperLogLog 유니크 방문자) 숫자를 증가시킨다.
//
// 원리: k6 pod 의 실제 source IP 는 NAT gateway 로 고정되므로
//       `X-Client-IP` 헤더에 랜덤 IPv4 를 실어 보낸다. Lambda 가 이 헤더를
//       우선해 카운트하도록 수정되면 VU 마다 다른 유니크 IP 로 집계된다.
//
// 사용:
//   k6 run scripts/cdn/traffic-macro.js
//     -e VUS=50 -e DURATION=3m
//     -e TARGET_PATH=/healthz
//     -e UNIQUE_IPS=500

import {
  http, sleep,
  BASE_URL, VUS, DURATION,
  generateOptions, checkAndRecord, createSummaryHandler,
} from '../common/base.js';

// /load-test prefix 안 쓰고 CDN 통과용 path 직접 지정
const TARGET_URL = __ENV.TARGET_URL || 'https://api.staging.example.com';
const TARGET_PATH = __ENV.TARGET_PATH || '/healthz';

// 전체 유니크 IP 풀 크기 (VU 간 공유)
const UNIQUE_IPS = parseInt(__ENV.UNIQUE_IPS) || 500;

// 미리 IP 풀 생성 (init 단계에서 한 번만)
const ipPool = (function buildPool() {
  const pool = new Array(UNIQUE_IPS);
  for (let i = 0; i < UNIQUE_IPS; i++) {
    // 203.0.113.0/24 는 TEST-NET-3 (RFC 5737) — 실제 할당 안 된 테스트 대역
    // 데모용이라 실제 트래픽 혼동 방지
    const a = 203;
    const b = 0;
    const c = 113 + Math.floor(i / 254);
    const d = 1 + (i % 254);
    pool[i] = `${a}.${b}.${c}.${d}`;
  }
  return pool;
})();

export const options = generateOptions(VUS, DURATION);

export default function () {
  // VU 별로 풀에서 랜덤하게 IP 선택 (유니크 카운트 다양성)
  const ip = ipPool[Math.floor(Math.random() * ipPool.length)];

  const url = `${TARGET_URL}${TARGET_PATH}`;

  const res = http.get(url, {
    headers: {
      'X-Client-IP': ip,
      'User-Agent': `k6-cdn-macro/1.0 vu=${__VU}`,
    },
    tags: { name: 'cdn-macro' },
  });

  checkAndRecord(res, 'cdn-macro');

  // 0.5~1.5s 랜덤 슬립 (진짜 유저 리듬처럼)
  sleep(Math.random() + 0.5);
}

export const handleSummary = createSummaryHandler('cdn', 'traffic-macro');
