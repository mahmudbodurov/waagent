const {logger} = require('../logger');

const HOOK_POINTS = {
    PRE_TOOL_EXECUTE: 'preToolExecute',
    POST_TOOL_EXECUTE: 'postToolExecute',
    ON_TOOL_ERROR: 'onToolError',
    ON_LOOP_START: 'onLoopStart',
    ON_LOOP_END: 'onLoopEnd'
};

class ToolHooks {
    constructor() {
        this._hooks = new Map();
        for (const key of Object.values(HOOK_POINTS)) {
            this._hooks.set(key, []);
        }
    }

    register(point, fn) {
        if (!this._hooks.has(point)) {
            throw new Error(`Unknown hook point: ${point}`);
        }
        this._hooks.get(point).push(fn);
        return () => this.unregister(point, fn);
    }

    unregister(point, fn) {
        const hooks = this._hooks.get(point);
        if (!hooks) return;
        const idx = hooks.indexOf(fn);
        if (idx >= 0) hooks.splice(idx, 1);
    }

    async runPreToolExecute(name, args, context) {
        const hooks = this._hooks.get(HOOK_POINTS.PRE_TOOL_EXECUTE) || [];
        let currentArgs = args;
        for (const fn of hooks) {
            try {
                const result = await fn(name, currentArgs, context);
                if (result) {
                    if (result.abort) return {abort: true, reason: result.reason || 'aborted by hook'};
                    if (result.args) currentArgs = result.args;
                }
            } catch (err) {
                logger.error(`[HOOK:preToolExecute] ${name}: ${err.message}`);
            }
        }
        return {args: currentArgs};
    }

    async runPostToolExecute(name, result, context) {
        const hooks = this._hooks.get(HOOK_POINTS.POST_TOOL_EXECUTE) || [];
        let currentResult = result;
        for (const fn of hooks) {
            try {
                const r = await fn(name, currentResult, context);
                if (r) currentResult = r;
            } catch (err) {
                logger.error(`[HOOK:postToolExecute] ${name}: ${err.message}`);
            }
        }
        return currentResult;
    }

    async runOnToolError(name, error, context) {
        const hooks = this._hooks.get(HOOK_POINTS.ON_TOOL_ERROR) || [];
        for (const fn of hooks) {
            try {
                await fn(name, error, context);
            } catch (err) {
                logger.error(`[HOOK:onToolError] ${name}: ${err.message}`);
            }
        }
    }

    async runOnLoopStart(context) {
        const hooks = this._hooks.get(HOOK_POINTS.ON_LOOP_START) || [];
        for (const fn of hooks) {
            try {
                await fn(context);
            } catch (err) {
                logger.error(`[HOOK:onLoopStart] ${err.message}`);
            }
        }
    }

    async runOnLoopEnd(result, context) {
        const hooks = this._hooks.get(HOOK_POINTS.ON_LOOP_END) || [];
        for (const fn of hooks) {
            try {
                await fn(result, context);
            } catch (err) {
                logger.error(`[HOOK:onLoopEnd] ${err.message}`);
            }
        }
    }

    reset() {
        for (const key of this._hooks.keys()) {
            this._hooks.set(key, []);
        }
    }
}

const toolHooks = new ToolHooks();

module.exports = {
    toolHooks,
    ToolHooks,
    HOOK_POINTS
};
