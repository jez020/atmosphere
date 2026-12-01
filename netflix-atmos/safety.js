// Isolated-world helpers. Page messages are untrusted telemetry, never commands.
globalThis.AtmosSafety = (() => {
  const secret = /token|auth|session|cookie|password|secret|signature|license|cert|key|account|profile|device|user|email|^id$|Id$|_id$/i;
  const text = (v, max = 1024) => typeof v !== 'string' ? '' : v.slice(0, max)
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/(?:https?:\/\/|blob:)[^\s"<>]+/gi, '[URL omitted]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [omitted]')
    .replace(/((?:token|password|secret|authorization|cookie)\s*[=:]\s*)[^\s,;]+/gi, '$1[omitted]');
  function data(v, depth = 0) {
    if (depth > 5) return null;
    if (typeof v === 'string') return text(v, 256);
    if (typeof v === 'boolean' || v === null) return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (Array.isArray(v)) return v.slice(0, 20).map((x) => data(x, depth + 1));
    if (!v || typeof v !== 'object') return null;
    const out = Object.create(null);
    for (const k of Object.keys(v).slice(0, 32)) {
      if (k.length <= 64 && !secret.test(k) && !['__proto__', 'constructor', 'prototype'].includes(k)) out[k] = data(v[k], depth + 1);
    }
    return out;
  }
  function logData(v) {
    if (v == null) return '';
    return text(typeof v === 'string' ? v : JSON.stringify(data(v)), 2048);
  }
  function limiter(max = 60) {
    let start = 0, count = 0;
    return () => {
      const now = Date.now();
      if (now - start >= 1000) { start = now; count = 0; }
      return ++count <= max;
    };
  }
  function settings(input, defaults) {
    const out = { ...defaults };
    if (!input || typeof input !== 'object') return out;
    for (const k of ['requestAtmos', 'prime', 'debug']) if (typeof input[k] === 'boolean') out[k] = input[k];
    if ('disneyQuality' in defaults && ['max', 'auto', '2160', '1440', '1080', '720'].includes(input.disneyQuality)) out.disneyQuality = input.disneyQuality;
    if ('disneyRange' in defaults && ['dv', 'hdr10', 'sdr'].includes(input.disneyRange)) out.disneyRange = input.disneyRange;
    return out;
  }
  function header(v) {
    if (!v || typeof v !== 'object' || !['eac3', 'ac3', 'aac', 'opus', 'unknown'].includes(v.codec)) return null;
    if (v.channels != null && (!Number.isInteger(v.channels) || v.channels < 0 || v.channels > 32)) return null;
    if (v.jocFlag != null && v.jocFlag !== 0 && v.jocFlag !== 1) return null;
    const out = { codec: v.codec, channels: v.channels ?? null, jocFlag: v.jocFlag || 0 };
    const layout = ({ 1: 'mono', 2: 'stereo', 6: '5.1', 8: '7.1' })[out.channels] || (out.channels ? out.channels + 'ch' : '');
    out.label = out.jocFlag ? 'Dolby Atmos' : (({ eac3: 'Dolby Digital Plus', ac3: 'Dolby Digital', aac: 'AAC', opus: 'Opus' })[out.codec] || out.codec) + (layout ? ' ' + layout : '');
    if (Number.isFinite(v.dataRateKbps) && v.dataRateKbps > 0 && v.dataRateKbps <= 100000) out.dataRateKbps = v.dataRateKbps;
    if (Number.isInteger(v.complexityIndex) && v.complexityIndex >= 0 && v.complexityIndex <= 255) out.complexityIndex = v.complexityIndex;
    if (['enca (encrypted)', 'ec-3 (clear)', 'ac-3 (clear)', 'mp4a (clear)', 'webm', 'unknown (clear)'].includes(v.sampleEntry)) out.sampleEntry = v.sampleEntry;
    if (['cbcs', 'cenc', 'cbc1', 'cens', 'none'].includes(v.scheme)) out.scheme = v.scheme;
    return out;
  }
  function event(m, netflix = false) {
    if (!m || typeof m !== 'object' || typeof m.kind !== 'string') return null;
    const kind = m.kind;
    const allowed = netflix ? ['hooks', 'profiles', 'manifest', 'videotype', 'sourcebuffer', 'header', 'codecswitch', 'drm']
      : ['hooks', 'requested', 'quality', 'audioOpen', 'videoOpen', 'header', 'video'];
    if (!allowed.includes(kind)) return null;
    let value = null;
    if (kind === 'header') { value = header(m.data); if (!value) return null; }
    else if (['videotype', 'sourcebuffer', 'codecswitch', 'audioOpen', 'videoOpen'].includes(kind)) {
      if (typeof m.data !== 'string' || m.data.length > 256 || !/^(audio|video)\/[a-z0-9.+;=," _-]+$/i.test(m.data)) return null;
      value = m.data;
    } else if (kind === 'quality') {
      if (!m.data || !['max', 'auto', '2160', '1440', '1080', '720'].includes(m.data.floor) || !Array.isArray(m.data.kept)) return null;
      value = { floor: m.data.floor, kept: m.data.kept.slice(0, 16).filter((x) => Number.isInteger(x) && x > 0 && x <= 16384) };
    } else if (kind === 'video') {
      if (!m.data || !['width', 'height'].every((k) => Number.isInteger(m.data[k]) && m.data[k] >= 0 && m.data[k] <= 16384)) return null;
      value = { width: m.data.width, height: m.data.height };
    } else value = data(m.data);
    return { kind, msg: text(m.msg, 256), data: value };
  }
  return Object.freeze({ text, data, logData, limiter, settings, header, event });
})();
