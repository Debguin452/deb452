const log = document.getElementById('log');
const reportBox = document.getElementById('reportBox');
const runBtn = document.getElementById('run');
const runAllBtn = document.getElementById('runAll');
const thumbsReportBox = document.getElementById('thumbsReportBox');
const thumbsCleanupBtn = document.getElementById('thumbsCleanup');
let stop = false;

function line(s) { log.textContent += s + '\n'; log.scrollTop = log.scrollHeight; }

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function gzipBytes(bytes) {
  const res = new Response(new Response(bytes).body.pipeThrough(new CompressionStream('gzip')));
  return new Uint8Array(await res.arrayBuffer());
}

async function chooseCompression(bytes) {
  const gz = await gzipBytes(bytes);
  return gz.byteLength < bytes.byteLength ? { compression: 'gzip', bytes: gz } : { compression: 'none', bytes };
}

const CHUNK_SIZE = 1_500_000;
function splitChunks(bytes) {
  const out = [];
  for (let o = 0; o < bytes.length; o += CHUNK_SIZE) out.push(bytes.subarray(o, Math.min(o + CHUNK_SIZE, bytes.length)));
  return out.length ? out : [new Uint8Array(0)];
}

async function encodeWebp(blob, quality, maxDim = null) {
  const bitmap = await createImageBitmap(blob);
  let { width, height } = bitmap;
  if (maxDim && Math.max(width, height) > maxDim) {
    const scale = maxDim / Math.max(width, height);
    width = Math.round(width * scale);
    height = Math.round(height * scale);
  }
  const canvas = ('OffscreenCanvas' in window) ? new OffscreenCanvas(width, height) : document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const webp = canvas.convertToBlob
    ? await canvas.convertToBlob({ type: 'image/webp', quality })
    : await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
  return { blob: webp, width, height };
}

async function api(path, opts) {
  const res = await fetch(path, { credentials: 'same-origin', ...opts });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`${path} -> ${res.status} ${body.error || ''}`);
  }
  return res.json();
}

async function refreshReport() {
  const r = await api('/api/admin/migrate/report');
  reportBox.innerHTML = `
    <span>Total images</span><b>${r.totalImages}</b>
    <span>Migrated (WebP)</span><b>${r.migratedImages}</b>
    <span>Legacy remaining</span><b>${r.legacyRowsRemaining}</b>
    <span>Current storage</span><b>${(r.currentStorageBytes / 1e6).toFixed(2)} MB</b>
    <span>Status</span><b>${r.complete ? 'complete' : 'in progress'}</b>`;
  return r;
}

async function migrateOne(item) {
  const res = await fetch(`/api/media/${item.id}`, { credentials: 'same-origin' });
  if (!res.ok) { line(`#${item.id}: could not download original (${res.status}) — skipped`); return false; }
  const original = await res.blob();

  let main, thumb;
  try {
    main = await encodeWebp(original, 0.75);
    thumb = await encodeWebp(original, 0.5, 640);
  } catch (ex) {
    line(`#${item.id}: could not decode/re-encode (${ex.message}) — left on legacy storage`);
    return false;
  }

  const mainBytes = new Uint8Array(await main.blob.arrayBuffer());
  const contentSha256 = await sha256Hex(mainBytes);
  const { compression, bytes } = await chooseCompression(mainBytes);
  const chunks = splitChunks(bytes);

  const hashes = [];
  for (let i = 0; i < chunks.length; i++) {
    const hash = await sha256Hex(chunks[i]);
    hashes.push(hash);
    await api('/api/admin/migrate/chunk', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-media-id': String(item.id), 'x-chunk-index': String(i), 'x-chunk-hash': hash },
      body: chunks[i],
    });
  }
  const manifestSha256 = await sha256Hex(new TextEncoder().encode(hashes.join(',')));

  await fetch('/api/upload/thumb', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'image/webp', 'x-media-id': String(item.id) },
    body: new Uint8Array(await thumb.blob.arrayBuffer()),
  }).catch(() => {});

  const applied = await api('/api/admin/migrate/apply', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      mediaId: item.id, contentSha256, manifestSha256, compression,
      width: main.width, height: main.height, trueOriginalSize: original.size,
    }),
  });
  line(`#${item.id}: ${original.size} -> ${bytes.byteLength} bytes (${applied.deduped ? 'deduplicated' : compression})`);
  return true;
}

async function runBatch() {
  const { items, done } = await api('/api/admin/migrate/pending');
  if (done) { line('No legacy images remain.'); return true; }
  for (const item of items) {
    if (stop) break;
    try { await migrateOne(item); } catch (ex) { line(`#${item.id}: FAILED — ${ex.message} (left on legacy storage, will retry)`); }
  }
  await refreshReport();
  return false;
}

runBtn.addEventListener('click', async () => {
  runBtn.disabled = true;
  try { await runBatch(); } catch (ex) { line('Error: ' + ex.message); }
  runBtn.disabled = false;
});

async function runUntilDone() {
  stop = false;
  runBtn.disabled = true; runAllBtn.textContent = 'Stop';
  runAllBtn.onclick = () => { stop = true; };
  try {
    let done = false;
    while (!done && !stop) done = await runBatch();
  } catch (ex) { line('Error: ' + ex.message); }
  runBtn.disabled = false; runAllBtn.textContent = 'Run until done';
  runAllBtn.onclick = runUntilDone;
}
runAllBtn.onclick = runUntilDone;

async function refreshThumbsReport() {
  const r = await api('/api/admin/migrate/thumbs-report');
  thumbsReportBox.innerHTML = `
    <span>Not worth it</span><b>${r.notWorthItCount}</b>
    <span>Would free</span><b>${(r.bytesToFree / 1e6).toFixed(2)} MB</b>`;
  thumbsCleanupBtn.disabled = r.notWorthItCount === 0;
  return r;
}

thumbsCleanupBtn.addEventListener('click', async () => {
  thumbsCleanupBtn.disabled = true;
  try {
    const r = await api('/api/admin/migrate/thumbs-cleanup', { method: 'POST' });
    line(`thumbnail cleanup: cleared ${r.cleared} posts, freed ${(r.bytesFreed / 1e6).toFixed(2)} MB`);
    await refreshThumbsReport();
  } catch (ex) {
    line('Error: ' + ex.message);
    thumbsCleanupBtn.disabled = false;
  }
});

refreshReport().catch((ex) => line('Could not load report (are you an admin? signed in?): ' + ex.message));
refreshThumbsReport().catch((ex) => line('Could not load thumbnail report: ' + ex.message));
