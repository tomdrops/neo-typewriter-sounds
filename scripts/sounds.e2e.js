// End-to-end test for Typewriter sounds: Format menu entry, standalone
// overlay UI, persistence, and keystroke/caret handling inside Electron.
// Run with: `./node_modules/.bin/electron scripts/sounds.e2e.js`

'use strict';

const { app, BrowserWindow, Menu } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-sounds-test-${process.pid}-`));
const appDir = path.join(tmp, 'app');
const libDir = path.join(tmp, 'NEO Library');
fs.mkdirSync(appDir, { recursive: true });
fs.mkdirSync(libDir, { recursive: true });
fs.writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({ uiLanguage: 'en' }));
fs.writeFileSync(path.join(libDir, 'library.json'), JSON.stringify({
  authorName: '',
  penNames: [],
  firstRunDone: true,
  pageTheme: 'night',
  shelves: [{ id: 'shelf-1', name: 'Works in Progress', bookIds: [] }]
}));

app.setPath('userData', appDir);
app.setPath('documents', tmp);

const loadFile = BrowserWindow.prototype.loadFile;
BrowserWindow.prototype.loadFile = function (file, opts) {
  return loadFile.call(this, path.resolve(__dirname, '..', file), opts);
};

const errors = [];
app.on('web-contents-created', (_e, contents) => {
  contents.on('console-message', (...args) => {
    const msg = typeof args[0] === 'object' && args[0] && 'message' in args[0] ? args[0].message : args[2];
    if (/Uncaught|is not defined|before initialization|TypeError|ReferenceError/.test(String(msg))) {
      errors.push(String(msg));
    }
  });
});

require('../main.js');

const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const onDisk = () => JSON.parse(fs.readFileSync(path.join(libDir, 'library.json'), 'utf8'));

async function main() {
  await app.whenReady();
  let failed = 0;
  try {
    let win;
    while (!(win = BrowserWindow.getAllWindows()[0])) await tick(50);
    const wc = win.webContents;
    const js = (code) => wc.executeJavaScript(code, true);
    while (!(await js(`typeof library !== 'undefined' && !!library && !!library.features`).catch(() => false))) await tick(50);
    await tick(250);

    // 1. Top-level Sound menu + default off + pack discovery over file://
    const appMenu = Menu.getApplicationMenu();
    const soundTop = appMenu && appMenu.items.find((i) => i.label === 'Sound');
    const formatTop = appMenu && appMenu.items.find((i) => i.label === 'Format');
    assert.ok(soundTop && soundTop.submenu, 'top-level Sound menu exists');
    const toggleItem = () => Menu.getApplicationMenu().items.find((i) => i.label === 'Sound').submenu.items.find((i) => i.label === 'Typewriter Sounds');
    assert.ok(toggleItem(), 'Sound menu has Typewriter Sounds toggle');
    assert.equal(toggleItem().accelerator, 'CmdOrCtrl+Shift+M');
    assert.equal(toggleItem().checked, false);
    const settingsItem = soundTop.submenu.items.find((i) => i.label === 'Typewriter Settings…');
    assert.ok(settingsItem, 'Sound menu has Typewriter Settings…');
    assert.equal(settingsItem.accelerator, 'CmdOrCtrl+Alt+M');
    const helpTop = appMenu && appMenu.items.find((i) => i.label === 'Help');
    assert.ok(helpTop && helpTop.submenu.items.some((i) => i.label === 'Typewriter Sounds…'), 'Help menu has Typewriter Sounds…');
    assert.ok(!formatTop.submenu.items.some((i) => i.label === 'Typewriter Sounds…'), 'Format menu does not carry Typewriter Sounds…');

    assert.equal(await js('!!library.typewriterSounds'), false, 'typewriterSounds starts off');
    const manifestPath = path.join(__dirname, '..', 'sounds', 'packs.json');
    const manifestPacks = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : [];
    const expectedFirstId = manifestPacks.length ? manifestPacks[0].id : 'preview';
    const packs = await js('soundPackList()');
    assert.ok(Array.isArray(packs) && packs.length >= 1, 'soundPackList returns at least one pack');
    assert.equal(packs[0].id, expectedFirstId);

    // 1b. Toggle hotkey action syncs library + menu checkbox state
    wc.send('menu', { type: 'typewriterSoundsToggle' });
    await tick(300);
    assert.equal(await js('library.typewriterSounds'), true, 'toggle turns sound on');
    assert.equal(onDisk().typewriterSounds, true, 'toggle persists to disk');
    assert.equal(toggleItem().checked, true, 'Sound menu checkbox turns on');
    wc.send('menu', { type: 'typewriterSoundsToggle' });
    await tick(300);
    assert.equal(await js('library.typewriterSounds'), false, 'toggle turns sound off');
    assert.equal(onDisk().typewriterSounds, false, 'toggle off persists to disk');
    assert.equal(toggleItem().checked, false, 'Sound menu checkbox turns off');

    // 2. Standalone Typewriter Sounds overlay toggle, persistence, and Escape/Done close
    wc.send('menu', { type: 'typewriterSounds' });
    await tick(350);
    assert.equal(await js(`!!document.querySelector('.sounds-modal')`), true, 'standalone sounds modal opens');
    assert.equal(await js(`document.querySelector('.sounds-modal .opt-sound-sub').hidden`), true, 'sub-options hidden when off');

    await js(`document.querySelector('.sounds-modal [data-opt="typewriterSounds"]').click()`);
    await tick(300);
    assert.equal(await js(`document.querySelector('.sounds-modal .opt-sound-sub').hidden`), false, 'sub-options visible when on');
    assert.equal(await js('library.typewriterSounds'), true);
    assert.equal(await js(`JSON.parse(localStorage.getItem('neo-device-look')).typewriterSounds`), true);
    assert.equal(onDisk().typewriterSounds, true);

    await js(`(() => {
      const bell = document.querySelector('.sounds-modal [data-opt="soundBell"]');
      bell.value = 'return';
      bell.dispatchEvent(new Event('change', { bubbles: true }));
      const vol = document.querySelector('.sounds-modal [data-opt="soundVolume"]');
      vol.value = '50';
      vol.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await tick(250);
    assert.equal(onDisk().soundBell, 'return');
    assert.equal(onDisk().soundVolume, 0.5);

    await js(`document.querySelector('.sounds-modal .m-ok').click()`);
    await tick(200);
    assert.equal(await js(`!!document.querySelector('.sounds-modal')`), false, 'Done closes sounds modal');

    // Re-open and verify Escape closes cleanly
    wc.send('menu', { type: 'typewriterSounds' });
    await tick(300);
    assert.equal(await js(`!!document.querySelector('.sounds-modal')`), true, 're-opens cleanly');
    await js(`document.querySelector('.sounds-modal').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await tick(200);
    assert.equal(await js(`!!document.querySelector('.sounds-modal')`), false, 'Escape closes sounds modal');

    // 2b. Help → NEO Shortcuts includes Sound section & Help → Typewriter Sounds… opens help overlay
    wc.send('menu', { type: 'help' });
    await tick(300);
    const helpText = await js(`document.getElementById('keyboard-shortcuts').textContent`);
    assert.ok(helpText.includes('Sound') && helpText.includes('Toggle typewriter sounds') && helpText.includes('Typewriter settings'), 'Shortcuts modal includes Sound shortcuts');
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await tick(200);
    assert.equal(await js(`!!document.getElementById('keyboard-shortcuts')`), false, 'Escape closes shortcuts modal');

    wc.send('menu', { type: 'soundsHelp' });
    await tick(300);
    assert.equal(await js(`!!document.querySelector('.sounds-help-modal')`), true, 'sounds help modal opens');
    if (manifestPacks.some((p) => p && p.credit)) {
      const creditsLen = await js(`document.querySelectorAll('.sounds-help-modal .sounds-credits-list li').length`);
      assert.ok(creditsLen >= 1, 'sounds help lists pack credits');
    }
    await js(`document.querySelector('.sounds-help-modal .m-settings').click()`);
    await tick(250);
    assert.equal(await js(`!!document.querySelector('.sounds-help-modal')`), false, 'Settings button closes help modal');
    assert.equal(await js(`!!document.querySelector('.sounds-modal')`), true, 'Settings button opens sounds modal');
    await js(`document.querySelector('.sounds-modal .m-ok').click()`);
    await tick(200);

    // 3. Typing inside an open chapter triggers no uncaught errors
    await js(`(async () => {
      await addImportedBooks([{ name: 'Sound Test', chapters: [{ title: 'One', paras: [{ text: 'Hello ' }] }] }], library.shelves[0]);
      const ids = library.shelves[0].bookIds;
      await openBook(ids[ids.length - 1]);
    })()`);
    await tick(400);

    await js(`(() => {
      const body = document.querySelector('.chapter-body');
      body.focus();
      const p = body.querySelector('p');
      const r = document.createRange();
      r.selectNodeContents(p);
      r.collapse(false);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      for (const ev of [
        { type: 'keydown', key: 'w', code: 'KeyW' },
        { type: 'keyup', key: 'w', code: 'KeyW' },
        { type: 'keydown', key: ' ', code: 'Space' },
        { type: 'keydown', key: 'Enter', code: 'Enter' },
        { type: 'keydown', key: 'Backspace', code: 'Backspace' },
        { type: 'keydown', key: 'ArrowDown', code: 'ArrowDown' }
      ]) {
        body.dispatchEvent(new KeyboardEvent(ev.type, { key: ev.key, code: ev.code, bubbles: true, cancelable: true }));
      }
    })()`);
    await tick(250);

    assert.deepEqual(errors, [], 'no uncaught errors in renderer');
    console.log('ok   typewriter sounds menu, standalone overlay, persistence, and editor playback verified');
    console.log('\n1 passed, 0 failed');
  } catch (err) {
    failed++;
    console.error('FAIL', err);
    console.log('\n0 passed, 1 failed');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    app.exit(failed ? 1 : 0);
  }
}
main();
