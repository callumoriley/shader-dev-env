// Procedurally generated textures: block atlas (+ normal / specular atlases), sun, moon,
// clouds, noise and the 16x16 lightmap. Nothing here is copied from Minecraft; it is all
// drawn with code so the sandbox has no asset licensing questions.
'use strict';

const TILE = 16, ATLAS_TILES = 16, ATLAS_SIZE = TILE * ATLAS_TILES;

function hash32(x, y, s) {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const clamp255 = v => Math.max(0, Math.min(255, Math.round(v)));

// Each tile: function (x, y, rnd(dx,dy)) -> [r,g,b,a] in 0..255
const TILE_DEFS = [
  ['stone', (x, y, r) => { const v = 118 + r() * 30 - (r(1) > 0.85 ? 22 : 0); return [v, v, v, 255]; }],
  ['dirt', (x, y, r) => { const v = r(); return [134 * (0.8 + v * 0.3), 96 * (0.8 + v * 0.3), 67 * (0.8 + v * 0.3), 255]; }],
  ['grass_block_top', (x, y, r) => { const v = 150 + r() * 70; return [v, v, v, 255]; }], // greyscale, tinted by vertex colour
  ['grass_block_side', (x, y, r) => {
    const edge = 3 + Math.floor(hash32(x, 0, 77) * 3);
    if (y < edge) { const v = r(); return [95 + v * 30, 150 + v * 40, 60 + v * 20, 255]; }
    const v = r(); return [134 * (0.8 + v * 0.3), 96 * (0.8 + v * 0.3), 67 * (0.8 + v * 0.3), 255];
  }],
  ['cobblestone', (x, y, r) => {
    const cx = Math.floor((x + (Math.floor(y / 5) % 2) * 3) / 6), cy = Math.floor(y / 5);
    const border = (x + (Math.floor(y / 5) % 2) * 3) % 6 === 0 || y % 5 === 0;
    const v = border ? 70 + r() * 15 : 115 + hash32(cx, cy, 5) * 40 + r() * 15; return [v, v, v, 255];
  }],
  ['oak_planks', (x, y, r) => {
    const seam = y % 4 === 3, v = (seam ? 0.7 : 1) * (0.9 + r() * 0.12 + (hash32(Math.floor(x / 8), Math.floor(y / 4), 9) - 0.5) * 0.1);
    return [168 * v, 135 * v, 84 * v, 255];
  }],
  ['sand', (x, y, r) => { const v = 0.93 + r() * 0.1; return [219 * v, 207 * v, 163 * v, 255]; }],
  ['gravel', (x, y, r) => { const v = 95 + hash32(x >> 1, y >> 1, 3) * 70 + r() * 10; return [v + 4, v, v - 4, 255]; }],
  ['oak_log', (x, y, r) => { const v = (x % 4 === 0 ? 0.75 : 1) * (0.85 + r() * 0.2); return [109 * v, 85 * v, 50 * v, 255]; }],
  ['oak_log_top', (x, y, r) => {
    const d = Math.hypot(x - 7.5, y - 7.5); if (d > 7) return [109, 85, 50, 255];
    const ring = Math.floor(d) % 2 ? 0.85 : 1; return [176 * ring, 143 * ring, 88 * ring, 255];
  }],
  ['oak_leaves', (x, y, r) => { if (r(2) < 0.22) return [0, 0, 0, 0]; const v = 110 + r() * 90; return [v, v, v, 255]; }],
  ['glass', (x, y, r) => {
    if (x === 0 || y === 0 || x === 15 || y === 15) return [220, 235, 240, 255];
    if ((x === y || x === y + 1) && x > 3 && x < 11) return [255, 255, 255, 200];
    return [0, 0, 0, 0];
  }],
  ['short_grass', (x, y, r) => {
    const blade = hash32(x, 0, 11), h = 4 + blade * 11;
    if (15 - y > h || (x % 2 === 1 && hash32(x, 1, 12) > 0.4)) return [0, 0, 0, 0];
    const v = 140 + r() * 80; return [v, v, v, 255];
  }],
  ['dandelion', (x, y) => {
    if (x === 7 && y > 7) return [60, 130, 40, 255];
    if (Math.hypot(x - 7, y - 6) < 2.6) return [250, 215, 40, 255];
    return [0, 0, 0, 0];
  }],
  ['poppy', (x, y) => {
    if (x === 7 && y > 7) return [60, 130, 40, 255];
    if (Math.hypot(x - 7, y - 5) < 3.1) return Math.hypot(x - 7, y - 5) < 1 ? [40, 20, 20, 255] : [220, 30, 30, 255];
    return [0, 0, 0, 0];
  }],
  ['glowstone', (x, y, r) => { const v = r(); return v > 0.5 ? [255, 230, 150, 255] : [200 + v * 60, 150 + v * 50, 80, 255]; }],
  ['water', (x, y, r) => { const v = 170 + Math.sin((x + y * 0.6) * 0.9) * 20 + r() * 20; return [v, v, v, 180]; }],
  ['red_stained_glass', (x, y) => (x === 0 || y === 0 || x === 15 || y === 15) ? [150, 40, 40, 230] : [190, 50, 50, 120]],
  ['blue_stained_glass', (x, y) => (x === 0 || y === 0 || x === 15 || y === 15) ? [40, 60, 150, 230] : [50, 80, 200, 120]],
];
const TILE_INDEX = {};
TILE_DEFS.forEach(([n], i) => TILE_INDEX[n] = i);

function tileUV(name) {
  const i = TILE_INDEX[name], tx = i % ATLAS_TILES, ty = Math.floor(i / ATLAS_TILES);
  return [tx / ATLAS_TILES, ty / ATLAS_TILES, (tx + 1) / ATLAS_TILES, (ty + 1) / ATLAS_TILES];
}

function buildAtlases() {
  const color = new Uint8Array(ATLAS_SIZE * ATLAS_SIZE * 4);
  const normal = new Uint8Array(ATLAS_SIZE * ATLAS_SIZE * 4);
  const spec = new Uint8Array(ATLAS_SIZE * ATLAS_SIZE * 4);
  TILE_DEFS.forEach(([name, fn], i) => {
    const ox = (i % ATLAS_TILES) * TILE, oy = Math.floor(i / ATLAS_TILES) * TILE;
    const height = new Float32Array(TILE * TILE);
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const r = (k = 0) => hash32(x + k * 31, y + k * 17, i * 101 + 7);
      const c = fn(x, y, r), o = ((oy + y) * ATLAS_SIZE + ox + x) * 4;
      for (let k = 0; k < 4; k++) color[o + k] = clamp255(c[k]);
      height[y * TILE + x] = (c[0] + c[1] + c[2]) / 765;
    }
    // normal map from luminance (wrapping inside the tile), LabPBR-ish specular
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const h = (a, b) => height[((b + TILE) % TILE) * TILE + (a + TILE) % TILE];
      let nx = (h(x - 1, y) - h(x + 1, y)) * 2, ny = (h(x, y - 1) - h(x, y + 1)) * 2, nz = 1;
      const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
      const o = ((oy + y) * ATLAS_SIZE + ox + x) * 4;
      normal[o] = clamp255((nx * 0.5 + 0.5) * 255); normal[o + 1] = clamp255((ny * 0.5 + 0.5) * 255);
      normal[o + 2] = clamp255((nz * 0.5 + 0.5) * 255); normal[o + 3] = 255;
      const smooth = /water|glass/.test(name) ? 230 : 20;
      spec[o] = smooth; spec[o + 1] = /water|glass/.test(name) ? 5 : 3; spec[o + 2] = 0;
      spec[o + 3] = name === 'glowstone' ? 200 : 255; // LabPBR: 255 = no emission
    }
  });
  return { color, normal, spec };
}

function buildSun() {
  const s = 32, d = new Uint8Array(s * s * 4);
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    const o = (y * s + x) * 4, cx = Math.abs(x - 15.5), cy = Math.abs(y - 15.5), m = Math.max(cx, cy);
    const v = m < 8 ? 1 : Math.max(0, 1 - (m - 8) / 8) * 0.5;
    d[o] = 255 * v; d[o + 1] = 245 * v; d[o + 2] = 200 * v; d[o + 3] = 255;
  }
  return { w: s, h: s, d };
}
function buildMoon() {
  const s = 32, d = new Uint8Array(s * s * 4);
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    const o = (y * s + x) * 4, inside = Math.abs(x - 15.5) < 7 && Math.abs(y - 15.5) < 7;
    const crater = hash32(x >> 1, y >> 1, 42) > 0.75 ? 0.75 : 1;
    const v = inside ? 220 * crater : 0;
    d[o] = v; d[o + 1] = v; d[o + 2] = v + (inside ? 10 : 0); d[o + 3] = 255;
  }
  return { w: s, h: s, d };
}
function buildClouds() {
  const s = 256, d = new Uint8Array(s * s * 4);
  const vn = (x, y, f, seed) => { // value noise, tiling
    const xi = Math.floor(x / f), yi = Math.floor(y / f), xf = x / f - xi, yf = y / f - yi, n = s / f;
    const g = (a, b) => hash32(((a % n) + n) % n, ((b % n) + n) % n, seed);
    const sx = xf * xf * (3 - 2 * xf), sy = yf * yf * (3 - 2 * yf);
    return (g(xi, yi) * (1 - sx) + g(xi + 1, yi) * sx) * (1 - sy) + (g(xi, yi + 1) * (1 - sx) + g(xi + 1, yi + 1) * sx) * sy;
  };
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    const v = vn(x, y, 32, 1) * 0.6 + vn(x, y, 8, 2) * 0.4, o = (y * s + x) * 4;
    d[o] = d[o + 1] = d[o + 2] = 255; d[o + 3] = v > 0.55 ? 255 : 0;
  }
  return { w: s, h: s, d };
}
function buildNoise(size) {
  const d = new Uint8Array(size * size * 4);
  for (let i = 0; i < d.length; i++) d[i] = Math.floor(hash32(i, i >> 7, 99) * 256);
  return { w: size, h: size, d };
}

// Lightmap: u = block light (0..15), v = sky light (0..15). Roughly vanilla's look.
function computeLightmap(dayFactor, nightVision) {
  const d = new Uint8Array(16 * 16 * 4);
  const curve = l => { const f = l / 15; return f / (4 - 3 * f); };
  for (let sky = 0; sky < 16; sky++) for (let blk = 0; blk < 16; blk++) {
    const skyB = curve(sky) * (dayFactor * 0.95 + 0.05);
    const blkB = curve(blk) * 1.5;
    let r = skyB * (dayFactor * 0.65 + 0.35) + blkB;
    let g = skyB * (dayFactor * 0.65 + 0.35) + blkB * ((blkB * 0.6 + 0.4) * 0.6 + 0.4);
    let b = skyB + blkB * (blkB * blkB * 0.6 + 0.4);
    [r, g, b] = [r, g, b].map(c => {
      c = c * 0.96 + 0.03; c = Math.min(1, Math.max(0, c));
      if (nightVision) c = Math.max(c, 0.75);
      const inv = 1 - c; return Math.min(1, c * 0.5 + (1 - inv * inv * inv * inv) * 0.5); // gamma 0.5
    });
    const o = (sky * 16 + blk) * 4;
    d[o] = r * 255; d[o + 1] = g * 255; d[o + 2] = b * 255; d[o + 3] = 255;
  }
  return d;
}
