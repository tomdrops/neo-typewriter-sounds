#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const JSZip = require('jszip');

const AUDIO_EXTS = new Set(['wav', 'm4a', 'mp3', 'ogg', 'opus']);
const META_FILES = new Set(['credit.json', 'credits.txt', 'name.txt', 'line_movement_credits.txt']);
const MAX_FILES = 64;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const MAX_VARIANTS = 16;

const ROLE_PREFIXES = [
  ['normal', ['', 'normal_']],
  ['space', ['space_']],
  ['return', ['return_', 'enter_']],
  ['backspace', ['backspace_', 'delete_']],
  ['modifier', ['modifier_', 'mod_']],
  ['previousline', ['previousline_']],
  ['nextline', ['nextline_']],
  ['bell', ['bell_']]
];

function slugify(text) {
  const s = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s || 'typewriter-pack';
}

function classifySampleFilename(filename) {
  const ext = path.extname(filename).slice(1).toLowerCase();
  if (!AUDIO_EXTS.has(ext)) return null;
  const stem = path.basename(filename, path.extname(filename)).toLowerCase();
  for (const [role, prefixes] of ROLE_PREFIXES) {
    for (let pIdx = 0; pIdx < prefixes.length; pIdx++) {
      const prefix = prefixes[pIdx];
      if (!stem.startsWith(prefix)) continue;
      const rest = stem.slice(prefix.length);
      const m = /^(down|up)(?:[_-](\d+))?$/.exec(rest);
      if (!m) continue;
      const dir = m[1];
      const idx = m[2] !== undefined ? Number(m[2]) : 0;
      if (!Number.isInteger(idx) || idx < 0 || idx >= MAX_VARIANTS) continue;
      return { role, dir, idx, prefixPriority: pIdx, filename };
    }
  }
  return null;
}

function shouldIgnoreEntry(rawPath) {
  const name = path.posix.basename(rawPath);
  return !name || name === '.DS_Store' || name.startsWith('._') || rawPath.startsWith('__MACOSX/') || rawPath.includes('/__MACOSX/');
}

function validateZipEntries(rawPaths) {
  const filtered = [];
  for (const raw of rawPaths) {
    if (raw.endsWith('/')) continue;
    if (shouldIgnoreEntry(raw)) continue;
    if (raw.startsWith('/') || raw.includes('\\')) {
      throw new Error(`Invalid archive entry path: ${raw}`);
    }
    const parts = raw.split('/');
    if (parts.some((p) => !p || p === '.' || p === '..')) {
      throw new Error(`Unsafe archive entry path: ${raw}`);
    }
    filtered.push(raw);
  }
  if (!filtered.length) throw new Error('Archive contains no files.');
  let prefix = '';
  if (filtered.every((p) => p.includes('/'))) {
    const first = filtered[0].split('/', 1)[0];
    if (filtered.every((p) => p.startsWith(first + '/'))) {
      prefix = first + '/';
    }
  }
  const out = [];
  for (const raw of filtered) {
    const name = prefix ? raw.slice(prefix.length) : raw;
    if (!name || name.includes('/')) {
      throw new Error(`Nested directories are not supported: ${raw}`);
    }
    out.push({ raw, name });
  }
  return out;
}

async function readSourceFiles(sourcePath) {
  const resolved = path.resolve(sourcePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Source not found: ${resolved}`);
  }
  const stat = fs.statSync(resolved);
  const files = new Map();
  if (stat.isDirectory()) {
    let totalBytes = 0;
    for (const entry of fs.readdirSync(resolved, { withFileTypes: true })) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      const ext = path.extname(entry.name).slice(1).toLowerCase();
      if (!AUDIO_EXTS.has(ext) && !META_FILES.has(entry.name.toLowerCase())) continue;
      const data = fs.readFileSync(path.join(resolved, entry.name));
      totalBytes += data.length;
      if (files.size + 1 > MAX_FILES || totalBytes > MAX_TOTAL_BYTES) {
        throw new Error('Sound pack exceeds file count or size limit.');
      }
      files.set(entry.name, data);
    }
    return files;
  }

  const archiveData = fs.readFileSync(resolved);
  const zip = await JSZip.loadAsync(archiveData);
  const entries = validateZipEntries(Object.keys(zip.files));
  if (entries.length > MAX_FILES) {
    throw new Error('Sound pack exceeds maximum file count.');
  }
  let totalBytes = 0;
  for (const { raw, name } of entries) {
    const ext = path.extname(name).slice(1).toLowerCase();
    if (!AUDIO_EXTS.has(ext) && !META_FILES.has(name.toLowerCase())) continue;
    const data = await zip.files[raw].async('nodebuffer');
    totalBytes += data.length;
    if (totalBytes > MAX_TOTAL_BYTES) {
      throw new Error('Sound pack exceeds 50 MB uncompressed limit.');
    }
    files.set(name, data);
  }
  return files;
}

function buildFilesMap(filenames) {
  const buckets = { down: {}, up: {} };
  for (const name of filenames) {
    const info = classifySampleFilename(name);
    if (!info) continue;
    if (!buckets[info.dir][info.role]) buckets[info.dir][info.role] = [];
    buckets[info.dir][info.role].push(info);
  }
  const out = { down: {}, up: {} };
  for (const dir of ['down', 'up']) {
    for (const [role] of ROLE_PREFIXES) {
      const list = buckets[dir][role];
      if (!list || !list.length) continue;
      list.sort((a, b) => a.prefixPriority - b.prefixPriority || a.idx - b.idx || a.filename.localeCompare(b.filename));
      const deduped = [];
      const seen = new Set();
      for (const item of list) {
        if (seen.has(item.idx)) continue;
        seen.add(item.idx);
        deduped.push(item.filename);
        if (deduped.length >= MAX_VARIANTS) break;
      }
      if (deduped.length) out[dir][role] = deduped;
    }
  }
  return out;
}

function readManifest(manifestPath) {
  if (!fs.existsSync(manifestPath)) return [];
  const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  return Array.isArray(raw) ? raw : [];
}

function writeManifest(manifestPath, packs) {
  const sorted = [...packs].sort((a, b) => a.name.localeCompare(b.name));
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(sorted, null, 2) + '\n');
  return sorted;
}

async function importSpillyPack(sourcePath, opts = {}) {
  const rootDir = opts.rootDir || path.join(__dirname, '..');
  const soundsDir = path.join(rootDir, 'sounds');
  const manifestPath = path.join(soundsDir, 'packs.json');

  const files = await readSourceFiles(sourcePath);
  const fileMap = buildFilesMap([...files.keys()]);
  const hasAny = Object.keys(fileMap.down).length > 0 || Object.keys(fileMap.up).length > 0;
  if (!hasAny) {
    throw new Error('No recognized typewriter sound samples found in pack.');
  }

  let credit = null;
  for (const [name, buf] of files.entries()) {
    if (name.toLowerCase() === 'credit.json') {
      try {
        credit = JSON.parse(buf.toString('utf8'));
      } catch {
        credit = null;
      }
    }
  }

  let nameFromTxt = '';
  for (const [name, buf] of files.entries()) {
    if (name.toLowerCase() === 'name.txt') {
      nameFromTxt = buf.toString('utf8').trim();
      break;
    }
  }

  const fallbackName = path.basename(sourcePath, path.extname(sourcePath)).trim() || 'Typewriter';
  const displayName = (opts.name || nameFromTxt || fallbackName).slice(0, 100);
  const id = slugify(opts.id || displayName);
  const mechanismRaw = opts.mechanism || (credit && credit.mechanism) || 'mechanical';
  const mechanism = mechanismRaw === 'electric' ? 'electric' : 'mechanical';
  const playbackGain = Number.isFinite(Number(opts.gain)) && Number(opts.gain) > 0 ? Number(opts.gain) : 1;

  const packDir = path.join(soundsDir, id);
  fs.rmSync(packDir, { recursive: true, force: true });
  fs.mkdirSync(packDir, { recursive: true });

  const keepFiles = new Set();
  for (const dir of ['down', 'up']) {
    for (const list of Object.values(fileMap[dir])) {
      for (const f of list) keepFiles.add(f);
    }
  }
  for (const [name, buf] of files.entries()) {
    if (keepFiles.has(name) || META_FILES.has(name.toLowerCase())) {
      fs.writeFileSync(path.join(packDir, name), buf);
    }
  }

  const entry = {
    id,
    name: displayName,
    mechanism,
    playbackGain,
    hasBell: Boolean(fileMap.down.bell && fileMap.down.bell.length),
    files: fileMap
  };
  if (credit && typeof credit === 'object') {
    entry.credit = credit;
  }

  const existing = readManifest(manifestPath).filter((p) => p && p.id !== id);
  existing.push(entry);
  writeManifest(manifestPath, existing);
  return entry;
}

function removeSoundPack(id, opts = {}) {
  const rootDir = opts.rootDir || path.join(__dirname, '..');
  const soundsDir = path.join(rootDir, 'sounds');
  const manifestPath = path.join(soundsDir, 'packs.json');
  const slug = slugify(id);
  const packDir = path.join(soundsDir, slug);
  if (fs.existsSync(packDir)) {
    fs.rmSync(packDir, { recursive: true, force: true });
  }
  const existing = readManifest(manifestPath);
  const next = existing.filter((p) => p && p.id !== slug && p.id !== id);
  writeManifest(manifestPath, next);
  return existing.length - next.length;
}

function parseArgs(argv) {
  const opts = {};
  let positional = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--remove' && argv[i + 1]) {
      opts.remove = argv[++i];
    } else if (arg === '--id' && argv[i + 1]) {
      opts.id = argv[++i];
    } else if (arg === '--name' && argv[i + 1]) {
      opts.name = argv[++i];
    } else if (arg === '--mechanism' && argv[i + 1]) {
      opts.mechanism = argv[++i];
    } else if (arg === '--gain' && argv[i + 1]) {
      opts.gain = Number(argv[++i]);
    } else if (!arg.startsWith('-') && !positional) {
      positional = arg;
    }
  }
  return { positional, opts };
}

if (require.main === module) {
  const { positional, opts } = parseArgs(process.argv.slice(2));
  if (opts.remove) {
    const removed = removeSoundPack(opts.remove);
    console.log(removed ? `Removed sound pack "${opts.remove}".` : `Sound pack "${opts.remove}" not found.`);
    process.exit(0);
  }
  if (!positional) {
    console.error('Usage: node scripts/add-sound-pack.js <path-to.spillypack-or-dir> [--id <slug>] [--name "<Name>"] [--mechanism mechanical|electric] [--gain <num>]');
    console.error('       node scripts/add-sound-pack.js --remove <slug>');
    process.exit(1);
  }
  importSpillyPack(positional, opts)
    .then((entry) => {
      const counts = Object.entries(entry.files.down).map(([k, v]) => `${k}:${v.length}`).join(', ');
      console.log(`Added "${entry.name}" (${entry.id}, ${entry.mechanism}) -> [${counts}]`);
    })
    .catch((err) => {
      console.error(err.message || err);
      process.exit(1);
    });
}

module.exports = { importSpillyPack, removeSoundPack, classifySampleFilename, slugify };
