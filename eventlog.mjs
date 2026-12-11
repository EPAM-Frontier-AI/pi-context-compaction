import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';

// One JSON line per event in a file the user chose (`logFile`), so how a model and Pi use compaction can be read without
// parsing session files. Off when no file is set. Logging never stops or slows a session: a failed write is reported
// once and the log is switched off for the rest of the session.
export const LOG_VERSION = 1;

// "pi/dev" → team "pi", member "dev"; a name without "/" is a member with no team.
export function identity(name) {
  if (!name) return { team: null, member: null };
  const slash = name.indexOf('/');
  return slash < 0 ? { team: null, member: name } : { team: name.slice(0, slash), member: name.slice(slash + 1) };
}

// Which compaction this was. Pi reports `manual` both for /compact and for an extension's ctx.compact(); the cap is the
// only caller here, so a manual compaction while the cap's own request is in flight is the cap's.
export function compactionKind(reason, capInFlight) {
  return reason === 'manual' && capInFlight ? 'cap' : reason;
}

// Error text in the log is capped, so one provider error cannot bloat it.
export const shorten = (text, max = 300) => (text == null ? null : String(text).length > max ? `${String(text).slice(0, max)}…` : String(text));

export function createEventLog({ onError = () => {} } = {}) {
  let path = null;
  return {
    // `file` comes from the configuration; a relative path is taken from the session's working directory.
    configure(file, cwd) { path = file ? (isAbsolute(file) ? file : resolve(cwd, file)) : null; return path; },
    get path() { return path; },
    write(ctx, event, fields = {}) {
      if (!path) return;
      const sm = ctx?.sessionManager;
      const record = { v: LOG_VERSION, ts: new Date().toISOString(), event, ...identity(sm?.getSessionName?.()),
        session: sm?.getSessionId?.() ?? null, model: ctx?.model ? `${ctx.model.provider}/${ctx.model.id}` : null, ...fields };
      try {
        mkdirSync(dirname(path), { recursive: true });
        appendFileSync(path, `${JSON.stringify(record)}\n`); // one short write per line, so concurrent roles do not interleave
      } catch (error) {
        const failed = path; path = null;
        onError(`Could not write the event log ${failed} (${error?.message ?? error}); logging is off for this session`);
      }
    },
  };
}
