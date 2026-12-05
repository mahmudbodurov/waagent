'use strict';

// Per-chat turn lock.
//
// Agent turns for a single chat are triggered from several independent places:
// inbound user messages (serialized among themselves by LlmTriggerQueue),
// scheduled tasks, interrupted-run recovery, and on-demand summaries. Nothing
// coordinated those sources with each other, so a scheduled task could run
// concurrently with a live user turn in the same chat — both reading and
// writing the same shared history, producing interleaved context, repeated
// tool calls and duplicated answers.
//
// `runExclusive(key, fn)` chains calls sharing a key so they run strictly one
// at a time. Acquiring it inside callLLMWithTools (keyed by gid) gives every
// agent turn a single per-chat critical section regardless of trigger source.
// A run's failure never breaks the chain for the next waiter.

// Append `run` to the chain identified by `key` so calls sharing a key execute
// strictly one after another. Generic over the chains map so callers can keep
// independent lock spaces (e.g. scheduled-task serialization vs. the shared
// per-chat lock) without risk of cross-talk or self-deadlock.
function chainPerKey(chains, key, run) {
  const prev = chains.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(() => run());
  chains.set(key, next);
  const cleanup = () => {
    if (chains.get(key) === next) chains.delete(key);
  };
  // Attach cleanup without creating an unhandled rejection when `next` rejects.
  next.then(cleanup, cleanup);
  return next;
}

const chatChains = new Map();

// Shared per-chat critical section. Calls with the same key run sequentially;
// different keys run concurrently. A falsy key runs immediately without
// locking (no shared chat history to protect).
function runExclusive(key, run) {
  if (!key) return Promise.resolve().then(() => run());
  return chainPerKey(chatChains, key, run);
}

module.exports = { chainPerKey, runExclusive, _chatChains: chatChains };
