import { generateSummaryWithUsage } from '@earendil-works/pi-coding-agent';
import { planAutoCompaction } from './auto.mjs';
import { oldestEviction } from './fallback.mjs';
import { stamp } from './schema.mjs';

// Native summary helper with a pairing-safe, exact recent-event split.
export function registerAuto(pi, control) {
  pi.on('session_before_compact', async (event, ctx) => {
    if (!['auto-hard', 'model-hard'].includes(control.getConfig()?.values.strategy)) return;
    try {
      const config = control.getConfig().values;
      const initial = ctx.sessionManager.getBranch().find(e => e.type === 'message' && e.message.role === 'user');
      if (!initial) throw new Error('initial instruction unavailable');
      const content = initial.message.content;
      if (typeof content !== 'string' && (!Array.isArray(content) || content.some(part => part.type !== 'text'))) {
        throw new Error('initial instruction has unsupported non-text content');
      }
      const original = typeof content === 'string' ? content : content.map(part => part.text).join('\n');
      const plan = planAutoCompaction(ctx.sessionManager.buildSessionProjection().entries, initial.id, config.keepRecentEvents);
      if (!plan) throw new Error('no older events can be compacted without losing the retained suffix');
      let working = plan.prefix;
      const dropped = [];
      for (let attempt = 1; attempt <= config.maxOverflowRetries; attempt++) {
        try {
          const messages = working.flatMap(entry => entry.messages.filter(m => m.role !== 'system'));
          const summary = await generateSummaryWithUsage(messages, ctx.model, undefined, undefined, undefined, event.signal,
            event.customInstructions, undefined, ctx.thinkingLevel,
            (model, context, opts) => ctx.modelRegistry.streamSimple(model, context, opts));
          return { compaction: {
            summary: `Original instruction (preserved verbatim):\n${original}\n\n${summary.text}`,
            firstKeptEntryId: plan.firstKeptEntryId, tokensBefore: event.preparation.tokensBefore,
            usage: summary.usage, details: stamp({ strategy: config.strategy, retained: plan.retained, droppedForFit: dropped, summaryAttempts: attempt }),
          } };
        } catch (error) {
          if (!String(error).includes('CONTEXT_BUDGET') || attempt >= config.maxOverflowRetries) throw error;
          const targets = oldestEviction(working, initial.id, 0);
          if (!targets) throw error;
          dropped.push(...targets);
          pi.appendEntry('context-summary-eviction', stamp({ targets, attempt, strategy: config.strategy }));
          const removed = new Set(targets);
          working = working.filter(entry => !removed.has(entry.sourceEntry.id));
        }
      }
    } catch (error) {
      pi.appendEntry('context-auto-summary-failed', stamp({ reason: String(error) }));
      return { cancel: true };
    }
  });
}
