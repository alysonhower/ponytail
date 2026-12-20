#!/usr/bin/env node
// ponytail — install or remove Ponytail's global skills and hooks directly into
// Antigravity CLI (~/.gemini/config/hooks.json + ~/.gemini/config/skills/) and
// Codex (~/.codex/hooks.json + ~/.agents/skills/), preserving all other hooks.
//
//   npx -y github:alysonhower/ponytail
//   npx -y github:alysonhower/ponytail -- --only antigravity,codex
//   npx -y github:alysonhower/ponytail -- --uninstall [--antigravity|--codex]

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const HOOK_FILES = [
  'ponytail-activate.js',
  'ponytail-mode-tracker.js',
  'ponytail-subagent.js',
  'ponytail-runtime.js',
  'ponytail-config.js',
  'ponytail-instructions.js',
  'ponytail-map.js',
];
const CODEX_PONYTAIL_MARKER = /[\\/]ponytail[\\/]hooks[\\/]ponytail-[\w-]+\.js(?=["'\s]|$)/;

function listSkills() {
  const skillsDir = path.join(ROOT, 'skills');
  return fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(skillsDir, d.name, 'SKILL.md')))
    .map((d) => d.name)
    .sort();
}

function getHome() {
  return process.env.HOME || os.homedir();
}

function getCodexHome(home) {
  return process.env.CODEX_HOME || path.join(home, '.codex');
}

function getAgyDataDir(home) {
  return process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(home, '.gemini', 'antigravity-cli');
}

function shellQuote(value) {
  // Use double quotes when safe, otherwise single-quote POSIX escaping.
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return `"${value}"`;
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function readJsonObject(file) {
  let data = {};
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`${file} must contain a JSON object; nothing was changed`);
  }
  return data;
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function copyDirClean(src, dst) {
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true });
}

function copyRuntimeAndSkills(skillsRoot, runtimeRoot, skills) {
  fs.mkdirSync(skillsRoot, { recursive: true });
  const hooksDir = path.join(runtimeRoot, 'hooks');
  fs.mkdirSync(hooksDir, { recursive: true });

  for (const name of skills) {
    copyDirClean(path.join(ROOT, 'skills', name), path.join(skillsRoot, name));
  }

  for (const file of HOOK_FILES) {
    fs.copyFileSync(path.join(ROOT, 'hooks', file), path.join(hooksDir, file));
  }
  fs.writeFileSync(
    path.join(hooksDir, 'package.json'),
    JSON.stringify({ type: 'commonjs' }, null, 2) + '\n',
    'utf8',
  );

  // ponytail-instructions.js reads ../skills/ponytail/SKILL.md relative to hooks/.
  const skillsLink = path.join(runtimeRoot, 'skills');
  try {
    const stat = fs.lstatSync(skillsLink);
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      fs.rmSync(skillsLink, { recursive: true, force: true });
    } else {
      fs.unlinkSync(skillsLink);
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  fs.symlinkSync(skillsRoot, skillsLink, process.platform === 'win32' ? 'junction' : 'dir');
}

function buildCommand(pluginDataDir, nodeBin, scriptPath) {
  return `PLUGIN_DATA=${shellQuote(pluginDataDir)} ${shellQuote(nodeBin)} ${shellQuote(scriptPath)}`;
}

function installAntigravity({ home = getHome(), nodeBin = process.execPath } = {}) {
  const skills = listSkills();
  const configDir = path.join(home, '.gemini', 'config');
  const skillsRoot = path.join(configDir, 'skills');
  const runtimeRoot = path.join(configDir, 'ponytail');
  const hooksDir = path.join(runtimeRoot, 'hooks');
  const hooksFile = path.join(configDir, 'hooks.json');
  const pluginData = path.join(getAgyDataDir(home), 'plugin_data', 'ponytail');

  const config = readJsonObject(hooksFile);
  copyRuntimeAndSkills(skillsRoot, runtimeRoot, skills);

  config.ponytail = {
    SessionStart: [
      {
        type: 'command',
        command: buildCommand(pluginData, nodeBin, path.join(hooksDir, 'ponytail-activate.js')),
        timeout: 15,
      },
    ],
    PreInvocation: [
      {
        type: 'command',
        command: buildCommand(pluginData, nodeBin, path.join(hooksDir, 'ponytail-mode-tracker.js')),
        timeout: 15,
      },
    ],
    PreToolUse: [
      {
        matcher: 'swarm',
        hooks: [
          {
            type: 'command',
            command: buildCommand(pluginData, nodeBin, path.join(hooksDir, 'ponytail-subagent.js')),
            timeout: 15,
          },
        ],
      },
    ],
  };

  writeJsonAtomic(hooksFile, config);
  return { hooksFile, skillsRoot, runtimeRoot, skillCount: skills.length };
}

function isCodexPonytailItem(item) {
  if (!item || typeof item !== 'object') return false;
  if (typeof item.command === 'string' && CODEX_PONYTAIL_MARKER.test(item.command)) return true;
  if (Array.isArray(item.hooks)) {
    return item.hooks.some((h) => h && typeof h.command === 'string' && CODEX_PONYTAIL_MARKER.test(h.command));
  }
  return false;
}

function installCodex({ home = getHome(), nodeBin = process.execPath } = {}) {
  const skills = listSkills();
  const codexHome = getCodexHome(home);
  const skillsRoot = path.join(home, '.agents', 'skills');
  const runtimeRoot = path.join(codexHome, 'ponytail');
  const hooksDir = path.join(runtimeRoot, 'hooks');
  const hooksFile = path.join(codexHome, 'hooks.json');

  const config = readJsonObject(hooksFile);
  if (config.hooks === undefined) config.hooks = {};
  if (!config.hooks || typeof config.hooks !== 'object' || Array.isArray(config.hooks)) {
    throw new Error(`${hooksFile}: hooks must be an object; nothing was changed`);
  }
  for (const [event, entries] of Object.entries(config.hooks)) {
    if (!Array.isArray(entries)) {
      throw new Error(`${hooksFile}: hooks.${event} must be an array; nothing was changed`);
    }
  }

  copyRuntimeAndSkills(skillsRoot, runtimeRoot, skills);

  const desired = {
    SessionStart: {
      matcher: 'startup|resume|clear|compact',
      hooks: [
        {
          type: 'command',
          command: buildCommand(runtimeRoot, nodeBin, path.join(hooksDir, 'ponytail-activate.js')),
          timeout: 15,
          statusMessage: 'Loading ponytail mode...',
        },
      ],
    },
    UserPromptSubmit: {
      hooks: [
        {
          type: 'command',
          command: buildCommand(runtimeRoot, nodeBin, path.join(hooksDir, 'ponytail-mode-tracker.js')),
          timeout: 15,
          statusMessage: 'Tracking ponytail mode...',
        },
      ],
    },
    SubagentStart: {
      hooks: [
        {
          type: 'command',
          command: buildCommand(runtimeRoot, nodeBin, path.join(hooksDir, 'ponytail-subagent.js')),
          timeout: 15,
          statusMessage: 'Loading ponytail mode...',
        },
      ],
    },
  };

  for (const [event, entry] of Object.entries(desired)) {
    const existing = Array.isArray(config.hooks[event]) ? config.hooks[event] : [];
    const kept = existing.filter((item) => !isCodexPonytailItem(item));
    kept.push(entry);
    config.hooks[event] = kept;
  }

  writeJsonAtomic(hooksFile, config);
  return { hooksFile, skillsRoot, runtimeRoot, skillCount: skills.length };
}

function uninstallAntigravity({ home = getHome() } = {}) {
  const skills = listSkills();
  const configDir = path.join(home, '.gemini', 'config');
  const skillsRoot = path.join(configDir, 'skills');
  const runtimeRoot = path.join(configDir, 'ponytail');
  const hooksFile = path.join(configDir, 'hooks.json');

  let updatedHooks = false;
  if (fs.existsSync(hooksFile)) {
    const config = readJsonObject(hooksFile);
    if (Object.prototype.hasOwnProperty.call(config, 'ponytail')) {
      delete config.ponytail;
      writeJsonAtomic(hooksFile, config);
      updatedHooks = true;
    }
  }

  fs.rmSync(runtimeRoot, { recursive: true, force: true });
  for (const name of skills) {
    fs.rmSync(path.join(skillsRoot, name), { recursive: true, force: true });
  }
  return { hooksFile, updatedHooks };
}

function uninstallCodex({ home = getHome() } = {}) {
  const skills = listSkills();
  const codexHome = getCodexHome(home);
  const skillsRoot = path.join(home, '.agents', 'skills');
  const runtimeRoot = path.join(codexHome, 'ponytail');
  const hooksFile = path.join(codexHome, 'hooks.json');

  let updatedHooks = false;
  if (fs.existsSync(hooksFile)) {
    const config = readJsonObject(hooksFile);
    if (config.hooks && typeof config.hooks === 'object' && !Array.isArray(config.hooks)) {
      const before = JSON.stringify(config.hooks);
      for (const [event, entries] of Object.entries(config.hooks)) {
        if (!Array.isArray(entries)) continue;
        const kept = entries.filter((item) => !isCodexPonytailItem(item));
        if (kept.length) config.hooks[event] = kept;
        else delete config.hooks[event];
      }
      if (JSON.stringify(config.hooks) !== before) {
        writeJsonAtomic(hooksFile, config);
        updatedHooks = true;
      }
    }
  }

  fs.rmSync(runtimeRoot, { recursive: true, force: true });
  for (const name of skills) {
    fs.rmSync(path.join(skillsRoot, name), { recursive: true, force: true });
  }
  return { hooksFile, updatedHooks };
}

function normalizeTarget(raw) {
  const t = String(raw || '').trim().toLowerCase();
  if (t === 'antigravity' || t === 'antigravity-cli' || t === 'agy') return 'antigravity';
  if (t === 'codex') return 'codex';
  return null;
}

function parseArgs(argv) {
  const targets = new Set();
  let uninstall = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--uninstall' || arg === 'uninstall') {
      uninstall = true;
    } else if (arg === 'install' || arg === '--global' || arg === '--user' || arg === '-y' || arg === '--yes' || arg === '--non-interactive' || arg === '--force') {
      // Compatible with `impeccable install --providers=... --global --yes`.
    } else if (arg === '--scope' || arg.startsWith('--scope=')) {
      const val = arg === '--scope' ? argv[++i] : arg.slice('--scope='.length);
      if (val !== 'global' && val !== 'user') {
        throw new Error(`Unsupported scope: ${val || '(empty)'} (only global is supported)`);
      }
    } else if (arg === '--antigravity' || arg === '--agy' || arg === '--antigravity-cli') {
      targets.add('antigravity');
    } else if (arg === '--codex') {
      targets.add('codex');
    } else if (arg === '--only' || arg.startsWith('--only=') || arg === '--providers' || arg.startsWith('--providers=')) {
      const isEq = arg.includes('=');
      const val = isEq ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      if (!val) throw new Error(`${arg.split('=')[0]} requires a value (antigravity, codex)`);
      for (const part of val.split(',')) {
        const norm = normalizeTarget(part);
        if (!norm) throw new Error(`Unknown target: ${part} (expected antigravity or codex)`);
        targets.add(norm);
      }
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (targets.size === 0) {
    targets.add('antigravity');
    targets.add('codex');
  }
  return { targets: [...targets], uninstall, help };
}

function printHelp() {
  console.log(`Usage: ponytail [options]

Install or uninstall Ponytail global skills and lifecycle hooks for Antigravity CLI and Codex.
Defaults to installing for both Antigravity CLI and Codex.

Options:
  --providers=<names>    Comma-separated targets: codex, antigravity
  --only <targets>       Alias for --providers
  --antigravity          Target Antigravity CLI (~/.gemini/config/hooks.json + skills)
  --codex                Target Codex (~/.codex/hooks.json + ~/.agents/skills)
  --global, --user       Install globally (default)
  -y, --yes              Non-interactive mode (default)
  --uninstall            Remove Ponytail global skills, runtime files, and hook entries
  -h, --help             Show this help message

Examples:
  npx -y github:alysonhower/ponytail install --providers=codex,antigravity --global --yes
  npx -y github:alysonhower/ponytail
  npx -y github:alysonhower/ponytail --uninstall`);
}

if (require.main === module) {
  try {
    const { targets, uninstall, help } = parseArgs(process.argv.slice(2));
    if (help) {
      printHelp();
      process.exit(0);
    }

    if (uninstall) {
      if (targets.includes('antigravity')) {
        const res = uninstallAntigravity();
        console.log(`Removed Ponytail from Antigravity CLI (${res.hooksFile})`);
      }
      if (targets.includes('codex')) {
        const res = uninstallCodex();
        console.log(`Removed Ponytail from Codex (${res.hooksFile})`);
      }
    } else {
      if (targets.includes('antigravity')) {
        const res = installAntigravity();
        console.log(`Installed Ponytail for Antigravity CLI (${res.skillCount} skills, hooks in ${res.hooksFile})`);
      }
      if (targets.includes('codex')) {
        const res = installCodex();
        console.log(`Installed Ponytail for Codex (${res.skillCount} skills, hooks in ${res.hooksFile})`);
        console.log('Codex: open Codex and run /hooks to approve the Ponytail hooks (first time or after changes).');
      }
    }
  } catch (e) {
    console.error(`Error: ${e.message}`);
    process.exit(1);
  }
}

module.exports = {
  HOOK_FILES,
  installAntigravity,
  installCodex,
  listSkills,
  parseArgs,
  uninstallAntigravity,
  uninstallCodex,
};
