import {
    MODULE_NAME,
    LOCAL_KEY_STORAGE,
    DEFAULT_GUARD,
    DEFAULT_SETTINGS,
    DEFAULT_QUOTA_PER_UNIT,
    RECENT_TEST_WINDOW_MS,
    MODEL_ADVISORY,
} from './config.js';

// Runtime-only state (kept in RAM so settings.json stays lightweight!)
export const rt = {
    sessionApiKey: '',
    quotaPerUnit: DEFAULT_QUOTA_PER_UNIT,
    statusReport: null,
    sessionProbes: [],
    sessionSpentUsd: 0,
    claimedReqIds: new Set(),
    guardEvents: [],
    runtimePoolDead: { pool85: false, pool100: false, dayKey: '' },
    autoFallbackInFlight: false,
    isBusy: false,
    queueStopRequested: false,
    queueProgress: null,
    probeQueue: [],
    expandedProbeIds: new Set(),
};

// Lightweight internal pub/sub (keeps modules decoupled, zero circular imports)
const listeners = new Map();
export function onStateEvent(evt, fn) {
    if (!listeners.has(evt)) listeners.set(evt, new Set());
    listeners.get(evt).add(fn);
}
export function emitStateEvent(evt, payload) {
    for (const fn of (listeners.get(evt) || [])) {
        try { fn(payload); } catch (err) { console.warn('[ST-API Sentinel] event error:', err); }
    }
}

export function getCtx() {
    return window.SillyTavern?.getContext?.() || null;
}

export function getSettings() {
    const ctx = getCtx();
    if (!ctx) return structuredClone(DEFAULT_SETTINGS);
    ctx.extensionSettings = ctx.extensionSettings || {};
    if (!ctx.extensionSettings[MODULE_NAME]) {
        ctx.extensionSettings[MODULE_NAME] = structuredClone(DEFAULT_SETTINGS);
    }
    const s = ctx.extensionSettings[MODULE_NAME];
    // Migrate away heavy v1.x lastStatusReport from settings.json
    if (s.lastStatusReport) {
        delete s.lastStatusReport;
        saveSettings();
    }
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
        if (s[k] === undefined) s[k] = structuredClone(v);
    }
    if (!s.guard || typeof s.guard !== 'object') s.guard = structuredClone(DEFAULT_GUARD);
    for (const [gk, gv] of Object.entries(DEFAULT_GUARD)) {
        if (s.guard[gk] === undefined) s.guard[gk] = gv;
    }
    if (!s.testedModels || typeof s.testedModels !== 'object') s.testedModels = {};
    return s;
}

export function saveSettings() {
    const ctx = getCtx();
    if (ctx && typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
}

export function loadApiKey() {
    if (rt.sessionApiKey) return rt.sessionApiKey;
    const s = getSettings();
    if (s.rememberKeyLocal) {
        try {
            const saved = localStorage.getItem(LOCAL_KEY_STORAGE) || '';
            if (saved) { rt.sessionApiKey = saved.trim(); return rt.sessionApiKey; }
        } catch (_) { /* ignore */ }
    }
    return '';
}

export function setApiKey(val, remember) {
    const clean = String(val || '').trim();
    rt.sessionApiKey = clean;
    const s = getSettings();
    s.rememberKeyLocal = Boolean(remember);
    saveSettings();
    try {
        if (remember && clean) localStorage.setItem(LOCAL_KEY_STORAGE, clean);
        else localStorage.removeItem(LOCAL_KEY_STORAGE);
    } catch (_) { /* ignore */ }
}

export function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function toast(msg, type = 'info') {
    if (window.toastr && typeof window.toastr[type] === 'function') {
        window.toastr[type](msg, 'ST-API Sentinel');
    } else {
        console.log(`[ST-API Sentinel][${type}]`, msg);
    }
}

export function logGuardEvent(level, title, detail) {
    rt.guardEvents.unshift({
        ts: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        level, title, detail,
    });
    if (rt.guardEvents.length > 30) rt.guardEvents.length = 30;
    emitStateEvent('guard-updated');
}

export function ensurePoolDayFresh() {
    const dk = new Date().toISOString().slice(0, 10);
    if (rt.runtimePoolDead.dayKey !== dk) {
        rt.runtimePoolDead = { pool85: false, pool100: false, dayKey: dk };
    }
}

export function getAllProfiles() {
    const profiles = getCtx()?.extensionSettings?.connectionManager?.profiles;
    return Array.isArray(profiles) ? profiles : [];
}

export function getProfilesForModel(modelId) {
    return getAllProfiles().filter((p) => String(p?.model || '').trim() === modelId);
}

export function getActiveConnectionInfo() {
    const ctx = getCtx();
    const cm = ctx?.extensionSettings?.connectionManager || {};
    const prof = getAllProfiles().find((p) => p.id === cm.selectedProfile) || null;
    const model = String(prof?.model || ctx?.chatCompletionSettings?.custom_model || '').trim();
    const apiUrl = String(prof?.['api-url'] || ctx?.chatCompletionSettings?.custom_url || '').trim();
    return { profile: prof, model, apiUrl, isStapi: !apiUrl || apiUrl.toLowerCase().includes('stapi') };
}

export function isNoImgModel(model) {
    if (!model) return false;
    const adv = MODEL_ADVISORY[model];
    if (adv && typeof adv.noImg === 'boolean') return adv.noImg;
    return /^(claude-|minimax-|glm-|deepseek-)/i.test(model);
}

export function isFastProxyErrorRow(cTok, ut, isStream, frt) {
    return cTok >= 90 && cTok <= 360 && ut <= 2 && (!isStream || (frt !== null && frt > 0 && frt < 1500));
}

export function sanitizeObj(obj, secretKey) {
    const skRegex = /sk-[A-Za-z0-9_-]{16,}/g;
    const quoted = secretKey ? encodeURIComponent(secretKey) : '';
    const cleanStr = (str) => {
        let out = str;
        if (secretKey) {
            out = out.split(secretKey).join('sk-***REDACTED***');
            if (quoted) out = out.split(quoted).join('sk-***REDACTED***');
        }
        return out.replace(skRegex, 'sk-***REDACTED***');
    };
    if (typeof obj === 'string') return cleanStr(obj);
    if (Array.isArray(obj)) return obj.map((x) => sanitizeObj(x, secretKey));
    if (obj && typeof obj === 'object') {
        const res = {};
        for (const [k, v] of Object.entries(obj)) res[cleanStr(String(k))] = sanitizeObj(v, secretKey);
        return res;
    }
    return obj;
}

export function parseOther(raw) {
    if (!raw) return {};
    if (typeof raw === 'object') return raw;
    try { return JSON.parse(raw); } catch (_) { return { _raw: String(raw) }; }
}

export function normalizeGateway(url) {
    return String(url || 'https://stapi.pw').trim().replace(/\/+$/, '').replace(/\/v1$/, '');
}

export function formatFrt(ms) {
    if (typeof ms !== 'number' || ms <= 0) return 'non-stream';
    return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

export function formatAgeMs(tsMs) {
    if (!tsMs) return '';
    const sec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
    if (sec < 60) return `${sec}с`;
    if (sec < 3600) return `${Math.floor(sec / 60)}м`;
    if (sec < 86400) return `${Math.floor(sec / 3600)}ч`;
    return `${Math.floor(sec / 86400)}д`;
}

export function formatAgoSec(tsSec) {
    return tsSec ? `${formatAgeMs(tsSec * 1000)} назад` : '—';
}

export function formatTokK(n) {
    if (!n) return '0';
    return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n);
}

export function recordTestedModel(model, kind, ok, diag, cost, cutoff = null, authState = 'unknown', authNote = '') {
    const s = getSettings();
    s.testedModels[model] = { ts: Date.now(), kind, ok, diag, cost: cost ?? 0, cutoff, authState, authNote };
    const cut = Date.now() - 7 * 24 * 3600 * 1000;
    for (const [k, v] of Object.entries(s.testedModels)) {
        if (!v?.ts || v.ts < cut) delete s.testedModels[k];
    }
    saveSettings();
}

export function getRecentTestInfo(model) {
    const info = getSettings().testedModels?.[model];
    if (!info?.ts) return null;
    return {
        ...info,
        isVeryRecent: (Date.now() - info.ts) <= RECENT_TEST_WINDOW_MS,
        ageStr: formatAgeMs(info.ts),
    };
}

export function getLatestReport() {
    return rt.statusReport;
}

export function setLatestReport(report) {
    rt.statusReport = report;
    const snap = report?.status_snapshot;
    if (snap) {
        const s = getSettings();
        s.lastStatusMeta = {
            ts: report.meta?.generated_at_utc || new Date().toISOString(),
            gwOk: snap.gateway?.status === 200,
            remaining_usd: snap.balance?.remaining_usd ?? null,
            hours_left_est: snap.balance?.hours_left_est ?? null,
            pool85: snap.pools?.pool85?.state || 'unknown',
            pool100: snap.pools?.pool100?.state || 'unknown',
        };
        saveSettings();
    }
    emitStateEvent('status-updated');
}

export async function copyTextSafely(text) {
    try {
        if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; }
    } catch (_) { /* fallback below */ }
    try {
        const ta = document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.focus(); ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        return ok;
    } catch (_) { return false; }
}
