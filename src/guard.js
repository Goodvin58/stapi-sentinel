import { MODEL_ADVISORY, POOL85_MODELS, POOL100_MODELS } from './config.js';
import {
    rt,
    getCtx,
    getSettings,
    toast,
    logGuardEvent,
    ensurePoolDayFresh,
    getActiveConnectionInfo,
    isNoImgModel,
    getLatestReport,
} from './state.js';

let fallbackHideTimer = null;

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

// 1. Pre-Flight Interceptor (registered via manifest.json generate_interceptor)
export async function interceptGeneration(chat, contextSize, abort, type) {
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
                logGuardEvent('err', `БЛОК (ЧС): ${model}`, adv.note);
                toast(`🛡️ Отменено! ${msg}`, 'error');
                return;
            }
            logGuardEvent('warn', `Внимание (ЧС): ${model}`, adv.note);
            toast(`⚠️ ${msg}`, 'warning');
        }

        ensurePoolDayFresh();
        if (g.burnedPoolMode !== 'off') {
            const livePools = getLatestReport()?.status_snapshot?.pools;
            const meta = s.lastStatusMeta;
            const metaSameUtcDay = meta?.ts && String(meta.ts).slice(0, 10) === new Date().toISOString().slice(0, 10);
            const is85Dead = POOL85_MODELS.has(model) && (rt.runtimePoolDead.pool85 || livePools?.pool85?.state === 'dead' || (metaSameUtcDay && meta.pool85 === 'dead'));
            const is100Dead = POOL100_MODELS.has(model) && (rt.runtimePoolDead.pool100 || livePools?.pool100?.state === 'dead' || (metaSameUtcDay && meta.pool100 === 'dead'));
            if (is85Dead || is100Dead) {
                const poolName = is85Dead ? '$85-пул' : '100M-пул';
                const reason = `${poolName} сегодня уже словил сбой (402/429)!`;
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
            logGuardEvent('err', `БЛОК (NO IMG): ${model}`, 'В чате есть картинки — модель бьёт платный 403.');
            toast(`🛡️ Отменено! В чате картинки, а ${model} бьёт 403!`, 'error');
            return;
        }

        if (g.contextMode !== 'off' && adv?.maxCtx) {
            const estTok = estimateTokensFromPromptMessages(chat);
            const effectiveTok = Math.min(estTok, Number(contextSize) || estTok);
            if (effectiveTok > adv.maxCtx * 1.05) {
                const reason = `Контекст ~${Math.round(effectiveTok / 1000)}k > ${Math.round(adv.maxCtx / 1000)}k для ${model}.`;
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
}

// 2. Prompt Ready Hook: silent inline-image stripping on NO-IMG models
export function handlePromptReady(eventData) {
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
                const kept = m.content.filter((part) => {
                    if (part?.type === 'image_url' || part?.type === 'image') { stripped++; return false; }
                    return true;
                });
                if (kept.length !== m.content.length) {
                    m.content = kept.length ? kept : [{ type: 'text', text: '[Inline image stripped for NO-IMG model by ST-API Sentinel]' }];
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
                const detail = `Промпт ~${Math.round(estTok / 1000)}k > ${Math.round(adv.maxCtx / 1000)}k для ${model}.`;
                logGuardEvent('warn', `Большой промпт (${model})`, detail);
                toast(`⚠️ ${detail}`, 'warning');
            }
        }
    } catch (err) {
        console.warn('[ST-API Sentinel] Prompt hook error:', err);
    }
}

export function showFallbackBanner(title, detail, fallbackName) {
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

export function hideFallbackBanner() {
    document.getElementById('stapi-fallback-bar')?.classList.remove('open');
    clearTimeout(fallbackHideTimer);
}

export async function executeFallbackAction(regenerate) {
    hideFallbackBanner();
    const ctx = getCtx();
    if (!ctx?.executeSlashCommandsWithOptions) { toast('Команда переключения недоступна', 'error'); return; }
    const fbName = String(getSettings().guard?.fallbackProfile || 'Normal').trim();
    try {
        if (regenerate) {
            rt.autoFallbackInFlight = true;
            await ctx.executeSlashCommandsWithOptions(`/del 1 | /profile ${fbName} | /trigger`);
            logGuardEvent('ok', `Fallback → ${fbName}`, 'Сбой удалён, переключено на резерв, перегенерация.');
            toast(`🔄 Переключено на «${fbName}», перегенерирую...`, 'info');
        } else {
            await ctx.executeSlashCommandsWithOptions('/del 1');
            logGuardEvent('ok', 'Сбой удалён', 'Мусорный ответ удалён из чата.');
            toast('🗑️ Сбойный ответ удалён', 'info');
        }
    } catch (err) {
        toast(`Ошибка Fallback: ${err?.message || err}`, 'error');
    } finally {
        setTimeout(() => { rt.autoFallbackInFlight = false; }, 10000);
    }
}

// 3. Live Fake-200 & Empty-200 Catcher
export async function handleMessageReceived(messageId) {
    try {
        const g = getSettings().guard;
        if (!g?.enabled || !g?.fake200Catcher) return;
        const chat = getCtx()?.chat;
        if (!Array.isArray(chat)) return;
        const msg = typeof messageId === 'number' ? chat[messageId] : chat[chat.length - 1];
        if (!msg || msg.is_user || msg.is_system) return;
        const { model, isStapi } = getActiveConnectionInfo();
        if (!isStapi) return;

        const txt = String(msg.mes || '');
        const low = txt.toLowerCase();
        let issue = null;

        if (low.includes('<!-- oai-proxy-error -->')) {
            if (low.includes('no keys available') || low.includes('proxy_no_keys_available')) issue = { code: 'PROXY_ERR_NO_KEYS_402', detail: 'Пул ключей пуст (402 фейк-200).' };
            else if (low.includes('images are not permitted')) issue = { code: 'PROXY_ERR_NO_IMAGES', detail: 'Прокси отклонил картинки (фейк-200 403).' };
            else if (low.includes('quota') || low.includes('limit') || low.includes('429')) issue = { code: 'PROXY_ERR_POOL_429', detail: 'Лимит апстрима (фейк-200 429).' };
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
            if (POOL85_MODELS.has(model)) rt.runtimePoolDead.pool85 = true;
            if (POOL100_MODELS.has(model)) rt.runtimePoolDead.pool100 = true;
        }
        logGuardEvent('err', `${issue.code} (${model || 'unknown'})`, issue.detail);
        const fbName = String(g.fallbackProfile || 'Normal').trim();
        if (g.autoFallback && !rt.autoFallbackInFlight && fbName) {
            toast(`🛡️ Пойман ${issue.code} — авто-переключение на «${fbName}»!`, 'warning');
            await executeFallbackAction(true);
        } else {
            showFallbackBanner(`🛡️ Сбой: ${issue.code} (${model || 'stapi'})`, issue.detail, fbName);
        }
    } catch (err) {
        console.warn('[ST-API Sentinel] MESSAGE_RECEIVED error:', err);
    }
}
