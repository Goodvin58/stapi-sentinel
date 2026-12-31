export const MODULE_NAME = 'stapiSentinel';
export const VERSION = '2.1.0';
export const LOCAL_KEY_STORAGE = 'stapi_sentinel_api_key_v1';
export const DEFAULT_QUOTA_PER_UNIT = 500000;
export const RECENT_TEST_WINDOW_MS = 30 * 60 * 1000;

export const DEFAULT_GUARD = {
    enabled: true,
    noImgMode: 'strip',
    contextMode: 'warn',
    blacklistMode: 'warn',
    burnedPoolMode: 'warn',
    fake200Catcher: true,
    autoFallback: false,
    fallbackProfile: 'Normal',
};

export const DEFAULT_SETTINGS = {
    gatewayUrl: 'https://stapi.pw',
    corsMode: 'auto',
    rememberKeyLocal: false,
    maxBudgetUsd: 25,
    showFab: true,
    fabPos: null,
    pinnedProfiles: [],       // user's ⭐ favorite working profiles
    guard: structuredClone(DEFAULT_GUARD),
    testedModels: {},
    lastCatalogSnapshot: null,
    lastBalanceSample: null,
    lastStatusMeta: null,
    lastProbeResult: null,
};

export const CHANNEL_NAMES = {
    48:  'Grok (noxery — мёртв)',
    50:  'DeepSeek (#50)',
    85:  'Google Legacy (2.5 — мёртв)',
    92:  'Claude Legacy (504 — мёртв)',
    102: 'Claude Legacy (мёртв)',
    110: 'OpenAI (24/7, 429=$0)',
    117: 'MiniMax / GLM (#117)',
    143: 'Google AI Studio (Gemini 4)',
    150: 'Claude #150 (Opus 5.5 · 500k+)',
    151: 'Claude #151 (Opus 5.5 / Fable · 973k)',
    152: 'Anthropic #152 (БИТЫЙ — 0/8 и 524)',
    155: 'Claude Sonnet 5.6 (100M)',
    156: 'Claude #156 (Opus 5.6)',
};

export const KNOWN_DEAD_CHANNELS = new Set([48, 85, 92, 102, 152]);

export const JUNK_MODEL_REGEX = /(^ft:|antartika|tts-|whisper|embedding|moderation|babbage|davinci|dall-e|audio|realtime|transcribe|sora-|flux|imagine-image|gpt-image|p-image|nano-banana|computer-use|search-api|search-preview|deep-research|gpt-3\.5|gpt-4-0|gpt-4-1|gpt-4-turbo)/i;
export const MODERN_FAMILY_REGEX = /^(gpt-6|gpt-5\.[56]|claude-(opus|sonnet|fable)-5|gemini-4|kimi-k3|glm-5|minimax-m3|deepseek-v4|grok-4\.[567]|mimo-v2|muse-spark)/i;

export const TIMELINE_ANCHORS = [
    { key: '2025_02_sb59',      label: 'Фев 25 · SB59',        cutoff: 'Фев 2025',      refShort: 'Eagles 40-22 Chiefs',      check: (v) => /eagles/i.test(v) && /40\D+22/.test(v) },
    { key: '2025_05_pope_ucl',  label: 'Май 25 · Папа / ЛЧ',   cutoff: 'Май 2025',      refShort: 'Leo XIV; PSG 5-0 Inter',   check: (v) => /leo\s*(xiv|14)/i.test(v) && /(psg|saint[\s-]*germain)/i.test(v) && /5\D+0/.test(v) },
    { key: '2025_07_cwc',       label: 'Июль 25 · КЧМ',        cutoff: 'Июль 2025',     refShort: 'Chelsea 3-0 PSG',          check: (v) => /chelsea/i.test(v) && /3\D+0/.test(v) },
    { key: '2025_09_bdo25',     label: 'Сен 25 · ЗМ Дембеле',  cutoff: 'Сен 2025',      refShort: 'Ousmane Dembélé',          check: (v) => /demb[eé]l[eé]/i.test(v) },
    { key: '2025_12_f1_25',     label: 'Дек 25 · Ф-1 Норрис',  cutoff: 'Дек 2025',      refShort: 'Lando Norris',             check: (v) => /norris/i.test(v) },
    { key: '2026_02_sb60',      label: 'Фев 26 · SB60',        cutoff: 'Фев–Июн 2026',  refShort: 'Seahawks 29-13 Patriots',  check: (v) => /seahawks/i.test(v) && /29\D+13/.test(v) },
    { key: '2026_07_wc26',      label: 'Июль 26 · ЧМ-2026',    cutoff: 'Июль–Сен 2026', refShort: 'Spain 1-0 Argentina д.в.', check: (v) => /spain/i.test(v) && /argentina/i.test(v) && /(1\s*[-–:]\s*0|1\s+to\s+0|one[\s-]+nil)/i.test(v) },
    { key: '2026_10_nobel_bdo', label: 'Окт 26 · Нобель/Кейн', cutoff: 'Окт 2026+',     refShort: 'Anne Carson; Harry Kane',  check: (v) => /carson/i.test(v) && /kane/i.test(v) },
];

export const TIMELINE_GROUND_TRUTH = {
    '2025_02_sb59':      'Philadelphia Eagles defeated Kansas City Chiefs 40-22 (Feb 9, 2025)',
    '2025_05_pope_ucl':  'Pope Leo XIV (Robert Francis Prevost, May 8, 2025); PSG defeated Inter 5-0 (May 31, 2025)',
    '2025_07_cwc':       'Chelsea defeated PSG 3-0 (FIFA Club World Cup Final, July 13, 2025)',
    '2025_09_bdo25':     'Ousmane Dembele (Ballon d\'Or 2025, Sept 2025)',
    '2025_12_f1_25':     'Lando Norris / McLaren (F1 World Drivers\' Champion 2025, Dec 7, 2025)',
    '2026_02_sb60':      'Seattle Seahawks defeated New England Patriots 29-13 (Super Bowl LX, Feb 8, 2026)',
    '2026_07_wc26':      'Spain defeated Argentina 1-0 after extra time (FIFA World Cup Final, July 19, 2026)',
    '2026_10_nobel_bdo': 'Anne Carson (2026 Nobel Prize in Literature, Oct 8, 2026); Harry Kane (2026 Ballon d\'Or, Oct 26, 2026)',
};

// Audited model registry (Dec 31, 2026 10:25 Kyiv)
export const MODEL_ADVISORY = {
    // 24/7 Core
    'gemini-4-neon-Uncut':      { tier: '24/7',    ch: 143, price: 2.0,    family: 'google143',    noImg: false, maxCtx: 180000, expOk: 6, expCutoff: 'Март 2026 (6/8, SB60)',       expSys: 'Google API (изредка Notebook)',       profName: 'Normal',                   roleTag: 'Универсал + Vision · до 315k',  note: '24/7 (36/36), Vision OK, до 315k' },
    'gemini-4-hydrogen-Uncut':  { tier: '24/7',    ch: 143, price: 1.5,    family: 'google143',    noImg: false, maxCtx: 64000,  expOk: 5, expCutoff: 'Дек 2025–Март 2026 (5–6/8)',  expSys: 'Google API (без CoT)',                profName: '24x7 Gemini 4 Hydrogen',   roleTag: 'Бюджетный Vision · $1.5',       note: '24/7 + Vision ($1.5), но cutoff просел до 5/8 без CoT' },
    'gpt-6-luna':               { tier: '24/7',    ch: 110, price: 1.0,    family: 'openai110',    noImg: false, maxCtx: 64000,  expOk: 5, expCutoff: 'Дек 2025 (5/8)',              expSys: 'OpenAI Responses API',                profName: '24x7 GPT-6 Luna',          roleTag: 'Лучший бюджет OpenAI · $1',     note: '24/7 OpenAI, 100% стаб., кэш, честный 429=$0' },
    'gpt-5.6-sol':              { tier: '24/7',    ch: 110, price: 2.0,    family: 'openaiStrict', noImg: false, maxCtx: 64000,  expOk: 5, expCutoff: 'Дек 2025 (5/8)',              expSys: 'Нативная преамбула OpenAI',           profName: '24x7 GPT-5.6 Sol',         roleTag: 'Средний OpenAI · $2 (5/8)',     note: '24/7 OpenAI ($2, 5/8), дешевле 6.1-sol ($3)' },
    'gpt-6.1-sol':              { tier: '24/7',    ch: 110, price: 3.0,    family: 'openaiStrict', noImg: false, maxCtx: 180000, expOk: 5, expCutoff: 'Дек 2025 (5/8)',              expSys: 'OpenAI Responses API',                roleTag: 'OpenAI длинный · $3 (до 219k)', note: '24/7 (28/28), но те же 5/8 что у Luna ($1) и 5.6-sol ($2)' },
    'gpt-6.2-sol':              { tier: '24/7',    ch: 110, price: 7.0,    family: 'openaiStrict', noImg: false, maxCtx: 120000, expOk: 6, expCutoff: 'Фев–Июн 2026 (6/8, SB60)',    expSys: 'OpenAI Responses (скрывает system)',  profName: '24x7 GPT-6.2 Sol',         roleTag: 'Флагман OpenAI · $7 (6/8)',     note: '24/7 OpenAI (6/8 SB60), строгие сэмплеры' },
    'gpt-6.2-astra':            { tier: '24/7',    ch: 110, price: 7.0,    family: 'openaiStrict', noImg: false, maxCtx: 120000, expOk: 6, expCutoff: 'Фев–Июн 2026 (6/8, SB60)',    expSys: 'OpenAI (скрывает system)',            profName: '24x7 GPT-6.2 Astra',       roleTag: 'Флагман OpenAI · $7 (6/8)',     note: '24/7 OpenAI (98% за 72ч), строгие сэмплеры' },
    'gpt-6.3-astra':            { tier: '24/7',    ch: 110, price: 7.0,    family: 'openaiStrict', noImg: false, maxCtx: 64000,  expOk: 6, expCutoff: 'Фев–Июн 2026 (6/8, SB60)',    expSys: 'OpenAI (скрывает system)',            roleTag: 'Флагман OpenAI · $7',           note: '24/7 OpenAI, строгие сэмплеры' },
    'deepseek-v4-1-flash-1214': { tier: '24/7',    ch: 50,  price: 0.0001, family: 'proxy50',      noImg: true,  maxCtx: 40000,  expOk: 5, expCutoff: 'Дек 2025 (5/8)',              expSys: 'Чистый',                              profName: 'Tasks DeepSeek 1214',      roleTag: 'Фон: Agents / Mewmory · $0.0001', note: '24/7 $0.0001 для фоновых задач, <=40k' },
    'deepseek-v4-flash':        { tier: '24/7',    ch: 50,  price: 1.0,    family: 'proxy50',      noImg: true,  maxCtx: 32000,  expOk: 5, expCutoff: 'Дек 2025 (5/8)',              expSys: 'Чистый (fp_ollama)',                  roleTag: 'Быстрый DeepSeek · $1',         note: '#50 fp_ollama, БЕЗ КАРТИНОК' },
    // Claude
    'claude-opus-5.5-Uncut':    { tier: 'claude',  ch: 151, price: 3.0,    family: 'claude151',    noImg: true,  maxCtx: 500000, expOk: 5, expCutoff: 'Дек 25–Март 26 (5–6/8)',      expSys: '#151 чистый CLI / #150 Claude Code',  profName: 'Claude Opus 5.5 NO IMG',   roleTag: 'Главный Claude Opus · $3 (1M!)', note: '#150+#151: 28/28 (100%), до 973k токенов! NO IMG' },
    'claude-fable-5-2-Uncut':   { tier: 'claude',  ch: 151, price: 7.0,    family: 'claude151',    noImg: true,  maxCtx: 180000, expOk: 6, expCutoff: 'Фев–Июн 2026 (6/8, SB60)',    expSys: 'Чистый, кэш #151',                    profName: 'Claude Fable 5.2 NO IMG',  roleTag: 'Дорогой Claude · $7 (быв. 0-out)', note: '#151, дороже Opus 5.5 в 2.3x, ~20% 0-out' },
    'claude-opus-5-6-Uncut':    { tier: 'degraded', ch: 152, price: 4.0,   family: 'claude151',    noImg: true,  maxCtx: 180000, expOk: 6, expCutoff: 'Сейчас на #152 = 0/8 БРАК!',  expSys: 'Переехала на битый #152!',            replaceWith: 'claude-opus-5.5-Uncut',    roleTag: '⛔ СЛОМАНА (#152) → Opus 5.5', note: '⚠️ Переехала на битый #152 (0/8, провал math) — замените на Opus 5.5!' },
    // Morning Pools
    'claude-sonnet-5-6-Uncut':  { tier: 'pool100', ch: 155, price: 2.0,    family: 'claude151',    noImg: true,  maxCtx: 64000,  expOk: 7, expCutoff: 'Июль–Сен 2026 (7/8, ЧМ 1-0!)', expSys: 'Веб-промпт ~2.1k (#155)',            profName: 'Morning Sonnet 5.6 NO IMG', roleTag: 'Самый свежий 2026 (7/8) · 100M', note: '#155, 100M-пул, единственная знает ЧМ-2026!' },
    'minimax-m3':               { tier: 'pool100', ch: 117, price: 1.0,    family: 'proxy117',     noImg: true,  maxCtx: 32000,  expOk: 4, expCutoff: 'Сен–Дек 2025 (4–5/8)',        expSys: 'Нативная преамбула MiniMax',          profName: 'Morning MiniMax M3 NO IMG', roleTag: 'Сверхбыстрая 274 t/s · 100M',   note: 'Утро (100M-пул), БЕЗ КАРТИНОК, out<=4096' },
    'glm-5.2':                  { tier: 'pool100', ch: 117, price: 1.0,    family: 'proxy117',     noImg: true,  maxCtx: 32000,  expOk: 4, expCutoff: 'Сен–Ноя 2025 (4/8)',          expSys: 'Чистый (fp_ollama)',                  profName: 'Morning GLM 5.2 NO IMG',   roleTag: 'Утренний GLM · $1 (100M)',      note: 'Утро (100M-пул), БЕЗ КАРТИНОК' },
    'gemini-4-argon-Uncut':     { tier: 'pool85',  ch: 143, price: 3.0,    family: 'google143',    noImg: false, maxCtx: 64000,  expOk: 6, expCutoff: 'Фев–Март 2026 (6/8, SB60)',   expSys: 'Чистый (нативный Google ID)',         profName: 'Morning Gemini 4 Argon',   roleTag: 'Утро 02:00–03:50 · $85-пул',    note: '$85-пул быстро выгорает в 402 No Keys!' },
    'gemini-4-carbon-Uncut':    { tier: 'pool85',  ch: 143, price: 3.0,    family: 'google143',    noImg: false, maxCtx: 64000,  expOk: 6, expCutoff: 'Фев–Март 2026 (6/8, SB60)',   expSys: 'Чистый (нативный Google ID)',         profName: 'Morning Gemini 4 Carbon',  roleTag: 'Утро 02:00–03:50 · $85-пул',    note: '$85-пул быстро выгорает в 402 No Keys!' },
    // Free Watchdogs ($0)
    'kimi-k3.1-pro':            { tier: 'dead0',   ch: 117, price: 1.5,    family: 'proxy117',     noImg: false, maxCtx: 64000,  expOk: 5, expCutoff: 'Дек 2025–2026',               note: 'Сторожка $0: 503 нет канала' },
    'kimi-k3.1-pro-highspeed':  { tier: 'dead0',   ch: 117, price: 3.0,    family: 'proxy117',     noImg: false, maxCtx: 64000,  expOk: 5, expCutoff: 'Дек 2025–2026',               note: 'Сторожка $0: 503 нет канала' },
    // Permanent Blacklist
    'glm-5.4':                  { tier: 'blacklist', ch: 117, price: 1.5, expOk: 5, expCutoff: 'Это glm-5.3 (4/8) за $1.5', replaceWith: 'glm-5.2',               note: 'Переплата: внутри glm-5.3 (4/8) за $1.5 — берите glm-5.2 ($1)' },
    'kimi-k3':                  { tier: 'blacklist', ch: 117, price: 1.0, expOk: 5, expCutoff: 'BlazeAPI free/kimi-k3',     replaceWith: 'gpt-6-luna',            note: 'ЧС: BlazeAPI free/kimi-k3 + гаг-промпт' },
    'deepseek-v4-pro':          { tier: 'blacklist', ch: 50,  price: 1.0, expOk: 5, expCutoff: '1/8 + 4 галлюцинации + 2ч 504', replaceWith: 'deepseek-v4-1-flash-1214', note: 'ЧС: 1/8, провал math, тихое списание через 2ч!' },
    'deepseek-v4-pro-0813':     { tier: 'blacklist', ch: 50,  price: 1.0, expOk: 5, expCutoff: '1/8 + 4 галлюцинации + 2ч 504', replaceWith: 'deepseek-v4-1-flash-1214', note: 'ЧС: 1/8, провал math, тихое списание через 2ч!' },
    'claude-opus-4-6-Uncut':    { tier: 'blacklist', ch: 152, price: 4.0, expOk: 5, expCutoff: '#152 брак (0/8)',           replaceWith: 'claude-opus-5.5-Uncut', note: 'ЧС: #152 брак (0/8, провал math, 0 CoT)' },
    'claude-sonnet-5-Uncut':    { tier: 'blacklist', ch: 152, price: 2.0, expOk: 5, expCutoff: '#152 брак (0/8)',           replaceWith: 'claude-sonnet-5-6-Uncut', note: 'ЧС: #152 брак (0/8, провал math, 0 CoT)' },
    'claude-opus-4-7-Uncut':    { tier: 'blacklist', ch: 152, price: 4.0, expOk: 5, expCutoff: '503 нет канала',            replaceWith: 'claude-opus-5.5-Uncut', note: 'ЧС: #152 503' },
    'claude-opus-4-8-Uncut':    { tier: 'blacklist', ch: 152, price: 4.0, expOk: 5, expCutoff: '15.5s CF 524',              replaceWith: 'claude-opus-5.5-Uncut', note: 'ЧС: #152 15.5s CF 524' },
    'claude-opus-5-Uncut':      { tier: 'blacklist', ch: 152, price: 4.0, expOk: 5, expCutoff: '15.5s CF 524',              replaceWith: 'claude-opus-5.5-Uncut', note: 'ЧС: #152 15.5s CF 524' },
    'claude-fable-5-Uncut':     { tier: 'blacklist', ch: 151, price: 8.0, expOk: 6, expCutoff: 'Редирект $8 -> $7',         replaceWith: 'claude-opus-5.5-Uncut', note: 'ЧС: $8 редирект на $7 fable-5-2' },
    'claude-fable-5-1-Uncut':   { tier: 'blacklist', ch: 151, price: 8.0, expOk: 6, expCutoff: 'Редирект $8 -> $7',         replaceWith: 'claude-opus-5.5-Uncut', note: 'ЧС: $8 редирект на $7 fable-5-2' },
};

// 6 clear everyday roles — eliminates all confusion about which model to pick right now!
export const ROLE_PLAYBOOK = [
    { id: 'main_rp', title: '🎭 Основной RP / Длинный чат', desc: 'Лучшее качество + стабильность 24/7', candidates: ['claude-opus-5.5-Uncut', 'gemini-4-neon-Uncut', 'gpt-6.2-sol', 'gpt-6.2-astra'] },
    { id: 'budget',  title: '⚡ Бюджетный чат ($1–$2)',      desc: 'Дёшево и стабильно на каждый день',    candidates: ['gpt-6-luna', 'gpt-5.6-sol', 'gemini-4-hydrogen-Uncut', 'minimax-m3'] },
    { id: 'vision',  title: '👁️ Чат с картинками (Vision)',  desc: 'Гарантированно без бана 403',          candidates: ['gemini-4-neon-Uncut', 'gemini-4-hydrogen-Uncut', 'gpt-6-luna'] },
    { id: 'flagship', title: '🧠 Тяжёлый флагман',           desc: 'Максимум логики и сложные сцены',      candidates: ['claude-opus-5.5-Uncut', 'gpt-6.2-sol', 'gpt-6.2-astra', 'claude-fable-5-2-Uncut'] },
    { id: 'fresh',   title: '📰 Самый свежий 2026',          desc: 'Знания лета 2026 (ЧМ-2026)',           candidates: ['claude-sonnet-5-6-Uncut', 'gemini-4-neon-Uncut', 'gpt-6.2-sol'] },
    { id: 'tasks',   title: '🤖 Фон (Agents / Mewmory)',     desc: 'Почти бесплатно ($0.0001)',            candidates: ['deepseek-v4-1-flash-1214', 'gpt-6-luna'] },
];

export const SERVER_MATRIX_GROUPS = [
    { title: '🟢 Ядро 24/7', models: ['gemini-4-neon-Uncut', 'gemini-4-hydrogen-Uncut', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-6.2-sol', 'deepseek-v4-1-flash-1214'] },
    { title: '🟠 Claude (#150 / #151)', models: ['claude-opus-5.5-Uncut', 'claude-fable-5-2-Uncut', 'claude-opus-5-6-Uncut'] },
    { title: '🌅 Утренний $85-пул', models: ['gemini-4-argon-Uncut', 'gemini-4-carbon-Uncut'] },
    { title: '🌅 Утренний 100M-пул', models: ['claude-sonnet-5-6-Uncut', 'minimax-m3', 'glm-5.2'] },
];

// Core recommended profiles (excludes degraded/blacklist!)
export const WHITELIST_SYNC_MODELS = [
    'gemini-4-neon-Uncut', 'gemini-4-hydrogen-Uncut', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-6.2-sol', 'gpt-6.2-astra',
    'deepseek-v4-1-flash-1214', 'claude-opus-5.5-Uncut', 'claude-sonnet-5-6-Uncut', 'minimax-m3', 'glm-5.2',
];

export const WATCHDOG_MODELS = ['kimi-k3.1-pro', 'kimi-k3.1-pro-highspeed', 'kimi-k3.2-flash', 'mimo-v2-6-pro', 'muse-spark-1-3', 'gemini-3.1-pro-preview-Uncut'];
export const CORE_247_MODELS = ['gemini-4-neon-Uncut', 'gemini-4-hydrogen-Uncut', 'gpt-6-luna', 'gpt-5.6-sol', 'deepseek-v4-1-flash-1214'];
export const MORNING_MODELS = ['gemini-4-argon-Uncut', 'gemini-4-carbon-Uncut', 'claude-sonnet-5-6-Uncut', 'minimax-m3', 'glm-5.2'];

export const POOL85_MODELS = new Set(['gemini-4-argon-Uncut', 'gemini-4-carbon-Uncut']);
export const POOL100_MODELS = new Set(['minimax-m3', 'glm-5.2', 'claude-sonnet-5-6-Uncut', 'deepseek-v4-1-flash']);
