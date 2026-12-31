import {
    VERSION,
    DEFAULT_QUOTA_PER_UNIT,
    CHANNEL_NAMES,
    KNOWN_DEAD_CHANNELS,
    MODEL_ADVISORY,
    POOL85_MODELS,
    POOL100_MODELS,
} from './config.js';
import {
    rt,
    getCtx,
    getSettings,
    saveSettings,
    loadApiKey,
    parseOther,
    normalizeGateway,
    ensurePoolDayFresh,
    isFastProxyErrorRow,
    getRecentTestInfo,
    getLatestReport,
    setLatestReport,
} from './state.js';

export async function smartFetch(url, options = {}) {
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

export async function fetchStreamSSE(url, headers, payload, timeoutMs = 150000) {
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

export function aggregateLogsAndChannels(items, sinceTs = 0) {
    const mMap = new Map();
    const cMap = new Map();
    let matched = 0, totalFails = 0;

    for (const it of items) {
        const ts = Number(it?.created_at || 0);
        if (ts < sinceTs) continue;
        matched++;
        const model = it?.model_name || 'unknown';
        const ch = it?.channel ?? 0;
        const cost = Number(it?.quota || 0) / rt.quotaPerUnit;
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
                calls: 0, spent_usd: 0, channels: new Set(), frts: [], use_times: [], tps: [],
                max_in: 0, max_out: 0, cache_hits: 0, zero_out: 0, fast_proxy_err: 0,
                last_ts: 0, last_ok_ts: 0, last_was_fail: null,
            });
        }
        const ms = mMap.get(model);
        ms.calls++; ms.spent_usd += cost;
        if (ch) ms.channels.add(ch);
        ms.use_times.push(ut); ms.max_in = Math.max(ms.max_in, pTok); ms.max_out = Math.max(ms.max_out, cTok);
        if (ts >= ms.last_ts) { ms.last_ts = ts; ms.last_was_fail = (isZero || isFastErr); }
        if (!isZero && !isFastErr) ms.last_ok_ts = Math.max(ms.last_ok_ts, ts);
        if (cacheTok > 0) ms.cache_hits++;
        if (frt !== null && frt > 0) ms.frts.push(frt);
        if (ut > 0 && cTok > 0) ms.tps.push(cTok / ut);
        if (isZero) ms.zero_out++;
        else if (isFastErr) ms.fast_proxy_err++;

        if (ch) {
            if (!cMap.has(ch)) cMap.set(ch, { channel: ch, calls: 0, ok_calls: 0, fails: 0, spent_usd: 0, frts: [], models: new Set(), last_ok_ts: 0, last_ts: 0 });
            const cs = cMap.get(ch);
            cs.calls++; cs.spent_usd += cost; cs.models.add(model); cs.last_ts = Math.max(cs.last_ts, ts);
            if (frt !== null && frt > 0) cs.frts.push(frt);
            if (isZero || isFastErr) cs.fails++;
            else { cs.ok_calls++; cs.last_ok_ts = Math.max(cs.last_ok_ts, ts); }
        }
    }

    const byModel = {};
    for (const [m, st] of [...mMap.entries()].sort((a, b) => b[1].calls - a[1].calls)) {
        const fails = st.zero_out + st.fast_proxy_err;
        byModel[m] = {
            calls: st.calls, ok_calls: st.calls - fails, fails,
            stability_pct: st.calls ? Math.round(((st.calls - fails) / st.calls) * 100) : 0,
            spent_usd: Number(st.spent_usd.toFixed(4)),
            channels: [...st.channels].sort((a, b) => a - b),
            avg_frt_ms: st.frts.length ? Math.round(st.frts.reduce((a, b) => a + b, 0) / st.frts.length) : null,
            avg_tps: st.tps.length ? Number((st.tps.reduce((a, b) => a + b, 0) / st.tps.length).toFixed(1)) : null,
            max_in_tok: st.max_in, max_out_tok: st.max_out, cache_hits: st.cache_hits,
            zero_out_calls: st.zero_out, fast_proxy_err_calls: st.fast_proxy_err,
            last_ts: st.last_ts, last_ok_ts: st.last_ok_ts, last_was_fail: st.last_was_fail,
        };
    }

    const byChannel = [...cMap.values()].sort((a, b) => b.calls - a.calls).map((cs) => ({
        channel: cs.channel,
        label: CHANNEL_NAMES[cs.channel] || `Канал #${cs.channel}`,
        calls: cs.calls, ok_calls: cs.ok_calls, fails: cs.fails,
        fail_pct: cs.calls ? Math.round((cs.fails / cs.calls) * 100) : 0,
        spent_usd: Number(cs.spent_usd.toFixed(2)),
        avg_frt_ms: cs.frts.length ? Math.round(cs.frts.reduce((a, b) => a + b, 0) / cs.frts.length) : null,
        models: [...cs.models].slice(0, 6),
        models_count: cs.models.size,
        last_ok_ts: cs.last_ok_ts, last_ts: cs.last_ts,
    }));

    return { matched, totalFails, byModel, byChannel };
}

export function detectPoolsSinceUtcMidnight(items) {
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
        if (latest.isErr || runtimeFlag) return { state: 'dead', label: `${latest.cTok === 112 ? '402 No Keys' : 'Сбой'} (${latest.model} в ${tStr}${errSuffix})` };
        return { state: 'alive', label: `Жив (${latest.model} в ${tStr}${errSuffix})` };
    };

    return {
        resetCountdown,
        pool85: evalPool(POOL85_MODELS, rt.runtimePoolDead.pool85),
        pool100: evalPool(POOL100_MODELS, rt.runtimePoolDead.pool100),
    };
}

export async function runStatusSnapshot() {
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
    if (sd.quota_per_unit) rt.quotaPerUnit = Number(sd.quota_per_unit) || DEFAULT_QUOTA_PER_UNIT;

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
        const prevSet = new Set(Object.keys(prev)), curSet = new Set(Object.keys(curCatalog));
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
    if (Object.keys(curCatalog).length > 0) { s.lastCatalogSnapshot = curCatalog; saveSettings(); }

    let balance = { hard_limit_usd: null, used_usd: null, remaining_usd: null, burn_rate_per_hour: null, hours_left_est: null };
    let logsReport = { key_missing: !key };
    let pools = detectPoolsSinceUtcMidnight(null);

    if (key) {
        const [subRes, useRes, logRes] = await Promise.all([
            smartFetch(`${gw}/v1/dashboard/billing/subscription`, { headers: authHdr, timeoutMs: 15000 }),
            smartFetch(`${gw}/v1/dashboard/billing/usage`, { headers: authHdr, timeoutMs: 15000 }),
            smartFetch(`${gw}/api/log/token?key=${encodeURIComponent(key)}`, { headers: authHdr, timeoutMs: 25000 }),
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
        if (usedUsd !== null) { s.lastBalanceSample = { ts: nowMs, usedUsd }; saveSettings(); }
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
            const w72 = aggregateLogsAndChannels(items, nowSec - 72 * 3600);
            const wAll = aggregateLogsAndChannels(items, 0);
            const oldestTs = items.length ? Number(items[items.length - 1]?.created_at || 0) : 0;
            const spanHours = oldestTs ? Math.max(1, Math.round((nowSec - oldestTs) / 3600)) : null;

            pools = detectPoolsSinceUtcMidnight(items);
            if (balance.burn_rate_per_hour === null || balance.burn_rate_per_hour === 0) {
                const spent3h = Object.values(w3.byModel).reduce((acc, x) => acc + x.spent_usd, 0);
                balance.burn_rate_per_hour = Number((spent3h / 3).toFixed(2));
            }
            if (remUsd !== null && balance.burn_rate_per_hour > 0.5) balance.hours_left_est = Math.round(remUsd / balance.burn_rate_per_hour);

            const live10 = items.slice(0, 10).map((it) => {
                const oth = parseOther(it?.other);
                const cTok = Number(it?.completion_tokens || 0);
                const ut = Number(it?.use_time || 0);
                const frt = typeof oth.frt === 'number' ? oth.frt : null;
                const isErr = cTok === 0 || isFastProxyErrorRow(cTok, ut, it?.is_stream, frt);
                return {
                    ts: Number(it?.created_at || 0), model: it?.model_name || 'unknown', channel: it?.channel ?? 0,
                    cost: Number((Number(it?.quota || 0) / rt.quotaPerUnit).toFixed(4)),
                    in_tok: Number(it?.prompt_tokens || 0), out_tok: cTok, ut, is_err: isErr,
                    err_hint: cTok === 0 ? '0-out' : (cTok === 112 ? '402 NoKeys' : (cTok === 146 ? '403 NoImg' : (isErr ? 'ProxyErr' : 'OK'))),
                };
            });

            logsReport = {
                fetched_count: items.length, span_hours: spanHours,
                last_3h_calls: w3.matched, last_3h_fails: w3.totalFails, last_3h_by_model: w3.byModel, last_3h_channels: w3.byChannel,
                last_24h_calls: w24.matched, last_24h_fails: w24.totalFails, last_24h_by_model: w24.byModel, last_24h_channels: w24.byChannel,
                last_72h_calls: w72.matched, last_72h_fails: w72.totalFails, last_72h_by_model: w72.byModel, last_72h_channels: w72.byChannel,
                all_calls: wAll.matched, all_fails: wAll.totalFails, all_by_model: wAll.byModel, all_channels: wAll.byChannel,
                live_10: live10, recent_15_raw_logs: items.slice(0, 15),
            };
        } else logsReport = { error: logRes.error || 'Не удалось получить /api/log/token', via: logRes.via };
    }

    const primaryGw = stRes.ok ? stRes : (v1Res && v1Res.ok ? v1Res : stRes);
    const report = {
        meta: { tool_version: `STAPI-Sentinel-Neconyan-v${VERSION}`, mode: 'status', generated_at_utc: new Date().toISOString() },
        status_snapshot: {
            gateway: { status: primaryGw?.status ?? null, elapsed_ms: primaryGw?.elapsed_ms ?? null, via: primaryGw?.via ?? 'direct', source: stRes.ok ? '/api/status' : (v1Res?.ok ? '/v1/models' : '/api/status'), error: primaryGw?.error || null },
            balance, pools,
            catalog_summary: { pricing_count: prList.length || null, v1_count: key ? v1List.length : null, tracked_count: Object.keys(curCatalog).length, diff_vs_previous: catalogDiff },
            logs: logsReport,
        },
    };
    setLatestReport(report);
    return report;
}

// ==================== CHANNEL & LIVE INTELLIGENCE ====================

export function getChannelHealthMap(period = '24h') {
    const logs = getLatestReport()?.status_snapshot?.logs || {};
    const list = period === '3h' ? logs.last_3h_channels
        : period === '72h' ? logs.last_72h_channels
        : period === 'all' ? logs.all_channels
        : logs.last_24h_channels;
    const map = new Map();
    for (const c of (list || [])) map.set(c.channel, c);
    return map;
}

export function getModelChannel(model) {
    const logs = getLatestReport()?.status_snapshot?.logs || {};
    const st = logs.last_24h_by_model?.[model] || logs.all_by_model?.[model];
    if (st?.channels?.length) return st.channels[0];
    return MODEL_ADVISORY[model]?.ch ?? null;
}

export function isChannelDead(ch) {
    if (!ch) return false;
    if (KNOWN_DEAD_CHANNELS.has(ch)) return true;
    const c24 = getChannelHealthMap('24h').get(ch);
    if (c24 && c24.ok_calls === 0 && c24.fails >= 3) return true;
    return false;
}

export function getDynamicChannelList() {
    const logs = getLatestReport()?.status_snapshot?.logs || {};
    const c24Map = getChannelHealthMap('24h');
    const cAll = logs.all_channels || [];
    const seen = new Set();
    const out = [];

    const addCh = (ch, calls24, failPct24) => {
        if (!ch || seen.has(ch)) return;
        seen.add(ch);
        const dead = isChannelDead(ch);
        const icon = dead ? '🔴' : (failPct24 >= 25 ? '🟡' : '🟢');
        const label = CHANNEL_NAMES[ch] || `Канал #${ch}`;
        out.push({ channel: ch, label: `${icon} Ch#${ch} · ${label}${calls24 ? ` (${calls24})` : ''}`, calls24: calls24 || 0, dead });
    };

    for (const c of (logs.last_24h_channels || [])) addCh(c.channel, c.calls, c.fail_pct);
    for (const c of cAll) addCh(c.channel, c24Map.get(c.channel)?.calls || 0, c24Map.get(c.channel)?.fail_pct || 0);
    for (const ch of [143, 110, 150, 151, 156, 155, 117, 50]) addCh(ch, c24Map.get(ch)?.calls || 0, c24Map.get(ch)?.fail_pct || 0);
    return out.sort((a, b) => (b.calls24 - a.calls24) || (a.channel - b.channel));
}

export function isModelAliveNow(model) {
    const adv = MODEL_ADVISORY[model];
    if (adv?.tier === 'blacklist' || adv?.tier === 'dead0' || adv?.tier === 'degraded') return false;
    const ch = getModelChannel(model);
    if (ch && isChannelDead(ch)) return false;

    const pools = getLatestReport()?.status_snapshot?.pools || {};
    ensurePoolDayFresh();
    if (POOL85_MODELS.has(model) && (rt.runtimePoolDead.pool85 || pools.pool85?.state === 'dead')) return false;
    if (POOL100_MODELS.has(model) && (rt.runtimePoolDead.pool100 || pools.pool100?.state === 'dead')) return false;

    const st24 = getLatestReport()?.status_snapshot?.logs?.last_24h_by_model?.[model];
    if (st24 && st24.ok_calls === 0 && st24.fails >= 2) return false;

    const recent = getRecentTestInfo(model);
    if (recent && (Date.now() - recent.ts) < 6 * 3600 * 1000 && !recent.ok) {
        if (/DEAD_|HTTP_503|HTTP_404|HTTP_403|NO_KEYS|BLAZEAPI|PROBABLE_CF/i.test(recent.diag || '')) return false;
    }
    return true;
}

export async function getBillingUsageUsd(gw, authHdr) {
    const res = await smartFetch(`${gw}/v1/dashboard/billing/usage`, { headers: authHdr, timeoutMs: 12000 });
    return (res.ok && typeof res.data?.total_usage === 'number') ? Number((res.data.total_usage / 100).toFixed(6)) : null;
}

export async function matchDbLogEntry(gw, key, authHdr, reqId, modelName, callTsSec, maxExpectedInTok = 1200) {
    const logRes = await smartFetch(`${gw}/api/log/token?key=${encodeURIComponent(key)}`, { headers: authHdr, timeoutMs: 15000 });
    const rawItems = logRes.ok ? (Array.isArray(logRes.data?.data) ? logRes.data.data : logRes.data?.data?.items) : null;
    if (!Array.isArray(rawItems)) return null;

    let hit = null, exact = false;
    if (reqId) { hit = rawItems.slice(0, 25).find((it) => it?.request_id === reqId) || null; if (hit) exact = true; }
    if (!hit) {
        hit = rawItems.slice(0, 15).find((it) =>
            it?.model_name === modelName
            && !rt.claimedReqIds.has(it?.request_id)
            && Math.abs(Number(it?.created_at || 0) - callTsSec) <= 90
            && Number(it?.prompt_tokens || 0) <= maxExpectedInTok,
        ) || null;
    }
    if (!hit) return null;
    if (hit.request_id) rt.claimedReqIds.add(hit.request_id);
    const oth = parseOther(hit.other);
    return {
        matched_exact: exact, channel: hit.channel ?? null, group: hit.group ?? null,
        quota_usd: Number((Number(hit.quota || 0) / rt.quotaPerUnit).toFixed(6)),
        prompt_tokens: hit.prompt_tokens ?? null, completion_tokens: hit.completion_tokens ?? null,
        use_time: hit.use_time ?? null, is_stream: hit.is_stream ?? null,
        frt_ms: typeof oth.frt === 'number' ? oth.frt : null,
        cache_tokens: Number(oth.cache_tokens || 0), upstream_model_name: oth.upstream_model_name ?? null,
    };
}

export async function runCorsDiagnostic() {
    const gw = normalizeGateway(getSettings().gatewayUrl);
    const key = loadApiKey();
    const authHdr = key ? { Authorization: `Bearer ${key}` } : {};
    const [m, b, sd, sp] = await Promise.all([
        key ? smartFetch(`${gw}/v1/models`, { headers: authHdr, corsModeOverride: 'direct', timeoutMs: 10000 }) : Promise.resolve({ ok: false, error: 'нужен ключ' }),
        key ? smartFetch(`${gw}/v1/dashboard/billing/usage`, { headers: authHdr, corsModeOverride: 'direct', timeoutMs: 10000 }) : Promise.resolve({ ok: false, error: 'нужен ключ' }),
        smartFetch(`${gw}/api/status`, { corsModeOverride: 'direct', timeoutMs: 8000 }),
        smartFetch(`${gw}/api/status`, { corsModeOverride: 'proxy', timeoutMs: 8000 }),
    ]);
    const fmt = (r) => r.ok ? `OK HTTP ${r.status} (${r.elapsed_ms}ms)` : `FAIL (${r.error})`;
    return [
        `Direct /v1/models:          ${fmt(m)}`,
        `Direct /v1/billing/usage:   ${fmt(b)}`,
        `Direct /api/status (доп.):  ${fmt(sd)}`,
        `Neconyan /proxy/ (опция):   ${fmt(sp)}`,
        m.ok && b.ok ? '-> Все рабочие эндпоинты работают Direct.' : '-> Введите ST-API ключ выше и нажмите «Сохранить».',
    ].join('\n');
}

// ==================== IN-APP SELF-UPDATER (BYPASSES /stapi-sentinel SLASH BUG) ====================

function detectOwnExtensionFolder() {
    try {
        const pathname = new URL(import.meta.url).pathname;
        const m = pathname.match(/\/extensions\/third-party\/([^/]+)\//i);
        if (m && m[1]) return decodeURIComponent(m[1]);
    } catch (_) { /* ignore */ }
    return 'stapi-sentinel';
}

function getStHeaders() {
    const ctx = getCtx();
    const base = (ctx && typeof ctx.getRequestHeaders === 'function') ? ctx.getRequestHeaders() : {};
    return { ...base, 'Content-Type': 'application/json' };
}

export async function getSelfExtensionInfo() {
    const folder = detectOwnExtensionFolder();
    const headers = getStHeaders();
    let isGlobal = false;
    try {
        const dResp = await fetch('/api/extensions/discover', { headers });
        if (dResp.ok) {
            const list = await dResp.json();
            const found = (Array.isArray(list) ? list : []).find((e) => e?.name === `third-party/${folder}`);
            if (found) isGlobal = found.type === 'global';
        }
    } catch (_) { /* ignore */ }

    let versionInfo = null;
    for (const candidateName of [folder, `/${folder}`]) {
        try {
            const vResp = await fetch('/api/extensions/version', {
                method: 'POST', headers,
                body: JSON.stringify({ extensionName: candidateName, global: isGlobal }),
            });
            if (vResp.ok) {
                versionInfo = await vResp.json();
                // Auto-remember remote GitHub URL for future 1-tap updates!
                if (versionInfo?.remoteUrl && !getSettings().repoUrl) {
                    const s = getSettings();
                    s.repoUrl = String(versionInfo.remoteUrl).replace(/\.git$/i, '');
                    saveSettings();
                }
                break;
            }
        } catch (_) { /* try next */ }
    }

    return { folder, isGlobal, versionInfo, savedRepoUrl: getSettings().repoUrl || versionInfo?.remoteUrl || '' };
}

export async function runSelfUpdate(explicitRepoUrl = '') {
    const info = await getSelfExtensionInfo();
    const headers = getStHeaders();
    const repoUrl = String(explicitRepoUrl || info.savedRepoUrl || '').trim();
    if (repoUrl) { const s = getSettings(); s.repoUrl = repoUrl; saveSettings(); }

    // 1. Try clean POST /api/extensions/update WITHOUT leading slash first!
    let updateErr = '';
    try {
        const uResp = await fetch('/api/extensions/update', {
            method: 'POST', headers,
            body: JSON.stringify({ extensionName: info.folder, global: info.isGlobal }),
        });
        if (uResp.ok) {
            const data = await uResp.json().catch(() => ({}));
            return {
                ok: true, method: 'git-update',
                isUpToDate: Boolean(data.isUpToDate),
                shortCommitHash: data.shortCommitHash || '',
                message: data.isUpToDate
                    ? 'Уже установлена последняя версия!'
                    : `Обновлено через git (${data.shortCommitHash || 'OK'}). Перезагрузите страницу.`,
            };
        }
        updateErr = (await uResp.text()) || `HTTP ${uResp.status}`;
    } catch (err) {
        updateErr = String(err?.message || err);
    }

    // 2. Fallback: clean 1-tap delete -> install from GitHub URL (if provided)
    if (!repoUrl || !/^https?:\/\//i.test(repoUrl)) {
        return {
            ok: false, method: 'git-update',
            message: `Сервер вернул ошибку на /update (${updateErr}). Укажите URL вашего GitHub-репозитория в поле выше и нажмите снова — тогда сработает авто-переустановка в 1 тап.`,
        };
    }

    const delResp = await fetch('/api/extensions/delete', {
        method: 'POST', headers,
        body: JSON.stringify({ extensionName: info.folder, global: info.isGlobal }),
    });
    if (!delResp.ok) {
        const delErr = (await delResp.text()) || `HTTP ${delResp.status}`;
        return { ok: false, method: 'reinstall-delete', message: `Не удалось обновить (${updateErr}) и удалить (${delErr}).` };
    }

    const instResp = await fetch('/api/extensions/install', {
        method: 'POST', headers,
        body: JSON.stringify({ url: repoUrl, global: info.isGlobal }),
    });
    if (!instResp.ok) {
        const instErr = (await instResp.text()) || `HTTP ${instResp.status}`;
        return { ok: false, method: 'reinstall-install', message: `Удалено, но установка из ${repoUrl} не удалась (${instErr}). Установите вручную по ссылке.` };
    }

    const instData = await instResp.json().catch(() => ({}));
    return {
        ok: true, method: 'auto-reinstall',
        isUpToDate: false,
        shortCommitHash: instData.version || '',
        message: `Обновлено через авто-переустановку (${instData.display_name || info.folder} ${instData.version || ''})! Перезагружаю...`,
    };
}
