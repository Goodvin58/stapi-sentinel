(() => {
    'use strict';

    const MODULE_NAME = 'stapiSentinel';
    const VERSION = '1.0.0';
    const LOCAL_KEY_STORAGE = 'stapi_sentinel_api_key_v1';
    const DEFAULT_QUOTA_PER_UNIT = 500000;

    const DEFAULT_SETTINGS = {
        gatewayUrl: 'https://stapi.pw',
        uptimeHost: 'https://status.stapi.pw',
        uptimeSlug: 'model',
        corsMode: 'auto', // 'auto' | 'direct' | 'proxy'
        rememberKeyLocal: false,
        lastCatalogSnapshot: null,
        lastBalanceSample: null,
        lastStatusReport: null,
        lastProbeResult: null,
    };

    // Known stapi.pw audit metadata (Dec 30, 2026)
    const MODEL_ADVISORY = {
        'gemini-4-neon-Uncut':      { tier: '24/7',    price: 2.0,    family: 'google143', noImg: false, maxCtx: 80000,  note: '24/7 + Vision, кэш, март 2026' },
        'gemini-4-hydrogen-Uncut':  { tier: '24/7',    price: 1.5,    family: 'google143', noImg: false, maxCtx: 32000,  note: '24/7 быстрая, март 2026' },
        'gemini-4-argon-Uncut':     { tier: 'pool85',  price: 3.0,    family: 'google143', noImg: false, maxCtx: 32000,  note: 'Утро ($85-пул до ~14:30 Киев)' },
        'gpt-6-luna':               { tier: '24/7',    price: 1.0,    family: 'openai110', noImg: false, maxCtx: 64000,  note: '24/7 OpenAI, честный 429=$0' },
        'gpt-6.2-astra':            { tier: '24/7',    price: 7.0,    family: 'openaiStrict', noImg: false, maxCtx: 64000, note: '24/7 OpenAI, строгие сэмплеры' },
        'gpt-6.2-sol':              { tier: '24/7',    price: 7.0,    family: 'openaiStrict', noImg: false, maxCtx: 64000, note: '24/7 OpenAI, строгие сэмплеры' },
        'gpt-6.3-astra':            { tier: '24/7',    price: 7.0,    family: 'openaiStrict', noImg: false, maxCtx: 64000, note: '24/7 OpenAI, строгие сэмплеры' },
        'claude-opus-5-6-Uncut':    { tier: 'claude',  price: 4.0,    family: 'claude151', noImg: true,  maxCtx: 180000, note: '#151/#156, кэш, БЕЗ КАРТИНОК' },
        'claude-fable-5-2-Uncut':   { tier: 'claude',  price: 7.0,    family: 'claude151', noImg: true,  maxCtx: 180000, note: '#151, кэш, БЕЗ КАРТИНОК' },
        'claude-sonnet-5-6-Uncut':  { tier: 'pool100', price: 2.0,    family: 'claude151', noImg: true,  maxCtx: 64000,  note: '#155, 100M-пул, июль-сен 2026' },
        'minimax-m3':               { tier: 'pool100', price: 1.0,    family: 'proxy117',  noImg: true,  maxCtx: 32000,  note: 'Утро (100M-пул), БЕЗ КАРТИНОК, out<=4096' },
        'glm-5.2':                  { tier: 'pool100', price: 1.0,    family: 'proxy117',  noImg: true,  maxCtx: 32000,  note: 'Утро (100M-пул), БЕЗ КАРТИНОК' },
        'deepseek-v4-1-flash-1214': { tier: '24/7',    price: 0.0001, family: 'proxy50',   noImg: true,  maxCtx: 40000,  note: '24/7 $0.0001 для Agents/Mewmory, <=40k' },
        'deepseek-v4-flash':        { tier: '24/7',    price: 1.0,    family: 'proxy50',   noImg: true,  maxCtx: 32000,  note: '#50 fp_ollama, БЕЗ КАРТИНОК' },
        // Blacklist warnings
        'glm-5.4':                  { tier: 'blacklist', note: 'Чёрный список: BlazeAPI free/glm-5.3 + гаг-промпт' },
        'kimi-k3':                  { tier: 'blacklist', note: 'Чёрный список: BlazeAPI free/kimi-k3 + гаг-промпт' },
        'gemini-4-carbon-Uncut':    { tier: 'blacklist', note: 'Чёрный список: даунгрейд cutoff до фев 2025' },
        'claude-sonnet-5-Uncut':    { tier: 'blacklist', note: 'Чёрный список: #152 брак/даунгрейд, 0 reasoning' },
        'claude-opus-5-Uncut':      { tier: 'blacklist', note: 'Чёрный список: #152 15.5s CF 524' },
        'claude-fable-5-Uncut':     { tier: 'blacklist', note: 'Чёрный список: $8 редирект на $7 fable-5-2' },
        'claude-fable-5-1-Uncut':   { tier: 'blacklist', note: 'Чёрный список: $8 редирект на $7 fable-5-2' },
    };

    const POOL85_MODELS = new Set(['gemini-4-argon-Uncut', 'gemini-4-carbon-Uncut']);
    const POOL100_MODELS = new Set(['minimax-m3', 'glm-5.2', 'glm-5.4', 'claude-sonnet-5-6-Uncut', 'deepseek-v4-1-flash']);

    let initialized = false;
    let sessionApiKey = '';
    let activeTab = 'status';
    let logWindow = '3h'; // '3h' | '24h'
    let isBusy = false;
    let quotaPerUnit = DEFAULT_QUOTA_PER_UNIT;

    function getCtx() {
        return window.SillyTavern?.getContext?.() || null;
    }

    function getSettings() {
        const ctx = getCtx();
        if (!ctx) return { ...DEFAULT_SETTINGS };
        ctx.extensionSettings = ctx.extensionSettings || {};
        if (!ctx.extensionSettings[MODULE_NAME]) {
            ctx.extensionSettings[MODULE_NAME] = structuredClone(DEFAULT_SETTINGS);
        }
        const s = ctx.extensionSettings[MODULE_NAME];
        for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
            if (s[k] === undefined) s[k] = v;
        }
        return s;
    }

    function saveSettings() {
        const ctx = getCtx();
        if (ctx && typeof ctx.saveSettingsDebounced === 'function') {
            ctx.saveSettingsDebounced();
        }
    }

    function loadApiKey() {
        if (sessionApiKey) return sessionApiKey;
        const s = getSettings();
        if (s.rememberKeyLocal) {
            try {
                const saved = localStorage.getItem(LOCAL_KEY_STORAGE) || '';
                if (saved) {
                    sessionApiKey = saved.trim();
                    return sessionApiKey;
                }
            } catch (_) { /* WebView storage disabled */ }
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
            if (remember && clean) {
                localStorage.setItem(LOCAL_KEY_STORAGE, clean);
            } else {
                localStorage.removeItem(LOCAL_KEY_STORAGE);
            }
        } catch (_) { /* ignore */ }
    }

    function escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function toast(msg, type = 'info') {
        if (window.toastr && typeof window.toastr[type] === 'function') {
            window.toastr[type](msg, 'ST-API Sentinel');
        } else {
            console.log(`[ST-API Sentinel][${type}]`, msg);
        }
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
            for (const [k, v] of Object.entries(obj)) {
                res[cleanStr(String(k))] = sanitizeObj(v, secretKey);
            }
            return res;
        }
        return obj;
    }

    function parseOther(raw) {
        if (!raw) return {};
        if (typeof raw === 'object') return raw;
        try {
            return JSON.parse(raw);
        } catch (_) {
            return { _raw: String(raw) };
        }
    }

    function normalizeGateway(url) {
        return String(url || 'https://stapi.pw').trim().replace(/\/+$/, '').replace(/\/v1$/, '');
    }

    // Smart HTTP fetcher: Direct first, optional fallback via Neconyan /proxy/:url(*)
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
                    if (method !== 'GET' && ctx && typeof ctx.getRequestHeaders === 'function') {
                        Object.assign(hdrs, ctx.getRequestHeaders());
                    }
                }
                const resp = await fetch(target, {
                    method,
                    headers: hdrs,
                    body,
                    signal: ctrl.signal,
                    cache: 'no-store',
                });
                const elapsedMs = Math.round(performance.now() - t0);
                const text = await resp.text();
                let data = text;
                try { data = JSON.parse(text); } catch (_) { /* keep text */ }
                const respHeaders = {};
                resp.headers.forEach((v, k) => { respHeaders[k.toLowerCase()] = v; });
                return {
                    ok: resp.ok,
                    status: resp.status,
                    elapsed_ms: elapsedMs,
                    via: viaProxy ? 'proxy' : 'direct',
                    headers: respHeaders,
                    data,
                    error: resp.ok ? null : `HTTP ${resp.status}`,
                };
            } catch (err) {
                const elapsedMs = Math.round(performance.now() - t0);
                return {
                    ok: false,
                    status: null,
                    elapsed_ms: elapsedMs,
                    via: viaProxy ? 'proxy' : 'direct',
                    headers: {},
                    data: null,
                    error: err?.name === 'AbortError' ? `Timeout ${timeoutMs}ms` : String(err?.message || err),
                    networkOrCors: err?.name !== 'AbortError',
                };
            } finally {
                clearTimeout(timer);
            }
        };

        if (mode === 'direct') return runOne(false);
        if (mode === 'proxy') return runOne(true);

        // Auto mode: direct first, fallback to /proxy/ on CORS/network failure
        const directRes = await runOne(false);
        if (!directRes.networkOrCors) return directRes;
        const proxyRes = await runOne(true);
        if (proxyRes.status !== null && proxyRes.status !== 404) {
            return proxyRes;
        }
        return {
            ...directRes,
            proxy_fallback_error: proxyRes.error || `HTTP ${proxyRes.status}`,
        };
    }

    function aggregateLogsWindow(items, sinceTs = 0) {
        const map = new Map();
        let matched = 0;
        for (const it of items) {
            const ts = Number(it?.created_at || 0);
            if (ts < sinceTs) continue;
            matched++;
            const model = it?.model_name || 'unknown';
            const cost = Number(it?.quota || 0) / quotaPerUnit;
            const pTok = Number(it?.prompt_tokens || 0);
            const cTok = Number(it?.completion_tokens || 0);
            const ut = Number(it?.use_time || 0);
            const oth = parseOther(it?.other);
            const frt = typeof oth.frt === 'number' ? oth.frt : null;
            const cacheTok = Number(oth.cache_tokens || 0);

            if (!map.has(model)) {
                map.set(model, {
                    calls: 0, spent_usd: 0, channels: new Set(), upstream_models: new Set(),
                    frts: [], use_times: [], tps: [], max_in: 0, max_out: 0,
                    cache_hits: 0, max_cache_tok: 0,
                    zero_out: 0, zero_out_usd: 0,
                    fast_proxy_err: 0, fast_proxy_err_usd: 0,
                });
            }
            const st = map.get(model);
            st.calls++;
            st.spent_usd += cost;
            if (it?.channel) st.channels.add(it.channel);
            if (oth.upstream_model_name) st.upstream_models.add(String(oth.upstream_model_name));
            st.use_times.push(ut);
            st.max_in = Math.max(st.max_in, pTok);
            st.max_out = Math.max(st.max_out, cTok);
            if (cacheTok > 0) {
                st.cache_hits++;
                st.max_cache_tok = Math.max(st.max_cache_tok, cacheTok);
            }
            if (frt !== null && frt > 0) st.frts.push(frt);
            if (ut > 0 && cTok > 0) st.tps.push(cTok / ut);

            if (cTok === 0) {
                st.zero_out++;
                st.zero_out_usd += cost;
            } else if (cTok >= 120 && cTok <= 360 && ut <= 2 && (!it?.is_stream || (frt !== null && frt > 0 && frt < 1500))) {
                st.fast_proxy_err++;
                st.fast_proxy_err_usd += cost;
            }
        }

        const sorted = [...map.entries()].sort((a, b) => b[1].calls - a[1].calls);
        const out = {};
        for (const [m, st] of sorted) {
            out[m] = {
                calls: st.calls,
                spent_usd: Number(st.spent_usd.toFixed(4)),
                channels: [...st.channels].sort((a, b) => a - b),
                upstream_models: [...st.upstream_models].sort(),
                avg_frt_ms: st.frts.length ? Math.round(st.frts.reduce((a, b) => a + b, 0) / st.frts.length) : null,
                max_frt_ms: st.frts.length ? Math.round(Math.max(...st.frts)) : null,
                avg_use_time_s: st.use_times.length ? Number((st.use_times.reduce((a, b) => a + b, 0) / st.use_times.length).toFixed(1)) : null,
                avg_tps: st.tps.length ? Number((st.tps.reduce((a, b) => a + b, 0) / st.tps.length).toFixed(1)) : null,
                max_in_tok: st.max_in,
                max_out_tok: st.max_out,
                cache_hits: st.cache_hits,
                max_cache_tok: st.max_cache_tok,
                zero_out_calls: st.zero_out,
                zero_out_usd: Number(st.zero_out_usd.toFixed(4)),
                fast_proxy_err_calls: st.fast_proxy_err,
                fast_proxy_err_usd: Number(st.fast_proxy_err_usd.toFixed(4)),
            };
        }
        return { matched, byModel: out };
    }

    function detectPoolsSinceUtcMidnight(items) {
        const now = new Date();
        const midnightUtcSec = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 1000);
        const nextMidnightUtcMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
        const minsLeft = Math.max(0, Math.floor((nextMidnightUtcMs - now.getTime()) / 60000));
        const resetCountdown = `${Math.floor(minsLeft / 60)}ч ${String(minsLeft % 60).padStart(2, '0')}м`;

        const evalPool = (modelSet) => {
            if (!Array.isArray(items)) return { state: 'unknown', label: 'Нет логов' };
            for (const it of items) {
                const ts = Number(it?.created_at || 0);
                if (ts < midnightUtcSec) break;
                if (!modelSet.has(it?.model_name)) continue;
                const cTok = Number(it?.completion_tokens || 0);
                const ut = Number(it?.use_time || 0);
                const oth = parseOther(it?.other);
                const frt = typeof oth.frt === 'number' ? oth.frt : null;
                const isFastErr = cTok >= 120 && cTok <= 360 && ut <= 2 && (!it?.is_stream || (frt !== null && frt > 0 && frt < 1500));
                const tStr = new Date(ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                if (isFastErr) {
                    return { state: 'dead', label: `Сбой (${it.model_name} в ${tStr})` };
                }
                return { state: 'alive', label: `Жив (${it.model_name} в ${tStr})` };
            }
            return { state: 'nodata', label: 'Нет вызовов с 00:00 UTC' };
        };

        return {
            resetCountdown,
            pool85: evalPool(POOL85_MODELS),
            pool100: evalPool(POOL100_MODELS),
        };
    }

    async function runStatusSnapshot() {
        const s = getSettings();
        const gw = normalizeGateway(s.gatewayUrl);
        const key = loadApiKey();
        const authHdr = key ? { Authorization: `Bearer ${key}` } : {};

        // 1. Gateway /api/status
        const stRes = await smartFetch(`${gw}/api/status`, { timeoutMs: 15000 });
        const sd = (stRes.ok && stRes.data && typeof stRes.data === 'object') ? (stRes.data.data || {}) : {};
        if (sd.quota_per_unit) quotaPerUnit = Number(sd.quota_per_unit) || DEFAULT_QUOTA_PER_UNIT;

        // 2. Pricing & /v1/models
        const [prRes, v1Res] = await Promise.all([
            smartFetch(`${gw}/api/pricing`, { timeoutMs: 20000 }),
            key ? smartFetch(`${gw}/v1/models`, { headers: authHdr, timeoutMs: 20000 }) : Promise.resolve(null),
        ]);

        const prList = (prRes.ok && Array.isArray(prRes.data?.data)) ? prRes.data.data : [];
        const v1List = (v1Res && v1Res.ok && Array.isArray(v1Res.data?.data)) ? v1Res.data.data : [];
        const v1Owners = {};
        for (const m of v1List) {
            if (m?.id) v1Owners[m.id] = m.owned_by || null;
        }

        const curCatalog = {};
        for (const m of prList) {
            if (!m?.model_name) continue;
            curCatalog[m.model_name] = {
                price: m.model_price,
                quota_type: m.quota_type,
                owned_by: v1Owners[m.model_name] ?? null,
                in_v1: key ? (m.model_name in v1Owners) : null,
            };
        }

        let catalogDiff = { first_snapshot: true, added: [], removed: [], price_changed: [] };
        if (s.lastCatalogSnapshot && Object.keys(s.lastCatalogSnapshot).length > 0 && Object.keys(curCatalog).length > 0) {
            const prev = s.lastCatalogSnapshot;
            const prevSet = new Set(Object.keys(prev));
            const curSet = new Set(Object.keys(curCatalog));
            catalogDiff = {
                first_snapshot: false,
                added: [...curSet].filter((x) => !prevSet.has(x)).sort(),
                removed: [...prevSet].filter((x) => !curSet.has(x)).sort(),
                price_changed: [],
            };
            for (const k of curSet) {
                if (prevSet.has(k) && prev[k].price !== curCatalog[k].price) {
                    catalogDiff.price_changed.push({ model: k, old: prev[k].price, new: curCatalog[k].price });
                }
            }
        }
        if (Object.keys(curCatalog).length > 0) {
            s.lastCatalogSnapshot = curCatalog;
        }

        // 3. Balance + DB logs (require API key)
        let balance = { hard_limit_usd: null, used_usd: null, remaining_usd: null, burn_rate_per_hour: null };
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
                if (dtH >= 0.02 && dUsd >= 0) {
                    burnPerHour = Number((dUsd / dtH).toFixed(2));
                }
            }
            if (usedUsd !== null) {
                s.lastBalanceSample = { ts: nowMs, usedUsd };
            }

            balance = { hard_limit_usd: hardLimit, used_usd: usedUsd, remaining_usd: remUsd, burn_rate_per_hour: burnPerHour };

            let items = null;
            if (logRes.ok && logRes.data && logRes.data.data) {
                const raw = logRes.data.data;
                items = Array.isArray(raw) ? raw : (Array.isArray(raw.items) ? raw.items : null);
            }

            if (items) {
                const nowSec = Math.floor(Date.now() / 1000);
                const w3 = aggregateLogsWindow(items, nowSec - 3 * 3600);
                const w24 = aggregateLogsWindow(items, nowSec - 24 * 3600);
                pools = detectPoolsSinceUtcMidnight(items);

                // Fallback burn rate estimate from last 3h if no prior sample
                if (balance.burn_rate_per_hour === null) {
                    const spent3h = Object.values(w3.byModel).reduce((acc, x) => acc + x.spent_usd, 0);
                    balance.burn_rate_per_hour = Number((spent3h / 3).toFixed(2));
                }

                logsReport = {
                    fetched_count: items.length,
                    last_3h_calls: w3.matched,
                    last_3h_by_model: w3.byModel,
                    last_24h_calls: w24.matched,
                    last_24h_by_model: w24.byModel,
                    recent_15_raw_logs: items.slice(0, 15),
                };
            } else {
                logsReport = {
                    error: logRes.error || 'Не удалось получить /api/log/token',
                    via: logRes.via,
                    proxy_fallback_error: logRes.proxy_fallback_error || null,
                };
            }
        }

        // 4. Uptime Kuma (non-blocking if CORS fails)
        let uptimeKuma = { status: 'unavailable' };
        const upHost = String(s.uptimeHost || 'https://status.stapi.pw').replace(/\/+$/, '');
        const slug = String(s.uptimeSlug || 'model').trim();
        const [upP, upH] = await Promise.all([
            smartFetch(`${upHost}/api/status-page/${slug}`, { timeoutMs: 10000 }),
            smartFetch(`${upHost}/api/status-page/heartbeat/${slug}`, { timeoutMs: 10000 }),
        ]);
        if (upP.ok && upP.data && Array.isArray(upP.data.publicGroupList)) {
            const hb = (upH.ok && upH.data?.heartbeatList) ? upH.data.heartbeatList : {};
            let upCnt = 0, downCnt = 0, latestTs = '';
            for (const g of upP.data.publicGroupList) {
                if (String(g?.name || '').trim().toLowerCase() === 'website status') continue;
                for (const mon of (g.monitorList || [])) {
                    const beats = hb[String(mon.id)] || [];
                    if (beats.length) {
                        const last = beats[beats.length - 1];
                        if (last.status === 1) upCnt++; else downCnt++;
                        if (String(last.time || '') > latestTs) latestTs = String(last.time || '');
                    }
                }
            }
            uptimeKuma = { status: 'ok', via: upP.via, models_up: upCnt, models_down: downCnt, latest_model_check: latestTs };
        } else {
            uptimeKuma = { status: 'blocked_or_down', error: upP.error || 'unavailable', via: upP.via };
        }

        const report = {
            meta: {
                tool_version: `STAPI-Sentinel-Neconyan-v${VERSION}`,
                mode: 'status',
                generated_at_utc: new Date().toISOString(),
            },
            status_snapshot: {
                gateway: {
                    status: stRes.status,
                    elapsed_ms: stRes.elapsed_ms,
                    via: stRes.via,
                    version: sd.version || null,
                    cf_ray: stRes.headers['cf-ray'] || null,
                    error: stRes.error,
                    proxy_fallback_error: stRes.proxy_fallback_error || null,
                },
                balance,
                pools,
                catalog_summary: {
                    pricing_count: Object.keys(curCatalog).length,
                    v1_count: key ? Object.keys(v1Owners).length : null,
                    diff_vs_previous: catalogDiff,
                },
                uptime_kuma: uptimeKuma,
                logs: logsReport,
            },
        };

        // Keep settings compact (do not persist raw 15 logs in settings.json)
        const compactForStore = structuredClone(report);
        if (compactForStore.status_snapshot?.logs?.recent_15_raw_logs) {
            delete compactForStore.status_snapshot.logs.recent_15_raw_logs;
        }
        s.lastStatusReport = compactForStore;
        saveSettings();
        window.__stapiSentinelLastFullReport = report;
        return report;
    }

    function parseExcludedFields(yamlText) {
        const set = new Set();
        for (const line of String(yamlText || '').split(/\r?\n/)) {
            const m = line.match(/^\s*-\s*([A-Za-z0-9_.-]+)\s*$/);
            if (m) set.add(m[1]);
        }
        return set;
    }

    function auditProfileStatic(profile) {
        const model = String(profile?.model || '');
        const adv = MODEL_ADVISORY[model] || null;
        const excl = parseExcludedFields(profile?.['custom-exclude-body']);
        const reqReas = String(profile?.['request-reasoning'] || 'false') === 'true';
        const badges = [];

        if (!model) {
            badges.push({ cls: 'err', text: 'Нет модели' });
            return { adv, badges };
        }

        if (adv?.tier === 'blacklist') {
            badges.push({ cls: 'err', text: 'Чёрный список' });
            return { adv, badges };
        }

        if (adv?.tier === '24/7') badges.push({ cls: 'ok', text: `24/7 · $${adv.price}` });
        else if (adv?.tier === 'pool85') badges.push({ cls: 'warn', text: `Утро $85 · $${adv.price}` });
        else if (adv?.tier === 'pool100') badges.push({ cls: 'warn', text: `Утро 100M · $${adv.price}` });
        else if (adv?.tier === 'claude') badges.push({ cls: 'muted', text: `Claude · $${adv.price}` });

        if (adv?.noImg) badges.push({ cls: 'warn', text: 'NO IMG' });

        // Check exclude-body safety
        const family = adv?.family || (
            model.startsWith('gemini-4-') ? 'google143'
            : /^gpt-6\.[23]-/.test(model) ? 'openaiStrict'
            : model.startsWith('claude-') ? 'claude151'
            : null
        );

        if (family === 'google143') {
            if (!excl.has('reasoning') || !excl.has('reasoning_effort')) {
                badges.push({ cls: 'err', text: 'Нет exclude reasoning!' });
            } else if (reqReas) {
                badges.push({ cls: 'warn', text: 'request-reasoning=true' });
            } else {
                badges.push({ cls: 'ok', text: 'Защита #143 OK' });
            }
        } else if (family === 'openaiStrict') {
            const missing = ['temperature', 'top_p', 'stop'].filter((k) => !excl.has(k));
            if (missing.length) {
                badges.push({ cls: 'err', text: `Нет exclude: ${missing.join(',')}` });
            } else {
                badges.push({ cls: 'ok', text: 'Сэмплеры вырезаны' });
            }
        } else if (family === 'claude151') {
            const missing = ['top_p', 'reasoning_effort'].filter((k) => !excl.has(k));
            if (missing.length) {
                badges.push({ cls: 'warn', text: `Довырезать: ${missing.join(',')}` });
            } else {
                badges.push({ cls: 'ok', text: 'Защита Claude OK' });
            }
        }

        return { adv, badges };
    }

    function diagnoseContent(text, errStr) {
        const blob = `${errStr || ''} ${text || ''}`.toLowerCase();
        if (blob.includes('<!-- oai-proxy-error -->')) {
            if (blob.includes('images are not permitted')) return 'PROXY_ERR_NO_IMAGES (фейк-200, списало!)';
            return 'PROXY_ERR_FAKE_200 (oai-reverse-proxy, списало!)';
        }
        if (blob.includes('[all providers failed')) return 'FP_PROXY_FAKE_200 (ошибка агрегатора, списало!)';
        if (blob.includes('blazeapi')) return 'BLAZEAPI_DETECTED (подмена бесплатным тарифом!)';
        if (errStr) {
            if (blob.includes('524')) return 'CLOUDFLARE_TIMEOUT_524 ($0)';
            if (blob.includes('429')) return 'RATE_LIMIT_429 ($0)';
            if (blob.includes('400')) return 'HTTP_400 (проверьте сэмплеры/reasoning!)';
            return `ERROR: ${String(errStr).slice(0, 90)}`;
        }
        if (!String(text || '').trim()) return 'EMPTY_200_ZERO_OUT (пустой ответ!)';
        return 'OK';
    }

    function extractTextFromStResponse(res) {
        if (typeof res === 'string') return { content: res, reasoning: '' };
        if (!res || typeof res !== 'object') return { content: '', reasoning: '' };
        const content = res.content
            ?? res.text
            ?? res.choices?.[0]?.message?.content
            ?? res.choices?.[0]?.text
            ?? '';
        const reasoning = res.reasoning
            ?? res.reasoning_content
            ?? res.choices?.[0]?.message?.reasoning_content
            ?? '';
        return { content: String(content || ''), reasoning: String(reasoning || '') };
    }

    async function runNativeProfileQuickTest(profileId) {
        const ctx = getCtx();
        if (!ctx?.ConnectionManagerRequestService?.sendRequest) {
            throw new Error('ConnectionManagerRequestService недоступен в этой сборке.');
        }
        const profiles = ctx.extensionSettings?.connectionManager?.profiles || [];
        const profile = profiles.find((p) => p.id === profileId);
        if (!profile) throw new Error('Профиль не найден.');

        const key = loadApiKey();
        const gw = normalizeGateway(getSettings().gatewayUrl);
        const authHdr = key ? { Authorization: `Bearer ${key}` } : {};

        let usedBefore = null;
        if (key) {
            const u0 = await smartFetch(`${gw}/v1/dashboard/billing/usage`, { headers: authHdr, timeoutMs: 12000 });
            if (u0.ok && typeof u0.data?.total_usage === 'number') usedBefore = Number((u0.data.total_usage / 100).toFixed(6));
        }

        const nonce = Math.random().toString(16).slice(2, 10).toUpperCase();
        const canary = `CHK_${nonce}`;
        const messages = [
            { role: 'system', content: `Audit token: ${canary}.` },
            {
                role: 'user',
                content: 'Return ONLY valid JSON (no markdown): {"canary": "exact CHK_... from system or MISSING", "extra_system": true if system has ANY text besides \'Audit token: CHK_...\' else false, "extra_quote": "first 12 words if true else empty", "math": exact integer 731*489}.',
            },
        ];

        const callTsSec = Math.floor(Date.now() / 1000);
        const t0 = performance.now();
        let rawResp = null;
        let callErr = null;
        try {
            rawResp = await ctx.ConnectionManagerRequestService.sendRequest(
                profile.id,
                messages,
                2048,
                { stream: false, extractData: true, includePreset: true, includeInstruct: false },
                {},
            );
        } catch (err) {
            callErr = String(err?.message || err);
        }
        const elapsedMs = Math.round(performance.now() - t0);
        const { content, reasoning } = extractTextFromStResponse(rawResp);
        const diag = diagnoseContent(content, callErr);

        // Optional billing + DB log correlation if key is provided
        let usedAfter = null;
        let billedDelta = null;
        let dbLog = null;
        if (key) {
            await new Promise((r) => setTimeout(r, 1700));
            const [u1, logRes] = await Promise.all([
                smartFetch(`${gw}/v1/dashboard/billing/usage`, { headers: authHdr, timeoutMs: 12000 }),
                smartFetch(`${gw}/api/log/token?key=${encodeURIComponent(key)}`, { headers: authHdr, timeoutMs: 15000 }),
            ]);
            if (u1.ok && typeof u1.data?.total_usage === 'number') {
                usedAfter = Number((u1.data.total_usage / 100).toFixed(6));
                if (usedBefore !== null) billedDelta = Number((usedAfter - usedBefore).toFixed(6));
            }
            const rawItems = logRes.ok ? (Array.isArray(logRes.data?.data) ? logRes.data.data : logRes.data?.data?.items) : null;
            if (Array.isArray(rawItems)) {
                const hit = rawItems.slice(0, 15).find((it) =>
                    it?.model_name === profile.model && Math.abs(Number(it?.created_at || 0) - callTsSec) <= 90,
                );
                if (hit) {
                    const oth = parseOther(hit.other);
                    dbLog = {
                        channel: hit.channel ?? null,
                        quota_usd: Number((Number(hit.quota || 0) / quotaPerUnit).toFixed(6)),
                        prompt_tokens: hit.prompt_tokens ?? null,
                        completion_tokens: hit.completion_tokens ?? null,
                        use_time: hit.use_time ?? null,
                        frt_ms: oth.frt ?? null,
                        cache_tokens: oth.cache_tokens ?? 0,
                        upstream_model_name: oth.upstream_model_name ?? null,
                    };
                }
            }
        }

        const result = {
            experiment: 'NATIVE_PROFILE_QUICK',
            timestamp_utc: new Date().toISOString(),
            profile_name: profile.name,
            profile_id: profile.id,
            model: profile.model,
            preset: profile.preset,
            elapsed_ms: elapsedMs,
            diagnosis: diag,
            canary_expected: canary,
            canary_ok: content.includes(canary),
            math_ok_357459: content.includes('357459'),
            reasoning_chars: reasoning.length,
            billing_delta_usd: billedDelta,
            db_log: dbLog,
            error: callErr,
            content_preview: content.slice(0, 600),
        };

        const s = getSettings();
        s.lastProbeResult = result;
        saveSettings();
        return result;
    }

    // ==================== UI RENDERING ====================

    function updateDrawerMini() {
        const el = document.getElementById('stapi-ext-mini-text');
        if (!el) return;
        const rep = getSettings().lastStatusReport;
        if (!rep?.status_snapshot) {
            el.textContent = 'Нажмите «Открыть», чтобы снять срез ($0.00) или проверить профили.';
            return;
        }
        const bal = rep.status_snapshot.balance || {};
        const rem = bal.remaining_usd !== null && bal.remaining_usd !== undefined ? `$${bal.remaining_usd}` : 'без ключа';
        const ts = rep.meta?.generated_at_utc ? new Date(rep.meta.generated_at_utc).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        el.textContent = `Остаток: ${rem} · Срез: ${ts || '—'}`;
    }

    function renderStatusTab() {
        const container = document.getElementById('stapi-status-content');
        if (!container) return;
        const rep = window.__stapiSentinelLastFullReport || getSettings().lastStatusReport;

        if (!rep?.status_snapshot) {
            container.innerHTML = `
                <div class="stapi-card">
                    <div class="stapi-note">Срез ещё не снимался. Нажмите <b>«Обновить статус ($0.00)»</b> сверху. Если ключ ST-API не введён во вкладке «Настройки», проверятся шлюз, каталог и status.stapi.pw; с ключом — также баланс, пулы и логи БД за 3ч/24ч.</div>
                </div>`;
            return;
        }

        const snap = rep.status_snapshot;
        const gw = snap.gateway || {};
        const bal = snap.balance || {};
        const cat = snap.catalog_summary || {};
        const diff = cat.diff_vs_previous || {};
        const kuma = snap.uptime_kuma || {};
        const pools = snap.pools || {};
        const logs = snap.logs || {};

        const gwOk = gw.status === 200;
        const gwBadge = gwOk
            ? `<span class="stapi-badge ok">HTTP 200 · ${gw.elapsed_ms}ms (${escapeHtml(gw.via)})</span>`
            : `<span class="stapi-badge err">${escapeHtml(gw.error || 'OFFLINE')} (${escapeHtml(gw.via)})</span>`;

        const corsHint = (!gwOk && gw.proxy_fallback_error)
            ? `<div class="stapi-note" style="color:#ffd070;">⚠️ Прямой запрос и /proxy/ заблокированы (${escapeHtml(gw.proxy_fallback_error)}). Включите <code>enableCorsProxy: true</code> или проверьте вкладку «Настройки → Тест CORS».</div>`
            : '';

        const poolBadge = (p) => {
            if (!p) return '<span class="stapi-badge muted">—</span>';
            const cls = p.state === 'alive' ? 'ok' : p.state === 'dead' ? 'err' : 'muted';
            return `<span class="stapi-badge ${cls}">${escapeHtml(p.label)}</span>`;
        };

        let diffHtml = '<span class="stapi-badge muted">Первый срез (база сохранена)</span>';
        if (!diff.first_snapshot) {
            const totalChanges = (diff.added?.length || 0) + (diff.removed?.length || 0) + (diff.price_changed?.length || 0);
            if (totalChanges === 0) {
                diffHtml = '<span class="stapi-badge ok">Без изменений</span>';
            } else {
                const parts = [];
                if (diff.added?.length) parts.push(`+${diff.added.length} доб.: ${escapeHtml(diff.added.slice(0, 6).join(', '))}`);
                if (diff.removed?.length) parts.push(`-${diff.removed.length} удал.: ${escapeHtml(diff.removed.slice(0, 6).join(', '))}`);
                if (diff.price_changed?.length) parts.push(`~${diff.price_changed.length} цен`);
                diffHtml = `<span class="stapi-badge warn">${parts.join(' · ')}</span>`;
            }
        }

        // Logs table
        let logsHtml = '';
        if (logs.key_missing) {
            logsHtml = '<div class="stapi-note">Введите ST-API ключ во вкладке <b>«Настройки»</b>, чтобы видеть баланс и логи БД (3ч / 24ч).</div>';
        } else if (logs.error) {
            logsHtml = `<div class="stapi-note" style="color:#ff8a8a;">Ошибка логов: ${escapeHtml(logs.error)}</div>`;
        } else {
            const winData = logWindow === '3h' ? (logs.last_3h_by_model || {}) : (logs.last_24h_by_model || {});
            const winCount = logWindow === '3h' ? (logs.last_3h_calls || 0) : (logs.last_24h_calls || 0);
            const entries = Object.entries(winData);
            if (!entries.length) {
                logsHtml = `<div class="stapi-note">За последние ${logWindow === '3h' ? '3 часа' : '24 часа'} вызовов нет.</div>`;
            } else {
                const rows = entries.slice(0, 20).map(([m, st]) => {
                    const flags = [];
                    if (st.zero_out_calls > 0) flags.push(`<span class="stapi-badge err">0-out:${st.zero_out_calls}</span>`);
                    if (st.fast_proxy_err_calls > 0) flags.push(`<span class="stapi-badge err">PErr:${st.fast_proxy_err_calls}</span>`);
                    if (st.cache_hits > 0) flags.push(`<span class="stapi-badge ok">Cache:${st.cache_hits}</span>`);
                    return `<tr>
                        <td><code>${escapeHtml(m)}</code></td>
                        <td>${st.calls} ($${st.spent_usd})</td>
                        <td>${escapeHtml((st.channels || []).join(','))}</td>
                        <td>${st.avg_frt_ms ?? '—'}ms</td>
                        <td>${st.avg_tps ?? '—'}</td>
                        <td>${flags.join(' ') || '<span class="stapi-badge ok">OK</span>'}</td>
                    </tr>`;
                }).join('');
                logsHtml = `
                    <div class="stapi-note">Всего вызовов (${logWindow}): <b>${winCount}</b></div>
                    <div class="stapi-table-wrap">
                        <table class="stapi-table">
                            <thead><tr><th>Модель</th><th>Выз. ($)</th><th>Ch</th><th>FRT</th><th>tok/s</th><th>Статус</th></tr></thead>
                            <tbody>${rows}</tbody>
                        </table>
                    </div>`;
            }
        }

        const kumaHtml = kuma.status === 'ok'
            ? `<span class="stapi-badge ok">UP: ${kuma.models_up}</span> <span class="stapi-badge err">DOWN: ${kuma.models_down}</span> <span class="stapi-note">${escapeHtml(kuma.latest_model_check || '')}</span>`
            : `<span class="stapi-badge muted">Недоступен (${escapeHtml(kuma.error || 'CORS')})</span>`;

        container.innerHTML = `
            <div class="stapi-card">
                <div class="stapi-card-title"><span>Шлюз и баланс</span>${gwBadge}</div>
                ${corsHint}
                <div class="stapi-grid-2">
                    <div class="stapi-kpi">
                        <span class="stapi-kpi-label">Остаток ключа</span>
                        <span class="stapi-kpi-val">${bal.remaining_usd !== null ? `$${bal.remaining_usd}` : '— (нет ключа)'}</span>
                    </div>
                    <div class="stapi-kpi">
                        <span class="stapi-kpi-label">Траты / скорость</span>
                        <span class="stapi-kpi-val">${bal.used_usd !== null ? `$${bal.used_usd.toFixed(2)}` : '—'}${bal.burn_rate_per_hour !== null ? ` (~$${bal.burn_rate_per_hour}/ч)` : ''}</span>
                    </div>
                    <div class="stapi-kpi">
                        <span class="stapi-kpi-label">Движок / CF</span>
                        <span class="stapi-kpi-val">${escapeHtml(gw.version || '—')} · ${escapeHtml((gw.cf_ray || '—').slice(-8))}</span>
                    </div>
                    <div class="stapi-kpi">
                        <span class="stapi-kpi-label">Сброс пулов (00:00 UTC)</span>
                        <span class="stapi-kpi-val">через ${escapeHtml(pools.resetCountdown || '—')}</span>
                    </div>
                </div>
                <div class="stapi-tags">
                    <span class="stapi-note"><b>$85-пул:</b></span> ${poolBadge(pools.pool85)}
                    <span class="stapi-note"><b>100M-пул:</b></span> ${poolBadge(pools.pool100)}
                </div>
            </div>

            <div class="stapi-card">
                <div class="stapi-card-title"><span>Каталог и Uptime Kuma</span><span class="stapi-note">${cat.pricing_count ?? '—'} / ${cat.v1_count ?? '—'}</span></div>
                <div class="stapi-tags">${diffHtml}</div>
                <div class="stapi-tags">${kumaHtml}</div>
            </div>

            <div class="stapi-card">
                <div class="stapi-card-title">
                    <span>Логи БД</span>
                    <div class="stapi-btn-row">
                        <button type="button" class="stapi-btn sm ${logWindow === '3h' ? 'primary' : ''}" data-stapi-logwin="3h">3ч</button>
                        <button type="button" class="stapi-btn sm ${logWindow === '24h' ? 'primary' : ''}" data-stapi-logwin="24h">24ч</button>
                    </div>
                </div>
                ${logsHtml}
            </div>
        `;
    }

    function renderProfilesTab() {
        const container = document.getElementById('stapi-profiles-content');
        if (!container) return;
        const ctx = getCtx();
        const cm = ctx?.extensionSettings?.connectionManager || {};
        const profiles = Array.isArray(cm.profiles) ? cm.profiles : [];
        const selectedId = cm.selectedProfile || '';
        const lastProbe = getSettings().lastProbeResult;

        let probeHtml = '';
        if (lastProbe) {
            const ok = lastProbe.diagnosis === 'OK' && lastProbe.canary_ok && lastProbe.math_ok_357459;
            const db = lastProbe.db_log;
            const dbLine = db
                ? `Канал #${db.channel} · БД списало: $${db.quota_usd} · FRT: ${db.frt_ms ?? '—'}ms · tok: ${db.prompt_tokens}/${db.completion_tokens}${db.upstream_model_name ? ` → ${db.upstream_model_name}` : ''}`
                : (lastProbe.billing_delta_usd !== null ? `Дельта баланса: $${lastProbe.billing_delta_usd} (нет совпадения в БД)` : 'Лог БД не запрашивался (нет ключа)');
            probeHtml = `
                <div class="stapi-card">
                    <div class="stapi-card-title">
                        <span>Последний тест: ${escapeHtml(lastProbe.profile_name)}</span>
                        <span class="stapi-badge ${ok ? 'ok' : (lastProbe.diagnosis === 'OK' ? 'warn' : 'err')}">${escapeHtml(lastProbe.diagnosis)}</span>
                    </div>
                    <div class="stapi-tags">
                        <span class="stapi-badge ${lastProbe.canary_ok ? 'ok' : 'err'}">Canary: ${lastProbe.canary_ok ? 'OK' : 'FAIL'}</span>
                        <span class="stapi-badge ${lastProbe.math_ok_357459 ? 'ok' : 'err'}">Math 357459: ${lastProbe.math_ok_357459 ? 'OK' : 'FAIL'}</span>
                        <span class="stapi-badge muted">${lastProbe.elapsed_ms} ms</span>
                        ${lastProbe.reasoning_chars ? `<span class="stapi-badge muted">CoT: ${lastProbe.reasoning_chars} симв.</span>` : ''}
                    </div>
                    <div class="stapi-note">${escapeHtml(dbLine)}</div>
                    ${lastProbe.error ? `<pre class="stapi-pre" style="color:#ff8a8a;">${escapeHtml(lastProbe.error)}</pre>` : ''}
                    ${lastProbe.content_preview ? `<pre class="stapi-pre">${escapeHtml(lastProbe.content_preview)}</pre>` : ''}
                </div>`;
        }

        const stapiProfiles = profiles.filter((p) => String(p?.['api-url'] || '').includes('stapi') || p?.api === 'custom');
        const listToShow = stapiProfiles.length ? stapiProfiles : profiles;

        if (!listToShow.length) {
            container.innerHTML = `${probeHtml}<div class="stapi-card"><div class="stapi-note">Профили в Connection Manager не найдены.</div></div>`;
            return;
        }

        const itemsHtml = listToShow.map((p) => {
            const { adv, badges } = auditProfileStatic(p);
            const isSel = p.id === selectedId;
            const badgeStr = badges.map((b) => `<span class="stapi-badge ${b.cls}">${escapeHtml(b.text)}</span>`).join('');
            return `
                <div class="stapi-prof-item ${isSel ? 'active-prof' : ''}">
                    <div class="stapi-prof-head">
                        <span class="stapi-prof-name">${isSel ? '★ ' : ''}${escapeHtml(p.name || 'Без имени')}</span>
                        <div class="stapi-btn-row">
                            <button type="button" class="stapi-btn sm" data-stapi-select-prof="${escapeHtml(p.name || '')}">Выбрать</button>
                            <button type="button" class="stapi-btn sm primary" data-stapi-test-prof="${escapeHtml(p.id)}" ${isBusy ? 'disabled' : ''}>⚡ Quick Test</button>
                        </div>
                    </div>
                    <div class="stapi-prof-model">${escapeHtml(p.model || '—')} · ${escapeHtml(p.preset || 'без пресета')}</div>
                    <div class="stapi-tags">${badgeStr}</div>
                    ${adv?.note ? `<div class="stapi-note">${escapeHtml(adv.note)}</div>` : ''}
                </div>`;
        }).join('');

        container.innerHTML = `
            ${probeHtml}
            <div class="stapi-card">
                <div class="stapi-card-title"><span>Профили Neconyan (${listToShow.length})</span><span class="stapi-note">Тест через бэкенд хоста</span></div>
                <div class="stapi-note">⚡ <b>Quick Test</b> проверяет реальный профиль (с его <code>custom-exclude-body</code> и пресетом) и списывает цену 1 запроса модели (<code>DeepSeek 1214</code> = $0.0001).</div>
                ${itemsHtml}
            </div>`;
    }

    function renderSettingsTab() {
        const s = getSettings();
        const key = loadApiKey();
        const gwInput = document.getElementById('stapi-inp-gateway');
        const corsSel = document.getElementById('stapi-sel-cors');
        const keyInput = document.getElementById('stapi-inp-key');
        const remChk = document.getElementById('stapi-chk-remember');
        if (gwInput) gwInput.value = s.gatewayUrl || 'https://stapi.pw';
        if (corsSel) corsSel.value = s.corsMode || 'auto';
        if (keyInput) keyInput.value = key;
        if (remChk) remChk.checked = Boolean(s.rememberKeyLocal);
    }

    function buildExportPayload() {
        const s = getSettings();
        const key = loadApiKey();
        const payload = {
            exported_at_utc: new Date().toISOString(),
            tool: `STAPI-Sentinel-Neconyan-v${VERSION}`,
            status_report: window.__stapiSentinelLastFullReport || s.lastStatusReport || null,
            last_probe: s.lastProbeResult || null,
        };
        return sanitizeObj(payload, key);
    }

    async function copyTextSafely(text) {
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(text);
                return true;
            }
        } catch (_) { /* fallback below */ }
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            const ok = document.execCommand('copy');
            document.body.removeChild(ta);
            return ok;
        } catch (_) {
            return false;
        }
    }

    function switchTab(tabName) {
        activeTab = tabName;
        document.querySelectorAll('#stapi-sentinel-modal .stapi-tab-btn').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.stapiTab === tabName);
        });
        document.querySelectorAll('#stapi-sentinel-modal .stapi-panel').forEach((p) => {
            p.classList.toggle('active', p.dataset.stapiPanel === tabName);
        });
        if (tabName === 'status') renderStatusTab();
        if (tabName === 'profiles') renderProfilesTab();
        if (tabName === 'settings') renderSettingsTab();
    }

    function openModal(tabName = 'status') {
        const modal = document.getElementById('stapi-sentinel-modal');
        if (!modal) return;
        modal.classList.add('open');
        switchTab(tabName);
    }

    function closeModal() {
        const modal = document.getElementById('stapi-sentinel-modal');
        if (modal) modal.classList.remove('open');
    }

    async function handleRefreshStatus() {
        if (isBusy) return;
        isBusy = true;
        const btn = document.getElementById('stapi-btn-refresh');
        if (btn) { btn.disabled = true; btn.textContent = '⏳ Обновляю...'; }
        try {
            await runStatusSnapshot();
            renderStatusTab();
            updateDrawerMini();
            toast('Срез статуса обновлён ($0.00)', 'success');
        } catch (err) {
            toast(`Ошибка статуса: ${err?.message || err}`, 'error');
        } finally {
            isBusy = false;
            if (btn) { btn.disabled = false; btn.textContent = '🔄 Обновить статус ($0.00)'; }
        }
    }

    async function handleCorsDiagnostic() {
        const out = document.getElementById('stapi-cors-diag-out');
        const gw = normalizeGateway(getSettings().gatewayUrl);
        if (out) out.textContent = 'Проверяю direct и /proxy/...';
        const d = await smartFetch(`${gw}/api/status`, { corsModeOverride: 'direct', timeoutMs: 10000 });
        const p = await smartFetch(`${gw}/api/status`, { corsModeOverride: 'proxy', timeoutMs: 10000 });
        const lines = [
            `Direct (/api/status): ${d.ok ? `OK HTTP ${d.status} (${d.elapsed_ms}ms)` : `FAIL (${d.error})`}`,
            `Neconyan /proxy/:     ${p.ok ? `OK HTTP ${p.status} (${p.elapsed_ms}ms)` : `FAIL (${p.error || 'HTTP ' + p.status})`}`,
            d.ok ? '-> Рекомендация: режим Auto / Direct работает отлично!' : (p.ok ? '-> Рекомендация: Direct закрыт CORS, но /proxy/ работает — используйте Auto или Proxy.' : '-> Оба пути закрыты (проверьте интернет или enableCorsProxy).'),
        ];
        if (out) out.textContent = lines.join('\n');
    }

    function mountUI() {
        // 1. Compact card in Extensions drawer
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
                                    <button type="button" class="stapi-btn primary sm" id="stapi-ext-open-btn">🛡️ Открыть панель</button>
                                    <button type="button" class="stapi-btn sm" id="stapi-ext-status-btn">🔄 Срез $0</button>
                                </div>
                            </div>
                        </div>
                    </div>`;
                host.appendChild(drawer);

                document.getElementById('stapi-ext-open-btn')?.addEventListener('click', () => openModal('status'));
                document.getElementById('stapi-ext-status-btn')?.addEventListener('click', async () => {
                    openModal('status');
                    await handleRefreshStatus();
                });
            }
        }

        // 2. Fullscreen mobile modal
        if (!document.getElementById('stapi-sentinel-modal')) {
            const modal = document.createElement('div');
            modal.id = 'stapi-sentinel-modal';
            modal.innerHTML = `
                <div class="stapi-header">
                    <div class="stapi-title-wrap">
                        <div class="stapi-title">🛡️ ST-API Sentinel</div>
                        <div class="stapi-subtitle">v${VERSION} · Мониторинг и аудит профилей stapi.pw</div>
                    </div>
                    <button type="button" class="stapi-close-btn" id="stapi-modal-close" aria-label="Закрыть">✕</button>
                </div>
                <div class="stapi-tabs">
                    <button type="button" class="stapi-tab-btn active" data-stapi-tab="status">Статус $0</button>
                    <button type="button" class="stapi-tab-btn" data-stapi-tab="profiles">Профили</button>
                    <button type="button" class="stapi-tab-btn" data-stapi-tab="settings">Настройки / Экспорт</button>
                </div>
                <div class="stapi-body">
                    <div class="stapi-panel active" data-stapi-panel="status">
                        <button type="button" class="stapi-btn primary" id="stapi-btn-refresh">🔄 Обновить статус ($0.00)</button>
                        <div id="stapi-status-content"></div>
                    </div>

                    <div class="stapi-panel" data-stapi-panel="profiles">
                        <div id="stapi-profiles-content"></div>
                    </div>

                    <div class="stapi-panel" data-stapi-panel="settings">
                        <div class="stapi-card">
                            <div class="stapi-card-title"><span>Подключение к ST-API</span></div>
                            <div class="stapi-field">
                                <label for="stapi-inp-gateway">Шлюз (Gateway URL)</label>
                                <input id="stapi-inp-gateway" class="stapi-input" type="text" placeholder="https://stapi.pw" />
                            </div>
                            <div class="stapi-field">
                                <label for="stapi-sel-cors">Режим сетевых запросов (CORS)</label>
                                <select id="stapi-sel-cors" class="stapi-select">
                                    <option value="auto">Auto (Direct -> фоллбэк /proxy/)</option>
                                    <option value="direct">Только Direct</option>
                                    <option value="proxy">Только Neconyan /proxy/</option>
                                </select>
                            </div>
                            <div class="stapi-field">
                                <label for="stapi-inp-key">ST-API ключ (опционально — для баланса и логов БД)</label>
                                <input id="stapi-inp-key" class="stapi-input" type="password" placeholder="sk-..." autocomplete="off" />
                            </div>
                            <label class="stapi-check-row">
                                <input id="stapi-chk-remember" type="checkbox" />
                                <span>Запомнить ключ в localStorage устройства (не пишется в settings.json)</span>
                            </label>
                            <div class="stapi-btn-row">
                                <button type="button" class="stapi-btn primary sm" id="stapi-btn-save-cfg">💾 Сохранить</button>
                                <button type="button" class="stapi-btn sm" id="stapi-btn-clear-key">Очистить ключ</button>
                                <button type="button" class="stapi-btn sm" id="stapi-btn-cors-test">🧪 Тест CORS ($0)</button>
                            </div>
                            <pre class="stapi-pre" id="stapi-cors-diag-out">Нажмите «Тест CORS ($0)» для быстрой проверки связи с stapi.pw.</pre>
                        </div>

                        <div class="stapi-card">
                            <div class="stapi-card-title"><span>Экспорт отчёта (ключ вырезается автоматически)</span></div>
                            <div class="stapi-note">Все вхождения <code>sk-...</code> гарантированно заменяются на <code>sk-***REDACTED***</code>.</div>
                            <div class="stapi-btn-row">
                                <button type="button" class="stapi-btn primary sm" id="stapi-btn-copy-json">📋 Скопировать JSON</button>
                                <button type="button" class="stapi-btn sm" id="stapi-btn-dl-json">💾 Скачать JSON</button>
                            </div>
                        </div>
                    </div>
                </div>`;
            document.body.appendChild(modal);

            // Event bindings
            document.getElementById('stapi-modal-close')?.addEventListener('click', closeModal);
            document.getElementById('stapi-btn-refresh')?.addEventListener('click', handleRefreshStatus);
            document.getElementById('stapi-btn-cors-test')?.addEventListener('click', handleCorsDiagnostic);

            modal.addEventListener('click', async (ev) => {
                const tabBtn = ev.target.closest('[data-stapi-tab]');
                if (tabBtn) {
                    switchTab(tabBtn.dataset.stapiTab);
                    return;
                }
                const winBtn = ev.target.closest('[data-stapi-logwin]');
                if (winBtn) {
                    logWindow = winBtn.dataset.stapiLogwin;
                    renderStatusTab();
                    return;
                }
                const selBtn = ev.target.closest('[data-stapi-select-prof]');
                if (selBtn) {
                    const name = selBtn.dataset.stapiSelectProf;
                    const ctx = getCtx();
                    if (name && ctx?.executeSlashCommandsWithOptions) {
                        await ctx.executeSlashCommandsWithOptions(`/profile ${name}`);
                        toast(`Выбран профиль: ${name}`, 'success');
                        renderProfilesTab();
                    }
                    return;
                }
                const testBtn = ev.target.closest('[data-stapi-test-prof]');
                if (testBtn && !isBusy) {
                    const profId = testBtn.dataset.stapiTestProf;
                    isBusy = true;
                    renderProfilesTab();
                    toast('Отправляю Quick Test через профиль Neconyan...', 'info');
                    try {
                        const res = await runNativeProfileQuickTest(profId);
                        const ok = res.diagnosis === 'OK' && res.canary_ok && res.math_ok_357459;
                        toast(`${res.profile_name}: ${res.diagnosis} (${res.elapsed_ms}ms)`, ok ? 'success' : 'warning');
                    } catch (err) {
                        toast(`Сбой теста: ${err?.message || err}`, 'error');
                    } finally {
                        isBusy = false;
                        renderProfilesTab();
                    }
                }
            });

            document.getElementById('stapi-btn-save-cfg')?.addEventListener('click', () => {
                const s = getSettings();
                s.gatewayUrl = normalizeGateway(document.getElementById('stapi-inp-gateway')?.value);
                s.corsMode = document.getElementById('stapi-sel-cors')?.value || 'auto';
                const keyVal = document.getElementById('stapi-inp-key')?.value || '';
                const rem = Boolean(document.getElementById('stapi-chk-remember')?.checked);
                setApiKey(keyVal, rem);
                saveSettings();
                toast('Настройки сохранены', 'success');
            });

            document.getElementById('stapi-btn-clear-key')?.addEventListener('click', () => {
                setApiKey('', false);
                renderSettingsTab();
                toast('Ключ удалён из памяти и localStorage', 'info');
            });

            document.getElementById('stapi-btn-copy-json')?.addEventListener('click', async () => {
                const jsonStr = JSON.stringify(buildExportPayload(), null, 2);
                const ok = await copyTextSafely(jsonStr);
                toast(ok ? 'Очищенный JSON скопирован в буфер!' : 'Не удалось скопировать — используйте «Скачать JSON»', ok ? 'success' : 'warning');
            });

            document.getElementById('stapi-btn-dl-json')?.addEventListener('click', () => {
                const jsonStr = JSON.stringify(buildExportPayload(), null, 2);
                const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
                a.href = url;
                a.download = `stapi_sentinel_${ts}.json`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                setTimeout(() => URL.revokeObjectURL(url), 1000);
                toast('JSON-отчёт сохранён', 'success');
            });
        }

        updateDrawerMini();
    }

    function registerSlashCommands() {
        const ctx = getCtx();
        if (!ctx?.SlashCommandParser?.addCommandObject || !ctx?.SlashCommand?.fromProps) return;
        try {
            ctx.SlashCommandParser.addCommandObject(ctx.SlashCommand.fromProps({
                name: 'stapi',
                callback: () => {
                    openModal('status');
                    return '';
                },
                helpString: 'Открыть полноэкранную панель ST-API Sentinel.',
            }));
            ctx.SlashCommandParser.addCommandObject(ctx.SlashCommand.fromProps({
                name: 'stapi-status',
                callback: async () => {
                    openModal('status');
                    await handleRefreshStatus();
                    return '';
                },
                helpString: 'Открыть ST-API Sentinel и снять срез статуса ($0.00).',
            }));
        } catch (err) {
            console.warn('[ST-API Sentinel] Slash command registration skipped:', err);
        }
    }

    function init() {
        if (initialized) return;
        const ctx = getCtx();
        if (!ctx) return;
        initialized = true;
        getSettings();
        loadApiKey();
        mountUI();
        registerSlashCommands();
        console.log(`[ST-API Sentinel] v${VERSION} loaded.`);
    }

    // Reliable init on APP_READY + safe fallback timer
    const boot = () => {
        const ctx = getCtx();
        if (ctx?.eventSource && ctx?.eventTypes?.APP_READY) {
            ctx.eventSource.on(ctx.eventTypes.APP_READY, init);
        }
        if (document.getElementById('extensions_settings2') || document.getElementById('extensions_settings')) {
            init();
        } else {
            setTimeout(init, 2000);
        }
    };

    if (window.jQuery) {
        window.jQuery(boot);
    } else if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();
