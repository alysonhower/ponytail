/**
 * Tests the DeepSeek Harness Cordis plugin (dsh-plugin/index.js) against a stub
 * Cordis context covering agent/created, agent/pre-step, and subagent/start.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_ENTRY = path.join(ROOT, 'dsh-plugin', 'index.js');

async function loadPlugin(entryPath = PLUGIN_ENTRY, pluginConfig = {}, services = {}) {
  const mod = await import(`${pathToFileURL(entryPath).href}?v=${Date.now()}-${Math.random()}`);
  const handlers = new Map();
  const ctx = {
    on: (event, fn) => handlers.set(event, fn),
    get: (name) => services[name],
  };
  mod.apply(ctx, pluginConfig);
  return { mod, handlers };
}

test('dsh-plugin registers Cordis lifecycle hooks, switches levels, and injects subagents', async () => {
  const prevDefault = process.env.PONYTAIL_DEFAULT_MODE;
  const prevMatcher = process.env.PONYTAIL_SUBAGENT_MATCHER;
  process.env.PONYTAIL_DEFAULT_MODE = 'full';
  delete process.env.PONYTAIL_SUBAGENT_MATCHER;

  try {
    const childInjected = [];
    const childAgent = { session: { id: 'child-1' }, inject: (m) => childInjected.push(m) };
    const { mod, handlers } = await loadPlugin(PLUGIN_ENTRY, {}, {
      agents: new Map([['child-1', childAgent]]),
    });

    assert.equal(mod.name, 'ponytail-dsh-hook');
    assert.deepEqual(mod.inject, []);
    assert.deepEqual([...handlers.keys()], ['agent/created', 'agent/pre-step', 'subagent/start']);

    // 1. SessionStart via agent/created
    const injected = [];
    const agent = { session: { id: 'sess-1' }, inject: (m) => injected.push(m) };
    await handlers.get('agent/created')({ agent, source: 'startup' });
    assert.equal(injected.length, 1);
    assert.match(injected[0].content[0].text, /PONYTAIL MODE ACTIVE — level: full/);

    // 2. Switch to ultra via agent/pre-step
    const switchDecision = await handlers.get('agent/pre-step')(
      {
        agent,
        messages: [{ role: 'user', content: [{ type: 'text', text: '/ponytail ultra' }] }],
      },
      async () => ({ kind: 'enter', messages: [] }),
    );
    assert.equal(switchDecision.kind, 'enter');
    assert.equal(switchDecision.messages.length, 1);
    assert.match(switchDecision.messages[0].content[0].text, /PONYTAIL MODE CHANGED — level: ultra/);

    // 3. Compaction preserves live ultra level
    await handlers.get('agent/created')({ agent, source: 'compact' });
    assert.equal(injected.length, 2);
    assert.match(injected[1].content[0].text, /PONYTAIL MODE ACTIVE — level: ultra/);

    // 4. Subagent inherits parent's live ultra level
    handlers.get('subagent/start')({ id: 'child-1', parentId: 'sess-1', type: 'coder' });
    assert.equal(childInjected.length, 1);
    assert.match(childInjected[0].content[0].text, /PONYTAIL MODE ACTIVE — level: ultra/);

    // 5. Deactivation turns mode off
    const offDecision = await handlers.get('agent/pre-step')(
      {
        agent,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'stop ponytail' }] }],
      },
      async () => ({ kind: 'enter', messages: [] }),
    );
    assert.equal(offDecision.messages[0].content[0].text, 'PONYTAIL MODE OFF');

    // 6. Ordinary prompt passes through untouched
    const ordinary = await handlers.get('agent/pre-step')(
      {
        agent,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'fix the login bug' }] }],
      },
      async () => ({ kind: 'enter', messages: [{ role: 'user', content: [{ type: 'text', text: 'fix the login bug' }] }] }),
    );
    assert.equal(ordinary.messages.length, 1);
  } finally {
    if (prevDefault === undefined) delete process.env.PONYTAIL_DEFAULT_MODE;
    else process.env.PONYTAIL_DEFAULT_MODE = prevDefault;
    if (prevMatcher === undefined) delete process.env.PONYTAIL_SUBAGENT_MATCHER;
    else process.env.PONYTAIL_SUBAGENT_MATCHER = prevMatcher;
  }
});

test('installed standalone dsh-plugin bundle works outside the repo tree', async () => {
  const { installDsh } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'install-hooks.js')).href);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ponytail-dsh-installed-'));
  try {
    const res = installDsh({ scope: 'project', cwd: tmp, home: tmp });
    const installedEntry = path.join(res.pluginDir, 'index.js');
    assert.ok(fs.existsSync(installedEntry));
    const { handlers } = await loadPlugin(installedEntry);
    const injected = [];
    await handlers.get('agent/created')({
      agent: { session: { id: 's-standalone' }, inject: (m) => injected.push(m) },
      source: 'startup',
    });
    assert.equal(injected.length, 1);
    assert.match(injected[0].content[0].text, /PONYTAIL MODE ACTIVE/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
