// Entry point. Two independent parts, both measured in Pi's context tokens (`ctx.getContextUsage().tokens`):
//  - strategy `model` / `model-soft`: collapse_context and retrieve_context tools, labelled events, a meter notice;
//  - capAtTokens: when a run settles past the cap, ask Pi to compact (Pi's own summarizer). Nothing else is sent.
// Nothing here knows about a provider or a model: it reads Pi's messages and Pi's token estimate only.
import { CONFIG_DIR_NAME, estimateTokens, getAgentDir } from '@earendil-works/pi-coding-agent';
import { join } from 'node:path';
import { flagKeys, loadConfig, resolveConfig } from './config.mjs';
import { createCap } from './cap.mjs';
import { registerSelective } from './selective.ts';
import { stamp } from './schema.mjs';
import { compactionKind, createEventLog, shorten } from './eventlog.mjs';

export default function (pi) {
  for (const name of Object.values(flagKeys)) pi.registerFlag(name, { type: 'string', description: `Context compaction ${name}` });
  let config;
  let selective; // registered once, the first time a model strategy is active
  const cap = createCap();
  let lastFailure; // the latest manual-compaction failure Pi reported, to tell an abort from an error
  let capInFlight = false; // true while the cap's own ctx.compact() runs, so its compaction is logged as `cap`
  const log = createEventLog({ onError: (message) => console.error(`context-compaction: ${message}`) });

  pi.on('session_start', (_event, ctx) => {
    cap.reset();
    capInFlight = false;
    selective?.reset();
    try {
      const flags = Object.fromEntries(Object.values(flagKeys).map(name => [name, pi.getFlag(name)]));
      config = loadConfig({ agentDir: getAgentDir(), projectDir: join(ctx.cwd, CONFIG_DIR_NAME),
        projectTrusted: ctx.isProjectTrusted(), env: process.env, flags });
    } catch (error) {
      // loadConfig reports problems as warnings; an unexpected failure still must not stop the session.
      config = resolveConfig({ warnings: [`Configuration could not be loaded (${String(error)}); using defaults`] });
    }
    const { strategy, warnAtTokens, capAtTokens } = config.values;
    // A setup problem never stops the session: the model strategy stays inactive, and the warning is recorded.
    if (['model', 'model-soft'].includes(strategy) && !selective) {
      try { selective = registerSelective(pi, { getConfig: () => config, log }); }
      catch (error) { config.warnings.push(`Model strategy setup failed (${String(error)}); the model strategy is inactive for this session`); }
    }
    log.configure(config.values.logFile, ctx.cwd);
    for (const warning of config.warnings) {
      console.error(`context-compaction: ${warning}`);
      if (ctx.hasUI) ctx.ui.notify(`context-compaction: ${warning}`, 'warning');
    }
    pi.appendEntry('context-compaction-config', stamp({ strategy, warnAtTokens, capAtTokens, unit: 'tokens',
      sources: config.sources, warnings: config.warnings, automaticCompactionEnabled: pi.getSettings().compaction?.enabled !== false }));
    if (selective) {
      // The tools stay registered after the first model session; declare them to the model only while a model strategy is on.
      const names = ['collapse_context', 'retrieve_context'];
      const rest = pi.getActiveTools().filter(name => !names.includes(name));
      pi.setActiveTools(['model', 'model-soft'].includes(strategy) ? [...rest, ...names] : rest);
    }
    log.write(ctx, 'start', { strategy, warnAtTokens, capAtTokens, warnings: config.warnings });
    if (ctx.hasUI) ctx.ui.setStatus('context-compaction', `context: ${strategy}${capAtTokens ? `, cap ${capAtTokens}` : ''}`);
  });

  pi.registerCommand('context-compaction', {
    description: 'Show the effective context-compaction configuration',
    handler: async (_args, ctx) => {
      if (ctx.hasUI) ctx.ui.notify(JSON.stringify(config?.values ?? { error: 'not configured' }), 'info');
    },
  });

  // Every compaction Pi makes, whoever asked for it: Pi's threshold or overflow, a /compact, or the cap.
  // `tokensBefore` is Pi's context size, which includes the system prompt and tool definitions; the messages estimate does
  // not. So `tokensAfter` is the messages left plus the same overhead measured just before, which makes the two comparable.
  const messageTokens = (ctx) => ctx.sessionManager.buildSessionProjection().messages.reduce((sum, m) => sum + estimateTokens(m), 0);
  let messagesBefore = null;
  pi.on('session_before_compact', (_event, ctx) => {
    try { messagesBefore = messageTokens(ctx); } catch { messagesBefore = null; }
  });
  pi.on('session_compact', (event, ctx) => {
    const tokensBefore = event.compactionEntry?.tokensBefore ?? null;
    let tokensAfter = null;
    try {
      const overhead = tokensBefore != null && messagesBefore != null ? Math.max(0, tokensBefore - messagesBefore) : 0;
      tokensAfter = messageTokens(ctx) + overhead;
    } catch { /* the size after is a nice-to-have */ }
    messagesBefore = null;
    log.write(ctx, 'compaction', { kind: compactionKind(event.reason, capInFlight), tokensBefore, tokensAfter });
  });
  pi.on('session_compact_failed', (event, ctx) => {
    if (event.reason === 'manual') lastFailure = event;
    messagesBefore = null;
    log.write(ctx, 'compaction-failed', { kind: compactionKind(event.reason, capInFlight),
      error: shorten(event.errorMessage), aborted: Boolean(event.aborted) });
  });

  // The cap. `agent_settled` is final: the run is over and Pi will not continue by itself, so compacting here cannot
  // interrupt a turn, and there is no task left to continue; the next prompt starts from the compacted context.
  pi.on('agent_settled', async (event, ctx) => {
    const capAtTokens = config?.values.capAtTokens;
    if (!capAtTokens || event.aborted) return;
    const tokens = ctx.getContextUsage()?.tokens ?? null;
    if (!cap.check(tokens, capAtTokens)) return;
    lastFailure = undefined;
    capInFlight = true;
    const record = (fields) => pi.appendEntry('context-cap-compaction', stamp({ tokensBefore: tokens, capAtTokens, ...fields }));
    // Awaited, so a run that ends right after this boundary (print mode) does not cancel the compaction on its way out.
    await new Promise<void>((resolve) => {
      const failed = (error) => {
        capInFlight = false;
        record({ firstKeptEntryId: null, outcome: lastFailure?.aborted ? 'aborted' : 'failed', error: error.message });
        resolve();
      };
      try {
        ctx.compact({
          onComplete: (result) => {
            capInFlight = false;
            record({ tokensBefore: result.tokensBefore ?? tokens, firstKeptEntryId: result.firstKeptEntryId, outcome: 'completed' });
            cap.completed();
            resolve();
          },
          onError: failed,
        });
      } catch (error) { failed(error instanceof Error ? error : new Error(String(error))); }
    });
  });
}
