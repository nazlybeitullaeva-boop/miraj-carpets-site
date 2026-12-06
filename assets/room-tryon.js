/* Kilim Virtual Carpet Try-On v2 — Local CV floor detection with strict geometry validation,
   guaranteed in-bounds placement, true projective homography, natural contact shadows,
   1-finger drag + 2-finger pinch/rotate, Before/After split, manual 4-corner floor editor.
   Zero external APIs. */
(function (root) {
  'use strict';

  function solve8(A, b) {
    const n = 8, M = A.map((r, i) => [...r, b[i]]);
    for (let i = 0; i < n; i++) {
      let maxR = i;
      for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[maxR][i])) maxR = r;
      [M[i], M[maxR]] = [M[maxR], M[i]];
      const div = M[i][i] || 1e-12;
      for (let c = i; c <= n; c++) M[i][c] /= div;
      for (let r = 0; r < n; r++) {
        if (r === i) continue;
        const f = M[r][i];
        for (let c = i; c <= n; c++) M[r][c] -= f * M[i][c];
      }
    }
    return M.map(r => r[n]);
  }

  function homography(src, dst) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = src[i], [u, v] = dst[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    const h = solve8(A, b);
    return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  }

  function applyH(H, x, y) {
    const d = H[6] * x + H[7] * y + H[8] || 1e-9;
    return [(H[0] * x + H[1] * y + H[2]) / d, (H[3] * x + H[4] * y + H[5]) / d];
  }

  // ---- Local CV Floor Detection with Honest Confidence ----
  function detectFloor(roomCanvas) {
    const sw = 200, sh = Math.max(100, Math.round(roomCanvas.height * (200 / roomCanvas.width)));
    const tmp = document.createElement('canvas');
    tmp.width = sw; tmp.height = sh;
    const tctx = tmp.getContext('2d', { willReadFrequently: true });
    tctx.drawImage(roomCanvas, 0, 0, sw, sh);
    const data = tctx.getImageData(0, 0, sw, sh).data;

    const luma = new Float32Array(sw * sh);
    for (let i = 0; i < sw * sh; i++) {
      luma[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    }
    const edge = new Float32Array(sw * sh);
    for (let y = 1; y < sh - 1; y++) {
      for (let x = 1; x < sw - 1; x++) {
        const i = y * sw + x;
        const gx = -luma[i - sw - 1] + luma[i - sw + 1] - 2 * luma[i - 1] + 2 * luma[i + 1] - luma[i + sw - 1] + luma[i + sw + 1];
        const gy = -luma[i - sw - 1] - 2 * luma[i - sw] - luma[i - sw + 1] + luma[i + sw - 1] + 2 * luma[i + sw] + luma[i + sw + 1];
        edge[i] = Math.hypot(gx, gy);
      }
    }

    // Sample floor seeds in lower-center region
    const rS = [], gS = [], bS = [];
    const y0 = Math.floor(sh * 0.72), y1 = Math.floor(sh * 0.94);
    const x0 = Math.floor(sw * 0.24), x1 = Math.floor(sw * 0.76);
    for (let y = y0; y < y1; y += 2) {
      for (let x = x0; x < x1; x += 2) {
        const i = y * sw + x;
        if (edge[i] < 52) {
          rS.push(data[i * 4]); gS.push(data[i * 4 + 1]); bS.push(data[i * 4 + 2]);
        }
      }
    }
    const med = arr => { if (!arr.length) return 170; const s = arr.slice().sort((a, b) => a - b); return s[s.length >> 1]; };
    const fr = med(rS), fg = med(gS), fb = med(bS);

    const mask = new Uint8Array(sw * sh);
    const q = new Int32Array(sw * sh);
    let head = 0, tail = 0;
    const minY = Math.floor(sh * 0.42);
    for (let y = y0; y < y1; y += 2) {
      for (let x = x0; x < x1; x += 3) {
        const i = y * sw + x;
        const dr = Math.abs(data[i * 4] - fr), dg = Math.abs(data[i * 4 + 1] - fg), db = Math.abs(data[i * 4 + 2] - fb);
        if (!mask[i] && edge[i] < 58 && Math.max(dr, dg, db) < 52) {
          mask[i] = 1; q[tail++] = i;
        }
      }
    }
    while (head < tail) {
      const idx = q[head++];
      const cx = idx % sw, cy = (idx / sw) | 0;
      const pr = data[idx * 4], pg = data[idx * 4 + 1], pb = data[idx * 4 + 2];
      const nbrs = [idx - 1, idx + 1, idx - sw, idx + sw];
      for (let k = 0; k < 4; k++) {
        const ni = nbrs[k];
        const nx = ni % sw, ny = (ni / sw) | 0;
        if (nx <= 0 || nx >= sw - 1 || ny < minY || ny >= sh - 1 || mask[ni]) continue;
        if (Math.abs(nx - cx) + Math.abs(ny - cy) !== 1) continue;
        if (edge[ni] > 76) continue;
        const dr = Math.abs(data[ni * 4] - fr), dg = Math.abs(data[ni * 4 + 1] - fg), db = Math.abs(data[ni * 4 + 2] - fb);
        const ldr = Math.abs(data[ni * 4] - pr), ldg = Math.abs(data[ni * 4 + 1] - pg), ldb = Math.abs(data[ni * 4 + 2] - pb);
        if (Math.max(dr, dg, db) < 68 && Math.max(ldr, ldg, ldb) < 30) {
          mask[ni] = 1; q[tail++] = ni;
        }
      }
    }

    // Morphological close + horizontal span fill (no sunlit parquet holes)
    const clean = new Uint8Array(sw * sh);
    for (let y = minY; y < sh - 1; y++) {
      let lx = -1, rx = -1, cnt = 0;
      for (let x = 1; x < sw - 1; x++) if (mask[y * sw + x]) { if (lx < 0) lx = x; rx = x; cnt++; }
      if (cnt > sw * 0.16 && rx - lx > sw * 0.22) {
        for (let x = lx; x <= rx; x++) clean[y * sw + x] = 1;
      }
    }

    const rowSpan = y => {
      let l = sw, r = 0, c = 0;
      for (let x = 0; x < sw; x++) if (clean[y * sw + x]) { if (x < l) l = x; if (x > r) r = x; c++; }
      return { l, r, c };
    };

    const lowerArea = sw * (sh - minY);
    const detectedCount = clean.reduce((a, b) => a + b, 0);
    const coverage = detectedCount / Math.max(1, lowerArea);
    let reliable = false;
    let quad = [[0.24, 0.58], [0.76, 0.58], [0.90, 0.93], [0.10, 0.93]];

    if (coverage >= 0.28) {
      let topY = Math.floor(sh * 0.56), botY = Math.floor(sh * 0.93);
      for (let y = minY; y < Math.floor(sh * 0.74); y++) {
        if (rowSpan(y).c > sw * 0.30) { topY = Math.max(Math.floor(sh * 0.48), Math.min(Math.floor(sh * 0.68), y + 2)); break; }
      }
      for (let y = sh - 2; y > topY + Math.floor(sh * 0.16); y--) {
        if (rowSpan(y).c > sw * 0.38) { botY = Math.min(Math.floor(sh * 0.95), y); break; }
      }
      if (botY - topY >= sh * 0.18) {
        const ts = rowSpan(Math.min(sh - 2, topY + 3));
        const bs = rowSpan(Math.max(topY + 6, botY - 3));
        let tlX = Math.max(0.12, Math.min(0.36, (ts.c > sw * 0.24 ? ts.l / sw : 0.24) + 0.03));
        let trX = Math.min(0.88, Math.max(0.64, (ts.c > sw * 0.24 ? ts.r / sw : 0.76) - 0.03));
        let blX = Math.max(0.05, Math.min(tlX - 0.07, (bs.c > sw * 0.30 ? bs.l / sw : 0.10) + 0.02));
        let brX = Math.min(0.95, Math.max(trX + 0.07, (bs.c > sw * 0.30 ? bs.r / sw : 0.90) - 0.02));
        if (trX - tlX >= 0.32 && brX - blX >= 0.56) {
          quad = [[tlX, topY / sh], [trX, topY / sh], [brX, botY / sh], [blX, botY / sh]];
          reliable = coverage >= 0.36;
        }
      }
    }

    // Detect primary light side (left vs right window)
    let leftL = 0, rightL = 0;
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw >> 1; x++) leftL += luma[y * sw + x];
      for (let x = sw >> 1; x < sw; x++) rightL += luma[y * sw + x];
    }
    const lightDir = leftL > rightL * 1.04 ? 'left' : 'right';

    const mCanvas = document.createElement('canvas');
    mCanvas.width = sw; mCanvas.height = sh;
    const mctx = mCanvas.getContext('2d');
    const imgd = mctx.createImageData(sw, sh);
    for (let i = 0; i < sw * sh; i++) imgd.data[i * 4 + 3] = clean[i] ? 255 : 0;
    mctx.putImageData(imgd, 0, 0);

    return { quad, maskCanvas: mCanvas, confidence: Math.min(1, coverage), reliable, lightDir };
  }

  // ---- Fallback studio background removal (when cutout.webp is not yet available) ----
  function extractCarpetCanvas(img) {
    const maxS = 900;
    const k = Math.min(1, maxS / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
    const w = Math.max(16, Math.round((img.naturalWidth || img.width) * k));
    const h = Math.max(16, Math.round((img.naturalHeight || img.height) * k));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    let id;
    try { id = ctx.getImageData(0, 0, w, h); } catch { return c; }
    const d = id.data;
    const pix = (x, y) => { const i = (y * w + x) * 4; return [d[i], d[i + 1], d[i + 2]]; };
    const corners = [pix(2, 2), pix(w - 3, 2), pix(2, h - 3), pix(w - 3, h - 3)];
    const bg = [0, 1, 2].map(ch => corners.map(p => p[ch]).sort((a, b) => a - b)[1]);
    const spread = Math.max(...corners.map(p => Math.max(Math.abs(p[0] - bg[0]), Math.abs(p[1] - bg[1]), Math.abs(p[2] - bg[2]))));
    if (Math.min(...bg) > 228 && spread < 20) {
      const vis = new Uint8Array(w * h), q = new Int32Array(w * h);
      let hd = 0, tl = 0;
      const push = (x, y) => {
        const i = y * w + x;
        if (vis[i]) return;
        const o = i * 4;
        if (Math.max(Math.abs(d[o] - bg[0]), Math.abs(d[o + 1] - bg[1]), Math.abs(d[o + 2] - bg[2])) < 24) { vis[i] = 1; q[tl++] = i; }
      };
      for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
      for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
      while (hd < tl) {
        const i = q[hd++], cx = i % w, cy = (i / w) | 0;
        if (cx > 0) push(cx - 1, cy); if (cx < w - 1) push(cx + 1, cy);
        if (cy > 0) push(cx, cy - 1); if (cy < h - 1) push(cx, cy + 1);
      }
      let minX = w, minY = h, maxX = 0, maxY = 0, fg = 0;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (vis[i]) d[i * 4 + 3] = 0;
        else { fg++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
      }
      if (fg > w * h * 0.08) {
        ctx.putImageData(id, 0, 0);
        const out = document.createElement('canvas');
        out.width = maxX - minX + 1; out.height = maxY - minY + 1;
        out.getContext('2d').drawImage(c, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
        return out;
      }
    }
    return c;
  }

  // ---- Exact Subdivided Projective Texture Mapping ----
  function drawTexturedTriangle(ctx, img, sx0, sy0, sx1, sy1, sx2, sy2, dx0, dy0, dx1, dy1, dx2, dy2) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(dx0, dy0); ctx.lineTo(dx1, dy1); ctx.lineTo(dx2, dy2); ctx.closePath();
    ctx.clip();
    const det = (sx1 - sx0) * (sy2 - sy0) - (sx2 - sx0) * (sy1 - sy0);
    if (Math.abs(det) < 1e-6) { ctx.restore(); return; }
    const a = ((dx1 - dx0) * (sy2 - sy0) - (dx2 - dx0) * (sy1 - sy0)) / det;
    const c = ((dx2 - dx0) * (sx1 - sx0) - (dx1 - dx0) * (sx2 - sx0)) / det;
    const e = dx0 - a * sx0 - c * sy0;
    const b = ((dy1 - dy0) * (sy2 - sy0) - (dy2 - dy0) * (sy1 - sy0)) / det;
    const d = ((dy2 - dy0) * (sx1 - sx0) - (dy1 - dy0) * (sx2 - sx0)) / det;
    const f = dy0 - b * sx0 - d * sy0;
    ctx.transform(a, b, c, d, e, f);
    ctx.drawImage(img, 0, 0);
    ctx.restore();
  }

  function warpCarpetProjective(ctx, carpetCanvas, dstQuad, steps = 12) {
    const cw = carpetCanvas.width, ch = carpetCanvas.height;
    const H = homography([[0, 0], [1, 0], [1, 1], [0, 1]], dstQuad);
    const pts = [];
    for (let j = 0; j <= steps; j++) {
      const row = [], v = j / steps;
      for (let i = 0; i <= steps; i++) row.push(applyH(H, i / steps, v));
      pts.push(row);
    }
    for (let j = 0; j < steps; j++) {
      for (let i = 0; i < steps; i++) {
        const u0 = (i / steps) * cw, u1 = ((i + 1) / steps) * cw;
        const v0 = (j / steps) * ch, v1 = ((j + 1) / steps) * ch;
        const p00 = pts[j][i], p10 = pts[j][i + 1], p11 = pts[j + 1][i + 1], p01 = pts[j + 1][i];
        drawTexturedTriangle(ctx, carpetCanvas, u0, v0, u1, v0, u1, v1, p00[0], p00[1], p10[0], p10[1], p11[0], p11[1]);
        drawTexturedTriangle(ctx, carpetCanvas, u0, v0, u1, v1, u0, v1, p00[0], p00[1], p11[0], p11[1], p01[0], p01[1]);
      }
    }
  }

  function parseDims(label) {
    const m = String(label || '').replace(/,/g, '.').match(/(\d+(?:\.\d+)?)\s*[xх×*]\s*(\d+(?:\.\d+)?)/i);
    if (!m) return [2.0, 3.0];
    const a = Number(m[1]), b = Number(m[2]);
    return a > 0 && b > 0 ? [a, b] : [2.0, 3.0];
  }

  // ---- Main Interactive Controller ----
  function createTryOn(opts) {
    const st = {
      product: null,
      sizeIdx: 0,
      roomCanvas: null,
      carpetCanvas: null,
      floor: null,
      cx: 0.5, cy: 0.52,
      angle: 0,
      scale: 0.72,
      split: 100,
      editFloor: false,
      useOcclusion: false, // off by default so bright floor planks never erase carpet
      pointers: new Map(),
      dragMode: null,
      dragStart: null,
      pinchStart: null,
      activeCorner: -1
    };

    const $ = id => document.getElementById(id);
    const canvas = $('room-canvas');
    const ctx = canvas ? canvas.getContext('2d') : null;
    const warpCanvas = document.createElement('canvas');
    const compCanvas = document.createElement('canvas');

    function sizeScaleFromLabel(label) {
      const [a, b] = parseDims(label);
      const area = Math.min(14, Math.max(0.6, a * b));
      return Math.max(0.42, Math.min(0.84, 0.40 + Math.sqrt(area) * 0.115));
    }

    // Compute carpet's 4 corners on image AND guarantee it fits inside floor bounds when auto-fitted
    function carpetCornersOnImage(clampToFloor = false) {
      if (!st.roomCanvas || !st.carpetCanvas || !st.floor) return null;
      const rw = st.roomCanvas.width, rh = st.roomCanvas.height;
      const floorPx = st.floor.quad.map(([x, y]) => [x * rw, y * rh]);
      const H = homography([[0, 0], [1, 0], [1, 1], [0, 1]], floorPx);
      const sz = st.product && st.product.sizes[st.sizeIdx];
      const [da, db] = parseDims(sz && sz.label);
      const cw = st.carpetCanvas.width, ch = st.carpetCanvas.height;
      // Respect carpet's actual visual aspect ratio
      let aspect = Math.max(da, db) / Math.max(0.35, Math.min(da, db));
      if (!Number.isFinite(aspect) || aspect > 3.5) aspect = Math.max(cw, ch) / Math.max(1, Math.min(cw, ch));
      const rad = (st.angle * Math.PI) / 180;
      const cos = Math.cos(rad), sin = Math.sin(rad);

      const makeLocal = sc => {
        const hw = sc * 0.5;
        const hh = hw / Math.max(0.65, Math.min(2.2, aspect));
        return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([lx, ly]) => [
          st.cx + lx * cos - ly * sin,
          st.cy + lx * sin + ly * cos
        ]);
      };

      let sc = st.scale;
      let uv = makeLocal(sc);
      if (clampToFloor) {
        // Ensure all 4 corners stay cleanly inside [0.06..0.94] on the floor plane (never outside photo!)
        const minU = Math.min(...uv.map(p => p[0])), maxU = Math.max(...uv.map(p => p[0]));
        const minV = Math.min(...uv.map(p => p[1])), maxV = Math.max(...uv.map(p => p[1]));
        const spanU = maxU - minU, spanV = maxV - minV;
        if (spanU > 0.88 || spanV > 0.86) {
          const shrink = Math.min(0.88 / Math.max(0.01, spanU), 0.86 / Math.max(0.01, spanV));
          sc *= shrink;
          st.scale = sc;
          uv = makeLocal(sc);
        }
        const nMinU = Math.min(...uv.map(p => p[0])), nMaxU = Math.max(...uv.map(p => p[0]));
        const nMinV = Math.min(...uv.map(p => p[1])), nMaxV = Math.max(...uv.map(p => p[1]));
        if (nMinU < 0.05) st.cx += (0.05 - nMinU);
        if (nMaxU > 0.95) st.cx -= (nMaxU - 0.95);
        if (nMinV < 0.06) st.cy += (0.06 - nMinV);
        if (nMaxV > 0.94) st.cy -= (nMaxV - 0.94);
        uv = makeLocal(sc);
      }

      return uv.map(([u, v]) => applyH(H, u, v));
    }

    function render(forExport = false) {
      if (!canvas || !ctx || !st.roomCanvas) return;
      const rw = st.roomCanvas.width, rh = st.roomCanvas.height;
      if (canvas.width !== rw || canvas.height !== rh) { canvas.width = rw; canvas.height = rh; }
      ctx.clearRect(0, 0, rw, rh);
      ctx.drawImage(st.roomCanvas, 0, 0);

      if (st.carpetCanvas && st.floor) {
        const dstQuad = carpetCornersOnImage(false);
        if (dstQuad) {
          if (warpCanvas.width !== rw || warpCanvas.height !== rh) { warpCanvas.width = rw; warpCanvas.height = rh; }
          if (compCanvas.width !== rw || compCanvas.height !== rh) { compCanvas.width = rw; compCanvas.height = rh; }
          const wctx = warpCanvas.getContext('2d');
          const cctx = compCanvas.getContext('2d');
          wctx.clearRect(0, 0, rw, rh);
          cctx.clearRect(0, 0, rw, rh);

          // 1. Warp segmented carpet projectively
          warpCarpetProjective(wctx, st.carpetCanvas, dstQuad, forExport ? 16 : 10);

          // 2. Gentle directional daylight shading (never washes out colors)
          wctx.save();
          wctx.globalCompositeOperation = 'source-atop';
          const grad = wctx.createLinearGradient(0, 0, rw, 0);
          if (st.floor.lightDir === 'left') {
            grad.addColorStop(0, 'rgba(255,250,240,0.06)');
            grad.addColorStop(1, 'rgba(20,15,10,0.09)');
          } else {
            grad.addColorStop(0, 'rgba(20,15,10,0.09)');
            grad.addColorStop(1, 'rgba(255,250,240,0.06)');
          }
          wctx.fillStyle = grad;
          wctx.fillRect(0, 0, rw, rh);
          wctx.restore();

          // 3. Draw room + soft contact shadow + carpet
          cctx.drawImage(st.roomCanvas, 0, 0);
          cctx.save();
          cctx.shadowColor = 'rgba(18, 12, 8, 0.34)';
          cctx.shadowBlur = Math.max(6, Math.round(rw * 0.009));
          cctx.shadowOffsetX = st.floor.lightDir === 'left' ? 3 : -3;
          cctx.shadowOffsetY = Math.max(3, Math.round(rh * 0.005));
          cctx.drawImage(warpCanvas, 0, 0);
          cctx.restore();

          // 4. Optional foreground occlusion (opt-in)
          if (st.useOcclusion && st.floor.maskCanvas && st.floor.reliable && !st.editFloor) {
            const occ = document.createElement('canvas');
            occ.width = rw; occ.height = rh;
            const octx = occ.getContext('2d');
            octx.drawImage(st.roomCanvas, 0, 0);
            octx.globalCompositeOperation = 'destination-out';
            octx.filter = 'blur(4px)';
            octx.drawImage(st.floor.maskCanvas, 0, 0, rw, rh);
            cctx.drawImage(occ, 0, 0);
          }

          // 5. Before / After split curtain
          const splitX = forExport ? rw : Math.round((st.split / 100) * rw);
          if (splitX > 0) {
            ctx.save();
            ctx.beginPath(); ctx.rect(0, 0, splitX, rh); ctx.clip();
            ctx.drawImage(compCanvas, 0, 0);
            ctx.restore();
          }
          if (!forExport && st.split > 1 && st.split < 99) {
            ctx.save();
            ctx.strokeStyle = 'rgba(248, 236, 206, 0.96)';
            ctx.lineWidth = Math.max(2, rw * 0.003);
            ctx.beginPath(); ctx.moveTo(splitX, 0); ctx.lineTo(splitX, rh); ctx.stroke();
            ctx.restore();
          }
        }
      }

      // 6. Manual 4-corner floor handles
      if (!forExport && st.editFloor && st.floor) {
        const pts = st.floor.quad.map(([x, y]) => [x * rw, y * rh]);
        ctx.save();
        ctx.strokeStyle = '#DFC07A';
        ctx.lineWidth = Math.max(2, rw * 0.003);
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < 4; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.closePath(); ctx.stroke();
        ctx.setLineDash([]);
        const r = Math.max(14, rw * 0.02);
        pts.forEach(([px, py]) => {
          ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2);
          ctx.fillStyle = '#1C1614'; ctx.fill();
          ctx.lineWidth = 3; ctx.strokeStyle = '#E8CC88'; ctx.stroke();
        });
        ctx.restore();
      }
    }

    function updateUi(reclamp = false) {
      if (reclamp) carpetCornersOnImage(true);
      const hasRoom = !!st.roomCanvas;
      const ready = hasRoom && !!st.carpetCanvas;
      $('room-placeholder')?.classList.toggle('hidden', hasRoom);
      canvas?.classList.toggle('hidden', !hasRoom);
      $('room-bar')?.classList.toggle('hidden', !ready);
      $('room-compare')?.classList.toggle('hidden', !ready);
      $('room-split-wrap')?.classList.toggle('hidden', !ready);
      $('room-actions')?.classList.toggle('hidden', !ready);
      $('room-advanced')?.classList.toggle('hidden', !ready);
      const editBtn = $('room-edit-floor');
      if (editBtn) {
        editBtn.textContent = st.editFloor ? 'Готово (пол задан)' : 'Уточнить пол вручную';
        editBtn.classList.toggle('bg-obsidian-900', st.editFloor);
        editBtn.classList.toggle('text-gold-200', st.editFloor);
      }
      const angVal = $('room-angle-val'); if (angVal) angVal.textContent = Math.round(st.angle) + '°';
      const scVal = $('room-scale-val'); if (scVal) scVal.textContent = Math.round(st.scale * 100) + '%';
      const scEl = $('room-scale'); if (scEl) scEl.value = String(Math.round(st.scale * 100));
      const angEl = $('room-angle'); if (angEl) angEl.value = String(Math.round(st.angle));
      const priceEl = $('room-price-info');
      if (priceEl && st.product) {
        const sz = st.product.sizes[st.sizeIdx] || st.product.sizes[0];
        priceEl.textContent = sz && sz.retailPrice ? Number(sz.retailPrice).toLocaleString('ru-RU') + ' ₽' : '';
      }
      render(false);
    }

    async function loadCarpetImage(p) {
      const baseId = p.baseId || p.id;
      const loadImg = src => new Promise((ok, no) => {
        const im = new Image();
        im.crossOrigin = 'anonymous';
        im.onload = () => ok(im);
        im.onerror = () => no(new Error('load failed'));
        im.src = src;
      });
      try {
        const cut = await loadImg('/assets/interiors/' + encodeURIComponent(baseId) + '/cutout.webp');
        const c = document.createElement('canvas');
        c.width = cut.naturalWidth || cut.width; c.height = cut.naturalHeight || cut.height;
        c.getContext('2d').drawImage(cut, 0, 0);
        st.carpetCanvas = c;
        return;
      } catch {}
      const orig = (p.photos || []).find(ph => ph && ph.src && /^https:\/\/(kovry-opt\.ru|carpet\.msk\.ru)\//.test(ph.src))
        || (p.photos || []).find(ph => ph && ph.src && !ph.src.includes('photo-unavailable') && !ph.src.includes('/assets/interiors/'));
      if (!orig) throw new Error('У этого ковра нет исходного фото');
      const src = /^https:\/\/(kovry-opt\.ru|carpet\.msk\.ru)\//.test(orig.src)
        ? '/api/product?img=' + encodeURIComponent(orig.src) + '&w=1080'
        : orig.src;
      const img = await loadImg(src);
      st.carpetCanvas = extractCarpetCanvas(img);
    }

    async function loadRoomFile(file) {
      if (!file || !/^image\//.test(file.type || 'image/')) throw new Error('Выберите фото (JPEG, PNG, WebP)');
      if (file.size > 25 * 1024 * 1024) throw new Error('Файл больше 25 МБ');
      let bmp;
      try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
      catch {
        bmp = await new Promise((ok, no) => {
          const im = new Image();
          im.onload = () => ok(im);
          im.onerror = () => no(new Error('Не удалось открыть фото'));
          im.src = URL.createObjectURL(file);
        });
      }
      const maxSide = 1280;
      const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
      const rc = document.createElement('canvas');
      rc.width = Math.max(200, Math.round(bmp.width * k));
      rc.height = Math.max(150, Math.round(bmp.height * k));
      rc.getContext('2d').drawImage(bmp, 0, 0, rc.width, rc.height);
      st.roomCanvas = rc;
      st.floor = detectFloor(rc);
      st.cx = 0.5; st.cy = 0.52; st.angle = 0; st.split = 100; st.editFloor = false;
      const sz = st.product && st.product.sizes[st.sizeIdx];
      st.scale = sizeScaleFromLabel(sz && sz.label);
      if ($('room-split')) $('room-split').value = '100';
      const stEl = $('room-floor-status');
      if (stEl) {
        stEl.textContent = st.floor.reliable
          ? 'Пол определён автоматически · перетаскивайте ковёр пальцем или мышью'
          : 'Пол определён приблизительно · потяните ковёр или уточните границы пола в настройках';
      }
      updateUi(true);
    }

    // ---- 1-finger drag + 2-finger pinch/rotate on Canvas ----
    function pointerNorm(e) {
      const r = canvas.getBoundingClientRect();
      return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
    }
    if (canvas) {
      canvas.addEventListener('pointerdown', e => {
        if (!st.roomCanvas || !st.floor) return;
        canvas.setPointerCapture(e.pointerId);
        const pt = pointerNorm(e);
        st.pointers.set(e.pointerId, pt);
        if (st.pointers.size === 2 && !st.editFloor) {
          const [p1, p2] = [...st.pointers.values()];
          st.dragMode = 'pinch';
          st.pinchStart = {
            dist: Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) || 0.01,
            ang: Math.atan2(p2[1] - p1[1], p2[0] - p1[0]),
            scale: st.scale,
            angle: st.angle
          };
          return;
        }
        if (st.editFloor) {
          let best = -1, bestD = 0.11;
          st.floor.quad.forEach(([qx, qy], i) => { const d = Math.hypot(pt[0] - qx, pt[1] - qy); if (d < bestD) { bestD = d; best = i; } });
          if (best >= 0) { st.dragMode = 'corner'; st.activeCorner = best; return; }
        }
        st.dragMode = 'carpet';
        st.dragStart = { nx: pt[0], ny: pt[1], cx: st.cx, cy: st.cy };
      });
      canvas.addEventListener('pointermove', e => {
        if (!st.pointers.has(e.pointerId) || !st.floor) return;
        const pt = pointerNorm(e);
        st.pointers.set(e.pointerId, pt);
        if (st.dragMode === 'pinch' && st.pointers.size === 2 && st.pinchStart) {
          const [p1, p2] = [...st.pointers.values()];
          const dist = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
          const ang = Math.atan2(p2[1] - p1[1], p2[0] - p1[0]);
          st.scale = Math.max(0.28, Math.min(1.15, st.pinchStart.scale * (dist / st.pinchStart.dist)));
          st.angle = Math.max(-180, Math.min(180, st.pinchStart.angle + ((ang - st.pinchStart.ang) * 180) / Math.PI));
          updateUi(false);
          return;
        }
        if (st.dragMode === 'corner' && st.activeCorner >= 0) {
          st.floor.quad[st.activeCorner] = [Math.max(0.02, Math.min(0.98, pt[0])), Math.max(0.20, Math.min(0.98, pt[1]))];
          render(false);
        } else if (st.dragMode === 'carpet' && st.dragStart) {
          st.cx = Math.max(0.05, Math.min(0.95, st.dragStart.cx + (pt[0] - st.dragStart.nx) * 1.25));
          st.cy = Math.max(0.08, Math.min(0.92, st.dragStart.cy + (pt[1] - st.dragStart.ny) * 1.65));
          render(false);
        }
      });
      const endPtr = e => {
        st.pointers.delete(e.pointerId);
        if (st.pointers.size === 0) { st.dragMode = null; st.activeCorner = -1; st.dragStart = null; st.pinchStart = null; }
      };
      canvas.addEventListener('pointerup', endPtr);
      canvas.addEventListener('pointercancel', endPtr);
    }

    $('room-angle')?.addEventListener('input', e => { st.angle = Number(e.target.value) || 0; updateUi(false); });
    $('room-rot90')?.addEventListener('click', () => { st.angle = ((st.angle + 90 + 180) % 360) - 180; updateUi(true); });
    $('room-scale')?.addEventListener('input', e => { st.scale = Math.max(0.28, Math.min(1.15, Number(e.target.value) / 100)); updateUi(false); });
    $('room-split')?.addEventListener('input', e => { st.split = Number(e.target.value); render(false); });
    $('room-occlusion')?.addEventListener('change', e => { st.useOcclusion = !!e.target.checked; render(false); });
    $('room-edit-floor')?.addEventListener('click', () => { st.editFloor = !st.editFloor; updateUi(false); });
    $('room-reset')?.addEventListener('click', () => {
      if (!st.roomCanvas) return;
      st.floor = detectFloor(st.roomCanvas);
      st.cx = 0.5; st.cy = 0.52; st.angle = 0; st.split = 100; st.editFloor = false;
      const sz = st.product && st.product.sizes[st.sizeIdx];
      st.scale = sizeScaleFromLabel(sz && sz.label);
      if ($('room-split')) $('room-split').value = '100';
      updateUi(true);
    });
    document.querySelectorAll('[data-room-view]').forEach(b => b.addEventListener('click', () => {
      st.split = b.dataset.roomView === 'before' ? 0 : 100;
      if ($('room-split')) $('room-split').value = String(st.split);
      document.querySelectorAll('[data-room-view]').forEach(x => {
        const on = x.dataset.roomView === (st.split > 0 ? 'after' : 'before');
        x.className = 'px-3 py-1.5 ' + (on ? 'bg-obsidian-900 text-gold-200' : 'bg-white/90 text-ink-700');
      });
      render(false);
    }));
    $('room-download-btn')?.addEventListener('click', () => {
      if (!st.roomCanvas) return;
      render(true);
      const url = canvas.toDataURL('image/jpeg', 0.9);
      render(false);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'kilim-primerka-' + String((st.product && st.product.sku) || 'carpet').replace(/[^a-zA-Z0-9_-]/g, '') + '.jpg';
      a.click();
    });
    $('room-order-btn')?.addEventListener('click', () => {
      if (!st.product) return;
      opts.onOrder && opts.onOrder(st.product.id, st.sizeIdx);
    });
    let aiResultImg = null;
    async function runGeminiTryOn() {
      if (!st.roomCanvas || !st.product || !window.KILIM_AI_TRYON) return false;
      const err = $('room-error');
      const status = $('room-status');
      if (err) { err.textContent = ''; err.classList.add('hidden'); }
      if (status) { status.textContent = 'Нейросеть Gemini размещает ковёр в вашей комнате…'; status.classList.remove('hidden'); }
      try {
        const roomDataUrl = st.roomCanvas.toDataURL('image/jpeg', 0.85);
        const sz = st.product.sizes[st.sizeIdx] || st.product.sizes[0];
        const r = await fetch('/api/catalog', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Mirazh' },
          body: JSON.stringify({ action: 'roomPreview', productId: st.product.id, size: sz ? sz.label : '', image: roomDataUrl }),
          signal: AbortSignal.timeout(88000)
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.image) throw new Error(d.error || 'Не удалось сгенерировать примерку');
        const img = new Image();
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = d.image; });
        aiResultImg = img;
        st.aiActive = true;
        renderAiResult();
        if (status) status.textContent = 'Готово · AI-примерка Gemini (сравните «До / После»)';
        return true;
      } catch (e) {
        st.aiActive = false;
        aiResultImg = null;
        if (status) status.textContent = e.message || 'AI-примерка недоступна';
        return false;
      }
    }
    function renderAiResult() {
      if (!st.roomCanvas || !aiResultImg) return;
      canvas.width = st.roomCanvas.width;
      canvas.height = st.roomCanvas.height;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const sx = Math.round(canvas.width * (st.split / 100));
      ctx.drawImage(st.roomCanvas, 0, 0, canvas.width, canvas.height);
      if (sx > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, sx, canvas.height);
        ctx.clip();
        ctx.drawImage(aiResultImg, 0, 0, canvas.width, canvas.height);
        ctx.restore();
      }
      if (st.split > 2 && st.split < 98) {
        ctx.fillStyle = 'rgba(212,182,120,0.95)';
        ctx.fillRect(sx - 1, 0, 2, canvas.height);
      }
    }
    const _origRender = render;
    render = function (forExport) {
      if (st.aiActive && aiResultImg) {
        if (forExport) { const prev = st.split; st.split = 100; renderAiResult(); st.split = prev; return; }
        return renderAiResult();
      }
      return _origRender(forExport);
    };

    $('room-size')?.addEventListener('change', async e => {
      st.sizeIdx = Number(e.target.value) || 0;
      const sz = st.product && st.product.sizes[st.sizeIdx];
      st.scale = sizeScaleFromLabel(sz && sz.label);
      if (st.roomCanvas && window.KILIM_AI_TRYON) {
        if (await runGeminiTryOn()) return;
      }
      updateUi(true);
    });

    const handleFile = async file => {
      const err = $('room-error'); if (err) { err.textContent = ''; err.classList.add('hidden'); }
      aiResultImg = null; st.aiActive = false;
      try {
        await loadRoomFile(file);
        if (window.KILIM_AI_TRYON) await runGeminiTryOn();
      }
      catch (e) { if (err) { err.textContent = e.message || 'Не удалось открыть фото'; err.classList.remove('hidden'); } }
    };
    $('room-file')?.addEventListener('change', e => { handleFile(e.target.files[0]); e.target.value = ''; });
    $('room-camera')?.addEventListener('change', e => { handleFile(e.target.files[0]); e.target.value = ''; });
    const drop = $('room-drop');
    if (drop) {
      drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('border-gold-600'); });
      drop.addEventListener('dragleave', () => drop.classList.remove('border-gold-600'));
      drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('border-gold-600'); handleFile(e.dataTransfer.files[0]); });
    }

    return {
      async open(product, sizeIdx = 0) {
        st.product = product;
        st.sizeIdx = sizeIdx;
        st.carpetCanvas = null;
        st.editFloor = false;
        const err = $('room-error'); if (err) { err.textContent = ''; err.classList.add('hidden'); }
        if ($('room-product-name')) $('room-product-name').textContent = product.name;
        if ($('room-carpet-name')) $('room-carpet-name').textContent = product.name;
        const thumb = (product.photos || []).find(ph => ph && ph.src && !ph.src.includes('photo-unavailable') && !/интерьер/i.test(ph.label || ''));
        if ($('room-carpet-img')) $('room-carpet-img').src = thumb ? thumb.src : '';
        if ($('room-size')) $('room-size').innerHTML = product.sizes.map((s, i) => `<option value="${i}" ${i === sizeIdx ? 'selected' : ''}>${String(s.label).replace(/</g, '&lt;')}</option>`).join('');
        const sz = product.sizes[sizeIdx] || product.sizes[0];
        st.scale = sizeScaleFromLabel(sz && sz.label);
        $('room-modal')?.classList.remove('hidden');
        document.body.style.overflow = 'hidden';
        updateUi(false);
        try {
          await loadCarpetImage(product);
          updateUi(true);
        } catch (e) {
          if (err) { err.textContent = e.message; err.classList.remove('hidden'); }
        }
      },
      close() {
        $('room-modal')?.classList.add('hidden');
        if ($('product-modal')?.classList.contains('hidden')) document.body.style.overflow = '';
      }
    };
  }

  root.KilimRoomTryOn = { createTryOn, detectFloor, homography, applyH, parseDims };
})(typeof window !== 'undefined' ? window : globalThis);
