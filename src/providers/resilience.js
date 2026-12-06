const { logger } = require('../logger');

function withTimeout(promiseFn, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label || 'Operation'} timed out after ${ms}ms`));
    }, ms);
    promiseFn().then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function withRetry(fn, options = {}) {
  const maxRetries = options.maxRetries || 2;
  const baseDelay = options.baseDelay || 1000;
  const shouldRetry = options.shouldRetry || defaultShouldRetry;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt === maxRetries || !shouldRetry(err)) throw err;
      const delay = baseDelay * Math.pow(2, attempt);
      const jitter = Math.random() * 200;
      logger.warn(
        `[RETRY] attempt ${attempt + 1}/${maxRetries} failed, retrying in ${delay + jitter}ms: ${errorMessage(err)}`
      );
      await new Promise((r) => setTimeout(r, delay + jitter));
    }
  }
}

function errorMessage(err) {
  return err?.message || err?.code || 'empty provider error';
}

function defaultShouldRetry(err) {
  const message = errorMessage(err);
  const statusCode = Number(err?.statusCode || err?.status || 0);
  if (statusCode >= 400 && statusCode < 500) return false;
  if (/\b4\d\d\b/.test(message)) return false;
  if (!err?.message && !err?.code) return false;
  // Setup problems do not fix themselves in a second: missing key, app not running, bad host.
  if (/key is not set|not configured/i.test(message)) return false;
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN/.test(`${err?.code || ''} ${message}`)) return false;
  return true;
}

const BILLING_PAUSE_MS = 30 * 60 * 1000;

/** Out of credits / quota: retrying in a minute will not help. */
function isBillingError(err) {
  const statusCode = Number(err?.statusCode || err?.status || 0);
  const message = errorMessage(err);
  return (
    statusCode === 402 ||
    /\b402\b|insufficient_quota|usage credits|exceeded your current quota|billing/i.test(message)
  );
}

class CircuitBreaker {
  constructor(name, options = {}) {
    this.name = name;
    this.maxFailures = options.maxFailures || 3;
    this.resetTimeout = options.resetTimeout || 30000;
    this.failures = 0;
    this.lastFailureTime = 0;
    this.state = 'closed';
  }

  async call(fn) {
    if (this.state === 'open') {
      const elapsed = Date.now() - this.lastFailureTime;
      if (elapsed >= this.openWindow()) {
        this.state = 'half-open';
        logger.info(`[CIRCUIT] ${this.name} half-open, allowing test request`);
      } else {
        const remaining = Math.ceil((this.openWindow() - elapsed) / 1000);
        throw new Error(
          `${this.name} circuit open (${remaining}s remaining, ${this.failures} failures)`
        );
      }
    }

    try {
      const result = await fn();
      if (this.state === 'half-open') {
        logger.info(`[CIRCUIT] ${this.name} recovered, circuit closed`);
      }
      this.failures = 0;
      this.openFor = 0;
      this.state = 'closed';
      return result;
    } catch (err) {
      this.failures++;
      this.lastFailureTime = Date.now();
      this.lastError = errorMessage(err).split('\n')[0].slice(0, 160);
      this.openFor = isBillingError(err) ? BILLING_PAUSE_MS : this.resetTimeout;
      if (
        (this.failures >= this.maxFailures || this.openFor > this.resetTimeout) &&
        this.state !== 'open'
      ) {
        this.state = 'open';
        logger.warn(
          `[CIRCUIT] ${this.name} tripped open (${this.failures} failures, reset in ${this.openWindow()}ms)`
        );
      }
      throw err;
    }
  }

  /** How long the breaker stays open: longer after a billing error. */
  openWindow() {
    return this.openFor || this.resetTimeout;
  }

  isOpen() {
    if (this.state === 'open') {
      const elapsed = Date.now() - this.lastFailureTime;
      if (elapsed >= this.openWindow()) {
        this.state = 'half-open';
        logger.info(`[CIRCUIT] ${this.name} auto-recovered after timeout, half-open`);
        return false;
      }
      return true;
    }
    return false;
  }

  reset() {
    this.failures = 0;
    this.state = 'half-open';
    logger.info(`[CIRCUIT] ${this.name} manually reset to half-open`);
  }

  status() {
    const retryInSec =
      this.state === 'open'
        ? Math.max(0, Math.ceil((this.openWindow() - (Date.now() - this.lastFailureTime)) / 1000))
        : 0;
    return {
      name: this.name,
      state: this.state,
      failures: this.failures,
      retryInSec,
      lastError: this.failures ? this.lastError || '' : ''
    };
  }
}

module.exports = {
  withTimeout,
  withRetry,
  CircuitBreaker,
  defaultShouldRetry,
  errorMessage,
  isBillingError
};
