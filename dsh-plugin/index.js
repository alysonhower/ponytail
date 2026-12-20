/**
 * Ponytail lifecycle hook plugin for DeepSeek Harness (Cordis).
 *
 * Bridges three native DSH lifecycle seams directly to Ponytail's config and
 * instruction builder in-process (no shell spawn or PATH dependency):
 *
 *  - `agent/created`  -> SessionStart (inject active default or compacted level)
 *  - `agent/pre-step` -> UserPromptSubmit (/ponytail level switches & off)
 *  - `subagent/start` -> SubagentStart (inject active ruleset into child agents)
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const name = 'ponytail-dsh-hook';
export const inject = [];

const MAX_SESSIONS = 256;
const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

function loadPonytailModules() {
  const hookDirs = [join(PLUGIN_DIR, 'hooks'), join(PLUGIN_DIR, '..', 'hooks')];
  const hooksDir = hookDirs.find((dir) => existsSync(join(dir, 'ponytail-config.js')));
  if (!hooksDir) {
    throw new Error('ponytail-dsh-hook: ponytail-config.js not found beside plugin');
  }
  const config = require(join(hooksDir, 'ponytail-config.js'));
  const instructions = require(join(hooksDir, 'ponytail-instructions.js'));
  return { config, instructions };
}

function resolveSkillPath() {
  const candidates = [
    join(PLUGIN_DIR, 'rules', 'ponytail', 'SKILL.md'),
    join(PLUGIN_DIR, 'skills', 'ponytail', 'SKILL.md'),
    join(PLUGIN_DIR, '..', 'SKILL.md'),
    join(PLUGIN_DIR, '..', 'skills', 'ponytail', 'SKILL.md'),
  ];
  return candidates.find((p) => existsSync(p)) || null;
}

function buildInstructions(instructions, mode) {
  const skillPath = resolveSkillPath();
  if (skillPath) {
    try {
      const body = readFileSync(skillPath, 'utf8');
      return 'PONYTAIL MODE ACTIVE — level: ' + mode + '\n\n'
        + instructions.filterSkillBodyForMode(body, mode);
    } catch {
      // Fall through to bundled builder.
    }
  }
  return instructions.getPonytailInstructions(mode);
}

function modelMessage(text) {
  return {
    role: 'user',
    id: randomUUID(),
    source: { kind: `plugin:${name}`, plugin: name, form: 'advisory' },
    content: [{ type: 'text', text }],
  };
}

function sessionIdOf(agent) {
  const id = agent?.session?.id;
  return id === undefined || id === null ? '' : String(id);
}

function extractPrompt(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return '';
  const parts = [];
  for (const msg of messages) {
    if (!msg || !Array.isArray(msg.content)) continue;
    for (const block of msg.content) {
      if (block && block.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text);
      }
    }
  }
  return parts.join('\n').trim().toLowerCase();
}

function rememberMode(sessions, sessionId, mode) {
  if (!sessionId) return;
  if (mode === null || mode === 'off') {
    sessions.set(sessionId, 'off');
  } else {
    sessions.set(sessionId, mode);
  }
  if (sessions.size > MAX_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (oldest !== undefined) sessions.delete(oldest);
  }
}

function compileSubagentMatcher() {
  try {
    return process.env.PONYTAIL_SUBAGENT_MATCHER
      ? new RegExp(process.env.PONYTAIL_SUBAGENT_MATCHER, 'i')
      : null;
  } catch {
    return null;
  }
}

export function apply(ctx, pluginConfig = {}) {
  if (pluginConfig.enabled === false) return;

  const { config, instructions } = loadPonytailModules();
  /** sessionId -> 'lite' | 'full' | 'ultra' | 'off' */
  const sessions = new Map();
  let lastActiveMode = null;

  const setSessionMode = (sessionId, mode) => {
    rememberMode(sessions, sessionId, mode);
    lastActiveMode = mode && mode !== 'off' ? mode : null;
  };

  ctx.on('agent/created', async ({ agent, source } = {}) => {
    try {
      const sessionId = sessionIdOf(agent);
      const mode = source === 'compact'
        ? (sessions.get(sessionId) || 'off')
        : config.getDefaultMode();
      setSessionMode(sessionId, mode);
      if (!mode || mode === 'off') return;
      const text = buildInstructions(instructions, mode);
      if (text && typeof agent?.inject === 'function') {
        agent.inject(modelMessage(text));
      }
    } catch {
      // Never block session creation.
    }
  });

  ctx.on('agent/pre-step', async ({ agent, messages } = {}, next) => {
    let forwarded = false;
    const pass = () => {
      forwarded = true;
      return next();
    };
    try {
      if (!Array.isArray(messages) || messages.length === 0) return pass();
      const sessionId = sessionIdOf(agent);
      const prompt = extractPrompt(messages);
      if (!prompt) return pass();

      let reply = '';
      let handled = false;

      if (/^[/@$]ponytail/.test(prompt)) {
        const parts = prompt.split(/\s+/);
        const cmd = parts[0].replace(/^[@$]/, '/');
        const arg = parts[1] || '';

        if (cmd === '/ponytail' || cmd === '/ponytail:ponytail') {
          if (arg === 'default') {
            const dmode = parts[2];
            if (dmode === 'off' || dmode === 'lite' || dmode === 'full' || dmode === 'ultra') {
              try {
                config.writeDefaultMode(dmode);
                reply = 'PONYTAIL DEFAULT SET — new sessions start in ' + dmode + '.';
              } catch (err) {
                reply = 'PONYTAIL DEFAULT NOT SAVED. ' + (err?.message || String(err));
              }
              handled = true;
            }
          } else if (arg === 'lite' || arg === 'full' || arg === 'ultra') {
            setSessionMode(sessionId, arg);
            reply = 'PONYTAIL MODE CHANGED — level: ' + arg + '\n\n' + buildInstructions(instructions, arg);
            handled = true;
          } else if (arg === 'off') {
            setSessionMode(sessionId, 'off');
            reply = 'PONYTAIL MODE OFF';
            handled = true;
          } else if (arg === '') {
            const live = sessions.get(sessionId);
            if (live && live !== 'off') {
              reply = 'PONYTAIL MODE ACTIVE — level: ' + live;
            } else {
              const nextMode = config.getDefaultMode() === 'off' ? 'full' : config.getDefaultMode();
              setSessionMode(sessionId, nextMode);
              reply = 'PONYTAIL MODE CHANGED — level: ' + nextMode + '\n\n' + buildInstructions(instructions, nextMode);
            }
            handled = true;
          }
        }
      }

      if (!handled && config.isDeactivationCommand(prompt)) {
        setSessionMode(sessionId, 'off');
        reply = 'PONYTAIL MODE OFF';
      }

      if (!reply) return pass();
      forwarded = true;
      const downstream = await next();
      if (!downstream || downstream.kind !== 'enter') return downstream;
      return {
        ...downstream,
        messages: [...(downstream.messages ?? []), modelMessage(reply)],
      };
    } catch {
      return forwarded ? { kind: 'enter', messages: messages ?? [] } : pass();
    }
  });

  ctx.on('subagent/start', (info) => {
    try {
      const parentId = info?.parentId ? String(info.parentId) : '';
      const mode = (parentId && sessions.get(parentId)) || lastActiveMode || config.getDefaultMode();
      if (!mode || mode === 'off') return;

      const matcher = compileSubagentMatcher();
      const agentType = String(info?.type || info?.agentType || info?.name || '').trim();
      if (matcher && agentType && !matcher.test(agentType)) return;

      const child = ctx.get?.('agents', false)?.get?.(info?.id);
      if (!child || typeof child.inject !== 'function') return;
      const text = buildInstructions(instructions, mode);
      if (text) child.inject(modelMessage(text));
    } catch {
      // Never block subagent creation.
    }
  });
}
