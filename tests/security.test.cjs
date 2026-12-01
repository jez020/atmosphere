const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const root = path.join(__dirname, '..');
const source = (file) => fs.readFileSync(path.join(root, 'netflix-atmos', file), 'utf8');
const run = (ctx, file) => vm.runInContext(source(file), ctx, { filename: file });
const value = (ctx, js) => JSON.parse(vm.runInContext(`JSON.stringify(${js})`, ctx));
const tick = () => new Promise((r) => setImmediate(r));

function world(site = 'disney', stored = {}) {
  const callbacks = {}, messages = [], scheduled = [], sent = [], storageListeners = [];
  const dataset = {};
  const ctx = vm.createContext({ console: { info() {} }, URL, URLSearchParams, Blob, AbortController,
    crypto: webcrypto, Uint8Array, ArrayBuffer, structuredClone,
    location: { hostname: site === 'netflix' ? 'www.netflix.com' : site === 'youtube' ? 'www.youtube.com' : 'www.disneyplus.com', origin: 'https://www.' + (site === 'disney' ? 'disneyplus' : site) + '.com', pathname: '/private-viewing-id' },
    document: { documentElement: { dataset, appendChild() {} }, head: { appendChild() {} },
      querySelectorAll: () => [], createElement: () => ({ remove() {} }) },
    setTimeout: (fn) => { scheduled.push(fn); return scheduled.length; }, clearTimeout() {}, setInterval() {},
    MutationObserver: class { observe() {} disconnect() {} },
    localStorage: { getItem: () => stored.cache || null, setItem(k, v) { stored.cache = v; } },
    createVideoTracker: () => ({ setCodec() {}, reset() {}, snapshot: () => ({}) }),
    AtmosPrime: { async play() { return 'extension'; } },
    browser: { runtime: { id: 'atmosphere', getURL: (f) => 'safari-web-extension://atmosphere/' + f,
      onMessage: { addListener: (fn) => messages.push(fn) }, sendMessage: async (m) => sent.push(m) },
      storage: { local: { get: async (defaults) => Object.fromEntries(Object.entries(defaults).map(([k, v]) => [k, stored[k] ?? v])) },
        onChanged: { addListener: (fn) => storageListeners.push(fn) } } },
  });
  ctx.addEventListener = (name, fn) => (callbacks[name] ||= []).push(fn);
  ctx.postMessage = (m) => sent.push(m);
  vm.runInContext('globalThis.window = globalThis;', ctx);
  ctx.importScripts = (f) => run(ctx, f);
  run(ctx, 'safety.js');
  return { ctx, callbacks, messages, scheduled, sent, stored, storageListeners };
}

function emit(ctx, message) {
  ctx.incoming = message;
  vm.runInContext("addEventListenerForTest({source:window, origin:location.origin, data:incoming})", ctx);
}

test('all extension JS parses; new resources are packaged and not privileged page resources', () => {
  for (const file of fs.readdirSync(path.join(root, 'netflix-atmos')).filter((f) => f.endsWith('.js'))) new vm.Script(source(file), { filename: file });
  const manifest = JSON.parse(source('manifest.json'));
  const project = fs.readFileSync(path.join(root, 'Atmosphere/Atmosphere.xcodeproj/project.xcproj'), 'utf8');
  for (const script of ['safety.js', 'prime-media.js']) {
    assert.ok(project.includes('/' + script));
    assert.ok(manifest.content_scripts.every((s) => s.js.includes(script)));
  }
  assert.ok(!manifest.web_accessible_resources.some((r) => r.resources.includes('prime-media.js') || r.resources.includes('background.js')));
});

test('nested and mixed arrays redact secrets, URLs and control characters', () => {
  const { ctx } = world();
  const result = value(ctx, `AtmosSafety.data({audio:['aac',{token:'secret',codecs:['eac-3',{password:'secret',channels:6}]}],url:'https://example.com/private?id=secret'})`);
  assert.ok(!JSON.stringify(result).includes('secret'));
  assert.equal(result.audio[1].codecs[1].channels, 6);
  assert.equal(vm.runInContext("AtmosSafety.text('hello\\nBearer abc')", ctx), 'hello Bearer [omitted]');
});

for (const site of ['netflix', 'disney', 'youtube']) test(`${site}: legitimate status and popup settings work; malformed messages stay bounded`, async () => {
  const { ctx, callbacks, messages } = world(site, { debug: true, prime: false });
  run(ctx, site === 'netflix' ? 'content.js' : 'site-content.js');
  await tick();
  ctx.addEventListenerForTest = callbacks.message[0];
  const flag = site === 'netflix' ? '__dolbyAudio' : '__atmosEvent';
  emit(ctx, { [flag]: true, kind: 'header', data: { codec: 'eac3', channels: 6, jocFlag: 1, label: 'Dolby Atmos', dataRateKbps: 768, complexityIndex: 16 } });
  const sender = { id: 'atmosphere', url: 'safari-web-extension://atmosphere/popup.html' };
  let status = await messages[0]({ dolby: 'get' }, sender);
  assert.equal(status.state.playing.label, 'Dolby Atmos');
  assert.equal(status.state.playing.dataRateKbps, 768);
  emit(ctx, { [flag]: true, kind: 'header', data: null });
  emit(ctx, { [flag]: true, kind: 'header', data: { codec: 'eac3', channels: 9999, jocFlag: 1 } });
  assert.equal((await messages[0]({ dolby: 'get' }, sender)).state.playing.channels, 6);
  assert.equal(messages[0]({ dolby: 'settings', settings: { prime: true } }, { id: 'other' }), undefined);
  await messages[0]({ dolby: 'settings', settings: { requestAtmos: false, logToken: 'never-cache-me' } }, sender);
  status = await messages[0]({ dolby: 'get' }, sender);
  assert.equal(status.settings.requestAtmos, false);
  assert.equal(status.settings.logToken, undefined);
  await messages[0]({ dolby: 'prime' }, sender);
  assert.equal((await messages[0]({ dolby: 'get' }, sender)).state.primed, 'ok');
  for (let i = 0; i < 200; i++) emit(ctx, { [flag]: true, __atmosLog: true, kind: 'drm', msg: 'x'.repeat(10000) + i, text: 'y'.repeat(10000), data: 'z'.repeat(10000) });
  status = await messages[0]({ dolby: 'get' }, sender);
  assert.ok(status.logs.length <= 32);
  assert.ok(status.logs.every((l) => l.msg.length <= 256 && (!l.data || l.data.length <= 2048)));
});

test('page storage cannot enable diagnostics or smuggle a token into settings', async () => {
  const w = world('disney', { cache: JSON.stringify({ debug: true, logToken: 'secret', disneyQuality: '720' }), debug: false, prime: false });
  run(w.ctx, 'site-content.js');
  assert.equal(value(w.ctx, 'settings').debug, false);
  assert.equal(value(w.ctx, 'settings').disneyQuality, '720');
  assert.equal(value(w.ctx, 'settings').logToken, undefined);
  await tick();
  assert.ok(!w.stored.cache.includes('secret'));
});

test('background authenticates, checks sender and debug toggle, caps queues, never redirects', async () => {
  const w = world('netflix', { debug: true, logToken: 'a'.repeat(64) });
  const requests = [];
  w.ctx.fetch = async (url, options) => { requests.push({ url, options }); return {}; };
  run(w.ctx, 'background.js');
  const sender = { id: 'atmosphere', tab: { id: 1 }, url: 'https://www.netflix.com/watch/1' };
  w.messages[0]({ atmosLog: { msg: 'forged' } }, { ...sender, id: 'other' });
  w.messages[0]({ atmosLog: { msg: 'forged' } }, { ...sender, url: 'https://attacker.test/' });
  assert.equal(value(w.ctx, 'queue').length, 0);
  for (let i = 0; i < 20; i++) w.messages[0]({ atmosLog: { msg: 'normal', kind: 'header', text: 'x'.repeat(9999) } }, sender);
  await vm.runInContext('flush()', w.ctx);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].options.headers['X-Atmosphere-Token'], 'a'.repeat(64));
  assert.equal(requests[0].options.redirect, 'error');
  assert.ok(Buffer.byteLength(requests[0].options.body) < 128 * 1024);
  assert.equal(JSON.parse(requests[0].options.body).length, 8);
  w.stored.debug = false;
  w.messages[0]({ atmosLog: { msg: 'off' } }, sender);
  await vm.runInContext('flush()', w.ctx);
  assert.equal(requests.length, 1);
});

function disneyWorld() {
  const w = world('disney');
  Object.assign(w.ctx.document.documentElement.dataset, { dolbyDebug: 'on', dolbyRequest: 'on', dolbyQuality: 'max', dolbyRange: 'dv' });
  w.ctx.MediaSource = class { addSourceBuffer(type) { return { type }; } static isTypeSupported() { return true; } };
  w.ctx.SourceBuffer = class { appendBuffer() {} };
  w.ctx.HTMLMediaElement = class { canPlayType() { return 'probably'; } };
  w.ctx.XMLHttpRequest = class { open() {} send() {} };
  w.ctx.navigator = {};
  w.ctx.Response = Response;
  const requests = [];
  w.ctx.fetch = async (input, init) => { requests.push({ input, init }); return new Response('{}', { headers: { 'content-type': 'application/json' } }); };
  const js = source('disney-page.js').replace(/\}\)\(\);\s*$/, 'globalThis.testPick = pickFields; globalThis.testPlaylist = filterMasterPlaylist;})();');
  vm.runInContext(js, w.ctx);
  return { ...w, requests };
}

test('Disney+ playback request, Atmos playlist remap and quality floor still work', async () => {
  const w = disneyWorld();
  w.ctx.body = JSON.stringify({ playback: { attributes: { codecs: { audio: [{ name: 'aac' }], video: ['h.264'] }, resolution: { max: ['1280x720'] } } } });
  await vm.runInContext("fetch('https://playback.disneyplus.com/v7/playback/scenario', {method:'POST', body})", w.ctx);
  const attrs = JSON.parse(w.requests[0].init.body).playback.attributes;
  assert.deepEqual(attrs.audioTypes, ['ATMOS', '5.1', 'STEREO']);
  assert.deepEqual(attrs.resolution.max, ['3840x2160']);
  assert.ok(attrs.codecs.video.includes('h.265'));
  assert.deepEqual(attrs.videoRanges, ['DOLBY_VISION', 'HDR10', 'SDR']);
  w.ctx.playlist = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="atmos",CHANNELS="16/JOC"\n#EXT-X-STREAM-INF:RESOLUTION=1280x720,AUDIO="aac"\n720.m3u8\n#EXT-X-STREAM-INF:RESOLUTION=3840x2160,AUDIO="aac"\n2160.m3u8';
  const result = vm.runInContext('testPlaylist(playlist)', w.ctx);
  assert.ok(result.includes('AUDIO="atmos"'));
  assert.ok(result.includes('2160.m3u8'));
  assert.ok(!result.includes('720.m3u8'));
  const fields = value(w.ctx, "testPick({audio:['aac',{token:'sensitive',channels:6}],videoUrl:'https://example.com/sensitive'})");
  assert.ok(!JSON.stringify(fields).includes('sensitive'));
  assert.equal(fields['audio[1].channels'], 6);
});

test('Netflix profiles and YouTube multichannel checks retain their behavior', () => {
  const w = disneyWorld();
  run(w.ctx, 'page.js');
  const result = value(w.ctx, `JSON.parse(JSON.stringify({profiles:['h264-main-dash']}))`);
  assert.ok(result.profiles.includes('ddplus-atmos-dash'));
  run(w.ctx, 'youtube-page.js');
  assert.equal(vm.runInContext(`MediaSource.isTypeSupported('audio/webm; codecs="opus"; channels=2')`, w.ctx), true);
  assert.equal(vm.runInContext(`MediaSource.isTypeSupported('audio/webm; codecs="opus"; channels=99')`, w.ctx), false);
});

test('priming rejects changed bytes and does not call the media decoder', async () => {
  const w = world();
  let plays = 0;
  w.ctx.Audio = class { play() { plays++; return Promise.resolve(); } };
  w.ctx.fetch = async () => new Response('not the pinned clip');
  run(w.ctx, 'prime-media.js');
  await assert.rejects(vm.runInContext('AtmosPrime.play()', w.ctx), /integrity/);
  assert.equal(plays, 0);
});

test('pinned clip priming uses native Audio, same volume and duration, and cleans up', { skip: !process.env.ATMOS_TEST_CLIP }, async () => {
  const bytes = fs.readFileSync(process.env.ATMOS_TEST_CLIP);
  const w = world();
  const audio = [];
  w.ctx.setTimeout = (fn, ms) => { if (ms === 3000) queueMicrotask(fn); return 1; };
  w.ctx.fetch = async () => new Response(bytes);
  w.ctx.Audio = class { constructor() { audio.push(this); } play() { return Promise.resolve(); } pause() { this.paused = true; } removeAttribute() { this.src = ''; } load() {} };
  run(w.ctx, 'prime-media.js');
  assert.equal(await vm.runInContext('AtmosPrime.play()', w.ctx), 'extension');
  assert.equal(audio[0].volume, 0.001);
  assert.equal(audio[0].paused, true);
  assert.equal(audio[0].src, '');
});

test('fallback remains available, verifies the same bytes, omits credentials and caches the clip', { skip: !process.env.ATMOS_TEST_CLIP }, async () => {
  const bytes = fs.readFileSync(process.env.ATMOS_TEST_CLIP);
  const w = world();
  const calls = [];
  w.ctx.setTimeout = (fn, ms) => { if (ms === 3000) queueMicrotask(fn); return 1; };
  w.ctx.Audio = class { play() { return Promise.resolve(); } pause() {} removeAttribute() {} load() {} };
  w.ctx.fetch = async (url, init) => {
    calls.push({ url, init });
    return url.startsWith('https:') ? new Response(bytes) : new Response('', { status: 404 });
  };
  run(w.ctx, 'prime-media.js');
  assert.equal(await vm.runInContext('AtmosPrime.play()', w.ctx), 'dolby.com');
  assert.equal(await vm.runInContext('AtmosPrime.play()', w.ctx), 'dolby.com');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].init.credentials, 'omit');
  assert.equal(calls[1].init.referrerPolicy, 'no-referrer');
  assert.equal(calls[1].init.redirect, 'error');
});

test('asset downloader rejects changed bytes atomically and cleans temporary downloads', () => {
  const { spawnSync } = require('node:child_process');
  const { createHash } = require('node:crypto');
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atmos-download-test-'));
  try {
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    const fixture = path.join(dir, 'fixture');
    fs.writeFileSync(fixture, 'reviewed asset');
    fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/sh\nwhile [ "$#" -gt 0 ]; do\n  if [ "$1" = "-o" ]; then shift; cp "$ATMOS_FIXTURE" "$1"; exit; fi\n  shift\ndone\nexit 1\n', { mode: 0o700 });
    const target = path.join(dir, 'asset');
    fs.writeFileSync(target, 'existing asset');
    const helper = path.join(root, 'tools/download-verified.sh');
    const env = { ...process.env, PATH: bin + ':' + process.env.PATH, ATMOS_FIXTURE: fixture };
    let result = spawnSync('/bin/sh', [helper, 'https://example.invalid/asset', '0'.repeat(64), target, '1000'], { env, encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.equal(fs.readFileSync(target, 'utf8'), 'existing asset');
    assert.ok(!fs.readdirSync(dir).some((f) => f.includes('.download.')));
    const hash = createHash('sha256').update('reviewed asset').digest('hex');
    result = spawnSync('/bin/sh', [helper, 'https://example.invalid/asset', hash, target, '1000'], { env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(target, 'utf8'), 'reviewed asset');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
