// stream-decoder: pure software decoding for H.265/H.264.
// Pipeline: demux (MP4Box) -> WASM decode to YUV -> Canvas. No transcoding, no encoder dependency.
// Supports: MP4 files and HLS fMP4 streams (init + media segments).
// Hardware decode stays in the caller (native <video>/MSE); this library is the fallback.

export function toAnnexB(s) {
  const dv = new DataView(s.buffer, s.byteOffset, s.byteLength);
  const parts = []; let off = 0;
  while (off + 4 <= s.length) { const len = dv.getUint32(off); off += 4; parts.push(new Uint8Array([0, 0, 0, 1]), s.subarray(off, off + len)); off += len; }
  const tot = parts.reduce((a, c) => a + c.length, 0);
  const r = new Uint8Array(tot); let p = 0;
  for (const c of parts) { r.set(c, p); p += c.length; }
  return r;
}

export function parseParamSets(raw) {
  const annex = (d) => { const r = new Uint8Array(d.length + 4); r.set([0, 0, 0, 1]); r.set(d, 4); return r; };
  const findBox = (sig) => {
    for (let i = 0; i + 4 < raw.length - 4; i++) {
      if (raw[i] === sig.charCodeAt(0) && raw[i + 1] === sig.charCodeAt(1) && raw[i + 2] === sig.charCodeAt(2) && raw[i + 3] === sig.charCodeAt(3)) {
        const size = new DataView(raw.buffer, raw.byteOffset).getUint32(i - 4);
        return raw.subarray(i + 4, i - 4 + size);
      }
    }
    return null;
  };
  const pre = [];
  const hvcC = findBox('hvcC');
  if (hvcC) {
    const dv = new DataView(hvcC.buffer, hvcC.byteOffset, hvcC.byteLength);
    let off = 22; const numArr = dv.getUint8(off); off++;
    for (let a = 0; a < numArr; a++) { dv.getUint8(off); const n = dv.getUint16(off + 1); off += 3; for (let k = 0; k < n; k++) { const len = dv.getUint16(off); off += 2; pre.push(annex(hvcC.subarray(off, off + len))); off += len; } }
    return pre;
  }
  const avcC = findBox('avcC');
  if (avcC) {
    const dv = new DataView(avcC.buffer, avcC.byteOffset, avcC.byteLength);
    let off = 5; const nsps = dv.getUint8(off) & 0x1f; off++;
    for (let k = 0; k < nsps; k++) { const len = dv.getUint16(off); off += 2; pre.push(annex(avcC.subarray(off, off + len))); off += len; }
    const n242 = avcC[off]; off++;
    for (let k = 0; k < n242; k++) { const len = dv.getUint16(off); off += 2; pre.push(annex(avcC.subarray(off, off + len))); off += len; }
  }
  return pre;
}

export function drawYUV420(ctx, y, cb, cr, w, h, cw, ch, bitDepth) {
  const img = ctx.createImageData(w, h), d = img.data, shift = bitDepth > 8 ? 2 : 0;
  for (let yy = 0; yy < h; yy++) {
    const cy = ch === h ? yy : yy >> 1; const yb = yy * w, cb0 = cy * cw;
    for (let x = 0; x < w; x++) {
      const Y = y[yb + x] >> shift;
      const cx = cw === w ? x : x >> 1; const ci = cb0 + cx;
      const Cb = (cb[ci] >> shift) - 128, Cr = (cr[ci] >> shift) - 128;
      const C = Y - 16;
      let R = (298 * C + 409 * Cr + 128) >> 8, G = (298 * C - 100 * Cb - 208 * Cr + 128) >> 8, B = (298 * C + 516 * Cb + 128) >> 8;
      const o = (yb + x) * 4;
      d[o] = R < 0 ? 0 : R > 255 ? 255 : R; d[o + 1] = G < 0 ? 0 : G > 255 ? 255 : G; d[o + 2] = B < 0 ? 0 : B > 255 ? 255 : B; d[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

// Demux an MP4 file or an HLS fMP4 playlist (init segment + media segments) into Annex-B access units.
// Returns { samples: Uint8Array[] (Annex-B), codec: string, isH264: boolean, fpsHint }
export async function demuxMp4OrHls(url, opts = {}) {
  const log = opts.log || (() => {});
  const MP4BoxMod = await import(opts.mp4boxUrl || new URL('./vendor/mp4box/mp4box.mjs', location.href).href);
  const MP4Box = MP4BoxMod.default || MP4BoxMod;
  const create = MP4Box.createFile || MP4Box.default?.createFile;
  const file = create();
  const samples = []; let track = null; const rawParts = [];
  file.onReady = (info) => { track = (info.videoTracks || [])[0]; log(`[demux] codec=${track?.codec}`); file.setExtractionOptions(track.id, null, { nbSamples: 10000 }); file.start(); };
  file.onSamples = (id, user, samps) => { for (const sm of samps) samples.push(new Uint8Array(sm.data)); };
  file.onError = (e) => log('[demux err]', String(e));
  async function feed(buf, off) { rawParts.push(new Uint8Array(buf)); const b = buf.slice(0); b.fileStart = off; file.appendBuffer(b); }
  let raw;
  if (url.includes('.m3u8')) {
    const text = await (await fetch(url)).text();
    log('[hls] playlist:\n' + text);
    const base = url.slice(0, url.lastIndexOf('/') + 1);
    let offset = 0;
    for (const line of text.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)) {
      if (line.startsWith('#')) {
        const m = line.match(/#EXT-X-MAP:URI="([^"]+)"/);
        if (m) { const b = await (await fetch(base + m[1])).arrayBuffer(); await feed(b, offset); offset += b.byteLength; log(`[hls] init ${m[1]} ${b.byteLength}B`); }
        continue;
      }
      const b = await (await fetch(base + line)).arrayBuffer(); await feed(b, offset); offset += b.byteLength; log(`[hls] seg ${line} ${b.byteLength}B`);
    }
    try { file.flush(); } catch (e) {}
    raw = new Uint8Array(offset); let p0 = 0; for (const part of rawParts) { raw.set(part, p0); p0 += part.length; }
  } else {
    const buf = await (await fetch(url)).arrayBuffer(); buf.fileStart = 0; file.appendBuffer(buf); file.flush();
    raw = new Uint8Array(buf);
  }
  const pre = parseParamSets(raw);
  const codec = track?.codec || '';
  const isH264 = codec.startsWith('avc1');
  let aus = samples.map(toAnnexB);
  if (pre.length && aus.length) {
    const tot = pre.reduce((a, c) => a + c.length, 0) + aus[0].length;
    const m = new Uint8Array(tot); let p = 0;
    for (const c of pre) { m.set(c, p); p += c.length; }
    m.set(aus[0], p); aus[0] = m;
  }
  return { samples: aus, codec, isH264, paramSets: pre.length };
}

export async function playSoftwareH265({ url, canvas, fps = 30, log = console.log, vendorBase = './vendor/' }) {
  const ctx = canvas.getContext('2d');
  const { HEVCDecoder } = await import(new URL(vendorBase + 'hevcjs/decoder-entry.js', location.href).href);
  await new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = vendorBase + 'hevcjs/hevc-decode.js'; sc.onload = res; sc.onerror = rej; document.head.appendChild(sc); });
  const decoder = await HEVCDecoder.create({ wasmBinaryUrl: new URL(vendorBase + 'hevcjs/hevc-decode.wasm', location.href).href });
  const { samples, codec } = await demuxMp4OrHls(url, { log, mp4boxUrl: new URL(vendorBase + 'mp4box/mp4box.mjs', location.href).href });
  log(`[sw265] codec=${codec} samples=${samples.length}`);
  let i = 0, shown = 0; const t0 = performance.now();
  return new Promise((resolve) => {
    const tick = () => {
      if (i >= samples.length) { log(`[sw265] EOF shown=${shown}`); decoder.destroy(); resolve({ shown }); return; }
      decoder.feed(samples[i]); const fr = decoder.drain(); i++;
      if (fr.length) {
        const f = fr[fr.length - 1];
        if (canvas.width !== f.width || canvas.height !== f.height) { canvas.width = f.width; canvas.height = f.height; }
        drawYUV420(ctx, f.y, f.cb, f.cr, f.width, f.height, f.chromaWidth, f.chromaHeight, f.bitDepth); shown++;
        if (shown % 30 === 0) log(`[sw265] shown=${shown} fed=${i}/${samples.length}`);
      }
      setTimeout(tick, Math.max(0, (i / fps) * 1000 - (performance.now() - t0)));
    };
    tick();
  });
}

export async function playSoftwareH264({ url, canvas, fps = 30, log = console.log, vendorBase = './vendor/' }) {
  const { createTinyH264Client } = await import(new URL(vendorBase + 'tinyh264/t264-client.js', location.href).href);
  const client = await createTinyH264Client(canvas);
  client.onFrame = (n, w, h) => { if (n % 30 === 0) log(`[sw264] frames=${n} ${w}x${h}`); };
  const { samples, codec } = await demuxMp4OrHls(url, { log, mp4boxUrl: new URL(vendorBase + 'mp4box/mp4box.mjs', location.href).href });
  log(`[sw264] codec=${codec} samples=${samples.length}`);
  const t0 = performance.now();
  samples.forEach((au, idx) => { setTimeout(() => client.feed(au.buffer), Math.max(0, (idx / fps) * 1000 - (performance.now() - t0))); });
  return new Promise((resolve) => setTimeout(() => resolve({ shown: client.frames }), (samples.length / fps) * 1000 + 3000));
}

// Unified entry: detect codec by demux probe is expensive; caller passes codec hint from ZLM stream info.
// Falls back to H.265 path for unknown.
export async function playSoftware({ url, canvas, codec = '', fps = 30, log = console.log, vendorBase = './vendor/' }) {
  const isH264 = codec.startsWith('avc1') || url.includes('264');
  return isH264
    ? playSoftwareH264({ url, canvas, fps, log, vendorBase })
    : playSoftwareH265({ url, canvas, fps, log, vendorBase });
}
