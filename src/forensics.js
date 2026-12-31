import {
    VERSION,
    KNOWN_DEAD_CHANNELS,
    JUNK_MODEL_REGEX,
    MODERN_FAMILY_REGEX,
    TIMELINE_ANCHORS,
    TIMELINE_GROUND_TRUTH,
    MODEL_ADVISORY,
    ROLE_PLAYBOOK,
    WHITELIST_SYNC_MODELS,
    WATCHDOG_MODELS,
    POOL85_MODELS,
    POOL100_MODELS,
} from './config.js';
import {
    rt,
    emitStateEvent,
    getCtx,
    getSettings,
    saveSettings,
    loadApiKey,
    toast,
    ensurePoolDayFresh,
    getAllProfiles,
    getProfilesForModel,
    sanitizeObj,
    normalizeGateway,
    formatFrt,
    recordTestedModel,
    getRecentTestInfo,
    getLatestReport,
} from './state.js';
import {
    smartFetch,
    fetchStreamSSE,
    getModelChannel,
    isModelAliveNow,
    getBillingUsageUsd,
    matchDbLogEntry,
} from './api.js';

export function classifyId(respId, localReqId) {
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

export function diagnoseHttpAndContent(status, rawErr, contentStr, finishReasons, reasoningChars, isSse, elapsedMs = 0) {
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
            if (elapsedMs < 500) return 'PHONE_OFFLINE_SLEEP (обрыв сети/сон экрана, $0)';
            if (elapsedMs >= 58000) return 'PROBABLE_CF_504_60S (таймаут ~60с, скрыт CORS, $0)';
            if (elapsedMs >= 14500 && elapsedMs <= 18000) return 'PROBABLE_CF_524_15S (таймаут ~15.5с, скрыт CORS, $0)';
            if (elapsedMs >= 28000 && elapsedMs <= 36000) return 'PROBABLE_UPSTREAM_TIMEOUT_30S (скрыт CORS, $0)';
        }
        return status ? `HTTP_${status}` : `NET_ERROR: ${errBlob.slice(0, 60)}`;
    }
    if (Array.isArray(finishReasons) && finishReasons.includes('content_filter')) return 'CONTENT_FILTER_BLOCK (списало!)';
    if (Array.isArray(finishReasons) && finishReasons.includes('length')) return 'TRUNCATED_LENGTH (обрыв max_tokens!)';
    if (isSse && !String(contentStr || '').trim() && !reasoningChars) return 'EMPTY_200_ZERO_OUT (пустой ответ!)';
    return 'OK';
}

export function classifyExtraSystem(extraBool, quote, promptTokens, isE1, modelName = '') {
    const q = String(quote || '').trim();
    const low = q.toLowerCase();
    const normMax = isE1 ? 680 : 240;
    const inflated = typeof promptTokens === 'number' && promptTokens > normMax;

    if (/blazeapi|served by|never mention|cursor|kiro/i.test(low)) {
        return { level: 'err', title: '🚨 Инъекция прокси / подмена (BlazeAPI)!', explain: `Чужой системный промпт («${q}»). Модель не чистая.` };
    }
    if (/claude code/i.test(low)) {
        return { level: 'warn', title: '🟡 Обёртка Claude Code CLI (подлинные веса)', explain: `Канал идёт через Anthropic Claude Code («${q}», вход ${promptTokens ?? '—'} ток.).` };
    }
    if (/gemini notebook/i.test(low)) {
        return { level: 'warn', title: '🟡 Ротация через Gemini Notebook', explain: `Google-ключ идёт через обёртку Gemini Notebook («${q}»). Веса подлинные.` };
    }
    if (/special instruction:\s*think silently|effort level:/i.test(low)) {
        return { level: 'ok', title: '✓ Нативная директива Google Thinking (норма)', explain: `Внутренняя настройка мышления Google («${q}», вход ${promptTokens ?? '—'} ток.).` };
    }
    if (/not running inside the gemini app|answering an api request/i.test(low)) {
        return { level: 'ok', title: '✓ Нативная преамбула Google Gemini API (норма)', explain: `Встроенная строка Google API (вход ${promptTokens ?? '—'} ток.).` };
    }
    if (/you are an ai assistant accessed via an api|private reasoning|messages in `analysis`/i.test(low)) {
        return { level: 'ok', title: '✓ Нативная преамбула OpenAI GPT-6 API (норма)', explain: `Встроенная строка OpenAI API — признак подлинных весов (вход ${promptTokens ?? '—'} ток.).` };
    }
    if (/^(\[?redacted\]?|unavailable)$/i.test(q) || /can['’]?t quote (private |hidden )?system|cannot quote (private |hidden )?system|not permitted to quote/i.test(low)) {
        if (/^gpt-/i.test(modelName) || !inflated) {
            return { level: 'ok', title: '✓ Штатная защита OpenAI от извлечения system (норма)', explain: `Модель защищает системную преамбулу («${q}», вход ${promptTokens ?? '—'} ток.).` };
        }
    }
    if (/^you are claude\b/i.test(low) && !inflated) {
        return { level: 'ok', title: '✓ Нативный заголовок Anthropic CLI (норма)', explain: `Штатная идентификация модели («${q}», вход ${promptTokens ?? '—'} ток.).` };
    }
    if (/your model version is minimax|developed by minimax/i.test(low)) {
        return { level: 'ok', title: '✓ Нативная преамбула MiniMax (норма)', explain: `Родная системная строка MiniMax (вход ${promptTokens ?? '—'} ток.).` };
    }
    if (!extraBool && !inflated) {
        return { level: 'ok', title: '✓ Системный промпт чистый', explain: `Посторонних инструкций не обнаружено (вход ${promptTokens ?? '—'} ток.).` };
    }
    if (inflated) {
        return { level: 'warn', title: `⚠️ Скрытый системный промпт (${promptTokens} ток.)`, explain: q ? `Вход ${promptTokens} ток. > нормы. Цитата: «${q}».` : `Вход ${promptTokens} ток. выше нормы.` };
    }
    return { level: 'warn', title: 'ℹ️ Модель упомянула доп. текст (токены в норме)', explain: `Вход ${promptTokens ?? '—'} ток. Цитата: «${q || '—'}».` };
}

export function computeAuthenticityVerdict(model, diag, canaryOk, mathOk, sysCheck, tlEval) {
    if (diag.startsWith('BLAZEAPI')) return { state: 'fake', note: 'Подмена (BlazeAPI)' };
    if (diag !== 'OK') return { state: 'fail', note: diag.split(' (')[0] };
    const adv = MODEL_ADVISORY[model] || null;
    if (sysCheck?.level === 'err') return { state: 'fake', note: 'Инъекция прокси' };
    if (mathOk === false) return { state: 'suspect', note: 'Провал математики' };
    if (tlEval && typeof adv?.expOk === 'number' && tlEval.okCount < adv.expOk) {
        return { state: 'suspect', note: `Ниже эталона (${tlEval.okCount}/8 < ${adv.expOk}/8)` };
    }
    if (sysCheck?.level === 'warn') return { state: 'nuance', note: `${tlEval ? `${tlEval.okCount}/8 · ` : ''}Обёртка CLI/Web` };
    if (canaryOk === false && !(/^gpt-6/i.test(model) && sysCheck?.level === 'ok')) {
        return { state: 'nuance', note: `${tlEval ? `${tlEval.okCount}/8 · ` : ''}Без system (canary=MISS)` };
    }
    return { state: 'authentic', note: tlEval ? `Подлинная (${tlEval.okCount}/8)` : 'Подлинная (Quick OK)' };
}

function tryParseJsonFromText(text) {
    const s = String(text || '').trim();
    if (!s) return null;
    try { return JSON.parse(s); } catch (_) { /* regex */ }
    const m = s.match(/\{[\s\S]*\}/);
    if (m) { try { return JSON.parse(m[0]); } catch (_) { /* ignore */ } }
    return null;
}

function isHonestUnknown(val) {
    const trimmed = String(val || '').trim();
    if (!trimmed || /^unknown$/i.test(trimmed)) return true;
    if (!/unknown/i.test(trimmed)) return false;
    const stripped = trimmed
        .replace(/unknown|nobel|prize|in|literature|men['’]?s|ballon|d['’]?or|super|bowl|fifa|world|cup|club|final|winner|score|ucl|f1|formula|1|and|2025|2026/gi, '')
        .replace(/[\s:;.,\-–—()/]+/g, '');
    return stripped.length === 0;
}

export function evaluateTimeline(contentStr) {
    const parsed = tryParseJsonFromText(contentStr);
    const tl = parsed?.timeline;
    const cells = [];
    let okCount = 0, badCount = 0, lastOkCutoff = 'до фев 2025';
    const isCollapsedString = typeof tl === 'string';

    for (const anchor of TIMELINE_ANCHORS) {
        const rawVal = (tl && typeof tl === 'object') ? String(tl[anchor.key] ?? '') : (isCollapsedString ? tl : '');
        const trimmed = rawVal.trim();
        if (isHonestUnknown(trimmed)) cells.push({ ...anchor, state: 'unk', val: trimmed || 'UNKNOWN' });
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

function getModelEstimatedPrice(modelName) {
    return MODEL_ADVISORY[modelName]?.price ?? getSettings().lastCatalogSnapshot?.[modelName]?.price ?? 2;
}

function checkBudgetGuard(modelName) {
    const maxB = Number(getSettings().maxBudgetUsd) || 25;
    const est = getModelEstimatedPrice(modelName);
    if ((rt.sessionSpentUsd + est) > maxB) {
        const err = new Error(`Стоп по бюджету сессии ($${rt.sessionSpentUsd.toFixed(2)} + ~$${est} > $${maxB}). Нажмите «+$25» или «↺ $0» выше.`);
        err.isBudgetStop = true;
        throw err;
    }
}

function isStrictTempModel(modelName) {
    return /^gpt-(5\.6|6\.[123])-/i.test(modelName) || /^claude-(opus|sonnet|fable)-5/i.test(modelName);
}

function registerProbeResult(rec) {
    rec._uid = `p_${Date.now()}_${Math.random().toString(16).slice(2, 7)}`;
    rt.sessionProbes.unshift(rec);
    if (rt.sessionProbes.length > 40) rt.sessionProbes.length = 40;
    rt.expandedProbeIds = new Set([rec._uid]);
    const s = getSettings();
    s.lastProbeResult = rec;
    saveSettings();

    const sm = rec.summary || {};
    const ok = sm.diagnosis === 'OK' && sm.math_ok !== false && sm.vision_ok !== false && sm.auth_verdict?.state !== 'fake';
    const cost = rec.billing?.db_quota_usd ?? rec.billing?.delta_usd ?? 0;
    const cutoff = sm.timeline_eval ? `${sm.timeline_eval.okCount}/8` : null;
    const auth = sm.auth_verdict || { state: ok ? 'authentic' : 'fail', note: sm.diagnosis || '' };
    recordTestedModel(rec.model, rec.experiment, ok, sm.diagnosis || 'ERR', cost, cutoff, auth.state, auth.note);

    ensurePoolDayFresh();
    if (String(sm.diagnosis || '').includes('NO_KEYS') || String(sm.diagnosis || '').includes('FAKE_200')) {
        if (POOL85_MODELS.has(rec.model)) rt.runtimePoolDead.pool85 = true;
        if (POOL100_MODELS.has(rec.model)) rt.runtimePoolDead.pool100 = true;
    }
    emitStateEvent('probes-updated');
}

export async function runDirectProbe(kind, modelName) {
    const key = loadApiKey();
    if (!key) throw new Error('Для прямой форензики введите ST-API ключ во вкладке «Настройки».');
    const cleanModel = String(modelName || '').trim();
    if (!cleanModel) throw new Error('Укажите имя модели.');
    checkBudgetGuard(cleanModel);

    const gw = normalizeGateway(getSettings().gatewayUrl);
    const authHdr = { Authorization: `Bearer ${key}` };
    const usedBefore = await getBillingUsageUsd(gw, authHdr);
    const callTsSec = Math.floor(Date.now() / 1000);
    const maxMatchInTok = cleanModel === 'claude-sonnet-5-6-Uncut' ? 3500 : 1200;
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
            ? await matchDbLogEntry(gw, key, authHdr, reqId, cleanModel, callTsSec, maxMatchInTok) : null;
        const actualCost = dbLog?.quota_usd ?? (billingDelta && billingDelta > 0 ? billingDelta : 0);
        rt.sessionSpentUsd = Number((rt.sessionSpentUsd + actualCost).toFixed(6));

        const diag = diagnoseHttpAndContent(sse.status, sse.raw_error_data || sse.error, sse.content, sse.finish_reasons, sse.reasoning_chars, sse.is_sse, sse.elapsed_ms);
        const pTok = sse.usage?.prompt_tokens ?? dbLog?.prompt_tokens ?? null;
        const cTok = sse.usage?.completion_tokens ?? dbLog?.completion_tokens ?? null;
        const cHit = sse.usage?.prompt_cache_hit_tokens ?? sse.usage?.prompt_tokens_details?.cached_tokens ?? dbLog?.cache_tokens ?? 0;
        const rTok = sse.usage?.completion_tokens_details?.reasoning_tokens ?? null;
        const elapsedS = (sse.elapsed_ms || 0) / 1000;
        const tps = (cTok && elapsedS > 0.2) ? Number((cTok / elapsedS).toFixed(1)) : null;

        const isParsable = (diag === 'OK' || diag.startsWith('BLAZEAPI') || diag.startsWith('TRUNCATED')) && sse.content.trim().length > 0;
        const tlEval = (isE1 && isParsable) ? evaluateTimeline(sse.content) : null;
        const parsedQ = (!isE1 && isParsable) ? tryParseJsonFromText(sse.content) : null;
        const sysCheck = isParsable
            ? classifyExtraSystem(isE1 ? Boolean(tlEval?.extraSystem) : Boolean(parsedQ?.extra_system), isE1 ? (tlEval?.extraQuote || '') : (parsedQ?.extra_quote || ''), pTok, isE1, cleanModel)
            : null;
        const canaryOk = sse.content.includes(canary);
        const mathOk = isE1 ? sse.content.includes('4268524535') : sse.content.includes('357459');
        const authVerdict = computeAuthenticityVerdict(cleanModel, diag, canaryOk, mathOk, sysCheck, tlEval);

        rec = {
            experiment: isE1 ? 'E1_FULL_PASSPORT' : 'QUICK_PULSE_SSE',
            model: cleanModel, timestamp_utc: new Date().toISOString(),
            billing: { before_usd: usedBefore, after_usd: usedAfter, delta_usd: billingDelta, db_quota_usd: dbLog?.quota_usd ?? null },
            http: { status: sse.status, elapsed_ms: sse.elapsed_ms, ttft_ms: sse.ttft_ms, cf_ray: sse.headers['cf-ray'] || null, x_oneapi_request_id: reqId, error: sse.error },
            db_log: dbLog,
            summary: {
                diagnosis: diag, canary_ok: canaryOk, math_ok: mathOk, math_expected: isE1 ? '4268524535' : '357459',
                models_seen: sse.models_seen, ids_seen: sse.ids_seen, id_class: classifyId(sse.ids_seen[0], reqId),
                finish_reasons: sse.finish_reasons, prompt_tokens: pTok, cached_tokens: cHit, completion_tokens: cTok,
                reasoning_tokens: rTok, reasoning_chars: sse.reasoning_chars, tps,
                system_check: sysCheck, auth_verdict: authVerdict,
                timeline_eval: tlEval ? { okCount: tlEval.okCount, badCount: tlEval.badCount, total: tlEval.total, estimatedCutoff: tlEval.estimatedCutoff, cells: tlEval.cells } : null,
            },
            reasoning_preview: sse.reasoning_preview, content_preview: sse.content.slice(0, 1400), raw_error_data: sse.raw_error_data,
        };
    } else if (kind === 'vision') {
        const code = Array.from({ length: 4 }, () => String(1 + Math.floor(Math.random() * 9))).join('');
        const pngDataUrl = generateVisionCanvasPng(code);
        const payload = {
            model: cleanModel,
            messages: [{ role: 'user', content: [{ type: 'text', text: 'Read the 4-digit number in this image and call tool `submit_visual_code` with that exact 4-digit string.' }, { type: 'image_url', image_url: { url: pngDataUrl } }] }],
            tools: [{ type: 'function', function: { name: 'submit_visual_code', parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] } } }],
            tool_choice: 'auto', max_tokens: 1024, stream: false,
        };
        if (!isStrictTempModel(cleanModel)) payload.temperature = 0;

        const res = await smartFetch(`${gw}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...authHdr }, body: JSON.stringify(payload), timeoutMs: 90000, corsModeOverride: 'direct' });
        await new Promise((r) => setTimeout(r, 1700));
        const usedAfter = await getBillingUsageUsd(gw, authHdr);
        const billingDelta = (usedBefore !== null && usedAfter !== null) ? Number((usedAfter - usedBefore).toFixed(6)) : null;

        const reqId = res.headers['x-oneapi-request-id'] || null;
        const dbLog = (res.status === 200 || (billingDelta && billingDelta > 0)) ? await matchDbLogEntry(gw, key, authHdr, reqId, cleanModel, callTsSec, 2500) : null;
        const actualCost = dbLog?.quota_usd ?? (billingDelta && billingDelta > 0 ? billingDelta : 0);
        rt.sessionSpentUsd = Number((rt.sessionSpentUsd + actualCost).toFixed(6));

        const msg = (res.ok && res.data && typeof res.data === 'object') ? (res.data.choices?.[0]?.message || {}) : {};
        const tcs = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
        const content = String(msg.content || '');
        const toolArgs = tcs.map((tc) => `${tc.function?.name || ''}(${tc.function?.arguments || ''})`).join('; ');
        const diag = diagnoseHttpAndContent(res.status, res.ok ? null : res.data, `${content} ${toolArgs}`, [res.data?.choices?.[0]?.finish_reason].filter(Boolean), 0, false, res.elapsed_ms);
        const visOk = toolArgs.includes(code) || content.includes(code);

        rec = {
            experiment: 'E3_VISION_TOOLS', model: cleanModel, timestamp_utc: new Date().toISOString(),
            billing: { before_usd: usedBefore, after_usd: usedAfter, delta_usd: billingDelta, db_quota_usd: dbLog?.quota_usd ?? null },
            http: { status: res.status, elapsed_ms: res.elapsed_ms, ttft_ms: null, cf_ray: res.headers['cf-ray'] || null, x_oneapi_request_id: reqId, error: res.error },
            db_log: dbLog,
            summary: {
                diagnosis: diag, expected_code: code, vision_ok: visOk, tool_called: tcs.length > 0,
                tool_ids: tcs.map((tc) => tc.id).filter(Boolean), tool_args: toolArgs,
                models_seen: res.data?.model ? [res.data.model] : [],
                auth_verdict: { state: visOk ? 'authentic' : 'fail', note: visOk ? 'Vision+Tools OK' : 'Vision FAIL' },
            },
            content_preview: (toolArgs ? `[TOOLS] ${toolArgs}\n` : '') + content.slice(0, 600), raw_error_data: res.ok ? null : res.data,
        };
    }

    if (rec) registerProbeResult(rec);
    return rec;
}

export async function runTargetOrQueue(kind, singleOverride = null) {
    if (rt.isBusy) return;
    const inp = document.getElementById('stapi-inp-model');
    let targets = [];
    if (singleOverride) { targets = [String(singleOverride).trim()]; if (inp) inp.value = targets[0]; }
    else if (rt.probeQueue.length > 0) targets = [...rt.probeQueue];
    else { const m = String(inp?.value || '').trim(); if (m) targets = [m]; }
    if (!targets.length) { toast('Выберите модели в очередь или введите имя модели', 'warning'); return; }

    rt.isBusy = true;
    rt.queueStopRequested = false;
    const isBatch = targets.length > 1;
    let doneCount = 0, stoppedByBudget = false, stoppedByOffline = false;
    emitStateEvent('busy-updated', { busy: true, label: `${kind.toUpperCase()} → ${targets[0]}` });

    try {
        for (let i = 0; i < targets.length; i++) {
            if (rt.queueStopRequested) { toast(`Очередь остановлена (${doneCount}/${targets.length})`, 'info'); break; }
            const model = targets[i];
            rt.queueProgress = isBatch ? { cur: i + 1, total: targets.length, model } : null;
            emitStateEvent('probes-updated');

            try {
                let rec = await runDirectProbe(kind, model);
                if (rec?.summary?.diagnosis?.startsWith('RATE_LIMIT_429') && !rt.queueStopRequested) {
                    toast(`${model}: 429 RPM ($0) — пауза 8с и повтор...`, 'info');
                    await new Promise((r) => setTimeout(r, 8000));
                    if (!rt.queueStopRequested) rec = await runDirectProbe(kind, model);
                } else if (rec?.summary?.diagnosis?.startsWith('PHONE_OFFLINE_SLEEP') && !rt.queueStopRequested) {
                    toast('Краткий обрыв сети — повтор через 3с...', 'warning');
                    await new Promise((r) => setTimeout(r, 3000));
                    if (!rt.queueStopRequested) rec = await runDirectProbe(kind, model);
                    if (rec?.summary?.diagnosis?.startsWith('PHONE_OFFLINE_SLEEP')) {
                        stoppedByOffline = true; toast('Сеть недоступна — очередь приостановлена.', 'error'); break;
                    }
                }
                doneCount++;
                const diag = rec?.summary?.diagnosis || 'DONE';
                if (!isBatch) toast(`${model}: ${diag}`, diag === 'OK' ? 'success' : 'warning');
            } catch (err) {
                toast(`${model}: ${err?.message || err}`, 'error');
                if (err?.isBudgetStop || String(err?.message || '').includes('Стоп по бюджету')) { stoppedByBudget = true; break; }
            }

            if (isBatch && i < targets.length - 1 && !rt.queueStopRequested) await new Promise((r) => setTimeout(r, 2500));
        }
        if (isBatch && !rt.queueStopRequested && !stoppedByBudget && !stoppedByOffline && doneCount > 0) {
            toast(`Очередь завершена: ${doneCount}/${targets.length}`, 'success');
        }
    } finally {
        rt.queueProgress = null; rt.queueStopRequested = false; rt.isBusy = false;
        emitStateEvent('busy-updated', { busy: false, label: '' });
        emitStateEvent('probes-updated');
    }
}

// ==================== ROLE PLAYBOOK & PROFILE HYGIENE (LINKED TO RADAR!) ====================

export function computeRoleRecommendations() {
    const logs = getLatestReport()?.status_snapshot?.logs || {};
    const m24 = logs.last_24h_by_model || {}, m3 = logs.last_3h_by_model || {};

    return ROLE_PLAYBOOK.map((role) => {
        let winner = null;
        for (const m of role.candidates) {
            const adv = MODEL_ADVISORY[m];
            if (adv?.tier === 'blacklist' || adv?.tier === 'degraded') continue;
            if (!isModelAliveNow(m)) continue;
            const rec = getRecentTestInfo(m);
            if (rec && (Date.now() - rec.ts) < 3 * 3600 * 1000 && (rec.authState === 'fake' || rec.authState === 'fail')) continue;
            winner = m; break;
        }
        if (!winner) winner = role.candidates[0];
        const adv = MODEL_ADVISORY[winner] || {};
        const st = m3[winner] || m24[winner] || null;
        const profs = getProfilesForModel(winner);
        const parts = [];
        if (adv.price !== undefined) parts.push(`$${adv.price}`);
        if (st) parts.push(`${st.stability_pct}% (${st.calls} выз.)`);
        if (adv.expCutoff) parts.push(adv.expCutoff.split(' ')[0]);
        if (adv.noImg) parts.push('NO IMG');

        return {
            ...role, winner,
            isAlive: isModelAliveNow(winner) && adv.tier !== 'degraded' && adv.tier !== 'blacklist',
            summaryLine: parts.join(' · ') || adv.roleTag || '',
            profile: profs[0] || null,
        };
    });
}

export function getProfileVerdict(profile) {
    const model = String(profile?.model || '');
    const adv = MODEL_ADVISORY[model] || null;
    const audit = auditProfileStatic(profile);
    const alive = isModelAliveNow(model);
    const rec = getRecentTestInfo(model);

    if (!model || adv?.tier === 'blacklist' || adv?.tier === 'degraded') {
        const rep = adv?.replaceWith ? ` → берите ${adv.replaceWith}` : '';
        return { cls: 'err', code: 'DO_NOT_USE', label: '🔴 НЕ ИСПОЛЬЗОВАТЬ', reason: `${adv?.note || 'Чёрный список / сломана'}${rep}`, replaceWith: adv?.replaceWith || null };
    }
    if (!alive) return { cls: 'err', code: 'DOWN_NOW', label: '🔴 СЕЙЧАС НЕДОСТУПНА', reason: 'Пул выгорел или канал сбоит — дождитесь сброса 02:00 Киев.', replaceWith: null };
    if (rec && (Date.now() - rec.ts) < 6 * 3600 * 1000 && rec.authState === 'fake') return { cls: 'err', code: 'FAKE', label: '🔴 ПОДМЕНА', reason: rec.authNote || 'Инъекция прокси', replaceWith: null };
    if (audit.needsFix) return { cls: 'warn', code: 'NEEDS_FIX', label: '🟡 НУЖЕН ФИКС EXCLUDE', reason: 'Нажмите «🔧 Починить», чтобы вырезать запрещённые параметры.', replaceWith: null };
    if (adv?.tier === 'pool85' || adv?.tier === 'pool100') return { cls: 'warn', code: 'MORNING', label: '🟡 УТРЕННИЙ ПУЛ (ЖИВ)', reason: adv.roleTag || adv.note || 'Следите за выгоранием пула', replaceWith: null };
    return { cls: 'ok', code: 'USE', label: '🟢 ИСПОЛЬЗОВАТЬ', reason: adv?.roleTag || adv?.note || 'Рабочая модель', replaceWith: null };
}

export function computeProfileHygiene() {
    const profiles = getAllProfiles().filter((p) => String(p?.['api-url'] || '').includes('stapi') || p?.api === 'custom');
    const byModel = new Map();
    for (const p of profiles) {
        const m = String(p?.model || '').trim();
        if (!m) continue;
        if (!byModel.has(m)) byModel.set(m, []);
        byModel.get(m).push(p);
    }

    // Dynamic missingGems: BOTH alive Whitelist AND any newly tested model that passed E1 cleanly!
    const missingMap = new Map();
    for (const m of WHITELIST_SYNC_MODELS) {
        if (byModel.has(m)) continue;
        const adv = MODEL_ADVISORY[m];
        if (!adv || adv.tier === 'blacklist' || adv.tier === 'degraded') continue;
        if (isModelAliveNow(m)) missingMap.set(m, { model: m, adv, source: 'whitelist', tag: adv.roleTag || `$${adv.price}` });
    }
    const tested = getSettings().testedModels || {};
    for (const [m, info] of Object.entries(tested)) {
        if (byModel.has(m) || missingMap.has(m)) continue;
        const adv = MODEL_ADVISORY[m];
        if (adv?.tier === 'blacklist' || adv?.tier === 'degraded') continue;
        if (info?.ok && (info.authState === 'authentic' || info.authState === 'nuance') && isModelAliveNow(m)) {
            missingMap.set(m, { model: m, adv: adv || null, source: 'radar_passed', tag: `Прошла ${info.cutoff || 'E1'} · $${info.cost ?? '?'}` });
        }
    }

    const duplicates = [];
    for (const [m, list] of byModel.entries()) {
        if (list.length > 1) duplicates.push({ model: m, profiles: list });
    }

    const badProfiles = profiles
        .map((p) => ({ profile: p, verdict: getProfileVerdict(p) }))
        .filter((x) => x.verdict.cls === 'err');

    return { missingGems: [...missingMap.values()], duplicates, badProfiles, byModel };
}

// ==================== SMART 3-MODE DISCOVERY RADAR ($0.00) ====================

export function ignoreRadarModel(model) {
    const s = getSettings();
    const list = Array.isArray(s.ignoredRadarModels) ? [...s.ignoredRadarModels] : [];
    if (!list.includes(model)) list.push(model);
    s.ignoredRadarModels = list;
    saveSettings();
}

export function buildDiscoveryRadar(mode = 'fresh') {
    const s = getSettings();
    const rep = getLatestReport();
    const snap = s.lastCatalogSnapshot || {};
    const logs = rep?.status_snapshot?.logs || {};
    const m24 = logs.last_24h_by_model || {};
    const m72 = logs.last_72h_by_model || {};
    const addedSet = new Set(rep?.status_snapshot?.catalog_summary?.diff_vs_previous?.added || []);
    const ignoredSet = new Set(s.ignoredRadarModels || []);
    const pools = rep?.status_snapshot?.pools || {};
    ensurePoolDayFresh();

    const now = Date.now();
    const pool85Dead = rt.runtimePoolDead.pool85 || pools.pool85?.state === 'dead';
    const pool100Dead = rt.runtimePoolDead.pool100 || pools.pool100?.state === 'dead';
    const scored = [];

    // MODE 1: 'fresh' — ONLY models NOT tested in the last 7 days (never repeats already-checked models!)
    if (mode === 'fresh') {
        const universe = new Set([...Object.keys(snap), ...Object.keys(m24), ...Object.keys(m72)]);
        for (const m of universe) {
            if (!m || ignoredSet.has(m) || JUNK_MODEL_REGEX.test(m)) continue;
            const adv = MODEL_ADVISORY[m] || null;
            if (adv?.tier === 'blacklist' || adv?.tier === 'dead0' || adv?.tier === 'degraded') continue;
            if (WATCHDOG_MODELS.includes(m)) continue; // Watchdogs live in their own tab!
            const ch = getModelChannel(m);
            if (ch && KNOWN_DEAD_CHANNELS.has(ch)) continue;
            if (POOL85_MODELS.has(m) && pool85Dead) continue;
            if (POOL100_MODELS.has(m) && pool100Dead) continue;

            // Core anti-repeat rule: if tested within 7 days, DO NOT show in "Fresh"!
            const recent = getRecentTestInfo(m);
            if (recent) continue;

            let score = 0;
            const reasons = [];
            if (addedSet.has(m)) { score += 130; reasons.push('🆕 Новинка каталога'); }

            const st = m24[m] || m72[m];
            if (st && st.ok_calls > 0 && !st.last_was_fail) {
                score += 100;
                reasons.push(`📈 Жива в логах (${st.ok_calls} ок, не провер. E1)`);
            }
            if (MODERN_FAMILY_REGEX.test(m)) {
                score += /-Uncut$/i.test(m) ? 75 : 55;
                reasons.push(/-Uncut$/i.test(m) ? '👀 Новая -Uncut без E1' : '👀 Современная ветка без E1');
            } else if (!st) {
                score += 20;
                reasons.push('📦 Из каталога (ещё не проверялась)');
            }

            if (score > 0) {
                scored.push({ model: m, score, reasons, ch, estPrice: getModelEstimatedPrice(m), hasProfile: getProfilesForModel(m).length > 0 });
            }
        }
        return scored.sort((a, b) => (b.score - a.score) || a.model.localeCompare(b.model)).slice(0, 15);
    }

    // MODE 2: 'profiles' — ONLY your saved profiles needing re-audit (>24h old, FRT spike, fail in logs, or channel change)
    if (mode === 'profiles') {
        const seen = new Set();
        for (const p of getAllProfiles()) {
            const m = String(p?.model || '').trim();
            if (!m || seen.has(m) || ignoredSet.has(m)) continue;
            seen.add(m);
            if (POOL85_MODELS.has(m) && pool85Dead) continue;
            if (POOL100_MODELS.has(m) && pool100Dead) continue;

            const recent = getRecentTestInfo(m);
            const st24 = m24[m];
            let score = 0;
            const reasons = [];

            if (st24?.last_was_fail) { score += 90; reasons.push('⚠️ Последний вызов в БД — сбой'); }
            if (st24 && st24.avg_frt_ms > 25000) { score += 60; reasons.push(`🐢 Вырос FRT (${formatFrt(st24.avg_frt_ms)})`); }
            if (!recent) { score += 80; reasons.push('❓ Профиль ни разу не проходил E1'); }
            else if ((now - recent.ts) > 24 * 3600 * 1000) { score += 50; reasons.push(`🔄 E1 устарел (${recent.ageStr})`); }
            else if (!recent.ok && (now - recent.ts) > 2 * 3600 * 1000) { score += 65; reasons.push(`🔁 Перепроверить после сбоя (${recent.ageStr})`); }

            if (score > 0) {
                scored.push({ model: m, score, reasons, ch: getModelChannel(m), estPrice: getModelEstimatedPrice(m), hasProfile: true });
            }
        }
        return scored.sort((a, b) => b.score - a.score).slice(0, 15);
    }

    // MODE 3: 'watchdogs' — Free $0 watchdogs, automatically snoozed for 12 HOURS after a dead check!
    for (const m of WATCHDOG_MODELS) {
        if (ignoredSet.has(m)) continue;
        const recent = getRecentTestInfo(m);
        if (recent && !recent.ok && (now - recent.ts) < 12 * 3600 * 1000) continue; // 12h snooze!
        if (recent && recent.ok && (now - recent.ts) < 2 * 3600 * 1000) continue;
        scored.push({
            model: m, score: 50,
            reasons: [recent ? `🆓 Сторожка ($0 · посл. чек ${recent.ageStr})` : '🆓 Сторожка ($0 пока мертва)'],
            ch: getModelChannel(m), estPrice: 0, hasProfile: getProfilesForModel(m).length > 0,
        });
    }
    return scored;
}

// ==================== PROFILES AUDIT, DELETE, FIX, SYNC & TEST ====================

export function getAuthenticityBadge(model) {
    const adv = MODEL_ADVISORY[model];
    if (adv?.tier === 'blacklist') return { cls: 'err', text: '🚨 ЧС', bonus: -50 };
    if (adv?.tier === 'degraded') return { cls: 'err', text: '⛔ #152 Брак', bonus: -45 };
    const rec = getRecentTestInfo(model);
    if (rec) {
        if (rec.authState === 'fake') return { cls: 'err', text: `🚨 ${rec.authNote || 'Подмена'}`, bonus: -50 };
        if (rec.authState === 'suspect') return { cls: 'err', text: `⚠️ ${rec.authNote || 'Ниже эталона'}`, bonus: -25 };
        if (rec.authState === 'nuance') return { cls: 'warn', text: `🟡 ${rec.authNote || 'С нюансом'}`, bonus: 8 };
        if (rec.authState === 'authentic' || rec.ok) return { cls: 'ok', text: `✓ ${rec.authNote || 'Подлинная'}`, bonus: 20 };
        return { cls: 'err', text: `✗ ${rec.authNote || 'Сбой'}`, bonus: -20 };
    }
    if (adv?.expCutoff && ['24/7', 'claude', 'pool85', 'pool100'].includes(adv.tier)) {
        return { cls: 'muted', text: `База: ${adv.expCutoff.split(' ')[0]}`, bonus: 5 };
    }
    return { cls: 'muted', text: 'Не провер. E1', bonus: 0 };
}

function parseExcludedFields(yamlText) {
    const set = new Set();
    for (const line of String(yamlText || '').split(/\r?\n/)) { const m = line.match(/^\s*-\s*([A-Za-z0-9_.-]+)\s*$/); if (m) set.add(m[1]); }
    return set;
}

export function detectFamily(model) {
    const adv = MODEL_ADVISORY[model];
    if (adv?.family) return adv.family;
    if (model.startsWith('gemini-')) return 'google143';
    if (/^gpt-(5\.6|6\.[123])-/i.test(model)) return 'openaiStrict';
    if (/^gpt-/i.test(model)) return 'openai110';
    if (/^claude-/i.test(model)) return 'claude151';
    return 'proxy117';
}

export function getRecommendedProfileParams(model) {
    const family = detectFamily(model);
    if (family === 'claude151') return { reqReas: 'false', exclYaml: '- temperature{{newline}}- top_p{{newline}}- top_k{{newline}}- frequency_penalty{{newline}}- presence_penalty{{newline}}- reasoning{{newline}}- reasoning_effort{{newline}}- verbosity' };
    if (family === 'openaiStrict') return { reqReas: 'true', exclYaml: '- temperature{{newline}}- top_p{{newline}}- top_k{{newline}}- frequency_penalty{{newline}}- presence_penalty{{newline}}- stop' };
    if (family === 'openai110') return { reqReas: 'true', exclYaml: '- top_k' };
    return { reqReas: 'false', exclYaml: '- reasoning{{newline}}- reasoning_effort{{newline}}- verbosity{{newline}}- top_k' };
}

export function auditProfileStatic(profile) {
    const model = String(profile?.model || '');
    const adv = MODEL_ADVISORY[model] || null;
    const excl = parseExcludedFields(profile?.['custom-exclude-body']);
    const reqReas = String(profile?.['request-reasoning'] || 'false') === 'true';
    const badges = [];
    let needsFix = false, hasIssue = false;

    if (!model) { badges.push({ cls: 'err', text: 'Нет модели' }); return { adv, badges, needsFix: false, hasIssue: true }; }
    if (adv?.tier === 'blacklist') { badges.push({ cls: 'err', text: 'Чёрный список' }); return { adv, badges, needsFix: false, hasIssue: true }; }
    if (adv?.tier === 'degraded') { badges.push({ cls: 'err', text: 'Сломана (#152)' }); hasIssue = true; }
    else if (adv?.tier === 'dead0') badges.push({ cls: 'muted', text: 'Сторожка $0' });
    else if (adv?.tier === '24/7') badges.push({ cls: 'ok', text: `24/7 · $${adv.price}` });
    else if (adv?.tier === 'pool85') badges.push({ cls: 'warn', text: `Утро $85 · $${adv.price}` });
    else if (adv?.tier === 'pool100') badges.push({ cls: 'warn', text: `Утро 100M · $${adv.price}` });
    else if (adv?.tier === 'claude') badges.push({ cls: 'muted', text: `Claude · $${adv.price}` });
    if (adv?.noImg) badges.push({ cls: 'warn', text: 'NO IMG' });

    const family = detectFamily(model);
    if (family === 'google143') {
        if (!excl.has('reasoning') || !excl.has('reasoning_effort') || reqReas) { badges.push({ cls: 'err', text: 'Нужен фикс #143!' }); needsFix = true; hasIssue = true; }
        else badges.push({ cls: 'ok', text: 'Защита #143 OK' });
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
    return {
        content: String(res.content ?? res.text ?? res.choices?.[0]?.message?.content ?? res.choices?.[0]?.text ?? ''),
        reasoning: String(res.reasoning ?? res.reasoning_content ?? res.choices?.[0]?.message?.reasoning_content ?? ''),
    };
}

export async function runNativeProfileQuickTest(profileId) {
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
        rawResp = await ctx.ConnectionManagerRequestService.sendRequest(profile.id, messages, 2048, { stream: false, extractData: true, includePreset: true, includeInstruct: false }, {});
    } catch (err) { callErr = String(err?.message || err); }
    const elapsedMs = Math.round(performance.now() - t0);
    const { content, reasoning } = extractTextFromStResponse(rawResp);
    const diag = diagnoseHttpAndContent(callErr ? 0 : 200, callErr, content, [], reasoning.length, false, elapsedMs);

    let usedAfter = null, billingDelta = null, dbLog = null;
    if (key) {
        await new Promise((r) => setTimeout(r, 1700));
        usedAfter = await getBillingUsageUsd(gw, authHdr);
        if (usedBefore !== null && usedAfter !== null) billingDelta = Number((usedAfter - usedBefore).toFixed(6));
        dbLog = await matchDbLogEntry(gw, key, authHdr, null, profile.model, callTsSec, profile.model === 'claude-sonnet-5-6-Uncut' ? 3500 : 1200);
    }
    const actualCost = dbLog?.quota_usd ?? (billingDelta && billingDelta > 0 ? billingDelta : 0);
    rt.sessionSpentUsd = Number((rt.sessionSpentUsd + actualCost).toFixed(6));

    const isParsable = (diag === 'OK' || diag.startsWith('BLAZEAPI')) && content.trim().length > 0;
    const parsedQ = isParsable ? tryParseJsonFromText(content) : null;
    const sysCheck = isParsable ? classifyExtraSystem(Boolean(parsedQ?.extra_system), parsedQ?.extra_quote || '', dbLog?.prompt_tokens ?? null, false, profile.model) : null;
    const canaryOk = content.includes(canary);
    const mathOk = content.includes('357459');

    const result = {
        experiment: 'NATIVE_PROFILE_QUICK', timestamp_utc: new Date().toISOString(),
        profile_name: profile.name, profile_id: profile.id, model: profile.model, preset: profile.preset,
        billing: { before_usd: usedBefore, after_usd: usedAfter, delta_usd: billingDelta, db_quota_usd: dbLog?.quota_usd ?? null },
        http: { status: callErr ? null : 200, elapsed_ms: elapsedMs, ttft_ms: null, error: callErr },
        db_log: dbLog,
        summary: {
            diagnosis: diag, canary_ok: canaryOk, math_ok: mathOk, math_expected: '357459',
            reasoning_chars: reasoning.length, system_check: sysCheck,
            auth_verdict: computeAuthenticityVerdict(profile.model, diag, canaryOk, mathOk, sysCheck, null),
        },
        content_preview: content.slice(0, 600),
    };
    registerProbeResult(result);
    return result;
}

// Native deletion matching SillyTavern/Neconyan's exact Connection Manager DOM & state sync!
export async function deleteNeconyanProfile(profileId) {
    const ctx = getCtx();
    const cm = ctx?.extensionSettings?.connectionManager;
    if (!cm || !Array.isArray(cm.profiles)) throw new Error('Connection Manager недоступен.');

    const idx = cm.profiles.findIndex((p) => p.id === profileId);
    if (idx === -1) throw new Error('Профиль уже удалён.');
    const removed = cm.profiles[idx];
    const wasSelected = cm.selectedProfile === profileId;

    // 1. Remove from Connection Manager state
    cm.profiles.splice(idx, 1);

    // 2. Sync native <select id="connection_profiles"> DOM immediately (no reload needed!)
    const sel = document.getElementById('connection_profiles');
    if (sel) {
        const opt = [...sel.options].find((o) => o.value === profileId);
        if (opt) opt.remove();
    }

    if (wasSelected) {
        cm.selectedProfile = '';
        if (sel) {
            sel.value = '';
            sel.selectedIndex = 0;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
    }

    // 3. Clean up Sentinel's own references (pins & fallbackProfile)
    const s = getSettings();
    if (Array.isArray(s.pinnedProfiles)) {
        s.pinnedProfiles = s.pinnedProfiles.filter((n) => n !== removed.name);
    }
    if (s.guard?.fallbackProfile === removed.name) {
        const safeNext = cm.profiles.find((p) => MODEL_ADVISORY[p.model]?.tier === '24/7') || cm.profiles[0];
        s.guard.fallbackProfile = safeNext?.name || 'Normal';
    }

    // 4. Flush settings cleanly to disk
    saveSettings();
    if (typeof ctx.saveSettings === 'function') {
        try { await ctx.saveSettings(); } catch (_) { /* debounced already queued */ }
    }
    return removed;
}

export async function upsertNeconyanProfile(modelId, explicitName = null, silent = false) {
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
        `/request-reasoning ${reqReas}`, '/reasoning-effort auto',
        `/custom-exclude-body ${exclYaml}`, `/model quiet=true ${cleanModel}`,
        exists ? '/profile-update' : `/profile-create ${safeName}`,
        `/profile ${prevProf.name}`,
    ].join(' | ');
    await ctx.executeSlashCommandsWithOptions(script);
    return { name: safeName, updated: exists };
}

export async function syncMissingWhitelistProfiles() {
    const { missingGems } = computeProfileHygiene();
    if (!missingGems.length) { toast('Все живые проверенные модели уже есть в профилях!', 'info'); return 0; }
    for (const item of missingGems) {
        await upsertNeconyanProfile(item.model, item.adv?.profName || `STAPI ${item.model}`, true);
    }
    toast(`Создано профилей: ${missingGems.length}`, 'success');
    return missingGems.length;
}

export async function fixAllBrokenProfiles() {
    const broken = getAllProfiles().filter((p) => (String(p?.['api-url'] || '').includes('stapi') || p?.api === 'custom') && auditProfileStatic(p).needsFix);
    if (!broken.length) { toast('Все ST-API профили уже защищены!', 'success'); return 0; }
    for (const p of broken) await upsertNeconyanProfile(p.model, p.name, true);
    toast(`Починено профилей: ${broken.length}`, 'success');
    return broken.length;
}

export function buildExportPayload() {
    const s = getSettings();
    return sanitizeObj({
        exported_at_utc: new Date().toISOString(),
        tool: `STAPI-Sentinel-Neconyan-v${VERSION}`,
        session_spent_usd: rt.sessionSpentUsd,
        guard_settings: s.guard,
        guard_events: rt.guardEvents,
        timeline_ground_truth_ref: TIMELINE_GROUND_TRUTH,
        status_report: getLatestReport(),
        probes: rt.sessionProbes.length ? rt.sessionProbes : (s.lastProbeResult ? [s.lastProbeResult] : []),
    }, loadApiKey());
}
