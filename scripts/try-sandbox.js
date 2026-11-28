#!/usr/bin/env node
'use strict';

// Launches NEO against a completely isolated throwaway library and settings
// folder in os.tmpdir() so ~/Documents/NEO Library and real app settings
// are never read or modified.
//
// Usage:
//   node scripts/try-sandbox.js          reuse existing sandbox library
//   node scripts/try-sandbox.js --fresh  reset sandbox library to sample book

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
const sandboxDir = path.join(os.tmpdir(), 'neo-sound-sandbox');
const settingsDir = path.join(sandboxDir, 'settings');
const libraryDir = path.join(sandboxDir, 'NEO Library');
const fresh = process.argv.includes('--fresh');

if (fresh && fs.existsSync(sandboxDir)) {
  fs.rmSync(sandboxDir, { recursive: true, force: true });
}

fs.mkdirSync(settingsDir, { recursive: true });
fs.writeFileSync(
  path.join(settingsDir, 'settings.json'),
  JSON.stringify({ libraryDir }, null, 2) + '\n'
);

const libraryFile = path.join(libraryDir, 'library.json');
if (!fs.existsSync(libraryFile)) {
  const bookId = 'book-sandbox';
  const chId = 'ch-1';
  const bookDir = path.join(libraryDir, bookId);
  fs.mkdirSync(path.join(bookDir, 'chapters'), { recursive: true });
  const now = new Date().toISOString();

  fs.writeFileSync(
    libraryFile,
    JSON.stringify({
      authorName: 'Sandbox',
      penNames: [],
      firstRunDone: true,
      pageTheme: 'night',
      shelves: [{ id: 'shelf-sandbox', name: 'Sandbox', bookIds: [bookId] }]
    }, null, 2) + '\n'
  );

  fs.writeFileSync(
    path.join(bookDir, 'book.json'),
    JSON.stringify({
      id: bookId,
      title: 'Sound Sandbox',
      subtitle: '',
      series: '',
      author: 'Sandbox',
      wordGoal: 0,
      created: now,
      modified: now,
      chapterOrder: [chId],
      chapterTitles: { [chId]: 'Typewriter Test' },
      tabNames: { notes: 'Notes', outline: 'Outline' }
    }, null, 2) + '\n'
  );

  fs.writeFileSync(
    path.join(bookDir, 'chapters', `${chId}.html`),
    '<p>Type here to test keystrokes, carriage return, and the right-margin bell near the end of a wrapped line.</p><p><br></p>'
  );
  fs.writeFileSync(path.join(bookDir, 'notes.html'), '');
  fs.writeFileSync(path.join(bookDir, 'outline.html'), '');
}

console.log('Launching NEO in isolated sandbox:');
console.log('  Settings:', settingsDir);
console.log('  Library: ', libraryDir);
console.log('Your real NEO Library will not be touched.');

const electron = require(path.join(root, 'node_modules', 'electron'));
const child = spawn(electron, ['.'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, NEO_TRY_DIR: sandboxDir }
});

child.on('exit', (code) => {
  process.exit(code || 0);
});
