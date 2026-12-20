#!/usr/bin/env node

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const {
  installAntigravity,
  installCodex,
  listSkills,
  parseArgs,
  uninstallAntigravity,
  uninstallCodex,
} = require('../scripts/install-hooks');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'scripts', 'install-hooks.js');

function makeTempHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ponytail-install-hooks-'));
  return dir;
}

test('parseArgs defaults to both targets and handles flags', () => {
  assert.deepEqual(parseArgs([]), {
    targets: ['antigravity', 'codex'],
    uninstall: false,
    help: false,
  });
  assert.deepEqual(parseArgs(['--', '--antigravity']), {
    targets: ['antigravity'],
    uninstall: false,
    help: false,
  });
  assert.deepEqual(parseArgs(['--only', 'agy,codex', '--uninstall']), {
    targets: ['antigravity', 'codex'],
    uninstall: true,
    help: false,
  });
  assert.deepEqual(parseArgs(['--only=codex']), {
    targets: ['codex'],
    uninstall: false,
    help: false,
  });
  assert.deepEqual(parseArgs(['install', '--providers=codex,antigravity', '--global', '--yes']), {
    targets: ['codex', 'antigravity'],
    uninstall: false,
    help: false,
  });
  assert.throws(() => parseArgs(['--only', 'unknown']), /Unknown target/);
});

test('installAntigravity and installCodex preserve existing hooks, are idempotent, and execute cleanly', () => {
  const home = makeTempHome();
  try {
    const agyHooksFile = path.join(home, '.gemini', 'config', 'hooks.json');
    const codexHooksFile = path.join(home, '.codex', 'hooks.json');
    const agyOtherSkill = path.join(home, '.gemini', 'config', 'skills', 'impeccable', 'SKILL.md');
    const codexOtherSkill = path.join(home, '.agents', 'skills', 'caveman', 'SKILL.md');

    fs.mkdirSync(path.dirname(agyHooksFile), { recursive: true });
    fs.mkdirSync(path.dirname(codexHooksFile), { recursive: true });
    fs.mkdirSync(path.dirname(agyOtherSkill), { recursive: true });
    fs.mkdirSync(path.dirname(codexOtherSkill), { recursive: true });
    fs.writeFileSync(agyOtherSkill, '# impeccable\n');
    fs.writeFileSync(codexOtherSkill, '# caveman\n');

    fs.writeFileSync(agyHooksFile, JSON.stringify({
      'ai-memory': { SessionStart: [{ type: 'command', command: 'echo mem' }] },
    }, null, 2));
    fs.writeFileSync(codexHooksFile, JSON.stringify({
      hooks: {
        SessionStart: [{ hooks: [{ type: 'command', command: 'echo caveman' }] }],
      },
    }, null, 2));

    // Install twice to verify idempotency.
    const agy1 = installAntigravity({ home, nodeBin: process.execPath });
    installAntigravity({ home, nodeBin: process.execPath });
    const codex1 = installCodex({ home, nodeBin: process.execPath });
    installCodex({ home, nodeBin: process.execPath });

    assert.equal(agy1.skillCount, listSkills().length);
    assert.equal(codex1.skillCount, listSkills().length);

    const agyConfig = JSON.parse(fs.readFileSync(agyHooksFile, 'utf8'));
    assert.ok(agyConfig['ai-memory'], 'existing Antigravity hooks preserved');
    assert.ok(agyConfig.ponytail, 'ponytail key added');
    assert.equal(agyConfig.ponytail.SessionStart.length, 1);
    assert.equal(agyConfig.ponytail.PreInvocation.length, 1);
    assert.equal(agyConfig.ponytail.PreToolUse.length, 1);

    const codexConfig = JSON.parse(fs.readFileSync(codexHooksFile, 'utf8'));
    assert.equal(codexConfig.hooks.SessionStart.length, 2, 'existing + single ponytail SessionStart');
    assert.equal(codexConfig.hooks.UserPromptSubmit.length, 1);
    assert.equal(codexConfig.hooks.SubagentStart.length, 1);

    // End-to-end execution check on POSIX shells.
    if (fs.existsSync('/bin/sh')) {
      const agyRun = spawnSync('/bin/sh', ['-c', agyConfig.ponytail.SessionStart[0].command], {
        env: {
          PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
          HOME: home,
          ANTIGRAVITY_CONVERSATION_ID: 'test-conv',
          ANTIGRAVITY_APP_DATA_DIR: path.join(home, '.gemini', 'antigravity-cli'),
        },
        input: JSON.stringify({ conversationId: 'test-conv', cwd: home, workspacePaths: [home] }),
        encoding: 'utf8',
      });
      assert.equal(agyRun.status, 0, agyRun.stderr);
      const agyOut = JSON.parse(agyRun.stdout);
      assert.match(agyOut.injectSteps[0].systemMessage.systemMessage, /PONYTAIL MODE ACTIVE/);

      const codexCmd = codexConfig.hooks.SessionStart[1].hooks[0].command;
      const codexRun = spawnSync('/bin/sh', ['-c', codexCmd], {
        env: {
          PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
          HOME: home,
        },
        input: JSON.stringify({ source: 'startup' }),
        encoding: 'utf8',
      });
      assert.equal(codexRun.status, 0, codexRun.stderr);
      const codexOut = JSON.parse(codexRun.stdout);
      assert.equal(codexOut.hookSpecificOutput.hookEventName, 'SessionStart');
      assert.match(codexOut.hookSpecificOutput.additionalContext, /PONYTAIL MODE ACTIVE/);
    }

    // Uninstall removes only Ponytail's entries, runtime, and skills.
    uninstallAntigravity({ home });
    uninstallCodex({ home });

    const agyAfter = JSON.parse(fs.readFileSync(agyHooksFile, 'utf8'));
    assert.ok(agyAfter['ai-memory']);
    assert.equal(agyAfter.ponytail, undefined);
    assert.ok(fs.existsSync(agyOtherSkill));
    assert.equal(fs.existsSync(path.join(home, '.gemini', 'config', 'skills', 'ponytail')), false);
    assert.equal(fs.existsSync(path.join(home, '.gemini', 'config', 'ponytail')), false);

    const codexAfter = JSON.parse(fs.readFileSync(codexHooksFile, 'utf8'));
    assert.equal(codexAfter.hooks.SessionStart.length, 1);
    assert.equal(codexAfter.hooks.UserPromptSubmit, undefined);
    assert.equal(codexAfter.hooks.SubagentStart, undefined);
    assert.ok(fs.existsSync(codexOtherSkill));
    assert.equal(fs.existsSync(path.join(home, '.agents', 'skills', 'ponytail')), false);
    assert.equal(fs.existsSync(path.join(home, '.codex', 'ponytail')), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('refuses to overwrite malformed hooks.json', () => {
  const home = makeTempHome();
  try {
    const agyHooksFile = path.join(home, '.gemini', 'config', 'hooks.json');
    fs.mkdirSync(path.dirname(agyHooksFile), { recursive: true });
    fs.writeFileSync(agyHooksFile, '{ broken json');

    assert.throws(() => installAntigravity({ home }), SyntaxError);
    assert.equal(fs.readFileSync(agyHooksFile, 'utf8'), '{ broken json');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('CLI supports --help and --only in an isolated HOME', () => {
  const helpRun = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
  assert.equal(helpRun.status, 0);
  assert.match(helpRun.stdout, /Usage: ponytail/);

  const home = makeTempHome();
  try {
    const run = spawnSync(process.execPath, [CLI, '--', '--only', 'antigravity'], {
      env: { ...process.env, HOME: home, CODEX_HOME: path.join(home, '.codex') },
      encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr);
    assert.ok(fs.existsSync(path.join(home, '.gemini', 'config', 'hooks.json')));
    assert.equal(fs.existsSync(path.join(home, '.codex', 'hooks.json')), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
