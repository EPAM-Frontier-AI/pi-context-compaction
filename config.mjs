import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const defaults = { strategy: 'timing', budgetTokens: 16000, warningTokens: 16000, autoTriggerRatio: 0.8,
  keepRecentEvents: 10, maxOverflowRetries: 3 };
const envKeys = { strategy: 'PI_CONTEXT_STRATEGY', budgetTokens: 'PI_CONTEXT_BUDGET_TOKENS', warningTokens: 'PI_CONTEXT_WARNING_TOKENS',
  autoTriggerRatio: 'PI_CONTEXT_AUTO_TRIGGER_RATIO', keepRecentEvents: 'PI_CONTEXT_KEEP_RECENT_EVENTS', maxOverflowRetries: 'PI_CONTEXT_MAX_OVERFLOW_RETRIES' };
const flagKeys = { strategy: 'compaction-strategy', budgetTokens: 'compaction-budget', warningTokens: 'compaction-warning',
  autoTriggerRatio: 'compaction-auto-ratio', keepRecentEvents: 'compaction-keep-recent', maxOverflowRetries: 'compaction-max-retries' };
const strategies = ['off', 'Ext-A', 'Ext-B', 'Int-A', 'Int-B-Hard', 'Int-B-Soft', 'timing'];

function checkObject(source, name) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error(`${name} must be an object`);
  for (const key of Object.keys(source)) if (!(key in defaults)) throw new Error(`Unknown ${name} setting: ${key}`);
}
function parseValue(key, value, fromText) {
  if (key === 'strategy') {
    if (!strategies.includes(value)) throw new Error('Invalid context strategy');
    return value;
  }
  if (fromText) {
    const pattern = key === 'autoTriggerRatio' ? /^(?:0(?:\.\d+)?|1(?:\.0+)?)$/ : /^\d+$/;
    if (typeof value !== 'string' || !pattern.test(value)) throw new Error(`Invalid ${key}`);
    value = Number(value);
  }
  if (key === 'autoTriggerRatio') {
    if (typeof value !== 'number' || !(value > 0 && value <= 1)) throw new Error(`Invalid ${key}`);
  } else {
    const min = key === 'budgetTokens' || key === 'maxOverflowRetries' ? 1 : 0;
    if (!Number.isSafeInteger(value) || value < min) throw new Error(`Invalid ${key}`);
  }
  return value;
}
export function resolveConfig({ agent = {}, project = {}, projectTrusted = false, env = {}, flags = {} } = {}) {
  checkObject(agent, 'agent');
  if (projectTrusted) checkObject(project, 'project');
  const values = { ...defaults }, sources = Object.fromEntries(Object.keys(defaults).map(key => [key, 'default']));
  function apply(source, name) {
    for (const [key, value] of Object.entries(source)) { values[key] = parseValue(key, value, false); sources[key] = name; }
  }
  apply(agent, 'agent');
  if (projectTrusted) apply(project, 'project');
  for (const [key, name] of Object.entries(envKeys)) if (env[name] !== undefined) {
    values[key] = parseValue(key, env[name], key !== 'strategy'); sources[key] = 'env';
  }
  for (const [key, name] of Object.entries(flagKeys)) if (flags[name] !== undefined) {
    values[key] = parseValue(key, flags[name], key !== 'strategy'); sources[key] = 'cli';
  }
  return { values, sources };
}
function readConfig(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { if (error?.code === 'ENOENT') return {}; throw error; }
}
export function loadConfig({ agentDir, projectDir, projectTrusted, env, flags }) {
  return resolveConfig({ agent: readConfig(join(agentDir, 'context-compaction.json')),
    project: projectTrusted ? readConfig(join(projectDir, 'context-compaction.json')) : {}, projectTrusted, env, flags });
}
export { flagKeys };
