// ==========================================
// Theme Management
// ==========================================

const THEME_KEY = 'k6-dashboard-theme';

function getCurrentTheme() {
    return localStorage.getItem(THEME_KEY) || 'light';
}

function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(THEME_KEY, theme);
    updateThemeToggleIcon();
}

function toggleTheme() {
    const current = getCurrentTheme();
    applyTheme(current === 'dark' ? 'light' : 'dark');
}

function updateThemeToggleIcon() {
    const btn = document.getElementById('themeToggleBtn');
    if (btn) btn.textContent = getCurrentTheme() === 'dark' ? '🌙' : '☀️';
}

function initTheme() {
    applyTheme(getCurrentTheme());
}
