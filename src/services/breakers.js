/**
 * Circuit breakers for external services (search, news, weather, GIFs, currency, …).
 *
 * A failing service is skipped for a while instead of being called (and waited on) every time:
 *   - 3 failures in a row → paused 1 min; each new trip doubles the pause, up to 15 min
 *   - 401/402/403 (key rejected, no credits) → paused 10 min at once
 *   - 429 (rate limited) → paused at once
 *   - 400/404 mean a bad query, not a broken service, and do not count
 * After the pause one request is let through (half-open); success closes the circuit.
 *
 * Usage around a call that can fail:
 *   const breaker = serviceBreaker('serper');
 *   if (breaker.allow()) { … breaker.success() … or breaker.failure(statusCode | err) }
 * or for a function that throws on failure: await guardService('giphy', () => fetchIt())
 */
const { logger } = require('../logger');

const BASE_COOLDOWN_MS = 60 * 1000;
const MAX_COOLDOWN_MS = 15 * 60 * 1000;
const AUTH_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_FAILURES = 3;

const breakers = new Map();

function describe(reason) {
  if (typeof reason === 'number') return `HTTP ${reason}`;
  return String(reason?.message || reason?.code || reason || 'error').slice(0, 160);
}

function statusOf(reason) {
  if (typeof reason === 'number') return reason;
  return Number(reason?.statusCode || reason?.status || 0);
}

class ServiceBreaker {
  constructor(name, options = {}) {
    this.name = name;
    this.maxFailures = options.maxFailures || MAX_FAILURES;
    this.baseCooldownMs = options.cooldownMs || BASE_COOLDOWN_MS;
    this.state = 'closed';
    this.failures = 0;
    this.trips = 0;
    this.openUntil = 0;
    this.lastError = '';
    this.skipped = 0;
  }

  /** False while the circuit is open: skip the service and use a fallback. */
  allow() {
    if (this.state !== 'open') return true;
    if (Date.now() >= this.openUntil) {
      this.state = 'half-open';
      logger.info(`[CIRCUIT] ${this.name} half-open, trying one request`);
      return true;
    }
    this.skipped++;
    return false;
  }

  success() {
    if (this.state !== 'closed') logger.info(`[CIRCUIT] ${this.name} recovered`);
    this.state = 'closed';
    this.failures = 0;
    this.trips = 0;
    this.lastError = '';
  }

  /** Records a failure: an HTTP status code or an error. */
  failure(reason) {
    const status = statusOf(reason);
    if (status === 400 || status === 404) return; // the request was wrong, not the service
    this.lastError = describe(reason);
    this.failures++;
    if ([401, 402, 403].includes(status)) return this.open(AUTH_COOLDOWN_MS);
    if (status === 429 || this.state === 'half-open' || this.failures >= this.maxFailures) {
      const cooldown = Math.min(this.baseCooldownMs * 2 ** this.trips, MAX_COOLDOWN_MS);
      this.trips++;
      return this.open(cooldown);
    }
  }

  open(ms) {
    this.state = 'open';
    this.openUntil = Date.now() + ms;
    logger.warn(
      `[CIRCUIT] ${this.name} paused for ${Math.round(ms / 1000)}s after ${this.failures} failure(s): ${this.lastError}`
    );
  }

  reset() {
    this.state = 'closed';
    this.failures = 0;
    this.trips = 0;
    this.openUntil = 0;
  }

  status() {
    const open = this.state === 'open' && Date.now() < this.openUntil;
    return {
      name: this.name,
      state: open ? 'open' : this.state === 'open' ? 'half-open' : this.state,
      failures: this.failures,
      retryInSec: open ? Math.ceil((this.openUntil - Date.now()) / 1000) : 0,
      lastError: this.lastError,
      skipped: this.skipped
    };
  }
}

function serviceBreaker(name, options) {
  if (!breakers.has(name)) breakers.set(name, new ServiceBreaker(name, options));
  return breakers.get(name);
}

class ServicePausedError extends Error {
  constructor(name) {
    super(`${name} is paused after repeated failures`);
    this.servicePaused = true;
  }
}

/** Runs fn through the breaker. fn throws (or rejects) on failure; a paused service throws. */
async function guardService(name, fn) {
  const breaker = serviceBreaker(name);
  if (!breaker.allow()) throw new ServicePausedError(name);
  try {
    const result = await fn();
    breaker.success();
    return result;
  } catch (err) {
    breaker.failure(err);
    throw err;
  }
}

/** Error carrying an HTTP status, so the breaker can tell bad keys from outages. */
function httpError(service, statusCode) {
  const err = new Error(`${service} returned HTTP ${statusCode}`);
  err.statusCode = statusCode;
  return err;
}

function serviceBreakerStatus() {
  return [...breakers.values()].map((b) => b.status());
}

function resetServiceBreakers() {
  for (const b of breakers.values()) b.reset();
}

module.exports = {
  ServiceBreaker,
  serviceBreaker,
  guardService,
  httpError,
  serviceBreakerStatus,
  resetServiceBreakers
};
