import {
    VERSION,
    JUNK_MODEL_REGEX,
    MODEL_ADVISORY,
    SERVER_MATRIX_GROUPS,
    WATCHDOG_MODELS,
    CORE_247_MODELS,
    MORNING_MODELS,
    POOL85_MODELS,
    POOL100_MODELS,
} from './config.js';
import {
    rt,
    onStateEvent,
    getCtx,
    getSettings,
    saveSettings,
    loadApiKey,
    setApiKey,
    escapeHtml,
    toast,
    getAllProfiles,
    getProfilesForModel,
    getActiveConnectionInfo,
    normalizeGateway,
    formatFrt,
    formatAgoSec,
    formatTokK,
    getRecentTestInfo,
    getLatestReport,
    copyTextSafely,
} from './state.js';
import {
    runStatusSnapshot,
    getModelChannel,
    getDynamicChannelList,
    isChannelDead,
    isModelAliveNow,
    runCorsDiagnostic,
    getSelfExtensionInfo,
    runSelfUpdate,
} from './api.js';
import {
    buildDiscoveryRadar,
    ignoreRadarModel,
    runTargetOrQueue,
    runNativeProfileQuickTest,
    computeRoleRecommendations,
    computeProfileHygiene,
    getProfileVerdict,
    getAuthenticityBadge,
    auditProfileStatic,
    deleteNeconyanProfile,
    upsertNeconyanProfile,
    syncMissingWhitelistProfiles,
    fixAllBrokenProfiles,
    buildExportPayload,
} from './forensics.js';
import { executeFallbackAction, hideFallbackBanner } from './guard.js';

let activeTab = 'status';
let statusSubTab = 'overview';
let statPeriod = '24h';
let topSort = 'score';
let topFamily = 'all';
let chipSource = 'radar';      // 'radar' | 'profiles' | 'active24h' | 'catalog'
let radarMode = 'fresh';       // 'fresh' | 'profiles' | 'watchdogs'
let chipChannelFilter = 'all';
let chipAliveOnly = true;
let catalogFilter = '';
let hideJunkCatalog = true;
let skipRecentInPresets = true;
let probeFilter = 'all';
let profileFilter = 'all';

function estimateQueueCost(models) {
    const snap = getSettings().lastCatalogSnapshot || {};
    return models.reduce((sum, m) => sum + (MODEL_ADVISORY[m]?.price ?? snap[m]?.price ?? 2), 0);
}

function getModelBrandGroup(model) {
    const low = String(model || '').toLowerCase();
    if (low.includes('claude')) return 'claude';
    if (low.includes('gemini')) return 'gemini';
    if (low.startsWith('gpt-') || /^o[134]/.test(low)) return 'gpt';
    if (low.includes('deepseek')) return 'deepseek';
    return 'other';
}

function isPinnedProfile(name) { return (getSettings().pinnedProfiles || []).includes(name); }
function togglePinProfile(name) {
    const s = getSettings();
    const list = Array.isArray(s.pinnedProfiles) ? [...s.pinnedProfiles] : [];
    const idx = list.indexOf(name);
    if (idx >= 0) list.splice(idx, 1); else list.push(name);
    s.pinnedProfiles = list; saveSettings();
}

function getFilteredChips() {
    const s = getSettings(), rep = getLatestReport();
    let rawList = [];
    if (chipSource === 'profiles') {
        const seen = new Set();
        for (const p of getAllProfiles()) { const m = String(p?.model || '').trim(); if (m && !seen.has(m)) { seen.add(m); rawList.push(m); } }
        if (!rawList.length) rawList = [...CORE_247_MODELS, ...MORNING_MODELS];
    } else if (chipSource === 'active24h') {
        rawList = Object.keys(rep?.status_snapshot?.logs?.last_24h_by_model || {});
        if (!rawList.length) rawList = [...CORE_247_MODELS];
    } else if (chipSource === 'catalog') {
        const all = Object.keys(s.lastCatalogSnapshot || {}).sort();
        const q = catalogFilter.trim().toLowerCase();
        rawList = all.filter((m) => (!q || m.toLowerCase().includes(q)) && (q || !hideJunkCatalog || !JUNK_MODEL_REGEX.test(m)));
    }
    return rawList.filter((m) => {
        if (chipAliveOnly && !isModelAliveNow(m)) return false;
        if (chipChannelFilter !== 'all') {
            const ch = getModelChannel(m);
            if (chipChannelFilter === 'none') return ch === null;
            return String(ch) === chipChannelFilter;
        }
        return true;
    });
}

function toggleQueueModel(modelName, confirmRecent = true) {
    const m = String(modelName || '').trim();
    if (!m) return;
    const idx = rt.probeQueue.indexOf(m);
    if (idx >= 0) { rt.probeQueue.splice(idx, 1); renderForensicsTab(); return; }
    if (confirmRecent) {
        const recent = getRecentTestInfo(m);
        if (recent?.isVeryRecent && !window.confirm(`Модель "${m}" уже проверялась ${recent.ageStr} назад (${recent.diag}). Добавить повторно?`)) return;
    }
    rt.probeQueue.push(m);
    renderForensicsTab();
}

export function updateFabDot() {
    const dot = document.getElementById('stapi-fab-dot');
    if (!dot) return;
    const snap = getLatestReport()?.status_snapshot, meta = getSettings().lastStatusMeta;
    let cls = '';
    const gwOk = snap ? snap.gateway?.status === 200 : meta?.gwOk;
    const p85 = snap ? snap.pools?.pool85?.state === 'dead' : meta?.pool85 === 'dead';
    const p100 = snap ? snap.pools?.pool100?.state === 'dead' : meta?.pool100 === 'dead';
    const hoursLeft = snap ? snap.balance?.hours_left_est : meta?.hours_left_est;
    if (gwOk === false || rt.guardEvents[0]?.level === 'err') cls = 'err';
    else if (p85 || p100 || (hoursLeft && hoursLeft <= 10)) cls = 'warn';
    else if (gwOk === true) cls = 'ok';
    dot.className = cls;
}

export function updateDrawerMini() {
    const el = document.getElementById('stapi-ext-mini-text');
    if (!el) return;
    const s = getSettings();
    const gLabel = s.guard?.enabled ? `🛡️ Guard ON (${s.guard.noImgMode})` : '🛡️ Guard OFF';
    const remVal = getLatestReport()?.status_snapshot?.balance?.remaining_usd ?? s.lastStatusMeta?.remaining_usd;
    el.textContent = `${gLabel} · Остаток: ${remVal !== null && remVal !== undefined ? `$${remVal}` : 'нет среза'} · Сессия: $${rt.sessionSpentUsd.toFixed(2)}`;
}

function getModelLiveSummary(model, logs3h, logs24h, pools) {
    const adv = MODEL_ADVISORY[model], hasProf = getProfilesForModel(model).length > 0;
    if (adv?.tier === 'degraded') return { cls: 'err', sub: `⛔ #152 Брак${hasProf ? ' · 🔌' : ''}` };
    if (POOL85_MODELS.has(model) && (rt.runtimePoolDead.pool85 || pools?.pool85?.state === 'dead')) return { cls: 'err', sub: `$85 пул пуст (402)${hasProf ? ' · 🔌' : ''}` };
    if (POOL100_MODELS.has(model) && (rt.runtimePoolDead.pool100 || pools?.pool100?.state === 'dead')) return { cls: 'err', sub: `100M пул пуст${hasProf ? ' · 🔌' : ''}` };
    const recent = getRecentTestInfo(model);
    if (recent && (Date.now() - recent.ts) < 2 * 3600 * 1000) {
        const cls = recent.authState === 'fake' || !recent.ok ? 'err' : (recent.authState === 'nuance' || recent.authState === 'suspect' ? 'warn' : 'ok');
        return { cls, sub: `${recent.ok ? '✓' : '✗'} ${recent.cutoff || (recent.ok ? 'OK' : 'Сбой')} (${recent.ageStr})${hasProf ? ' · 🔌' : ''}` };
    }
    const st = logs3h?.[model] || logs24h?.[model] || null;
    if (st) {
        const pct = st.stability_pct ?? 100;
        return { cls: st.last_was_fail ? 'err' : (pct < 90 ? 'warn' : 'ok'), sub: `${pct}% (${st.calls} выз.)${hasProf ? ' · 🔌' : ''}` };
    }
    return { cls: 'muted', sub: `Нет данных${hasProf ? ' · 🔌' : ''}` };
}

// ==================== STATUS / PLAYBOOK / TOP / CHANNELS ====================

function renderStatusTab() {
    const container = document.getElementById('stapi-status-content');
    if (!container) return;
    const rep = getLatestReport(), roles = computeRoleRecommendations();
    const { profile: activeProf } = getActiveConnectionInfo();

    const rolesHtml = `
        <div class="stapi-card">
            <div class="stapi-card-title"><span>🧭 Что выбрать прямо сейчас (по ролям)</span><span class="stapi-note">1 тап</span></div>
            <div class="stapi-list">${roles.map((r) => {
                const isCur = r.profile && activeProf && r.profile.id === activeProf.id;
                const actionBtn = r.profile
                    ? `<button type="button" class="stapi-btn xs ${isCur ? 'success' : 'primary'}" data-stapi-select-prof="${escapeHtml(r.profile.name)}">${isCur ? '✓ Активен' : `▶ ${escapeHtml(r.profile.name)}`}</button>`
                    : `<button type="button" class="stapi-btn xs success" data-stapi-create-prof-silent="${escapeHtml(r.winner)}">➕ Создать профиль</button>`;
                return `<div class="stapi-role-card ${r.isAlive ? '' : 'warn'}"><div class="stapi-role-head"><span class="stapi-role-title">${escapeHtml(r.title)}</span>${actionBtn}</div><div class="stapi-row-meta"><span class="stapi-role-model">${escapeHtml(r.winner)}</span><span>${escapeHtml(r.summaryLine)}</span></div></div>`;
            }).join('')}</div>
        </div>`;

    if (!rep?.status_snapshot) {
        container.innerHTML = `${rolesHtml}<div class="stapi-card"><div class="stapi-note">Нажмите <b>«Обновить статус ($0.00)»</b> сверху.</div></div>`;
        return;
    }

    const snap = rep.status_snapshot;
    const gw = snap.gateway || {}, bal = snap.balance || {}, cat = snap.catalog_summary || {}, diff = cat.diff_vs_previous || {}, pools = snap.pools || {}, logs = snap.logs || {};
    const subBar = `
        <div class="stapi-subtabs">
            <button type="button" class="stapi-subtab ${statusSubTab === 'overview' ? 'active' : ''}" data-stapi-stsub="overview">🗺️ Обзор</button>
            <button type="button" class="stapi-subtab ${statusSubTab === 'top' ? 'active' : ''}" data-stapi-stsub="top">🏆 Сравнить топ</button>
            <button type="button" class="stapi-subtab ${statusSubTab === 'channels' ? 'active' : ''}" data-stapi-stsub="channels">📡 Каналы</button>
        </div>`;
    const periodBtns = [['3h', '3ч'], ['24h', '24ч'], ['72h', '72ч'], ['all', '1000']].map(([k, l]) =>
        `<button type="button" class="stapi-btn sm ${statPeriod === k ? 'primary' : ''}" data-stapi-period="${k}">${l}</button>`).join('');

    if (statusSubTab === 'top') {
        const pMap = {
            '3h':  { data: logs.last_3h_by_model || {},  calls: logs.last_3h_calls || 0,  lbl: '3ч' },
            '24h': { data: logs.last_24h_by_model || {}, calls: logs.last_24h_calls || 0, lbl: '24ч' },
            '72h': { data: logs.last_72h_by_model || {}, calls: logs.last_72h_calls || 0, lbl: '72ч' },
            'all': { data: logs.all_by_model || {},      calls: logs.all_calls || 0,      lbl: `1000 (~${logs.span_hours || '?'}ч)` },
        };
        const curP = pMap[statPeriod] || pMap['24h'];
        let rows = Object.entries(curP.data).map(([m, st]) => {
            const auth = getAuthenticityBadge(m), adv = MODEL_ADVISORY[m] || null;
            const price = adv?.price ?? getSettings().lastCatalogSnapshot?.[m]?.price ?? 99;
            const stab = st.stability_pct ?? 0;
            const composite = stab + auth.bonus + Math.min(15, Math.log2(st.calls + 1) * 3.5) - (st.last_was_fail ? 18 : 0);
            return { model: m, st, auth, adv, price, stab, composite, profile: getProfilesForModel(m)[0] || null, brand: getModelBrandGroup(m) };
        });
        if (topFamily !== 'all') rows = rows.filter((r) => r.brand === topFamily);
        if (topSort === 'calls') rows.sort((a, b) => b.st.calls - a.st.calls);
        else if (topSort === 'tps') rows.sort((a, b) => (b.st.avg_tps || 0) - (a.st.avg_tps || 0));
        else if (topSort === 'price') rows.sort((a, b) => a.price - b.price);
        else rows.sort((a, b) => b.composite - a.composite);

        const famBtns = [['all', 'Все'], ['claude', 'Claude'], ['gemini', 'Gemini'], ['gpt', 'GPT'], ['deepseek', 'DeepSeek'], ['other', 'Другие']].map(([k, l]) =>
            `<button type="button" class="stapi-subtab ${topFamily === k ? 'active' : ''}" data-stapi-topfam="${k}">${l}</button>`).join('');
        const sortBtns = [['score', '🏆 Надёжность'], ['calls', 'Вызовы'], ['tps', 'Скорость'], ['price', 'Цена']].map(([k, l]) =>
            `<button type="button" class="stapi-subtab ${topSort === k ? 'active' : ''}" data-stapi-topsort="${k}">${l}</button>`).join('');

        const cardsHtml = rows.length ? rows.map((r, idx) => {
            const stabCls = r.stab >= 92 && !r.st.last_was_fail ? 'ok' : (r.stab >= 70 ? 'warn' : 'err');
            const profAction = r.profile
                ? `<button type="button" class="stapi-btn xs primary" data-stapi-select-prof="${escapeHtml(r.profile.name)}">▶ Включить</button>`
                : (r.adv?.tier !== 'blacklist' && r.adv?.tier !== 'degraded'
                    ? `<button type="button" class="stapi-btn xs success" data-stapi-create-prof-silent="${escapeHtml(r.model)}">➕ Профиль</button>` : '');
            return `
                <div class="stapi-row-card">
                    <div class="stapi-row-top"><span class="stapi-row-name">#${idx + 1} ${r.profile ? '🔌' : ''}${escapeHtml(r.model)}</span><span class="stapi-badge ${stabCls}">${r.stab}% (${r.st.ok_calls}/${r.st.calls})</span></div>
                    <div class="stapi-bar"><div class="stapi-bar-fill ${stabCls}" style="width:${r.stab}%"></div></div>
                    ${r.adv?.roleTag ? `<div class="stapi-note" style="opacity:.9;"><b>${escapeHtml(r.adv.roleTag)}</b></div>` : ''}
                    <div class="stapi-tags"><span class="stapi-badge ${r.auth.cls}">${escapeHtml(r.auth.text)}</span><span class="stapi-badge muted">${r.price < 99 ? `$${r.price}` : '—'}</span><span class="stapi-badge muted">Ch#${escapeHtml((r.st.channels || []).join(',') || '?')}</span>${r.st.cache_hits > 0 ? `<span class="stapi-badge ok">Cache:${r.st.cache_hits}</span>` : ''}</div>
                    <div class="stapi-row-meta"><span>FRT: <b>${formatFrt(r.st.avg_frt_ms)}</b></span><span><b>${r.st.avg_tps ?? '—'}</b> t/s</span><span>max ${formatTokK(r.st.max_in_tok)}</span><div class="stapi-btn-row" style="margin-left:auto;">${profAction}<button type="button" class="stapi-btn xs" data-stapi-jump-model="${escapeHtml(r.model)}">🛂 E1</button></div></div>
                </div>`;
        }).join('') : '<div class="stapi-note">По этому семейству вызовов нет.</div>';

        container.innerHTML = `${subBar}<div class="stapi-card"><div class="stapi-card-title"><span>🏆 Сравнение · ${escapeHtml(curP.lbl)}</span><div class="stapi-btn-row">${periodBtns}</div></div><div class="stapi-subtabs">${famBtns}</div><div class="stapi-subtabs">${sortBtns}</div><div class="stapi-list">${cardsHtml}</div></div>`;
        return;
    }

    if (statusSubTab === 'channels') {
        const cMap = { '3h': logs.last_3h_channels, '24h': logs.last_24h_channels, '72h': logs.last_72h_channels, 'all': logs.all_channels };
        const chanList = cMap[statPeriod] || logs.last_24h_channels || [];
        const chRows = chanList.length ? chanList.map((c) => {
            const dead = isChannelDead(c.channel);
            const cls = dead || c.fail_pct > 30 ? 'err' : (c.fail_pct > 0 ? 'warn' : 'ok');
            const modStr = (c.models || []).length ? `${c.models.join(', ')}${c.models_count > c.models.length ? ` (+${c.models_count - c.models.length})` : ''}` : '—';
            return `<div class="stapi-row-card"><div class="stapi-row-top"><span class="stapi-row-name">Ch#${c.channel} · ${escapeHtml(c.label)}</span><span class="stapi-badge ${cls}">${dead ? 'Мёртвый/ЧС' : (c.fail_pct === 0 ? 'Стабилен' : `Сбои ${c.fail_pct}%`)}</span></div><div class="stapi-ch-models">Модели: ${escapeHtml(modStr)}</div><div class="stapi-row-meta"><span>Выз: <b>${c.calls}</b> (${c.ok_calls} ок / ${c.fails} сб.)</span><span>FRT: <b>${formatFrt(c.avg_frt_ms)}</b></span><span>Посл. OK: <b>${escapeHtml(formatAgoSec(c.last_ok_ts))}</b></span><span>$${c.spent_usd}</span></div></div>`;
        }).join('') : '<div class="stapi-note">Нет данных по каналам.</div>';
        container.innerHTML = `${subBar}<div class="stapi-card"><div class="stapi-card-title"><span>📡 Здоровье каналов (${statPeriod})</span><div class="stapi-btn-row">${periodBtns}</div></div><div class="stapi-list">${chRows}</div></div>`;
        return;
    }

    const l3 = logs.last_3h_by_model || {}, l24 = logs.last_24h_by_model || {};
    const fails3h = logs.last_3h_fails || 0, calls3h = logs.last_3h_calls || 0;
    const failPct3h = calls3h ? Math.round((fails3h / calls3h) * 100) : 0;
    const alerts = [];
    if (gw.status !== 200) alerts.push('Шлюз недоступен');
    if (pools.pool85?.state === 'dead') alerts.push('$85-пул выгорел (402)');
    if (pools.pool100?.state === 'dead') alerts.push('100M-пул выгорел');
    if (bal.hours_left_est && bal.hours_left_est <= 10) alerts.push(`Мало запаса ключа (~${bal.hours_left_est}ч!)`);
    if (failPct3h >= 15) alerts.push(`Сбои за 3ч: ${fails3h}/${calls3h} (${failPct3h}%)`);

    const vCls = gw.status !== 200 ? 'err' : (alerts.length >= 2 ? 'err' : (alerts.length === 1 ? 'warn' : 'ok'));
    const vTitle = vCls === 'ok' ? '🟢 Сервер работает стабильно' : (vCls === 'warn' ? '🟡 Сервер жив, есть предупреждения' : '🔴 Внимание: сбои на пулах / ключе');
    const vBody = alerts.length ? alerts.join(' · ') : `HTTP 200 (${gw.elapsed_ms}ms) · Сбои 3ч: ${fails3h}/${calls3h}`;
    const poolBadge = (p) => !p ? '<span class="stapi-badge muted">—</span>' : `<span class="stapi-badge ${p.state === 'alive' ? 'ok' : p.state === 'dead' ? 'err' : 'muted'}">${escapeHtml(p.label)}</span>`;
    const updatedStr = rep.meta?.generated_at_utc ? new Date(rep.meta.generated_at_utc).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—';
    const burnNote = bal.burn_rate_per_hour !== null ? `$${bal.burn_rate_per_hour}/ч${bal.hours_left_est ? ` (~${bal.hours_left_est}ч)` : ''}` : '—';

    const matrixHtml = SERVER_MATRIX_GROUPS.map((grp) => {
        const tiles = grp.models.map((m) => {
            const st = getModelLiveSummary(m, l3, l24, pools);
            return `<button type="button" class="stapi-matrix-tile ${st.cls}" data-stapi-jump-model="${escapeHtml(m)}"><span class="stapi-mt-name">${escapeHtml(m.replace(/-Uncut$/i, ''))}</span><span class="stapi-mt-sub">${escapeHtml(st.sub)}</span></button>`;
        }).join('');
        return `<div class="stapi-tier-hdr">${escapeHtml(grp.title)}</div><div class="stapi-matrix-grid">${tiles}</div>`;
    }).join('');

    const liveHtml = Array.isArray(logs.live_10) && logs.live_10.length
        ? `<div class="stapi-card"><details><summary class="stapi-card-title" style="cursor:pointer;"><span>⚡ Живой пульс (10 последних запросов)</span></summary><div class="stapi-list" style="margin-top:8px;">${logs.live_10.map((e) => `<div class="stapi-live-row ${e.is_err ? 'err' : ''}"><div class="stapi-live-left"><span style="opacity:.65;">${escapeHtml(new Date(e.ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</span><span class="stapi-live-model">${escapeHtml(e.model)}</span></div><div class="stapi-tags" style="flex-shrink:0;"><span style="opacity:.7;">Ch#${e.channel}</span><span style="opacity:.75;">${formatTokK(e.in_tok)}→${e.out_tok}</span><span class="stapi-badge ${e.is_err ? 'err' : 'ok'}">${escapeHtml(e.err_hint)}</span></div></div>`).join('')}</div></details></div>` : '';

    let diffHtml = '<span class="stapi-badge muted">Базовый срез каталога</span>';
    if (!diff.first_snapshot) {
        const chCnt = (diff.added?.length || 0) + (diff.removed?.length || 0) + (diff.price_changed?.length || 0);
        diffHtml = chCnt === 0 ? '<span class="stapi-badge ok">Каталог без изменений</span>'
            : `<span class="stapi-badge warn">${[diff.added?.length ? `+${diff.added.length}: ${escapeHtml(diff.added.slice(0, 5).join(', '))}` : '', diff.removed?.length ? `-${diff.removed.length}` : '', diff.price_changed?.length ? `~${diff.price_changed.length} цен` : ''].filter(Boolean).join(' · ')}</span>`;
    }

    container.innerHTML = `${subBar}
        <div class="stapi-verdict-bar ${vCls}"><b>${vTitle}</b><span>${escapeHtml(vBody)}</span></div>
        ${rolesHtml}
        <div class="stapi-card">
            <div class="stapi-card-title"><span>Баланс, каталог и пулы</span><span class="stapi-note">Срез: ${escapeHtml(updatedStr)}</span></div>
            <div class="stapi-grid-2">
                <div class="stapi-kpi"><span class="stapi-kpi-label">Остаток ключа</span><span class="stapi-kpi-val">${bal.remaining_usd !== null ? `$${bal.remaining_usd}` : '— (нет ключа)'}</span></div>
                <div class="stapi-kpi"><span class="stapi-kpi-label">Темп / запас</span><span class="stapi-kpi-val">${escapeHtml(burnNote)}</span></div>
                <div class="stapi-kpi"><span class="stapi-kpi-label">Каталог</span><span class="stapi-kpi-val">${cat.tracked_count ?? cat.v1_count ?? '—'} мод.</span></div>
                <div class="stapi-kpi"><span class="stapi-kpi-label">Сброс (00:00 UTC)</span><span class="stapi-kpi-val">через ${escapeHtml(pools.resetCountdown || '—')}</span></div>
            </div>
            <div class="stapi-pool-row"><b>$85-пул (Argon / Carbon):</b> ${poolBadge(pools.pool85)}</div>
            <div class="stapi-pool-row"><b>100M-пул (MiniMax / GLM / S5.6):</b> ${poolBadge(pools.pool100)}</div>
            <div class="stapi-tags">${diffHtml}</div>
        </div>
        <div class="stapi-card"><div class="stapi-card-title"><span>🗺️ Матрица моделей (тап → E1)</span><span class="stapi-note">🔌 = профиль</span></div>${matrixHtml}</div>
        ${liveHtml}`;
}

// ==================== FORENSICS & SMART 3-MODE RADAR ====================

function renderProbeAccordion(p) {
    if (!p) return '';
    const uid = p._uid || p.timestamp_utc;
    const isOpen = rt.expandedProbeIds.has(uid);
    const sm = p.summary || {}, db = p.db_log || null, http = p.http || {}, bil = p.billing || {}, adv = MODEL_ADVISORY[p.model] || null;
    const diag = sm.diagnosis || 'UNKNOWN';
    const isOk = diag === 'OK' && sm.math_ok !== false && sm.vision_ok !== false && sm.auth_verdict?.state !== 'fake';
    const cls = isOk ? (sm.auth_verdict?.state === 'nuance' || sm.auth_verdict?.state === 'suspect' ? 'warn' : 'ok') : 'err';
    const matchedProfs = getProfilesForModel(p.model);
    const profBadge = matchedProfs.length ? `<span class="stapi-badge ok">🔌 ${escapeHtml(matchedProfs[0].name)}</span>` : '<span class="stapi-badge muted">Нет профиля</span>';
    const tStr = p.timestamp_utc ? new Date(p.timestamp_utc).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    const shortType = p.experiment === 'E1_FULL_PASSPORT' ? 'E1' : (p.experiment === 'E3_VISION_TOOLS' ? 'Vision' : (p.experiment === 'NATIVE_PROFILE_QUICK' ? 'Prof' : 'Quick'));
    const costBadge = db ? `$${db.quota_usd}` : (bil.delta_usd ? `$${bil.delta_usd}` : '$0');
    const cutStr = sm.timeline_eval ? ` · ${sm.timeline_eval.okCount}/8` : (sm.vision_ok !== undefined ? ` · Vis:${sm.vision_ok ? 'OK' : 'FAIL'}` : '');

    let bodyHtml = '';
    if (isOpen) {
        const chips = [];
        if (http.status === 200 && diag === 'OK' && sm.canary_ok !== undefined) chips.push(`<span class="stapi-badge ${sm.canary_ok ? 'ok' : 'warn'}">Canary: ${sm.canary_ok ? 'OK' : 'MISS'}</span>`);
        if (http.status === 200 && diag === 'OK' && sm.math_ok !== undefined) chips.push(`<span class="stapi-badge ${sm.math_ok ? 'ok' : 'err'}">Math: ${sm.math_ok ? 'OK' : 'FAIL'}</span>`);
        if (sm.vision_ok !== undefined) chips.push(`<span class="stapi-badge ${sm.vision_ok ? 'ok' : 'err'}">Vision (${escapeHtml(sm.expected_code)}): ${sm.vision_ok ? 'OK' : 'FAIL'}</span>`);
        if (http.ttft_ms) chips.push(`<span class="stapi-badge muted">TTFT: ${formatFrt(http.ttft_ms)}</span>`);
        if (http.elapsed_ms) chips.push(`<span class="stapi-badge muted">Total: ${(http.elapsed_ms / 1000).toFixed(1)}s</span>`);
        if (sm.tps) chips.push(`<span class="stapi-badge muted">${sm.tps} t/s</span>`);
        if (sm.reasoning_tokens) chips.push(`<span class="stapi-badge muted">CoT: ${sm.reasoning_tokens} tok</span>`);

        const costStr = db
            ? `Ch#${db.channel} · БД: $${db.quota_usd}${bil.delta_usd !== null && Math.abs(bil.delta_usd - db.quota_usd) > 0.01 ? ` (дельта $${bil.delta_usd} — паралл.)` : ''} · FRT: ${formatFrt(db.frt_ms)} · in/out: ${db.prompt_tokens}/${db.completion_tokens}${db.upstream_model_name ? ` → ${db.upstream_model_name}` : ''}`
            : `HTTP ${http.status ?? 'ERR'} · Дельта: ${bil.delta_usd !== null && bil.delta_usd !== undefined ? `$${bil.delta_usd}` : '—'} (нет в БД)`;

        const sysHtml = sm.system_check ? `<div class="stapi-sys-box ${sm.system_check.level}"><b>${escapeHtml(sm.system_check.title)}</b><br/><span>${escapeHtml(sm.system_check.explain)}</span></div>` : '';

        let tlHtml = '';
        if (sm.timeline_eval) {
            const te = sm.timeline_eval;
            let refHtml = '';
            if (adv?.expCutoff) {
                let verdict = '';
                if (typeof adv.expOk === 'number') {
                    if (te.okCount < adv.expOk) verdict = `<span class="stapi-badge err">🚨 Ниже эталона (${te.okCount}/8 < ${adv.expOk}/8)</span>`;
                    else if (te.badCount > 0) verdict = `<span class="stapi-badge warn">⚠️ Галлюцинации (${te.badCount})</span>`;
                    else if (te.okCount > adv.expOk) verdict = `<span class="stapi-badge ok">✨ Выше эталона (${te.okCount}/8)</span>`;
                    else verdict = `<span class="stapi-badge ok">✅ Совпадает с эталоном (${te.okCount}/8)</span>`;
                }
                refHtml = `<div class="stapi-ref-box"><div class="stapi-tags"><b>🎯 Эталон:</b> ${verdict}</div><div>Cutoff: <b>${escapeHtml(adv.expCutoff)}</b>${adv.expSys ? ` · ${escapeHtml(adv.expSys)}` : ''}</div></div>`;
            }
            const cellsHtml = te.cells.map((c) => `<div class="stapi-tl-cell ${c.state}"><b>${c.state === 'ok' ? '✓' : (c.state === 'bad' ? '✗' : '•')} ${escapeHtml(c.label)}</b><span>${escapeHtml(c.val.slice(0, 60))}</span><span class="stapi-tl-ref">Эталон: ${escapeHtml(c.refShort)}</span></div>`).join('');
            tlHtml = `${refHtml}<div class="stapi-tags"><span class="stapi-badge ${te.okCount >= 5 ? 'ok' : (te.okCount >= 1 ? 'warn' : 'err')}">Точно: ${te.okCount}/${te.total}</span>${te.badCount > 0 ? `<span class="stapi-badge err">Ошибок: ${te.badCount}</span>` : ''}<span class="stapi-badge muted">Факт: ~${escapeHtml(te.estimatedCutoff)}</span></div><div class="stapi-tl-grid">${cellsHtml}</div>`;
        }

        const seenLine = (sm.models_seen?.length || (sm.id_class && sm.id_class !== 'missing')) ? `<div class="stapi-note">Seen: <code>${escapeHtml((sm.models_seen || []).join(', ') || '—')}</code> · ID: <code>${escapeHtml(sm.id_class || '—')}</code></div>` : '';
        const reasonHtml = p.reasoning_preview ? `<details><summary class="stapi-note" style="cursor:pointer;">Мышление (${sm.reasoning_chars || p.reasoning_preview.length} симв.)</summary><pre class="stapi-pre">${escapeHtml(p.reasoning_preview)}</pre></details>` : '';
        const profAction = matchedProfs.length
            ? `<button type="button" class="stapi-btn sm primary" data-stapi-select-prof="${escapeHtml(matchedProfs[0].name)}">Выбрать «${escapeHtml(matchedProfs[0].name)}»</button><button type="button" class="stapi-btn sm" data-stapi-create-prof="${escapeHtml(p.model)}">➕ Ещё профиль</button>`
            : `<button type="button" class="stapi-btn sm success" data-stapi-create-prof="${escapeHtml(p.model)}">➕ Создать профиль</button>`;

        bodyHtml = `<div class="stapi-probe-body"><div class="stapi-tags">${chips.join('')}</div><div class="stapi-note">${escapeHtml(costStr)}</div>${seenLine}${sysHtml}${tlHtml}${reasonHtml}${p.content_preview ? `<details ${tlHtml ? '' : 'open'}><summary class="stapi-note" style="cursor:pointer;">Сырой ответ</summary><pre class="stapi-pre">${escapeHtml(p.content_preview)}</pre></details>` : ''}${p.raw_error_data ? `<pre class="stapi-pre" style="color:#ff8a8a;">${escapeHtml(typeof p.raw_error_data === 'string' ? p.raw_error_data : JSON.stringify(p.raw_error_data, null, 2))}</pre>` : ''}<div class="stapi-btn-row">${profAction}</div></div>`;
    }

    return `<div class="stapi-probe-acc ${cls}"><button type="button" class="stapi-probe-head" data-stapi-toggle-probe="${escapeHtml(uid)}"><div class="stapi-probe-head-top"><span class="stapi-row-name">${isOpen ? '▾' : '▸'} [${shortType}] ${escapeHtml(p.model)}</span><span class="stapi-badge ${cls}">${escapeHtml(sm.auth_verdict?.note || diag.split(' (')[0])}</span></div><div class="stapi-tags" style="font-size:11px;"><span style="opacity:.72;">${escapeHtml(tStr)} · ${costBadge}${cutStr}</span>${profBadge}</div></button>${bodyHtml}</div>`;
}

function renderForensicsTab() {
    const budgetEl = document.getElementById('stapi-forensics-budget');
    if (budgetEl) budgetEl.textContent = `$${rt.sessionSpentUsd.toFixed(2)} / $${Number(getSettings().maxBudgetUsd) || 25}`;

    document.querySelectorAll('#stapi-sentinel-modal [data-stapi-chipsrc]').forEach((b) => b.classList.toggle('active', b.dataset.stapiChipsrc === chipSource));

    const chSel = document.getElementById('stapi-sel-chipch');
    if (chSel) {
        const dynList = getDynamicChannelList();
        chSel.innerHTML = ['<option value="all">Все каналы</option>', ...dynList.map((c) => `<option value="${c.channel}">${escapeHtml(c.label)}</option>`), '<option value="none">⚪ Без канала (новые)</option>'].join('');
        chSel.value = [...chSel.options].some((o) => o.value === chipChannelFilter) ? chipChannelFilter : 'all';
    }

    const isRadar = chipSource === 'radar';
    const setDisp = (id, d) => { const el = document.getElementById(id); if (el) el.style.display = d; };
    setDisp('stapi-radar-wrap', isRadar ? 'flex' : 'none');
    setDisp('stapi-quick-chips', isRadar ? 'none' : 'flex');
    setDisp('stapi-chip-filters-wrap', isRadar ? 'none' : 'flex');
    setDisp('stapi-cat-search-wrap', chipSource === 'catalog' ? 'flex' : 'none');

    const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = v; };
    setChk('stapi-chk-aliveonly', chipAliveOnly); setChk('stapi-chk-hidejunk', hideJunkCatalog); setChk('stapi-chk-skiprecent', skipRecentInPresets);

    const radarWrap = document.getElementById('stapi-radar-wrap');
    const chipsWrap = document.getElementById('stapi-quick-chips');
    const chipCountEl = document.getElementById('stapi-chip-count');

    if (isRadar && radarWrap) {
        const cands = buildDiscoveryRadar(radarMode);
        const ignoredCnt = (getSettings().ignoredRadarModels || []).length;
        if (chipCountEl) chipCountEl.textContent = `Кандидатов: ${cands.length}${ignoredCnt ? ` · скрыто: ${ignoredCnt}` : ''}`;

        const rSubBar = `
            <div class="stapi-subtabs">
                <button type="button" class="stapi-subtab ${radarMode === 'fresh' ? 'active' : ''}" data-stapi-rmode="fresh">🆕 Непроверенные</button>
                <button type="button" class="stapi-subtab ${radarMode === 'profiles' ? 'active' : ''}" data-stapi-rmode="profiles">🔄 Мои профили</button>
                <button type="button" class="stapi-subtab ${radarMode === 'watchdogs' ? 'active' : ''}" data-stapi-rmode="watchdogs">🆓 Сторожки $0</button>
            </div>`;

        const bodyHtml = cands.length ? `
            <div class="stapi-btn-row"><button type="button" class="stapi-btn xs primary" id="stapi-btn-radar-top5">+ Топ-5 в очередь</button></div>
            <div class="stapi-list">${cands.map((c) => {
                const inQ = rt.probeQueue.includes(c.model);
                return `
                    <div class="stapi-radar-item">
                        <div class="stapi-row-top">
                            <span class="stapi-row-name">${c.hasProfile ? '🔌' : ''}${escapeHtml(c.model)}</span>
                            <div class="stapi-btn-row" style="flex-shrink:0;">
                                <button type="button" class="stapi-btn xs ${inQ ? 'danger' : 'primary'}" data-stapi-pick="${escapeHtml(c.model)}">${inQ ? '✓ В очереди' : '+ Очередь'}</button>
                                <button type="button" class="stapi-btn xs" data-stapi-ignore-radar="${escapeHtml(c.model)}" title="Скрыть из Радара">🙈</button>
                            </div>
                        </div>
                        <div class="stapi-tags">${c.reasons.map((r) => `<span class="stapi-badge muted">${escapeHtml(r)}</span>`).join('')}<span class="stapi-badge ${c.estPrice === 0 ? 'ok' : 'muted'}">~$${c.estPrice}</span>${c.ch ? `<span class="stapi-badge muted">Ch#${c.ch}</span>` : ''}</div>
                    </div>`;
            }).join('')}</div>`
            : `<div class="stapi-note">${radarMode === 'fresh' ? 'Все интересные модели уже проверялись за последние 7 дней! Переключитесь на «🔄 Мои профили» или «Каталог (все)».' : (radarMode === 'watchdogs' ? 'Все сторожки $0 проверялись менее 12 часов назад — отдыхают.' : 'Все ваши профили свежие и здоровые!')}</div>`;

        radarWrap.innerHTML = `${rSubBar}${bodyHtml}`;
    } else if (chipsWrap) {
        const models = getFilteredChips();
        if (chipCountEl) chipCountEl.textContent = `Показано: ${models.length}`;
        chipsWrap.innerHTML = models.length
            ? models.map((m) => {
                const qIdx = rt.probeQueue.indexOf(m), rec = getRecentTestInfo(m), hasP = getProfilesForModel(m).length > 0;
                const testedCls = rec ? (rec.ok ? 'tested-ok' : 'tested-err') : '';
                const recTag = rec ? `<span class="stapi-chip-tag ${rec.ok ? 'ok' : 'err'}">${rec.ok ? '✓' : '✗'}${rec.ageStr}</span>` : '';
                return `<button type="button" class="stapi-chip ${qIdx >= 0 ? 'queued' : ''} ${testedCls}" data-stapi-pick="${escapeHtml(m)}">${qIdx >= 0 ? `<span>#${qIdx + 1}</span>` : ''}${hasP ? '🔌' : ''}${escapeHtml(m)}${recTag}</button>`;
            }).join('')
            : '<span class="stapi-note">Нет моделей по выбранным фильтрам.</span>';
    }

    const qBox = document.getElementById('stapi-queue-box');
    if (qBox) {
        if (rt.probeQueue.length > 0) {
            const estCost = estimateQueueCost(rt.probeQueue);
            qBox.style.display = 'flex';
            qBox.innerHTML = `<div class="stapi-card-title"><span>📋 Очередь (${rt.probeQueue.length}) · ~$${estCost.toFixed(2)}</span><button type="button" class="stapi-btn xs" data-stapi-qpreset="clear" ${rt.isBusy ? 'disabled' : ''}>Очистить</button></div><div class="stapi-queue-list">${rt.probeQueue.map((m, i) => `<span class="stapi-queue-pill">${i + 1}. ${escapeHtml(m)} <button type="button" data-stapi-qdel="${escapeHtml(m)}">×</button></span>`).join('')}</div>`;
        } else qBox.style.display = 'none';
    }

    const suffix = rt.probeQueue.length > 0 ? ` (${rt.probeQueue.length})` : '';
    const setTxt = (sel, txt) => { const el = document.querySelector(sel); if (el) el.textContent = txt; };
    setTxt('[data-stapi-run="quick"]', `⚡ Quick SSE${suffix}`);
    setTxt('[data-stapi-run="e1"]', `🛂 Full E1${suffix}`);
    setTxt('[data-stapi-run="vision"]', `👁️ Vision E3${suffix}`);

    setDisp('stapi-btn-stop-queue', (rt.isBusy && rt.queueProgress) ? 'inline-flex' : 'none');
    const progWrap = document.getElementById('stapi-progress-wrap');
    if (progWrap) {
        if (rt.queueProgress) {
            const pct = Math.round((rt.queueProgress.cur / Math.max(1, rt.queueProgress.total)) * 100);
            progWrap.style.display = 'flex';
            progWrap.innerHTML = `<div class="stapi-note">⏳ Очередь <b>${rt.queueProgress.cur} / ${rt.queueProgress.total}</b>: <code>${escapeHtml(rt.queueProgress.model)}</code></div><div class="stapi-progress"><div class="stapi-progress-fill" style="width:${pct}%"></div></div>`;
        } else progWrap.style.display = 'none';
    }

    const dl = document.getElementById('stapi-catalog-datalist');
    const snap = getSettings().lastCatalogSnapshot;
    if (dl && snap && typeof snap === 'object') {
        const keys = Object.keys(snap).sort();
        if (dl.children.length !== keys.length) dl.innerHTML = keys.map((k) => `<option value="${escapeHtml(k)}"></option>`).join('');
    }

    document.querySelectorAll('#stapi-sentinel-modal [data-stapi-pfilter]').forEach((b) => b.classList.toggle('active', b.dataset.stapiPfilter === probeFilter));
    const resWrap = document.getElementById('stapi-forensics-results');
    if (!resWrap) return;
    const rawList = rt.sessionProbes.length ? rt.sessionProbes : (getSettings().lastProbeResult ? [getSettings().lastProbeResult] : []);
    const filtered = rawList.filter((p) => {
        const ok = p?.summary?.diagnosis === 'OK' && p?.summary?.math_ok !== false && p?.summary?.vision_ok !== false && p?.summary?.auth_verdict?.state !== 'fake';
        if (probeFilter === 'ok') return ok;
        if (probeFilter === 'err') return !ok;
        return true;
    });
    resWrap.innerHTML = filtered.length ? filtered.map((p) => renderProbeAccordion(p)).join('') : '<div class="stapi-card"><div class="stapi-note">Нет проб по выбранному фильтру.</div></div>';
}

// ==================== GUARD / PROFILES / SETTINGS ====================

function renderGuardTab() {
    const s = getSettings(), g = s.guard, profiles = getAllProfiles();
    const { model, profile } = getActiveConnectionInfo();
    const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    setChk('stapi-g-enabled', g.enabled); setVal('stapi-g-noimg', g.noImgMode); setVal('stapi-g-ctx', g.contextMode);
    setVal('stapi-g-bl', g.blacklistMode); setVal('stapi-g-pool', g.burnedPoolMode);
    setChk('stapi-g-fake200', g.fake200Catcher); setChk('stapi-g-autofb', g.autoFallback);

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
        if (fbProf && fbTier && !['24/7', 'claude'].includes(fbTier)) {
            fbWarnEl.style.display = 'block';
            fbWarnEl.innerHTML = `🚨 <b>Опасный резерв!</b> «${escapeHtml(fbProf.name)}» использует <code>${escapeHtml(fbProf.model)}</code> (не 24/7!).`;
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
        logWrap.innerHTML = rt.guardEvents.length
            ? rt.guardEvents.map((e) => `<div class="stapi-log-item ${e.level}"><b>[${escapeHtml(e.ts)}] ${escapeHtml(e.title)}</b><span>${escapeHtml(e.detail)}</span></div>`).join('')
            : '<div class="stapi-note">Пока тихо — инцидентов в этой сессии не было.</div>';
    }
}

function renderProfilesTab() {
    const container = document.getElementById('stapi-profiles-content');
    if (!container) return;
    const cm = getCtx()?.extensionSettings?.connectionManager || {};
    const profiles = getAllProfiles();
    const selectedId = cm.selectedProfile || '';
    const fbName = getSettings().guard?.fallbackProfile || '';
    const rep = getLatestReport();
    const l3 = rep?.status_snapshot?.logs?.last_3h_by_model || {}, l24 = rep?.status_snapshot?.logs?.last_24h_by_model || {}, pools = rep?.status_snapshot?.pools || {};

    const stapiProfiles = profiles.filter((p) => String(p?.['api-url'] || '').includes('stapi') || p?.api === 'custom');
    const baseList = stapiProfiles.length ? stapiProfiles : profiles;
    const hygiene = computeProfileHygiene();
    const dupModelSet = new Set(hygiene.duplicates.map((d) => d.model));

    // Hygiene summary with direct 1-tap CREATE and DELETE buttons!
    let hygieneHtml = '';
    if (hygiene.missingGems.length) {
        hygieneHtml += `
            <div class="stapi-hygiene-box ok">
                <b>✨ Проверенные / живые модели без профиля (${hygiene.missingGems.length}):</b>
                ${hygiene.missingGems.map((g) => `
                    <div class="stapi-hygiene-row">
                        <span><code>${escapeHtml(g.model)}</code> <span style="opacity:.82;">(${escapeHtml(g.tag)})</span></span>
                        <button type="button" class="stapi-btn xs success" data-stapi-create-prof-silent="${escapeHtml(g.model)}">➕ Создать</button>
                    </div>`).join('')}
            </div>`;
    }
    if (hygiene.duplicates.length || hygiene.badProfiles.length) {
        const dupLines = hygiene.duplicates.map((d) => {
            // Offer quick delete of the extra duplicate(s), preferring to keep 'Normal' or the first one
            const extra = d.profiles.find((p) => p.name !== 'Normal') || d.profiles[d.profiles.length - 1];
            return `<div class="stapi-hygiene-row"><span>🔁 <b>Дубль</b> <code>${escapeHtml(d.model)}</code>: ${d.profiles.map((p) => `«${escapeHtml(p.name)}»`).join(' и ')}</span><button type="button" class="stapi-btn xs danger" data-stapi-del-prof="${escapeHtml(extra.id)}">🗑️ «${escapeHtml(extra.name)}»</button></div>`;
        }).join('');
        const badLines = hygiene.badProfiles.map((b) =>
            `<div class="stapi-hygiene-row"><span>⛔ «${escapeHtml(b.profile.name)}»: ${escapeHtml(b.verdict.reason)}</span><button type="button" class="stapi-btn xs danger" data-stapi-del-prof="${escapeHtml(b.profile.id)}">🗑️ Удалить</button></div>`,
        ).join('');
        hygieneHtml += `<div class="stapi-hygiene-box"><b>🧹 Ревизия подключений:</b>${dupLines}${badLines}</div>`;
    }

    const filtered = baseList.filter((p) => {
        const audit = auditProfileStatic(p), verd = getProfileVerdict(p), tier = audit.adv?.tier || '';
        if (profileFilter === 'pinned') return isPinnedProfile(p.name);
        if (profileFilter === 'use') return verd.cls === 'ok';
        if (profileFilter === 'issues') return verd.cls !== 'ok' || dupModelSet.has(p.model);
        if (profileFilter === '24/7') return tier === '24/7';
        if (profileFilter === 'morning') return tier === 'pool85' || tier === 'pool100';
        if (profileFilter === 'claude') return tier === 'claude' || tier === 'degraded';
        return true;
    });

    const rank = { ok: 0, warn: 1, err: 2 };
    filtered.sort((a, b) => {
        const pa = isPinnedProfile(a.name) ? 0 : 1, pb = isPinnedProfile(b.name) ? 0 : 1;
        if (pa !== pb) return pa - pb;
        return (rank[getProfileVerdict(a).cls] ?? 1) - (rank[getProfileVerdict(b).cls] ?? 1);
    });

    const brokenCount = baseList.filter((p) => auditProfileStatic(p).needsFix).length;
    const filterBar = ['all:Все', 'pinned:⭐ Основные', 'use:🟢 Рабочие', 'issues:🧹 Ревизия', '24/7:24/7', 'claude:Claude', 'morning:Утро']
        .map((x) => { const [k, lbl] = x.split(':'); return `<button type="button" class="stapi-subtab ${profileFilter === k ? 'active' : ''}" data-stapi-proffilter="${k}">${lbl}</button>`; }).join('');

    const itemsHtml = filtered.length ? filtered.map((p) => {
        const { adv, badges, needsFix } = auditProfileStatic(p), verd = getProfileVerdict(p);
        const isSel = p.id === selectedId, isFb = p.name === fbName, isPin = isPinnedProfile(p.name), isDup = dupModelSet.has(p.model);
        const live = getModelLiveSummary(p.model, l3, l24, pools), auth = getAuthenticityBadge(p.model);
        return `
            <div class="stapi-prof-item ${isSel ? 'active-prof' : ''} ${verd.cls === 'err' ? 'bad-prof' : ''}">
                <div class="stapi-prof-head">
                    <span class="stapi-prof-name">${isPin ? '⭐ ' : ''}${isSel ? '▶ ' : ''}${escapeHtml(p.name || 'Без имени')}${isFb ? ' <span class="stapi-badge ok">🛡️ Резерв</span>' : ''}</span>
                    <span class="stapi-badge ${verd.cls}">${escapeHtml(verd.label)}</span>
                </div>
                <div class="stapi-prof-model">${escapeHtml(p.model || '—')} · ${escapeHtml(adv?.roleTag || p.preset || '—')}</div>
                <div class="stapi-tags">
                    <span class="stapi-badge ${live.cls}">${escapeHtml(live.sub.replace(' · 🔌', ''))}</span>
                    <span class="stapi-badge ${auth.cls}">${escapeHtml(auth.text)}</span>
                    ${isDup ? '<span class="stapi-badge warn">🔁 Дубль</span>' : ''}
                    ${badges.map((b) => `<span class="stapi-badge ${b.cls}">${escapeHtml(b.text)}</span>`).join('')}
                </div>
                <div class="stapi-note">${escapeHtml(verd.reason)}</div>
                <div class="stapi-btn-row">
                    <button type="button" class="stapi-btn xs ${isSel ? 'success' : 'primary'}" data-stapi-select-prof="${escapeHtml(p.name || '')}">${isSel ? '✓ Активен' : 'Выбрать'}</button>
                    <button type="button" class="stapi-btn xs ${isPin ? 'warn' : ''}" data-stapi-pin-prof="${escapeHtml(p.name || '')}" title="В основные">${isPin ? '★' : '☆'}</button>
                    ${needsFix ? `<button type="button" class="stapi-btn xs warn" data-stapi-fix-prof="${escapeHtml(p.id)}">🔧 Починить</button>` : ''}
                    <button type="button" class="stapi-btn xs" data-stapi-set-fb="${escapeHtml(p.name || '')}">🛡️ Резерв</button>
                    <button type="button" class="stapi-btn xs" data-stapi-jump-model="${escapeHtml(p.model || '')}">🛂 E1</button>
                    <button type="button" class="stapi-btn xs" data-stapi-test-prof="${escapeHtml(p.id)}" ${rt.isBusy ? 'disabled' : ''}>⚡ Тест</button>
                    <button type="button" class="stapi-btn xs" data-stapi-copy-prof="${escapeHtml(p.id)}">📋</button>
                    <button type="button" class="stapi-btn xs danger" data-stapi-del-prof="${escapeHtml(p.id)}" title="Удалить профиль">🗑️</button>
                </div>
            </div>`;
    }).join('') : '<div class="stapi-note">По этому фильтру профилей нет.</div>';

    container.innerHTML = `
        ${hygieneHtml}
        <div class="stapi-card">
            <div class="stapi-card-title"><span>Подключения (${baseList.length})</span></div>
            <div class="stapi-btn-row">
                <button type="button" class="stapi-btn sm success" id="stapi-btn-sync-white" ${hygiene.missingGems.length === 0 ? 'disabled' : ''}>✨ Досоздать (${hygiene.missingGems.length})</button>
                <button type="button" class="stapi-btn sm warn" id="stapi-btn-fix-all" ${brokenCount === 0 ? 'disabled' : ''}>🔧 Починить все (${brokenCount})</button>
            </div>
            <div class="stapi-subtabs">${filterBar}</div>
            <div class="stapi-list">${itemsHtml}</div>
        </div>`;
}

function renderSettingsTab() {
    const s = getSettings();
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };
    setVal('stapi-inp-gateway', s.gatewayUrl || 'https://stapi.pw');
    setVal('stapi-inp-repourl', s.repoUrl || '');
    setVal('stapi-sel-cors', s.corsMode || 'auto');
    setVal('stapi-inp-budget', String(s.maxBudgetUsd ?? 25));
    setVal('stapi-inp-key', loadApiKey());
    setChk('stapi-chk-remember', s.rememberKeyLocal);
    setChk('stapi-chk-showfab', s.showFab !== false);

    const ignBtn = document.getElementById('stapi-btn-reset-ignored');
    if (ignBtn) ignBtn.textContent = `Вернуть скрытые в Радаре (${(s.ignoredRadarModels || []).length})`;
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

export function openModal(tabName = 'status') {
    const modal = document.getElementById('stapi-sentinel-modal');
    if (!modal) return;
    modal.classList.add('open');
    switchTab(tabName);
}

export function closeModal() { document.getElementById('stapi-sentinel-modal')?.classList.remove('open'); }

function syncBusyDom(busy, label = '') {
    document.querySelectorAll('#stapi-sentinel-modal [data-stapi-run], #stapi-btn-refresh').forEach((b) => { b.disabled = busy; });
    const statusEl = document.getElementById('stapi-forensics-busy');
    if (statusEl) statusEl.textContent = (busy && !rt.queueProgress) ? `⏳ ${label || 'Выполняю запрос...'}` : '';
}

export async function handleRefreshStatus() {
    if (rt.isBusy) return;
    rt.isBusy = true; syncBusyDom(true, 'Снимаю срез...');
    const btn = document.getElementById('stapi-btn-refresh');
    if (btn) btn.textContent = '⏳ Обновляю...';
    try {
        await runStatusSnapshot();
        toast('Статус, роли, ревизор и радар обновлены ($0.00)', 'success');
    } catch (err) { toast(`Ошибка статуса: ${err?.message || err}`, 'error'); }
    finally { rt.isBusy = false; syncBusyDom(false); if (btn) btn.textContent = '🔄 Обновить статус ($0.00)'; }
}

function applyFabVisibilityAndPos() {
    const fab = document.getElementById('stapi-fab');
    if (!fab) return;
    const s = getSettings();
    fab.classList.toggle('hidden', s.showFab === false);
    if (s.fabPos && typeof s.fabPos.left === 'number' && typeof s.fabPos.top === 'number') {
        const maxL = Math.max(8, window.innerWidth - 50), maxT = Math.max(56, window.innerHeight - 90);
        fab.style.left = `${Math.min(maxL, Math.max(6, s.fabPos.left))}px`;
        fab.style.top = `${Math.min(maxT, Math.max(48, s.fabPos.top))}px`;
        fab.style.right = 'auto'; fab.style.bottom = 'auto';
    }
}

function mountFabAndMagicWand() {
    if (!document.getElementById('stapi-fab')) {
        const fab = document.createElement('button');
        fab.id = 'stapi-fab'; fab.type = 'button';
        fab.title = 'Открыть ST-API Sentinel (можно перетаскивать)';
        fab.innerHTML = '🛡️<span id="stapi-fab-dot"></span>';
        document.body.appendChild(fab);
        applyFabVisibilityAndPos();

        let dragging = false, moved = false, startX = 0, startY = 0, origL = 0, origT = 0;
        fab.addEventListener('pointerdown', (e) => {
            dragging = true; moved = false; startX = e.clientX; startY = e.clientY;
            const rect = fab.getBoundingClientRect(); origL = rect.left; origT = rect.top;
            fab.setPointerCapture?.(e.pointerId);
        });
        fab.addEventListener('pointermove', (e) => {
            if (!dragging) return;
            const dx = e.clientX - startX, dy = e.clientY - startY;
            if (!moved && Math.hypot(dx, dy) > 8) moved = true;
            if (!moved) return;
            const maxL = Math.max(8, window.innerWidth - 48), maxT = Math.max(56, window.innerHeight - 60);
            fab.style.left = `${Math.min(maxL, Math.max(6, origL + dx))}px`;
            fab.style.top = `${Math.min(maxT, Math.max(44, origT + dy))}px`;
            fab.style.right = 'auto'; fab.style.bottom = 'auto';
        });
        fab.addEventListener('pointerup', () => {
            if (!dragging) return;
            dragging = false;
            if (moved) {
                const rect = fab.getBoundingClientRect();
                const s = getSettings(); s.fabPos = { left: Math.round(rect.left), top: Math.round(rect.top) }; saveSettings();
            } else openModal('status');
        });
        fab.addEventListener('pointercancel', () => { dragging = false; });
    }

    const extMenu = document.getElementById('extensionsMenu');
    if (extMenu && !document.getElementById('stapi-extmenu-item')) {
        const item = document.createElement('div');
        item.id = 'stapi-extmenu-item';
        item.className = 'list-group-item flex-container flexGap5 interactable';
        item.innerHTML = '<span>🛡️</span><span>ST-API Sentinel</span>';
        item.addEventListener('click', () => openModal('status'));
        extMenu.appendChild(item);
    }
    updateFabDot();
}

export function mountUI() {
    mountFabAndMagicWand();

    onStateEvent('status-updated', () => { updateFabDot(); updateDrawerMini(); if (activeTab === 'status') renderStatusTab(); if (activeTab === 'forensics') renderForensicsTab(); if (activeTab === 'profiles') renderProfilesTab(); });
    onStateEvent('guard-updated', () => { updateFabDot(); if (activeTab === 'guard') renderGuardTab(); });
    onStateEvent('probes-updated', () => { updateFabDot(); updateDrawerMini(); if (activeTab === 'forensics') renderForensicsTab(); if (activeTab === 'profiles') renderProfilesTab(); });
    onStateEvent('busy-updated', ({ busy, label }) => { syncBusyDom(busy, label); });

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
            <div class="stapi-fb-head"><span id="stapi-fb-title">🛡️ Пойман сбой прокси</span><button type="button" class="stapi-btn xs" id="stapi-fb-close">✕</button></div>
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
                    <div class="stapi-subtitle">v${VERSION} · Умный радар · Удаление · Авто-апдейт</div>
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
                            <span>Радар, каналы и очередь</span>
                            <div class="stapi-btn-row">
                                <span class="stapi-badge muted" id="stapi-forensics-budget">$0 / $25</span>
                                <button type="button" class="stapi-btn xs" id="stapi-btn-bump-budget">+$25</button>
                                <button type="button" class="stapi-btn xs" id="stapi-btn-reset-spent">↺ $0</button>
                            </div>
                        </div>
                        <div class="stapi-input-row">
                            <input id="stapi-inp-model" class="stapi-input" list="stapi-catalog-datalist" placeholder="Модель или тап ниже..." autocomplete="off" />
                            <button type="button" class="stapi-btn sm" id="stapi-btn-add-queue">+ Очередь</button>
                            <datalist id="stapi-catalog-datalist"></datalist>
                        </div>
                        <div class="stapi-subtabs">
                            <button type="button" class="stapi-subtab active" data-stapi-chipsrc="radar">🎯 Радар</button>
                            <button type="button" class="stapi-subtab" data-stapi-chipsrc="profiles">Мои профили</button>
                            <button type="button" class="stapi-subtab" data-stapi-chipsrc="active24h">Активные 24ч</button>
                            <button type="button" class="stapi-subtab" data-stapi-chipsrc="catalog">Каталог (все)</button>
                        </div>
                        <div id="stapi-chip-filters-wrap" style="display:none;flex-direction:column;gap:6px;">
                            <div class="stapi-grid-2">
                                <select id="stapi-sel-chipch" class="stapi-select" style="min-height:32px;font-size:12px;"></select>
                                <label class="stapi-check-row"><input id="stapi-chk-aliveonly" type="checkbox" checked /><span>🟢 Только живые</span></label>
                            </div>
                        </div>
                        <div id="stapi-cat-search-wrap" style="display:none;flex-direction:column;gap:5px;">
                            <input id="stapi-inp-catfilter" class="stapi-input" placeholder="Фильтр (gemini, claude, deepseek, kimi)..." autocomplete="off" />
                            <label class="stapi-check-row"><input id="stapi-chk-hidejunk" type="checkbox" checked /><span>Скрыть мусор (FT / аудио / эмбеддинги / картинки)</span></label>
                        </div>
                        <div class="stapi-tags" style="justify-content:space-between;">
                            <span class="stapi-note" id="stapi-chip-count"></span>
                            <span class="stapi-note">🔌 профиль · 🙈 скрыть</span>
                        </div>
                        <div id="stapi-radar-wrap" style="display:flex;flex-direction:column;gap:7px;"></div>
                        <div class="stapi-chips" id="stapi-quick-chips" style="display:none;"></div>
                        <div class="stapi-btn-row">
                            <button type="button" class="stapi-btn sm" data-stapi-qpreset="core">+ Ядро 24/7</button>
                            <button type="button" class="stapi-btn sm" data-stapi-qpreset="morning">+ Утро</button>
                            <button type="button" class="stapi-btn sm" data-stapi-qpreset="watchdogs">+ Сторожки $0</button>
                        </div>
                        <label class="stapi-check-row"><input id="stapi-chk-skiprecent" type="checkbox" checked /><span>Пропускать недавно проверенные (&lt;30м)</span></label>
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
                                <button type="button" class="stapi-btn xs" id="stapi-btn-collapse-all">Свернуть</button>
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
                        <label class="stapi-check-row"><input id="stapi-g-fake200" type="checkbox" /><span>🚑 Ловить фейк-200 / пустые ответы</span></label>
                        <div class="stapi-field"><label for="stapi-g-fallback">Резервный профиль (24/7 или Opus 5.5)</label><select id="stapi-g-fallback" class="stapi-select"></select></div>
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
                        <div class="stapi-card-title"><span>🔄 Обновление расширения (без переустановки)</span><span class="stapi-badge muted">v${VERSION}</span></div>
                        <div class="stapi-note">Обходит баг слэша <code>/stapi-sentinel</code> в Neconyan. Сначала пробует чистый <code>git update</code>, при сбое — сам переустанавливает с GitHub URL.</div>
                        <div class="stapi-field">
                            <label for="stapi-inp-repourl">URL вашего GitHub-репозитория (заполняется 1 раз)</label>
                            <input id="stapi-inp-repourl" class="stapi-input" type="text" placeholder="https://github.com/ваш_ник/stapi-sentinel" />
                        </div>
                        <div class="stapi-btn-row">
                            <button type="button" class="stapi-btn sm" id="stapi-btn-check-upd">🔍 Проверить версию</button>
                            <button type="button" class="stapi-btn primary sm" id="stapi-btn-self-upd">🔄 Обновить сейчас</button>
                        </div>
                        <pre class="stapi-pre" id="stapi-upd-out">Нажмите «Проверить версию» или «Обновить сейчас» после заливки новых файлов на GitHub.</pre>
                    </div>

                    <div class="stapi-card">
                        <div class="stapi-card-title"><span>Интерфейс и подключение</span></div>
                        <label class="stapi-check-row"><input id="stapi-chk-showfab" type="checkbox" checked /><span>Показывать плавающую кнопку 🛡️ (можно перетаскивать)</span></label>
                        <div class="stapi-field"><label for="stapi-inp-gateway">Шлюз (Gateway URL)</label><input id="stapi-inp-gateway" class="stapi-input" type="text" placeholder="https://stapi.pw" /></div>
                        <div class="stapi-grid-2">
                            <div class="stapi-field"><label for="stapi-sel-cors">Режим CORS</label><select id="stapi-sel-cors" class="stapi-select"><option value="auto">Auto</option><option value="direct">Direct</option><option value="proxy">Proxy</option></select></div>
                            <div class="stapi-field"><label for="stapi-inp-budget">Лимит сессии ($)</label><input id="stapi-inp-budget" class="stapi-input" type="number" min="1" max="500" step="1" /></div>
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
                        <div class="stapi-card-title"><span>Экспорт и сброс</span></div>
                        <div class="stapi-btn-row">
                            <button type="button" class="stapi-btn primary sm" id="stapi-btn-copy-json">📋 Скопировать JSON</button>
                            <button type="button" class="stapi-btn sm" id="stapi-btn-dl-json">💾 Скачать JSON</button>
                            <button type="button" class="stapi-btn sm" id="stapi-btn-clear-session">Очистить ленту и $</button>
                            <button type="button" class="stapi-btn sm" id="stapi-btn-reset-ignored">Вернуть скрытые в Радаре (0)</button>
                            <button type="button" class="stapi-btn sm danger" id="stapi-btn-clear-marks">Сбросить 7-дн. метки</button>
                        </div>
                    </div>
                </div>
            </div>`;
        document.body.appendChild(modal);

        document.getElementById('stapi-modal-close')?.addEventListener('click', closeModal);
        document.getElementById('stapi-btn-refresh')?.addEventListener('click', handleRefreshStatus);
        document.getElementById('stapi-btn-stop-queue')?.addEventListener('click', () => { rt.queueStopRequested = true; toast('Останавливаю после текущей модели...', 'info'); });
        document.getElementById('stapi-btn-collapse-all')?.addEventListener('click', () => { rt.expandedProbeIds.clear(); renderForensicsTab(); });
        document.getElementById('stapi-btn-bump-budget')?.addEventListener('click', () => {
            const s = getSettings(); s.maxBudgetUsd = (Number(s.maxBudgetUsd) || 25) + 25; saveSettings();
            renderForensicsTab(); toast(`Лимит сессии: $${s.maxBudgetUsd}`, 'success');
        });
        document.getElementById('stapi-btn-reset-spent')?.addEventListener('click', () => {
            rt.sessionSpentUsd = 0; renderForensicsTab(); updateDrawerMini(); toast('Счётчик трат обнулён ($0)', 'info');
        });
        document.getElementById('stapi-btn-add-queue')?.addEventListener('click', () => {
            const inp = document.getElementById('stapi-inp-model');
            const m = String(inp?.value || '').trim();
            if (!m) { toast('Введите имя модели', 'warning'); return; }
            toggleQueueModel(m, true); inp.value = '';
        });
        document.getElementById('stapi-inp-catfilter')?.addEventListener('input', (ev) => { catalogFilter = String(ev.target.value || ''); renderForensicsTab(); });
        document.getElementById('stapi-chk-hidejunk')?.addEventListener('change', (ev) => { hideJunkCatalog = Boolean(ev.target.checked); renderForensicsTab(); });
        document.getElementById('stapi-chk-skiprecent')?.addEventListener('change', (ev) => { skipRecentInPresets = Boolean(ev.target.checked); });
        document.getElementById('stapi-chk-aliveonly')?.addEventListener('change', (ev) => { chipAliveOnly = Boolean(ev.target.checked); renderForensicsTab(); });
        document.getElementById('stapi-sel-chipch')?.addEventListener('change', (ev) => { chipChannelFilter = String(ev.target.value || 'all'); renderForensicsTab(); });

        document.getElementById('stapi-btn-cors-test')?.addEventListener('click', async () => {
            const out = document.getElementById('stapi-cors-diag-out');
            if (out) out.textContent = 'Проверяю рабочие эндпоинты stapi.pw...';
            const resTxt = await runCorsDiagnostic();
            if (out) out.textContent = resTxt;
        });

        document.getElementById('stapi-btn-check-upd')?.addEventListener('click', async () => {
            const out = document.getElementById('stapi-upd-out');
            if (out) out.textContent = 'Проверяю git-статус расширения...';
            try {
                const info = await getSelfExtensionInfo();
                const repoInp = document.getElementById('stapi-inp-repourl');
                if (repoInp && info.savedRepoUrl && !repoInp.value) repoInp.value = info.savedRepoUrl;
                const v = info.versionInfo;
                if (out) {
                    out.textContent = v
                        ? `Папка: ${info.folder} (global=${info.isGlobal})\nВетка: ${v.currentBranchName || '?'} · Коммит: ${v.currentCommitHash?.slice(0, 7) || '?'}\nСтатус: ${v.isUpToDate ? 'Актуальная версия ✓' : 'Доступно обновление! Нажмите «🔄 Обновить сейчас»'}\nRepo: ${v.remoteUrl || info.savedRepoUrl || 'не указан'}`
                        : `Папка: ${info.folder} (global=${info.isGlobal})\n/api/extensions/version не вернул git-метаданные — укажите URL репозитория выше и нажмите «🔄 Обновить сейчас».`;
                }
            } catch (err) {
                if (out) out.textContent = `Ошибка проверки: ${err?.message || err}`;
            }
        });

        document.getElementById('stapi-btn-self-upd')?.addEventListener('click', async () => {
            const out = document.getElementById('stapi-upd-out');
            const repoUrl = String(document.getElementById('stapi-inp-repourl')?.value || '').trim();
            if (out) out.textContent = 'Обновляю расширение...';
            try {
                const res = await runSelfUpdate(repoUrl);
                if (out) out.textContent = `[${res.method}] ${res.message}`;
                toast(res.message, res.ok ? 'success' : 'error');
                if (res.ok && !res.isUpToDate) {
                    if (window.confirm(`${res.message}\n\nПерезагрузить Neconyan прямо сейчас, чтобы применить новую версию?`)) {
                        window.location.reload();
                    }
                }
            } catch (err) {
                const msg = `Сбой обновления: ${err?.message || err}`;
                if (out) out.textContent = msg;
                toast(msg, 'error');
            }
        });

        modal.addEventListener('click', async (ev) => {
            const tabBtn = ev.target.closest('[data-stapi-tab]');
            if (tabBtn) { switchTab(tabBtn.dataset.stapiTab); return; }

            const stSub = ev.target.closest('[data-stapi-stsub]');
            if (stSub) { statusSubTab = stSub.dataset.stapiStsub; renderStatusTab(); return; }

            const perBtn = ev.target.closest('[data-stapi-period]');
            if (perBtn) { statPeriod = perBtn.dataset.stapiPeriod; renderStatusTab(); return; }

            const sortBtn = ev.target.closest('[data-stapi-topsort]');
            if (sortBtn) { topSort = sortBtn.dataset.stapiTopsort; renderStatusTab(); return; }

            const famBtn = ev.target.closest('[data-stapi-topfam]');
            if (famBtn) { topFamily = famBtn.dataset.stapiTopfam; renderStatusTab(); return; }

            const srcBtn = ev.target.closest('[data-stapi-chipsrc]');
            if (srcBtn) { chipSource = srcBtn.dataset.stapiChipsrc; renderForensicsTab(); return; }

            const rModeBtn = ev.target.closest('[data-stapi-rmode]');
            if (rModeBtn) { radarMode = rModeBtn.dataset.stapiRmode; renderForensicsTab(); return; }

            const ignBtn = ev.target.closest('[data-stapi-ignore-radar]');
            if (ignBtn) {
                const m = ignBtn.dataset.stapiIgnoreRadar;
                ignoreRadarModel(m);
                toast(`Скрыто из Радара: ${m}`, 'info');
                renderForensicsTab();
                return;
            }

            const pfBtn = ev.target.closest('[data-stapi-pfilter]');
            if (pfBtn) { probeFilter = pfBtn.dataset.stapiPfilter; renderForensicsTab(); return; }

            const prfFlt = ev.target.closest('[data-stapi-proffilter]');
            if (prfFlt) { profileFilter = prfFlt.dataset.stapiProffilter; renderProfilesTab(); return; }

            const pinBtn = ev.target.closest('[data-stapi-pin-prof]');
            if (pinBtn) { togglePinProfile(pinBtn.dataset.stapiPinProf); renderProfilesTab(); return; }

            const delProfBtn = ev.target.closest('[data-stapi-del-prof]');
            if (delProfBtn) {
                const prof = getAllProfiles().find((p) => p.id === delProfBtn.dataset.stapiDelProf);
                if (!prof) return;
                if (!window.confirm(`Удалить профиль Neconyan «${prof.name}» (${prof.model})?`)) return;
                try {
                    await deleteNeconyanProfile(prof.id);
                    toast(`Профиль «${prof.name}» удалён`, 'success');
                    renderProfilesTab();
                    if (activeTab === 'status') renderStatusTab();
                } catch (err) { toast(`Ошибка удаления: ${err?.message || err}`, 'error'); }
                return;
            }

            if (ev.target.closest('#stapi-btn-radar-top5')) {
                const top5 = buildDiscoveryRadar(radarMode).slice(0, 5);
                let added = 0;
                for (const c of top5) { if (!rt.probeQueue.includes(c.model)) { rt.probeQueue.push(c.model); added++; } }
                toast(added ? `Добавлено из радара: ${added}` : 'Топ-5 уже в очереди', 'info');
                renderForensicsTab();
                return;
            }

            const togProbe = ev.target.closest('[data-stapi-toggle-probe]');
            if (togProbe) {
                const id = togProbe.dataset.stapiToggleProbe;
                if (rt.expandedProbeIds.has(id)) rt.expandedProbeIds.delete(id); else rt.expandedProbeIds.add(id);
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
                if (p === 'clear') rt.probeQueue = [];
                else {
                    const list = p === 'core' ? CORE_247_MODELS : (p === 'morning' ? MORNING_MODELS : WATCHDOG_MODELS);
                    let skipped = 0;
                    for (const m of list) {
                        if (rt.probeQueue.includes(m)) continue;
                        if (skipRecentInPresets && getRecentTestInfo(m)?.isVeryRecent) { skipped++; continue; }
                        rt.probeQueue.push(m);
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
            if (runBtn) { await runTargetOrQueue(runBtn.dataset.stapiRun); return; }

            const createSilentBtn = ev.target.closest('[data-stapi-create-prof-silent]');
            if (createSilentBtn) {
                const m = createSilentBtn.dataset.stapiCreateProfSilent;
                try {
                    const res = await upsertNeconyanProfile(m, MODEL_ADVISORY[m]?.profName || `STAPI ${m}`, true);
                    if (res) {
                        toast(`Создан профиль: ${res.name}`, 'success');
                        if (activeTab === 'status') renderStatusTab();
                        if (activeTab === 'profiles') renderProfilesTab();
                    }
                } catch (err) { toast(`Ошибка: ${err?.message || err}`, 'error'); }
                return;
            }

            const createBtn = ev.target.closest('[data-stapi-create-prof]');
            if (createBtn) {
                try { const res = await upsertNeconyanProfile(createBtn.dataset.stapiCreateProf); if (res) { toast(`${res.updated ? 'Обновлён' : 'Создан'}: ${res.name}`, 'success'); renderForensicsTab(); } }
                catch (err) { toast(`Ошибка: ${err?.message || err}`, 'error'); }
                return;
            }

            if (ev.target.closest('#stapi-btn-sync-white')) { try { await syncMissingWhitelistProfiles(); renderProfilesTab(); } catch (err) { toast(`Ошибка: ${err?.message || err}`, 'error'); } return; }
            if (ev.target.closest('#stapi-btn-fix-all')) { try { await fixAllBrokenProfiles(); renderProfilesTab(); } catch (err) { toast(`Ошибка: ${err?.message || err}`, 'error'); } return; }

            const fixProfBtn = ev.target.closest('[data-stapi-fix-prof]');
            if (fixProfBtn) {
                const prof = getAllProfiles().find((p) => p.id === fixProfBtn.dataset.stapiFixProf);
                if (prof) {
                    try { await upsertNeconyanProfile(prof.model, prof.name, true); toast(`Починен: ${prof.name}`, 'success'); renderProfilesTab(); }
                    catch (err) { toast(`Ошибка: ${err?.message || err}`, 'error'); }
                }
                return;
            }

            const setFbBtn = ev.target.closest('[data-stapi-set-fb]');
            if (setFbBtn) {
                const name = setFbBtn.dataset.stapiSetFb;
                const prof = getAllProfiles().find((p) => p.name === name);
                if (prof && MODEL_ADVISORY[prof.model]?.tier && !['24/7', 'claude'].includes(MODEL_ADVISORY[prof.model].tier)) {
                    if (!window.confirm(`«${name}» (${prof.model}) — НЕ 24/7 модель. Всё равно поставить в резерв?`)) return;
                }
                const s = getSettings(); s.guard.fallbackProfile = name; saveSettings();
                toast(`Резерв Fallback: ${name}`, 'success'); renderProfilesTab();
                return;
            }

            const copyProfBtn = ev.target.closest('[data-stapi-copy-prof]');
            if (copyProfBtn) {
                const prof = getAllProfiles().find((p) => p.id === copyProfBtn.dataset.stapiCopyProf);
                if (prof) { const ok = await copyTextSafely(JSON.stringify(prof, null, 2)); toast(ok ? `JSON «${prof.name}» скопирован` : 'Не удалось', ok ? 'success' : 'warning'); }
                return;
            }

            const selBtn = ev.target.closest('[data-stapi-select-prof]');
            if (selBtn) {
                const name = selBtn.dataset.stapiSelectProf;
                const ctx = getCtx();
                if (name && ctx?.executeSlashCommandsWithOptions) {
                    await ctx.executeSlashCommandsWithOptions(`/profile ${name}`);
                    toast(`Выбран профиль: ${name}`, 'success');
                    if (activeTab === 'status') renderStatusTab();
                    if (activeTab === 'profiles') renderProfilesTab();
                    if (activeTab === 'forensics') renderForensicsTab();
                }
                return;
            }

            const testBtn = ev.target.closest('[data-stapi-test-prof]');
            if (testBtn && !rt.isBusy) {
                rt.isBusy = true; syncBusyDom(true, 'Тест профиля...'); renderProfilesTab();
                try {
                    const res = await runNativeProfileQuickTest(testBtn.dataset.stapiTestProf);
                    toast(`${res.profile_name}: ${res.summary.diagnosis}`, res.summary.diagnosis === 'OK' ? 'success' : 'warning');
                    switchTab('forensics');
                } catch (err) { toast(`Сбой: ${err?.message || err}`, 'error'); }
                finally { rt.isBusy = false; syncBusyDom(false); renderProfilesTab(); renderForensicsTab(); }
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

        document.getElementById('stapi-btn-clear-glog')?.addEventListener('click', () => { rt.guardEvents = []; renderGuardTab(); updateFabDot(); toast('Журнал очищен', 'info'); });

        document.getElementById('stapi-btn-save-cfg')?.addEventListener('click', () => {
            const s = getSettings();
            s.gatewayUrl = normalizeGateway(document.getElementById('stapi-inp-gateway')?.value);
            s.repoUrl = String(document.getElementById('stapi-inp-repourl')?.value || '').trim();
            s.corsMode = document.getElementById('stapi-sel-cors')?.value || 'auto';
            s.showFab = Boolean(document.getElementById('stapi-chk-showfab')?.checked);
            const maxB = Number(document.getElementById('stapi-inp-budget')?.value);
            if (Number.isFinite(maxB) && maxB >= 1) s.maxBudgetUsd = maxB;
            setApiKey(document.getElementById('stapi-inp-key')?.value || '', Boolean(document.getElementById('stapi-chk-remember')?.checked));
            saveSettings(); applyFabVisibilityAndPos(); toast('Настройки сохранены', 'success');
        });

        document.getElementById('stapi-btn-clear-key')?.addEventListener('click', () => { setApiKey('', false); renderSettingsTab(); toast('Ключ очищен', 'info'); });
        document.getElementById('stapi-btn-clear-session')?.addEventListener('click', () => {
            rt.sessionProbes = []; rt.sessionSpentUsd = 0; rt.expandedProbeIds.clear();
            const s = getSettings(); s.lastProbeResult = null; saveSettings();
            renderForensicsTab(); updateDrawerMini(); toast('Лента проб и счётчик $ очищены', 'info');
        });
        document.getElementById('stapi-btn-reset-ignored')?.addEventListener('click', () => {
            const s = getSettings(); s.ignoredRadarModels = []; saveSettings();
            renderSettingsTab(); renderForensicsTab(); toast('Скрытые модели возвращены в Радар', 'info');
        });
        document.getElementById('stapi-btn-clear-marks')?.addEventListener('click', () => {
            if (!window.confirm('Сбросить 7-дневный кэш подлинности всех моделей?')) return;
            const s = getSettings(); s.testedModels = {}; saveSettings();
            renderForensicsTab(); renderStatusTab(); toast('7-дневный кэш сброшен', 'info');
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
