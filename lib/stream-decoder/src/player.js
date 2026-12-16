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
  if (!globalThis.MP4BoxGlobal) { await new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = opts.mp4boxUrl || new URL('./vendor/mp4box/mp4box.js', location.href).href; sc.onload = res; sc.onerror = rej; document.head.appendChild(sc); }); }
  const MP4Box = globalThis.MP4BoxGlobal;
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
  const { samples, codec } = await demuxByUrl(url, { log, mp4boxUrl: new URL(vendorBase + 'mp4box/mp4box.js', location.href).href });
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
  const { samples, codec } = await demuxByUrl(url, { log, mp4boxUrl: new URL(vendorBase + 'mp4box/mp4box.js', location.href).href });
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

// ---------- FLV demux (enhanced-RTMP FourCC or legacy AVC) ----------
// Returns Annex-B access units + param sets. Handles: AVC sequence header (packet type 0),
// Enhanced RTMP HEVC (FourCC 'hvc1', packet type 0 = seq hdr with hvcC, type 1 = frames).
export function demuxFlv(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  if (u8[0] !== 0x46 || u8[1] !== 0x4c || u8[2] !== 0x56) throw new Error('not FLV');
  let off = dv.getUint32(5); if (off < 13) off = 13; // first tag follows PreviousTagSize
  const samples = []; let codec = ''; let pre = [];
  const annex = (d) => { const r = new Uint8Array(d.length + 4); r.set([0, 0, 0, 1]); r.set(d, 4); return r; };
  while (off + 11 <= u8.length) {
    const tagType = u8[off];
    const tagLen = (u8[off + 1] << 16) | (u8[off + 2] << 8) | u8[off + 3];
    const body = u8.subarray(off + 11, off + 11 + tagLen);
    if (tagType === 9 && body.length > 5) {
      const frameType = body[0] >> 4, codecId = body[0] & 0x0f;
      let p = 1, isHevc = false, pktType = 1;
      if (codecId === 12) { // enhanced RTMP: FourCC follows
        const four = String.fromCharCode(body[1], body[2], body[3], body[4]);
        isHevc = four === 'hvc1';
        pktType = body[5]; p = 6;
        if (isHevc) codec = 'hev1';
      } else if (codecId === 7) { codec = 'avc1'; pktType = body[1]; }
      if (codecId === 7 || codecId === 12) {
        if (pktType === 0) { // sequence header
          if (isHevc) { // hvcC payload after 3-byte composition time
            const hvcC = body.subarray(p + 3);
            const pre2 = parseParamSetsFromHvcC(hvcC); pre = pre2; codec = 'hev1';
          } else {
            const avcC = body.subarray(isHevc ? p + 3 : 5);
            pre = parseParamSetsFromAvcC(avcC); codec = 'avc1';
          }
        } else { // media packet: 3-byte composition time + length-prefixed NALs
          const payload = body.subarray(isHevc ? p + 3 : 5);
          samples.push(toAnnexB(payload));
        }
      }
    }
    off += 11 + tagLen + 4;
  }
  if (pre.length && samples.length) {
    const tot = pre.reduce((a, c) => a + c.length, 0) + samples[0].length;
    const m = new Uint8Array(tot); let q = 0;
    for (const c of pre) { m.set(c, q); q += c.length; }
    m.set(samples[0], q); samples[0] = m;
  }
  return { samples, codec, isH264: codec.startsWith('avc1'), paramSets: pre.length };
}
function parseParamSetsFromHvcC(hvcC) {
  const dv = new DataView(hvcC.buffer, hvcC.byteOffset, hvcC.byteLength);
  const annex = (d) => { const r = new Uint8Array(d.length + 4); r.set([0, 0, 0, 1]); r.set(d, 4); return r; };
  const out = []; let off = 22; const numArr = dv.getUint8(off); off++;
  for (let a = 0; a < numArr; a++) { const n = dv.getUint16(off + 1); off += 3; for (let k = 0; k < n; k++) { const len = dv.getUint16(off); off += 2; out.push(annex(hvcC.subarray(off, off + len))); off += len; } }
  return out;
}
function parseParamSetsFromAvcC(avcC) {
  const dv = new DataView(avcC.buffer, avcC.byteOffset, avcC.byteLength);
  const annex = (d) => { const r = new Uint8Array(d.length + 4); r.set([0, 0, 0, 1]); r.set(d, 4); return r; };
  const out = []; let off = 5; const nsps = dv.getUint8(off) & 0x1f; off++;
  for (let k = 0; k < nsps; k++) { const len = dv.getUint16(off); off += 2; out.push(annex(avcC.subarray(off, off + len))); off += len; }
  const n = avcC[off]; off++;
  for (let k = 0; k < n; k++) { const len = dv.getUint16(off); off += 2; out.push(annex(avcC.subarray(off, off + len))); off += len; }
  return out;
}

// ---------- TS demux (extract PES video ES, Annex-B passthrough) ----------
export function demuxTs(buf) {
  const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  const byPid = new Map();
  for (let off = 0; off + 188 <= u8.length; off += 188) {
    if (u8[off] !== 0x47) throw new Error('not TS (sync loss at ' + off + ')');
    const pusi = (u8[off + 1] >> 6) & 1, pid = ((u8[off + 1] & 0x1f) << 8) | u8[off + 2];
    const afc = (u8[off + 3] >> 4) & 3;
    let p = off + 4;
    if (afc === 2 || afc === 3) { const afl = u8[p]; p += 1 + afl; }
    if (afc === 0 || afc === 1 || afc === 3) {
      if (!byPid.has(pid)) byPid.set(pid, []);
      if (pusi) byPid.get(pid).push(new Uint8Array());
      const arr = byPid.get(pid);
      if (arr.length) arr[arr.length - 1] = concatU8(arr[arr.length - 1], u8.subarray(p, off + 188));
    }
  }
  function sections(pid) { // returns section byte arrays (after pointer_field)
    const out = [];
    for (const chunk of (byPid.get(pid) || [])) { if (!chunk.length) continue; const ptr = chunk[0]; out.push(chunk.subarray(1 + ptr)); }
    return out;
  }
  const pmtPids = new Set();
  for (const sec of sections(0)) {
    const secLen = ((sec[1] & 0x0f) << 8) | sec[2];
    for (let q = 8; q < 3 + secLen - 4; q += 4) { const ppid = ((sec[q + 2] & 0x1f) << 8) | sec[q + 3]; if (ppid) pmtPids.add(ppid); }
  }
  const videoPids = new Map();
  for (const pid of pmtPids) for (const sec of sections(pid)) {
    const secLen = ((sec[1] & 0x0f) << 8) | sec[2];
    const pil = ((sec[10] & 0x0f) << 8) | sec[11];
    let q = 12 + pil;
    while (q < 3 + secLen - 4) {
      const st = sec[q], epid = ((sec[q + 1] & 0x1f) << 8) | sec[q + 2], esLen = ((sec[q + 3] & 0x0f) << 8) | sec[q + 4];
      if (st === 0x1b) videoPids.set(epid, 'avc1');
      else if (st === 0x24) videoPids.set(epid, 'hev1');
      q += 5 + esLen;
    }
  }
  if (!videoPids.size) throw new Error('TS: no video PID found');
  const samples = []; let codec = '';
  for (const [pid, chunks] of byPid.entries()) {
    if (!videoPids.has(pid)) continue;
    codec = videoPids.get(pid);
    for (const pesBytes of chunks) {
      if (pesBytes.length < 9 || !(pesBytes[0] === 0 && pesBytes[1] === 0 && pesBytes[2] === 1)) continue;
      samples.push(pesBytes.subarray(9 + pesBytes[8]));
    }
  }
  return { samples, codec, isH264: codec.startsWith('avc1'), paramSets: 0 };
}
function concatU8(a, b) { const r = new Uint8Array(a.length + b.length); r.set(a); r.set(b, a.length); return r; }

// ---------- Unified fetch-and-decode entry for file/stream URLs ----------
export async function demuxByUrl(url, opts = {}) {
  const log = opts.log || (() => {});
  if (url.includes('.flv')) { const buf = await (await fetch(url)).arrayBuffer(); const r = demuxFlv(new Uint8Array(buf)); log(`[flv] codec=${r.codec} samples=${r.samples.length}`); return r; }
  if (url.includes('.ts') || url.includes('/ts') || url.includes('mpegts')) { const buf = await (await fetch(url)).arrayBuffer(); const r = demuxTs(new Uint8Array(buf)); log(`[ts] codec=${r.codec} samples=${r.samples.length}`); return r; }
  return demuxMp4OrHls(url, opts);
}

// ---------- WebRTC (WHEP-style) pure software decode ----------
// Uses RTCPeerConnection directly (no ZLM-specific signalling assumed):
// onTrack gives RTP receivers; RTP depacketization for H.264/H.265 is done by the browser
// when frames are pulled via RTCRtpReceiver.getCapabilities? Browsers do not expose raw RTP.
// Therefore this path pulls decoded frames through a <video> + WebCodecs VideoFrameCallback
// is NOT software decode. True RTP-level software decode requires the ZLM WS-RTP / TS
// transcode entry (see rtsp section). For WHEP we implement: PC connect -> transceiver recvonly
// -> attach MediaStreamTrack to offscreen <video> -> if native decode unavailable, the caller
// should route via ZLM http-ts/ws-ts entry instead. This function reports negotiate result
// and falls back to TS demux of the same stream id when whepUrl is actually a TS/FLV URL.
export async function connectWebrtcSoftware({ whepUrl, tsFallbackUrl, video, canvas, log = console.log }) {
  // If whepUrl points to a .ts/.flv/.m3u8 resource, demux+decode it directly (pure software).
  if (/\.(ts|flv|m3u8|mp4)(\?|$)/.test(whepUrl) || whepUrl.includes('/ts') || whepUrl.includes('.flv')) {
    log('[webrtc] url is stream file, routing to demuxByUrl pure-software path');
    const { samples, codec, isH264 } = await demuxByUrl(whepUrl, { log });
    return { samples, codec, isH264, transport: 'demux' };
  }
  log('[webrtc] WHEP negotiate (recvonly) -> browser RTP receiver; raw RTP not exposed, attaching track for HW path');
  const pc = new RTCPeerConnection();
  pc.addTransceiver('video', { direction: 'recvonly' });
  pc.ontrack = (e) => { if (video) { video.srcObject = e.streams[0]; video.play().catch(() => {}); } };
  const offer = await pc.createOffer(); await pc.setLocalDescription(offer);
  await new Promise((r) => { if (pc.iceGatheringState === 'complete') r(); else pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && r()); });
  const res = await fetch(whepUrl, { method: 'POST', headers: { 'Content-Type': 'application/sdp' }, body: pc.localDescription.sdp });
  if (!res.ok) throw new Error('WHEP POST failed ' + res.status);
  const answer = await res.text();
  await pc.setRemoteDescription({ type: 'answer', sdp: answer });
  log('[webrtc] PC connected, track attached to <video> (native decode). For pure-software, use tsFallbackUrl via http-ts/ws-ts.');
  return { pc, transport: 'whep-native', tsFallbackUrl };
}

// ---------- RTSP / RTP entry ----------
// Browsers cannot speak RTSP. ZLM converts RTSP sources to browser-consumable TS/FLV/fMP4.
// This entry normalizes a ZLM-converted URL (http-ts / ws-ts / http-flv) and decodes purely in software.
// WS variants: fetch-arraybuffer is replaced by WebSocket binary drain when url starts with ws://.
export async function demuxWsStream(wsUrl, opts = {}) {
  const log = opts.log || (() => {});
  const ws = new WebSocket(wsUrl); ws.binaryType = 'arraybuffer';
  const chunks = [];
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  return await new Promise((resolve) => {
    ws.onmessage = (e) => { chunks.push(new Uint8Array(e.data)); log(`[ws] chunk ${chunks.length} ${e.data.byteLength}B`); if (chunks.length >= (opts.maxChunks || 40)) { ws.close(); const tot = chunks.reduce((a, c) => a + c.length, 0); const buf = new Uint8Array(tot); let p = 0; for (const c of chunks) { buf.set(c, p); p += c.length; } resolve(wsUrl.includes('flv') ? demuxFlv(buf) : wsUrl.includes('ts') ? demuxTs(buf) : (() => { throw new Error('ws: unknown stream kind'); })()); } };
    ws.onerror = () => { const tot = chunks.reduce((a, c) => a + c.length, 0); const buf = new Uint8Array(tot); let p = 0; for (const c of chunks) { buf.set(c, p); p += c.length; } resolve(wsUrl.includes('flv') ? demuxFlv(buf) : demuxTs(buf)); };
  });
}

// Decode already-demuxed Annex-B samples to canvas (used by WS/WebRTC paths).
export async function decodeSamplesToCanvas({ samples, codec, canvas, fps = 30, log = console.log, vendorBase = './vendor/' }) {
  const isH264 = (codec || '').startsWith('avc1');
  const ctx = canvas.getContext('2d');
  if (isH264) {
    const { createTinyH264Client } = await import(new URL(vendorBase + 'tinyh264/t264-client.js', location.href).href);
    const client = await createTinyH264Client(canvas);
    client.onFrame = (n, w, h) => { if (n % 30 === 0) log(`[sw264] frames=${n} ${w}x${h}`); };
    const t0 = performance.now();
    samples.forEach((au, idx) => setTimeout(() => client.feed(au.buffer), Math.max(0, (idx / fps) * 1000 - (performance.now() - t0))));
    return new Promise((res) => setTimeout(() => res({ shown: client.frames }), (samples.length / fps) * 1000 + 3000));
  }
  const { HEVCDecoder } = await import(new URL(vendorBase + 'hevcjs/decoder-entry.js', location.href).href);
  if (!globalThis.HEVCDecoderModule) { await new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = new URL(vendorBase + 'hevcjs/hevc-decode.js', location.href).href; sc.onload = res; sc.onerror = rej; document.head.appendChild(sc); }); }
  const decoder = await HEVCDecoder.create({ wasmBinaryUrl: new URL(vendorBase + 'hevcjs/hevc-decode.wasm', location.href).href });
  let i = 0, shown = 0; const t0 = performance.now();
  return new Promise((resolve) => {
    const tick = () => {
      if (i >= samples.length) { decoder.destroy(); resolve({ shown }); return; }
      decoder.feed(samples[i]); const fr = decoder.drain(); i++;
      if (fr.length) { const f = fr[fr.length - 1]; if (canvas.width !== f.width || canvas.height !== f.height) { canvas.width = f.width; canvas.height = f.height; } drawYUV420(ctx, f.y, f.cb, f.cr, f.width, f.height, f.chromaWidth, f.chromaHeight, f.bitDepth); shown++; if (shown % 30 === 0) log(`[sw265] shown=${shown}`); }
      setTimeout(tick, Math.max(0, (i / fps) * 1000 - (performance.now() - t0)));
    }; tick();
  });
}
