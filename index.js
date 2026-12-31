import { VERSION } from './src/config.js';
import { getCtx, getSettings, loadApiKey } from './src/state.js';
import { interceptGeneration, handlePromptReady, handleMessageReceived } from './src/guard.js';
import { runTargetOrQueue } from './src/forensics.js';
import { mountUI, openModal, handleRefreshStatus } from './src/ui.js';

// Bind manifest generate_interceptor immediately on module load
globalThis.stapiSentinelInterceptGeneration = interceptGeneration;

let initialized = false;

function registerHooksAndCommands() {
    const ctx = getCtx();
    if (!ctx) return;

    if (ctx.eventSource && ctx.eventTypes) {
        if (ctx.eventTypes.CHAT_COMPLETION_PROMPT_READY) {
            ctx.eventSource.on(ctx.eventTypes.CHAT_COMPLETION_PROMPT_READY, handlePromptReady);
        }
        if (ctx.eventTypes.MESSAGE_RECEIVED) {
            ctx.eventSource.on(ctx.eventTypes.MESSAGE_RECEIVED, handleMessageReceived);
        }
    }

    if (ctx.SlashCommandParser?.addCommandObject && ctx.SlashCommand?.fromProps) {
        const addCmd = (name, callback, helpString) => {
            try {
                ctx.SlashCommandParser.addCommandObject(ctx.SlashCommand.fromProps({ name, callback, helpString }));
            } catch (_) { /* ignore */ }
        };
        addCmd('stapi', () => { openModal('status'); return ''; }, 'Открыть панель ST-API Sentinel.');
        addCmd('stapi-guard', () => { openModal('guard'); return ''; }, 'Открыть вкладку активной защиты.');
        addCmd('stapi-status', async () => { openModal('status'); await handleRefreshStatus(); return ''; }, 'Снять срез статуса ST-API ($0.00).');
        addCmd('stapi-e1', async (_a, m) => {
            openModal('forensics');
            if (String(m || '').trim()) await runTargetOrQueue('e1', String(m).trim());
            return '';
        }, 'Full E1 Passport для модели.');
        addCmd('stapi-vision', async (_a, m) => {
            openModal('forensics');
            if (String(m || '').trim()) await runTargetOrQueue('vision', String(m).trim());
            return '';
        }, 'Vision E3 + Tools для модели.');
    }
}

function init() {
    if (initialized || !getCtx()) return;
    initialized = true;
    getSettings();
    loadApiKey();
    mountUI();
    registerHooksAndCommands();
    console.log(`[ST-API Sentinel] v${VERSION} modular loaded.`);
}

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

if (window.jQuery) window.jQuery(boot);
else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
