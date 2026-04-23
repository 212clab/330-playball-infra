// ==========================================
// Utility Functions
// ==========================================

// Get current KST timestamp
function kstTimestamp() {
    return new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }).replace(/[:\s]/g, '-');
}

// Parse duration string to hours
function parseDurationToHours(duration) {
    if (duration === '1x') return 0.01; // iterations mode, estimate ~30 seconds
    const match = duration.match(/^(\d+)(s|m|h)$/);
    if (!match) return 0;
    const value = parseInt(match[1]);
    const unit = match[2];
    switch (unit) {
        case 's': return value / 3600;
        case 'm': return value / 60;
        case 'h': return value;
        default: return 0;
    }
}

// Parse duration string to milliseconds
function parseDuration(duration) {
    if (duration === '1x') return 60000; // Default 1 minute for iterations mode
    const match = duration.match(/^(\d+)(s|m|h)$/);
    if (!match) return 60000;
    const value = parseInt(match[1]);
    const unit = match[2];
    switch (unit) {
        case 's': return value * 1000;
        case 'm': return value * 60 * 1000;
        case 'h': return value * 60 * 60 * 1000;
        default: return 60000;
    }
}

// Get duration label for display
function getDurationLabel(duration) {
    if (duration === '1x') return '1회 반복';
    const match = duration.match(/^(\d+)(s|m|h)$/);
    if (!match) return duration;
    const value = parseInt(match[1]);
    const unit = match[2];
    switch (unit) {
        case 's': return `${value}초`;
        case 'm': return `${value}분`;
        case 'h': return `${value}시간`;
        default: return duration;
    }
}

// Get endpoint label
function epLabel(name) {
    return endpointLabels[name] ? `${name} (${endpointLabels[name]})` : name;
}

// Calculate percentile from array
function percentile(arr, p) {
    if (!arr || arr.length === 0) return 0;
    const sorted = [...arr].sort((a, b) => a - b);
    const idx = Math.ceil(p / 100 * sorted.length) - 1;
    return sorted[Math.max(0, idx)];
}

// Format milliseconds
function fmtMs(ms) {
    if (ms == null || isNaN(ms)) return '-';
    if (ms < 1000) return `${Math.round(ms)}ms`;
    return `${(ms / 1000).toFixed(2)}s`;
}

// Format number with commas
function fmtNum(n) {
    if (n == null || isNaN(n)) return '-';
    return n.toLocaleString();
}

// Get color for rate
function rateColor(rate) {
    if (rate >= 90) return '#22c55e';
    if (rate >= 70) return '#f59e0b';
    return '#ef4444';
}

// Get color for latency
function latencyColor(ms) {
    if (ms <= 200) return '#22c55e';
    if (ms <= 500) return '#f59e0b';
    return '#ef4444';
}

// Get color for error rate
function errorRateColor(rate) {
    if (rate <= 1) return '#22c55e';
    if (rate <= 5) return '#f59e0b';
    return '#ef4444';
}

// Parse status code from log message
function parseStatusFromLog(message) {
    const match = message.match(/status[=:]?\s*(\d{3})/i);
    if (match) return parseInt(match[1]);
    if (message.includes('200') || message.includes('OK')) return 200;
    if (message.includes('201')) return 201;
    if (message.includes('400')) return 400;
    if (message.includes('401')) return 401;
    if (message.includes('403')) return 403;
    if (message.includes('404')) return 404;
    if (message.includes('500')) return 500;
    if (message.includes('502')) return 502;
    if (message.includes('503')) return 503;
    return null;
}
