// Decides when a settled run should compact. One crossing of the cap fires once; the cap re-arms only after the context
// has been seen at or below it, so a compaction that fails, or that leaves the context above the cap, never loops.
export function createCap() {
  let armed = true;
  return {
    // `tokens` is Pi's context estimate (null when unknown, for example right after a compaction). True: compact now.
    check(tokens, capAtTokens) {
      if (!capAtTokens || tokens == null || !Number.isFinite(tokens)) return false;
      if (tokens <= capAtTokens) { armed = true; return false; }
      if (!armed) return false;
      armed = false;
      return true;
    },
    // After a completed compaction Pi's estimate stays unknown until the next response, so use Pi's estimate of the new
    // size: a context that fell to or under the cap is armed again at once, one that is still over it stays disarmed.
    compacted(tokensAfter, capAtTokens) { if (Number.isFinite(tokensAfter) && tokensAfter <= capAtTokens) armed = true; },
    reset() { armed = true; },
  };
}
