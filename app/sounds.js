'use strict';

/* ================================================================== */
/*  TYPEWRITER SOUNDS — Web Audio engine with caret-aware acoustics    */
/* ================================================================== */

const TypewriterSounds = (() => {
  const ROLES = ['normal', 'space', 'return', 'backspace', 'modifier', 'previousline', 'nextline', 'bell'];
  const DEFAULT_VOLUME = 0.7;
  const DEFAULT_STEREO = 0.65;
  const DEFAULT_BELL = 'margin';
  const MARGIN_BELL_THRESHOLD = 0.84;

  // Physical US-ANSI key slots -> horizontal mechanical pan (-0.55..0.55) and zone (0..7).
  const CODE_SLOTS = {
    Escape: { pan: -0.52, zone: 0 }, Backquote: { pan: -0.52, zone: 0 }, Tab: { pan: -0.50, zone: 0 },
    CapsLock: { pan: -0.52, zone: 0 }, ShiftLeft: { pan: -0.52, zone: 0 },
    Digit1: { pan: -0.46, zone: 0 }, KeyQ: { pan: -0.44, zone: 0 }, KeyA: { pan: -0.42, zone: 0 }, KeyZ: { pan: -0.40, zone: 0 },
    Digit2: { pan: -0.34, zone: 1 }, KeyW: { pan: -0.32, zone: 1 }, KeyS: { pan: -0.30, zone: 1 }, KeyX: { pan: -0.28, zone: 1 },
    Digit3: { pan: -0.24, zone: 2 }, KeyE: { pan: -0.22, zone: 2 }, KeyD: { pan: -0.20, zone: 2 }, KeyC: { pan: -0.18, zone: 2 },
    Digit4: { pan: -0.14, zone: 3 }, KeyR: { pan: -0.12, zone: 3 }, KeyF: { pan: -0.10, zone: 3 }, KeyV: { pan: -0.08, zone: 3 },
    Digit5: { pan: -0.04, zone: 3 }, KeyT: { pan: -0.02, zone: 3 }, KeyG: { pan: -0.01, zone: 3 }, KeyB: { pan: 0.0, zone: 3 },
    Digit6: { pan: 0.04, zone: 4 }, KeyY: { pan: 0.06, zone: 4 }, KeyH: { pan: 0.06, zone: 4 }, KeyN: { pan: 0.08, zone: 4 },
    Digit7: { pan: 0.14, zone: 4 }, KeyU: { pan: 0.14, zone: 4 }, KeyJ: { pan: 0.14, zone: 4 }, KeyM: { pan: 0.16, zone: 4 },
    Digit8: { pan: 0.22, zone: 5 }, KeyI: { pan: 0.22, zone: 5 }, KeyK: { pan: 0.22, zone: 5 }, Comma: { pan: 0.24, zone: 5 },
    Digit9: { pan: 0.30, zone: 6 }, KeyO: { pan: 0.30, zone: 6 }, KeyL: { pan: 0.30, zone: 6 }, Period: { pan: 0.32, zone: 6 },
    Digit0: { pan: 0.38, zone: 6 }, KeyP: { pan: 0.38, zone: 6 }, Semicolon: { pan: 0.38, zone: 6 }, Slash: { pan: 0.40, zone: 6 },
    Minus: { pan: 0.44, zone: 7 }, Equal: { pan: 0.48, zone: 7 }, Backspace: { pan: 0.52, zone: 7 },
    BracketLeft: { pan: 0.44, zone: 7 }, BracketRight: { pan: 0.48, zone: 7 }, Backslash: { pan: 0.52, zone: 7 },
    Quote: { pan: 0.44, zone: 7 }, Enter: { pan: 0.50, zone: 7 }, NumpadEnter: { pan: 0.55, zone: 7 },
    ShiftRight: { pan: 0.50, zone: 7 }, Delete: { pan: 0.52, zone: 7 },
    Space: { pan: 0.0, zone: 3 }, ArrowUp: { pan: 0.12, zone: 7 }, ArrowDown: { pan: 0.12, zone: 7 }
  };

  const IGNORED_CODES = new Set([
    'MetaLeft', 'MetaRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight',
    'Escape', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown',
    'Insert', 'ContextMenu', 'NumLock', 'ScrollLock', 'Pause', 'PrintScreen'
  ]);

  const PREVIEW_PACK = {
    id: 'preview',
    name: 'Built-in Typewriter (Preview)',
    mechanism: 'mechanical',
    playbackGain: 1,
    hasBell: true,
    isPreview: true
  };

  let ctx = null;
  let masterGain = null;
  let manifestPromise = null;
  let manifestPacks = null;
  const decodedBanks = new Map();
  const loadingBanks = new Map();
  let activePackId = null;
  let listenersInstalled = false;
  let composing = false;
  let lastRealKeyAt = 0;
  let lastDownMs = 0;
  let prngState = 0x517cc1b7;
  const rrDown = Object.create(null);
  const rrUp = Object.create(null);
  let returnCache = { src: null, frac: -1, buf: null };

  const clamp = (v, min, max) => (v < min ? min : v > max ? max : v);

  function nextRandUnit() {
    prngState = (Math.imul(prngState, 1664525) + 1013904223) >>> 0;
    return prngState / 4294967296;
  }

  function isEnabled() {
    return typeof library !== 'undefined' && !!library && !!library.typewriterSounds;
  }

  function currentVolume() {
    if (typeof library === 'undefined' || !library || typeof library.soundVolume !== 'number' || !Number.isFinite(library.soundVolume)) {
      return DEFAULT_VOLUME;
    }
    return clamp(library.soundVolume, 0, 1);
  }

  function currentStereo() {
    if (typeof library === 'undefined' || !library || typeof library.soundStereo !== 'number' || !Number.isFinite(library.soundStereo)) {
      return DEFAULT_STEREO;
    }
    return clamp(library.soundStereo, 0, 1);
  }

  function currentBellMode() {
    const v = typeof library !== 'undefined' && library ? library.soundBell : DEFAULT_BELL;
    return v === 'return' || v === 'off' ? v : 'margin';
  }

  function isVimNavActive() {
    return typeof vimEnabled !== 'undefined' && vimEnabled && typeof vimNav !== 'undefined' && vimNav;
  }

  function editorForTarget(target) {
    return target && target.closest ? target.closest('.chapter-body, #aux-editor') : null;
  }

  // ---- Caret geometry & right-margin bell tracker ----
  function measureCaret(editor) {
    if (!editor || typeof window === 'undefined' || !window.getSelection) return null;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    if (!editor.contains(range.startContainer)) return null;
    let el = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
    const block = (el && el.closest && el.closest('p, li')) || editor;
    const blockRect = block.getBoundingClientRect();
    const boxRect = blockRect && blockRect.width > 0 ? blockRect : editor.getBoundingClientRect();
    if (!boxRect || boxRect.width <= 0) return null;

    let x = boxRect.left;
    let top = boxRect.top;
    const rects = range.getClientRects ? range.getClientRects() : [];
    let found = null;
    for (let i = rects.length - 1; i >= 0; i--) {
      if (rects[i] && rects[i].height > 0) {
        found = rects[i];
        break;
      }
    }
    if (!found && range.getBoundingClientRect) {
      const br = range.getBoundingClientRect();
      if (br && (br.height > 0 || br.left > 0)) found = br;
    }
    if (found) {
      x = found.left;
      top = found.top;
    }
    return {
      progress: clamp((x - boxRect.left) / Math.max(1, boxRect.width), 0, 1),
      lineTop: Math.round(top),
      lineBucket: Math.round(top / 6),
      block
    };
  }

  function createMarginBellTracker() {
    let lastBlock = null;
    const rungBuckets = new Set();
    return {
      reset() {
        lastBlock = null;
        rungBuckets.clear();
      },
      shouldRing(caret, bellMode) {
        if (bellMode !== 'margin' || !caret || caret.progress < MARGIN_BELL_THRESHOLD) return false;
        if (caret.block !== lastBlock) {
          lastBlock = caret.block;
          rungBuckets.clear();
        }
        if (rungBuckets.has(caret.lineBucket)) return false;
        rungBuckets.add(caret.lineBucket);
        return true;
      }
    };
  }
  const marginBell = createMarginBellTracker();

  // ---- Key classification (ported from Spilly KeyMap.swift) ----
  function slotForCode(code) {
    if (code && Object.hasOwn(CODE_SLOTS, code)) return CODE_SLOTS[code];
    return { pan: 0, zone: 3 };
  }

  function classifyKey(e, mechanism = 'mechanical', stereoWidth = DEFAULT_STEREO, caretProgress = null, microPan = 0) {
    if (!e || e.metaKey || e.ctrlKey) return null;
    const code = e.code || '';
    const key = e.key || '';
    if (IGNORED_CODES.has(code) || /^F\d{1,2}$/.test(code)) return null;

    const slot = slotForCode(code);
    let pan = slot.pan;
    let role = null;
    let gain = 1.0;
    let isLineMovement = false;
    const isElectric = mechanism === 'electric';

    if (code === 'Space' || key === ' ') {
      role = 'space';
      gain = e.repeat ? (isElectric ? 0.85 : 0.72) : 1.0;
    } else if (code === 'Enter' || code === 'NumpadEnter' || key === 'Enter') {
      if (e.repeat) {
        role = 'nextline';
        gain = isElectric ? 0.65 : 0.55;
        pan = 0.12;
        isLineMovement = true;
      } else {
        role = 'return';
        gain = 1.0;
      }
    } else if (code === 'Backspace' || code === 'Delete' || key === 'Backspace' || key === 'Delete') {
      role = 'backspace';
      gain = e.repeat ? (isElectric ? 0.68 : 0.55) : 0.95;
    } else if (code === 'ArrowUp' || key === 'ArrowUp') {
      role = 'previousline';
      gain = e.repeat ? 0.55 : 0.85;
      pan = 0.12;
      isLineMovement = true;
    } else if (code === 'ArrowDown' || key === 'ArrowDown') {
      role = 'nextline';
      gain = e.repeat ? 0.55 : 0.85;
      pan = 0.12;
      isLineMovement = true;
    } else if (code === 'ShiftLeft' || code === 'ShiftRight' || code === 'CapsLock' || key === 'Shift' || key === 'CapsLock') {
      if (e.repeat) return null;
      role = 'modifier';
      gain = 0.72;
    } else if (code === 'Tab' || key === 'Tab' || ([...key].length === 1)) {
      role = 'normal';
      gain = e.repeat ? (isElectric ? 0.85 : 0.70) : 1.0;
    } else {
      return null;
    }

    if (isElectric && !isLineMovement) {
      if (role === 'space') {
        pan = 0;
      } else if (role === 'return' || role === 'backspace' || role === 'modifier' || code === 'Tab') {
        pan = slot.pan * 0.40;
      } else if (typeof caretProgress === 'number' && Number.isFinite(caretProgress)) {
        pan = ((clamp(caretProgress, 0, 1) * 2) - 1) * 0.45 + microPan * 0.4;
      } else {
        pan = microPan;
      }
    }

    const width = clamp(Number.isFinite(stereoWidth) ? stereoWidth : DEFAULT_STEREO, 0, 1);
    pan = clamp(pan * width, -1, 1) || 0;

    return { role, zoneHint: slot.zone, pan, gain, isLineMovement };
  }

  // ---- Return travel splice (ported from KeySoundAudioEngine.c) ----
  function computeReturnSkip(frameCount, travelFrac, sampleRate = 48000) {
    if (!(travelFrac > 0 && travelFrac < 0.96) || frameCount <= 0) return null;
    const scale = (sampleRate > 0 ? sampleRate : 48000) / 48000;
    if (frameCount <= Math.round(8000 * scale)) return null;
    const head = frameCount > Math.round(14400 * scale) ? Math.round(2400 * scale) : Math.floor(frameCount / 5);
    const tail = frameCount > Math.round(19200 * scale) ? Math.round(5280 * scale) : Math.floor(frameCount / 3);
    const fade = Math.max(16, Math.round(480 * scale));
    if (frameCount <= head + tail + fade * 2) return null;
    const middle = frameCount - head - tail;
    const clampedTravel = clamp(travelFrac, 0.12, 1.0);
    const keepMiddle = Math.floor(middle * clampedTravel);
    const skipFrames = middle > keepMiddle ? middle - keepMiddle : 0;
    if (skipFrames <= fade) return null;
    return {
      head,
      skipTo: head + skipFrames,
      fade,
      outLength: head + (frameCount - (head + skipFrames))
    };
  }

  function buildReturnBuffer(audioCtx, srcBuf, travelFrac) {
    if (!audioCtx || !srcBuf) return srcBuf;
    const quantFrac = Math.round(clamp(travelFrac, 0, 1) * 20) / 20;
    if (returnCache.src === srcBuf && returnCache.frac === quantFrac && returnCache.buf) {
      return returnCache.buf;
    }
    const skip = computeReturnSkip(srcBuf.length, quantFrac, srcBuf.sampleRate);
    if (!skip) return srcBuf;

    const out = audioCtx.createBuffer(srcBuf.numberOfChannels, skip.outLength, srcBuf.sampleRate);
    for (let ch = 0; ch < srcBuf.numberOfChannels; ch++) {
      const src = srcBuf.getChannelData(ch);
      const dst = out.getChannelData(ch);
      const beforeFade = Math.min(skip.head, dst.length);
      for (let i = 0; i < beforeFade; i++) dst[i] = src[i];
      for (let i = 0; i < skip.fade; i++) {
        const outIdx = skip.head + i;
        if (outIdx >= dst.length) break;
        const t = i / skip.fade;
        const a = skip.head + i < src.length ? src[skip.head + i] * (1 - t) : 0;
        const b = skip.skipTo + i < src.length ? src[skip.skipTo + i] * t : 0;
        dst[outIdx] = a + b;
      }
      const restStart = skip.head + skip.fade;
      const srcStart = skip.skipTo + skip.fade;
      for (let i = 0; restStart + i < dst.length && srcStart + i < src.length; i++) {
        dst[restStart + i] = src[srcStart + i];
      }
    }
    returnCache = { src: srcBuf, frac: quantFrac, buf: out };
    return out;
  }

  // ---- Synthesized preview bank (used only when sounds/packs.json is empty) ----
  function makeSynthStrike(audioCtx, { duration, freqs, noiseGain, decay, toneGain }) {
    const sr = audioCtx.sampleRate;
    const len = Math.max(1, Math.floor(sr * duration));
    const buf = audioCtx.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const env = Math.exp(-t * decay);
      const white = nextRandUnit() * 2 - 1;
      lp = lp * 0.65 + white * 0.35;
      let tone = 0;
      for (let k = 0; k < freqs.length; k++) {
        tone += Math.sin(2 * Math.PI * freqs[k] * t) / freqs.length;
      }
      const click = i < sr * 0.004 ? white * (1 - i / (sr * 0.004)) : 0;
      data[i] = clamp((lp * noiseGain + click * 0.55 + tone * toneGain) * env, -0.95, 0.95);
    }
    return buf;
  }

  function makeSynthBell(audioCtx) {
    const sr = audioCtx.sampleRate;
    const len = Math.floor(sr * 0.72);
    const buf = audioCtx.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const attack = Math.min(1, t / 0.002);
      const ring = Math.sin(2 * Math.PI * 2140 * t) * 0.52 * Math.exp(-t * 6.5)
        + Math.sin(2 * Math.PI * 3210 * t) * 0.28 * Math.exp(-t * 9.0)
        + Math.sin(2 * Math.PI * 4820 * t) * 0.16 * Math.exp(-t * 14.0);
      data[i] = clamp(ring * attack * 0.55, -0.95, 0.95);
    }
    return buf;
  }

  function makeSynthReturn(audioCtx) {
    const sr = audioCtx.sampleRate;
    const len = Math.floor(sr * 0.42);
    const buf = audioCtx.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const zipPulse = Math.pow(Math.max(0, Math.sin(2 * Math.PI * 34 * t)), 8);
      const noise = (nextRandUnit() * 2 - 1) * 0.26 * zipPulse;
      const thud = t > 0.33 ? Math.sin(2 * Math.PI * 135 * (t - 0.33)) * Math.exp(-(t - 0.33) * 36) * 0.55 : 0;
      const env = Math.min(1, t / 0.01) * Math.min(1, (0.42 - t) / 0.03);
      data[i] = clamp((noise + thud) * env, -0.95, 0.95);
    }
    return buf;
  }

  function createPreviewBank(audioCtx) {
    const bank = { down: {}, up: {} };
    for (const r of ROLES) {
      bank.down[r] = [];
      bank.up[r] = [];
    }
    for (let i = 0; i < 16; i++) {
      const detune = 1 + ((i % 8) - 3.5) * 0.025;
      bank.down.normal.push(makeSynthStrike(audioCtx, {
        duration: 0.055, freqs: [190 * detune, 680 * detune], noiseGain: 0.45, toneGain: 0.28, decay: 95
      }));
    }
    bank.down.space.push(makeSynthStrike(audioCtx, {
      duration: 0.065, freqs: [125, 310], noiseGain: 0.40, toneGain: 0.38, decay: 72
    }));
    bank.down.return.push(makeSynthReturn(audioCtx));
    bank.down.backspace.push(makeSynthStrike(audioCtx, {
      duration: 0.05, freqs: [260, 820], noiseGain: 0.38, toneGain: 0.24, decay: 105
    }));
    bank.down.modifier.push(makeSynthStrike(audioCtx, {
      duration: 0.035, freqs: [340], noiseGain: 0.24, toneGain: 0.14, decay: 130
    }));
    bank.down.previousline.push(makeSynthStrike(audioCtx, {
      duration: 0.04, freqs: [220], noiseGain: 0.20, toneGain: 0.16, decay: 120
    }));
    bank.down.nextline.push(makeSynthStrike(audioCtx, {
      duration: 0.04, freqs: [195], noiseGain: 0.20, toneGain: 0.16, decay: 120
    }));
    bank.down.bell.push(makeSynthBell(audioCtx));
    return bank;
  }

  // ---- Manifest & Bank Loading ----
  function ensureAudioContext() {
    if (ctx) {
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return ctx;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    ctx = new AudioCtx({ latencyHint: 'interactive' });
    masterGain = ctx.createGain();
    masterGain.gain.value = currentVolume();
    masterGain.connect(ctx.destination);
    return ctx;
  }

  async function loadManifest() {
    if (manifestPacks) return manifestPacks;
    if (!manifestPromise) {
      manifestPromise = (async () => {
        try {
          const res = await fetch(new URL('sounds/packs.json', location.href));
          if (!res.ok) return [];
          const parsed = await res.json();
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      })();
    }
    manifestPacks = await manifestPromise;
    return manifestPacks;
  }

  async function availablePacks() {
    const packs = await loadManifest();
    return packs.length ? packs : [PREVIEW_PACK];
  }

  async function resolveSelectedPack() {
    const packs = await availablePacks();
    const wanted = typeof library !== 'undefined' && library ? library.soundPack : null;
    const match = wanted ? packs.find((p) => p.id === wanted) : null;
    return match || packs[0];
  }

  function applyGainToBuffer(audioCtx, buf, gain) {
    if (!buf || gain === 1) return buf;
    const out = audioCtx.createBuffer(buf.numberOfChannels, buf.length, buf.sampleRate);
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const src = buf.getChannelData(ch);
      const dst = out.getChannelData(ch);
      for (let i = 0; i < src.length; i++) dst[i] = src[i] * gain;
    }
    return out;
  }

  async function decodePack(pack) {
    const audioCtx = ensureAudioContext();
    if (!audioCtx || !pack) return null;
    if (decodedBanks.has(pack.id)) return decodedBanks.get(pack.id);
    if (loadingBanks.has(pack.id)) return loadingBanks.get(pack.id);

    const job = (async () => {
      if (pack.isPreview || !pack.files) {
        const bank = createPreviewBank(audioCtx);
        decodedBanks.set(pack.id, bank);
        return bank;
      }
      const bank = { down: {}, up: {} };
      const gain = typeof pack.playbackGain === 'number' && pack.playbackGain > 0 ? pack.playbackGain : 1;
      const tasks = [];
      for (const dir of ['down', 'up']) {
        for (const role of ROLES) {
          bank[dir][role] = [];
          const list = (pack.files[dir] && pack.files[dir][role]) || [];
          list.forEach((filename, idx) => {
            tasks.push((async () => {
              try {
                const url = new URL(`sounds/${encodeURIComponent(pack.id)}/${encodeURIComponent(filename)}`, location.href);
                const ab = await (await fetch(url)).arrayBuffer();
                const decoded = await audioCtx.decodeAudioData(ab);
                bank[dir][role][idx] = applyGainToBuffer(audioCtx, decoded, gain);
              } catch {
                /* skip unreadable sample */
              }
            })());
          });
        }
      }
      await Promise.all(tasks);
      for (const dir of ['down', 'up']) {
        for (const role of ROLES) {
          bank[dir][role] = bank[dir][role].filter(Boolean);
        }
      }
      if (!bank.down.bell.length) {
        bank.down.bell.push(makeSynthBell(audioCtx));
      }
      decodedBanks.set(pack.id, bank);
      return bank;
    })().finally(() => {
      loadingBanks.delete(pack.id);
    });

    loadingBanks.set(pack.id, job);
    return job;
  }

  function selectBuffer(bank, role, isDown, zoneHint) {
    if (!bank) return null;
    const side = isDown ? bank.down : bank.up;
    const rr = isDown ? rrDown : rrUp;
    let r = role;
    let list = side[r];
    const noFallback = r === 'previousline' || r === 'nextline' || r === 'bell';
    if (noFallback && (!isDown || !list || !list.length)) return null;
    if ((!list || !list.length) && r !== 'normal') {
      r = 'normal';
      list = side[r];
    }
    if (!list || !list.length) return null;

    const count = list.length;
    const prev = rr[r] || 0;
    let idx;
    if (count >= 8) {
      const zones = Math.floor(count / 2);
      const zone = ((zoneHint || 0) % zones + zones) % zones;
      const sub = prev & 1;
      rr[r] = (prev + 1) & 1;
      idx = zone * 2 + sub;
    } else {
      idx = prev % count;
      rr[r] = (prev + 1) % count;
    }
    return list[idx] || list[0] || null;
  }

  function playNote(bank, info, isDown, pitchRatio, travelFrac = 0) {
    const audioCtx = ensureAudioContext();
    if (!audioCtx || !masterGain || !bank || !info) return;
    let buf = selectBuffer(bank, info.role, isDown, info.zoneHint);
    if (!buf) return;
    if (info.role === 'return' && isDown && travelFrac > 0) {
      buf = buildReturnBuffer(audioCtx, buf, travelFrac);
    }

    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = clamp(pitchRatio || 1, 0.5, 2.0);

    const g = audioCtx.createGain();
    g.gain.value = clamp(info.gain, 0, 1.5);

    if (typeof audioCtx.createStereoPanner === 'function') {
      const panner = audioCtx.createStereoPanner();
      panner.pan.value = clamp(info.pan || 0, -1, 1);
      src.connect(g);
      g.connect(panner);
      panner.connect(masterGain);
    } else {
      src.connect(g);
      g.connect(masterGain);
    }
    src.start();
  }

  function triggerFromKeyEvent(e, isDown, editor) {
    if (!isEnabled() || composing || e.isComposing || (e.keyCode === 229 && e.key !== 'Enter') || isVimNavActive()) return;
    const pack = manifestPacks ? (manifestPacks.find((p) => p.id === activePackId) || manifestPacks[0] || PREVIEW_PACK) : PREVIEW_PACK;
    const bank = decodedBanks.get(pack.id);
    if (!bank) {
      resolveSelectedPack().then((p) => { activePackId = p.id; return decodePack(p); });
      return;
    }

    const caret = isDown ? measureCaret(editor) : null;
    const microPan = (nextRandUnit() - 0.5) * 0.09;
    const jitter = (nextRandUnit() - 0.5) * 0.03;
    const info = classifyKey(e, pack.mechanism || 'mechanical', currentStereo(), caret ? caret.progress : null, microPan);
    if (!info) return;
    if (!isDown && info.isLineMovement) return;

    if (isDown && info.role === 'backspace') {
      const sel = window.getSelection();
      if (sel && sel.rangeCount && sel.isCollapsed && sel.getRangeAt(0).startOffset === 0 && !editor.textContent) return;
    }

    let pitchRatio = 1.0;
    let travelFrac = 0;

    if (isDown) {
      const now = performance.now();
      const dtMs = lastDownMs > 0 ? now - lastDownMs : 200;
      lastDownMs = now;
      const cadenceBoost = dtMs < 130 ? ((130 - Math.max(dtMs, 25)) / 105) * 0.025 : 0;
      if (info.isLineMovement) pitchRatio = 1.0;
      else if (e.repeat && pack.mechanism === 'electric') pitchRatio = 1.0 + jitter * 0.35;
      else pitchRatio = 1.0 + jitter + cadenceBoost;

      if (info.role === 'return' && !e.repeat) {
        travelFrac = caret ? clamp(caret.progress, 0.14, 1.0) : 0.6;
        marginBell.reset();
        if (currentBellMode() === 'return') {
          playNote(bank, { role: 'bell', zoneHint: 6, pan: clamp(0.35 * currentStereo(), -1, 1), gain: 0.85 }, true, 1.0);
        }
      } else if ((info.role === 'normal' || info.role === 'space') && currentBellMode() === 'margin') {
        requestAnimationFrame(() => {
          const after = measureCaret(editor);
          if (marginBell.shouldRing(after, currentBellMode())) {
            playNote(bank, { role: 'bell', zoneHint: 6, pan: clamp(0.35 * currentStereo(), -1, 1), gain: 0.85 }, true, 1.0);
          }
        });
      }
    } else if (!info.isLineMovement) {
      pitchRatio = 1.0 + jitter;
    }

    playNote(bank, info, isDown, pitchRatio, travelFrac);
  }

  function installListeners() {
    if (listenersInstalled) return;
    listenersInstalled = true;
    document.addEventListener('compositionstart', (e) => {
      if (editorForTarget(e.target)) composing = true;
    }, true);
    document.addEventListener('compositionend', (e) => {
      if (editorForTarget(e.target)) composing = false;
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.keyCode !== 229 && e.key !== 'Unidentified') lastRealKeyAt = Date.now();
      const editor = editorForTarget(e.target);
      if (editor) triggerFromKeyEvent(e, true, editor);
    }, true);
    document.addEventListener('keyup', (e) => {
      const editor = editorForTarget(e.target);
      if (editor) triggerFromKeyEvent(e, false, editor);
    }, true);
    document.addEventListener('mousedown', (e) => {
      if (editorForTarget(e.target)) marginBell.reset();
    }, true);
    if (typeof IS_POCKET !== 'undefined' && IS_POCKET) {
      document.addEventListener('beforeinput', (e) => {
        if (e.inputType !== 'insertText' || composing || !e.data || [...e.data].length !== 1) return;
        if (Date.now() - lastRealKeyAt < 150) return;
        const editor = editorForTarget(e.target);
        if (!editor) return;
        triggerFromKeyEvent({
          key: e.data, code: e.data === ' ' ? 'Space' : '', keyCode: 0,
          isComposing: false, repeat: false, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false
        }, true, editor);
      }, true);
    }
  }

  async function apply() {
    if (typeof window !== 'undefined' && window.neo && window.neo.soundsState) {
      window.neo.soundsState(isEnabled());
    }
    if (masterGain && ctx) {
      masterGain.gain.value = currentVolume();
    }
    if (!isEnabled()) return;
    installListeners();
    const pack = await resolveSelectedPack();
    activePackId = pack.id;
    await decodePack(pack);
  }

  async function preview(role = 'normal') {
    if (!isEnabled()) return;
    installListeners();
    const audioCtx = ensureAudioContext();
    if (masterGain && audioCtx) masterGain.gain.value = currentVolume();
    const pack = await resolveSelectedPack();
    activePackId = pack.id;
    const bank = await decodePack(pack);
    if (!bank) return;
    if (role === 'bell') {
      playNote(bank, { role: 'bell', zoneHint: 6, pan: clamp(0.35 * currentStereo(), -1, 1), gain: 0.85 }, true, 1.0);
    } else {
      playNote(bank, { role, zoneHint: 3, pan: 0, gain: 1.0 }, true, 1.0, role === 'return' ? 0.65 : 0);
    }
  }

  return {
    apply,
    availablePacks,
    preview,
    classifyKey,
    computeReturnSkip,
    createMarginBellTracker
  };
})();

function applyTypewriterSounds() {
  return TypewriterSounds.apply();
}

function soundPackList() {
  return TypewriterSounds.availablePacks();
}

function previewTypewriterSound(role) {
  return TypewriterSounds.preview(role);
}

let soundsModalOpen = null;
async function openTypewriterSounds() {
  if (soundsModalOpen) { soundsModalOpen.querySelector('.opt-panel').focus(); return; }
  const packs = await soundPackList().catch(() => []);
  const soundOn = !!library.typewriterSounds;
  const selectedPack = library.soundPack || (packs[0] && packs[0].id) || 'preview';
  const soundVolPct = Math.round((typeof library.soundVolume === 'number' ? library.soundVolume : 0.7) * 100);
  const soundStereoPct = Math.round((typeof library.soundStereo === 'number' ? library.soundStereo : 0.65) * 100);
  const soundBell = library.soundBell === 'return' || library.soundBell === 'off' ? library.soundBell : 'margin';

  const bd = document.createElement('div');
  bd.className = 'modal-backdrop';
  soundsModalOpen = bd;
  bd.innerHTML = `
    <div class="modal options-modal sounds-modal" role="dialog" aria-modal="true" aria-labelledby="sounds-title">
      <h2 id="sounds-title">${t('Typewriter sounds')}</h2>
      <div class="opt-panel" tabindex="-1">
        <section>
          <label class="opt-row">
            <input type="checkbox" data-opt="typewriterSounds"${soundOn ? ' checked' : ''}>
            <span><span class="opt-label">${t('Typewriter sounds')}</span><span class="opt-desc">${t('Hear mechanical or electric keystrokes as you write, with a right-margin bell.')}</span></span>
          </label>
          <div class="opt-sound-sub"${soundOn ? '' : ' hidden'}>
            <label class="opt-row opt-select"><span class="opt-label">${t('Typewriter')}</span>
              <select data-opt="soundPack">${packs.map((p) => `<option value="${escHtml(p.id)}"${p.id === selectedPack ? ' selected' : ''}>${escHtml(p.name)}</option>`).join('')}</select></label>
            <label class="opt-row opt-select"><span class="opt-label">${t('Volume')}</span>
              <span class="opt-range"><input type="range" min="0" max="100" step="5" value="${soundVolPct}" data-opt="soundVolume"><span class="opt-range-val">${soundVolPct}%</span></span></label>
            <label class="opt-row opt-select"><span class="opt-label">${t('Stereo width')}</span>
              <span class="opt-range"><input type="range" min="0" max="100" step="5" value="${soundStereoPct}" data-opt="soundStereo"><span class="opt-range-val">${soundStereoPct}%</span></span></label>
            <label class="opt-row opt-select"><span class="opt-label">${t('Margin bell')}</span>
              <select data-opt="soundBell">
                <option value="margin"${soundBell === 'margin' ? ' selected' : ''}>${t('Near right margin')}</option>
                <option value="return"${soundBell === 'return' ? ' selected' : ''}>${t('On Return')}</option>
                <option value="off"${soundBell === 'off' ? ' selected' : ''}>${t('Off')}</option>
              </select></label>
          </div>
        </section>
      </div>
      <div class="opt-foot"><button class="m-ok btn-gold">${t('Done')}</button></div>
    </div>`;
  document.body.appendChild(bd);

  bd.addEventListener('input', (e) => {
    const opt = e.target.dataset && e.target.dataset.opt;
    if (opt !== 'soundVolume' && opt !== 'soundStereo') return;
    const pct = Number(e.target.value);
    const label = e.target.parentElement && e.target.parentElement.querySelector('.opt-range-val');
    if (label) label.textContent = pct + '%';
    library[opt] = pct / 100;
    applyTypewriterSounds();
  });

  bd.addEventListener('change', async (e) => {
    const opt = e.target.dataset && e.target.dataset.opt;
    if (!opt) return;
    const val = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    if (opt === 'typewriterSounds') {
      library.typewriterSounds = !!val;
      if (val && !library.soundPack && packs[0]) library.soundPack = packs[0].id;
      const sub = bd.querySelector('.opt-sound-sub');
      if (sub) sub.hidden = !val;
      await writeLibrary(library);
      await applyTypewriterSounds();
      if (val) previewTypewriterSound('normal');
      return;
    }
    if (opt === 'soundPack') {
      library.soundPack = val;
      await writeLibrary(library);
      await applyTypewriterSounds();
      previewTypewriterSound('normal');
      return;
    }
    if (opt === 'soundVolume' || opt === 'soundStereo') {
      library[opt] = Number(val) / 100;
      await writeLibrary(library);
      await applyTypewriterSounds();
      if (opt === 'soundVolume') previewTypewriterSound('normal');
      return;
    }
    if (opt === 'soundBell') {
      library.soundBell = val;
      await writeLibrary(library);
      await applyTypewriterSounds();
      if (val !== 'off') previewTypewriterSound('bell');
    }
  });

  const close = () => { bd.remove(); soundsModalOpen = null; };
  bd.querySelector('.m-ok').onclick = close;
  bd.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  bd.addEventListener('mousedown', (e) => { if (e.target === bd) close(); });
  bd.querySelector('.m-ok').focus();
}

async function toggleTypewriterSounds() {
  const on = !library.typewriterSounds;
  library.typewriterSounds = on;
  if (on && !library.soundPack) {
    const packs = await soundPackList().catch(() => []);
    if (packs[0]) library.soundPack = packs[0].id;
  }
  if (soundsModalOpen) {
    const box = soundsModalOpen.querySelector('[data-opt="typewriterSounds"]');
    const sub = soundsModalOpen.querySelector('.opt-sound-sub');
    if (box) box.checked = on;
    if (sub) sub.hidden = !on;
  }
  await writeLibrary(library);
  await applyTypewriterSounds();
  if (on) previewTypewriterSound('normal');
  if (typeof toast === 'function') toast(on ? t('Typewriter sounds on') : t('Typewriter sounds off'));
}

let soundsHelpOpen = null;
async function showSoundsHelp() {
  if (soundsHelpOpen) { soundsHelpOpen.querySelector('.opt-panel').focus(); return; }
  const packs = await soundPackList().catch(() => []);
  const credits = packs.filter((p) => p && p.credit);
  const toggleKey = IS_MAC ? '⌘⇧M' : 'Ctrl+Shift+M';
  const settingsKey = IS_MAC ? '⌘⌥M' : 'Ctrl+Alt+M';

  const bd = document.createElement('div');
  bd.className = 'modal-backdrop';
  soundsHelpOpen = bd;
  bd.innerHTML = `
    <div class="modal options-modal sounds-modal sounds-help-modal" role="dialog" aria-modal="true" aria-labelledby="sounds-help-title">
      <h2 id="sounds-help-title">${t('Typewriter sounds')}</h2>
      <div class="opt-panel" tabindex="-1">
        <section>
          <h3>${t('How it works')}</h3>
          <ul class="sounds-help-list">
            <li>${t('Toggle sound anytime from Sound → Typewriter Sounds ({key}), and adjust machine, volume, stereo width, or bell in Sound → Typewriter Settings… ({settingsKey}).', { key: toggleKey, settingsKey })}</li>
            <li>${t('Right-margin bell: rings gently near the end of each visual line—even on auto-wrapped paragraphs—or on Return, or off.')}</li>
            <li>${t('Editor-aware acoustics: carriage-return length follows how far across the line you typed, and electric typewriters pan subtly from left to right across the page.')}</li>
            <li>${t('Per-device and quiet by default: your choices stay on this computer and never touch your book files.')}</li>
          </ul>
        </section>
        ${credits.length ? `<section>
          <h3>${t('Sound credits')}</h3>
          <ul class="sounds-help-list sounds-credits-list">${credits.map((p) => {
            const c = p.credit;
            const detail = [c.title, c.artist, c.license].filter(Boolean).map((s) => escHtml(s)).join(' · ');
            return `<li><strong>${escHtml(p.name)}</strong>${detail ? ` — ${detail}` : ''}</li>`;
          }).join('')}</ul>
        </section>` : ''}
      </div>
      <div class="opt-foot">
        <button class="m-settings btn-quiet" type="button">${t('Typewriter Settings…')}</button>
        <button class="m-ok btn-gold">${t('Back to writing')}</button>
      </div>
    </div>`;
  document.body.appendChild(bd);

  const close = () => { bd.remove(); soundsHelpOpen = null; };
  bd.querySelector('.m-ok').onclick = close;
  bd.querySelector('.m-settings').onclick = () => { close(); openTypewriterSounds(); };
  bd.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  bd.addEventListener('mousedown', (e) => { if (e.target === bd) close(); });
  bd.querySelector('.m-ok').focus();
}
