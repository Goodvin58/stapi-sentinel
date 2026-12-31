import { VERSION } from './src/config.js';
import { getCtx, getSettings, loadApiKey, rt } from './src/state.js';
import { installGuardHooks } from './src/guard.js';
import { mountUI, openModal, handleRefreshStatus, handleRunTargetOrQueue } from './src/ui.js';

function registerSlashCommands() {
    const ctx = getCtx();
    if (!ctx?.SlashCommandParser?.addCommandObject || !ctx?.SlashCommand?.fromProps) return;
    const addCmd = (name, callback, helpString) => {
        try {
            ctx.SlashCommandParser.addCommandObject(
                ctx.SlashCommand.fromProps({ name, callback, helpString }),
            );
        } catch (_) { /* ignore */ }
    };
    addCmd('stapi', () => { openModal('status'); return ''; }, 'Открыть панель ST-API Sentinel.');
    addCmd('stapi-guard', () => { openModal('guard'); return ''; }, 'Открыть вкладку защиты.');
    addCmd('stapi-status', async () => { openModal('status'); await handleRefreshStatus(); return ''; }, 'Снять срез статуса ST-API ($0.00).');
    addCmd('stapi-e1', async (_a, m) => {
        openModal('forensics');
        if (String(m || '').trim()) await handleRunTargetOrQueue('e1', String(m).trim());
        return '';
    }, 'Full E1 Passport для модели.');
    addCmd('stapi-vision', async (_a, m) => {
        openModal('forensics');
        if (String(m || '').trim()) await handleRunTargetOrQueue('vision', String(m).trim());
        return '';
    }, 'Vision E3 + Tools для модели.');
}

function init() {
    if (rt.initialized || !getCtx()) return;
    rt.initialized = true;
    getSettings();
    loadApiKey();
    mountUI();
    installGuardHooks();
    registerSlashCommands();
    console.log(`[ST-API Sentinel] v${VERSION} modular engine loaded.`);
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
