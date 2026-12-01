// Forward bounded diagnostics only to an authenticated receiver on this Mac.
importScripts('safety.js');
const SINK = 'http://127.0.0.1:47123/log';
let queue = [];
let timer = null;
let flushing = false;
const allowLog = AtmosSafety.limiter(32);

async function flush() {
  timer = null;
  const batch = queue;
  queue = [];
  if (!batch.length || flushing) return;
  flushing = true;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  try {
    const { debug, logToken } = await browser.storage.local.get({ debug: false, logToken: '' });
    if (!debug || typeof logToken !== 'string' || !/^[a-f0-9]{64}$/.test(logToken)) return;
    await fetch(SINK, { method: 'POST', credentials: 'omit', redirect: 'error', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', 'X-Atmosphere-Token': logToken }, body: JSON.stringify(batch) });
  } catch (e) { /* receiver stopped, unpaired, or unavailable: drop logs */ }
  finally { clearTimeout(timeout); flushing = false; }
}

browser.runtime.onMessage.addListener((m, sender) => {
  if (sender.id !== browser.runtime.id || !sender.tab || !m || !m.atmosLog || !allowLog()) return;
  const url = sender.url || '';
  const site = /^https:\/\/www\.netflix\.com\//.test(url) ? 'netflix'
    : /^https:\/\/([a-z0-9-]+\.)*disneyplus\.com\//.test(url) ? 'disney'
    : /^https:\/\/www\.youtube\.com\//.test(url) ? 'youtube' : null;
  // Eight entries fit below 128 KiB even with UTF-8/JSON escaping.
  if (!site || queue.length >= 8) return;
  queue.push({ t: Date.now(), site, kind: AtmosSafety.text(m.atmosLog.kind, 32),
    msg: AtmosSafety.text(m.atmosLog.msg, 256), text: AtmosSafety.logData(m.atmosLog.text) });
  if (!timer) timer = setTimeout(flush, 400);
});
