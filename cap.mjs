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
    // A completed compaction is the context dropping. Nothing runs by itself afterwards, so the next settle (after the
    // next prompt) reads Pi's real size: over the cap again fires again, under it changes nothing.
    completed() { armed = true; },
    reset() { armed = true; },
  };
}
