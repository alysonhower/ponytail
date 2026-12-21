#!/usr/bin/env node
// ponytail — install or remove Ponytail's skills (single shared copy in
// ~/.agents/skills or ./.agents/skills) and per-agent lifecycle hooks/plugins:
//   - Antigravity CLI (global ~/.gemini/config/hooks.json or project .agents/hooks.json)
//   - Codex           (global ~/.codex/hooks.json or project .codex/hooks.json)
//   - DeepSeek Harness (global ~/.dsh/plugins/ponytail or project .dsh/plugins/ponytail)
//
//   npx -y github:alysonhower/ponytail install --providers=codex,antigravity,dsh --global --yes
//   npx -y github:alysonhower/ponytail install --providers=codex,antigravity,dsh --project --yes
//   npx -y github:alysonhower/ponytail --uninstall [--providers=...] [--global|--project]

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
const DSH_HOOK_FILES = [
  'ponytail-config.js',
  'ponytail-instructions.js',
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

// Honor $DSH_HOME only when it resolves inside home.
function getDshHome(home, cwd = process.cwd()) {
  const envHome = (process.env.DSH_HOME || '').trim();
  if (envHome) {
    const resolvedEnv = path.resolve(cwd, envHome);
    const resolvedHome = path.resolve(cwd, home);
    const rel = path.relative(resolvedHome, resolvedEnv);
    if (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`)) {
      return resolvedEnv;
    }
  }
  return path.join(home, '.dsh');
}

function resolveSharedSkillsRoot({ scope = 'global', home = getHome(), cwd = process.cwd() } = {}) {
  return scope === 'project'
    ? path.join(cwd, '.agents', 'skills')
    : path.join(home, '.agents', 'skills');
}

function shellQuote(value) {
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

function copySharedSkills(skillsRoot, skills) {
  fs.mkdirSync(skillsRoot, { recursive: true });
  for (const name of skills) {
    copyDirClean(path.join(ROOT, 'skills', name), path.join(skillsRoot, name));
  }
}

function copyRuntimeAndSkills(skillsRoot, runtimeRoot, skills) {
  copySharedSkills(skillsRoot, skills);
  const hooksDir = path.join(runtimeRoot, 'hooks');
  fs.mkdirSync(hooksDir, { recursive: true });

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

function resolveAgyPaths({ scope = 'global', home = getHome(), cwd = process.cwd() } = {}) {
  const skillsRoot = resolveSharedSkillsRoot({ scope, home, cwd });
  if (scope === 'project') {
    const configDir = path.join(cwd, '.agents');
    const runtimeRoot = path.join(configDir, 'ponytail');
    return {
      configDir,
      skillsRoot,
      runtimeRoot,
      hooksFile: path.join(configDir, 'hooks.json'),
      pluginData: runtimeRoot,
    };
  }
  const configDir = path.join(home, '.gemini', 'config');
  return {
    configDir,
    skillsRoot,
    runtimeRoot: path.join(configDir, 'ponytail'),
    hooksFile: path.join(configDir, 'hooks.json'),
    pluginData: path.join(getAgyDataDir(home), 'plugin_data', 'ponytail'),
  };
}

function resolveCodexPaths({ scope = 'global', home = getHome(), cwd = process.cwd() } = {}) {
  const skillsRoot = resolveSharedSkillsRoot({ scope, home, cwd });
  const codexDir = scope === 'project' ? path.join(cwd, '.codex') : getCodexHome(home);
  return {
    codexDir,
    skillsRoot,
    runtimeRoot: path.join(codexDir, 'ponytail'),
    hooksFile: path.join(codexDir, 'hooks.json'),
  };
}

function resolveDshPaths({ scope = 'global', home = getHome(), cwd = process.cwd() } = {}) {
  const skillsRoot = resolveSharedSkillsRoot({ scope, home, cwd });
  const baseDir = scope === 'project' ? path.join(cwd, '.dsh') : getDshHome(home, cwd);
  return {
    baseDir,
    skillsRoot,
    // Kept outside <dsh>/skills so DSH discovers skills once from ~/.agents/skills (no "2 sources").
    pluginDir: path.join(baseDir, 'plugins', 'ponytail'),
  };
}

function anyProviderRemaining({ scope = 'global', home = getHome(), cwd = process.cwd() } = {}) {
  const agy = resolveAgyPaths({ scope, home, cwd });
  const codex = resolveCodexPaths({ scope, home, cwd });
  const dsh = resolveDshPaths({ scope, home, cwd });
  return fs.existsSync(agy.runtimeRoot) || fs.existsSync(codex.runtimeRoot) || fs.existsSync(dsh.pluginDir);
}

function resolveAgyEntryPath(rawPath, configDir, home) {
  if (typeof rawPath !== 'string' || !rawPath) return '';
  if (rawPath === '~') return path.resolve(home);
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return path.resolve(home, rawPath.slice(2));
  }
  return path.resolve(configDir, rawPath);
}

function listRealSkillDirs(dir) {
  if (!fs.existsSync(dir)) return [];
  const names = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
    if (fs.existsSync(path.join(dir, entry.name, 'SKILL.md'))) {
      names.push(entry.name);
    }
  }
  return names.sort();
}

function ensureAgyGlobalSkillsManifest({ configDir, skillsRoot, home }) {
  const manifestPath = path.join(configDir, 'skills.json');
  const doc = readJsonObject(manifestPath);
  if (doc.entries !== undefined && !Array.isArray(doc.entries)) {
    throw new Error(`${manifestPath}: entries must be an array; nothing was changed`);
  }
  const entries = Array.isArray(doc.entries) ? [...doc.entries] : [];
  const target = path.resolve(skillsRoot);
  const exists = entries.some(
    (entry) => entry && typeof entry.path === 'string' && resolveAgyEntryPath(entry.path, configDir, home) === target,
  );
  if (exists) return { manifestPath, updated: false };

  // Exclude real skill folders already installed under ~/.gemini/config/skills (e.g. Impeccable's
  // Antigravity-compiled copy) so Antigravity loads them once without duplicate-source conflicts.
  const exclude = listRealSkillDirs(path.join(configDir, 'skills'));
  const nextEntry = exclude.length > 0 ? { path: target, exclude } : { path: target };
  entries.push(nextEntry);
  doc.entries = entries;
  writeJsonAtomic(manifestPath, doc);
  return { manifestPath, updated: true };
}

function installAntigravity({ scope = 'global', home = getHome(), cwd = process.cwd(), nodeBin = process.execPath } = {}) {
  const skills = listSkills();
  const { configDir, skillsRoot, runtimeRoot, hooksFile, pluginData } = resolveAgyPaths({ scope, home, cwd });
  const hooksDir = path.join(runtimeRoot, 'hooks');

  const config = readJsonObject(hooksFile);
  if (scope === 'global') {
    const manifestDoc = readJsonObject(path.join(configDir, 'skills.json'));
    if (manifestDoc.entries !== undefined && !Array.isArray(manifestDoc.entries)) {
      throw new Error(`${path.join(configDir, 'skills.json')}: entries must be an array; nothing was changed`);
    }
  }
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
  if (scope === 'global') {
    ensureAgyGlobalSkillsManifest({ configDir, skillsRoot, home });
  }
  return { hooksFile, skillsRoot, runtimeRoot, skillCount: skills.length, scope };
}

function isCodexPonytailItem(item) {
  if (!item || typeof item !== 'object') return false;
  if (typeof item.command === 'string' && CODEX_PONYTAIL_MARKER.test(item.command)) return true;
  if (Array.isArray(item.hooks)) {
    return item.hooks.some((h) => h && typeof h.command === 'string' && CODEX_PONYTAIL_MARKER.test(h.command));
  }
  return false;
}

function installCodex({ scope = 'global', home = getHome(), cwd = process.cwd(), nodeBin = process.execPath } = {}) {
  const skills = listSkills();
  const { skillsRoot, runtimeRoot, hooksFile } = resolveCodexPaths({ scope, home, cwd });
  const hooksDir = path.join(runtimeRoot, 'hooks');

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
  return { hooksFile, skillsRoot, runtimeRoot, skillCount: skills.length, scope };
}

function installDsh({ scope = 'global', home = getHome(), cwd = process.cwd() } = {}) {
  const skills = listSkills();
  const { skillsRoot, pluginDir } = resolveDshPaths({ scope, home, cwd });
  copySharedSkills(skillsRoot, skills);

  copyDirClean(path.join(ROOT, 'dsh-plugin'), pluginDir);
  const bundledHooks = path.join(pluginDir, 'hooks');
  fs.mkdirSync(bundledHooks, { recursive: true });
  for (const file of DSH_HOOK_FILES) {
    fs.copyFileSync(path.join(ROOT, 'hooks', file), path.join(bundledHooks, file));
  }
  fs.writeFileSync(
    path.join(bundledHooks, 'package.json'),
    JSON.stringify({ type: 'commonjs' }, null, 2) + '\n',
    'utf8',
  );
  // Keep a pinned copy of ponytail/SKILL.md inside rules/ (not skills/, so pnpm
  // doesn't flag the plugin package as shipping duplicate agent skills).
  const bundledRulesDir = path.join(pluginDir, 'rules', 'ponytail');
  fs.mkdirSync(bundledRulesDir, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'skills', 'ponytail', 'SKILL.md'), path.join(bundledRulesDir, 'SKILL.md'));

  return { skillsRoot, pluginDir, skillCount: skills.length, scope };
}

function maybeRemoveSharedSkills({ scope = 'global', home = getHome(), cwd = process.cwd() } = {}) {
  if (anyProviderRemaining({ scope, home, cwd })) return;
  const skillsRoot = resolveSharedSkillsRoot({ scope, home, cwd });
  for (const name of listSkills()) {
    fs.rmSync(path.join(skillsRoot, name), { recursive: true, force: true });
  }
}

function uninstallAntigravity({ scope = 'global', home = getHome(), cwd = process.cwd() } = {}) {
  const { runtimeRoot, hooksFile } = resolveAgyPaths({ scope, home, cwd });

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
  maybeRemoveSharedSkills({ scope, home, cwd });
  return { hooksFile, updatedHooks, scope };
}

function uninstallCodex({ scope = 'global', home = getHome(), cwd = process.cwd() } = {}) {
  const { runtimeRoot, hooksFile } = resolveCodexPaths({ scope, home, cwd });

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
  maybeRemoveSharedSkills({ scope, home, cwd });
  return { hooksFile, updatedHooks, scope };
}

function uninstallDsh({ scope = 'global', home = getHome(), cwd = process.cwd() } = {}) {
  const { skillsRoot, pluginDir } = resolveDshPaths({ scope, home, cwd });
  fs.rmSync(pluginDir, { recursive: true, force: true });
  maybeRemoveSharedSkills({ scope, home, cwd });
  return { skillsRoot, pluginDir, scope };
}

function normalizeTarget(raw) {
  const t = String(raw || '').trim().toLowerCase();
  if (t === 'antigravity' || t === 'antigravity-cli' || t === 'agy') return 'antigravity';
  if (t === 'codex') return 'codex';
  if (t === 'dsh' || t === 'deepseek' || t === 'deepseek-harness') return 'dsh';
  return null;
}

function parseArgs(argv) {
  const targets = new Set();
  let uninstall = false;
  let help = false;
  let scope = 'global';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--uninstall' || arg === 'uninstall') {
      uninstall = true;
    } else if (arg === 'install' || arg === '-y' || arg === '--yes' || arg === '--non-interactive' || arg === '--force') {
      // Compatible with `impeccable install --providers=... --global|--project --yes`.
    } else if (arg === '--global' || arg === '--user') {
      scope = 'global';
    } else if (arg === '--project') {
      scope = 'project';
    } else if (arg === '--scope' || arg.startsWith('--scope=')) {
      const val = arg === '--scope' ? argv[++i] : arg.slice('--scope='.length);
      if (val === 'global' || val === 'user') scope = 'global';
      else if (val === 'project') scope = 'project';
      else throw new Error(`Unsupported scope: ${val || '(empty)'} (expected global or project)`);
    } else if (arg === '--antigravity' || arg === '--agy' || arg === '--antigravity-cli') {
      targets.add('antigravity');
    } else if (arg === '--codex') {
      targets.add('codex');
    } else if (arg === '--dsh' || arg === '--deepseek' || arg === '--deepseek-harness') {
      targets.add('dsh');
    } else if (arg === '--only' || arg.startsWith('--only=') || arg === '--providers' || arg.startsWith('--providers=')) {
      const isEq = arg.includes('=');
      const val = isEq ? arg.slice(arg.indexOf('=') + 1) : argv[++i];
      if (!val) throw new Error(`${arg.split('=')[0]} requires a value (antigravity, codex, dsh)`);
      for (const part of val.split(',')) {
        const norm = normalizeTarget(part);
        if (!norm) throw new Error(`Unknown target: ${part} (expected antigravity, codex, or dsh)`);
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
  return { targets: [...targets], uninstall, help, scope };
}

function printHelp() {
  console.log(`Usage: ponytail [install|uninstall] [options]

Install or uninstall Ponytail shared skills (~/.agents/skills or ./.agents/skills)
and lifecycle hooks/plugins for Antigravity CLI, Codex, and DeepSeek Harness.
Defaults to installing globally for Antigravity CLI and Codex.

Options:
  --providers=<names>    Comma-separated targets: codex, antigravity, dsh
  --only <targets>       Alias for --providers
  --antigravity          Target Antigravity CLI
  --codex                Target Codex
  --dsh                  Target DeepSeek Harness (native Cordis plugin in ~/.dsh/plugins/ponytail)
  --global, --user       Install globally in $HOME (default)
  --project              Install into the current project directory
  --scope=<scope>        Install scope: global or project
  -y, --yes              Non-interactive mode (default)
  --uninstall            Remove Ponytail skills, runtime files, and hook entries
  -h, --help             Show this help message

Examples:
  npx -y github:alysonhower/ponytail install --providers=codex,antigravity,dsh --global --yes
  npx -y github:alysonhower/ponytail install --providers=codex,antigravity,dsh --project --yes
  npx -y github:alysonhower/ponytail --uninstall --project`);
}

if (require.main === module) {
  try {
    const { targets, uninstall, help, scope } = parseArgs(process.argv.slice(2));
    if (help) {
      printHelp();
      process.exit(0);
    }

    if (uninstall) {
      if (targets.includes('antigravity')) {
        const res = uninstallAntigravity({ scope });
        console.log(`Removed Ponytail (${scope}) from Antigravity CLI (${res.hooksFile})`);
      }
      if (targets.includes('codex')) {
        const res = uninstallCodex({ scope });
        console.log(`Removed Ponytail (${scope}) from Codex (${res.hooksFile})`);
      }
      if (targets.includes('dsh')) {
        const res = uninstallDsh({ scope });
        console.log(`Removed Ponytail (${scope}) from DeepSeek Harness (${res.pluginDir})`);
      }
    } else {
      if (targets.includes('antigravity')) {
        const res = installAntigravity({ scope });
        console.log(`Installed Ponytail (${scope}) for Antigravity CLI (${res.skillCount} skills in ${res.skillsRoot}, hooks in ${res.hooksFile})`);
      }
      if (targets.includes('codex')) {
        const res = installCodex({ scope });
        console.log(`Installed Ponytail (${scope}) for Codex (${res.skillCount} skills in ${res.skillsRoot}, hooks in ${res.hooksFile})`);
        console.log('Codex: open Codex and run /hooks to approve the Ponytail hooks (first time or after changes).');
      }
      if (targets.includes('dsh')) {
        const res = installDsh({ scope });
        console.log(`Installed Ponytail (${scope}) for DeepSeek Harness (${res.skillCount} skills in ${res.skillsRoot}, plugin in ${res.pluginDir})`);
        console.log(`DeepSeek Harness: run \`dsh plugin --profile web add ${res.pluginDir}\` (or add via Desktop UI Plugins -> Add plugin)`);
      }
    }
  } catch (e) {
    console.error(`Error: ${e.message}`);
    process.exit(1);
  }
}

module.exports = {
  DSH_HOOK_FILES,
  HOOK_FILES,
  getDshHome,
  installAntigravity,
  installCodex,
  installDsh,
  listSkills,
  parseArgs,
  resolveSharedSkillsRoot,
  uninstallAntigravity,
  uninstallCodex,
  uninstallDsh,
};
