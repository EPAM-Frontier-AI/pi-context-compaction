// Entry point. Two independent parts, both measured in Pi's context tokens (`ctx.getContextUsage().tokens`):
//  - strategy `model` / `model-soft`: collapse_context and retrieve_context tools, labelled events, a meter notice;
//  - capAtTokens: when a run settles past the cap, ask Pi to compact (Pi's own summarizer). Nothing else is sent.
// Nothing here knows about a provider or a model: it reads Pi's messages and Pi's token estimate only.
import { CONFIG_DIR_NAME, getAgentDir } from '@earendil-works/pi-coding-agent';
import { join } from 'node:path';
import { flagKeys, loadConfig, resolveConfig } from './config.mjs';
import { createCap } from './cap.mjs';
import { registerSelective } from './selective.ts';
import { stamp } from './schema.mjs';

export default function (pi) {
  for (const name of Object.values(flagKeys)) pi.registerFlag(name, { type: 'string', description: `Context compaction ${name}` });
  let config;
  let selective; // registered once, the first time a model strategy is active
  const cap = createCap();
  let lastFailure; // the latest manual-compaction failure Pi reported, to tell an abort from an error

  pi.on('session_start', (_event, ctx) => {
    cap.reset();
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
      try { selective = registerSelective(pi, { getConfig: () => config }); }
      catch (error) { config.warnings.push(`Model strategy setup failed (${String(error)}); the model strategy is inactive for this session`); }
    }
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
    if (ctx.hasUI) ctx.ui.setStatus('context-compaction', `context: ${strategy}${capAtTokens ? `, cap ${capAtTokens}` : ''}`);
  });

  pi.registerCommand('context-compaction', {
    description: 'Show the effective context-compaction configuration',
    handler: async (_args, ctx) => {
      if (ctx.hasUI) ctx.ui.notify(JSON.stringify(config?.values ?? { error: 'not configured' }), 'info');
    },
  });

  pi.on('session_compact_failed', (event) => { if (event.reason === 'manual') lastFailure = event; });

  // The cap. `agent_settled` is final: the run is over and Pi will not continue by itself, so compacting here cannot
  // interrupt a turn, and there is no task left to continue; the next prompt starts from the compacted context.
  pi.on('agent_settled', async (event, ctx) => {
    const capAtTokens = config?.values.capAtTokens;
    if (!capAtTokens || event.aborted) return;
    const tokens = ctx.getContextUsage()?.tokens ?? null;
    if (!cap.check(tokens, capAtTokens)) return;
    lastFailure = undefined;
    const record = (fields) => pi.appendEntry('context-cap-compaction', stamp({ tokensBefore: tokens, capAtTokens, ...fields }));
    // Awaited, so a run that ends right after this boundary (print mode) does not cancel the compaction on its way out.
    await new Promise<void>((resolve) => {
      const failed = (error) => {
        record({ firstKeptEntryId: null, outcome: lastFailure?.aborted ? 'aborted' : 'failed', error: error.message });
        resolve();
      };
      try {
        ctx.compact({
          onComplete: (result) => {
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
