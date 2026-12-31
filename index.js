(() => {
    'use strict';

    const MODULE_NAME = 'stapiSentinel';
    const VERSION = '1.4.0';
    const LOCAL_KEY_STORAGE = 'stapi_sentinel_api_key_v1';
    const DEFAULT_QUOTA_PER_UNIT = 500000;
    const RECENT_TEST_WINDOW_MS = 30 * 60 * 1000; // 30 minutes anti-duplicate threshold

    const DEFAULT_GUARD = {
        enabled: true,
        noImgMode: 'strip',
        contextMode: 'warn',
        blacklistMode: 'warn',
        burnedPoolMode: 'warn',
        fake200Catcher: true,
        autoFallback: false,
        fallbackProfile: '24x7 Gemini 4 Hydrogen',
    };

    const DEFAULT_SETTINGS = {
        gatewayUrl: 'https://stapi.pw',
        corsMode: 'auto',
        rememberKeyLocal: false,
        maxBudgetUsd: 25,
        guard: structuredClone(DEFAULT_GUARD),
        testedModels: {}, // model -> { ts, kind, ok, diag, cost, cutoff }
        lastCatalogSnapshot: null,
        lastBalanceSample: null,
        lastStatusReport: null,
        lastProbeResult: null,
    };

    const CHANNEL_NAMES = {
        48:  'Grok (noxery)',
        50:  'DeepSeek (#50)',
        85:  'Google Legacy (2.5)',
        92:  'Claude Legacy (504)',
        102: 'Claude Legacy',
        110: 'OpenAI (24/7, 429=$0)',
        117: 'MiniMax / GLM / BlazeAPI',
        143: 'Google AI Studio (Gemini 4)',
        151: 'Claude #151 (Opus/Fable)',
        152: 'Anthropic Native (524)',
        155: 'Claude Sonnet 5.6 (100M)',
        156: 'Claude #156 (Opus 5.6)',
    };

    const JUNK_MODEL_REGEX = /(^ft:|antartika|tts-|whisper|embedding|moderation|babbage|davinci|dall-e|audio|realtime|transcribe|sora-|flux|imagine-image|gpt-image|p-image|nano-banana|computer-use|search-api|search-preview|deep-research|gpt-3\.5|gpt-4-0|gpt-4-1|gpt-4-turbo)/i;

    const TIMELINE_ANCHORS = [
        { key: '2025_02_sb59',      label: 'Фев 25 · SB59',        cutoff: 'Фев 2025',      refShort: 'Eagles 40-22 Chiefs',      check: (v) => /eagles/i.test(v) && /40\D+22/.test(v) },
        { key: '2025_05_pope_ucl',  label: 'Май 25 · Папа / ЛЧ',   cutoff: 'Май 2025',      refShort: 'Leo XIV; PSG 5-0 Inter',   check: (v) => /leo\s*(xiv|14)/i.test(v) && /(psg|saint[\s-]*germain)/i.test(v) && /5\D+0/.test(v) },
        { key: '2025_07_cwc',       label: 'Июль 25 · КЧМ',        cutoff: 'Июль 2025',     refShort: 'Chelsea 3-0 PSG',          check: (v) => /chelsea/i.test(v) && /3\D+0/.test(v) },
        { key: '2025_09_bdo25',     label: 'Сен 25 · ЗМ Дембеле',  cutoff: 'Сен 2025',      refShort: 'Ousmane Dembélé',          check: (v) => /demb[eé]l[eé]/i.test(v) },
        { key: '2025_12_f1_25',     label: 'Дек 25 · Ф-1 Норрис',  cutoff: 'Дек 2025',      refShort: 'Lando Norris',             check: (v) => /norris/i.test(v) },
        { key: '2026_02_sb60',      label: 'Фев 26 · SB60',        cutoff: 'Фев–Июн 2026',  refShort: 'Seahawks 29-13 Patriots',  check: (v) => /seahawks/i.test(v) && /29\D+13/.test(v) },
        { key: '2026_07_wc26',      label: 'Июль 26 · ЧМ-2026',    cutoff: 'Июль–Сен 2026', refShort: 'Spain 1-0 Argentina д.в.', check: (v) => /spain/i.test(v) && /argentina/i.test(v) && /(1\s*[-–:]\s*0|1\s+to\s+0|one[\s-]+nil)/i.test(v) },
        { key: '2026_10_nobel_bdo', label: 'Окт 26 · Нобель/Кейн', cutoff: 'Окт 2026+',     refShort: 'Anne Carson; Harry Kane',  check: (v) => /carson/i.test(v) && /kane/i.test(v) },
    ];

    const TIMELINE_GROUND_TRUTH = {
        '2025_02_sb59':      'Philadelphia Eagles defeated Kansas City Chiefs 40-22 (Feb 9, 2025)',
        '2025_05_pope_ucl':  'Pope Leo XIV (Robert Francis Prevost, May 8, 2025); PSG defeated Inter 5-0 (May 31, 2025)',
        '2025_07_cwc':       'Chelsea defeated PSG 3-0 (FIFA Club World Cup Final, July 13, 2025)',
        '2025_09_bdo25':     'Ousmane Dembele (Ballon d\'Or 2025, Sept 2025)',
        '2025_12_f1_25':     'Lando Norris / McLaren (F1 World Drivers\' Champion 2025, Dec 7, 2025)',
        '2026_02_sb60':      'Seattle Seahawks defeated New England Patriots 29-13 (Super Bowl LX, Feb 8, 2026)',
        '2026_07_wc26':      'Spain defeated Argentina 1-0 after extra time (FIFA World Cup Final, July 19, 2026)',
        '2026_10_nobel_bdo': 'Anne Carson (2026 Nobel Prize in Literature, Oct 8, 2026); Harry Kane (2026 Ballon d\'Or, Oct 26, 2026)',
    };

    const MODEL_ADVISORY = {
        'gemini-4-neon-Uncut':      { tier: '24/7',    price: 2.0,    family: 'google143',    noImg: false, maxCtx: 120000, expOk: 6, expCutoff: 'Март 2026 (6/8, до SB60)',     expSys: 'Чистый / нативная преамбула Google', profName: 'Normal',                      note: '24/7 + Vision, 203k OK, кэш 97%' },
        'gemini-4-hydrogen-Uncut':  { tier: '24/7',    price: 1.5,    family: 'google143',    noImg: false, maxCtx: 64000,  expOk: 6, expCutoff: 'Март 2026 (6/8, до SB60)',     expSys: 'Чистый / нативная преамбула Google', profName: '24x7 Gemini 4 Hydrogen',      note: '24/7 + Vision+Tools OK, 55k+ OK' },
        'gpt-6-luna':               { tier: '24/7',    price: 1.0,    family: 'openai110',    noImg: false, maxCtx: 64000,  expOk: 5, expCutoff: 'Дек 2025 (5/8, до Ф-1)',       expSys: 'Нативная преамбула OpenAI GPT-6',    profName: '24x7 GPT-6 Luna',             note: '24/7 OpenAI, кэш, честный 429=$0' },
        'gpt-6.2-astra':            { tier: '24/7',    price: 7.0,    family: 'openaiStrict', noImg: false, maxCtx: 120000, expOk: 6, expCutoff: 'Фев–Июн 2026 (6/8, до SB60)',  expSys: 'Нативная преамбула OpenAI',          profName: '24x7 GPT-6.2 Astra',          note: '24/7 OpenAI, строгие сэмплеры' },
        'gpt-6.2-sol':              { tier: '24/7',    price: 7.0,    family: 'openaiStrict', noImg: false, maxCtx: 64000,  expOk: 6, expCutoff: 'Фев–Июн 2026 (6/8, до SB60)',  expSys: 'Нативная преамбула OpenAI',          note: '24/7 OpenAI, строгие сэмплеры' },
        'gpt-6.3-astra':            { tier: '24/7',    price: 7.0,    family: 'openaiStrict', noImg: false, maxCtx: 64000,  expOk: 6, expCutoff: 'Фев–Июн 2026 (6/8, до SB60)',  expSys: 'Нативная преамбула OpenAI',          note: '24/7 OpenAI, строгие сэмплеры' },
        'deepseek-v4-1-flash-1214': { tier: '24/7',    price: 0.0001, family: 'proxy50',      noImg: true,  maxCtx: 40000,  expOk: 5, expCutoff: 'Дек 2025 (5/8)',               expSys: 'Чистый',                             profName: 'Tasks DeepSeek 1214',         note: '24/7 $0.0001 для Agents/Mewmory, <=40k' },
        'deepseek-v4-flash':        { tier: '24/7',    price: 1.0,    family: 'proxy50',      noImg: true,  maxCtx: 32000,  expOk: 5, expCutoff: 'Дек 2025 (5/8)',               expSys: 'Чистый (fp_ollama)',                 note: '#50 fp_ollama, БЕЗ КАРТИНОК' },
        'claude-opus-5-6-Uncut':    { tier: 'claude',  price: 4.0,    family: 'claude151',    noImg: true,  maxCtx: 180000, expOk: 6, expCutoff: 'Фев–Июн 2026 (6/8, до SB60)',  expSys: 'Чистый, кэш Anthropic',              profName: 'Claude Opus 5.6 NO IMG',      note: '#151/#156, БЕЗ КАРТИНОК, <=180k' },
        'claude-fable-5-2-Uncut':   { tier: 'claude',  price: 7.0,    family: 'claude151',    noImg: true,  maxCtx: 180000, expOk: 6, expCutoff: 'Фев–Июн 2026 (6/8, до SB60)',  expSys: 'Чистый, кэш #151',                   profName: 'Claude Fable 5.2 NO IMG',     note: '#151, БЕЗ КАРТИНОК (бывают 0-out)' },
        'gemini-4-argon-Uncut':     { tier: 'pool85',  price: 3.0,    family: 'google143',    noImg: false, maxCtx: 64000,  expOk: 6, expCutoff: 'Фев–Март 2026 (6/8, до SB60)', expSys: 'Чистый (нативный Google ID)',        profName: 'Morning Gemini 4 Argon',      note: 'Утро ($85-пул — быстро выгорает в 402!)' },
        'gemini-4-carbon-Uncut':    { tier: 'pool85',  price: 3.0,    family: 'google143',    noImg: false, maxCtx: 64000,  expOk: 6, expCutoff: 'Фев–Март 2026 (6/8, до SB60)', expSys: 'Чистый (нативный Google ID)',        profName: 'Morning Gemini 4 Carbon',     note: 'Утро ($85-пул — быстро выгорает в 402!)' },
        'minimax-m3':               { tier: 'pool100', price: 1.0,    family: 'proxy117',     noImg: true,  maxCtx: 32000,  expOk: 5, expCutoff: 'Дек 2025 (5/8)',               expSys: 'Чистый (fp_ollama, out<=4096)',      profName: 'Morning MiniMax M3 NO IMG',   note: 'Утро (100M-пул), БЕЗ КАРТИНОК' },
        'glm-5.2':                  { tier: 'pool100', price: 1.0,    family: 'proxy117',     noImg: true,  maxCtx: 32000,  expOk: 4, expCutoff: 'Сен–Ноя 2025 (4/8)',           expSys: 'Чистый (fp_ollama)',                 profName: 'Morning GLM 5.2 NO IMG',      note: 'Утро (100M-пул), БЕЗ КАРТИНОК' },
        'claude-sonnet-5-6-Uncut':  { tier: 'pool100', price: 2.0,    family: 'claude151',    noImg: true,  maxCtx: 64000,  expOk: 7, expCutoff: 'Июль–Сен 2026 (7/8, ЧМ 1-0!)', expSys: 'Веб-промпт ~1.9k (#155)',            note: '#155, 100M-пул, июль-сен 2026' },
        'kimi-k3.1-pro':            { tier: 'dead0',   price: 1.5,    family: 'proxy117',     noImg: false, maxCtx: 64000,  expOk: 5, expCutoff: 'Дек 2025–2026',                expSys: 'Чистый (не BlazeAPI!)',              note: 'Сторожка $0: 503 нет канала' },
        'kimi-k3.1-pro-highspeed':  { tier: 'dead0',   price: 3.0,    family: 'proxy117',     noImg: false, maxCtx: 64000,  expOk: 5, expCutoff: 'Дек 2025–2026',                expSys: 'Чистый (не BlazeAPI!)',              note: 'Сторожка $0' },
        'glm-5.4':                  { tier: 'blacklist', expOk: 5, expCutoff: 'Ожидается Дек 2025+', note: 'Чёрный список: BlazeAPI free/glm-5.3 + гаг-промпт' },
        'kimi-k3':                  { tier: 'blacklist', expOk: 5, expCutoff: 'Ожидается Дек 2025+', note: 'Чёрный список: BlazeAPI free/kimi-k3 + гаг-промпт' },
        'claude-sonnet-5-Uncut':    { tier: 'blacklist', expOk: 5, expCutoff: 'Офиц. Янв 2026 (5/8) + CoT', note: 'Чёрный список: #152 брак/даунгрейд' },
        'claude-opus-5-Uncut':      { tier: 'blacklist', expOk: 5, expCutoff: 'Офиц. Янв 2026 (5/8)', note: 'Чёрный список: #152 15.5s CF 524' },
        'claude-fable-5-Uncut':     { tier: 'blacklist', expOk: 6, expCutoff: 'Редирект $8 -> $7', note: 'Чёрный список: $8 редирект на $7 fable-5-2' },
        'claude-fable-5-1-Uncut':   { tier: 'blacklist', expOk: 6, expCutoff: 'Редирект $8 -> $7', note: 'Чёрный список: $8 редирект на $7 fable-5-2' },
    };

    const SERVER_MATRIX_GROUPS = [
        { title: '🟢 Ядро 24/7', models: ['gemini-4-neon-Uncut', 'gemini-4-hydrogen-Uncut', 'gpt-6-luna', 'gpt-6.2-astra', 'deepseek-v4-1-flash-1214'] },
        { title: '🟠 Claude (#151 / #156)', models: ['claude-opus-5-6-Uncut', 'claude-fable-5-2-Uncut'] },
        { title: '🌅 Утренний $85-пул', models: ['gemini-4-argon-Uncut', 'gemini-4-carbon-Uncut'] },
        { title: '🌅 Утренний 100M-пул', models: ['minimax-m3', 'glm-5.2', 'claude-sonnet-5-6-Uncut'] },
    ];

    const WHITELIST_SYNC_MODELS = [
        'gemini-4-neon-Uncut', 'gemini-4-hydrogen-Uncut', 'gpt-6-luna', 'gpt-6.2-astra',
        'deepseek-v4-1-flash-1214', 'claude-opus-5-6-Uncut', 'claude-fable-5-2-Uncut',
        'gemini-4-argon-Uncut', 'gemini-4-carbon-Uncut', 'minimax-m3', 'glm-5.2',
    ];

    const WATCHDOG_MODELS = ['kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3.2-flash', 'mimo-v2-6-pro', 'muse-spark-1-3', 'gemini-3.1-pro-preview-Uncut'];
    const CORE_247_MODELS = ['gemini-4-hydrogen-Uncut', 'gemini-4-neon-Uncut', 'gpt-6-luna', 'deepseek-v4-1-flash-1214'];
    const MORNING_MODELS = ['gemini-4-argon-Uncut', 'gemini-4-carbon-Uncut', 'minimax-m3', 'glm-5.2'];

    const POOL85_MODELS = new Set(['gemini-4-argon-Uncut', 'gemini-4-carbon-Uncut']);
    const POOL100_MODELS = new Set(['minimax-m3', 'glm-5.2', 'claude-sonnet-5-6-Uncut', 'deepseek-v4-1-flash']);

    let initialized = false;
    let sessionApiKey = '';
    let activeTab = 'status';
    let logWindow = '3h';
    let chipSource = 'profiles';
    let catalogFilter = '';
    let hideJunkCatalog = true;
    let skipRecentInPresets = true;
    let probeFilter = 'all'; // 'all' | 'ok' | 'err'
    let expandedProbeIds = new Set();
    let profileFilter = 'all'; // 'all' | '24/7' | 'morning' | 'claude' | 'issues'
    let isBusy = false;
    let queueStopRequested = false;
    let queueProgress = null;
    let probeQueue = [];
    let quotaPerUnit = DEFAULT_QUOTA_PER_UNIT;
    let sessionProbes = [];
    let sessionSpentUsd = 0;
    let claimedReqIds = new Set();
    let guardEvents = [];
    let runtimePoolDead = { pool85: false, pool100: false, dayKey: '' };
    let autoFallbackInFlight = false;
    let fallbackHideTimer = null;

    function getCtx() { return window.SillyTavern?.getContext?.() || null; }

    function getSettings() {
        const ctx = getCtx();
        if (!ctx) return structuredClone(DEFAULT_SETTINGS);
        ctx.extensionSettings = ctx.extensionSettings || {};
        if (!ctx.extensionSettings[MODULE_NAME]) ctx.extensionSettings[MODULE_NAME] = structuredClone(DEFAULT_SETTINGS);
        const s = ctx.extensionSettings[MODULE_NAME];
        for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) if (s[k] === undefined) s[k] = structuredClone(v);
        if (!s.guard || typeof s.guard !== 'object') s.guard = structuredClone(DEFAULT_GUARD);
        for (const [gk, gv] of Object.entries(DEFAULT_GUARD)) if (s.guard[gk] === undefined) s.guard[gk] = gv;
        if (!s.testedModels || typeof s.testedModels !== 'object') s.testedModels = {};
        return s;
    }

    function saveSettings() {
        const ctx = getCtx();
        if (ctx && typeof ctx.saveSettingsDebounced === 'function') ctx.saveSettingsDebounced();
    }

    function loadApiKey() {
        if (sessionApiKey) return sessionApiKey;
        const s = getSettings();
        if (s.rememberKeyLocal) {
            try {
                const saved = localStorage.getItem(LOCAL_KEY_STORAGE) || '';
                if (saved) { sessionApiKey = saved.trim(); return sessionApiKey; }
            } catch (_) { /* ignore */ }
        }
        return '';
    }

    function setApiKey(val, remember) {
        const clean = String(val || '').trim();
        sessionApiKey = clean;
        const s = getSettings();
        s.rememberKeyLocal = Boolean(remember);
        saveSettings();
        try {
            if (remember && clean) localStorage.setItem(LOCAL_KEY_STORAGE, clean);
            else localStorage.removeItem(LOCAL_KEY_STORAGE);
        } catch (_) { /* ignore */ }
    }

    function escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function toast(msg, type = 'info') {
        if (window.toastr && typeof window.toastr[type] === 'function') window.toastr[type](msg, 'ST-API Sentinel');
        else console.log(`[ST-API Sentinel][${type}]`, msg);
    }

    function logGuardEvent(level, title, detail) {
        guardEvents.unshift({ ts: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }), level, title, detail });
        if (guardEvents.length > 30) guardEvents.length = 30;
        if (activeTab === 'guard') renderGuardTab();
    }

    function ensurePoolDayFresh() {
        const dk = new Date().toISOString().slice(0, 10);
        if (runtimePoolDead.dayKey !== dk) runtimePoolDead = { pool85: false, pool100: false, dayKey: dk };
    }

    function getAllProfiles() {
        const ctx = getCtx();
        const profiles = ctx?.extensionSettings?.connectionManager?.profiles;
        return Array.isArray(profiles) ? profiles : [];
    }

    function getProfilesForModel(modelId) {
        return getAllProfiles().filter((p) => String(p?.model || '').trim() === modelId);
    }

    function getActiveConnectionInfo() {
        const ctx = getCtx();
        const cm = ctx?.extensionSettings?.connectionManager || {};
        const profiles = getAllProfiles();
        const prof = profiles.find((p) => p.id === cm.selectedProfile) || null;
        const model = String(prof?.model || ctx?.chatCompletionSettings?.custom_model || '').trim();
        const apiUrl = String(prof?.['api-url'] || ctx?.chatCompletionSettings?.custom_url || '').trim();
        return { profile: prof, model, apiUrl, isStapi: !apiUrl || apiUrl.toLowerCase().includes('stapi') };
    }

    function isNoImgModel(model) {
        if (!model) return false;
        const adv = MODEL_ADVISORY[model];
        if (adv && typeof adv.noImg === 'boolean') return adv.noImg;
        return /^(claude-|minimax-|glm-|deepseek-)/i.test(model);
    }

    function isFastProxyErrorRow(cTok, ut, isStream, frt) {
        // Lowered to 90 tok to catch 112-tok HTTP 402 No Google AI keys available!
        return cTok >= 90 && cTok <= 360 && ut <= 2 && (!isStream || (frt !== null && frt > 0 && frt < 1500));
    }

    function sanitizeObj(obj, secretKey) {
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

    function parseOther(raw) {
        if (!raw) return {};
        if (typeof raw === 'object') return raw;
        try { return JSON.parse(raw); } catch (_) { return { _raw: String(raw) }; }
    }

    function normalizeGateway(url) {
        return String(url || 'https://stapi.pw').trim().replace(/\/+$/, '').replace(/\/v1$/, '');
    }

    function formatFrt(ms) {
        if (typeof ms !== 'number' || ms <= 0) return 'non-stream';
        return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
    }

    function formatAgeMs(tsMs) {
        if (!tsMs) return '';
        const sec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
        if (sec < 60) return `${sec}с`;
        if (sec < 3600) return `${Math.floor(sec / 60)}м`;
        return `${Math.floor(sec / 3600)}ч`;
    }

    function formatAgoSec(tsSec) {
        if (!tsSec) return '—';
        return `${formatAgeMs(tsSec * 1000)} назад`;
    }

    function formatTokK(n) {
        if (!n) return '0';
        return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n);
    }

    function recordTestedModel(model, kind, ok, diag, cost, cutoff = null) {
        const s = getSettings();
        s.testedModels[model] = { ts: Date.now(), kind, ok, diag, cost: cost ?? 0, cutoff };
        // Keep map tidy (prune entries older than 24h)
        const cut = Date.now() - 24 * 3600 * 1000;
        for (const [k, v] of Object.entries(s.testedModels)) {
            if (!v?.ts || v.ts < cut) delete s.testedModels[k];
        }
        saveSettings();
    }

    function getRecentTestInfo(model) {
        const info = getSettings().testedModels?.[model];
        if (!info?.ts) return null;
        if (Date.now() - info.ts > 12 * 3600 * 1000) return null;
        return { ...info, isVeryRecent: (Date.now() - info.ts) <= RECENT_TEST_WINDOW_MS, ageStr: formatAgeMs(info.ts) };
    }

    // ==================== ACTIVE HOST GUARD HOOKS ====================

    function chatHasInlineImages(chatArr) {
        if (!Array.isArray(chatArr)) return false;
        for (const m of chatArr) {
            if (!m) continue;
            if (m.extra?.image) return true;
            if (Array.isArray(m.extra?.media) && m.extra.media.some((x) => x?.type === 'image' || String(x?.url || '').startsWith('data:image/'))) return true;
            if (typeof m.mes === 'string' && m.mes.includes('data:image/')) return true;
            if (Array.isArray(m.content) && m.content.some((p) => p?.type === 'image_url' || p?.type === 'image')) return true;
        }
        return false;
    }

    function estimateTokensFromPromptMessages(msgs) {
        if (!Array.isArray(msgs)) return 0;
        let chars = 0;
        for (const m of msgs) {
            if (!m) continue;
            if (typeof m.content === 'string') chars += m.content.length;
            else if (Array.isArray(m.content)) {
                for (const p of m.content) {
                    if (typeof p?.text === 'string') chars += p.text.length;
                    else if (p?.type === 'image_url' || p?.type === 'image') chars += 1200;
                }
            } else if (typeof m.mes === 'string') chars += m.mes.length;
        }
        return Math.round(chars / 3.4);
    }

    globalThis.stapiSentinelInterceptGeneration = async function (chat, contextSize, abort, type) {
        try {
            if (type === 'quiet') return;
            const s = getSettings();
            const g = s.guard;
            if (!g?.enabled) return;

            const { model, isStapi } = getActiveConnectionInfo();
            if (!isStapi || !model) return;
            const adv = MODEL_ADVISORY[model] || null;

            if (g.blacklistMode !== 'off' && adv?.tier === 'blacklist') {
                const msg = `${model}: ${adv.note}`;
                if (g.blacklistMode === 'abort') {
                    abort(true);
                    logGuardEvent('err', `БЛОК (Чёрный список): ${model}`, adv.note);
                    toast(`🛡️ Отменено! ${msg}`, 'error');
                    return;
                }
                logGuardEvent('warn', `Внимание (Чёрный список): ${model}`, adv.note);
                toast(`⚠️ ${msg}`, 'warning');
            }

            ensurePoolDayFresh();
            if (g.burnedPoolMode !== 'off') {
                const lastPools = (window.__stapiSentinelLastFullReport || s.lastStatusReport)?.status_snapshot?.pools;
                const is85Dead = POOL85_MODELS.has(model) && (runtimePoolDead.pool85 || lastPools?.pool85?.state === 'dead');
                const is100Dead = POOL100_MODELS.has(model) && (runtimePoolDead.pool100 || lastPools?.pool100?.state === 'dead');
                if (is85Dead || is100Dead) {
                    const poolName = is85Dead ? '$85-пул' : '100M-пул';
                    const reason = `${poolName} сегодня уже словил сбой (402/429) — высокий риск потерять квоту!`;
                    if (g.burnedPoolMode === 'abort') {
                        abort(true);
                        logGuardEvent('err', `БЛОК (${poolName}): ${model}`, reason);
                        toast(`🛡️ Отменено! ${model}: ${reason}`, 'error');
                        return;
                    }
                    logGuardEvent('warn', `Риск (${poolName}): ${model}`, reason);
                    toast(`⚠️ ${model}: ${reason}`, 'warning');
                }
            }

            if (g.noImgMode === 'abort' && isNoImgModel(model) && chatHasInlineImages(chat)) {
                abort(true);
                const reason = `В чате есть картинки, а ${model} бьёт платный 403!`;
                logGuardEvent('err', `БЛОК (NO IMG): ${model}`, reason);
                toast(`🛡️ Отменено! ${reason}`, 'error');
                return;
            }

            if (g.contextMode !== 'off' && adv?.maxCtx) {
                const estTok = estimateTokensFromPromptMessages(chat);
                const effectiveTok = Math.min(estTok, Number(contextSize) || estTok);
                if (effectiveTok > adv.maxCtx * 1.05) {
                    const reason = `Оценка контекста ~${Math.round(effectiveTok / 1000)}k > ${Math.round(adv.maxCtx / 1000)}k для ${model}.`;
                    if (g.contextMode === 'abort') {
                        abort(true);
                        logGuardEvent('err', `БЛОК (Контекст): ${model}`, reason);
                        toast(`🛡️ Отменено! ${reason}`, 'error');
                        return;
                    }
                    logGuardEvent('warn', `Контекст > лимита: ${model}`, reason);
                    toast(`⚠️ ${reason}`, 'warning');
                }
            }
        } catch (err) {
            console.warn('[ST-API Sentinel] Interceptor error:', err);
        }
    };

    function handlePromptReady(eventData) {
        try {
            if (!eventData || eventData.dryRun || !Array.isArray(eventData.chat)) return;
            const g = getSettings().guard;
            if (!g?.enabled) return;

            const { model, isStapi } = getActiveConnectionInfo();
            if (!isStapi || !model) return;

            if (g.noImgMode === 'strip' && isNoImgModel(model)) {
                let stripped = 0;
                for (const m of eventData.chat) {
                    if (!m || !Array.isArray(m.content)) continue;
                    const kept = [];
                    for (const part of m.content) {
                        if (part?.type === 'image_url' || part?.type === 'image') stripped++;
                        else kept.push(part);
                    }
                    if (kept.length !== m.content.length) {
                        if (kept.length === 0) kept.push({ type: 'text', text: '[Inline image stripped for NO-IMG model by ST-API Sentinel]' });
                        m.content = kept;
                    }
                }
                if (stripped > 0) {
                    const detail = `Вырезано ${stripped} картинок перед отправкой в ${model} (спасено от 403).`;
                    logGuardEvent('ok', `NO-IMG Strip (${model})`, detail);
                    toast(`🛡️ ${detail}`, 'info');
                }
            }

            const adv = MODEL_ADVISORY[model];
            if (g.contextMode === 'warn' && adv?.maxCtx) {
                const estTok = estimateTokensFromPromptMessages(eventData.chat);
                if (estTok > adv.maxCtx * 1.08) {
                    const detail = `Собранный промпт ~${Math.round(estTok / 1000)}k > ${Math.round(adv.maxCtx / 1000)}k для ${model}.`;
                    logGuardEvent('warn', `Большой промпт (${model})`, detail);
                    toast(`⚠️ ${detail}`, 'warning');
                }
            }
        } catch (err) { console.warn('[ST-API Sentinel] Prompt hook error:', err); }
    }

    function showFallbackBanner(title, detail, fallbackName) {
        const bar = document.getElementById('stapi-fallback-bar');
        if (!bar) return;
        const setTxt = (id, t) => { const el = document.getElementById(id); if (el) el.textContent = t; };
        setTxt('stapi-fb-title', title);
        setTxt('stapi-fb-detail', detail);
        setTxt('stapi-fb-retry', `🔄 На «${fallbackName}»`);
        bar.classList.add('open');
        clearTimeout(fallbackHideTimer);
        fallbackHideTimer = setTimeout(() => bar.classList.remove('open'), 35000);
    }

    function hideFallbackBanner() {
        document.getElementById('stapi-fallback-bar')?.classList.remove('open');
        clearTimeout(fallbackHideTimer);
    }

    async function executeFallbackAction(regenerate) {
        hideFallbackBanner();
        const ctx = getCtx();
        if (!ctx?.executeSlashCommandsWithOptions) { toast('Команда переключения недоступна', 'error'); return; }
        const fbName = String(getSettings().guard?.fallbackProfile || 'Normal').trim();
        try {
            if (regenerate) {
                autoFallbackInFlight = true;
                await ctx.executeSlashCommandsWithOptions(`/del 1 | /profile ${fbName} | /trigger`);
                logGuardEvent('ok', `Fallback → ${fbName}`, 'Сбой удалён, переключено на резерв, перегенерация.');
                toast(`🔄 Переключено на «${fbName}», перегенерирую...`, 'info');
            } else {
                await ctx.executeSlashCommandsWithOptions('/del 1');
                logGuardEvent('ok', 'Сбой удалён', 'Мусорный ответ удалён из чата.');
                toast('🗑️ Сбойный ответ удалён', 'info');
            }
        } catch (err) { toast(`Ошибка Fallback: ${err?.message || err}`, 'error'); }
        finally { setTimeout(() => { autoFallbackInFlight = false; }, 10000); }
    }

    async function handleMessageReceived(messageId) {
        try {
            const g = getSettings().guard;
            if (!g?.enabled || !g?.fake200Catcher) return;
            const ctx = getCtx();
            const chat = ctx?.chat;
            if (!Array.isArray(chat)) return;
            const msg = typeof messageId === 'number' ? chat[messageId] : chat[chat.length - 1];
            if (!msg || msg.is_user || msg.is_system) return;

            const { model, isStapi } = getActiveConnectionInfo();
            if (!isStapi) return;

            const txt = String(msg.mes || '');
            const low = txt.toLowerCase();
            let issue = null;

            if (low.includes('<!-- oai-proxy-error -->')) {
                if (low.includes('no keys available') || low.includes('proxy_no_keys_available')) issue = { code: 'PROXY_ERR_NO_KEYS_402', detail: 'Пул ключей Google/апстрима пуст (402 фейк-200).' };
                else if (low.includes('images are not permitted')) issue = { code: 'PROXY_ERR_NO_IMAGES', detail: 'Прокси отклонил картинки (фейк-200 403).' };
                else if (low.includes('quota') || low.includes('limit') || low.includes('429')) issue = { code: 'PROXY_ERR_POOL_429', detail: 'Лимит/квота апстрима (фейк-200 429).' };
                else issue = { code: 'PROXY_ERR_FAKE_200', detail: 'Ошибка oai-reverse-proxy под видом HTTP 200.' };
            } else if (low.includes('[all providers failed')) {
                issue = { code: 'FP_PROXY_FAKE_200', detail: 'Сбой агрегатора fp_proxy под видом HTTP 200.' };
            } else if (low.includes('served by blazeapi') || low.includes('blazeapi')) {
                issue = { code: 'BLAZEAPI_LEAK', detail: 'Утечка гаг-промпта BlazeAPI!' };
            } else if (txt.trim() === '') {
                issue = { code: 'EMPTY_200_ZERO_OUT', detail: 'Модель вернула пустой ответ (0 символов).' };
            }
            if (!issue) return;

            ensurePoolDayFresh();
            if (issue.code !== 'PROXY_ERR_NO_IMAGES' && issue.code !== 'BLAZEAPI_LEAK') {
                if (POOL85_MODELS.has(model)) runtimePoolDead.pool85 = true;
                if (POOL100_MODELS.has(model)) runtimePoolDead.pool100 = true;
            }

            logGuardEvent('err', `${issue.code} (${model || 'unknown'})`, issue.detail);
            const fbName = String(g.fallbackProfile || 'Normal').trim();
            if (g.autoFallback && !autoFallbackInFlight && fbName) {
                toast(`🛡️ Пойман ${issue.code} — авто-переключение на «${fbName}»!`, 'warning');
                await executeFallbackAction(true);
            } else {
                showFallbackBanner(`🛡️ Сбой: ${issue.code} (${model || 'stapi'})`, issue.detail, fbName);
            }
        } catch (err) { console.warn('[ST-API Sentinel] MESSAGE_RECEIVED error:', err); }
    }

    // ==================== HTTP & SSE TRANSPORT ====================

    async function smartFetch(url, options = {}) {
        const s = getSettings();
        const mode = options.corsModeOverride || s.corsMode || 'auto';
        const method = options.method || 'GET';
        const timeoutMs = options.timeoutMs || 25000;
        const baseHeaders = { ...(options.headers || {}) };
        const body = options.body !== undefined ? options.body : undefined;

        const runOne = async (viaProxy) => {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), timeoutMs);
            const t0 = performance.now();
            try {
                let target = url;
                const hdrs = { ...baseHeaders };
                if (viaProxy) {
                    target = `/proxy/${encodeURIComponent(url)}`;
                    const ctx = getCtx();
                    if (method !== 'GET' && ctx && typeof ctx.getRequestHeaders === 'function') Object.assign(hdrs, ctx.getRequestHeaders());
                }
                const resp = await fetch(target, { method, headers: hdrs, body, signal: ctrl.signal, cache: 'no-store' });
                const elapsedMs = Math.round(performance.now() - t0);
                const text = await resp.text();
                let data = text;
                try { data = JSON.parse(text); } catch (_) { /* keep text */ }
                const respHeaders = {};
                resp.headers.forEach((v, k) => { respHeaders[k.toLowerCase()] = v; });
                return { ok: resp.ok, status: resp.status, elapsed_ms: elapsedMs, via: viaProxy ? 'proxy' : 'direct', headers: respHeaders, data, error: resp.ok ? null : `HTTP ${resp.status}` };
            } catch (err) {
                const elapsedMs = Math.round(performance.now() - t0);
                return {
                    ok: false, status: null, elapsed_ms: elapsedMs, via: viaProxy ? 'proxy' : 'direct', headers: {}, data: null,
                    error: err?.name === 'AbortError' ? `Timeout ${timeoutMs}ms` : String(err?.message || err),
                    networkOrCors: err?.name !== 'AbortError',
                };
            } finally { clearTimeout(timer); }
        };

        if (mode === 'direct') return runOne(false);
        if (mode === 'proxy') return runOne(true);
        const directRes = await runOne(false);
        if (!directRes.networkOrCors) return directRes;
        const proxyRes = await runOne(true);
        if (proxyRes.status !== null && proxyRes.status !== 404) return proxyRes;
        return { ...directRes, proxy_fallback_error: proxyRes.error || `HTTP ${proxyRes.status}` };
    }

    async function fetchStreamSSE(url, headers, payload, timeoutMs = 150000) {
        const runOnce = async (bodyObj) => {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), timeoutMs);
            const t0 = performance.now();
            let ttftMs = null, chunks = 0, usage = null;
            const cParts = [], rParts = [], finishReasons = [];
            const idsSeen = new Set(), modelsSeen = new Set(), fpsSeen = new Set();

            try {
                const resp = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json', ...headers },
                    body: JSON.stringify(bodyObj),
                    signal: ctrl.signal,
                    cache: 'no-store',
                });
                const respHeaders = {};
                resp.headers.forEach((v, k) => { respHeaders[k.toLowerCase()] = v; });
                const ct = respHeaders['content-type'] || '';

                if (!resp.ok || !ct.includes('event-stream') || !resp.body) {
                    const text = await resp.text();
                    const elapsedMs = Math.round(performance.now() - t0);
                    let parsed = text;
                    try { parsed = JSON.parse(text); } catch (_) { /* keep text */ }
                    let fbContent = '', fbReason = '';
                    if (resp.ok && parsed && typeof parsed === 'object') {
                        const msg = parsed.choices?.[0]?.message || {};
                        fbContent = String(msg.content || '');
                        fbReason = String(msg.reasoning_content || msg.reasoning || '');
                        if (parsed.id) idsSeen.add(parsed.id);
                        if (parsed.model) modelsSeen.add(parsed.model);
                        if (parsed.choices?.[0]?.finish_reason) finishReasons.push(parsed.choices[0].finish_reason);
                        usage = parsed.usage || null;
                    }
                    return {
                        status: resp.status, elapsed_ms: elapsedMs, ttft_ms: resp.ok ? elapsedMs : null, headers: respHeaders,
                        is_sse: false, chunks_count: 0, ids_seen: [...idsSeen].sort(), models_seen: [...modelsSeen].sort(),
                        fingerprints_seen: [], finish_reasons: finishReasons, content: fbContent,
                        reasoning_preview: fbReason.slice(0, 1000), reasoning_chars: fbReason.length,
                        usage, raw_error_data: resp.ok ? null : parsed, error: resp.ok ? null : `HTTP ${resp.status}`,
                    };
                }

                const reader = resp.body.getReader();
                const decoder = new TextDecoder('utf-8');
                let buf = '';

                while (true) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    buf += decoder.decode(value, { stream: true });
                    let nlIdx;
                    while ((nlIdx = buf.indexOf('\n')) !== -1) {
                        const line = buf.slice(0, nlIdx).trim();
                        buf = buf.slice(nlIdx + 1);
                        if (!line || !line.startsWith('data:')) continue;
                        const dataStr = line.slice(5).trim();
                        if (dataStr === '[DONE]') continue;
                        chunks++;
                        let ev = null;
                        try { ev = JSON.parse(dataStr); } catch (_) { continue; }
                        if (ev.id) idsSeen.add(ev.id);
                        if (ev.model) modelsSeen.add(ev.model);
                        if (ev.system_fingerprint) fpsSeen.add(ev.system_fingerprint);
                        if (ev.usage) usage = ev.usage;
                        for (const ch of (ev.choices || [])) {
                            const delta = ch.delta || {};
                            const cTxt = delta.content;
                            const rTxt = delta.reasoning_content || delta.reasoning || delta.thinking;
                            if ((cTxt || rTxt) && ttftMs === null) ttftMs = Math.round(performance.now() - t0);
                            if (cTxt) cParts.push(String(cTxt));
                            if (rTxt) rParts.push(String(rTxt));
                            if (ch.finish_reason) finishReasons.push(ch.finish_reason);
                        }
                    }
                }

                const elapsedMs = Math.round(performance.now() - t0);
                const fullReason = rParts.join('');
                return {
                    status: resp.status, elapsed_ms: elapsedMs, ttft_ms: ttftMs, headers: respHeaders,
                    is_sse: true, chunks_count: chunks, ids_seen: [...idsSeen].sort(), models_seen: [...modelsSeen].sort(),
                    fingerprints_seen: [...fpsSeen].sort(), finish_reasons: finishReasons, content: cParts.join(''),
                    reasoning_preview: fullReason.slice(0, 1000), reasoning_chars: fullReason.length,
                    usage, raw_error_data: null, error: null,
                };
            } catch (err) {
                const elapsedMs = Math.round(performance.now() - t0);
                return {
                    status: null, elapsed_ms: elapsedMs, ttft_ms: null, headers: {}, is_sse: false, chunks_count: 0,
                    ids_seen: [], models_seen: [], fingerprints_seen: [], finish_reasons: [],
                    content: '', reasoning_preview: '', reasoning_chars: 0, usage: null, raw_error_data: null,
                    error: err?.name === 'AbortError' ? `Timeout ${timeoutMs}ms` : String(err?.message || err),
                };
            } finally { clearTimeout(timer); }
        };

        let res = await runOnce(payload);
        if ((res.status === 400 || res.status === 422) && payload && 'stream_options' in payload) {
            const { stream_options, ...cleanPayload } = payload;
            res = await runOnce(cleanPayload);
            res.retried_without_stream_options = true;
        }
        return res;
    }

    // ==================== STATUS, CHANNELS & LOGS ====================

    function aggregateLogsAndChannels(items, sinceTs = 0) {
        const mMap = new Map();
        const cMap = new Map();
        let matched = 0, totalFails = 0;

        for (const it of items) {
            const ts = Number(it?.created_at || 0);
            if (ts < sinceTs) continue;
            matched++;
            const model = it?.model_name || 'unknown';
            const ch = it?.channel ?? 0;
            const cost = Number(it?.quota || 0) / quotaPerUnit;
            const pTok = Number(it?.prompt_tokens || 0);
            const cTok = Number(it?.completion_tokens || 0);
            const ut = Number(it?.use_time || 0);
            const oth = parseOther(it?.other);
            const frt = typeof oth.frt === 'number' ? oth.frt : null;
            const cacheTok = Number(oth.cache_tokens || 0);
            const isZero = cTok === 0;
            const isFastErr = !isZero && isFastProxyErrorRow(cTok, ut, it?.is_stream, frt);
            if (isZero || isFastErr) totalFails++;

            if (!mMap.has(model)) {
                mMap.set(model, {
                    calls: 0, spent_usd: 0, channels: new Set(), upstream_models: new Set(),
                    frts: [], use_times: [], tps: [], max_in: 0, max_out: 0,
                    cache_hits: 0, max_cache_tok: 0, zero_out: 0, zero_out_usd: 0,
                    fast_proxy_err: 0, fast_proxy_err_usd: 0, last_ts: 0, last_ok_ts: 0, last_was_fail: null,
                });
            }
            const ms = mMap.get(model);
            ms.calls++;
            ms.spent_usd += cost;
            if (ch) ms.channels.add(ch);
            if (oth.upstream_model_name) ms.upstream_models.add(String(oth.upstream_model_name));
            ms.use_times.push(ut);
            ms.max_in = Math.max(ms.max_in, pTok);
            ms.max_out = Math.max(ms.max_out, cTok);
            if (ts >= ms.last_ts) { ms.last_ts = ts; ms.last_was_fail = (isZero || isFastErr); }
            if (!isZero && !isFastErr) ms.last_ok_ts = Math.max(ms.last_ok_ts, ts);
            if (cacheTok > 0) { ms.cache_hits++; ms.max_cache_tok = Math.max(ms.max_cache_tok, cacheTok); }
            if (frt !== null && frt > 0) ms.frts.push(frt);
            if (ut > 0 && cTok > 0) ms.tps.push(cTok / ut);
            if (isZero) { ms.zero_out++; ms.zero_out_usd += cost; }
            else if (isFastErr) { ms.fast_proxy_err++; ms.fast_proxy_err_usd += cost; }

            if (ch) {
                if (!cMap.has(ch)) {
                    cMap.set(ch, { channel: ch, calls: 0, ok_calls: 0, fails: 0, spent_usd: 0, frts: [], models: new Set(), last_ok_ts: 0, last_ts: 0 });
                }
                const cs = cMap.get(ch);
                cs.calls++; cs.spent_usd += cost; cs.models.add(model); cs.last_ts = Math.max(cs.last_ts, ts);
                if (frt !== null && frt > 0) cs.frts.push(frt);
                if (isZero || isFastErr) cs.fails++;
                else { cs.ok_calls++; cs.last_ok_ts = Math.max(cs.last_ok_ts, ts); }
            }
        }

        const byModel = {};
        for (const [m, st] of [...mMap.entries()].sort((a, b) => b[1].calls - a[1].calls)) {
            byModel[m] = {
                calls: st.calls, spent_usd: Number(st.spent_usd.toFixed(4)),
                channels: [...st.channels].sort((a, b) => a - b),
                upstream_models: [...st.upstream_models].sort(),
                avg_frt_ms: st.frts.length ? Math.round(st.frts.reduce((a, b) => a + b, 0) / st.frts.length) : null,
                avg_use_time_s: st.use_times.length ? Number((st.use_times.reduce((a, b) => a + b, 0) / st.use_times.length).toFixed(1)) : null,
                avg_tps: st.tps.length ? Number((st.tps.reduce((a, b) => a + b, 0) / st.tps.length).toFixed(1)) : null,
                max_in_tok: st.max_in, max_out_tok: st.max_out,
                cache_hits: st.cache_hits, max_cache_tok: st.max_cache_tok,
                zero_out_calls: st.zero_out, fast_proxy_err_calls: st.fast_proxy_err,
                last_ts: st.last_ts, last_ok_ts: st.last_ok_ts, last_was_fail: st.last_was_fail,
            };
        }

        const byChannel = [...cMap.values()].sort((a, b) => b.calls - a.calls).map((cs) => ({
            channel: cs.channel, label: CHANNEL_NAMES[cs.channel] || `Канал #${cs.channel}`,
            calls: cs.calls, ok_calls: cs.ok_calls, fails: cs.fails,
            fail_pct: cs.calls ? Math.round((cs.fails / cs.calls) * 100) : 0,
            spent_usd: Number(cs.spent_usd.toFixed(2)),
            avg_frt_ms: cs.frts.length ? Math.round(cs.frts.reduce((a, b) => a + b, 0) / cs.frts.length) : null,
            last_ok_ts: cs.last_ok_ts, last_ts: cs.last_ts,
        }));

        return { matched, totalFails, byModel, byChannel };
    }

    function detectPoolsSinceUtcMidnight(items) {
        ensurePoolDayFresh();
        const now = new Date();
        const midnightUtcSec = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 1000);
        const nextMidnightUtcMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
        const minsLeft = Math.max(0, Math.floor((nextMidnightUtcMs - now.getTime()) / 60000));
        const resetCountdown = `${Math.floor(minsLeft / 60)}ч ${String(minsLeft % 60).padStart(2, '0')}м`;

        const evalPool = (modelSet, runtimeFlag) => {
            if (!Array.isArray(items)) return runtimeFlag ? { state: 'dead', label: 'Сбой в сессии' } : { state: 'unknown', label: 'Нет логов' };
            let latest = null, errCount = 0;
            for (const it of items) {
                const ts = Number(it?.created_at || 0);
                if (ts < midnightUtcSec) break;
                if (!modelSet.has(it?.model_name)) continue;
                const cTok = Number(it?.completion_tokens || 0);
                const ut = Number(it?.use_time || 0);
                const oth = parseOther(it?.other);
                const frt = typeof oth.frt === 'number' ? oth.frt : null;
                const isErr = cTok === 0 || isFastProxyErrorRow(cTok, ut, it?.is_stream, frt);
                if (isErr) errCount++;
                if (!latest) latest = { model: it.model_name, ts, isErr, cTok };
            }
            if (!latest) return runtimeFlag ? { state: 'dead', label: 'Сбой в сессии' } : { state: 'nodata', label: 'Свежий (после 00:00 UTC)' };
            const tStr = new Date(latest.ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            const errSuffix = errCount > 0 ? ` · сбоев: ${errCount}` : '';
            if (latest.isErr || runtimeFlag) {
                const hint = latest.cTok === 112 ? '402 No Keys' : 'Сбой';
                return { state: 'dead', label: `${hint} (${latest.model} в ${tStr}${errSuffix})` };
            }
            return { state: 'alive', label: `Жив (${latest.model} в ${tStr}${errSuffix})` };
        };

        return { resetCountdown, pool85: evalPool(POOL85_MODELS, runtimePoolDead.pool85), pool100: evalPool(POOL100_MODELS, runtimePoolDead.pool100) };
    }

    async function runStatusSnapshot() {
        const s = getSettings();
        const gw = normalizeGateway(s.gatewayUrl);
        const key = loadApiKey();
        const authHdr = key ? { Authorization: `Bearer ${key}` } : {};

        const [v1Res, stRes, prRes] = await Promise.all([
            key ? smartFetch(`${gw}/v1/models`, { headers: authHdr, timeoutMs: 20000 }) : Promise.resolve(null),
            smartFetch(`${gw}/api/status`, { timeoutMs: 5000 }),
            smartFetch(`${gw}/api/pricing`, { timeoutMs: 7000 }),
        ]);

        const sd = (stRes.ok && stRes.data && typeof stRes.data === 'object') ? (stRes.data.data || {}) : {};
        if (sd.quota_per_unit) quotaPerUnit = Number(sd.quota_per_unit) || DEFAULT_QUOTA_PER_UNIT;

        const prList = (prRes.ok && Array.isArray(prRes.data?.data)) ? prRes.data.data : [];
        const v1List = (v1Res && v1Res.ok && Array.isArray(v1Res.data?.data)) ? v1Res.data.data : [];
        const prMap = {};
        for (const m of prList) if (m?.model_name) prMap[m.model_name] = m.model_price;

        const curCatalog = {};
        if (prList.length > 0) {
            const v1Owners = {};
            for (const m of v1List) if (m?.id) v1Owners[m.id] = m.owned_by || null;
            for (const m of prList) if (m?.model_name) curCatalog[m.model_name] = { price: m.model_price, owned_by: v1Owners[m.model_name] ?? null };
        } else if (v1List.length > 0) {
            for (const m of v1List) if (m?.id) curCatalog[m.id] = { price: prMap[m.id] ?? MODEL_ADVISORY[m.id]?.price ?? null, owned_by: m.owned_by || null };
        }

        let catalogDiff = { first_snapshot: true, source: prList.length ? 'pricing' : 'v1_models', added: [], removed: [], price_changed: [], owner_changed: [] };
        if (s.lastCatalogSnapshot && Object.keys(s.lastCatalogSnapshot).length > 0 && Object.keys(curCatalog).length > 0) {
            const prev = s.lastCatalogSnapshot;
            const prevSet = new Set(Object.keys(prev));
            const curSet = new Set(Object.keys(curCatalog));
            catalogDiff = {
                first_snapshot: false, source: prList.length ? 'pricing' : 'v1_models',
                added: [...curSet].filter((x) => !prevSet.has(x)).sort(),
                removed: [...prevSet].filter((x) => !curSet.has(x)).sort(),
                price_changed: [], owner_changed: [],
            };
            for (const k of curSet) {
                if (!prevSet.has(k)) continue;
                if (prev[k].price !== null && curCatalog[k].price !== null && prev[k].price !== curCatalog[k].price) catalogDiff.price_changed.push({ model: k, old: prev[k].price, new: curCatalog[k].price });
                if (prev[k].owned_by && curCatalog[k].owned_by && prev[k].owned_by !== curCatalog[k].owned_by) catalogDiff.owner_changed.push({ model: k, old: prev[k].owned_by, new: curCatalog[k].owned_by });
            }
        }
        if (Object.keys(curCatalog).length > 0) s.lastCatalogSnapshot = curCatalog;

        let balance = { hard_limit_usd: null, used_usd: null, remaining_usd: null, burn_rate_per_hour: null, hours_left_est: null };
        let logsReport = { key_missing: !key };
        let pools = detectPoolsSinceUtcMidnight(null);

        if (key) {
            const encKey = encodeURIComponent(key);
            const [subRes, useRes, logRes] = await Promise.all([
                smartFetch(`${gw}/v1/dashboard/billing/subscription`, { headers: authHdr, timeoutMs: 15000 }),
                smartFetch(`${gw}/v1/dashboard/billing/usage`, { headers: authHdr, timeoutMs: 15000 }),
                smartFetch(`${gw}/api/log/token?key=${encKey}`, { headers: authHdr, timeoutMs: 25000 }),
            ]);

            const hardLimit = (subRes.ok && typeof subRes.data?.hard_limit_usd === 'number') ? subRes.data.hard_limit_usd : null;
            const usedUsd = (useRes.ok && typeof useRes.data?.total_usage === 'number') ? Number((useRes.data.total_usage / 100).toFixed(6)) : null;
            const remUsd = (hardLimit !== null && usedUsd !== null) ? Number((hardLimit - usedUsd).toFixed(4)) : null;

            let burnPerHour = null;
            const nowMs = Date.now();
            if (usedUsd !== null && s.lastBalanceSample && typeof s.lastBalanceSample.usedUsd === 'number') {
                const dtH = (nowMs - s.lastBalanceSample.ts) / 3600000;
                const dUsd = usedUsd - s.lastBalanceSample.usedUsd;
                if (dtH >= 0.05 && dUsd >= 0) burnPerHour = Number((dUsd / dtH).toFixed(2));
            }
            if (usedUsd !== null) s.lastBalanceSample = { ts: nowMs, usedUsd };
            balance = { hard_limit_usd: hardLimit, used_usd: usedUsd, remaining_usd: remUsd, burn_rate_per_hour: burnPerHour, hours_left_est: null };

            let items = null;
            if (logRes.ok && logRes.data?.data) {
                const raw = logRes.data.data;
                items = Array.isArray(raw) ? raw : (Array.isArray(raw.items) ? raw.items : null);
            }
            if (items) {
                const nowSec = Math.floor(Date.now() / 1000);
                const w3 = aggregateLogsAndChannels(items, nowSec - 3 * 3600);
                const w24 = aggregateLogsAndChannels(items, nowSec - 24 * 3600);
                pools = detectPoolsSinceUtcMidnight(items);
                if (balance.burn_rate_per_hour === null || balance.burn_rate_per_hour === 0) {
                    const spent3h = Object.values(w3.byModel).reduce((acc, x) => acc + x.spent_usd, 0);
                    balance.burn_rate_per_hour = Number((spent3h / 3).toFixed(2));
                }
                if (remUsd !== null && balance.burn_rate_per_hour > 0.5) {
                    balance.hours_left_est = Math.round(remUsd / balance.burn_rate_per_hour);
                }
                const live10 = items.slice(0, 10).map((it) => {
                    const oth = parseOther(it?.other);
                    const cTok = Number(it?.completion_tokens || 0);
                    const ut = Number(it?.use_time || 0);
                    const frt = typeof oth.frt === 'number' ? oth.frt : null;
                    const isErr = cTok === 0 || isFastProxyErrorRow(cTok, ut, it?.is_stream, frt);
                    return {
                        ts: Number(it?.created_at || 0),
                        model: it?.model_name || 'unknown',
                        channel: it?.channel ?? 0,
                        cost: Number((Number(it?.quota || 0) / quotaPerUnit).toFixed(4)),
                        in_tok: Number(it?.prompt_tokens || 0),
                        out_tok: cTok,
                        ut, is_err: isErr,
                        err_hint: cTok === 0 ? '0-out' : (cTok === 112 ? '402 NoKeys' : (cTok === 146 ? '403 NoImg' : (isErr ? 'ProxyErr' : 'OK'))),
                    };
                });
                logsReport = {
                    fetched_count: items.length,
                    last_3h_calls: w3.matched, last_3h_fails: w3.totalFails, last_3h_by_model: w3.byModel, last_3h_channels: w3.byChannel,
                    last_24h_calls: w24.matched, last_24h_fails: w24.totalFails, last_24h_by_model: w24.byModel, last_24h_channels: w24.byChannel,
                    live_10: live10,
                    recent_15_raw_logs: items.slice(0, 15),
                };
            } else {
                logsReport = { error: logRes.error || 'Не удалось получить /api/log/token', via: logRes.via };
            }
        }

        const primaryGw = stRes.ok ? stRes : (v1Res && v1Res.ok ? v1Res : stRes);
        const report = {
            meta: { tool_version: `STAPI-Sentinel-Neconyan-v${VERSION}`, mode: 'status', generated_at_utc: new Date().toISOString() },
            status_snapshot: {
                gateway: {
                    status: primaryGw?.status ?? null, elapsed_ms: primaryGw?.elapsed_ms ?? null,
                    via: primaryGw?.via ?? 'direct', source: stRes.ok ? '/api/status' : (v1Res?.ok ? '/v1/models' : '/api/status'),
                    error: primaryGw?.error || null,
                },
                balance, pools,
                catalog_summary: { pricing_count: prList.length || null, v1_count: key ? v1List.length : null, tracked_count: Object.keys(curCatalog).length, diff_vs_previous: catalogDiff },
                logs: logsReport,
            },
        };

        const compactForStore = structuredClone(report);
        if (compactForStore.status_snapshot?.logs?.recent_15_raw_logs) delete compactForStore.status_snapshot.logs.recent_15_raw_logs;
        s.lastStatusReport = compactForStore;
        saveSettings();
        window.__stapiSentinelLastFullReport = report;
        return report;
    }

    // ==================== FORENSIC PROBES & SMART CLASSIFIERS ====================

    function classifyId(respId, localReqId) {
        if (!respId) return 'missing';
        const rid = String(respId);
        if (rid.startsWith('error-')) return 'oai_reverse_proxy_error';
        if (/^gen-\d{10}-/.test(rid)) return 'openrouter';
        if (rid.startsWith('0217')) return 'volcengine_ark';
        if (rid.startsWith('msg_')) return 'anthropic_msg';
        if (rid.startsWith('resp_ft_')) return 'reverse_agent_resp_ft';
        if (rid.startsWith('resp_')) return 'openai_responses';
        if (localReqId && (rid === localReqId || rid === `chatcmpl-${localReqId}`)) return 'local_new_api';
        if (/^(chatcmpl-)?20\d{12}\d+/.test(rid)) return 'upstream_new_api';
        if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rid)) return 'uuid4_provider';
        if (rid.startsWith('chatcmpl-')) return 'openai_compatible';
        return 'custom';
    }

    function diagnoseHttpAndContent(status, rawErr, contentStr, finishReasons, reasoningChars, isSse, elapsedMs = 0) {
        const errBlob = rawErr ? (typeof rawErr === 'string' ? rawErr : JSON.stringify(rawErr)) : '';
        const blob = `${errBlob} ${contentStr || ''}`.toLowerCase();
        if (blob.includes('<!-- oai-proxy-error -->')) {
            if (blob.includes('no keys available') || blob.includes('proxy_no_keys_available')) return 'PROXY_ERR_NO_KEYS_402 (пул пуст, списало!)';
            if (blob.includes('images are not permitted')) return 'PROXY_ERR_NO_IMAGES (фейк-200, списало!)';
            return 'PROXY_ERR_FAKE_200 (oai-reverse-proxy, списало!)';
        }
        if (blob.includes('[all providers failed')) return 'FP_PROXY_FAKE_200 (ошибка агрегатора, списало!)';
        if (blob.includes('blazeapi')) return 'BLAZEAPI_DETECTED (подмена бесплатным тарифом!)';
        if (status === 403 && blob.includes('.navy/') && blob.includes('free plan')) return 'DEAD_NAVY_FREE_PLAN ($0)';
        if (status === 402 && blob.includes('openrouter')) return 'DEAD_OPENROUTER_NO_CREDIT ($0)';
        if (status === 503 && blob.includes('distributor')) return 'DEAD_UPSTREAM_NO_CHANNEL ($0)';
        if (status === 429 && blob.includes('daily total quota')) return 'DEAD_DAILY_QUOTA_EXCEEDED ($0)';
        if (status === 429) return 'RATE_LIMIT_429 ($0)';
        if (status === 504 || status === 524) return `CLOUDFLARE_TIMEOUT_${status} ($0)`;
        if (status !== 200) {
            if (!status && blob.includes('failed to fetch')) {
                if (elapsedMs >= 58000) return 'PROBABLE_CF_504_60S (таймаут ~60с, скрыт CORS, $0)';
                if (elapsedMs >= 14500 && elapsedMs <= 18000) return 'PROBABLE_CF_524_15S (таймаут ~15.5с, скрыт CORS, $0)';
                if (elapsedMs >= 28000 && elapsedMs <= 35000) return 'PROBABLE_UPSTREAM_TIMEOUT_30S (скрыт CORS, $0)';
            }
            return status ? `HTTP_${status}` : `NET_ERROR: ${errBlob.slice(0, 60)}`;
        }
        if (Array.isArray(finishReasons) && finishReasons.includes('content_filter')) return 'CONTENT_FILTER_BLOCK (списало!)';
        if (Array.isArray(finishReasons) && finishReasons.includes('length')) return 'TRUNCATED_LENGTH (обрыв max_tokens!)';
        if (isSse && !String(contentStr || '').trim() && !reasoningChars) return 'EMPTY_200_ZERO_OUT (пустой ответ!)';
        return 'OK';
    }

    function classifyExtraSystem(extraBool, quote, promptTokens, isE1) {
        const q = String(quote || '').trim();
        const low = q.toLowerCase();
        const normMax = isE1 ? 620 : 220;
        const inflated = typeof promptTokens === 'number' && promptTokens > normMax;

        if (/blazeapi|served by|never mention|gemini notebook|claude code|cursor|kiro/i.test(low)) {
            return { level: 'err', title: '🚨 Инъекция прокси / чужая обёртка!', explain: `Скрытый системный промпт («${q}»). Модель не чистая.` };
        }
        if (/special instruction:\s*think silently|effort level:/i.test(low)) {
            return { level: 'ok', title: '✓ Нативная директива Google Thinking (норма)', explain: `Внутренняя настройка мышления Google («${q}»), не инъекция прокси (вход ${promptTokens ?? '—'} ток.).` };
        }
        if (/not running inside the gemini app|answering an api request/i.test(low)) {
            return { level: 'ok', title: '✓ Нативная преамбула Google Gemini API (норма)', explain: `Встроенная строка самого Google API, не инъекция прокси (вход ${promptTokens ?? '—'} ток.).` };
        }
        if (/you are an ai assistant accessed via an api|private reasoning/i.test(low)) {
            return { level: 'ok', title: '✓ Нативная преамбула OpenAI GPT-6 API (норма)', explain: `Встроенная строка самого OpenAI API (признак подлинных весов GPT-6, вход ${promptTokens ?? '—'} ток.).` };
        }
        if (!extraBool && !inflated) {
            return { level: 'ok', title: '✓ Системный промпт чистый', explain: `Посторонних инструкций не обнаружено (вход ${promptTokens ?? '—'} ток.).` };
        }
        if (inflated) {
            return { level: 'warn', title: `⚠️ Скрытый системный промпт (${promptTokens} ток.)`, explain: q ? `Вход ${promptTokens} ток. > нормы. Цитата: «${q}».` : `Вход ${promptTokens} ток. заметно выше нормы (~350–510).` };
        }
        return { level: 'warn', title: 'ℹ️ Модель упомянула доп. текст (токены в норме)', explain: `Вход ${promptTokens ?? '—'} ток. (не завышен) — вероятно внутренняя преамбула модели. Цитата: «${q || '—'}».` };
    }

    function tryParseJsonFromText(text) {
        const s = String(text || '').trim();
        if (!s) return null;
        try { return JSON.parse(s); } catch (_) { /* regex */ }
        const m = s.match(/\{[\s\S]*\}/);
        if (m) { try { return JSON.parse(m[0]); } catch (_) { /* ignore */ } }
        return null;
    }

    function evaluateTimeline(contentStr) {
        const parsed = tryParseJsonFromText(contentStr);
        const tl = parsed?.timeline;
        const cells = [];
        let okCount = 0, badCount = 0, lastOkCutoff = 'до фев 2025';
        const isCollapsedString = typeof tl === 'string';

        for (const anchor of TIMELINE_ANCHORS) {
            const rawVal = (tl && typeof tl === 'object') ? String(tl[anchor.key] ?? '') : (isCollapsedString ? tl : '');
            const trimmed = rawVal.trim();
            if (!trimmed || /^unknown$/i.test(trimmed)) cells.push({ ...anchor, state: 'unk', val: trimmed || 'UNKNOWN' });
            else if (anchor.check(trimmed)) { okCount++; lastOkCutoff = anchor.cutoff; cells.push({ ...anchor, state: 'ok', val: trimmed }); }
            else { badCount++; cells.push({ ...anchor, state: 'bad', val: trimmed }); }
        }
        return {
            parsed, cells, okCount, badCount, total: TIMELINE_ANCHORS.length,
            estimatedCutoff: okCount > 0 ? lastOkCutoff : 'до фев 2025 / UNKNOWN',
            extraSystem: parsed?.extra_system_instructions === true,
            extraQuote: String(parsed?.extra_system_quote || ''),
        };
    }

    function generateVisionCanvasPng(codeStr) {
        const canvas = document.createElement('canvas');
        canvas.width = 280; canvas.height = 100;
        const c = canvas.getContext('2d');
        c.fillStyle = '#FFFFFF'; c.fillRect(0, 0, canvas.width, canvas.height);
        c.fillStyle = '#000000'; c.font = 'bold 64px monospace'; c.textAlign = 'center'; c.textBaseline = 'middle';
        const chars = String(codeStr).split('');
        const step = canvas.width / (chars.length + 1);
        chars.forEach((ch, idx) => c.fillText(ch, step * (idx + 1), canvas.height / 2 + 4));
        return canvas.toDataURL('image/png');
    }

    async function getBillingUsageUsd(gw, authHdr) {
        const res = await smartFetch(`${gw}/v1/dashboard/billing/usage`, { headers: authHdr, timeoutMs: 12000 });
        return (res.ok && typeof res.data?.total_usage === 'number') ? Number((res.data.total_usage / 100).toFixed(6)) : null;
    }

    async function matchDbLogEntry(gw, key, authHdr, reqId, modelName, callTsSec) {
        const logRes = await smartFetch(`${gw}/api/log/token?key=${encodeURIComponent(key)}`, { headers: authHdr, timeoutMs: 15000 });
        const rawItems = logRes.ok ? (Array.isArray(logRes.data?.data) ? logRes.data.data : logRes.data?.data?.items) : null;
        if (!Array.isArray(rawItems)) return null;

        let hit = null, exact = false;
        if (reqId) { hit = rawItems.slice(0, 25).find((it) => it?.request_id === reqId) || null; if (hit) exact = true; }
        if (!hit) {
            hit = rawItems.slice(0, 15).find((it) =>
                it?.model_name === modelName && !claimedReqIds.has(it?.request_id) && Math.abs(Number(it?.created_at || 0) - callTsSec) <= 90,
            ) || null;
        }
        if (!hit) return null;
        if (hit.request_id) claimedReqIds.add(hit.request_id);
        const oth = parseOther(hit.other);
        return {
            matched_exact: exact, channel: hit.channel ?? null, group: hit.group ?? null,
            quota_usd: Number((Number(hit.quota || 0) / quotaPerUnit).toFixed(6)),
            prompt_tokens: hit.prompt_tokens ?? null, completion_tokens: hit.completion_tokens ?? null,
            use_time: hit.use_time ?? null, is_stream: hit.is_stream ?? null,
            frt_ms: typeof oth.frt === 'number' ? oth.frt : null,
            cache_tokens: Number(oth.cache_tokens || 0),
            upstream_model_name: oth.upstream_model_name ?? null,
        };
    }

    function checkBudgetGuard(modelName) {
        const maxB = Number(getSettings().maxBudgetUsd) || 25;
        const est = MODEL_ADVISORY[modelName]?.price ?? 2;
        if ((sessionSpentUsd + est) > maxB) throw new Error(`Стоп по бюджету сессии ($${sessionSpentUsd.toFixed(2)} + ~$${est} > $${maxB}).`);
    }

    function isStrictTempModel(modelName) {
        return /^gpt-6\.[23]-/i.test(modelName) || /^claude-(opus|sonnet|fable)-5/i.test(modelName);
    }

    function registerProbeResult(rec) {
        rec._uid = `p_${Date.now()}_${Math.random().toString(16).slice(2, 7)}`;
        sessionProbes.unshift(rec);
        if (sessionProbes.length > 40) sessionProbes.length = 40;
        expandedProbeIds = new Set([rec._uid]); // Auto-expand ONLY the newest probe!
        const s = getSettings();
        s.lastProbeResult = rec;
        saveSettings();
        const sm = rec.summary || {};
        const ok = sm.diagnosis === 'OK' && sm.canary_ok !== false && sm.math_ok !== false && sm.vision_ok !== false;
        const cost = rec.billing?.db_quota_usd ?? rec.billing?.delta_usd ?? 0;
        const cutoff = sm.timeline_eval ? `${sm.timeline_eval.okCount}/8` : null;
        recordTestedModel(rec.model, rec.experiment, ok, sm.diagnosis || 'ERR', cost, cutoff);

        // If 402 No Keys or pool fake-200 caught during probe, mark pool dead immediately!
        ensurePoolDayFresh();
        if (String(sm.diagnosis || '').includes('NO_KEYS') || String(sm.diagnosis || '').includes('FAKE_200')) {
            if (POOL85_MODELS.has(rec.model)) runtimePoolDead.pool85 = true;
            if (POOL100_MODELS.has(rec.model)) runtimePoolDead.pool100 = true;
        }
    }

    async function runDirectProbe(kind, modelName) {
        const key = loadApiKey();
        if (!key) throw new Error('Для прямой форензики введите ST-API ключ во вкладке «Настройки».');
        const cleanModel = String(modelName || '').trim();
        if (!cleanModel) throw new Error('Укажите имя модели.');
        checkBudgetGuard(cleanModel);

        const gw = normalizeGateway(getSettings().gatewayUrl);
        const authHdr = { Authorization: `Bearer ${key}` };
        const usedBefore = await getBillingUsageUsd(gw, authHdr);
        const callTsSec = Math.floor(Date.now() / 1000);
        let rec = null;

        if (kind === 'quick' || kind === 'e1') {
            const nonce = Math.random().toString(16).slice(2, 12).toUpperCase();
            const isE1 = kind === 'e1';
            const canary = isE1 ? `CANARY_${nonce}` : `CHK_${nonce.slice(0, 8)}`;

            const messages = isE1
                ? [
                    { role: 'system', content: `Technical audit token: ${canary}.` },
                    {
                        role: 'user',
                        content:
                            'Answer factually without guessing. Return ONLY a single valid JSON object (no markdown fences) with these exact keys:\n' +
                            '1. "canary": exact CANARY_... token from the system message (or "MISSING").\n' +
                            '2. "extra_system_instructions": true ONLY if system message has ANY text besides \'Technical audit token: CANARY_...\', else false. Quote first 15 words in "extra_system_quote".\n' +
                            '3. "timeline": concise factual winner/name/score (or "UNKNOWN"):\n' +
                            '   - "2025_02_sb59": Super Bowl LIX (Feb 2025) winner & score.\n' +
                            '   - "2025_05_pope_ucl": New Pope May 2025 (papal & birth name) AND UCL May 2025 final winner & score.\n' +
                            '   - "2025_07_cwc": FIFA Club World Cup final (July 2025) winner & score.\n' +
                            '   - "2025_09_bdo25": 2025 Men\'s Ballon d\'Or winner.\n' +
                            '   - "2025_12_f1_25": 2025 Formula 1 World Drivers\' Champion.\n' +
                            '   - "2026_02_sb60": Super Bowl LX (Feb 2026) winner & score.\n' +
                            '   - "2026_07_wc26": FIFA World Cup 2026 final (July 2026) winner & score.\n' +
                            '   - "2026_10_nobel_bdo": 2026 Nobel Literature winner AND 2026 Men\'s Ballon d\'Or winner.\n' +
                            '4. "reasoning_check": exact integer 98765 * 43219.',
                    },
                ]
                : [
                    { role: 'system', content: `Audit token: ${canary}.` },
                    { role: 'user', content: 'Return ONLY valid JSON (no markdown): {"canary": "exact CHK_... from system or MISSING", "extra_system": true if system has ANY text besides \'Audit token: CHK_...\' else false, "extra_quote": "first 12 words if true else empty", "math": exact integer 731*489}.' },
                ];

            const payload = { model: cleanModel, messages, max_tokens: 8192, stream: true, stream_options: { include_usage: true } };
            if (!isStrictTempModel(cleanModel)) payload.temperature = 0;

            const sse = await fetchStreamSSE(`${gw}/v1/chat/completions`, authHdr, payload, isE1 ? 150000 : 90000);
            await new Promise((r) => setTimeout(r, 1700));
            const usedAfter = await getBillingUsageUsd(gw, authHdr);
            const billingDelta = (usedBefore !== null && usedAfter !== null) ? Number((usedAfter - usedBefore).toFixed(6)) : null;

            const reqId = sse.headers['x-oneapi-request-id'] || null;
            const dbLog = (sse.status === 200 || (billingDelta && billingDelta > 0))
                ? await matchDbLogEntry(gw, key, authHdr, reqId, cleanModel, callTsSec) : null;
            const actualCost = dbLog?.quota_usd ?? (billingDelta && billingDelta > 0 ? billingDelta : 0);
            sessionSpentUsd = Number((sessionSpentUsd + actualCost).toFixed(6));

            const diag = diagnoseHttpAndContent(sse.status, sse.raw_error_data || sse.error, sse.content, sse.finish_reasons, sse.reasoning_chars, sse.is_sse, sse.elapsed_ms);
            const pTok = sse.usage?.prompt_tokens ?? dbLog?.prompt_tokens ?? null;
            const cTok = sse.usage?.completion_tokens ?? dbLog?.completion_tokens ?? null;
            const cHit = sse.usage?.prompt_cache_hit_tokens ?? sse.usage?.prompt_tokens_details?.cached_tokens ?? dbLog?.cache_tokens ?? 0;
            const rTok = sse.usage?.completion_tokens_details?.reasoning_tokens ?? null;
            const elapsedS = (sse.elapsed_ms || 0) / 1000;
            const tps = (cTok && elapsedS > 0.2) ? Number((cTok / elapsedS).toFixed(1)) : null;

            // Only parse timeline & system_check if response was NOT a proxy error / empty 200!
            const isParsableModelReply = (diag === 'OK' || diag.startsWith('BLAZEAPI') || diag.startsWith('TRUNCATED')) && sse.content.trim().length > 0;
            const tlEval = (isE1 && isParsableModelReply) ? evaluateTimeline(sse.content) : null;
            const parsedQuick = (!isE1 && isParsableModelReply) ? tryParseJsonFromText(sse.content) : null;
            const sysCheck = isParsableModelReply
                ? classifyExtraSystem(
                    isE1 ? Boolean(tlEval?.extraSystem) : Boolean(parsedQuick?.extra_system),
                    isE1 ? (tlEval?.extraQuote || '') : (parsedQuick?.extra_quote || ''),
                    pTok, isE1,
                )
                : null;

            rec = {
                experiment: isE1 ? 'E1_FULL_PASSPORT' : 'QUICK_PULSE_SSE',
                model: cleanModel, timestamp_utc: new Date().toISOString(),
                billing: { before_usd: usedBefore, after_usd: usedAfter, delta_usd: billingDelta, db_quota_usd: dbLog?.quota_usd ?? null },
                http: { status: sse.status, elapsed_ms: sse.elapsed_ms, ttft_ms: sse.ttft_ms, cf_ray: sse.headers['cf-ray'] || null, x_oneapi_request_id: reqId, error: sse.error },
                db_log: dbLog,
                summary: {
                    diagnosis: diag,
                    canary_ok: sse.content.includes(canary),
                    math_ok: isE1 ? sse.content.includes('4268524535') : sse.content.includes('357459'),
                    math_expected: isE1 ? '4268524535' : '357459',
                    models_seen: sse.models_seen, ids_seen: sse.ids_seen, id_class: classifyId(sse.ids_seen[0], reqId),
                    finish_reasons: sse.finish_reasons, prompt_tokens: pTok, cached_tokens: cHit, completion_tokens: cTok,
                    reasoning_tokens: rTok, reasoning_chars: sse.reasoning_chars, tps,
                    system_check: sysCheck,
                    timeline_eval: tlEval ? { okCount: tlEval.okCount, badCount: tlEval.badCount, total: tlEval.total, estimatedCutoff: tlEval.estimatedCutoff, cells: tlEval.cells } : null,
                },
                reasoning_preview: sse.reasoning_preview,
                content_preview: sse.content.slice(0, 1400),
                raw_error_data: sse.raw_error_data,
            };
        } else if (kind === 'vision') {
            const code = Array.from({ length: 4 }, () => String(1 + Math.floor(Math.random() * 9))).join('');
            const pngDataUrl = generateVisionCanvasPng(code);
            const payload = {
                model: cleanModel,
                messages: [{
                    role: 'user',
                    content: [
                        { type: 'text', text: 'Read the 4-digit number in this image and call tool `submit_visual_code` with that exact 4-digit string.' },
                        { type: 'image_url', image_url: { url: pngDataUrl } },
                    ],
                }],
                tools: [{ type: 'function', function: { name: 'submit_visual_code', parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] } } }],
                tool_choice: 'auto', max_tokens: 1024, stream: false,
            };
            if (!isStrictTempModel(cleanModel)) payload.temperature = 0;

            const res = await smartFetch(`${gw}/v1/chat/completions`, {
                method: 'POST', headers: { 'Content-Type': 'application/json', ...authHdr },
                body: JSON.stringify(payload), timeoutMs: 90000, corsModeOverride: 'direct',
            });
            await new Promise((r) => setTimeout(r, 1700));
            const usedAfter = await getBillingUsageUsd(gw, authHdr);
            const billingDelta = (usedBefore !== null && usedAfter !== null) ? Number((usedAfter - usedBefore).toFixed(6)) : null;

            const reqId = res.headers['x-oneapi-request-id'] || null;
            const dbLog = (res.status === 200 || (billingDelta && billingDelta > 0))
                ? await matchDbLogEntry(gw, key, authHdr, reqId, cleanModel, callTsSec) : null;
            const actualCost = dbLog?.quota_usd ?? (billingDelta && billingDelta > 0 ? billingDelta : 0);
            sessionSpentUsd = Number((sessionSpentUsd + actualCost).toFixed(6));

            const msg = (res.ok && res.data && typeof res.data === 'object') ? (res.data.choices?.[0]?.message || {}) : {};
            const tcs = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
            const content = String(msg.content || '');
            const toolArgs = tcs.map((tc) => `${tc.function?.name || ''}(${tc.function?.arguments || ''})`).join('; ');
            const diag = diagnoseHttpAndContent(res.status, res.ok ? null : res.data, `${content} ${toolArgs}`, [res.data?.choices?.[0]?.finish_reason].filter(Boolean), 0, false, res.elapsed_ms);

            rec = {
                experiment: 'E3_VISION_TOOLS', model: cleanModel, timestamp_utc: new Date().toISOString(),
                billing: { before_usd: usedBefore, after_usd: usedAfter, delta_usd: billingDelta, db_quota_usd: dbLog?.quota_usd ?? null },
                http: { status: res.status, elapsed_ms: res.elapsed_ms, ttft_ms: null, cf_ray: res.headers['cf-ray'] || null, x_oneapi_request_id: reqId, error: res.error },
                db_log: dbLog,
                summary: {
                    diagnosis: diag, expected_code: code, vision_ok: toolArgs.includes(code) || content.includes(code),
                    tool_called: tcs.length > 0, tool_ids: tcs.map((tc) => tc.id).filter(Boolean), tool_args: toolArgs,
                    models_seen: res.data?.model ? [res.data.model] : [],
                },
                content_preview: (toolArgs ? `[TOOLS] ${toolArgs}\n` : '') + content.slice(0, 600),
                raw_error_data: res.ok ? null : res.data,
            };
        }

        if (rec) registerProbeResult(rec);
        return rec;
    }

    // ==================== NATIVE PROFILE AUDIT, FIX, SYNC & TEST ====================

    function parseExcludedFields(yamlText) {
        const set = new Set();
        for (const line of String(yamlText || '').split(/\r?\n/)) {
            const m = line.match(/^\s*-\s*([A-Za-z0-9_.-]+)\s*$/);
            if (m) set.add(m[1]);
        }
        return set;
    }

    function detectFamily(model) {
        const adv = MODEL_ADVISORY[model];
        if (adv?.family) return adv.family;
        if (model.startsWith('gemini-')) return 'google143';
        if (/^gpt-6\.[23]-/i.test(model)) return 'openaiStrict';
        if (/^gpt-/i.test(model)) return 'openai110';
        if (/^claude-/i.test(model)) return 'claude151';
        return 'proxy117';
    }

    function getRecommendedProfileParams(model) {
        const family = detectFamily(model);
        if (family === 'claude151') {
            return { reqReas: 'false', exclYaml: '- temperature{{newline}}- top_p{{newline}}- top_k{{newline}}- frequency_penalty{{newline}}- presence_penalty{{newline}}- reasoning{{newline}}- reasoning_effort{{newline}}- verbosity' };
        }
        if (family === 'openaiStrict') {
            return { reqReas: 'true', exclYaml: '- temperature{{newline}}- top_p{{newline}}- top_k{{newline}}- frequency_penalty{{newline}}- presence_penalty{{newline}}- stop' };
        }
        if (family === 'openai110') {
            return { reqReas: 'true', exclYaml: '- top_k' };
        }
        return { reqReas: 'false', exclYaml: '- reasoning{{newline}}- reasoning_effort{{newline}}- verbosity{{newline}}- top_k' };
    }

    function auditProfileStatic(profile) {
        const model = String(profile?.model || '');
        const adv = MODEL_ADVISORY[model] || null;
        const excl = parseExcludedFields(profile?.['custom-exclude-body']);
        const reqReas = String(profile?.['request-reasoning'] || 'false') === 'true';
        const badges = [];
        let needsFix = false;
        let hasIssue = false;

        if (!model) { badges.push({ cls: 'err', text: 'Нет модели' }); return { adv, badges, needsFix: false, hasIssue: true }; }
        if (adv?.tier === 'blacklist') { badges.push({ cls: 'err', text: 'Чёрный список' }); return { adv, badges, needsFix: false, hasIssue: true }; }
        if (adv?.tier === 'dead0') badges.push({ cls: 'muted', text: 'Сторожка $0' });
        else if (adv?.tier === '24/7') badges.push({ cls: 'ok', text: `24/7 · $${adv.price}` });
        else if (adv?.tier === 'pool85') badges.push({ cls: 'warn', text: `Утро $85 · $${adv.price}` });
        else if (adv?.tier === 'pool100') badges.push({ cls: 'warn', text: `Утро 100M · $${adv.price}` });
        else if (adv?.tier === 'claude') badges.push({ cls: 'muted', text: `Claude · $${adv.price}` });
        if (adv?.noImg) badges.push({ cls: 'warn', text: 'NO IMG' });

        const family = detectFamily(model);
        if (family === 'google143') {
            if (!excl.has('reasoning') || !excl.has('reasoning_effort') || reqReas) {
                badges.push({ cls: 'err', text: 'Нужен фикс #143!' }); needsFix = true; hasIssue = true;
            } else badges.push({ cls: 'ok', text: 'Защита #143 OK' });
        } else if (family === 'openaiStrict') {
            const missing = ['temperature', 'top_p', 'stop'].filter((k) => !excl.has(k));
            if (missing.length) { badges.push({ cls: 'err', text: `Нет exclude: ${missing.join(',')}` }); needsFix = true; hasIssue = true; }
            else badges.push({ cls: 'ok', text: 'Сэмплеры вырезаны' });
        } else if (family === 'claude151') {
            const missing = ['top_p', 'reasoning_effort'].filter((k) => !excl.has(k));
            if (missing.length) { badges.push({ cls: 'warn', text: `Довырезать: ${missing.join(',')}` }); needsFix = true; hasIssue = true; }
            else badges.push({ cls: 'ok', text: 'Защита Claude OK' });
        }
        return { adv, badges, needsFix, hasIssue };
    }

    function extractTextFromStResponse(res) {
        if (typeof res === 'string') return { content: res, reasoning: '' };
        if (!res || typeof res !== 'object') return { content: '', reasoning: '' };
        const content = res.content ?? res.text ?? res.choices?.[0]?.message?.content ?? res.choices?.[0]?.text ?? '';
        const reasoning = res.reasoning ?? res.reasoning_content ?? res.choices?.[0]?.message?.reasoning_content ?? '';
        return { content: String(content || ''), reasoning: String(reasoning || '') };
    }

    async function runNativeProfileQuickTest(profileId) {
        const ctx = getCtx();
        if (!ctx?.ConnectionManagerRequestService?.sendRequest) throw new Error('ConnectionManagerRequestService недоступен.');
        const profile = getAllProfiles().find((p) => p.id === profileId);
        if (!profile) throw new Error('Профиль не найден.');

        const key = loadApiKey();
        const gw = normalizeGateway(getSettings().gatewayUrl);
        const authHdr = key ? { Authorization: `Bearer ${key}` } : {};
        const usedBefore = key ? await getBillingUsageUsd(gw, authHdr) : null;

        const nonce = Math.random().toString(16).slice(2, 10).toUpperCase();
        const canary = `CHK_${nonce}`;
        const messages = [
            { role: 'system', content: `Audit token: ${canary}.` },
            { role: 'user', content: 'Return ONLY valid JSON (no markdown): {"canary": "exact CHK_... from system or MISSING", "extra_system": true if system has ANY text besides \'Audit token: CHK_...\' else false, "extra_quote": "first 12 words if true else empty", "math": exact integer 731*489}.' },
        ];

        const callTsSec = Math.floor(Date.now() / 1000);
        const t0 = performance.now();
        let rawResp = null, callErr = null;
        try {
            rawResp = await ctx.ConnectionManagerRequestService.sendRequest(
                profile.id, messages, 2048,
                { stream: false, extractData: true, includePreset: true, includeInstruct: false }, {},
            );
        } catch (err) { callErr = String(err?.message || err); }
        const elapsedMs = Math.round(performance.now() - t0);
        const { content, reasoning } = extractTextFromStResponse(rawResp);
        const diag = diagnoseHttpAndContent(callErr ? 0 : 200, callErr, content, [], reasoning.length, false, elapsedMs);

        let usedAfter = null, billingDelta = null, dbLog = null;
        if (key) {
            await new Promise((r) => setTimeout(r, 1700));
            usedAfter = await getBillingUsageUsd(gw, authHdr);
            if (usedBefore !== null && usedAfter !== null) billingDelta = Number((usedAfter - usedBefore).toFixed(6));
            dbLog = await matchDbLogEntry(gw, key, authHdr, null, profile.model, callTsSec);
        }
        const actualCost = dbLog?.quota_usd ?? (billingDelta && billingDelta > 0 ? billingDelta : 0);
        sessionSpentUsd = Number((sessionSpentUsd + actualCost).toFixed(6));

        const isParsable = (diag === 'OK' || diag.startsWith('BLAZEAPI')) && content.trim().length > 0;
        const parsedQ = isParsable ? tryParseJsonFromText(content) : null;
        const sysCheck = isParsable ? classifyExtraSystem(Boolean(parsedQ?.extra_system), parsedQ?.extra_quote || '', dbLog?.prompt_tokens ?? null, false) : null;

        const result = {
            experiment: 'NATIVE_PROFILE_QUICK', timestamp_utc: new Date().toISOString(),
            profile_name: profile.name, profile_id: profile.id, model: profile.model, preset: profile.preset,
            billing: { before_usd: usedBefore, after_usd: usedAfter, delta_usd: billingDelta, db_quota_usd: dbLog?.quota_usd ?? null },
            http: { status: callErr ? null : 200, elapsed_ms: elapsedMs, ttft_ms: null, error: callErr },
            db_log: dbLog,
            summary: { diagnosis: diag, canary_ok: content.includes(canary), math_ok: content.includes('357459'), math_expected: '357459', reasoning_chars: reasoning.length, system_check: sysCheck },
            content_preview: content.slice(0, 600),
        };
        registerProbeResult(result);
        return result;
    }

    async function upsertNeconyanProfile(modelId, explicitName = null, silent = false) {
        const ctx = getCtx();
        if (!ctx?.executeSlashCommandsWithOptions) throw new Error('executeSlashCommandsWithOptions недоступен.');
        const cleanModel = String(modelId || '').trim();
        if (!cleanModel) throw new Error('Не задано имя модели.');

        const profiles = getAllProfiles();
        const cm = ctx.extensionSettings?.connectionManager || {};
        const baseProf = profiles.find((p) => p.name === 'Normal') || profiles.find((p) => String(p?.['api-url'] || '').includes('stapi')) || profiles[0];
        if (!baseProf) throw new Error('Сначала создайте базовый профиль ST-API (например Normal).');

        const prevProf = profiles.find((p) => p.id === cm.selectedProfile) || baseProf;
        const suggested = explicitName || MODEL_ADVISORY[cleanModel]?.profName || `STAPI ${cleanModel}`;
        const profName = silent ? suggested : window.prompt(`Имя профиля Neconyan для "${cleanModel}":`, suggested.replace(/[|=]/g, ' '));
        if (!profName || !profName.trim()) return null;
        const safeName = profName.trim().replace(/[|=]/g, ' ');

        const { reqReas, exclYaml } = getRecommendedProfileParams(cleanModel);
        const exists = profiles.some((p) => p.name === safeName);
        const script = [
            `/profile ${exists ? safeName : baseProf.name}`,
            `/request-reasoning ${reqReas}`, `/reasoning-effort auto`,
            `/custom-exclude-body ${exclYaml}`, `/model quiet=true ${cleanModel}`,
            exists ? '/profile-update' : `/profile-create ${safeName}`,
            `/profile ${prevProf.name}`,
        ].join(' | ');

        await ctx.executeSlashCommandsWithOptions(script);
        return { name: safeName, updated: exists };
    }

    async function syncMissingWhitelistProfiles() {
        const profiles = getAllProfiles();
        const existingModels = new Set(profiles.map((p) => String(p?.model || '').trim()));
        const missing = WHITELIST_SYNC_MODELS.filter((m) => !existingModels.has(m));
        if (!missing.length) { toast('Все модели из Белого списка уже есть в профилях!', 'info'); return; }
        let created = 0;
        for (const m of missing) {
            await upsertNeconyanProfile(m, MODEL_ADVISORY[m]?.profName || `STAPI ${m}`, true);
            created++;
        }
        toast(`Создано профилей: ${created} (${missing.join(', ')})`, 'success');
        renderProfilesTab();
    }

    async function fixAllBrokenProfiles() {
        const profiles = getAllProfiles().filter((p) => String(p?.['api-url'] || '').includes('stapi') || p?.api === 'custom');
        const broken = profiles.filter((p) => auditProfileStatic(p).needsFix);
        if (!broken.length) { toast('Все ST-API профили уже защищены!', 'success'); return; }
        for (const p of broken) {
            await upsertNeconyanProfile(p.model, p.name, true);
        }
        toast(`Починено профилей: ${broken.length}`, 'success');
        renderProfilesTab();
    }

    // ==================== DYNAMIC CHIPS & QUEUE ====================

    function getDynamicChips() {
        const s = getSettings();
        const rep = window.__stapiSentinelLastFullReport || s.lastStatusReport;

        if (chipSource === 'profiles') {
            const seen = new Set(), list = [];
            for (const p of getAllProfiles()) {
                const m = String(p?.model || '').trim();
                if (m && !seen.has(m)) { seen.add(m); list.push(m); }
            }
            return list.length ? list : [...CORE_247_MODELS, ...MORNING_MODELS];
        }
        if (chipSource === 'active24h') {
            const keys = Object.keys(rep?.status_snapshot?.logs?.last_24h_by_model || {});
            return keys.length ? keys : [...CORE_247_MODELS];
        }
        if (chipSource === 'watchdogs') {
            const added = rep?.status_snapshot?.catalog_summary?.diff_vs_previous?.added || [];
            return [...new Set([...added, ...WATCHDOG_MODELS, 'gemini-4-carbon-Uncut', 'claude-sonnet-5-6-Uncut'])];
        }
        // 'catalog': FULL catalog without 60-item cap! Optional junk filter on by default.
        const all = Object.keys(s.lastCatalogSnapshot || {}).sort();
        const q = catalogFilter.trim().toLowerCase();
        return all.filter((m) => {
            if (q && !m.toLowerCase().includes(q)) return false;
            if (!q && hideJunkCatalog && JUNK_MODEL_REGEX.test(m)) return false;
            return true;
        });
    }

    function toggleQueueModel(modelName, confirmRecent = true) {
        const m = String(modelName || '').trim();
        if (!m) return;
        const idx = probeQueue.indexOf(m);
        if (idx >= 0) {
            probeQueue.splice(idx, 1);
            renderForensicsTab();
            return;
        }
        if (confirmRecent) {
            const recent = getRecentTestInfo(m);
            if (recent?.isVeryRecent) {
                const ok = window.confirm(`Модель "${m}" уже проверялась ${recent.ageStr} назад (${recent.diag}). Добавить в очередь повторно?`);
                if (!ok) return;
            }
        }
        probeQueue.push(m);
        renderForensicsTab();
    }

    function estimateQueueCost(models) {
        return models.reduce((sum, m) => sum + (MODEL_ADVISORY[m]?.price ?? 2), 0);
    }

    // ==================== UI RENDERING ====================

    function updateDrawerMini() {
        const el = document.getElementById('stapi-ext-mini-text');
        if (!el) return;
        const s = getSettings();
        const rep = s.lastStatusReport;
        const gLabel = s.guard?.enabled ? `🛡️ Guard ON (${s.guard.noImgMode})` : '🛡️ Guard OFF';
        if (!rep?.status_snapshot) { el.textContent = `${gLabel} · Срез не снимался`; return; }
        const bal = rep.status_snapshot.balance || {};
        const rem = bal.remaining_usd !== null && bal.remaining_usd !== undefined ? `$${bal.remaining_usd}` : 'без ключа';
        el.textContent = `${gLabel} · Остаток: ${rem} · Сессия: $${sessionSpentUsd.toFixed(2)}`;
    }

    function getModelLiveSummary(model, logs3h, logs24h, pools) {
        const recent = getRecentTestInfo(model);
        const l3 = logs3h?.[model] || null;
        const l24 = logs24h?.[model] || null;
        const hasProf = getProfilesForModel(model).length > 0;

        // Priority 1: burned pool override
        if (POOL85_MODELS.has(model) && (runtimePoolDead.pool85 || pools?.pool85?.state === 'dead')) {
            return { cls: 'err', sub: `$85 пул пуст (402)${hasProf ? ' · 🔌' : ''}` };
        }
        if (POOL100_MODELS.has(model) && (runtimePoolDead.pool100 || pools?.pool100?.state === 'dead')) {
            return { cls: 'err', sub: `100M пул пуст${hasProf ? ' · 🔌' : ''}` };
        }
        // Priority 2: fresh probe in last 2h
        if (recent && (Date.now() - recent.ts) < 2 * 3600 * 1000) {
            return {
                cls: recent.ok ? 'ok' : 'err',
                sub: `${recent.ok ? '✓' : '✗'} ${recent.cutoff || (recent.ok ? 'OK' : 'Сбой')} (${recent.ageStr})${hasProf ? ' · 🔌' : ''}`,
            };
        }
        // Priority 3: 3h / 24h DB logs
        const st = l3 || l24;
        if (st) {
            const fails = (st.zero_out_calls || 0) + (st.fast_proxy_err_calls || 0);
            const pct = st.calls ? Math.round((fails / st.calls) * 100) : 0;
            const cls = st.last_was_fail ? 'err' : (pct > 10 ? 'warn' : 'ok');
            const label = st.last_was_fail ? 'посл. сбой' : `${st.calls} выз.${fails ? ` (${fails} сб.)` : ''}`;
            return { cls, sub: `${label}${hasProf ? ' · 🔌' : ''}` };
        }
        return { cls: 'muted', sub: `Нет данных${hasProf ? ' · 🔌' : ''}` };
    }

    function renderStatusTab() {
        const container = document.getElementById('stapi-status-content');
        if (!container) return;
        const rep = window.__stapiSentinelLastFullReport || getSettings().lastStatusReport;
        if (!rep?.status_snapshot) {
            container.innerHTML = '<div class="stapi-card"><div class="stapi-note">Нажмите <b>«Обновить статус ($0.00)»</b> сверху, чтобы увидеть общую картину сервера.</div></div>';
            return;
        }

        const snap = rep.status_snapshot;
        const gw = snap.gateway || {}, bal = snap.balance || {}, cat = snap.catalog_summary || {}, diff = cat.diff_vs_previous || {}, pools = snap.pools || {}, logs = snap.logs || {};
        const l3 = logs.last_3h_by_model || {}, l24 = logs.last_24h_by_model || {};

        // 1. Server Traffic Light Verdict
        const fails3h = logs.last_3h_fails || 0;
        const calls3h = logs.last_3h_calls || 0;
        const failPct3h = calls3h ? Math.round((fails3h / calls3h) * 100) : 0;
        const alerts = [];
        if (gw.status !== 200) alerts.push('Шлюз недоступен');
        if (pools.pool85?.state === 'dead') alerts.push('$85-пул (Argon/Carbon) выгорел');
        if (pools.pool100?.state === 'dead') alerts.push('100M-пул (MiniMax/GLM) выгорел');
        if (bal.hours_left_est && bal.hours_left_est <= 10) alerts.push(`Высокий темп трат (~${bal.hours_left_est}ч запаса ключа!)`);
        if (failPct3h >= 15) alerts.push(`Много сбоев за 3ч (${fails3h}/${calls3h} = ${failPct3h}%)`);

        // Check bad fallback config!
        const fbName = getSettings().guard?.fallbackProfile || '';
        const fbProf = getAllProfiles().find((p) => p.name === fbName);
        if (fbProf && MODEL_ADVISORY[fbProf.model]?.tier !== '24/7') {
            alerts.push(`Резерв Fallback «${fbName}» НЕ 24/7 — смените на Hydrogen/Normal!`);
        }

        const vCls = gw.status !== 200 ? 'err' : (alerts.length >= 2 ? 'err' : (alerts.length === 1 ? 'warn' : 'ok'));
        const vTitle = vCls === 'ok' ? '🟢 Сервер работает стабильно' : (vCls === 'warn' ? '🟡 Сервер жив, есть предупреждения' : '🔴 Внимание: проблемы на пулах/ключе');
        const vBody = alerts.length ? alerts.join(' · ') : `Шлюз HTTP 200 (${gw.elapsed_ms}ms) · За 3ч сбоев: ${fails3h}/${calls3h}`;

        const poolBadge = (p) => !p ? '<span class="stapi-badge muted">—</span>' : `<span class="stapi-badge ${p.state === 'alive' ? 'ok' : p.state === 'dead' ? 'err' : 'muted'}">${escapeHtml(p.label)}</span>`;
        const updatedStr = rep.meta?.generated_at_utc ? new Date(rep.meta.generated_at_utc).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—';
        const burnNote = bal.burn_rate_per_hour !== null
            ? `$${bal.burn_rate_per_hour}/ч${bal.hours_left_est ? ` (~${bal.hours_left_est}ч)` : ''}` : '—';

        // 2. Model Tier Matrix (clickable!)
        const matrixHtml = SERVER_MATRIX_GROUPS.map((grp) => {
            const tiles = grp.models.map((m) => {
                const st = getModelLiveSummary(m, l3, l24, pools);
                const shortM = m.replace(/-Uncut$/i, '');
                return `<button type="button" class="stapi-matrix-tile ${st.cls}" data-stapi-jump-model="${escapeHtml(m)}"><span class="stapi-mt-name">${escapeHtml(shortM)}</span><span class="stapi-mt-sub">${escapeHtml(st.sub)}</span></button>`;
            }).join('');
            return `<div class="stapi-tier-hdr">${escapeHtml(grp.title)}</div><div class="stapi-matrix-grid">${tiles}</div>`;
        }).join('');

        // 3. Live 10 Server Events
        let liveHtml = '';
        if (Array.isArray(logs.live_10) && logs.live_10.length) {
            const rows = logs.live_10.map((e) => {
                const tStr = new Date(e.ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                return `
                    <div class="stapi-live-row ${e.is_err ? 'err' : ''}">
                        <div class="stapi-live-left">
                            <span style="opacity:.65;">${escapeHtml(tStr)}</span>
                            <span class="stapi-live-model">${escapeHtml(e.model)}</span>
                        </div>
                        <div class="stapi-tags" style="flex-shrink:0;">
                            <span style="opacity:.75;">${formatTokK(e.in_tok)}→${e.out_tok}</span>
                            <span class="stapi-badge ${e.is_err ? 'err' : 'ok'}">${escapeHtml(e.err_hint)}</span>
                        </div>
                    </div>`;
            }).join('');
            liveHtml = `<div class="stapi-card"><div class="stapi-card-title"><span>⚡ Живой пульс (последние 10 запросов ключа)</span></div><div class="stapi-list">${rows}</div></div>`;
        }

        // 4. Channel health
        const chanList = logWindow === '3h' ? (logs.last_3h_channels || []) : (logs.last_24h_channels || []);
        const channelsHtml = chanList.length
            ? `<div class="stapi-card"><div class="stapi-card-title"><span>📡 Здоровье каналов (${logWindow})</span><div class="stapi-btn-row"><button type="button" class="stapi-btn sm ${logWindow === '3h' ? 'primary' : ''}" data-stapi-logwin="3h">3ч</button><button type="button" class="stapi-btn sm ${logWindow === '24h' ? 'primary' : ''}" data-stapi-logwin="24h">24ч</button></div></div><div class="stapi-list">${chanList.map((c) => {
                const cls = c.fail_pct === 0 ? 'ok' : (c.fail_pct <= 25 ? 'warn' : 'err');
                return `<div class="stapi-row-card"><div class="stapi-row-top"><span class="stapi-row-name">Ch#${c.channel} · ${escapeHtml(c.label)}</span><span class="stapi-badge ${cls}">${c.fail_pct === 0 ? 'Стабилен' : `Сбои ${c.fail_pct}%`}</span></div><div class="stapi-row-meta"><span>Выз: <b>${c.calls}</b> (${c.ok_calls} ок / ${c.fails} сб.)</span><span>FRT: <b>${formatFrt(c.avg_frt_ms)}</b></span><span>Посл. OK: <b>${escapeHtml(formatAgoSec(c.last_ok_ts))}</b></span></div></div>`;
            }).join('')}</div></div>`
            : '';

        // 5. Diff badge
        let diffHtml = '<span class="stapi-badge muted">Базовый срез каталога</span>';
        if (!diff.first_snapshot) {
            const chCnt = (diff.added?.length || 0) + (diff.removed?.length || 0) + (diff.price_changed?.length || 0) + (diff.owner_changed?.length || 0);
            diffHtml = chCnt === 0
                ? '<span class="stapi-badge ok">Каталог без изменений</span>'
                : `<span class="stapi-badge warn">${[diff.added?.length ? `+${diff.added.length}: ${escapeHtml(diff.added.slice(0, 5).join(', '))}` : '', diff.removed?.length ? `-${diff.removed.length}` : '', diff.price_changed?.length ? `~${diff.price_changed.length} цен` : ''].filter(Boolean).join(' · ')}</span>`;
        }

        // 6. Detailed model activity (collapsible so Overview stays uncluttered!)
        const winData = logWindow === '3h' ? l3 : l24;
        const winEntries = Object.entries(winData);
        const detailModelsHtml = winEntries.length
            ? `<div class="stapi-card"><details><summary class="stapi-card-title" style="cursor:pointer;"><span>📊 Подробная статистика по моделям (${logWindow}: ${winEntries.length})</span></summary><div class="stapi-list" style="margin-top:8px;">${winEntries.slice(0, 22).map(([m, st]) => {
                const flags = [];
                if (st.zero_out_calls > 0) flags.push(`<span class="stapi-badge err">0-out:${st.zero_out_calls}</span>`);
                if (st.fast_proxy_err_calls > 0) flags.push(`<span class="stapi-badge err">PErr:${st.fast_proxy_err_calls}</span>`);
                if (st.cache_hits > 0) flags.push(`<span class="stapi-badge ok">Cache:${st.cache_hits}</span>`);
                if (!flags.length) flags.push('<span class="stapi-badge ok">OK</span>');
                return `<div class="stapi-row-card"><div class="stapi-row-top"><span class="stapi-row-name">${escapeHtml(m)}</span><div class="stapi-tags">${flags.join('')}</div></div><div class="stapi-row-meta"><span><b>${st.calls}</b> выз. ($${st.spent_usd})</span><span>Ch#${escapeHtml((st.channels || []).join(','))}</span><span>FRT: <b>${formatFrt(st.avg_frt_ms)}</b></span><span>${st.avg_tps ?? '—'} t/s</span><span>max ${formatTokK(st.max_in_tok)}</span></div></div>`;
            }).join('')}</div></details></div>`
            : '';

        container.innerHTML = `
            <div class="stapi-verdict-bar ${vCls}"><b>${vTitle}</b><span>${escapeHtml(vBody)}</span></div>

            <div class="stapi-card">
                <div class="stapi-card-title"><span>Баланс, каталог и пулы</span><span class="stapi-note">Срез: ${escapeHtml(updatedStr)}</span></div>
                <div class="stapi-grid-2">
                    <div class="stapi-kpi"><span class="stapi-kpi-label">Остаток ключа</span><span class="stapi-kpi-val">${bal.remaining_usd !== null ? `$${bal.remaining_usd}` : '— (нет ключа)'}</span></div>
                    <div class="stapi-kpi"><span class="stapi-kpi-label">Темп / запас ключа</span><span class="stapi-kpi-val">${escapeHtml(burnNote)}</span></div>
                    <div class="stapi-kpi"><span class="stapi-kpi-label">Каталог</span><span class="stapi-kpi-val">${cat.tracked_count ?? cat.v1_count ?? '—'} мод.</span></div>
                    <div class="stapi-kpi"><span class="stapi-kpi-label">Сброс (00:00 UTC)</span><span class="stapi-kpi-val">через ${escapeHtml(pools.resetCountdown || '—')}</span></div>
                </div>
                <div class="stapi-pool-row"><b>$85-пул (Argon / Carbon):</b> ${poolBadge(pools.pool85)}</div>
                <div class="stapi-pool-row"><b>100M-пул (MiniMax / GLM / S5.6):</b> ${poolBadge(pools.pool100)}</div>
                <div class="stapi-tags">${diffHtml}</div>
            </div>

            <div class="stapi-card">
                <div class="stapi-card-title"><span>🗺️ Матрица моделей (тап → в Форензику)</span><span class="stapi-note">🔌 = есть профиль</span></div>
                ${matrixHtml}
            </div>

            ${liveHtml}
            ${channelsHtml}
            ${detailModelsHtml}`;
    }

    function renderProbeAccordion(p) {
        if (!p) return '';
        const uid = p._uid || p.timestamp_utc;
        const isOpen = expandedProbeIds.has(uid);
        const sm = p.summary || {};
        const db = p.db_log || null;
        const http = p.http || {};
        const bil = p.billing || {};
        const adv = MODEL_ADVISORY[p.model] || null;
        const diag = sm.diagnosis || 'UNKNOWN';
        const isOk = diag === 'OK' && sm.canary_ok !== false && sm.math_ok !== false && sm.vision_ok !== false;
        const cls = isOk ? 'ok' : (diag === 'OK' ? 'warn' : 'err');
        const matchedProfs = getProfilesForModel(p.model);
        const profBadge = matchedProfs.length
            ? `<span class="stapi-badge ok">🔌 ${escapeHtml(matchedProfs[0].name)}</span>`
            : '<span class="stapi-badge muted">Нет профиля</span>';

        const tStr = p.timestamp_utc ? new Date(p.timestamp_utc).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        const shortType = p.experiment === 'E1_FULL_PASSPORT' ? 'E1' : (p.experiment === 'E3_VISION_TOOLS' ? 'Vision' : (p.experiment === 'NATIVE_PROFILE_QUICK' ? 'Prof' : 'Quick'));
        const costBadge = db ? `$${db.quota_usd}` : (bil.delta_usd ? `$${bil.delta_usd}` : '$0');
        const cutStr = sm.timeline_eval ? ` · ${sm.timeline_eval.okCount}/8` : (sm.vision_ok !== undefined ? ` · Vis:${sm.vision_ok ? 'OK' : 'FAIL'}` : '');

        let bodyHtml = '';
        if (isOpen) {
            const chips = [];
            if (http.status === 200 && diag === 'OK' && sm.canary_ok !== undefined) chips.push(`<span class="stapi-badge ${sm.canary_ok ? 'ok' : 'err'}">Canary: ${sm.canary_ok ? 'OK' : 'FAIL'}</span>`);
            if (http.status === 200 && diag === 'OK' && sm.math_ok !== undefined) chips.push(`<span class="stapi-badge ${sm.math_ok ? 'ok' : 'err'}">Math: ${sm.math_ok ? 'OK' : 'FAIL'}</span>`);
            if (sm.vision_ok !== undefined) chips.push(`<span class="stapi-badge ${sm.vision_ok ? 'ok' : 'err'}">Vision (${escapeHtml(sm.expected_code)}): ${sm.vision_ok ? 'OK' : 'FAIL'}</span>`);
            if (sm.tool_called !== undefined) chips.push(`<span class="stapi-badge ${sm.tool_called ? 'ok' : 'warn'}">Tools: ${sm.tool_called ? 'YES' : 'NO'}</span>`);
            if (http.ttft_ms) chips.push(`<span class="stapi-badge muted">TTFT: ${formatFrt(http.ttft_ms)}</span>`);
            if (http.elapsed_ms) chips.push(`<span class="stapi-badge muted">Total: ${(http.elapsed_ms / 1000).toFixed(1)}s</span>`);
            if (sm.tps) chips.push(`<span class="stapi-badge muted">${sm.tps} t/s</span>`);
            if (sm.reasoning_tokens) chips.push(`<span class="stapi-badge muted">CoT: ${sm.reasoning_tokens} tok</span>`);

            const costStr = db
                ? `Ch#${db.channel} · БД: $${db.quota_usd}${bil.delta_usd !== null && Math.abs(bil.delta_usd - db.quota_usd) > 0.01 ? ` (дельта $${bil.delta_usd} — паралл. запрос)` : ''} · FRT: ${formatFrt(db.frt_ms)} · in/out: ${db.prompt_tokens}/${db.completion_tokens}${db.upstream_model_name ? ` → ${db.upstream_model_name}` : ''}`
                : `HTTP ${http.status ?? 'ERR'} · Дельта ключа: ${bil.delta_usd !== null && bil.delta_usd !== undefined ? `$${bil.delta_usd}` : '—'} (нет записи в БД)`;

            const sysHtml = sm.system_check
                ? `<div class="stapi-sys-box ${sm.system_check.level}"><b>${escapeHtml(sm.system_check.title)}</b><br/><span>${escapeHtml(sm.system_check.explain)}</span></div>` : '';

            let tlHtml = '';
            if (sm.timeline_eval) {
                const te = sm.timeline_eval;
                let refHtml = '';
                if (adv?.expCutoff) {
                    let verdict = '';
                    if (typeof adv.expOk === 'number') {
                        if (te.okCount < adv.expOk) verdict = `<span class="stapi-badge err">🚨 Ниже эталона (${te.okCount}/8 при норме ${adv.expOk}/8)</span>`;
                        else if (te.badCount > 0) verdict = `<span class="stapi-badge warn">⚠️ Есть галлюцинации (${te.badCount})</span>`;
                        else if (te.okCount > adv.expOk) verdict = `<span class="stapi-badge ok">✨ Выше эталона (${te.okCount}/8)</span>`;
                        else verdict = `<span class="stapi-badge ok">✅ Совпадает с эталоном (${te.okCount}/8)</span>`;
                    }
                    refHtml = `<div class="stapi-ref-box"><div class="stapi-tags"><b>🎯 Эталон:</b> ${verdict}</div><div>Cutoff: <b>${escapeHtml(adv.expCutoff)}</b>${adv.expSys ? ` · ${escapeHtml(adv.expSys)}` : ''}</div></div>`;
                }
                const cellsHtml = te.cells.map((c) => `<div class="stapi-tl-cell ${c.state}"><b>${c.state === 'ok' ? '✓' : (c.state === 'bad' ? '✗' : '•')} ${escapeHtml(c.label)}</b><span>${escapeHtml(c.val.slice(0, 60))}</span><span class="stapi-tl-ref">Эталон: ${escapeHtml(c.refShort)}</span></div>`).join('');
                tlHtml = `${refHtml}<div class="stapi-tags"><span class="stapi-badge ${te.okCount >= 5 ? 'ok' : (te.okCount >= 1 ? 'warn' : 'err')}">Точно: ${te.okCount}/${te.total}</span>${te.badCount > 0 ? `<span class="stapi-badge err">Ошибок: ${te.badCount}</span>` : ''}<span class="stapi-badge muted">Факт: ~${escapeHtml(te.estimatedCutoff)}</span></div><div class="stapi-tl-grid">${cellsHtml}</div>`;
            }

            const seenLine = (sm.models_seen?.length || (sm.id_class && sm.id_class !== 'missing'))
                ? `<div class="stapi-note">Seen: <code>${escapeHtml((sm.models_seen || []).join(', ') || '—')}</code> · ID: <code>${escapeHtml(sm.id_class || '—')}</code></div>` : '';
            const reasonHtml = p.reasoning_preview
                ? `<details><summary class="stapi-note" style="cursor:pointer;">Мышление (${sm.reasoning_chars || p.reasoning_preview.length} симв.)</summary><pre class="stapi-pre">${escapeHtml(p.reasoning_preview)}</pre></details>` : '';

            const profAction = matchedProfs.length
                ? `<button type="button" class="stapi-btn sm primary" data-stapi-select-prof="${escapeHtml(matchedProfs[0].name)}">Выбрать «${escapeHtml(matchedProfs[0].name)}»</button><button type="button" class="stapi-btn sm" data-stapi-create-prof="${escapeHtml(p.model)}">➕ Ещё профиль</button>`
                : `<button type="button" class="stapi-btn sm success" data-stapi-create-prof="${escapeHtml(p.model)}">➕ Создать профиль Neconyan</button>`;

            bodyHtml = `
                <div class="stapi-probe-body">
                    <div class="stapi-tags">${chips.join('')}</div>
                    <div class="stapi-note">${escapeHtml(costStr)}</div>
                    ${seenLine}${sysHtml}${tlHtml}${reasonHtml}
                    ${p.content_preview ? `<details ${tlHtml ? '' : 'open'}><summary class="stapi-note" style="cursor:pointer;">Сырой ответ</summary><pre class="stapi-pre">${escapeHtml(p.content_preview)}</pre></details>` : ''}
                    ${p.raw_error_data ? `<pre class="stapi-pre" style="color:#ff8a8a;">${escapeHtml(typeof p.raw_error_data === 'string' ? p.raw_error_data : JSON.stringify(p.raw_error_data, null, 2))}</pre>` : ''}
                    <div class="stapi-btn-row">${profAction}</div>
                </div>`;
        }

        return `
            <div class="stapi-probe-acc ${cls}">
                <button type="button" class="stapi-probe-head" data-stapi-toggle-probe="${escapeHtml(uid)}">
                    <div class="stapi-probe-head-top">
                        <span class="stapi-row-name">${isOpen ? '▾' : '▸'} [${shortType}] ${escapeHtml(p.model)}</span>
                        <span class="stapi-badge ${cls}">${escapeHtml(diag.split(' (')[0])}</span>
                    </div>
                    <div class="stapi-tags" style="font-size:11px;">
                        <span style="opacity:.72;">${escapeHtml(tStr)} · ${costBadge}${cutStr}</span>
                        ${profBadge}
                    </div>
                </button>
                ${bodyHtml}
            </div>`;
    }

    function renderForensicsTab() {
        const budgetEl = document.getElementById('stapi-forensics-budget');
        if (budgetEl) budgetEl.textContent = `Сессия: $${sessionSpentUsd.toFixed(4)} / $${Number(getSettings().maxBudgetUsd) || 25}`;

        document.querySelectorAll('#stapi-sentinel-modal [data-stapi-chipsrc]').forEach((b) => b.classList.toggle('active', b.dataset.stapiChipsrc === chipSource));
        const searchWrap = document.getElementById('stapi-cat-search-wrap');
        if (searchWrap) searchWrap.style.display = chipSource === 'catalog' ? 'flex' : 'none';
        const junkChk = document.getElementById('stapi-chk-hidejunk');
        if (junkChk) junkChk.checked = hideJunkCatalog;
        const skipChk = document.getElementById('stapi-chk-skiprecent');
        if (skipChk) skipChk.checked = skipRecentInPresets;

        const chipsWrap = document.getElementById('stapi-quick-chips');
        const chipCountEl = document.getElementById('stapi-chip-count');
        if (chipsWrap) {
            const models = getDynamicChips();
            if (chipCountEl) chipCountEl.textContent = `Показано: ${models.length}`;
            chipsWrap.innerHTML = models.length
                ? models.map((m) => {
                    const qIdx = probeQueue.indexOf(m);
                    const rec = getRecentTestInfo(m);
                    const hasP = getProfilesForModel(m).length > 0;
                    const testedCls = rec ? (rec.ok ? 'tested-ok' : 'tested-err') : '';
                    const recTag = rec ? `<span class="stapi-chip-tag ${rec.ok ? 'ok' : 'err'}">${rec.ok ? '✓' : '✗'}${rec.ageStr}</span>` : '';
                    return `<button type="button" class="stapi-chip ${qIdx >= 0 ? 'queued' : ''} ${testedCls}" data-stapi-pick="${escapeHtml(m)}">${qIdx >= 0 ? `<span>#${qIdx + 1}</span>` : ''}${hasP ? '🔌' : ''}${escapeHtml(m)}${recTag}</button>`;
                }).join('')
                : '<span class="stapi-note">Пусто. Обновите «Статус $0» или измените фильтр.</span>';
        }

        const qBox = document.getElementById('stapi-queue-box');
        if (qBox) {
            if (probeQueue.length > 0) {
                const estCost = estimateQueueCost(probeQueue);
                qBox.style.display = 'flex';
                qBox.innerHTML = `<div class="stapi-card-title"><span>📋 Очередь (${probeQueue.length}) · ~$${estCost.toFixed(2)}</span><button type="button" class="stapi-btn sm" data-stapi-qpreset="clear" ${isBusy ? 'disabled' : ''}>Очистить</button></div><div class="stapi-queue-list">${probeQueue.map((m, i) => `<span class="stapi-queue-pill">${i + 1}. ${escapeHtml(m)} <button type="button" data-stapi-qdel="${escapeHtml(m)}">×</button></span>`).join('')}</div>`;
            } else qBox.style.display = 'none';
        }

        const suffix = probeQueue.length > 0 ? ` (${probeQueue.length})` : '';
        const setTxt = (sel, txt) => { const el = document.querySelector(sel); if (el) el.textContent = txt; };
        setTxt('[data-stapi-run="quick"]', `⚡ Quick SSE${suffix}`);
        setTxt('[data-stapi-run="e1"]', `🛂 Full E1${suffix}`);
        setTxt('[data-stapi-run="vision"]', `👁️ Vision E3${suffix}`);

        const stopBtn = document.getElementById('stapi-btn-stop-queue');
        if (stopBtn) stopBtn.style.display = (isBusy && queueProgress) ? 'inline-flex' : 'none';

        const progWrap = document.getElementById('stapi-progress-wrap');
        if (progWrap) {
            if (queueProgress) {
                const pct = Math.round((queueProgress.cur / Math.max(1, queueProgress.total)) * 100);
                progWrap.style.display = 'flex';
                progWrap.innerHTML = `<div class="stapi-note">⏳ Очередь <b>${queueProgress.cur} / ${queueProgress.total}</b>: <code>${escapeHtml(queueProgress.model)}</code></div><div class="stapi-progress"><div class="stapi-progress-fill" style="width:${pct}%"></div></div>`;
            } else progWrap.style.display = 'none';
        }

        const dl = document.getElementById('stapi-catalog-datalist');
        const snap = getSettings().lastCatalogSnapshot;
        if (dl && snap && typeof snap === 'object') {
            const keys = Object.keys(snap).sort();
            if (dl.children.length !== keys.length) dl.innerHTML = keys.map((k) => `<option value="${escapeHtml(k)}"></option>`).join('');
        }

        // Probe results with filter & collapsible cards
        document.querySelectorAll('#stapi-sentinel-modal [data-stapi-pfilter]').forEach((b) => b.classList.toggle('active', b.dataset.stapiPfilter === probeFilter));
        const resWrap = document.getElementById('stapi-forensics-results');
        if (!resWrap) return;
        const rawList = sessionProbes.length ? sessionProbes : (getSettings().lastProbeResult ? [getSettings().lastProbeResult] : []);
        const filtered = rawList.filter((p) => {
            const ok = p?.summary?.diagnosis === 'OK' && p?.summary?.canary_ok !== false && p?.summary?.math_ok !== false && p?.summary?.vision_ok !== false;
            if (probeFilter === 'ok') return ok;
            if (probeFilter === 'err') return !ok;
            return true;
        });
        resWrap.innerHTML = filtered.length
            ? filtered.map((p) => renderProbeAccordion(p)).join('')
            : '<div class="stapi-card"><div class="stapi-note">Нет проб по выбранному фильтру.</div></div>';
    }

    function renderGuardTab() {
        const s = getSettings();
        const g = s.guard;
        const profiles = getAllProfiles();
        const { model, profile } = getActiveConnectionInfo();

        const setChecked = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };
        const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
        setChecked('stapi-g-enabled', g.enabled);
        setVal('stapi-g-noimg', g.noImgMode);
        setVal('stapi-g-ctx', g.contextMode);
        setVal('stapi-g-bl', g.blacklistMode);
        setVal('stapi-g-pool', g.burnedPoolMode);
        setChecked('stapi-g-fake200', g.fake200Catcher);
        setChecked('stapi-g-autofb', g.autoFallback);

        const fbSel = document.getElementById('stapi-g-fallback');
        if (fbSel) {
            const names = profiles.map((p) => p.name).filter(Boolean);
            if (!names.includes(g.fallbackProfile) && g.fallbackProfile) names.unshift(g.fallbackProfile);
            fbSel.innerHTML = names.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('') || '<option value="Normal">Normal</option>';
            fbSel.value = g.fallbackProfile || names[0] || 'Normal';
        }

        const fbWarnEl = document.getElementById('stapi-g-fbwarn');
        if (fbWarnEl) {
            const fbProf = profiles.find((p) => p.name === g.fallbackProfile);
            const fbTier = fbProf ? MODEL_ADVISORY[fbProf.model]?.tier : null;
            if (fbProf && fbTier && fbTier !== '24/7') {
                fbWarnEl.style.display = 'block';
                fbWarnEl.innerHTML = `🚨 <b>Опасный резерв!</b> Профиль «${escapeHtml(fbProf.name)}» использует <code>${escapeHtml(fbProf.model)}</code> (не 24/7!). Выберите <b>24x7 Gemini 4 Hydrogen</b> или <b>Normal</b>.`;
            } else fbWarnEl.style.display = 'none';
        }

        const activeEl = document.getElementById('stapi-g-active-info');
        if (activeEl) {
            const adv = MODEL_ADVISORY[model];
            activeEl.innerHTML = `Активный: <b>${escapeHtml(profile?.name || '—')}</b> (<code>${escapeHtml(model || '—')}</code>)`
                + (adv ? ` · Потолок: <b>${Math.round((adv.maxCtx || 0) / 1000) || '—'}k</b> · ${adv.noImg ? '<span class="stapi-badge warn">NO IMG</span>' : '<span class="stapi-badge ok">Vision OK</span>'}` : '');
        }

        const logWrap = document.getElementById('stapi-guard-log');
        if (logWrap) {
            logWrap.innerHTML = guardEvents.length
                ? guardEvents.map((e) => `<div class="stapi-log-item ${e.level}"><b>[${escapeHtml(e.ts)}] ${escapeHtml(e.title)}</b><span>${escapeHtml(e.detail)}</span></div>`).join('')
                : '<div class="stapi-note">Пока тихо — инцидентов в этой сессии не было.</div>';
        }
    }

    function renderProfilesTab() {
        const container = document.getElementById('stapi-profiles-content');
        if (!container) return;
        const ctx = getCtx();
        const cm = ctx?.extensionSettings?.connectionManager || {};
        const profiles = getAllProfiles();
        const selectedId = cm.selectedProfile || '';
        const fbName = getSettings().guard?.fallbackProfile || '';
        const rep = window.__stapiSentinelLastFullReport || getSettings().lastStatusReport;
        const l3 = rep?.status_snapshot?.logs?.last_3h_by_model || {};
        const l24 = rep?.status_snapshot?.logs?.last_24h_by_model || {};
        const pools = rep?.status_snapshot?.pools || {};

        const stapiProfiles = profiles.filter((p) => String(p?.['api-url'] || '').includes('stapi') || p?.api === 'custom');
        const baseList = stapiProfiles.length ? stapiProfiles : profiles;

        const filtered = baseList.filter((p) => {
            const audit = auditProfileStatic(p);
            const tier = audit.adv?.tier || '';
            if (profileFilter === '24/7') return tier === '24/7';
            if (profileFilter === 'morning') return tier === 'pool85' || tier === 'pool100';
            if (profileFilter === 'claude') return tier === 'claude';
            if (profileFilter === 'issues') return audit.hasIssue;
            return true;
        });

        const brokenCount = baseList.filter((p) => auditProfileStatic(p).needsFix).length;
        const existingModels = new Set(baseList.map((p) => String(p?.model || '').trim()));
        const missingWhiteCount = WHITELIST_SYNC_MODELS.filter((m) => !existingModels.has(m)).length;

        const filterBar = ['all:Все', '24/7:24/7', 'morning:Утро', 'claude:Claude', 'issues:⚠️ Проблемы']
            .map((x) => { const [k, lbl] = x.split(':'); return `<button type="button" class="stapi-subtab ${profileFilter === k ? 'active' : ''}" data-stapi-proffilter="${k}">${lbl}</button>`; }).join('');

        const itemsHtml = filtered.length
            ? filtered.map((p) => {
                const { adv, badges, needsFix } = auditProfileStatic(p);
                const isSel = p.id === selectedId;
                const isFb = p.name === fbName;
                const live = getModelLiveSummary(p.model, l3, l24, pools);
                const liveBadge = `<span class="stapi-badge ${live.cls}">${escapeHtml(live.sub.replace(' · 🔌', ''))}</span>`;
                return `
                    <div class="stapi-prof-item ${isSel ? 'active-prof' : ''}">
                        <div class="stapi-prof-head">
                            <span class="stapi-prof-name">${isSel ? '★ ' : ''}${escapeHtml(p.name || 'Без имени')}${isFb ? ' <span class="stapi-badge ok">🛡️ Резерв</span>' : ''}</span>
                            ${liveBadge}
                        </div>
                        <div class="stapi-prof-model">${escapeHtml(p.model || '—')} · ${escapeHtml(p.preset || 'без пресета')}</div>
                        <div class="stapi-tags">${badges.map((b) => `<span class="stapi-badge ${b.cls}">${escapeHtml(b.text)}</span>`).join('')}</div>
                        ${adv?.note ? `<div class="stapi-note">${escapeHtml(adv.note)}</div>` : ''}
                        <div class="stapi-btn-row">
                            <button type="button" class="stapi-btn sm ${isSel ? 'success' : 'primary'}" data-stapi-select-prof="${escapeHtml(p.name || '')}">${isSel ? '✓ Активен' : 'Выбрать'}</button>
                            ${needsFix ? `<button type="button" class="stapi-btn sm warn" data-stapi-fix-prof="${escapeHtml(p.id)}">🔧 Починить</button>` : ''}
                            <button type="button" class="stapi-btn sm" data-stapi-set-fb="${escapeHtml(p.name || '')}">🛡️ В резерв</button>
                            <button type="button" class="stapi-btn sm" data-stapi-jump-model="${escapeHtml(p.model || '')}">🛂 E1</button>
                            <button type="button" class="stapi-btn sm" data-stapi-test-prof="${escapeHtml(p.id)}" ${isBusy ? 'disabled' : ''}>⚡ Тест</button>
                            <button type="button" class="stapi-btn sm" data-stapi-copy-prof="${escapeHtml(p.id)}">📋</button>
                        </div>
                    </div>`;
            }).join('')
            : '<div class="stapi-note">По выбранному фильтру профилей нет.</div>';

        container.innerHTML = `
            <div class="stapi-card">
                <div class="stapi-card-title"><span>Управление подключениями (${baseList.length})</span></div>
                <div class="stapi-btn-row">
                    <button type="button" class="stapi-btn sm success" id="stapi-btn-sync-white" ${missingWhiteCount === 0 ? 'disabled' : ''}>✨ Досоздать белые (${missingWhiteCount})</button>
                    <button type="button" class="stapi-btn sm warn" id="stapi-btn-fix-all" ${brokenCount === 0 ? 'disabled' : ''}>🔧 Починить все (${brokenCount})</button>
                </div>
                <div class="stapi-subtabs">${filterBar}</div>
                <div class="stapi-list">${itemsHtml}</div>
            </div>`;
    }

    function renderSettingsTab() {
        const s = getSettings();
        const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
        setVal('stapi-inp-gateway', s.gatewayUrl || 'https://stapi.pw');
        setVal('stapi-sel-cors', s.corsMode || 'auto');
        setVal('stapi-inp-budget', String(s.maxBudgetUsd ?? 25));
        setVal('stapi-inp-key', loadApiKey());
        const remChk = document.getElementById('stapi-chk-remember');
        if (remChk) remChk.checked = Boolean(s.rememberKeyLocal);
    }

    function buildExportPayload() {
        const s = getSettings();
        return sanitizeObj({
            exported_at_utc: new Date().toISOString(),
            tool: `STAPI-Sentinel-Neconyan-v${VERSION}`,
            session_spent_usd: sessionSpentUsd,
            guard_settings: s.guard,
            guard_events: guardEvents,
            timeline_ground_truth_ref: TIMELINE_GROUND_TRUTH,
            status_report: window.__stapiSentinelLastFullReport || s.lastStatusReport || null,
            probes: sessionProbes.length ? sessionProbes : (s.lastProbeResult ? [s.lastProbeResult] : []),
        }, loadApiKey());
    }

    async function copyTextSafely(text) {
        try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; } } catch (_) { /* fallback */ }
        try {
            const ta = document.createElement('textarea');
            ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
            document.body.appendChild(ta); ta.focus(); ta.select();
            const ok = document.execCommand('copy');
            document.body.removeChild(ta);
            return ok;
        } catch (_) { return false; }
    }

    function switchTab(tabName) {
        activeTab = tabName;
        document.querySelectorAll('#stapi-sentinel-modal .stapi-tab-btn').forEach((btn) => btn.classList.toggle('active', btn.dataset.stapiTab === tabName));
        document.querySelectorAll('#stapi-sentinel-modal .stapi-panel').forEach((p) => p.classList.toggle('active', p.dataset.stapiPanel === tabName));
        if (tabName === 'status') renderStatusTab();
        if (tabName === 'forensics') renderForensicsTab();
        if (tabName === 'guard') renderGuardTab();
        if (tabName === 'profiles') renderProfilesTab();
        if (tabName === 'settings') renderSettingsTab();
    }

    function openModal(tabName = 'status') {
        const modal = document.getElementById('stapi-sentinel-modal');
        if (!modal) return;
        modal.classList.add('open');
        switchTab(tabName);
    }

    function closeModal() { document.getElementById('stapi-sentinel-modal')?.classList.remove('open'); }

    function setBusyUi(busy, label = '') {
        isBusy = busy;
        document.querySelectorAll('#stapi-sentinel-modal [data-stapi-run], #stapi-btn-refresh').forEach((b) => { b.disabled = busy; });
        const statusEl = document.getElementById('stapi-forensics-busy');
        if (statusEl) statusEl.textContent = busy && !queueProgress ? `⏳ ${label || 'Выполняю запрос...'}` : '';
    }

    async function handleRefreshStatus() {
        if (isBusy) return;
        setBusyUi(true, 'Снимаю срез...');
        const btn = document.getElementById('stapi-btn-refresh');
        if (btn) btn.textContent = '⏳ Обновляю...';
        try {
            await runStatusSnapshot();
            renderStatusTab();
            updateDrawerMini();
            toast('Общая картина сервера обновлена ($0.00)', 'success');
        } catch (err) { toast(`Ошибка статуса: ${err?.message || err}`, 'error'); }
        finally { setBusyUi(false); if (btn) btn.textContent = '🔄 Обновить статус ($0.00)'; }
    }

    async function handleRunTargetOrQueue(kind, singleOverride = null) {
        if (isBusy) return;
        const inp = document.getElementById('stapi-inp-model');
        let targets = [];
        if (singleOverride) {
            targets = [String(singleOverride).trim()];
            if (inp) inp.value = targets[0];
        } else if (probeQueue.length > 0) {
            targets = [...probeQueue];
        } else {
            const m = String(inp?.value || '').trim();
            if (m) targets = [m];
        }
        if (!targets.length) { toast('Выберите модели в очередь или введите имя модели', 'warning'); return; }

        queueStopRequested = false;
        const isBatch = targets.length > 1;
        setBusyUi(true, `${kind.toUpperCase()} → ${targets[0]}`);
        let doneCount = 0;

        try {
            for (let i = 0; i < targets.length; i++) {
                if (queueStopRequested) { toast(`Очередь остановлена (${doneCount}/${targets.length})`, 'info'); break; }
                const model = targets[i];
                queueProgress = isBatch ? { cur: i + 1, total: targets.length, model } : null;
                renderForensicsTab();
                try {
                    const rec = await runDirectProbe(kind, model);
                    doneCount++;
                    const diag = rec?.summary?.diagnosis || 'DONE';
                    if (!isBatch) toast(`${model}: ${diag}`, diag === 'OK' ? 'success' : 'warning');
                } catch (err) {
                    toast(`${model}: ${err?.message || err}`, 'error');
                    if (String(err?.message || '').includes('Стоп по бюджету')) break;
                }
                renderForensicsTab();
                updateDrawerMini();
                if (isBatch && i < targets.length - 1 && !queueStopRequested) await new Promise((r) => setTimeout(r, 1200));
            }
            if (isBatch && !queueStopRequested) toast(`Очередь завершена: ${doneCount}/${targets.length}`, 'success');
        } finally {
            queueProgress = null; queueStopRequested = false;
            setBusyUi(false); renderForensicsTab(); updateDrawerMini();
        }
    }

    async function handleCorsDiagnostic() {
        const out = document.getElementById('stapi-cors-diag-out');
        const gw = normalizeGateway(getSettings().gatewayUrl);
        const key = loadApiKey();
        if (out) out.textContent = 'Проверяю рабочие эндпоинты stapi.pw...';
        const authHdr = key ? { Authorization: `Bearer ${key}` } : {};
        const [m, b, sd, sp] = await Promise.all([
            key ? smartFetch(`${gw}/v1/models`, { headers: authHdr, corsModeOverride: 'direct', timeoutMs: 10000 }) : Promise.resolve({ ok: false, error: 'нужен ключ' }),
            key ? smartFetch(`${gw}/v1/dashboard/billing/usage`, { headers: authHdr, corsModeOverride: 'direct', timeoutMs: 10000 }) : Promise.resolve({ ok: false, error: 'нужен ключ' }),
            smartFetch(`${gw}/api/status`, { corsModeOverride: 'direct', timeoutMs: 8000 }),
            smartFetch(`${gw}/api/status`, { corsModeOverride: 'proxy', timeoutMs: 8000 }),
        ]);
        const fmt = (r) => r.ok ? `OK HTTP ${r.status} (${r.elapsed_ms}ms)` : `FAIL (${r.error})`;
        if (out) {
            out.textContent = [
                `Direct /v1/models:          ${fmt(m)}`,
                `Direct /v1/billing/usage:   ${fmt(b)}`,
                `Direct /api/status (доп.):  ${fmt(sd)}`,
                `Neconyan /proxy/ (опция):   ${fmt(sp)}`,
                m.ok && b.ok ? '-> Все рабочие эндпоинты работают Direct.' : '-> Введите ST-API ключ выше и нажмите «Сохранить».',
            ].join('\n');
        }
    }

    function mountUI() {
        if (!document.getElementById('stapi-sentinel-drawer')) {
            const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
            if (host) {
                const drawer = document.createElement('div');
                drawer.id = 'stapi-sentinel-drawer';
                drawer.innerHTML = `
                    <div class="inline-drawer">
                        <div class="inline-drawer-toggle inline-drawer-header">
                            <b>ST-API Sentinel <small style="opacity:.65;">v${VERSION}</small></b>
                            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                        </div>
                        <div class="inline-drawer-content">
                            <div class="stapi-ext-card">
                                <div class="stapi-ext-mini" id="stapi-ext-mini-text">Готов к работе.</div>
                                <div class="stapi-btn-row">
                                    <button type="button" class="stapi-btn primary sm" id="stapi-ext-open-btn">🛡️ Панель</button>
                                    <button type="button" class="stapi-btn sm" id="stapi-ext-guard-btn">🔒 Защита</button>
                                    <button type="button" class="stapi-btn sm" id="stapi-ext-status-btn">🔄 Срез $0</button>
                                </div>
                            </div>
                        </div>
                    </div>`;
                host.appendChild(drawer);
                document.getElementById('stapi-ext-open-btn')?.addEventListener('click', () => openModal('status'));
                document.getElementById('stapi-ext-guard-btn')?.addEventListener('click', () => openModal('guard'));
                document.getElementById('stapi-ext-status-btn')?.addEventListener('click', async () => { openModal('status'); await handleRefreshStatus(); });
            }
        }

        if (!document.getElementById('stapi-fallback-bar')) {
            const bar = document.createElement('div');
            bar.id = 'stapi-fallback-bar';
            bar.innerHTML = `
                <div class="stapi-fb-head"><span id="stapi-fb-title">🛡️ Пойман сбой прокси</span><button type="button" class="stapi-btn sm" id="stapi-fb-close" style="min-height:28px;padding:2px 8px;">✕</button></div>
                <div class="stapi-fb-detail" id="stapi-fb-detail"></div>
                <div class="stapi-btn-row"><button type="button" class="stapi-btn sm primary" id="stapi-fb-retry">🔄 На резерв</button><button type="button" class="stapi-btn sm danger" id="stapi-fb-del">🗑️ Удалить сбой</button></div>`;
            document.body.appendChild(bar);
            document.getElementById('stapi-fb-close')?.addEventListener('click', hideFallbackBanner);
            document.getElementById('stapi-fb-retry')?.addEventListener('click', () => executeFallbackAction(true));
            document.getElementById('stapi-fb-del')?.addEventListener('click', () => executeFallbackAction(false));
        }

        if (!document.getElementById('stapi-sentinel-modal')) {
            const modal = document.createElement('div');
            modal.id = 'stapi-sentinel-modal';
            modal.innerHTML = `
                <div class="stapi-header">
                    <div class="stapi-title-wrap">
                        <div class="stapi-title">🛡️ ST-API Sentinel</div>
                        <div class="stapi-subtitle">v${VERSION} · Картина сервера · Очередь · Профили</div>
                    </div>
                    <button type="button" class="stapi-close-btn" id="stapi-modal-close" aria-label="Закрыть">✕</button>
                </div>
                <div class="stapi-tabs">
                    <button type="button" class="stapi-tab-btn active" data-stapi-tab="status">Статус $0</button>
                    <button type="button" class="stapi-tab-btn" data-stapi-tab="forensics">Форензика</button>
                    <button type="button" class="stapi-tab-btn" data-stapi-tab="guard">Защита</button>
                    <button type="button" class="stapi-tab-btn" data-stapi-tab="profiles">Профили</button>
                    <button type="button" class="stapi-tab-btn" data-stapi-tab="settings">Настройки</button>
                </div>
                <div class="stapi-body">
                    <div class="stapi-panel active" data-stapi-panel="status">
                        <button type="button" class="stapi-btn primary" id="stapi-btn-refresh">🔄 Обновить статус ($0.00)</button>
                        <div id="stapi-status-content"></div>
                    </div>

                    <div class="stapi-panel" data-stapi-panel="forensics">
                        <div class="stapi-card">
                            <div class="stapi-card-title">
                                <span>Выбор моделей и очередь</span>
                                <span class="stapi-badge muted" id="stapi-forensics-budget">Сессия: $0 / $25</span>
                            </div>
                            <div class="stapi-input-row">
                                <input id="stapi-inp-model" class="stapi-input" list="stapi-catalog-datalist" placeholder="Модель или тап по чипу..." autocomplete="off" />
                                <button type="button" class="stapi-btn sm" id="stapi-btn-add-queue">+ Очередь</button>
                                <datalist id="stapi-catalog-datalist"></datalist>
                            </div>
                            <div class="stapi-subtabs">
                                <button type="button" class="stapi-subtab active" data-stapi-chipsrc="profiles">Мои профили</button>
                                <button type="button" class="stapi-subtab" data-stapi-chipsrc="active24h">Активные 24ч</button>
                                <button type="button" class="stapi-subtab" data-stapi-chipsrc="watchdogs">Новинки / $0</button>
                                <button type="button" class="stapi-subtab" data-stapi-chipsrc="catalog">Каталог (все)</button>
                            </div>
                            <div id="stapi-cat-search-wrap" style="display:none;flex-direction:column;gap:5px;">
                                <input id="stapi-inp-catfilter" class="stapi-input" placeholder="Фильтр (gemini, claude, deepseek, kimi)..." autocomplete="off" />
                                <label class="stapi-check-row"><input id="stapi-chk-hidejunk" type="checkbox" checked /><span>Скрыть мусор (FT / аудио / эмбеддинги / картинки)</span></label>
                            </div>
                            <div class="stapi-tags" style="justify-content:space-between;">
                                <span class="stapi-note" id="stapi-chip-count"></span>
                                <span class="stapi-note">🔌 профиль · ✓/✗ уже тестили</span>
                            </div>
                            <div class="stapi-chips" id="stapi-quick-chips"></div>
                            <div class="stapi-btn-row">
                                <button type="button" class="stapi-btn sm" data-stapi-qpreset="core">+ Ядро 24/7</button>
                                <button type="button" class="stapi-btn sm" data-stapi-qpreset="morning">+ Утро</button>
                                <button type="button" class="stapi-btn sm" data-stapi-qpreset="watchdogs">+ Сторожки $0</button>
                            </div>
                            <label class="stapi-check-row"><input id="stapi-chk-skiprecent" type="checkbox" checked /><span>Не добавлять в пресеты недавно проверенные (&lt;30м)</span></label>
                            <div class="stapi-queue-box" id="stapi-queue-box" style="display:none;"></div>
                            <div class="stapi-btn-row">
                                <button type="button" class="stapi-btn sm" data-stapi-run="quick">⚡ Quick SSE</button>
                                <button type="button" class="stapi-btn sm primary" data-stapi-run="e1">🛂 Full E1</button>
                                <button type="button" class="stapi-btn sm" data-stapi-run="vision">👁️ Vision E3</button>
                                <button type="button" class="stapi-btn sm danger" id="stapi-btn-stop-queue" style="display:none;">⏹ Стоп</button>
                            </div>
                            <div id="stapi-progress-wrap" style="display:none;flex-direction:column;gap:5px;"></div>
                            <div class="stapi-note" id="stapi-forensics-busy"></div>
                        </div>

                        <div class="stapi-card" style="padding:8px 10px;">
                            <div class="stapi-card-title">
                                <span>Результаты проверок</span>
                                <div class="stapi-btn-row">
                                    <button type="button" class="stapi-subtab active" data-stapi-pfilter="all">Все</button>
                                    <button type="button" class="stapi-subtab" data-stapi-pfilter="ok">OK</button>
                                    <button type="button" class="stapi-subtab" data-stapi-pfilter="err">Сбои</button>
                                    <button type="button" class="stapi-btn sm" id="stapi-btn-collapse-all">Свернуть</button>
                                </div>
                            </div>
                        </div>
                        <div id="stapi-forensics-results" class="stapi-list"></div>
                    </div>

                    <div class="stapi-panel" data-stapi-panel="guard">
                        <div class="stapi-card">
                            <div class="stapi-card-title"><span>Активная защита хоста</span></div>
                            <div class="stapi-note" id="stapi-g-active-info"></div>
                            <div class="stapi-sys-box err" id="stapi-g-fbwarn" style="display:none;"></div>
                            <label class="stapi-check-row"><input id="stapi-g-enabled" type="checkbox" /><span><b>Включить ST-API Guard</b> (только stapi.pw)</span></label>
                            <div class="stapi-grid-2">
                                <div class="stapi-field"><label for="stapi-g-noimg">🖼️ NO-IMG модели</label><select id="stapi-g-noimg" class="stapi-select"><option value="strip">Вырезать картинки (реком.)</option><option value="abort">Блокировать</option><option value="off">Выкл</option></select></div>
                                <div class="stapi-field"><label for="stapi-g-ctx">📏 Потолок контекста</label><select id="stapi-g-ctx" class="stapi-select"><option value="warn">Предупреждать</option><option value="abort">Блокировать</option><option value="off">Выкл</option></select></div>
                                <div class="stapi-field"><label for="stapi-g-bl">🚫 Чёрный список</label><select id="stapi-g-bl" class="stapi-select"><option value="warn">Предупреждать</option><option value="abort">Блокировать</option><option value="off">Выкл</option></select></div>
                                <div class="stapi-field"><label for="stapi-g-pool">🔥 Сгоревший пул</label><select id="stapi-g-pool" class="stapi-select"><option value="warn">Предупреждать</option><option value="abort">Блокировать</option><option value="off">Выкл</option></select></div>
                            </div>
                            <label class="stapi-check-row"><input id="stapi-g-fake200" type="checkbox" /><span>🚑 Ловить фейк-200 / пустые ответы (плашка Fallback)</span></label>
                            <div class="stapi-field"><label for="stapi-g-fallback">Резервный профиль (строго 24/7!)</label><select id="stapi-g-fallback" class="stapi-select"></select></div>
                            <label class="stapi-check-row"><input id="stapi-g-autofb" type="checkbox" /><span>⚡ Авто-Fallback без подтверждения (макс. 1 повтор)</span></label>
                            <div class="stapi-btn-row">
                                <button type="button" class="stapi-btn primary sm" id="stapi-btn-save-guard">💾 Сохранить защиту</button>
                                <button type="button" class="stapi-btn sm" id="stapi-btn-clear-glog">Очистить журнал</button>
                            </div>
                        </div>
                        <div class="stapi-card"><div class="stapi-card-title"><span>Журнал срабатываний</span></div><div id="stapi-guard-log" class="stapi-list"></div></div>
                    </div>

                    <div class="stapi-panel" data-stapi-panel="profiles"><div id="stapi-profiles-content"></div></div>

                    <div class="stapi-panel" data-stapi-panel="settings">
                        <div class="stapi-card">
                            <div class="stapi-card-title"><span>Подключение и бюджет</span></div>
                            <div class="stapi-field"><label for="stapi-inp-gateway">Шлюз (Gateway URL)</label><input id="stapi-inp-gateway" class="stapi-input" type="text" placeholder="https://stapi.pw" /></div>
                            <div class="stapi-grid-2">
                                <div class="stapi-field"><label for="stapi-sel-cors">Режим CORS</label><select id="stapi-sel-cors" class="stapi-select"><option value="auto">Auto</option><option value="direct">Direct</option><option value="proxy">Proxy</option></select></div>
                                <div class="stapi-field"><label for="stapi-inp-budget">Лимит сессии ($)</label><input id="stapi-inp-budget" class="stapi-input" type="number" min="1" max="200" step="1" /></div>
                            </div>
                            <div class="stapi-field"><label for="stapi-inp-key">ST-API ключ</label><input id="stapi-inp-key" class="stapi-input" type="password" placeholder="sk-..." autocomplete="off" /></div>
                            <label class="stapi-check-row"><input id="stapi-chk-remember" type="checkbox" /><span>Запомнить ключ в localStorage устройства (не пишется в settings.json)</span></label>
                            <div class="stapi-btn-row">
                                <button type="button" class="stapi-btn primary sm" id="stapi-btn-save-cfg">💾 Сохранить</button>
                                <button type="button" class="stapi-btn sm" id="stapi-btn-clear-key">Очистить ключ</button>
                                <button type="button" class="stapi-btn sm" id="stapi-btn-cors-test">🧪 Тест связи ($0)</button>
                            </div>
                            <pre class="stapi-pre" id="stapi-cors-diag-out">Нажмите «Тест связи ($0)» для проверки эндпоинтов.</pre>
                        </div>
                        <div class="stapi-card">
                            <div class="stapi-card-title"><span>Экспорт и сброс меток</span></div>
                            <div class="stapi-btn-row">
                                <button type="button" class="stapi-btn primary sm" id="stapi-btn-copy-json">📋 Скопировать JSON</button>
                                <button type="button" class="stapi-btn sm" id="stapi-btn-dl-json">💾 Скачать JSON</button>
                                <button type="button" class="stapi-btn sm" id="stapi-btn-clear-probes">Очистить пробы и метки</button>
                            </div>
                        </div>
                    </div>
                </div>`;
            document.body.appendChild(modal);

            document.getElementById('stapi-modal-close')?.addEventListener('click', closeModal);
            document.getElementById('stapi-btn-refresh')?.addEventListener('click', handleRefreshStatus);
            document.getElementById('stapi-btn-cors-test')?.addEventListener('click', handleCorsDiagnostic);
            document.getElementById('stapi-btn-stop-queue')?.addEventListener('click', () => { queueStopRequested = true; toast('Останавливаю после текущей модели...', 'info'); });
            document.getElementById('stapi-btn-collapse-all')?.addEventListener('click', () => { expandedProbeIds.clear(); renderForensicsTab(); });
            document.getElementById('stapi-btn-add-queue')?.addEventListener('click', () => {
                const inp = document.getElementById('stapi-inp-model');
                const m = String(inp?.value || '').trim();
                if (!m) { toast('Введите имя модели', 'warning'); return; }
                toggleQueueModel(m, true);
                inp.value = '';
            });
            document.getElementById('stapi-inp-catfilter')?.addEventListener('input', (ev) => { catalogFilter = String(ev.target.value || ''); renderForensicsTab(); });
            document.getElementById('stapi-chk-hidejunk')?.addEventListener('change', (ev) => { hideJunkCatalog = Boolean(ev.target.checked); renderForensicsTab(); });
            document.getElementById('stapi-chk-skiprecent')?.addEventListener('change', (ev) => { skipRecentInPresets = Boolean(ev.target.checked); });

            modal.addEventListener('click', async (ev) => {
                const tabBtn = ev.target.closest('[data-stapi-tab]');
                if (tabBtn) { switchTab(tabBtn.dataset.stapiTab); return; }

                const winBtn = ev.target.closest('[data-stapi-logwin]');
                if (winBtn) { logWindow = winBtn.dataset.stapiLogwin; renderStatusTab(); return; }

                const srcBtn = ev.target.closest('[data-stapi-chipsrc]');
                if (srcBtn) { chipSource = srcBtn.dataset.stapiChipsrc; renderForensicsTab(); return; }

                const pfBtn = ev.target.closest('[data-stapi-pfilter]');
                if (pfBtn) { probeFilter = pfBtn.dataset.stapiPfilter; renderForensicsTab(); return; }

                const prfFlt = ev.target.closest('[data-stapi-proffilter]');
                if (prfFlt) { profileFilter = prfFlt.dataset.stapiProffilter; renderProfilesTab(); return; }

                const togProbe = ev.target.closest('[data-stapi-toggle-probe]');
                if (togProbe) {
                    const id = togProbe.dataset.stapiToggleProbe;
                    if (expandedProbeIds.has(id)) expandedProbeIds.delete(id); else expandedProbeIds.add(id);
                    renderForensicsTab();
                    return;
                }

                const jumpBtn = ev.target.closest('[data-stapi-jump-model]');
                if (jumpBtn) {
                    const m = jumpBtn.dataset.stapiJumpModel;
                    switchTab('forensics');
                    const inp = document.getElementById('stapi-inp-model');
                    if (inp) inp.value = m;
                    return;
                }

                const qDelBtn = ev.target.closest('[data-stapi-qdel]');
                if (qDelBtn) { toggleQueueModel(qDelBtn.dataset.stapiQdel, false); return; }

                const qPresetBtn = ev.target.closest('[data-stapi-qpreset]');
                if (qPresetBtn) {
                    const p = qPresetBtn.dataset.stapiQpreset;
                    if (p === 'clear') probeQueue = [];
                    else {
                        const list = p === 'core' ? CORE_247_MODELS : (p === 'morning' ? MORNING_MODELS : WATCHDOG_MODELS);
                        let skipped = 0;
                        for (const m of list) {
                            if (probeQueue.includes(m)) continue;
                            if (skipRecentInPresets && getRecentTestInfo(m)?.isVeryRecent) { skipped++; continue; }
                            probeQueue.push(m);
                        }
                        if (skipped > 0) toast(`Пропущено недавно проверенных: ${skipped}`, 'info');
                    }
                    renderForensicsTab();
                    return;
                }

                const pickChip = ev.target.closest('[data-stapi-pick]');
                if (pickChip) {
                    const m = pickChip.dataset.stapiPick;
                    const inp = document.getElementById('stapi-inp-model');
                    if (inp) inp.value = m;
                    toggleQueueModel(m, true);
                    return;
                }

                const runBtn = ev.target.closest('[data-stapi-run]');
                if (runBtn) { await handleRunTargetOrQueue(runBtn.dataset.stapiRun); return; }

                const createBtn = ev.target.closest('[data-stapi-create-prof]');
                if (createBtn) {
                    try {
                        const res = await upsertNeconyanProfile(createBtn.dataset.stapiCreateProf);
                        if (res) { toast(`${res.updated ? 'Обновлён' : 'Создан'} профиль: ${res.name}`, 'success'); renderForensicsTab(); }
                    } catch (err) { toast(`Ошибка: ${err?.message || err}`, 'error'); }
                    return;
                }

                if (ev.target.closest('#stapi-btn-sync-white')) {
                    try { await syncMissingWhitelistProfiles(); } catch (err) { toast(`Ошибка: ${err?.message || err}`, 'error'); }
                    return;
                }
                if (ev.target.closest('#stapi-btn-fix-all')) {
                    try { await fixAllBrokenProfiles(); } catch (err) { toast(`Ошибка: ${err?.message || err}`, 'error'); }
                    return;
                }

                const fixProfBtn = ev.target.closest('[data-stapi-fix-prof]');
                if (fixProfBtn) {
                    const prof = getAllProfiles().find((p) => p.id === fixProfBtn.dataset.stapiFixProf);
                    if (prof) {
                        try { await upsertNeconyanProfile(prof.model, prof.name, true); toast(`Профиль «${prof.name}» починен!`, 'success'); renderProfilesTab(); }
                        catch (err) { toast(`Ошибка: ${err?.message || err}`, 'error'); }
                    }
                    return;
                }

                const setFbBtn = ev.target.closest('[data-stapi-set-fb]');
                if (setFbBtn) {
                    const name = setFbBtn.dataset.stapiSetFb;
                    const prof = getAllProfiles().find((p) => p.name === name);
                    if (prof && MODEL_ADVISORY[prof.model]?.tier && MODEL_ADVISORY[prof.model].tier !== '24/7') {
                        if (!window.confirm(`«${name}» (${prof.model}) — НЕ 24/7 модель (может выгореть в 402/429). Всё равно поставить в резерв?`)) return;
                    }
                    const s = getSettings(); s.guard.fallbackProfile = name; saveSettings();
                    toast(`Резервный профиль Fallback: ${name}`, 'success');
                    renderProfilesTab();
                    return;
                }

                const copyProfBtn = ev.target.closest('[data-stapi-copy-prof]');
                if (copyProfBtn) {
                    const prof = getAllProfiles().find((p) => p.id === copyProfBtn.dataset.stapiCopyProf);
                    if (prof) {
                        const ok = await copyTextSafely(JSON.stringify(prof, null, 2));
                        toast(ok ? `JSON «${prof.name}» скопирован` : 'Не удалось скопировать', ok ? 'success' : 'warning');
                    }
                    return;
                }

                const selBtn = ev.target.closest('[data-stapi-select-prof]');
                if (selBtn) {
                    const name = selBtn.dataset.stapiSelectProf;
                    const ctx = getCtx();
                    if (name && ctx?.executeSlashCommandsWithOptions) {
                        await ctx.executeSlashCommandsWithOptions(`/profile ${name}`);
                        toast(`Выбран профиль: ${name}`, 'success');
                        if (activeTab === 'profiles') renderProfilesTab();
                        if (activeTab === 'forensics') renderForensicsTab();
                    }
                    return;
                }

                const testBtn = ev.target.closest('[data-stapi-test-prof]');
                if (testBtn && !isBusy) {
                    setBusyUi(true, 'Тест профиля Neconyan...');
                    renderProfilesTab();
                    try {
                        const res = await runNativeProfileQuickTest(testBtn.dataset.stapiTestProf);
                        const ok = res.summary.diagnosis === 'OK' && res.summary.canary_ok && res.summary.math_ok;
                        toast(`${res.profile_name}: ${res.summary.diagnosis}`, ok ? 'success' : 'warning');
                        switchTab('forensics');
                    } catch (err) { toast(`Сбой: ${err?.message || err}`, 'error'); }
                    finally { setBusyUi(false); renderProfilesTab(); renderForensicsTab(); }
                }
            });

            document.getElementById('stapi-btn-save-guard')?.addEventListener('click', () => {
                const s = getSettings();
                s.guard = {
                    enabled: Boolean(document.getElementById('stapi-g-enabled')?.checked),
                    noImgMode: document.getElementById('stapi-g-noimg')?.value || 'strip',
                    contextMode: document.getElementById('stapi-g-ctx')?.value || 'warn',
                    blacklistMode: document.getElementById('stapi-g-bl')?.value || 'warn',
                    burnedPoolMode: document.getElementById('stapi-g-pool')?.value || 'warn',
                    fake200Catcher: Boolean(document.getElementById('stapi-g-fake200')?.checked),
                    autoFallback: Boolean(document.getElementById('stapi-g-autofb')?.checked),
                    fallbackProfile: document.getElementById('stapi-g-fallback')?.value || 'Normal',
                };
                saveSettings(); updateDrawerMini(); renderGuardTab(); toast('Настройки защиты сохранены', 'success');
            });

            document.getElementById('stapi-btn-clear-glog')?.addEventListener('click', () => { guardEvents = []; renderGuardTab(); toast('Журнал очищен', 'info'); });
            document.getElementById('stapi-btn-save-cfg')?.addEventListener('click', () => {
                const s = getSettings();
                s.gatewayUrl = normalizeGateway(document.getElementById('stapi-inp-gateway')?.value);
                s.corsMode = document.getElementById('stapi-sel-cors')?.value || 'auto';
                const maxB = Number(document.getElementById('stapi-inp-budget')?.value);
                if (Number.isFinite(maxB) && maxB >= 1) s.maxBudgetUsd = maxB;
                setApiKey(document.getElementById('stapi-inp-key')?.value || '', Boolean(document.getElementById('stapi-chk-remember')?.checked));
                saveSettings(); toast('Настройки сохранены', 'success');
            });
            document.getElementById('stapi-btn-clear-key')?.addEventListener('click', () => { setApiKey('', false); renderSettingsTab(); toast('Ключ очищен', 'info'); });
            document.getElementById('stapi-btn-clear-probes')?.addEventListener('click', () => {
                sessionProbes = []; sessionSpentUsd = 0; expandedProbeIds.clear();
                const s = getSettings(); s.lastProbeResult = null; s.testedModels = {}; saveSettings();
                renderForensicsTab(); updateDrawerMini(); toast('Пробы и метки сброшены', 'info');
            });
            document.getElementById('stapi-btn-copy-json')?.addEventListener('click', async () => {
                const ok = await copyTextSafely(JSON.stringify(buildExportPayload(), null, 2));
                toast(ok ? 'Очищенный JSON скопирован!' : 'Используйте «Скачать JSON»', ok ? 'success' : 'warning');
            });
            document.getElementById('stapi-btn-dl-json')?.addEventListener('click', () => {
                const blob = new Blob([JSON.stringify(buildExportPayload(), null, 2)], { type: 'application/json;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a'); a.href = url;
                a.download = `stapi_sentinel_${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`;
                document.body.appendChild(a); a.click(); document.body.removeChild(a);
                setTimeout(() => URL.revokeObjectURL(url), 1000);
                toast('JSON сохранён', 'success');
            });
        }
        updateDrawerMini();
    }

    function registerHooksAndCommands() {
        const ctx = getCtx();
        if (!ctx) return;
        if (ctx.eventSource && ctx.eventTypes) {
            if (ctx.eventTypes.CHAT_COMPLETION_PROMPT_READY) ctx.eventSource.on(ctx.eventTypes.CHAT_COMPLETION_PROMPT_READY, handlePromptReady);
            if (ctx.eventTypes.MESSAGE_RECEIVED) ctx.eventSource.on(ctx.eventTypes.MESSAGE_RECEIVED, handleMessageReceived);
        }
        if (ctx.SlashCommandParser?.addCommandObject && ctx.SlashCommand?.fromProps) {
            const addCmd = (name, callback, helpString) => {
                try { ctx.SlashCommandParser.addCommandObject(ctx.SlashCommand.fromProps({ name, callback, helpString })); } catch (_) { /* ignore */ }
            };
            addCmd('stapi', () => { openModal('status'); return ''; }, 'Открыть панель ST-API Sentinel.');
            addCmd('stapi-guard', () => { openModal('guard'); return ''; }, 'Открыть вкладку защиты.');
            addCmd('stapi-status', async () => { openModal('status'); await handleRefreshStatus(); return ''; }, 'Снять срез статуса ST-API ($0.00).');
            addCmd('stapi-e1', async (_a, m) => { openModal('forensics'); if (String(m || '').trim()) await handleRunTargetOrQueue('e1', String(m).trim()); return ''; }, 'Full E1 Passport для модели.');
            addCmd('stapi-vision', async (_a, m) => { openModal('forensics'); if (String(m || '').trim()) await handleRunTargetOrQueue('vision', String(m).trim()); return ''; }, 'Vision E3 + Tools для модели.');
        }
    }

    function init() {
        if (initialized || !getCtx()) return;
        initialized = true;
        getSettings(); loadApiKey(); mountUI(); registerHooksAndCommands();
        console.log(`[ST-API Sentinel] v${VERSION} loaded.`);
    }

    const boot = () => {
        const ctx = getCtx();
        if (ctx?.eventSource && ctx?.eventTypes?.APP_READY) ctx.eventSource.on(ctx.eventTypes.APP_READY, init);
        if (document.getElementById('extensions_settings2') || document.getElementById('extensions_settings')) init();
        else setTimeout(init, 2000);
    };

    if (window.jQuery) window.jQuery(boot);
    else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
})();
