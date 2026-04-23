// ==========================================
// Live Statistics Dashboard
// ==========================================

const svcColors = {'Queue':'#3B82F6','Seat':'#F59E0B','Order-Core':'#A78BFA','Auth-Guard':'#22C55E'};
const svcPorts = {'Queue':8081,'Seat':8082,'Order-Core':8083,'Auth-Guard':8080};

// P99 응답 시간 분석 가이드
function getLatencyAnalysisTip() {
    return `P99 응답 시간 분석 가이드

[지연 위치 파악]
1. Istio 대시보드 > Service 선택 > Request Duration 확인
2. 어느 서비스에서 지연 발생하는지 확인

[서비스별 점검 포인트]
- Auth-Guard: JWT 검증, 토큰 캐시, Redis 연결
- Queue: Redis 큐 처리, 동시성 제어, 락 경합
- Seat: DB 쿼리 성능, 인덱스, 커넥션 풀
- Order: 외부 결제 API, 트랜잭션 시간

[확인 방법]
1. Grafana > k6 대시보드에서 P99 추이 확인
2. 특정 시점에 급등 시 해당 시간대 로그 분석
3. Prometheus 쿼리:
   histogram_quantile(0.99,
     sum(rate(istio_request_duration_ms_bucket[1m]))
     by (destination_service_name, le))

[흔한 원인]
- Cold start / Pod 스케일링
- DB 커넥션 풀 부족
- GC (Garbage Collection)
- 네트워크 지연 (cross-AZ)`;
}

// HTTP 상태 코드 설명 및 점검 사항
function getStatusCodeTooltip(code) {
    const tooltips = {
        '200': '200 OK - 요청 성공\n정상적인 응답입니다.',
        '201': '201 Created - 리소스 생성됨\n새 리소스가 성공적으로 생성되었습니다.',
        '401': '401 Unauthorized - 인증 실패\n점검: 토큰 만료, 잘못된 자격증명, Authorization 헤더 누락',
        '403': '403 Forbidden - 권한 없음\n점검: 사용자 권한, 리소스 접근 권한, IP 차단 여부',
        '404': '404 Not Found - 리소스 없음\n점검: URL 경로, 리소스 ID, 삭제된 데이터 여부',
        '409': '409 Conflict - 충돌\n점검: 중복 요청, 동시성 문제, 이미 처리된 요청',
        '410': '410 Gone - 리소스 삭제됨\n점검: 만료된 리소스, 큐 타임아웃, 세션 종료',
        '429': '429 Too Many Requests - 요청 초과\n점검: Rate Limit 설정, CDN 제한, API 쓰로틀링',
        '500': '500 Internal Server Error - 서버 오류\n점검: 서버 로그, 애플리케이션 예외, DB 연결',
        '502': '502 Bad Gateway - 게이트웨이 오류\n점검: 업스트림 서버 상태, 로드밸런서, 네트워크',
        '503': '503 Service Unavailable - 서비스 불가\n점검: 서버 과부하, 유지보수 모드, Pod 상태'
    };
    return tooltips[code] || `HTTP ${code}`;
}

let currentLiveTab = 'overview';
let liveStatsInterval = null;

// Live stats tracker
const liveStats = {
    codes: {}, total: 0, startTime: null,
    services: {},   // { 'Queue': { total, codes, success, durations:[] } }
    endpoints: {},  // { 'queue-enter': { total, codes, success, durations:[] } }
    errors: [],
    reset() {
        this.codes = {}; this.total = 0; this.startTime = Date.now();
        this.services = {}; this.endpoints = {}; this.errors = [];
    },
    record(statusCode, endpoint, duration) {
        const key = String(statusCode);
        this.codes[key] = (this.codes[key] || 0) + 1;
        this.total++;
        if (endpoint) {
            if (!this.endpoints[endpoint]) this.endpoints[endpoint] = { total:0, codes:{}, success:0, durations:[] };
            this.endpoints[endpoint].total++;
            this.endpoints[endpoint].codes[key] = (this.endpoints[endpoint].codes[key] || 0) + 1;
            if (statusCode >= 200 && statusCode < 300) this.endpoints[endpoint].success++;
            if (duration > 0) this.endpoints[endpoint].durations.push(duration);
            const svc = epToService[endpoint];
            if (svc) {
                if (!this.services[svc]) this.services[svc] = { total:0, codes:{}, success:0, tps:0, durations:[] };
                this.services[svc].total++;
                this.services[svc].codes[key] = (this.services[svc].codes[key] || 0) + 1;
                if (statusCode >= 200 && statusCode < 300) this.services[svc].success++;
                if (duration > 0) this.services[svc].durations.push(duration);
            }
        }
    },
    recordError(endpoint, status, body) {
        if (this.errors.length < 500) {
            this.errors.push({ endpoint: endpoint||'unknown', status, body: (body||'').substring(0,300), time: new Date().toLocaleTimeString() });
        }
    },
    getSvcStats(name) {
        const d = this.services[name];
        if (!d) return null;
        const elapsed = this.startTime ? ((Date.now() - this.startTime) / 1000) : 1;
        const dur = d.durations;
        return {
            total: d.total, success: d.success, codes: d.codes,
            rps: (d.total / elapsed).toFixed(1),
            tps: (d.success / elapsed).toFixed(1),
            successRate: d.total > 0 ? ((d.success/d.total)*100).toFixed(1) : '0',
            avg: dur.length > 0 ? (dur.reduce((a,b)=>a+b,0)/dur.length).toFixed(0) : '-',
            p50: dur.length > 0 ? percentile(dur,50).toFixed(0) : '-',
            p85: dur.length > 0 ? percentile(dur,85).toFixed(0) : '-',
            p90: dur.length > 0 ? percentile(dur,90).toFixed(0) : '-',
            p95: dur.length > 0 ? percentile(dur,95).toFixed(0) : '-',
            p99: dur.length > 0 ? percentile(dur,99).toFixed(0) : '-',
        };
    }
};

// Parse status/endpoint/duration from k6 log
function parseLogStatus(message) {
    const msgMatch = message.match(/msg="([^"]+)"/);
    const actualMsg = msgMatch ? msgMatch[1] : message;
    // "booking-options Status: 200 D:45ms"
    const m = actualMsg.match(/([\w-]+)\s+Status:\s*(\d{3})(?:\s+D:(\d+)ms)?/i);
    if (m) return { code: parseInt(m[2]), endpoint: m[1], duration: m[3] ? parseInt(m[3]) : 0 };
    const m2 = actualMsg.match(/Status:\s*(\d{3})(?:\s+D:(\d+)ms)?/i);
    if (m2) return { code: parseInt(m2[1]), endpoint: null, duration: m2[2] ? parseInt(m2[2]) : 0 };
    return null;
}

// Called from WebSocket message handler to update live stats
function updateLiveStatsFromLog(message) {
    const parsed = parseLogStatus(message);
    if (parsed) {
        liveStats.record(parsed.code, parsed.endpoint, parsed.duration || 0);
    }
    // Check for error responses - [FAIL] endpoint | Status: 500 | message (message optional)
    const failMatch = message.match(/\[FAIL\]\s*([\w-]+)\s*\|\s*Status:\s*(\d{3})(?:\s*\|\s*(.*))?/);
    if (failMatch) {
        liveStats.recordError(failMatch[1], parseInt(failMatch[2]), (failMatch[3] || '').trim());
    }
    // Also capture [ERR xxx] format for detailed errors
    const errMatch = message.match(/\[ERR\s+(\d{3})\]\s*VU:\d+\s*([\w-]+)\s*[—-]\s*(.*)/);
    if (errMatch) {
        liveStats.recordError(errMatch[2], parseInt(errMatch[1]), errMatch[3].trim());
    }
}

function startLiveStats() {
    liveStats.reset();
    const dot = document.getElementById('statsLiveDot');
    const modeLabel = document.getElementById('statsModeLabel');
    const headerTitle = document.getElementById('statsHeaderTitle');

    if (typeof isLocalMode !== 'undefined' && isLocalMode) {
        if (dot) dot.style.display = 'inline';
        if (modeLabel) { modeLabel.textContent = 'LOCAL'; modeLabel.className = 'stats-mode-badge local'; modeLabel.style.display = 'inline'; }
        if (headerTitle) headerTitle.textContent = '실시간 통계';
    } else {
        if (dot) dot.style.display = 'none';
        if (modeLabel) { modeLabel.textContent = '클러스터'; modeLabel.className = 'stats-mode-badge cluster'; modeLabel.style.display = 'inline'; }
        if (headerTitle) headerTitle.textContent = '테스트 결과 통계';
    }
    renderLiveStatsDashboard();
    liveStatsInterval = setInterval(renderLiveStatsDashboard, 1000);
}

function stopLiveStats() {
    if (liveStatsInterval) { clearInterval(liveStatsInterval); liveStatsInterval = null; }
    const dot = document.getElementById('statsLiveDot');
    if (dot) dot.style.display = 'none';
}

function latencyColorClass(ms) {
    const n = parseFloat(ms);
    if (isNaN(n)) return 'muted';
    if (n <= 200) return 'green';
    if (n <= 500) return 'yellow';
    return 'red';
}

function renderLiveStatsDashboard() {
    const content = document.getElementById('statsDashboardContent');
    if (!content) return;

    const total = liveStats.total;
    const elapsed = liveStats.startTime ? ((Date.now() - liveStats.startTime) / 1000) : 1;
    const rps = total > 0 ? (total / elapsed).toFixed(1) : '0.0';
    const codes = liveStats.codes;
    const total2xx = Object.entries(codes).filter(([c])=>c.startsWith('2')).reduce((s,[,v])=>s+v,0);
    const total4xx = Object.entries(codes).filter(([c])=>c.startsWith('4')).reduce((s,[,v])=>s+v,0);
    const total5xx = Object.entries(codes).filter(([c])=>c.startsWith('5')).reduce((s,[,v])=>s+v,0);
    const act = (v) => v === currentLiveTab ? 'stats-view active' : 'stats-view';

    function sc(code,label,count,clr){const p=total>0?((count/total)*100).toFixed(1):'0.0';const h=count>0;return '<div class="stats-card '+(h?'bg-'+clr:'')+'"><div class="stats-card-label">'+code+' '+label+'</div><div class="stats-card-value '+(h?'clr-'+clr:'clr-muted')+'">'+fmtNum(count)+'</div><div class="stats-card-sub">'+p+'%</div></div>';}

    const isCluster = typeof isLocalMode === 'undefined' || !isLocalMode;
    const clusterNotice = isCluster ? '<div class="stats-mode-note">클러스터 모드: 로그 기반 부분 통계. 전체 결과는 k6 Summary 참고.</div>' : '';

    // 전체 duration 수집 (P95/P99 계산용)
    const allDurations = [];
    Object.values(liveStats.endpoints).forEach(ep => { if (ep.durations) allDurations.push(...ep.durations); });
    const overallP95 = allDurations.length > 0 ? percentile(allDurations, 95).toFixed(0) : '-';
    const overallP99 = allDurations.length > 0 ? percentile(allDurations, 99).toFixed(0) : '-';
    const overallAvg = allDurations.length > 0 ? (allDurations.reduce((a,b)=>a+b,0)/allDurations.length).toFixed(0) : '-';

    // Overview tab
    let html = clusterNotice + '<div class="'+act('overview')+'" id="statsView-overview">'
      +'<div class="stats-overview-grid">'
      +'<div class="stats-card"><div class="stats-card-label">총 요청</div><div class="stats-card-value clr-blue">'+fmtNum(total)+'</div></div>'
      +'<div class="stats-card"><div class="stats-card-label">RPS</div><div class="stats-card-value clr-blue">'+rps+'</div></div>'
      +'<div class="stats-card"><div class="stats-card-label">P95</div><div class="stats-card-value clr-'+latencyColorClass(overallP95)+'">'+(overallP95!=='-'?overallP95+'ms':'-')+'</div></div>'
      +'<div class="stats-card"><div class="stats-card-label">P99</div><div class="stats-card-value clr-'+latencyColorClass(overallP99)+'">'+(overallP99!=='-'?overallP99+'ms':'-')+'</div></div>'
      +'<div class="stats-card '+(total5xx>0?'bg-red':'bg-green')+'"><div class="stats-card-label">5xx</div><div class="stats-card-value '+(total5xx>0?'clr-red':'clr-green')+'">'+fmtNum(total5xx)+'</div><div class="stats-card-sub">'+(total>0?((total5xx/total)*100).toFixed(1):'0')+'%</div></div>'
      +'</div><div class="stats-section-title">상태 코드</div><div class="stats-overview-grid">'
      +sc('200','OK',codes['200']||0,'green')+sc('201','Created',codes['201']||0,'green')+sc('401','인증실패',codes['401']||0,'orange')+sc('403','권한없음',codes['403']||0,'orange')
      +'</div><div class="stats-overview-grid">'
      +sc('404','없음',codes['404']||0,'yellow')+sc('409','충돌',codes['409']||0,'orange')+sc('429','제한',codes['429']||0,'yellow')
      +sc('500','에러',codes['500']||0,'red')
      +'</div></div>';

    // Services tab - 4개 MSA 모두 항상 표시 (요청 0 인 서비스는 "-" 로 표시)
    const allServices = ['Auth-Guard', 'Queue', 'Seat', 'Order-Core'];
    let svcHtml = '';
    const lc = (v) => latencyColorClass(v);
    for (const name of allServices) {
        const s = liveStats.getSvcStats(name);
        const d = liveStats.services[name];
        const hasData = !!(s && d && (d.total || 0) > 0);
        const clr = svcColors[name]||'#60A5FA';
        const muted = '<span class="svc-value clr-muted">-</span>';
        const scBadges = hasData
            ? Object.entries(d.codes).sort((a,b)=>b[1]-a[1]).map(([c,n])=>'<span class="status-mini '+(c.startsWith('2')?'s2xx':c==='409'?'s409':c.startsWith('4')?'s4xx':'s5xx')+'">'+c+':'+n+'</span>').join(' ')
            : '<span class="clr-muted" style="font-size:11px">상태 코드 없음</span>';
        const latCell = (val) => hasData ? '<span class="svc-value clr-'+lc(val)+'">'+val+'ms</span>' : muted;

        // 서비스에 속하는 엔드포인트 breakdown (epToService 매핑 기준)
        const svcElapsed = liveStats.startTime ? ((Date.now() - liveStats.startTime) / 1000) : 1;
        const epRows = Object.entries(liveStats.endpoints)
            .filter(([ep]) => (epToService[ep] || null) === name)
            .sort((a, b) => b[1].total - a[1].total);

        const epHeader = '<div class="stats-svc-ep-title" style="font-size:11px;color:var(--text-subtle);margin-top:10px;margin-bottom:4px;font-weight:600;">엔드포인트별 (이 서비스 내)</div>'
            + '<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:11px;">'
            + '<thead><tr style="color:var(--text-subtle);"><th style="text-align:left;padding:2px 4px;">endpoint</th><th style="text-align:right;padding:2px 4px;">req</th><th style="text-align:right;padding:2px 4px;">TPS</th><th style="text-align:right;padding:2px 4px;">success</th><th style="text-align:right;padding:2px 4px;">P50</th><th style="text-align:right;padding:2px 4px;">P95</th><th style="text-align:right;padding:2px 4px;">P99</th></tr></thead><tbody>';
        let epBreakdownBody = '';
        if (epRows.length > 0) {
            for (const [ep, ed] of epRows) {
                const eDur = ed.durations || [];
                const eP50 = eDur.length > 0 ? percentile(eDur, 50).toFixed(0) : '-';
                const eP95 = eDur.length > 0 ? percentile(eDur, 95).toFixed(0) : '-';
                const eP99 = eDur.length > 0 ? percentile(eDur, 99).toFixed(0) : '-';
                const eSr = ed.total > 0 ? ((ed.success / ed.total) * 100).toFixed(1) : '0';
                const eTps = (ed.success / svcElapsed).toFixed(1);
                epBreakdownBody += '<tr style="border-top:1px solid var(--border);">'
                  + '<td style="padding:3px 4px;font-family:monospace;">' + ep + '</td>'
                  + '<td style="text-align:right;padding:3px 4px;">' + fmtNum(ed.total) + '</td>'
                  + '<td style="text-align:right;padding:3px 4px;color:var(--success,#22c55e);">' + eTps + '</td>'
                  + '<td style="text-align:right;padding:3px 4px;" class="clr-' + (parseFloat(eSr)>=99?'green':parseFloat(eSr)>=90?'yellow':'red') + '">' + eSr + '%</td>'
                  + '<td style="text-align:right;padding:3px 4px;" class="clr-' + lc(eP50) + '">' + eP50 + 'ms</td>'
                  + '<td style="text-align:right;padding:3px 4px;" class="clr-' + lc(eP95) + '">' + eP95 + 'ms</td>'
                  + '<td style="text-align:right;padding:3px 4px;" class="clr-' + lc(eP99) + '">' + eP99 + 'ms</td>'
                  + '</tr>';
            }
        } else {
            epBreakdownBody = '<tr><td colspan="7" style="padding:6px 4px;text-align:center;color:var(--text-subtle);font-style:italic;">호출된 엔드포인트 없음</td></tr>';
        }
        const epBreakdownHtml = epHeader + epBreakdownBody + '</tbody></table></div>';

        const cardOpacity = hasData ? '' : 'opacity:0.55;';
        svcHtml += '<div class="stats-service-card" style="border-left-color:'+clr+';'+cardOpacity+'">'
          +'<div class="stats-svc-header"><span class="stats-svc-name">'+name+'</span><span class="stats-svc-port">:'+(svcPorts[name]||'?')+'</span>'+(hasData?'':'<span style="margin-left:6px;font-size:10px;color:var(--text-subtle);">(미사용)</span>')+'</div><div class="stats-svc-metrics">'
          +'<div class="stats-svc-row"><span class="svc-label">RPS</span>'+(hasData?'<span class="svc-value clr-blue">'+s.rps+'</span>':muted)+'</div>'
          +'<div class="stats-svc-row"><span class="svc-label">TPS (2xx)</span>'+(hasData?'<span class="svc-value clr-green">'+s.tps+'</span>':muted)+'</div>'
          +'<div class="stats-svc-row"><span class="svc-label">Success</span>'+(hasData?'<span class="svc-value clr-'+(parseFloat(s.successRate)>=99?'green':parseFloat(s.successRate)>=90?'yellow':'red')+'">'+s.successRate+'%</span>':muted)+'</div>'
          +'<div class="stats-svc-row"><span class="svc-label">Total</span>'+(hasData?'<span class="svc-value">'+fmtNum(s.total)+'</span>':muted)+'</div>'
          +'<div class="stats-svc-row"><span class="svc-label">Avg</span>'+latCell(hasData?s.avg:'-')+'</div>'
          +'<div class="stats-svc-row"><span class="svc-label">P50</span>'+latCell(hasData?s.p50:'-')+'</div>'
          +'<div class="stats-svc-row"><span class="svc-label">P85</span>'+latCell(hasData?s.p85:'-')+'</div>'
          +'<div class="stats-svc-row"><span class="svc-label">P90</span>'+latCell(hasData?s.p90:'-')+'</div>'
          +'<div class="stats-svc-row"><span class="svc-label">P95</span>'+latCell(hasData?s.p95:'-')+'</div>'
          +'<div class="stats-svc-row"><span class="svc-label">P99</span>'+latCell(hasData?s.p99:'-')+'</div>'
          +'</div><div class="stats-svc-phases" style="margin-top:8px">'+scBadges+'</div>'
          + epBreakdownHtml
          + '</div>';
    }
    html += '<div class="'+act('services')+'" id="statsView-services"><div class="stats-section-title">서비스</div><div class="stats-service-grid">'
      +svcHtml+'</div></div>';

    // Endpoints tab
    let phRows = '';
    for (const [ep, d] of Object.entries(liveStats.endpoints)) {
        const sr = d.total>0?((d.success/d.total)*100).toFixed(1):'0';
        const svc = epToService[ep]||'-';
        const scBadges = Object.entries(d.codes).sort((a,b)=>b[1]-a[1]).map(([c,n])=>'<span class="status-mini '+(c.startsWith('2')?'s2xx':c==='409'?'s409':c.startsWith('4')?'s4xx':'s5xx')+'">'+c+':'+n+'</span>').join(' ');
        phRows += '<tr><td>'+ep+'</td><td style="color:var(--text-subtle)">'+svc+'</td><td class="td-right">'+fmtNum(d.total)+'</td><td class="td-right clr-'+(parseFloat(sr)>=99?'green':parseFloat(sr)>=90?'yellow':'red')+'">'+sr+'%</td><td>'+scBadges+'</td></tr>';
    }
    html += '<div class="'+act('phases')+'" id="statsView-phases"><div class="stats-section-title">엔드포인트</div>'
      +'<div style="overflow-x:auto"><table class="stats-phase-table"><thead><tr><th>엔드포인트</th><th>서비스</th><th style="text-align:right">총 요청</th><th style="text-align:right">성공률</th><th>상태 코드</th></tr></thead><tbody>'
      +(phRows||'<tr><td colspan="5" style="text-align:center;color:var(--text-subtle)">요청이 감지되면 데이터가 표시됩니다</td></tr>')
      +'</tbody></table></div></div>';

    // Recommendation tab — 추천 flow 전체 단계 상태 + assign 세부 지표
    // 추천 flow 파이프라인: booking-options-on → queue-enter → queue-status → rec-seat-entry → rec-blocks → rec-assign
    const recPipeline = [
        { key: 'booking-options-on',   label: '매치옵션 (추천ON)', svc: 'Seat' },
        { key: 'booking-options',      label: '매치옵션',           svc: 'Seat' },
        { key: 'queue-enter',          label: '큐 진입',            svc: 'Queue' },
        { key: 'queue-status',         label: '큐 폴링',            svc: 'Queue' },
        { key: 'rec-seat-entry',       label: '추천좌석진입',       svc: 'Seat' },
        { key: 'rec-blocks',           label: '추천블럭조회',       svc: 'Seat' },
        { key: 'rec-assign',           label: '좌석 배정',          svc: 'Seat' },
    ];
    const recHit = recPipeline.some(p => (liveStats.endpoints[p.key] || {}).total > 0);
    const assignEp = liveStats.endpoints['rec-assign'] || liveStats.endpoints['assign'] || liveStats.endpoints['recommendation-assign'];

    let recHtml = '<div class="'+act('recommendation')+'" id="statsView-recommendation">';

    if (!recHit) {
        recHtml += '<div class="stats-placeholder">좌석 추천 배정 테스트 시 표시됩니다</div>';
    } else {
        // 1. assign 성공 지표 카드 (assign 이 호출된 경우)
        if (assignEp && assignEp.total > 0) {
            const asr = ((assignEp.success/assignEp.total)*100).toFixed(1);
            const c409 = assignEp.codes['409']||0;
            const c404 = assignEp.codes['404']||0;
            recHtml += '<div class="stats-section-title">좌석 배정 (assign)</div><div class="stats-rec-grid">'
              +'<div class="stats-card"><div class="stats-card-label">성공률</div><div class="stats-card-value clr-'+(parseFloat(asr)>=80?'green':parseFloat(asr)>=50?'yellow':'red')+'">'+asr+'%</div><div class="stats-card-sub">'+fmtNum(assignEp.success)+' / '+fmtNum(assignEp.total)+'</div></div>'
              +'<div class="stats-card"><div class="stats-card-label">충돌 (409)</div><div class="stats-card-value clr-'+(c409>0?'orange':'green')+'">'+fmtNum(c409)+'</div></div>'
              +'<div class="stats-card"><div class="stats-card-label">좌석 없음 (404)</div><div class="stats-card-value clr-'+(c404>0?'orange':'green')+'">'+fmtNum(c404)+'</div></div>'
              +'</div>';
        } else {
            recHtml += '<div class="stats-section-title">좌석 배정 (assign)</div>'
              +'<div class="stats-placeholder" style="margin-bottom:12px;">assign 단계까지 도달한 요청 없음 — 아래 파이프라인에서 어느 단계에서 실패했는지 확인하세요.</div>';
        }

        // 2. 추천 파이프라인 단계별 진행 현황
        recHtml += '<div class="stats-section-title" style="margin-top:14px;">추천 Flow 파이프라인 단계별</div>';
        recHtml += '<div style="overflow-x:auto"><table class="stats-phase-table"><thead><tr>'
          +'<th>단계</th><th>Endpoint</th><th>서비스</th><th style="text-align:right">req</th><th style="text-align:right">성공률</th><th style="text-align:right">P95</th><th>Status Codes</th></tr></thead><tbody>';
        let order = 0;
        for (const p of recPipeline) {
            const ed = liveStats.endpoints[p.key];
            if (!ed) continue; // 이 단계는 이 flow 에 포함 안됨 (예: queue_flow 에는 rec-assign 없음)
            order++;
            const sr = ed.total > 0 ? ((ed.success/ed.total)*100).toFixed(1) : '0.0';
            const srColor = parseFloat(sr) >= 99 ? 'green' : parseFloat(sr) >= 90 ? 'yellow' : 'red';
            const dur = ed.durations || [];
            const eP95 = dur.length > 0 ? percentile(dur, 95).toFixed(0) + 'ms' : '-';
            const eP95Color = dur.length > 0 ? latencyColorClass(percentile(dur, 95).toFixed(0)) : 'muted';
            const scStr = Object.entries(ed.codes || {}).sort((a,b)=>b[1]-a[1])
                .map(([c,n]) => '<span class="status-mini '+(c.startsWith('2')?'s2xx':c==='409'?'s409':c.startsWith('4')?'s4xx':'s5xx')+'">'+c+':'+n+'</span>').join(' ');
            recHtml += '<tr>'
              +'<td style="white-space:nowrap;">' + order + '. ' + p.label + '</td>'
              +'<td style="font-family:monospace;font-size:11px;">' + p.key + '</td>'
              +'<td style="color:var(--text-subtle);">' + p.svc + '</td>'
              +'<td class="td-right">' + fmtNum(ed.total) + '</td>'
              +'<td class="td-right clr-' + srColor + '">' + sr + '%</td>'
              +'<td class="td-right clr-' + eP95Color + '">' + eP95 + '</td>'
              +'<td>' + (scStr || '-') + '</td>'
              +'</tr>';
        }
        recHtml += '</tbody></table></div>';

        // 3. 큐 폴링 특화: enter vs status 성공률 힌트
        const enterEp = liveStats.endpoints['queue-enter'];
        const statusEp = liveStats.endpoints['queue-status'];
        if (enterEp && statusEp) {
            const enterOk = enterEp.success;
            const statusSr = statusEp.total > 0 ? ((statusEp.success/statusEp.total)*100).toFixed(1) : '0';
            recHtml += '<div style="margin-top:10px;padding:8px 10px;background:var(--surface);border-left:3px solid var(--primary);font-size:12px;border-radius:4px;">'
              + '큐 진입 성공: <strong>' + fmtNum(enterOk) + '</strong> · 폴링 성공률: <strong>' + statusSr + '%</strong> (' + fmtNum(statusEp.total) + '건)'
              + '</div>';
        }
    }
    recHtml += '</div>';
    html += recHtml;

    // Errors tab
    const errs = liveStats.errors;
    let errHtml = '';
    if (errs.length > 0) {
        errHtml = '<div class="stats-section-title">에러 응답 ('+errs.length+')</div>'
          +'<div style="overflow-x:auto;max-height:400px;overflow-y:auto"><table class="stats-phase-table"><thead><tr><th>시간</th><th>엔드포인트</th><th>상태</th><th>응답 본문</th></tr></thead><tbody>'
          +errs.slice(-50).reverse().map(e=>'<tr><td style="white-space:nowrap">'+e.time+'</td><td>'+e.endpoint+'</td><td><span class="status-mini '+(String(e.status).startsWith('4')?'s4xx':'s5xx')+'">'+e.status+'</span></td><td style="font-size:10px;max-width:400px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+(e.body||'').replace(/</g,'&lt;')+'</td></tr>').join('')
          +'</tbody></table></div>';
    } else {
        errHtml = '<div class="stats-placeholder">4xx/5xx 에러 응답 없음</div>';
    }
    html += '<div class="'+act('errors')+'" id="statsView-errors">'+errHtml+'</div>';

    content.innerHTML = html;
}

function toggleStatsView(view) {
    currentLiveTab = view;
    document.querySelectorAll('.stats-tab-btn').forEach(b => b.classList.remove('active'));
    const btnId = {overview:'statsTabOverview',services:'statsTabServices',phases:'statsTabPhases',recommendation:'statsTabRec',errors:'statsTabErrors'}[view];
    if (btnId) document.getElementById(btnId)?.classList.add('active');
    document.querySelectorAll('.stats-view').forEach(v => v.classList.remove('active'));
    const el = document.getElementById('statsView-'+view);
    if (el) el.classList.add('active');
}

// Display final stats from STATS_DASHBOARD
function displayFinalStats(dashboardData) {
    if (!dashboardData || !dashboardData.overall) {
        console.log('[displayFinalStats] No dashboard data');
        return;
    }

    const content = document.getElementById('statsDashboardContent');
    if (!content) return;

    const overall = dashboardData.overall;
    const services = dashboardData.services || {};
    const phases = dashboardData.phases || [];
    const total = overall.totalRequests || 0;
    const rps = overall.rps || 0;
    const lat = overall.latency || {};
    const sc = overall.statusCodes || {};
    const podCount = dashboardData.podCount || 1;

    // Calculate totals
    const ok2xx = (sc['200'] || 0) + (sc['201'] || 0) + (sc['2xx_other'] || 0);
    const err4xx = (sc['401'] || 0) + (sc['403'] || 0) + (sc['404'] || 0) + (sc['409'] || 0) + (sc['410'] || 0) + (sc['429'] || 0) + (sc['4xx_other'] || 0);
    const err5xx = (sc['500'] || 0) + (sc['502'] || 0) + (sc['503'] || 0) + (sc['5xx_other'] || 0);
    const successRate = total > 0 ? ((ok2xx / total) * 100).toFixed(1) : '0.0';

    const lc = (v) => {
        const n = parseFloat(v);
        if (isNaN(n)) return 'muted';
        if (n <= 200) return 'green';
        if (n <= 500) return 'yellow';
        return 'red';
    };

    const act = (v) => v === currentLiveTab ? 'stats-view active' : 'stats-view';

    // Overview tab
    let html = `
        <div class="stats-final-banner">테스트 완료 - 최종 결과 (${podCount} pod${podCount > 1 ? 's 합산' : ''})</div>
        <div class="${act('overview')}" id="statsView-overview">
            <div class="stats-overview-grid">
                <div class="stats-card"><div class="stats-card-label">총 요청</div><div class="stats-card-value clr-blue">${fmtNum(total)}</div></div>
                <div class="stats-card"><div class="stats-card-label">처리량</div><div class="stats-card-value clr-blue">${rps.toFixed(1)} req/s</div></div>
                <div class="stats-card"><div class="stats-card-label">성공률</div><div class="stats-card-value clr-${parseFloat(successRate) >= 99 ? 'green' : parseFloat(successRate) >= 90 ? 'yellow' : 'red'}">${successRate}%</div></div>
            </div>
            <div class="stats-section-title">상태 코드</div>
            <div class="stats-overview-grid">
                <div class="stats-card bg-green"><div class="stats-card-label">2xx 성공</div><div class="stats-card-value clr-green">${fmtNum(ok2xx)}</div><div class="stats-card-sub">${total > 0 ? ((ok2xx/total)*100).toFixed(1) : '0'}%</div></div>
                <div class="stats-card ${err4xx > 0 ? 'bg-orange' : ''}"><div class="stats-card-label">4xx 클라이언트</div><div class="stats-card-value ${err4xx > 0 ? 'clr-orange' : 'clr-muted'}">${fmtNum(err4xx)}</div><div class="stats-card-sub">${total > 0 ? ((err4xx/total)*100).toFixed(1) : '0'}%</div></div>
                ${(() => {
                    const fiveXxCodes = Object.entries(sc).filter(([k, v]) => k.startsWith('5') && v > 0 && !k.endsWith('_other'));
                    if (fiveXxCodes.length === 0) {
                        return `<div class="stats-card"><div class="stats-card-label">5xx 서버</div><div class="stats-card-value clr-muted">0</div><div class="stats-card-sub">0%</div></div>`;
                    }
                    return fiveXxCodes.map(([code, count]) => {
                        const pct = total > 0 ? ((count/total)*100).toFixed(1) : '0';
                        const tooltip = getStatusCodeTooltip(code);
                        return `<div class="stats-card bg-red" title="${tooltip}"><div class="stats-card-label">${code}</div><div class="stats-card-value clr-red">${fmtNum(count)}</div><div class="stats-card-sub">${pct}%</div></div>`;
                    }).join('');
                })()}
            </div>
            <div class="stats-section-title">응답 시간 <span class="info-icon" title="${getLatencyAnalysisTip()}">(i)</span></div>
            <div class="stats-overview-grid">
                <div class="stats-card"><div class="stats-card-label">평균</div><div class="stats-card-value clr-${lc(lat.avg)}">${lat.avg ? lat.avg.toFixed(0) + 'ms' : '-'}</div></div>
                <div class="stats-card"><div class="stats-card-label">P90</div><div class="stats-card-value clr-${lc(lat.p90)}">${lat.p90 ? lat.p90.toFixed(0) + 'ms' : '-'}</div></div>
                <div class="stats-card"><div class="stats-card-label">P95</div><div class="stats-card-value clr-${lc(lat.p95)}">${lat.p95 ? lat.p95.toFixed(0) + 'ms' : '-'}</div></div>
                <div class="stats-card"><div class="stats-card-label">P99</div><div class="stats-card-value clr-${lc(lat.p99)}">${lat.p99 ? lat.p99.toFixed(0) + 'ms' : '-'}</div></div>
            </div>
            <div class="stats-section-title">상세 상태 코드</div>
            <div class="stats-overview-grid">
                ${Object.entries(sc).filter(([k]) => !k.endsWith('_other') && k !== 'total').map(([code, count]) => {
                    const clr = code.startsWith('2') ? 'green' : code.startsWith('4') ? 'orange' : 'red';
                    const tooltip = getStatusCodeTooltip(code);
                    return `<div class="stats-card ${count > 0 ? 'bg-' + clr : ''}" title="${tooltip}"><div class="stats-card-label">${code}</div><div class="stats-card-value ${count > 0 ? 'clr-' + clr : 'clr-muted'}">${fmtNum(count)}</div></div>`;
                }).join('')}
            </div>
        </div>
    `;

    // Services tab - 요청 수 0인 서비스는 숨김
    const allSvcNames = ['Auth-Guard', 'Queue', 'Seat', 'Order-Core'];
    let svcHtml = '';
    for (const svcName of allSvcNames) {
        // STATS_DASHBOARD의 services에서 찾기 (키가 서비스명 또는 소문자)
        const svcKey = Object.keys(services).find(k => {
            const s = services[k];
            return (s.name || k) === svcName || k === svcName || k.toLowerCase() === svcName.toLowerCase().replace(/-/g,'');
        });
        const svc = svcKey ? services[svcKey] : null;
        const clr = svc ? (svc.color || svcColors[svcName] || '#60A5FA') : (svcColors[svcName] || '#60A5FA');
        const svcLat = svc ? (svc.latency || {}) : {};
        const svcTotal = svc ? (svc.totalRequests || 0) : 0;
        const svcPhases = svc ? (svc.phases || []) : [];
        const hasData = svcTotal > 0;
        if (!hasData) continue; // 요청 수 0 인 서비스는 카드 생성 스킵
        const fmtLat = (v) => v && parseFloat(v) > 0 ? parseFloat(v).toFixed(0) + 'ms' : '-';

        svcHtml += `
            <div class="stats-service-card" style="border-left-color:${clr};${hasData ? '' : 'opacity:0.5'}">
                <div class="stats-svc-header">
                    <span class="stats-svc-name">${svcName}</span>
                    <span class="stats-svc-port">:${svcPorts[svcName] || '?'}</span>
                </div>
                <div class="stats-svc-metrics">
                    <div class="stats-svc-row"><span class="svc-label">총 요청</span><span class="svc-value ${hasData ? 'clr-blue' : 'clr-muted'}">${hasData ? fmtNum(svcTotal) : '-'}</span></div>
                    <div class="stats-svc-row"><span class="svc-label">Avg</span><span class="svc-value clr-${lc(svcLat.avg)}">${fmtLat(svcLat.avg)}</span></div>
                    <div class="stats-svc-row"><span class="svc-label">P50</span><span class="svc-value clr-${lc(svcLat.p50)}">${fmtLat(svcLat.p50)}</span></div>
                    <div class="stats-svc-row"><span class="svc-label">P85</span><span class="svc-value clr-${lc(svcLat.p85)}">${fmtLat(svcLat.p85)}</span></div>
                    <div class="stats-svc-row"><span class="svc-label">P90</span><span class="svc-value clr-${lc(svcLat.p90)}">${fmtLat(svcLat.p90)}</span></div>
                    <div class="stats-svc-row"><span class="svc-label">P95</span><span class="svc-value clr-${lc(svcLat.p95)}">${fmtLat(svcLat.p95)}</span></div>
                    <div class="stats-svc-row"><span class="svc-label">P99</span><span class="svc-value clr-${lc(svcLat.p99)}">${fmtLat(svcLat.p99)}</span></div>
                </div>
                ${svcPhases.length > 0 ? `<div class="stats-svc-phases" style="margin-top:8px">${(typeof svcPhases === 'string' ? svcPhases : svcPhases.map(p => typeof p === 'string' ? p : (p.name || p)).join(' → '))}</div>` : ''}
            </div>
        `;
    }
    html += `<div class="${act('services')}" id="statsView-services">
        <div class="stats-section-title">서비스</div>
        <div class="stats-service-grid">${svcHtml}</div>
    </div>`;

    // Phases/Endpoints tab
    let phRows = '';
    if (phases.length > 0) {
        for (const p of phases) {
            const pLat = p.latency || {};
            const sr = p.totalRequests > 0 ? ((p.successCount || 0) / p.totalRequests * 100).toFixed(1) : '-';
            phRows += `<tr>
                <td>${p.name || '-'}</td>
                <td style="color:var(--text-subtle)">${p.service || '-'}</td>
                <td class="td-right">${fmtNum(p.totalRequests || 0)}</td>
                <td class="td-right">${pLat.avg ? pLat.avg.toFixed(0) + 'ms' : '-'}</td>
                <td class="td-right">${pLat.p95 ? pLat.p95.toFixed(0) + 'ms' : '-'}</td>
            </tr>`;
        }
    }
    html += `<div class="${act('phases')}" id="statsView-phases">
        <div class="stats-section-title">Phase별 상세</div>
        <div style="overflow-x:auto">
            <table class="stats-phase-table">
                <thead><tr><th>Phase</th><th>서비스</th><th style="text-align:right">요청</th><th style="text-align:right">Avg</th><th style="text-align:right">P95</th></tr></thead>
                <tbody>${phRows || '<tr><td colspan="5" style="text-align:center;color:var(--text-subtle)">Phase 데이터 없음</td></tr>'}</tbody>
            </table>
        </div>
    </div>`;

    // Recommendation tab (check for assign phase)
    const assignPhase = phases.find(p => p.name && (p.name.includes('assign') || p.name.includes('rec-assign')));
    if (assignPhase) {
        const asr = assignPhase.totalRequests > 0 ? ((assignPhase.successCount || 0) / assignPhase.totalRequests * 100).toFixed(1) : '0';
        html += `<div class="${act('recommendation')}" id="statsView-recommendation">
            <div class="stats-section-title">좌석 추천 배정</div>
            <div class="stats-rec-grid">
                <div class="stats-card"><div class="stats-card-label">성공률</div><div class="stats-card-value clr-${parseFloat(asr) >= 80 ? 'green' : parseFloat(asr) >= 50 ? 'yellow' : 'red'}">${asr}%</div></div>
                <div class="stats-card"><div class="stats-card-label">총 요청</div><div class="stats-card-value">${fmtNum(assignPhase.totalRequests || 0)}</div></div>
            </div>
        </div>`;
    } else {
        html += `<div class="${act('recommendation')}" id="statsView-recommendation"><div class="stats-placeholder">좌석 추천 배정 데이터 없음</div></div>`;
    }

    // Errors tab (from overall statusCodes + captured error details)
    const errTotal = err4xx + err5xx;
    const capturedErrors = liveStats.errors || [];

    // Group errors by endpoint and status for summary
    const errorsByEndpoint = {};
    capturedErrors.forEach(e => {
        const key = `${e.endpoint}:${e.status}`;
        if (!errorsByEndpoint[key]) {
            errorsByEndpoint[key] = { endpoint: e.endpoint, status: e.status, count: 0, samples: [] };
        }
        errorsByEndpoint[key].count++;
        if (errorsByEndpoint[key].samples.length < 3) {
            errorsByEndpoint[key].samples.push(e.body);
        }
    });

    let errorDetailsHtml = '';
    if (Object.keys(errorsByEndpoint).length > 0) {
        errorDetailsHtml = `
            <div class="stats-section-title" style="margin-top:16px">에러 상세 (엔드포인트별)</div>
            <div style="overflow-x:auto;max-height:300px;overflow-y:auto">
                <table class="stats-phase-table">
                    <thead><tr><th>엔드포인트</th><th>상태</th><th>건수</th><th>에러 내용 (샘플)</th></tr></thead>
                    <tbody>
                        ${Object.values(errorsByEndpoint).sort((a,b) => b.count - a.count).map(e => `
                            <tr>
                                <td>${e.endpoint}</td>
                                <td><span class="status-mini ${String(e.status).startsWith('4') ? 's4xx' : 's5xx'}">${e.status}</span></td>
                                <td class="td-right">${e.count}</td>
                                <td style="font-size:11px;max-width:400px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${(e.samples[0] || '(내용 없음)').replace(/</g,'&lt;')}</td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>
        `;
    }

    html += `<div class="${act('errors')}" id="statsView-errors">
        <div class="stats-section-title">에러 요약</div>
        ${errTotal > 0 ? `
            <div class="stats-overview-grid">
                ${sc['401'] > 0 ? `<div class="stats-card bg-orange"><div class="stats-card-label">401 인증실패</div><div class="stats-card-value clr-orange">${fmtNum(sc['401'])}</div></div>` : ''}
                ${sc['403'] > 0 ? `<div class="stats-card bg-orange"><div class="stats-card-label">403 권한없음</div><div class="stats-card-value clr-orange">${fmtNum(sc['403'])}</div></div>` : ''}
                ${sc['404'] > 0 ? `<div class="stats-card bg-yellow"><div class="stats-card-label">404 없음</div><div class="stats-card-value clr-yellow">${fmtNum(sc['404'])}</div></div>` : ''}
                ${sc['409'] > 0 ? `<div class="stats-card bg-orange"><div class="stats-card-label">409 충돌</div><div class="stats-card-value clr-orange">${fmtNum(sc['409'])}</div></div>` : ''}
                ${sc['429'] > 0 ? `<div class="stats-card bg-yellow"><div class="stats-card-label">429 제한</div><div class="stats-card-value clr-yellow">${fmtNum(sc['429'])}</div></div>` : ''}
                ${sc['500'] > 0 ? `<div class="stats-card bg-red"><div class="stats-card-label">500 서버에러</div><div class="stats-card-value clr-red">${fmtNum(sc['500'])}</div></div>` : ''}
                ${sc['502'] > 0 ? `<div class="stats-card bg-red"><div class="stats-card-label">502 게이트웨이</div><div class="stats-card-value clr-red">${fmtNum(sc['502'])}</div></div>` : ''}
                ${sc['503'] > 0 ? `<div class="stats-card bg-red"><div class="stats-card-label">503 서비스불가</div><div class="stats-card-value clr-red">${fmtNum(sc['503'])}</div></div>` : ''}
            </div>
            ${errorDetailsHtml}
        ` : '<div class="stats-placeholder">에러 없음</div>'}
    </div>`;

    content.innerHTML = html;

    // Update header
    const headerTitle = document.getElementById('statsHeaderTitle');
    if (headerTitle) headerTitle.textContent = '테스트 결과';

    const dot = document.getElementById('statsLiveDot');
    if (dot) dot.style.display = 'none';

    const modeLabel = document.getElementById('statsModeLabel');
    if (modeLabel) { modeLabel.textContent = '완료'; modeLabel.className = 'stats-mode-badge complete'; }
}

// ==========================================
// Markdown export helpers
// ==========================================

// Build MD section from final STATS_DASHBOARD data (Overview / Status codes / Services / Phases / Recommendation)
function buildStatsMdSection(source) {
    const data = source || (lastTestResult && lastTestResult.statsData) || (typeof lastStatsDashboard !== 'undefined' ? lastStatsDashboard : null);
    if (!data || !data.overall) return '';

    const lines = [];
    const o = data.overall || {};
    const sc = o.statusCodes || {};
    const lat = o.latency || {};

    const totalAll = o.totalRequests || 0;
    const t2 = (sc['200']||0)+(sc['201']||0)+(sc['2xx_other']||0);
    const t4 = (sc['401']||0)+(sc['403']||0)+(sc['404']||0)+(sc['409']||0)+(sc['410']||0)+(sc['429']||0)+(sc['4xx_other']||0);
    const t5 = (sc['500']||0)+(sc['502']||0)+(sc['503']||0)+(sc['5xx_other']||0);
    const pct = (n) => totalAll > 0 ? ((n/totalAll)*100).toFixed(1) : '0.0';

    lines.push('## Stats Dashboard');
    lines.push('');
    lines.push('### Overview');
    lines.push('');
    lines.push('| Metric | Value |');
    lines.push('|--------|-------|');
    lines.push(`| Total Requests | ${fmtNum(totalAll)} |`);
    lines.push(`| RPS | ${o.rps != null ? Number(o.rps).toFixed(1) : '-'} |`);
    lines.push(`| 2xx | ${fmtNum(t2)} (${pct(t2)}%) |`);
    lines.push(`| 4xx | ${fmtNum(t4)} (${pct(t4)}%) |`);
    lines.push(`| 5xx | ${fmtNum(t5)} (${pct(t5)}%) |`);
    lines.push(`| Avg | ${fmtMs(lat.avg || 0)} |`);
    lines.push(`| P50 | ${fmtMs(lat.p50 || 0)} |`);
    lines.push(`| P85 | ${fmtMs(lat.p85 || 0)} |`);
    lines.push(`| P90 | ${fmtMs(lat.p90 || 0)} |`);
    lines.push(`| P95 | ${fmtMs(lat.p95 || 0)} |`);
    lines.push(`| P99 | ${fmtMs(lat.p99 || 0)} |`);
    lines.push('');

    // Status code distribution (only codes with count > 0)
    const scEntries = Object.entries(sc)
        .filter(([k, v]) => k !== 'total' && !k.endsWith('_other') && v > 0)
        .sort((a, b) => a[0].localeCompare(b[0]));
    if (scEntries.length > 0) {
        lines.push('### Status Code Distribution');
        lines.push('');
        lines.push('| Code | Count | Rate |');
        lines.push('|------|-------|------|');
        for (const [code, count] of scEntries) {
            lines.push(`| ${code} | ${fmtNum(count)} | ${pct(count)}% |`);
        }
        lines.push('');
    }

    // Services (4 MSA services)
    const services = data.services || {};
    const svcEntries = Array.isArray(services) ? services : Object.entries(services).map(([k, v]) => ({ ...(v || {}), _key: k }));
    const phasesForLookup = data.phases || {};
    const phaseList = Array.isArray(phasesForLookup) ? phasesForLookup : Object.values(phasesForLookup);
    if (svcEntries.length > 0) {
        lines.push('### Services (MSA 서비스별)');
        lines.push('');
        lines.push('| Service | Port | Requests | Avg | P50 | P85 | P90 | P95 | P99 | Phases |');
        lines.push('|---------|------|----------|-----|-----|-----|-----|-----|-----|--------|');
        svcEntries.forEach(svc => {
            if (!svc) return;
            const name = svc.name || svc._key || '-';
            const port = svc.port || (typeof svcPorts !== 'undefined' ? (svcPorts[name] || '?') : '?');
            const lt = svc.latency || {};
            const total = svc.totalRequests || 0;
            const phases = typeof svc.phases === 'string'
                ? svc.phases
                : (svc.phases || []).map(p => typeof p === 'string' ? p : (p.name || p.label || '')).filter(Boolean).join(' → ');
            lines.push(`| ${name} | :${port} | ${fmtNum(total)} | ${fmtMs(lt.avg||0)} | ${fmtMs(lt.p50||0)} | ${fmtMs(lt.p85||0)} | ${fmtMs(lt.p90||0)} | ${fmtMs(lt.p95||0)} | ${fmtMs(lt.p99||0)} | ${phases || '-'} |`);
        });
        lines.push('');

        // 서비스별 endpoint drilldown — 각 서비스 내부의 phase/endpoint 단위 상세
        // (대시보드 서비스별 탭의 "엔드포인트별 (이 서비스 내)" 표와 동일한 정보)
        const svcToPhases = {};
        phaseList.forEach(p => {
            if (!p || !(p.total || p.totalRequests)) return;
            const svcName = p.service || '';
            if (!svcToPhases[svcName]) svcToPhases[svcName] = [];
            svcToPhases[svcName].push(p);
        });
        const svcsWithPhases = Object.keys(svcToPhases).filter(n => svcToPhases[n].length > 0);
        if (svcsWithPhases.length > 0) {
            lines.push('### 서비스별 엔드포인트 상세');
            lines.push('');
            svcsWithPhases.forEach(svcName => {
                const rows = svcToPhases[svcName].sort((a, b) => (b.total||b.totalRequests||0) - (a.total||a.totalRequests||0));
                const port = (typeof svcPorts !== 'undefined' ? (svcPorts[svcName] || '?') : '?');
                lines.push(`#### ${svcName} :${port}`);
                lines.push('');
                lines.push('| Endpoint | Label | Method | Total | 성공률 | Avg | P50 | P85 | P90 | P95 | P99 | Status Codes |');
                lines.push('|----------|-------|--------|-------|--------|-----|-----|-----|-----|-----|-----|--------------|');
                rows.forEach(p => {
                    const total = p.total || p.totalRequests || 0;
                    const success = p.successCount != null ? p.successCount : (p.success || 0);
                    const sr = total > 0 ? ((success/total)*100).toFixed(1) + '%' : '-';
                    const pl = p.latency || {};
                    const psc = p.statusCodes || {};
                    const scStr = Object.entries(psc)
                        .filter(([k, v]) => v > 0 && k !== 'total' && !k.endsWith('_other'))
                        .map(([c, n]) => `${c}:${n}`).join(' ') || '-';
                    lines.push(`| ${p.name || '-'} | ${p.label || '-'} | ${p.method || '-'} | ${fmtNum(total)} | ${sr} | ${fmtMs(pl.avg||0)} | ${fmtMs(pl.p50||0)} | ${fmtMs(pl.p85||0)} | ${fmtMs(pl.p90||0)} | ${fmtMs(pl.p95||0)} | ${fmtMs(pl.p99||0)} | ${scStr} |`);
                });
                lines.push('');
            });
        }
    }

    // Phases (endpoint-level breakdown for flow tests)
    const phases = data.phases || [];
    const phaseEntries = Array.isArray(phases) ? phases : Object.values(phases);
    const phaseRows = phaseEntries.filter(p => p && (p.totalRequests || p.total));
    if (phaseRows.length > 0) {
        lines.push('### Phases (엔드포인트별 상세)');
        lines.push('');
        lines.push('| Phase | Service | Method | Total | 성공률 | Avg | P50 | P85 | P90 | P95 | P99 | Status Codes |');
        lines.push('|-------|---------|--------|-------|--------|-----|-----|-----|-----|-----|-----|--------------|');
        phaseRows.forEach(p => {
            const total = p.totalRequests || p.total || 0;
            const success = p.successCount != null ? p.successCount : (p.success || 0);
            const sr = total > 0 ? ((success/total)*100).toFixed(1) + '%' : '-';
            const pl = p.latency || {};
            const psc = p.statusCodes || {};
            const scStr = Object.entries(psc)
                .filter(([k, v]) => v > 0 && k !== 'total' && !k.endsWith('_other'))
                .map(([c, n]) => `${c}:${n}`).join(' ') || '-';
            lines.push(`| ${p.label || p.name || '-'} | ${p.service || '-'} | ${p.method || '-'} | ${fmtNum(total)} | ${sr} | ${fmtMs(pl.avg||0)} | ${fmtMs(pl.p50||0)} | ${fmtMs(pl.p85||0)} | ${fmtMs(pl.p90||0)} | ${fmtMs(pl.p95||0)} | ${fmtMs(pl.p99||0)} | ${scStr} |`);
        });
        lines.push('');
    }

    // Recommendation block (assign phase summary)
    const assignPhase = phaseEntries.find(p => p && p.name && (p.name.includes('assign') || p.name.includes('rec-assign') || p.name.includes('recommendation-assign')));
    if (assignPhase) {
        const total = assignPhase.totalRequests || assignPhase.total || 0;
        const success = assignPhase.successCount || assignPhase.success || 0;
        const psc = assignPhase.statusCodes || {};
        const c409 = psc['409'] || 0;
        const c404 = psc['404'] || 0;
        const sr = total > 0 ? ((success/total)*100).toFixed(1) : '0.0';
        const rate = (v) => total > 0 ? ((v/total)*100).toFixed(1) : '0.0';
        lines.push('### 추천 좌석 배정 (Recommendation)');
        lines.push('');
        lines.push('| Metric | Value |');
        lines.push('|--------|-------|');
        lines.push(`| 총 배정 요청 | ${fmtNum(total)} |`);
        lines.push(`| 배정 성공 | ${fmtNum(success)} (${sr}%) |`);
        lines.push(`| 경합 (409) | ${fmtNum(c409)} (${rate(c409)}%) |`);
        lines.push(`| 연석 없음 (404) | ${fmtNum(c404)} (${rate(c404)}%) |`);
        lines.push('');
    }

    return lines.join('\n');
}

// Build MD section from liveStats snapshot (fallback when STATS_DASHBOARD not emitted, e.g. user-stopped test)
function buildLiveStatsMdSection(source) {
    // Skip if full dashboard data already present
    const hasStatsData = source
        ? false
        : !!((lastTestResult && lastTestResult.statsData) || (typeof lastStatsDashboard !== 'undefined' && lastStatsDashboard));
    if (hasStatsData) return '';

    const src = source || (lastTestResult && lastTestResult.liveStatsSnapshot) || (typeof liveStats !== 'undefined' ? liveStats : null);
    if (!src || !src.total || src.total === 0) return '';

    const lines = [];
    const total = src.total;
    const codes = src.codes || {};
    const t2 = Object.entries(codes).filter(([c]) => c.startsWith('2')).reduce((s, [, v]) => s + v, 0);
    const t4 = Object.entries(codes).filter(([c]) => c.startsWith('4')).reduce((s, [, v]) => s + v, 0);
    const t5 = Object.entries(codes).filter(([c]) => c.startsWith('5')).reduce((s, [, v]) => s + v, 0);
    const pct = (n) => total > 0 ? ((n/total)*100).toFixed(1) : '0.0';

    lines.push('## 실시간 통계 (Live Stats)');
    lines.push('');
    lines.push('### 요약');
    lines.push('');
    lines.push('| Metric | Value |');
    lines.push('|--------|-------|');
    lines.push(`| Total Requests | ${fmtNum(total)} |`);
    lines.push(`| 2xx | ${fmtNum(t2)} (${pct(t2)}%) |`);
    lines.push(`| 4xx | ${fmtNum(t4)} (${pct(t4)}%) |`);
    lines.push(`| 5xx | ${fmtNum(t5)} (${pct(t5)}%) |`);
    lines.push('');

    lines.push('### Status Code Distribution');
    lines.push('');
    lines.push('| Code | Count | Rate |');
    lines.push('|------|-------|------|');
    Object.entries(codes).sort((a, b) => b[1] - a[1]).forEach(([code, count]) => {
        if (count > 0) lines.push(`| ${code} | ${fmtNum(count)} | ${pct(count)}% |`);
    });
    lines.push('');

    // Services breakdown from live data
    const services = src.services || {};
    const endpointsAll = src.endpoints || {};
    if (Object.keys(services).length > 0) {
        lines.push('### 서비스별');
        lines.push('');
        lines.push('| Service | Port | Requests | 성공률 | Avg | P50 | P85 | P90 | P95 | P99 | Status Codes |');
        lines.push('|---------|------|----------|--------|-----|-----|-----|-----|-----|-----|--------------|');
        for (const [name, d] of Object.entries(services)) {
            const port = (typeof svcPorts !== 'undefined' ? svcPorts[name] : null) || '?';
            const sr = d.total > 0 ? ((d.success/d.total)*100).toFixed(1) : '0.0';
            const dur = d.durations || [];
            const avg = dur.length > 0 ? (dur.reduce((a,b)=>a+b,0)/dur.length).toFixed(0) + 'ms' : '-';
            const p50 = dur.length > 0 ? percentile(dur,50).toFixed(0) + 'ms' : '-';
            const p85 = dur.length > 0 ? percentile(dur,85).toFixed(0) + 'ms' : '-';
            const p90 = dur.length > 0 ? percentile(dur,90).toFixed(0) + 'ms' : '-';
            const p95 = dur.length > 0 ? percentile(dur,95).toFixed(0) + 'ms' : '-';
            const p99 = dur.length > 0 ? percentile(dur,99).toFixed(0) + 'ms' : '-';
            const scStr = Object.entries(d.codes || {}).sort((a,b)=>b[1]-a[1]).map(([c,n]) => `${c}:${n}`).join(' ') || '-';
            lines.push(`| ${name} | :${port} | ${fmtNum(d.total)} | ${sr}% | ${avg} | ${p50} | ${p85} | ${p90} | ${p95} | ${p99} | ${scStr} |`);
        }
        lines.push('');

        // 서비스별 endpoint 상세 (epToService 매핑 기반)
        const svcToEps = {};
        Object.entries(endpointsAll).forEach(([ep, ed]) => {
            const svcName = (typeof epToService !== 'undefined' ? epToService[ep] : null) || 'Unknown';
            if (!svcToEps[svcName]) svcToEps[svcName] = [];
            svcToEps[svcName].push([ep, ed]);
        });
        const svcsWithEps = Object.keys(svcToEps).filter(n => services[n]);
        if (svcsWithEps.length > 0) {
            lines.push('### 서비스별 엔드포인트 상세 (Live Stats)');
            lines.push('');
            const elapsed = src.startTime ? Math.max(1, (Date.now() - src.startTime) / 1000) : 1;
            svcsWithEps.forEach(svcName => {
                const rows = svcToEps[svcName].sort((a, b) => b[1].total - a[1].total);
                const port = (typeof svcPorts !== 'undefined' ? svcPorts[svcName] : null) || '?';
                lines.push(`#### ${svcName} :${port}`);
                lines.push('');
                lines.push('| Endpoint | Total | TPS | 성공률 | Avg | P50 | P85 | P90 | P95 | P99 | Status Codes |');
                lines.push('|----------|-------|-----|--------|-----|-----|-----|-----|-----|-----|--------------|');
                rows.forEach(([ep, ed]) => {
                    const sr = ed.total > 0 ? ((ed.success/ed.total)*100).toFixed(1) : '0.0';
                    const tps = (ed.success / elapsed).toFixed(1);
                    const dur = ed.durations || [];
                    const avg = dur.length > 0 ? (dur.reduce((a,b)=>a+b,0)/dur.length).toFixed(0) + 'ms' : '-';
                    const p50 = dur.length > 0 ? percentile(dur,50).toFixed(0) + 'ms' : '-';
                    const p85 = dur.length > 0 ? percentile(dur,85).toFixed(0) + 'ms' : '-';
                    const p90 = dur.length > 0 ? percentile(dur,90).toFixed(0) + 'ms' : '-';
                    const p95 = dur.length > 0 ? percentile(dur,95).toFixed(0) + 'ms' : '-';
                    const p99 = dur.length > 0 ? percentile(dur,99).toFixed(0) + 'ms' : '-';
                    const scStr = Object.entries(ed.codes || {}).sort((a,b)=>b[1]-a[1]).map(([c,n]) => `${c}:${n}`).join(' ') || '-';
                    lines.push(`| ${ep} | ${fmtNum(ed.total)} | ${tps} | ${sr}% | ${avg} | ${p50} | ${p85} | ${p90} | ${p95} | ${p99} | ${scStr} |`);
                });
                lines.push('');
            });
        }
    }

    // Endpoints breakdown from live data
    const endpoints = src.endpoints || {};
    if (Object.keys(endpoints).length > 0) {
        lines.push('### Phase별 (엔드포인트)');
        lines.push('');
        lines.push('| Endpoint | Service | Total | 성공률 | Avg | P95 | P99 | Status Codes |');
        lines.push('|----------|---------|-------|--------|-----|-----|-----|--------------|');
        for (const [ep, d] of Object.entries(endpoints)) {
            const svc = (typeof epToService !== 'undefined' ? epToService[ep] : null) || '-';
            const sr = d.total > 0 ? ((d.success/d.total)*100).toFixed(1) : '0.0';
            const dur = d.durations || [];
            const avg = dur.length > 0 ? (dur.reduce((a,b)=>a+b,0)/dur.length).toFixed(0) + 'ms' : '-';
            const p95 = dur.length > 0 ? percentile(dur,95).toFixed(0) + 'ms' : '-';
            const p99 = dur.length > 0 ? percentile(dur,99).toFixed(0) + 'ms' : '-';
            const scStr = Object.entries(d.codes || {}).sort((a,b)=>b[1]-a[1]).map(([c,n]) => `${c}:${n}`).join(' ') || '-';
            lines.push(`| ${ep} | ${svc} | ${fmtNum(d.total)} | ${sr}% | ${avg} | ${p95} | ${p99} | ${scStr} |`);
        }
        lines.push('');
    }

    // Recommendation (assign) summary from live
    const assignEp = endpoints['rec-assign'] || endpoints['assign'] || endpoints['recommendation-assign'];
    if (assignEp && assignEp.total > 0) {
        const sr = ((assignEp.success/assignEp.total)*100).toFixed(1);
        const c409 = (assignEp.codes || {})['409'] || 0;
        const c404 = (assignEp.codes || {})['404'] || 0;
        lines.push('### 추천 좌석 배정 (Live)');
        lines.push('');
        lines.push('| Metric | Value |');
        lines.push('|--------|-------|');
        lines.push(`| 배정 성공률 | ${sr}% (${fmtNum(assignEp.success)} / ${fmtNum(assignEp.total)}) |`);
        lines.push(`| 경합 (409) | ${fmtNum(c409)} |`);
        lines.push(`| 연석 없음 (404) | ${fmtNum(c404)} |`);
        lines.push('');
    }

    return lines.join('\n');
}
