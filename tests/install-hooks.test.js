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
  installDsh,
  listSkills,
  parseArgs,
  uninstallAntigravity,
  uninstallCodex,
  uninstallDsh,
} = require('../scripts/install-hooks');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'scripts', 'install-hooks.js');

function makeTempDir(prefix = 'ponytail-install-hooks-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('parseArgs defaults to global antigravity+codex and supports --providers, --project, and dsh', () => {
  assert.deepEqual(parseArgs([]), {
    targets: ['antigravity', 'codex'],
    uninstall: false,
    help: false,
    scope: 'global',
  });
  assert.deepEqual(parseArgs(['--', '--antigravity']), {
    targets: ['antigravity'],
    uninstall: false,
    help: false,
    scope: 'global',
  });
  assert.deepEqual(parseArgs(['--only', 'agy,codex', '--uninstall']), {
    targets: ['antigravity', 'codex'],
    uninstall: true,
    help: false,
    scope: 'global',
  });
  assert.deepEqual(parseArgs(['install', '--providers=codex,antigravity,dsh', '--project', '--yes']), {
    targets: ['codex', 'antigravity', 'dsh'],
    uninstall: false,
    help: false,
    scope: 'project',
  });
  assert.deepEqual(parseArgs(['install', '--providers=deepseek-harness', '--scope=global']), {
    targets: ['dsh'],
    uninstall: false,
    help: false,
    scope: 'global',
  });
  assert.throws(() => parseArgs(['--only', 'unknown']), /Unknown target/);
  assert.throws(() => parseArgs(['--scope=invalid']), /Unsupported scope/);
});

test('global install writes skills once into ~/.agents/skills and keeps per-agent hooks/plugins isolated', () => {
  const home = makeTempDir();
  try {
    const agyHooksFile = path.join(home, '.gemini', 'config', 'hooks.json');
    const codexHooksFile = path.join(home, '.codex', 'hooks.json');
    const otherSkill = path.join(home, '.agents', 'skills', 'impeccable', 'SKILL.md');
    const otherAgySkill = path.join(home, '.gemini', 'config', 'skills', 'impeccable', 'SKILL.md');

    for (const f of [agyHooksFile, codexHooksFile, otherSkill, otherAgySkill]) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
    }
    fs.writeFileSync(otherSkill, '# impeccable\n');
    fs.writeFileSync(otherAgySkill, '# impeccable (agy)\n');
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
    const dsh1 = installDsh({ home });
    installDsh({ home });

    assert.equal(agy1.skillCount, listSkills().length);
    assert.equal(codex1.skillCount, listSkills().length);
    assert.equal(dsh1.skillCount, listSkills().length);
    // Single shared skills copy only in ~/.agents/skills (no duplicates in ~/.gemini/config/skills or ~/.dsh/skills).
    assert.ok(fs.existsSync(path.join(home, '.agents', 'skills', 'ponytail', 'SKILL.md')));
    assert.equal(fs.existsSync(path.join(home, '.gemini', 'config', 'skills', 'ponytail')), false);
    assert.equal(fs.existsSync(path.join(home, '.dsh', 'skills', 'ponytail')), false);
    // Global Antigravity skills.json registers ~/.agents/skills and excludes existing local ~/.gemini/config/skills/impeccable.
    const agySkillsManifest = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'config', 'skills.json'), 'utf8'));
    assert.equal(agySkillsManifest.entries.length, 1);
    assert.equal(agySkillsManifest.entries[0].path, path.join(home, '.agents', 'skills'));
    assert.deepEqual(agySkillsManifest.entries[0].exclude, ['impeccable']);
    // DSH plugin lives cleanly under ~/.dsh/plugins/ponytail.
    assert.equal(dsh1.pluginDir, path.join(home, '.dsh', 'plugins', 'ponytail'));
    assert.ok(fs.existsSync(path.join(dsh1.pluginDir, 'index.js')));
    assert.ok(fs.existsSync(path.join(dsh1.pluginDir, 'cordis.patch.yml')));
    assert.ok(fs.existsSync(path.join(dsh1.pluginDir, 'hooks', 'ponytail-config.js')));
    assert.ok(fs.existsSync(path.join(dsh1.pluginDir, 'rules', 'ponytail', 'SKILL.md')));

    const agyConfig = JSON.parse(fs.readFileSync(agyHooksFile, 'utf8'));
    assert.ok(agyConfig['ai-memory'], 'existing Antigravity hooks preserved');
    assert.ok(agyConfig.ponytail, 'ponytail key added');

    const codexConfig = JSON.parse(fs.readFileSync(codexHooksFile, 'utf8'));
    assert.equal(codexConfig.hooks.SessionStart.length, 2, 'existing + single ponytail SessionStart');
    assert.equal(codexConfig.hooks.UserPromptSubmit.length, 1);
    assert.equal(codexConfig.hooks.SubagentStart.length, 1);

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

    // Shared skills survive while other providers remain, and are removed once the last provider uninstalls.
    uninstallAntigravity({ home });
    assert.ok(fs.existsSync(path.join(home, '.agents', 'skills', 'ponytail', 'SKILL.md')));
    uninstallCodex({ home });
    assert.ok(fs.existsSync(path.join(home, '.agents', 'skills', 'ponytail', 'SKILL.md')));
    uninstallDsh({ home });

    const agyAfter = JSON.parse(fs.readFileSync(agyHooksFile, 'utf8'));
    assert.ok(agyAfter['ai-memory']);
    assert.equal(agyAfter.ponytail, undefined);

    const codexAfter = JSON.parse(fs.readFileSync(codexHooksFile, 'utf8'));
    assert.equal(codexAfter.hooks.SessionStart.length, 1);

    assert.ok(fs.existsSync(otherSkill));
    assert.equal(fs.existsSync(path.join(home, '.agents', 'skills', 'ponytail')), false);
    assert.equal(fs.existsSync(path.join(home, '.dsh', 'plugins', 'ponytail')), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('--project installs shared skills into .agents/skills and hooks/plugins into .agents/, .codex/, .dsh/plugins/', () => {
  const home = makeTempDir('ponytail-home-');
  const project = makeTempDir('ponytail-proj-');
  try {
    const run = spawnSync(
      process.execPath,
      [CLI, 'install', '--providers=codex,antigravity,dsh', '--project', '--yes'],
      { cwd: project, env: { ...process.env, HOME: home, CODEX_HOME: path.join(home, '.codex') }, encoding: 'utf8' },
    );
    assert.equal(run.status, 0, run.stderr);

    assert.ok(fs.existsSync(path.join(project, '.agents', 'hooks.json')));
    assert.ok(fs.existsSync(path.join(project, '.agents', 'skills', 'ponytail', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(project, '.codex', 'hooks.json')));
    assert.ok(fs.existsSync(path.join(project, '.dsh', 'plugins', 'ponytail', 'index.js')));
    assert.equal(fs.existsSync(path.join(project, '.dsh', 'skills', 'ponytail')), false);
    assert.equal(fs.existsSync(path.join(home, '.gemini')), false);
    assert.equal(fs.existsSync(path.join(home, '.codex')), false);
    assert.equal(fs.existsSync(path.join(home, '.dsh')), false);

    uninstallAntigravity({ scope: 'project', cwd: project, home });
    uninstallCodex({ scope: 'project', cwd: project, home });
    assert.ok(fs.existsSync(path.join(project, '.agents', 'skills', 'ponytail', 'SKILL.md')));
    uninstallDsh({ scope: 'project', cwd: project, home });
    assert.equal(fs.existsSync(path.join(project, '.agents', 'skills', 'ponytail')), false);
    assert.equal(fs.existsSync(path.join(project, '.dsh', 'plugins', 'ponytail')), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('refuses to overwrite malformed hooks.json', () => {
  const home = makeTempDir();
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

test('CLI supports --help', () => {
  const helpRun = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
  assert.equal(helpRun.status, 0);
  assert.match(helpRun.stdout, /Usage: ponytail/);
  assert.match(helpRun.stdout, /--project/);
  assert.match(helpRun.stdout, /--dsh/);
});
