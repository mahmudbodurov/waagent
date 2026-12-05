'use strict';

const DEFAULT_STEER_DELAY_MS = parseInt(process.env.LLM_TRIGGER_STEER_DELAY_MS || '1800', 10);
const DEFAULT_MAX_DELAY_MS = parseInt(process.env.LLM_TRIGGER_MAX_DELAY_MS || '5000', 10);

function normalizeDelay(value, fallback) {
    return Number.isFinite(value) && value >= 0 ? value : fallback;
}

class LlmTriggerQueue {
    constructor(options = {}) {
        this.delayMs = normalizeDelay(options.delayMs, DEFAULT_STEER_DELAY_MS);
        this.maxDelayMs = normalizeDelay(options.maxDelayMs, DEFAULT_MAX_DELAY_MS);
        this.maxInjectionPasses = Math.max(1, options.maxInjectionPasses || 3);
        this.setTimer = options.setTimer || setTimeout;
        this.clearTimer = options.clearTimer || clearTimeout;
        this.now = options.now || Date.now;
        this.logger = options.logger || null;
        this.queues = new Map();
    }

    enqueue(key, item, handler) {
        if (!key) throw new Error('LLM trigger queue key is required');
        if (typeof handler !== 'function') {
            throw new Error('LLM trigger queue handler is required');
        }

        const state = this.#stateFor(key);
        state.handler = handler;
        if (!state.firstPendingAt) state.firstPendingAt = this.now();

        const entry = {item, resolve: null, reject: null};
        const promise = new Promise((resolve, reject) => {
            entry.resolve = resolve;
            entry.reject = reject;
        });

        if (!state.inFlight) {
            state.pending.push(entry);
            this.#schedule(key, state);
        } else {
            state.activeInjections.push(entry);
            this.logger?.info?.(
                `[LLM-QUEUE] injected into in-flight turn key=${key} injected=${state.activeInjections.length}`
            );
        }

        return promise;
    }

    pendingCount(key) {
        const state = this.queues.get(key);
        return state ? state.pending.length : 0;
    }

    isInFlight(key) {
        return Boolean(this.queues.get(key)?.inFlight);
    }

    #stateFor(key) {
        let state = this.queues.get(key);
        if (!state) {
            state = {
                pending: [],
                activeInjections: [],
                consumedInjections: [],
                firstPendingAt: 0,
                timer: null,
                inFlight: false,
                handler: null
            };
            this.queues.set(key, state);
        }
        return state;
    }

    #schedule(key, state) {
        if (state.timer) {
            this.clearTimer(state.timer);
            state.timer = null;
        }
        if (state.pending.length === 0 || state.inFlight) return;

        const elapsed = Math.max(0, this.now() - state.firstPendingAt);
        const remainingMax = Math.max(0, this.maxDelayMs - elapsed);
        const waitMs = Math.min(this.delayMs, remainingMax);

        this.logger?.info?.(
            `[LLM-QUEUE] scheduled key=${key} pending=${state.pending.length} waitMs=${waitMs}`
        );
        state.timer = this.setTimer(() => {
            state.timer = null;
            this.#drain(key).catch((err) => {
                this.logger?.error?.(`[LLM-QUEUE] drain failed key=${key}: ${err.message}`);
            });
        }, waitMs);
    }

    async #drain(key) {
        const state = this.queues.get(key);
        if (!state || state.inFlight || state.pending.length === 0) return;

        const activeEntries = state.pending.splice(0);
        const handler = state.handler;
        state.firstPendingAt = 0;
        state.inFlight = true;
        state.activeInjections = [];
        state.consumedInjections = [];

        try {
            let result = null;
            for (let attempt = 0; attempt < this.maxInjectionPasses; attempt++) {
                state.consumedInjections = [];
                this.logger?.info?.(
                    `[LLM-QUEUE] draining key=${key} count=${activeEntries.length} attempt=${attempt + 1}`
                );
                result = await handler(
                    activeEntries.map((entry) => entry.item),
                    this.#buildTurnContext(key, state, attempt, activeEntries)
                );
                if (!result?.__llmQueueRetry) {
                    break;
                }
                if (state.consumedInjections.length === 0) {
                    result = null;
                    break;
                }
                activeEntries.push(...state.consumedInjections.splice(0));
                this.logger?.info?.(
                    `[LLM-QUEUE] rerunning active turn key=${key} count=${activeEntries.length}`
                );
            }
            for (const entry of activeEntries) entry.resolve(result);
        } catch (err) {
            for (const entry of activeEntries) entry.reject(err);
            throw err;
        } finally {
            state.inFlight = false;
            if (state.activeInjections.length > 0) {
                state.pending.unshift(...state.activeInjections.splice(0));
            }
            if (state.consumedInjections.length > 0) {
                state.pending.unshift(...state.consumedInjections.splice(0));
            }
            if (state.pending.length > 0) {
                this.#schedule(key, state);
            } else if (!state.timer) {
                this.queues.delete(key);
            }
        }
    }

    #buildTurnContext(key, state, attempt, activeEntries) {
        return {
            key,
            attempt,
            canInject: attempt + 1 < this.maxInjectionPasses,
            consumeInjectedItems: () => {
                if (attempt + 1 >= this.maxInjectionPasses) return [];
                const entries = state.activeInjections.splice(0);
                state.consumedInjections.push(...entries);
                return entries.map((entry) => entry.item);
            },
            absorbInjectedItems: () => {
                if (attempt + 1 >= this.maxInjectionPasses) return [];
                const entries = state.activeInjections.splice(0);
                activeEntries.push(...entries);
                return entries.map((entry) => entry.item);
            },
            retryWithInjected: () => ({__llmQueueRetry: true})
        };
    }
}

function buildQueuedTurn(items, options = {}) {
    const messages = items.filter(Boolean);
    if (messages.length === 0) return '';

    const formatItem = (item, index) => {
        const parts = [];
        const text = (item.text || '').trim();
        if (text) parts.push(text);
        if (item.voiceText) parts.push(`[Voice note: "${item.voiceText}"]`);
        if (item.quotedText) parts.push(`[Replying to: "${item.quotedText}"]`);
        if (item.imageDesc) parts.push(`[Image: ${item.imageDesc}]`);
        const body = parts.length > 0 ? parts.join('\n') : '[empty message]';
        const sender = item.senderLabel ? `${item.senderLabel}: ` : '';
        return `${index + 1}. ${sender}${body}`;
    };

    if (messages.length === 1) {
        const [item] = messages;
        const text = (item.text || item.voiceText || '').trim();
        const contexts = [];
        if (item.quotedText) contexts.push(`[User is replying to: "${item.quotedText}"]`);
        if (item.imageDesc) contexts.push(`[User sent an image: ${item.imageDesc}]`);
        if (item.voiceText) contexts.push(`[User sent a voice note: "${item.voiceText}"]`);
        return `${text}${contexts.length ? `\n\n${contexts.join('\n')}` : ''}`;
    }

    const label = options.label || 'user';
    return (
        `The ${label} sent ${messages.length} messages in quick succession. ` +
        'Treat them as one combined turn, answer the latest combined intent, and do not answer each message separately.\n\n' +
        `Messages:\n${messages.map(formatItem).join('\n')}`
    );
}

module.exports = {
    LlmTriggerQueue,
    buildQueuedTurn,
    DEFAULT_STEER_DELAY_MS,
    DEFAULT_MAX_DELAY_MS
};
