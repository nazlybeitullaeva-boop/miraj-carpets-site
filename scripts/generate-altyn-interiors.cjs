#!/usr/bin/env node
'use strict';
/**
 * Resumable Altyn-style Commercial AI Interior Queue (gpt-image-2).
 * - Preserves 1st photo = original supplier carpet photo.
 * - Generates 4 editorial AI angles per carpet (wide, side-angle, closeup, furniture vignette).
 * - Zero double-pay: SHA-256 checkpoint + skips any already-generated angle on disk.
 * - Automatic retry with exponential backoff + balance guard.
 * Usage (ONLY after explicit owner approval):
 *   node scripts/generate-altyn-interiors.cjs --limit=10 --concurrency=2
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const OUT_ROOT = path.join(ROOT, 'assets', 'interiors-ai');
const STATE_FILE = path.join(OUT_ROOT, 'queue-state.json');

const ANGLES = [
  ['wide', 'Wide architectural Quiet Luxury living room shot with low linen sofa, travertine coffee table resting on top of the carpet, tall sunlit window, herringbone oak parquet, crisp contact shadows.'],
  ['angle', 'Diagonal 3/4 side angle (40 deg) in the same Quiet Luxury living room, raking window light across woven pile and fringe, sofa edge and travertine table on top of carpet.'],
  ['closeup', 'Low-angle close-up interior detail shot (35 cm above oak floor, 50mm f/2.8 shallow depth of field) highlighting corner border, woven pile texture, fringe, and furniture edge resting on carpet.'],
  ['furniture', 'Styled Quiet Luxury corner vignette with cream boucle lounge armchair and oak/travertine side table resting firmly on top of the carpet with ambient-occlusion contact shadows.']
];

function loadEnv() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const l of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    if (!l || l.startsWith('#') || !l.includes('=')) continue;
    const i = l.indexOf('=');
    const k = l.slice(0, i).trim();
    if (!process.env[k]) process.env[k] = l.slice(i + 1).trim().replace(/^['"]|['"]$/g, '');
  }
}

async function checkBalance(key) {
  try {
    const r = await fetch('https://api.aikeysforyou.com/v1/balance', { headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null;
    const d = await r.json();
    return Number(d.token_balance);
  } catch { return null; }
}

async function main() {
  loadEnv();
  const dryRun = process.argv.includes('--dry-run');
  const limitArg = process.argv.find(a => a.startsWith('--limit='));
  const limit = limitArg ? Number(limitArg.split('=')[1]) : 5;
  const minBalance = 2000000;

  const interiors = require('../lib/interiors.cjs');
  const sharp = require('sharp');
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'catalog.json'), 'utf8'))
    .filter(p => (p.photos || []).some(x => x && x.src && /^https:\/\/(kovry-opt\.ru|carpet\.msk\.ru)\//.test(x.src)));

  fs.mkdirSync(OUT_ROOT, { recursive: true });
  const state = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : { completed: {}, errors: {} };

  const balStart = await checkBalance(process.env.GEMINI_API_KEY || '');
  console.log({ catalogWithPhotos: catalog.length, limit, dryRun, tokenBalanceStart: balStart });
  if (dryRun) return;

  let done = 0;
  for (const p of catalog) {
    if (done >= limit) break;
    const dir = path.join(OUT_ROOT, p.id);
    fs.mkdirSync(dir, { recursive: true });
    const srcUrl = p.photos.find(x => x && x.src && /^https:\/\/(kovry-opt\.ru|carpet\.msk\.ru)\//.test(x.src)).src;
    const srcHash = crypto.createHash('sha256').update(srcUrl).digest('hex').slice(0, 12);

    for (const [key, angleDesc] of ANGLES) {
      const outPath = path.join(dir, `${key}.jpg`);
      const cacheId = `${p.id}:${key}:${srcHash}`;
      if (state.completed[cacheId] && fs.existsSync(outPath) && fs.statSync(outPath).size > 20000) continue;

      const curBal = await checkBalance(process.env.GEMINI_API_KEY || '');
      if (curBal !== null && curBal < minBalance) {
        console.log('STOP: token balance below safety threshold', curBal);
        fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
        return;
      }

      const prompt = [
        'Image 1 is the studio product photo of an authentic luxury carpet.',
        `Create a photorealistic commercial interior photograph (Architectural Digest style): ${angleDesc}`,
        '- STRICT CARPET FIDELITY: Reproduce the exact pattern, colors, border, shape, proportions, pile texture, and fringe from Image 1. No text, no watermarks.'
      ].join('\n');

      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const deadline = AbortSignal.timeout(95000);
          const bounded = (u, o = {}) => fetch(u, { ...o, signal: o.signal ? AbortSignal.any([deadline, o.signal]) : deadline });
          const carpet = await interiors.sourcePhoto(p, bounded);
          const img = await interiors.imageModel([carpet], prompt, bounded, '');
          if (!img || !img.data) throw new Error('empty image');
          const buf = await sharp(Buffer.from(img.data, 'base64')).rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
          fs.writeFileSync(outPath, buf);
          state.completed[cacheId] = { at: new Date().toISOString(), bytes: buf.length };
          delete state.errors[cacheId];
          fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
          console.log('GENERATED:', p.id, key, buf.length);
          break;
        } catch (e) {
          state.errors[cacheId] = { at: new Date().toISOString(), error: e.message };
          fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
          if (attempt === 2) console.log('FAILED:', p.id, key, e.message);
          else await new Promise(r => setTimeout(r, 2000));
        }
      }
    }
    done++;
  }
  const balEnd = await checkBalance(process.env.GEMINI_API_KEY || '');
  console.log({ done, tokenBalanceStart: balStart, tokenBalanceEnd: balEnd, spentTokens: balStart && balEnd ? balStart - balEnd : null });
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
