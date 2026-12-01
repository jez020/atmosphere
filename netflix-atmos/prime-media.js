// Verify both bundled and fallback media before handing it to Safari's native player.
globalThis.AtmosPrime = (() => {
  const URL = 'https://ott.dolby.com/OnDelKits/DDP/Dolby_Digital_Plus_Online_Delivery_Kit_v1.4.1/Test_Signals/muxed_streams/DASH/OnDemand_MPD/Fragment_Audio/ChID_voices_Atmos_6ch_640kbps_ddp_joc.mp4';
  const HASH = '0cce23a53bbc98a2c3b9cd3757de5997370d96a12a645deef0221f15368b88f4';
  const MAX_BYTES = 8 * 1024 * 1024;
  let cached;
  async function verified(src) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(src, { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', signal: controller.signal });
      if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_BYTES) throw new Error('Clip unavailable');
      const reader = response.body.getReader();
      const chunks = [];
      let size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BYTES) { await reader.cancel(); throw new Error('Clip too large'); }
        chunks.push(value);
      }
      const blob = new Blob(chunks, { type: 'video/mp4' });
      const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
      const hash = Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, '0')).join('');
      if (hash !== HASH) throw new Error('Clip integrity check failed');
      return blob;
    } finally { clearTimeout(timeout); }
  }
  async function load() {
    try { return { blob: await verified(browser.runtime.getURL('prime.mp4')), where: 'extension' }; }
    catch { return { blob: await verified(URL), where: 'dolby.com' }; }
  }
  async function play() {
    if (!cached) cached = load().catch((e) => { cached = null; throw e; });
    const { blob, where } = await cached;
    const src = globalThis.URL.createObjectURL(blob);
    const audio = new Audio();
    audio.preload = 'auto';
    audio.volume = 0.001;
    audio.src = src;
    const timeout = setTimeout(() => { audio.pause(); audio.removeAttribute('src'); audio.load(); }, 10000);
    try {
      await audio.play();
      await new Promise((resolve) => setTimeout(resolve, 3000));
      return where;
    } finally {
      clearTimeout(timeout);
      audio.pause(); audio.removeAttribute('src'); audio.load();
      globalThis.URL.revokeObjectURL(src);
    }
  }
  return Object.freeze({ play });
})();
