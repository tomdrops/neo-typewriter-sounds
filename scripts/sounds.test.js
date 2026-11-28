'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { describe, test } = require('node:test');
const JSZip = require('jszip');

const { importSpillyPack, removeSoundPack, classifySampleFilename } = require('./add-sound-pack');

const root = path.join(__dirname, '..');

function loadSoundsModule() {
  const src = fs.readFileSync(path.join(root, 'app/sounds.js'), 'utf8');
  const context = vm.createContext({
    console,
    window: {},
    document: { addEventListener() {} },
    library: { typewriterSounds: false },
    IS_POCKET: false,
    performance,
    URL,
    fetch: async () => ({ ok: false }),
    requestAnimationFrame: (fn) => fn()
  });
  vm.runInContext(src + '\nthis.__api = TypewriterSounds;', context, { filename: path.join(root, 'app/sounds.js') });
  return context.__api;
}

describe('typewriter sounds engine', () => {
  const api = loadSoundsModule();

  test('classifyKey maps roles and ignores shortcuts/navigation', () => {
    assert.equal(api.classifyKey({ key: 'a', code: 'KeyA' }, 'mechanical', 1).role, 'normal');
    assert.equal(api.classifyKey({ key: ' ', code: 'Space' }, 'mechanical', 1).role, 'space');
    assert.equal(api.classifyKey({ key: 'Enter', code: 'Enter' }, 'mechanical', 1).role, 'return');
    assert.equal(api.classifyKey({ key: 'Enter', code: 'Enter', repeat: true }, 'mechanical', 1).role, 'nextline');
    assert.equal(api.classifyKey({ key: 'Backspace', code: 'Backspace' }, 'mechanical', 1).role, 'backspace');
    assert.equal(api.classifyKey({ key: 'ArrowUp', code: 'ArrowUp' }, 'mechanical', 1).role, 'previousline');
    assert.equal(api.classifyKey({ key: 'ArrowDown', code: 'ArrowDown' }, 'mechanical', 1).role, 'nextline');
    assert.equal(api.classifyKey({ key: 'Shift', code: 'ShiftLeft' }, 'mechanical', 1).role, 'modifier');
    assert.equal(api.classifyKey({ key: 'Shift', code: 'ShiftLeft', repeat: true }, 'mechanical', 1), null);
    assert.equal(api.classifyKey({ key: 'z', code: 'KeyZ', metaKey: true }, 'mechanical', 1), null);
    assert.equal(api.classifyKey({ key: 's', code: 'KeyS', ctrlKey: true }, 'mechanical', 1), null);
    assert.equal(api.classifyKey({ key: 'Escape', code: 'Escape' }, 'mechanical', 1), null);
    assert.equal(api.classifyKey({ key: 'ArrowLeft', code: 'ArrowLeft' }, 'mechanical', 1), null);
  });

  test('mechanical vs electric panning uses physical slots or caret progress and scales with stereo width', () => {
    const leftMech = api.classifyKey({ key: 'q', code: 'KeyQ' }, 'mechanical', 1);
    const rightMech = api.classifyKey({ key: 'p', code: 'KeyP' }, 'mechanical', 1);
    assert.ok(leftMech.pan < -0.3);
    assert.ok(rightMech.pan > 0.3);

    const mono = api.classifyKey({ key: 'q', code: 'KeyQ' }, 'mechanical', 0);
    assert.equal(mono.pan, 0);

    const elecLeft = api.classifyKey({ key: 'p', code: 'KeyP' }, 'electric', 1, 0.0, 0);
    const elecMid = api.classifyKey({ key: 'p', code: 'KeyP' }, 'electric', 1, 0.5, 0);
    const elecRight = api.classifyKey({ key: 'q', code: 'KeyQ' }, 'electric', 1, 1.0, 0);
    assert.ok(elecLeft.pan < -0.35);
    assert.ok(Math.abs(elecMid.pan) < 0.05);
    assert.ok(elecRight.pan > 0.35);
  });

  test('margin bell rings once per visual line at >= 0.84 and resets on wrap or Enter', () => {
    const bell = api.createMarginBellTracker();
    const p1 = { id: 1 };
    assert.equal(bell.shouldRing({ progress: 0.83, lineBucket: 10, block: p1 }, 'margin'), false);
    assert.equal(bell.shouldRing({ progress: 0.84, lineBucket: 10, block: p1 }, 'margin'), true);
    assert.equal(bell.shouldRing({ progress: 0.91, lineBucket: 10, block: p1 }, 'margin'), false);
    // Soft wrap to next visual line in the same paragraph
    assert.equal(bell.shouldRing({ progress: 0.12, lineBucket: 15, block: p1 }, 'margin'), false);
    assert.equal(bell.shouldRing({ progress: 0.88, lineBucket: 15, block: p1 }, 'margin'), true);
    // Modes other than 'margin' never trigger margin-line ring
    assert.equal(bell.shouldRing({ progress: 0.95, lineBucket: 20, block: p1 }, 'return'), false);
    assert.equal(bell.shouldRing({ progress: 0.95, lineBucket: 20, block: p1 }, 'off'), false);
    bell.reset();
    assert.equal(bell.shouldRing({ progress: 0.85, lineBucket: 10, block: p1 }, 'margin'), true);
  });

  test('computeReturnSkip shortens long return buffers proportionally to travelFrac', () => {
    const shortSkip = api.computeReturnSkip(30000, 0.25, 48000);
    assert.ok(shortSkip);
    assert.ok(shortSkip.outLength < 30000);
    assert.ok(shortSkip.skipTo > shortSkip.head);

    assert.equal(api.computeReturnSkip(30000, 0.98, 48000), null);
    assert.equal(api.computeReturnSkip(4000, 0.25, 48000), null);
  });
});

describe('add-sound-pack importer', () => {
  test('classifySampleFilename recognizes Spilly role naming conventions', () => {
    assert.deepEqual(classifySampleFilename('down_0.wav'), {
      role: 'normal', dir: 'down', idx: 0, prefixPriority: 0, filename: 'down_0.wav'
    });
    assert.equal(classifySampleFilename('space_down_1.m4a').role, 'space');
    assert.equal(classifySampleFilename('return_down_0.wav').role, 'return');
    assert.equal(classifySampleFilename('bell_down_0.wav').role, 'bell');
    assert.equal(classifySampleFilename('previousline_down_1.wav').role, 'previousline');
    assert.equal(classifySampleFilename('CREDITS.txt'), null);
  });

  test('imports and removes a .spillypack archive cleanly', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-spillypack-'));
    try {
      const zip = new JSZip();
      const fakeWav = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ');
      zip.file('MySelectric/down_0.wav', fakeWav);
      zip.file('MySelectric/down_1.wav', fakeWav);
      zip.file('MySelectric/space_down_0.wav', fakeWav);
      zip.file('MySelectric/return_down_0.wav', fakeWav);
      zip.file('MySelectric/bell_down_0.wav', fakeWav);
      zip.file('MySelectric/name.txt', 'My Selectric\n');
      zip.file('MySelectric/credit.json', JSON.stringify({ mechanism: 'electric', license: 'CC0 1.0' }));
      zip.file('__MACOSX/._down_0.wav', Buffer.from('junk'));
      const packFile = path.join(tmp, 'MySelectric.spillypack');
      fs.writeFileSync(packFile, await zip.generateAsync({ type: 'nodebuffer' }));

      const entry = await importSpillyPack(packFile, { rootDir: tmp });
      assert.equal(entry.id, 'my-selectric');
      assert.equal(entry.name, 'My Selectric');
      assert.equal(entry.mechanism, 'electric');
      assert.equal(entry.hasBell, true);
      assert.deepEqual(entry.files.down.normal, ['down_0.wav', 'down_1.wav']);
      assert.ok(fs.existsSync(path.join(tmp, 'sounds/my-selectric/down_0.wav')));

      const manifest = JSON.parse(fs.readFileSync(path.join(tmp, 'sounds/packs.json'), 'utf8'));
      assert.equal(manifest.length, 1);
      assert.equal(manifest[0].id, 'my-selectric');

      const removed = removeSoundPack('my-selectric', { rootDir: tmp });
      assert.equal(removed, 1);
      assert.equal(fs.existsSync(path.join(tmp, 'sounds/my-selectric')), false);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(tmp, 'sounds/packs.json'), 'utf8')), []);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
