// The voxel world: block table, terrain generator, light propagation and chunk meshing.
// Vertex data is laid out like Minecraft/Iris expects so shaders see familiar attributes.
'use strict';

// ---------------------------------------------------------------- vertex format
// One interleaved layout for every mesh in the sandbox (terrain, sky, clouds, full-screen quad).
const VFMT = {
  stride: 52,
  // name: [byteOffset, components, glType, normalized, integer?]
  attrs: {
    pos: [0, 3, 'FLOAT', false],      // gl_Vertex / vaPosition
    color: [12, 4, 'UNSIGNED_BYTE', true], // gl_Color / vaColor
    uv: [16, 2, 'FLOAT', false],      // gl_MultiTexCoord0 / vaUV0
    lm: [24, 2, 'SHORT', false],      // gl_MultiTexCoord1 (0..240)  / vaUV2 (ivec2)
    normal: [28, 3, 'BYTE', true],    // gl_Normal / vaNormal
    entity: [32, 1, 'FLOAT', false],  // mc_Entity.x
    midTex: [36, 2, 'FLOAT', false],  // mc_midTexCoord
    tangent: [44, 4, 'BYTE', true],   // at_tangent
    midBlock: [48, 4, 'BYTE', false], // at_midBlock (xyz * 64 offset to block centre, w = light emission)
  },
};

class MeshBuilder {
  constructor(cap = 1024) { this.alloc(cap); this.count = 0; this.indices = []; }
  alloc(cap) {
    const buf = new ArrayBuffer(cap * VFMT.stride), old = this.u8;
    this.cap = cap; this.buf = buf;
    this.f32 = new Float32Array(buf); this.u8 = new Uint8Array(buf);
    this.i16 = new Int16Array(buf); this.i8 = new Int8Array(buf);
    if (old) this.u8.set(old);
  }
  // v: {p:[x,y,z], c:[r,g,b,a] 0..255, uv:[u,v], lm:[block,sky] 0..240, n:[x,y,z], e, mt:[u,v], t:[x,y,z,w], mb:[x,y,z,w]}
  vertex(p, c, uv, lm, n, e = -1, mt = uv, t = [1, 0, 0, 1], mb = [0, 0, 0, 0]) {
    if (this.count >= this.cap) this.alloc(this.cap * 2);
    const b = this.count * VFMT.stride, f = b >> 2, s = b >> 1;
    this.f32[f] = p[0]; this.f32[f + 1] = p[1]; this.f32[f + 2] = p[2];
    this.u8[b + 12] = c[0]; this.u8[b + 13] = c[1]; this.u8[b + 14] = c[2]; this.u8[b + 15] = c[3];
    this.f32[f + 4] = uv[0]; this.f32[f + 5] = uv[1];
    this.i16[s + 12] = lm[0]; this.i16[s + 13] = lm[1];
    this.i8[b + 28] = Math.round(n[0] * 127); this.i8[b + 29] = Math.round(n[1] * 127); this.i8[b + 30] = Math.round(n[2] * 127);
    this.f32[f + 8] = e;
    this.f32[f + 9] = mt[0]; this.f32[f + 10] = mt[1];
    this.i8[b + 44] = Math.round(t[0] * 127); this.i8[b + 45] = Math.round(t[1] * 127); this.i8[b + 46] = Math.round(t[2] * 127); this.i8[b + 47] = Math.round(t[3] * 127);
    this.i8[b + 48] = mb[0]; this.i8[b + 49] = mb[1]; this.i8[b + 50] = mb[2]; this.i8[b + 51] = mb[3];
    return this.count++;
  }
  quad() { const v = this.count - 4; this.indices.push(v, v + 1, v + 2, v, v + 2, v + 3); }
  tri() { const v = this.count - 3; this.indices.push(v, v + 1, v + 2); }
  data() { return { vertices: new Uint8Array(this.buf, 0, this.count * VFMT.stride), indices: new Uint32Array(this.indices) }; }
}

// ---------------------------------------------------------------- blocks
// legacy = pre-1.13 numeric id (what old OptiFine packs compare mc_Entity.x against)
const BLOCKS = [
  null, // 0 = air
  { name: 'stone', legacy: 1, tex: 'stone' },
  { name: 'grass_block', legacy: 2, tex: { top: 'grass_block_top', side: 'grass_block_side', bottom: 'dirt' }, tintTop: 'grass' },
  { name: 'dirt', legacy: 3, tex: 'dirt' },
  { name: 'cobblestone', legacy: 4, tex: 'cobblestone' },
  { name: 'oak_planks', legacy: 5, tex: 'oak_planks' },
  { name: 'sand', legacy: 12, tex: 'sand' },
  { name: 'gravel', legacy: 13, tex: 'gravel' },
  { name: 'oak_log', legacy: 17, tex: { top: 'oak_log_top', side: 'oak_log', bottom: 'oak_log_top' } },
  { name: 'oak_leaves', legacy: 18, tex: 'oak_leaves', layer: 'cutout', opaque: false, tint: 'foliage', dim: 1 },
  { name: 'glass', legacy: 20, tex: 'glass', layer: 'cutout', opaque: false, selfCull: true },
  { name: 'short_grass', legacy: 31, tex: 'short_grass', layer: 'cutout', opaque: false, cross: true, tint: 'grass', alt: ['grass', 'tallgrass'] },
  { name: 'dandelion', legacy: 37, tex: 'dandelion', layer: 'cutout', opaque: false, cross: true, alt: ['yellow_flower'] },
  { name: 'poppy', legacy: 38, tex: 'poppy', layer: 'cutout', opaque: false, cross: true, alt: ['red_flower'] },
  { name: 'glowstone', legacy: 89, tex: 'glowstone', light: 15 },
  { name: 'water', legacy: 9, tex: 'water', layer: 'translucent', opaque: false, selfCull: true, tint: 'water', dim: 1, alt: ['flowing_water'] },
  { name: 'red_stained_glass', legacy: 95, tex: 'red_stained_glass', layer: 'translucent', opaque: false, selfCull: true, alt: ['stained_glass'] },
  { name: 'blue_stained_glass', legacy: 95, tex: 'blue_stained_glass', layer: 'translucent', opaque: false, selfCull: true, alt: ['stained_glass'] },
];
const B = {};
BLOCKS.forEach((b, i) => { if (b) { B[b.name] = i; b.id = i; if (b.opaque === undefined) b.opaque = true; b.layer = b.layer || 'solid'; } });
const TINTS = { grass: [121, 192, 90], foliage: [89, 174, 48], water: [63, 118, 228] };

// ---------------------------------------------------------------- world
const FACES = [ // name, normal, corners (CCW from outside: BL, BR, TR, TL), tangent, shade
  { name: 'down', n: [0, -1, 0], c: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], t: [1, 0, 0], shade: 0.5 },
  { name: 'up', n: [0, 1, 0], c: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]], t: [1, 0, 0], shade: 1.0 },
  { name: 'north', n: [0, 0, -1], c: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]], t: [-1, 0, 0], shade: 0.8 },
  { name: 'south', n: [0, 0, 1], c: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], t: [1, 0, 0], shade: 0.8 },
  { name: 'west', n: [-1, 0, 0], c: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]], t: [0, 0, 1], shade: 0.6 },
  { name: 'east', n: [1, 0, 0], c: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]], t: [0, 0, -1], shade: 0.6 },
];
const AO_LEVELS = [1.0, 0.8, 0.65, 0.5];

class World {
  constructor(size = 192, height = 96, seed = 1337) {
    this.W = size; this.D = size; this.H = height; this.seed = seed; this.sea = 34;
    this.blocks = new Uint8Array(this.W * this.D * this.H);
    this.sky = new Uint8Array(this.blocks.length);
    this.blk = new Uint8Array(this.blocks.length);
    this.generate();
    this.computeLight();
  }
  idx(x, y, z) { return (y * this.D + z) * this.W + x; }
  inside(x, y, z) { return x >= 0 && y >= 0 && z >= 0 && x < this.W && y < this.H && z < this.D; }
  get(x, y, z) { return this.inside(x, y, z) ? this.blocks[this.idx(x, y, z)] : 0; }
  set(x, y, z, b) { if (this.inside(x, y, z)) this.blocks[this.idx(x, y, z)] = b; }
  opaqueAt(x, y, z) { const b = this.get(x, y, z); return b !== 0 && BLOCKS[b].opaque; }
  light(x, y, z) {
    if (!this.inside(x, y, z)) return y >= this.H ? [0, 15] : [0, 15];
    const i = this.idx(x, y, z); return [this.blk[i], this.sky[i]];
  }

  noise2(x, z, f, s) {
    const xi = Math.floor(x / f), zi = Math.floor(z / f), xf = x / f - xi, zf = z / f - zi;
    const g = (a, b) => hash32(a, b, this.seed + s);
    const sx = xf * xf * (3 - 2 * xf), sz = zf * zf * (3 - 2 * zf);
    return (g(xi, zi) * (1 - sx) + g(xi + 1, zi) * sx) * (1 - sz) + (g(xi, zi + 1) * (1 - sx) + g(xi + 1, zi + 1) * sx) * sz;
  }

  generate() {
    const { W, D, sea } = this;
    const hm = new Int32Array(W * D);
    const hx = 96, hz = 84; // house position (near the middle of the world)
    for (let z = 0; z < D; z++) for (let x = 0; x < W; x++) {
      let n = this.noise2(x, z, 64, 1) * 0.55 + this.noise2(x, z, 24, 2) * 0.3 + this.noise2(x, z, 8, 3) * 0.15;
      let h = Math.floor(18 + n * 34);
      // flatten a pad for the house, and keep it above the sea
      const dHouse = Math.max(Math.abs(x - hx), Math.abs(z - hz));
      if (dHouse < 14) { const t = Math.max(0, (dHouse - 8) / 6); h = Math.round(sea + 4 + (Math.max(h, sea + 2) - sea - 4) * t); }
      hm[z * W + x] = h;
      for (let y = 0; y <= Math.max(h, sea); y++) {
        let b = 0;
        if (y <= h - 4) b = B.stone;
        else if (y < h) b = h <= sea + 1 ? B.sand : B.dirt;
        else if (y === h) b = h > sea + 1 ? B.grass_block : (h >= sea - 3 ? B.sand : B.gravel);
        else if (y <= sea) b = B.water;
        this.set(x, y, z, b);
      }
    }
    // trees and plants
    for (let z = 3; z < D - 3; z++) for (let x = 3; x < W - 3; x++) {
      const h = hm[z * W + x];
      if (this.get(x, h, z) !== B.grass_block) continue;
      if (Math.abs(x - hx) < 16 && z > hz - 30 && z < hz + 10) continue; // keep the view of the house clear
      const r = hash32(x, z, this.seed + 50);
      if (r < 0.012) this.tree(x, h + 1, z);
      else if (r < 0.2 && this.get(x, h + 1, z) === 0) this.set(x, h + 1, z, B.short_grass);
      else if (r < 0.212) this.set(x, h + 1, z, r < 0.206 ? B.dandelion : B.poppy);
    }
    this.house(hx, hm[hz * W + hx] + 1, hz);
    this.spawn = { x: hx + 6.5, y: hm[hz * W + hx] + 7, z: hz - 19, yaw: 18, pitch: 16 };
  }

  tree(x, y, z) {
    const h = 4 + Math.floor(hash32(x, z, 9) * 3);
    for (let dy = -2; dy <= 1; dy++) for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
      const r = dy >= 0 ? 1 : 2, yy = y + h + dy;
      if (Math.abs(dx) > r || Math.abs(dz) > r) continue;
      if (Math.abs(dx) === r && Math.abs(dz) === r && (dy === 1 || hash32(x + dx, yy, z + dz) < 0.5)) continue;
      if (this.get(x + dx, yy, z + dz) === 0) this.set(x + dx, yy, z + dz, B.oak_leaves);
    }
    for (let i = 0; i < h; i++) this.set(x, y + i, z, B.oak_log);
    this.set(x, y - 1, z, B.dirt);
  }

  house(cx, y0, cz) {
    const x0 = cx - 4, x1 = cx + 4, z0 = cz - 3, z1 = cz + 3;
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      this.set(x, y0 - 1, z, B.cobblestone);
      for (let y = y0; y < y0 + 4; y++) {
        const wall = x === x0 || x === x1 || z === z0 || z === z1;
        const corner = (x === x0 || x === x1) && (z === z0 || z === z1);
        let b = 0;
        if (wall) b = corner ? B.oak_log : (y === y0 ? B.cobblestone : B.oak_planks);
        if (wall && !corner && y === y0 + 2 && (x - cx) % 3 === 0 && z === z0) b = B.glass; // front windows
        if (wall && !corner && y === y0 + 2 && x === x0 && z === cz) b = B.red_stained_glass;
        if (wall && !corner && y === y0 + 2 && x === x1 && z === cz) b = B.blue_stained_glass;
        if (wall && !corner && (y === y0 + 1 || y === y0 + 2) && z === z1 && Math.abs(x - cx) === 2) b = B.glass;
        this.set(x, y, z, b);
      }
    }
    this.set(cx, y0, z0, 0); this.set(cx, y0 + 1, z0, 0); // doorway
    // stepped roof
    for (let s = 0; s < 4; s++) for (let x = x0 - 1 + s; x <= x1 + 1 - s; x++) for (let z = z0 - 1 + s; z <= z1 + 1 - s; z++) {
      if (s === 3 || x === x0 - 1 + s || x === x1 + 1 - s || z === z0 - 1 + s || z === z1 + 1 - s) this.set(x, y0 + 4 + s, z, B.oak_planks);
    }
    this.set(cx + 2, y0, cz + 1, B.glowstone);
    // a lamp post outside, for block light at night
    for (let y = y0 - 1; y < y0 + 2; y++) this.set(cx - 7, y, cz - 6, B.cobblestone);
    this.set(cx - 7, y0 + 2, cz - 6, B.glowstone);
  }

  computeLight() {
    const { W, D, H } = this, n = this.blocks.length;
    const extra = b => (b === B.oak_leaves || b === B.water) ? 1 : 0;
    const queue = new Int32Array(n * 2); let qh, qt;
    const flood = (L) => {
      while (qh !== qt) {
        const i = queue[qh]; qh = (qh + 1) % queue.length;
        const l = L[i]; if (l <= 1) continue;
        const x = i % W, z = Math.floor(i / W) % D, y = Math.floor(i / (W * D));
        const nb = [[x - 1, y, z], [x + 1, y, z], [x, y - 1, z], [x, y + 1, z], [x, y, z - 1], [x, y, z + 1]];
        for (const [a, b, c] of nb) {
          if (!this.inside(a, b, c)) continue;
          const j = this.idx(a, b, c), bl = this.blocks[j];
          if (bl && BLOCKS[bl].opaque) continue;
          const nl = l - 1 - extra(bl);
          if (nl > L[j]) { L[j] = nl; queue[qt] = j; qt = (qt + 1) % queue.length; }
        }
      }
    };
    // sky light: straight down, then spread sideways
    this.sky.fill(0);
    for (let z = 0; z < D; z++) for (let x = 0; x < W; x++) {
      let l = 15;
      for (let y = H - 1; y >= 0; y--) {
        const b = this.blocks[this.idx(x, y, z)];
        if (b && BLOCKS[b].opaque) l = 0; else l = Math.max(0, l - extra(b));
        this.sky[this.idx(x, y, z)] = l;
        if (l === 0) break;
      }
    }
    qh = qt = 0;
    for (let y = 0; y < H; y++) for (let z = 0; z < D; z++) for (let x = 0; x < W; x++) {
      const i = this.idx(x, y, z), l = this.sky[i];
      if (l < 2) continue;
      const lower = (x > 0 && this.sky[i - 1] < l - 1) || (x < W - 1 && this.sky[i + 1] < l - 1) ||
        (z > 0 && this.sky[i - W] < l - 1) || (z < D - 1 && this.sky[i + W] < l - 1);
      if (lower) { queue[qt++] = i; }
    }
    flood(this.sky);
    // block light from emitters
    this.blk.fill(0); qh = qt = 0;
    for (let i = 0; i < n; i++) { const b = this.blocks[i]; if (b && BLOCKS[b].light) { this.blk[i] = BLOCKS[b].light; queue[qt++] = i; } }
    // emitters are opaque, so seed their neighbours directly
    const seeds = []; for (let k = 0; k < qt; k++) seeds.push(queue[k]);
    qh = qt = 0;
    for (const i of seeds) {
      const x = i % W, z = Math.floor(i / W) % D, y = Math.floor(i / (W * D)), l = this.blk[i];
      for (const [a, b, c] of [[x - 1, y, z], [x + 1, y, z], [x, y - 1, z], [x, y + 1, z], [x, y, z - 1], [x, y, z + 1]]) {
        if (!this.inside(a, b, c) || this.opaqueAt(a, b, c)) continue;
        const j = this.idx(a, b, c); if (l - 1 > this.blk[j]) { this.blk[j] = l - 1; queue[qt++] = j; }
      }
    }
    flood(this.blk);
  }

  // ------------------------------------------------------------ meshing
  // opts: { shade: bool (vanilla directional face shading), ao: 0..1, entityId(block) -> number }
  meshChunk(cx, cz, opts) {
    const out = { solid: new MeshBuilder(4096), cutout: new MeshBuilder(1024), translucent: new MeshBuilder(1024) };
    const x0 = cx * 16, z0 = cz * 16;
    for (let y = 0; y < this.H; y++) for (let z = z0; z < z0 + 16; z++) for (let x = x0; x < x0 + 16; x++) {
      const id = this.blocks[this.idx(x, y, z)]; if (!id) continue;
      const blk = BLOCKS[id], mb = out[blk.layer];
      const ent = opts.entityId(blk);
      if (blk.cross) { this.crossQuads(mb, blk, x, y, z, x0, z0, ent); continue; }
      for (const f of FACES) {
        const nx = x + f.n[0], ny = y + f.n[1], nz = z + f.n[2];
        if (ny < 0) continue;
        const nb = this.get(nx, ny, nz);
        if (nb && BLOCKS[nb].opaque) continue;
        if (blk.selfCull && nb === id) continue;
        if (id === B.water && nb && BLOCKS[nb].layer === 'solid') continue;
        this.face(mb, blk, f, x, y, z, x0, z0, ent, opts);
      }
    }
    return out;
  }

  face(mb, blk, f, x, y, z, x0, z0, ent, opts) {
    const texName = typeof blk.tex === 'string' ? blk.tex : (f.name === 'up' ? blk.tex.top : f.name === 'down' ? blk.tex.bottom : blk.tex.side);
    const [u0, v0, u1, v1] = tileUV(texName), mid = [(u0 + u1) / 2, (v0 + v1) / 2];
    const uvs = f.name === 'up' || f.name === 'down' ? [[u0, v0], [u0, v1], [u1, v1], [u1, v0]] : [[u0, v1], [u1, v1], [u1, v0], [u0, v0]];
    let tint = blk.tint ? TINTS[blk.tint] : (blk.tintTop && f.name === 'up' ? TINTS[blk.tintTop] : [255, 255, 255]);
    const shade = opts.shade ? f.shade : 1;
    const isWater = blk.id === B.water, waterTop = isWater && this.get(x, y + 1, z) !== B.water;
    // tangent handedness: bitangent = cross(n, t) * w should point "up" in texture space
    const n = f.n, t = f.t;
    const bt = [n[1] * t[2] - n[2] * t[1], n[2] * t[0] - n[0] * t[2], n[0] * t[1] - n[1] * t[0]];
    const upDir = f.name === 'up' || f.name === 'down' ? [0, 0, -1] : [0, 1, 0];
    const w = (bt[0] * upDir[0] + bt[1] * upDir[1] + bt[2] * upDir[2]) >= 0 ? 1 : -1;
    // the two in-plane axes for AO sampling
    const axes = [0, 1, 2].filter(a => n[a] === 0);
    for (let k = 0; k < 4; k++) {
      const c = f.c[k];
      let py = y + c[1];
      if (waterTop && c[1] === 1) py = y + 0.875;
      const lx = x + n[0], ly = y + n[1], lz = z + n[2];
      const s = [0, 0, 0], s1 = [0, 0, 0], s2 = [0, 0, 0];
      s1[axes[0]] = c[axes[0]] ? 1 : -1; s2[axes[1]] = c[axes[1]] ? 1 : -1;
      const o1 = this.opaqueAt(lx + s1[0], ly + s1[1], lz + s1[2]);
      const o2 = this.opaqueAt(lx + s2[0], ly + s2[1], lz + s2[2]);
      const oc = this.opaqueAt(lx + s1[0] + s2[0], ly + s1[1] + s2[1], lz + s1[2] + s2[2]);
      const occ = (o1 && o2) ? 3 : (o1 + o2 + oc);
      const ao = 1 - (1 - AO_LEVELS[occ]) * opts.ao;
      // smooth light: average the non-opaque cells around the vertex
      let sb = 0, ss = 0, cnt = 0;
      const sample = (a, b, cc) => { if (!this.opaqueAt(a, b, cc)) { const [bl, sl] = this.light(a, b, cc); sb += bl; ss += sl; cnt++; } };
      sample(lx, ly, lz); sample(lx + s1[0], ly + s1[1], lz + s1[2]); sample(lx + s2[0], ly + s2[1], lz + s2[2]);
      if (!(o1 && o2)) sample(lx + s1[0] + s2[0], ly + s1[1] + s2[1], lz + s1[2] + s2[2]);
      if (!cnt) { const [bl, sl] = this.light(x, y, z); sb = bl; ss = sl; cnt = 1; }
      const col = [tint[0] * shade * ao, tint[1] * shade * ao, tint[2] * shade * ao, 255].map(clamp255);
      const mbk = [Math.round((0.5 - c[0]) * 64), Math.round((0.5 - c[1]) * 64), Math.round((0.5 - c[2]) * 64), blk.light || 0];
      mb.vertex([x - x0 + c[0], py, z - z0 + c[2]], col, uvs[k], [Math.round(sb / cnt * 16), Math.round(ss / cnt * 16)], n, ent, mid, [t[0], t[1], t[2], w], mbk);
      void s;
    }
    mb.quad();
  }

  crossQuads(mb, blk, x, y, z, x0, z0, ent) {
    const [u0, v0, u1, v1] = tileUV(blk.tex), mid = [(u0 + u1) / 2, (v0 + v1) / 2];
    const tint = blk.tint ? TINTS[blk.tint] : [255, 255, 255];
    const [bl, sl] = this.light(x, y, z), lm = [bl * 16, sl * 16];
    const lx = x - x0, lz = z - z0, a = 0.15, b = 0.85;
    const planes = [[[a, a], [b, b]], [[b, b], [a, a]], [[a, b], [b, a]], [[b, a], [a, b]]]; // both diagonals, both sides
    for (const [[ax, az], [bx, bz]] of planes) {
      const t = [bx - ax, 0, bz - az], tl = Math.hypot(t[0], t[2]); t[0] /= tl; t[2] /= tl;
      const n = [t[2], 0, -t[0]];
      const verts = [[ax, 0, az, u0, v1], [bx, 0, bz, u1, v1], [bx, 1, bz, u1, v0], [ax, 1, az, u0, v0]];
      for (const [px, py, pz, u, v] of verts) {
        mb.vertex([lx + px, y + py, lz + pz], [...tint, 255], [u, v], lm, n, ent, mid, [t[0], 0, t[2], 1],
          [Math.round((0.5 - px) * 64), Math.round((0.5 - py) * 64), Math.round((0.5 - pz) * 64), 0]);
      }
      mb.quad();
    }
  }

  // Distance along a ray to the first solid/cutout block (used for centerDepthSmooth)
  raycast(o, d, maxDist) {
    let x = Math.floor(o[0]), y = Math.floor(o[1]), z = Math.floor(o[2]);
    const step = d.map(Math.sign), tDelta = d.map(v => Math.abs(1 / (v || 1e-9)));
    const tMax = [0, 1, 2].map(i => { const p = o[i], c = [x, y, z][i]; return (d[i] > 0 ? (c + 1 - p) : (p - c)) * tDelta[i]; });
    let t = 0;
    while (t < maxDist) {
      const b = this.get(x, y, z);
      if (b && b !== B.water) return t;
      const a = tMax[0] < tMax[1] ? (tMax[0] < tMax[2] ? 0 : 2) : (tMax[1] < tMax[2] ? 1 : 2);
      t = tMax[a]; tMax[a] += tDelta[a];
      if (a === 0) x += step[0]; else if (a === 1) y += step[1]; else z += step[2];
    }
    return maxDist;
  }
}
