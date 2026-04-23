// ==========================================
// Configuration & Constants
// ==========================================

const MAX_ENDPOINTS = 5;

// Instance pricing (per hour)
const instancePricing = {
    't3.medium': 0.0416,
    't3.large': 0.0832,
    't3.xlarge': 0.1664,
    't3.2xlarge': 0.3328,
    'm5.large': 0.096,
    'm5.xlarge': 0.192,
    'm5.2xlarge': 0.384,
    'c5.large': 0.085,
    'c5.xlarge': 0.17,
    'c5.2xlarge': 0.34
};

const EKS_CONTROL_PLANE_COST = 0.10; // $0.10/hour

// Test type details
const testTypeDetails = {
    smoke: {
        name: '스모크 테스트',
        icon: '',
        description: '기본 동작 확인용 최소 부하 테스트',
        color: '#6b7280',
        purpose: '배포 직후 기능 정상 동작 여부 확인',
        scenario: '최소 사용자로 핵심 경로 smoke 검증',
        pattern: '저부하 단일 구간 (VUs 1-10, 30s)'
    },
    load: {
        name: '부하 테스트',
        icon: '',
        description: '일정한 부하로 시스템 성능 측정',
        color: '#3b82f6',
        purpose: '예상 트래픽에서의 시스템 성능 측정',
        scenario: '일반적인 사용자 부하 시뮬레이션',
        pattern: '점진적 증가 → 유지 → 감소'
    },
    stress: {
        name: '스트레스 테스트',
        icon: '',
        description: '한계점까지 부하를 증가시켜 임계점 확인',
        color: '#ef4444',
        purpose: '시스템의 처리 한계(capacity) 및 병목 지점 탐색',
        scenario: '정상 부하 → 한계 초과까지 VU 단계적 증가',
        pattern: '계단식 ramp-up (500 → 1000 → 2000 → 3000)'
    },
    spike: {
        name: '스파이크 테스트',
        icon: '',
        description: '급격한 부하 증가에 대한 시스템 반응 테스트',
        color: '#f59e0b',
        purpose: '티켓팅 오픈 등 순간 폭증 트래픽 대응력 검증',
        scenario: '평상 부하 → 순간 대량 VU 투입 → 복귀',
        pattern: '급격한 peak (100 → 2000 in 10s → 유지 → 복귀)'
    },
    soak: {
        name: '내구성 테스트',
        icon: '',
        description: '장시간 일정 부하로 메모리 누수 등 확인',
        color: '#10b981',
        purpose: '장시간 부하에서의 메모리/리소스 누수, 안정성 확인',
        scenario: '일정 VU로 장시간 연속 부하 유지',
        pattern: '일정 부하 장시간 유지 (300 VU × 1h+)'
    }
};

// Endpoint labels for display
const endpointLabels = {
    'enter': '대기열 진입',
    'status': '대기열 상태',
    'me': '내 정보',
    'booking-options': '예매 옵션',
    'section-blocks': '섹션 블록',
    'recommendation-entry': '추천좌석 진입',
    'recommendation-blocks': '추천좌석 블록',
    'recommendation-assign': '추천좌석 배정'
};

// Endpoint to service mapping for stats
const epToService = {
    'booking-options': 'Seat', 'booking-options-on': 'Seat', 'booking-options-off': 'Seat',
    'seat-groups': 'Seat', 'section-blocks': 'Seat', 'seat-section-blocks': 'Seat',
    'seat-holds': 'Seat', 'seat-entry': 'Seat', 'rec-seat-entry': 'Seat',
    'rec-blocks': 'Seat', 'rec-assign': 'Seat', 'rec-seat-hold': 'Seat',
    'blocks': 'Seat', 'assign': 'Seat',
    'recommendation-entry': 'Seat', 'recommendation-blocks': 'Seat', 'recommendation-assign': 'Seat',
    'queue-enter': 'Queue', 'queue-status': 'Queue', 'enter': 'Queue', 'status': 'Queue',
    'order-sheet': 'Order-Core', 'order-create': 'Order-Core', 'order-payment': 'Order-Core',
    'sheet': 'Order-Core', 'create': 'Order-Core', 'payment': 'Order-Core',
    'auth-me': 'Auth-Guard', 'me': 'Auth-Guard', 'loadtest-signup': 'Auth-Guard', 'loadtest-login': 'Auth-Guard'
};

// VU capacity per instance type
function getVUCapacity(instanceType) {
    const capacities = {
        't3.medium': 500,
        't3.large': 1000,
        't3.xlarge': 2000,
        't3.2xlarge': 4000,
        'm5.large': 1000,
        'm5.xlarge': 2000,
        'm5.2xlarge': 4000,
        'c5.large': 1500,
        'c5.xlarge': 3000,
        'c5.2xlarge': 6000
    };
    return capacities[instanceType] || 2000;
}
