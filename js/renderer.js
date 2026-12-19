// Owns the WebGL2 context and everything that doesn't depend on the shader pack (world meshes,
// textures, sky geometry), plus the per-frame pass sequence that drives a Pipeline.
'use strict';

class Renderer {
  constructor(canvas, world, log) {
    this.canvas = canvas; this.world = world; this.log = log;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;
    this.ext = {
      cbf: gl.getExtension('EXT_color_buffer_float'),
      ffl: gl.getExtension('OES_texture_float_linear'),
    };
    if (!this.ext.cbf) log('warn', 'EXT_color_buffer_float is missing: float colortex formats fall back to RGBA8');
    this.fboCache = new Map();
    this.frame = 0; this.time = 0;
    this.initTextures();
    this.initStaticMeshes();
    this.meshKey = null;
    this.debug = { mode: 'off' };
    this.colortex = []; this.shadow = null; this.depth = null;
  }

  // ---------------------------------------------------------------- textures
  tex2D(w, h, internal, format, type, data, { filter = 'LINEAR', wrap = 'CLAMP_TO_EDGE', mips = false } = {}) {
    const gl = this.gl, t = gl.createTexture(); t._id = TEX_ID++;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl[internal], w, h, 0, gl[format], gl[type], data || null);
    const f = gl[filter];
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? (filter === 'NEAREST' ? gl.NEAREST_MIPMAP_LINEAR : gl.LINEAR_MIPMAP_LINEAR) : f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl[wrap]); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl[wrap]);
    if (mips) gl.generateMipmap(gl.TEXTURE_2D);
    t.w = w; t.h = h;
    return t;
  }
  initTextures() {
    const gl = this.gl, at = buildAtlases();
    this.atlas = this.tex2D(ATLAS_SIZE, ATLAS_SIZE, 'RGBA8', 'RGBA', 'UNSIGNED_BYTE', at.color, { filter: 'NEAREST', mips: true });
    this.normals = this.tex2D(ATLAS_SIZE, ATLAS_SIZE, 'RGBA8', 'RGBA', 'UNSIGNED_BYTE', at.normal, { filter: 'NEAREST', mips: true });
    this.specular = this.tex2D(ATLAS_SIZE, ATLAS_SIZE, 'RGBA8', 'RGBA', 'UNSIGNED_BYTE', at.spec, { filter: 'NEAREST', mips: true });
    const sun = buildSun(), moon = buildMoon(), cl = buildClouds();
    this.sunTex = this.tex2D(sun.w, sun.h, 'RGBA8', 'RGBA', 'UNSIGNED_BYTE', sun.d, { filter: 'NEAREST' });
    this.moonTex = this.tex2D(moon.w, moon.h, 'RGBA8', 'RGBA', 'UNSIGNED_BYTE', moon.d, { filter: 'NEAREST' });
    this.cloudTex = this.tex2D(cl.w, cl.h, 'RGBA8', 'RGBA', 'UNSIGNED_BYTE', cl.d, { filter: 'NEAREST', wrap: 'REPEAT' });
    this.lightmap = this.tex2D(16, 16, 'RGBA8', 'RGBA', 'UNSIGNED_BYTE', computeLightmap(1, false), { filter: 'LINEAR' });
    this.white = this.tex2D(1, 1, 'RGBA8', 'RGBA', 'UNSIGNED_BYTE', new Uint8Array([255, 255, 255, 255]));
    this.noiseRes = 0;
    this.dummyDepth = this.tex2D(1, 1, 'DEPTH_COMPONENT24', 'DEPTH_COMPONENT', 'UNSIGNED_INT', new Uint32Array([0xFFFFFFFF]), { filter: 'NEAREST' });
    this.compareSampler = {};
    for (const f of ['LINEAR', 'NEAREST']) {
      const s = gl.createSampler();
      gl.samplerParameteri(s, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
      gl.samplerParameteri(s, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
      gl.samplerParameteri(s, gl.TEXTURE_MIN_FILTER, gl[f]); gl.samplerParameteri(s, gl.TEXTURE_MAG_FILTER, gl[f]);
      gl.samplerParameteri(s, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.samplerParameteri(s, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.compareSampler[f] = s;
    }
  }
  ensureNoise(res) {
    if (this.noiseRes === res) return;
    if (this.noise) this.gl.deleteTexture(this.noise);
    const n = buildNoise(res);
    this.noise = this.tex2D(res, res, 'RGBA8', 'RGBA', 'UNSIGNED_BYTE', n.d, { filter: 'LINEAR', wrap: 'REPEAT' });
    this.noiseRes = res;
  }

  // ---------------------------------------------------------------- meshes
  upload(data, mesh = null) {
    const gl = this.gl;
    if (!mesh) {
      mesh = { vao: gl.createVertexArray(), vbo: gl.createBuffer(), ibo: gl.createBuffer(), count: 0 };
      gl.bindVertexArray(mesh.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vbo);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.ibo);
      const S = VFMT.stride, A = VFMT.attrs;
      const fl = (loc, [off, n, type, norm]) => { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, n, gl[type], norm, S, off); };
      fl(0, A.pos); fl(1, A.color); fl(2, A.uv); fl(3, A.lm); fl(4, A.normal); fl(5, A.entity); fl(6, A.midTex);
      fl(7, A.tangent); fl(8, A.midBlock); fl(9, A.lm);
      gl.enableVertexAttribArray(11); gl.vertexAttribIPointer(11, 2, gl.SHORT, S, A.lm[0]); // vaUV2 is an ivec2
      gl.vertexAttribI4i(10, 0, 10, 0, 0); // vaUV1 (overlay): "no overlay"
      gl.vertexAttrib4f(12, 0, 0, 0, 1);
      gl.bindVertexArray(null);
    }
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data.vertices, gl.DYNAMIC_DRAW);
    gl.bindVertexArray(mesh.vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data.indices, gl.DYNAMIC_DRAW);
    gl.bindVertexArray(null);
    mesh.count = data.indices.length;
    return mesh;
  }
  freeMesh(m) { const gl = this.gl; gl.deleteVertexArray(m.vao); gl.deleteBuffer(m.vbo); gl.deleteBuffer(m.ibo); }

  initStaticMeshes() {
    const q = new MeshBuilder(4);
    for (const [x, y] of [[0, 0], [1, 0], [1, 1], [0, 1]]) q.vertex([x, y, 0], [255, 255, 255, 255], [x, y], [240, 240], [0, 0, 1]);
    q.quad();
    this.quad = this.upload(q.data());
    // stars, in celestial space (rotated with the sky by the model-view matrix)
    const st = new MeshBuilder(6000);
    let seed = 10842;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let i = 0; i < 1500; i++) {
      let x = rnd() * 2 - 1, y = rnd() * 2 - 1, z = rnd() * 2 - 1; const l = Math.hypot(x, y, z);
      if (l > 1 || l < 0.01) continue;
      x /= l; y /= l; z /= l;
      const size = 0.15 + rnd() * 0.1, c = [x * 100, y * 100, z * 100];
      const up = Math.abs(y) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      let t = [up[1] * z - up[2] * y, up[2] * x - up[0] * z, up[0] * y - up[1] * x]; const tl = Math.hypot(...t); t = t.map(v => v / tl);
      const b = [y * t[2] - z * t[1], z * t[0] - x * t[2], x * t[1] - y * t[0]];
      for (const [su, sv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) st.vertex([c[0] + (t[0] * su + b[0] * sv) * size, c[1] + (t[1] * su + b[1] * sv) * size, c[2] + (t[2] * su + b[2] * sv) * size], [255, 255, 255, 255], [0, 0], [240, 240], [0, 1, 0]);
      st.quad();
    }
    this.starData = st; this.stars = this.upload(st.data()); this.starLevel = 1;
    const sq = (size, y) => {
      const m = new MeshBuilder(4);
      for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) m.vertex([(u * 2 - 1) * size, y, (v * 2 - 1) * size], [255, 255, 255, 255], [u, v], [240, 240], [0, -Math.sign(y), 0]);
      m.quad(); return this.upload(m.data());
    };
    this.sunMesh = sq(30, 100); this.moonMesh = sq(20, -100);
    this.skyMesh = null; this.sunsetMesh = null; this.cloudMesh = null;
  }

  // (Re)build terrain meshes. opts: {shade, ao, blockIds:Map}
  buildWorld(opts) {
    const key = `${opts.shade}|${opts.ao}|${[...opts.blockIds].join(',')}`;
    if (key === this.meshKey) return;
    this.meshKey = key;
    const t0 = performance.now();
    const entityId = blk => {
      if (opts.blockIds.size) {
        for (const n of [blk.name, ...(blk.alt || [])]) if (opts.blockIds.has(n)) return opts.blockIds.get(n);
        return -1;
      }
      return blk.legacy;
    };
    if (this.chunks) for (const c of this.chunks) for (const m of Object.values(c.meshes)) if (m) this.freeMesh(m);
    this.chunks = [];
    const W = this.world;
    for (let cz = 0; cz < W.D / 16; cz++) for (let cx = 0; cx < W.W / 16; cx++) {
      const b = W.meshChunk(cx, cz, { shade: opts.shade, ao: opts.ao, entityId });
      const meshes = {};
      for (const k of ['solid', 'cutout', 'translucent']) meshes[k] = b[k].count ? this.upload(b[k].data()) : null;
      this.chunks.push({ cx, cz, origin: [cx * 16, 0, cz * 16], center: [cx * 16 + 8, 40, cz * 16 + 8], meshes });
    }
    this.log('info', `meshed world in ${Math.round(performance.now() - t0)} ms (mc_Entity ids from ${opts.blockIds.size ? 'block.properties' : 'legacy numeric ids'})`);
  }

  // ---------------------------------------------------------------- render targets
  setPipeline(p) {
    this.pipe = p;
    for (const ct of this.colortex) if (ct) ct.tex.forEach(t => this.gl.deleteTexture(t));
    this.colortex = [];
    if (this.shadow) { for (const t of [...this.shadow.depth, ...this.shadow.color]) if (t) this.gl.deleteTexture(t); this.shadow = null; }
    this.fboCache.forEach(f => this.gl.deleteFramebuffer(f)); this.fboCache.clear();
    this.ensureNoise(p.noiseRes);
    this.buildWorld({ shade: p.oldLighting, ao: p.ambientOcclusionLevel, blockIds: p.blockIds });
    this.warnedFormats = new Set();
  }
  formatFor(name, fallback = 'RGBA8') {
    let f = FORMATS[name] ? name : (name ? 'RGBA16F' : fallback);
    if (FORMATS[f][3] && !this.ext.cbf) { if (!this.warnedFormats.has(f)) this.log('warn', `${f} needs float render targets, which this GPU lacks; using RGBA8`); this.warnedFormats.add(f); f = 'RGBA8'; }
    return FORMATS[f];
  }
  ct(i) {
    let c = this.colortex[i];
    if (c && c.w === this.vw && c.h === this.vh) return c;
    if (c) c.tex.forEach(t => this.gl.deleteTexture(t));
    const [internal, format, type] = this.formatFor(this.pipe.formats[i]);
    const nearest = (type === 'FLOAT' && !this.ext.ffl);
    const mips = !!this.pipe.mipmap[i];
    const mk = () => this.tex2D(this.vw, this.vh, internal, format, type, null, { filter: nearest ? 'NEAREST' : 'LINEAR', mips });
    c = this.colortex[i] = { tex: [mk(), mk()], cur: 0, w: this.vw, h: this.vh, mips, float: type !== 'UNSIGNED_BYTE' };
    return c;
  }
  ensureSize() {
    const w = this.canvas.width, h = this.canvas.height;
    if (this.vw === w && this.vh === h && this.depth) return;
    this.vw = w; this.vh = h;
    if (this.depth) this.depth.forEach(t => this.gl.deleteTexture(t));
    this.depth = [0, 1, 2].map(() => this.tex2D(w, h, 'DEPTH_COMPONENT24', 'DEPTH_COMPONENT', 'UNSIGNED_INT', null, { filter: 'NEAREST' }));
    this.fboCache.forEach(f => this.gl.deleteFramebuffer(f)); this.fboCache.clear();
  }
  ensureShadow() {
    const p = this.pipe, res = p.shadowRes;
    if (this.shadow && this.shadow.res === res) return;
    const d = () => this.tex2D(res, res, 'DEPTH_COMPONENT24', 'DEPTH_COMPONENT', 'UNSIGNED_INT', null, { filter: 'NEAREST' });
    const c = i => { const [a, b, t] = this.formatFor(p.shadowFormats[i]); return this.tex2D(res, res, a, b, t, null, { filter: p.shadowColorNearest[i] ? 'NEAREST' : 'LINEAR' }); };
    this.shadow = { res, depth: [d(), d()], color: [c(0), c(1)] };
  }
  fbo(colors, depth) {
    const key = colors.map(t => (t ? t._id : 0)).join(',') + '|' + (depth ? depth._id : 0);
    let f = this.fboCache.get(key);
    const gl = this.gl;
    if (!f) {
      f = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      colors.forEach((t, i) => { if (t) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0); });
      if (depth) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
      f.drawBuffers = colors.length ? colors.map((t, i) => (t ? gl.COLOR_ATTACHMENT0 + i : gl.NONE)) : [gl.NONE];
      const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (st !== gl.FRAMEBUFFER_COMPLETE) this.log('error', 'framebuffer incomplete: 0x' + st.toString(16));
      this.fboCache.set(key, f);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.drawBuffers(f.drawBuffers);
    return f;
  }
  clearTex(t, color) {
    const gl = this.gl; this.fbo([t], null);
    gl.disable(gl.SCISSOR_TEST); gl.colorMask(true, true, true, true);
    gl.clearBufferfv(gl.COLOR, 0, color);
  }
  copyDepth(src, dst) {
    const gl = this.gl;
    const a = this.fbo([], src), b = this.fbo([], dst);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, a); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, b);
    gl.blitFramebuffer(0, 0, src.w, src.h, 0, 0, dst.w, dst.h, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // ---------------------------------------------------------------- drawing
  texFor(s, P, phase, D) {
    const d = s.desc;
    switch (d.t) {
      case 'atlas': return D.tex || this.atlas;
      case 'lightmap': return this.lightmap;
      case 'normals': return this.normals;
      case 'specular': return this.specular;
      case 'noise': return this.noise;
      case 'colortex': { const c = this.ct(d.i); return phase === 'gbuffers' && P.written.has(d.i) ? c.tex[1 - c.cur] : c.tex[c.cur]; }
      case 'depth': return phase === 'gbuffers' && d.i === 0 ? this.depth[1] : this.depth[d.i];
      case 'shadowtex': return phase === 'shadow' || !this.shadow ? this.dummyDepth : this.shadow.depth[d.i];
      case 'shadowcolor': return phase === 'shadow' || !this.shadow ? this.white : this.shadow.color[d.i];
    }
    return this.white;
  }
  setUniform(u, v) {
    const gl = this.gl, T = u.type, l = u.loc;
    if (typeof v === 'boolean') v = +v;
    switch (T) {
      case gl.FLOAT: gl.uniform1f(l, typeof v === 'number' ? v : v[0]); break;
      case gl.FLOAT_VEC2: gl.uniform2fv(l, typeof v === 'number' ? [v, v] : v.slice(0, 2)); break;
      case gl.FLOAT_VEC3: gl.uniform3fv(l, typeof v === 'number' ? [v, v, v] : v.slice(0, 3)); break;
      case gl.FLOAT_VEC4: gl.uniform4fv(l, typeof v === 'number' ? [v, v, v, v] : v.slice(0, 4)); break;
      case gl.INT: case gl.BOOL: gl.uniform1i(l, Math.round(typeof v === 'number' ? v : v[0])); break;
      case gl.INT_VEC2: case gl.BOOL_VEC2: gl.uniform2iv(l, Array.from(v).slice(0, 2).map(Math.round)); break;
      case gl.INT_VEC3: case gl.BOOL_VEC3: gl.uniform3iv(l, Array.from(v).slice(0, 3).map(Math.round)); break;
      case gl.INT_VEC4: case gl.BOOL_VEC4: gl.uniform4iv(l, Array.from(v).slice(0, 4).map(Math.round)); break;
      case gl.FLOAT_MAT3: gl.uniformMatrix3fv(l, false, v.length === 16 ? M4.mat3(v) : v); break;
      case gl.FLOAT_MAT4: gl.uniformMatrix4fv(l, false, v); break;
      case gl.UNSIGNED_INT: gl.uniform1ui(l, Math.max(0, Math.round(v))); break;
    }
  }
  draw(P, mesh, D, phase) {
    const gl = this.gl;
    if (this.curProg !== P) { gl.useProgram(P.prog); this.curProg = P; }
    if (P.stamp !== this.frame) { P.stamp = this.frame; for (const u of P.uniforms) this.setUniform(u, u.get(this.F, D)); }
    for (const u of P.perDraw) this.setUniform(u, u.get(this.F, D));
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, phase === 'composite' || phase === 'final' ? this.ct(0).tex[this.ct(0).cur] : (D.tex || this.atlas));
    for (const s of P.samplers) {
      gl.activeTexture(gl.TEXTURE0 + s.unit);
      gl.bindTexture(gl.TEXTURE_2D, this.texFor(s, P, phase, D));
      gl.bindSampler(s.unit, s.shadow ? this.compareSampler[this.pipe.shadowHardwareFiltering ? 'LINEAR' : 'NEAREST'] : null);
    }
    gl.bindVertexArray(mesh.vao);
    gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
    this.drawCalls++;
  }
  setBlend(b) {
    const gl = this.gl;
    if (!b) { gl.disable(gl.BLEND); return; }
    gl.enable(gl.BLEND); gl.blendFuncSeparate(gl[b[0]], gl[b[1]], gl[b[2]], gl[b[3]]);
  }
  // bind the colortex attachments a gbuffers program writes to (current side of each buffer)
  gbufferTarget(P) {
    const colors = P.targets.map(b => (b >= 0 ? this.ct(b).tex[this.ct(b).cur] : null));
    this.fbo(colors, this.depth[0]);
    this.gl.viewport(0, 0, this.vw, this.vh);
  }
  gdraw(progName, builtin, mesh, D, { blend = null, cull = true, depthWrite = true, depthTest = true } = {}) {
    if (!mesh || !mesh.count) return;
    const P = this.pipe.resolve(progName, builtin), gl = this.gl;
    this.gbufferTarget(P);
    this.setBlend(this.pipe.blendFor(P.name, blend));
    cull ? gl.enable(gl.CULL_FACE) : gl.disable(gl.CULL_FACE);
    depthTest ? gl.enable(gl.DEPTH_TEST) : gl.disable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL); gl.depthMask(depthWrite);
    this.draw(P, mesh, { ...D, alphaRef: this.pipe.alphaFor(P.name, D.alphaRef) }, 'gbuffers');
  }
  runComposite(name) {
    const gl = this.gl, P = this.pipe.programs[name] || (name === 'final' ? this.pipe.finalProgram : null);
    if (!P) return;
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.depthMask(false);
    this.setBlend(this.pipe.blendFor(name, null));
    const D = this.compositeDraw;
    if (name === 'final') {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.drawBuffers([gl.BACK]);
      gl.viewport(0, 0, this.vw, this.vh);
      this.draw(P, this.quad, D, 'final');
      return;
    }
    const colors = P.targets.map(b => (b >= 0 ? this.ct(b).tex[1 - this.ct(b).cur] : null));
    this.fbo(colors, null);
    gl.viewport(0, 0, this.vw, this.vh);
    this.draw(P, this.quad, D, 'composite');
    for (const b of P.written) {
      const c = this.ct(b); c.cur = 1 - c.cur;
      if (c.mips) { gl.bindTexture(gl.TEXTURE_2D, c.tex[c.cur]); gl.generateMipmap(gl.TEXTURE_2D); }
    }
  }

  // ---------------------------------------------------------------- frame state
  computeFrame(cam, env, dt) {
    const p = this.pipe, F = this.F || {}, W = this.world;
    const prev = this.F;
    F.vw = this.vw; F.vh = this.vh; F.far = env.renderDistance;
    // time of day (vanilla formulas)
    const wt = env.worldTime;
    const d = ((wt / 24000 - 0.25) % 1 + 1) % 1, e = 0.5 - Math.cos(d * Math.PI) / 2;
    const skyAngle = (d * 2 + e) / 3;
    F.skyAngle = skyAngle; F.worldTime = Math.floor(wt) % 24000; F.worldDay = Math.floor(env.worldDays); F.moonPhase = F.worldDay % 8;
    F.sunAngle = skyAngle < 0.75 ? skyAngle + 0.25 : skyAngle - 0.75;
    const isDay = F.sunAngle < 0.5;
    F.shadowAngle = isDay ? F.sunAngle : F.sunAngle - 0.5;
    // camera
    const yaw = cam.yaw * deg, pitch = cam.pitch * deg;
    F.view = M4.mul(M4.rotationX(pitch), M4.rotationY(yaw + Math.PI));
    F.viewInv = M4.invert(F.view);
    F.proj = M4.perspective(env.fov * deg, this.vw / this.vh, 0.05, env.renderDistance * 4);
    F.projInv = M4.invert(F.proj);
    F.cam = [cam.x, cam.y, cam.z];
    F.look = [-Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
    F.prevView = (prev && prev.viewSaved) || F.view; F.prevProj = (prev && prev.projSaved) || F.proj;
    F.prevCam = prev && prev.camSaved ? prev.camSaved : F.cam;
    // celestial
    const spr = p.sunPathRotation * deg;
    const celestial = M4.rotateX(M4.rotateZ(M4.rotationY(-90 * deg), spr), skyAngle * 2 * Math.PI);
    F.celestialMV = M4.mul(F.view, celestial);
    F.sunPos = M4.transform(F.celestialMV, [0, 100, 0, 0]).slice(0, 3);
    F.moonPos = M4.transform(F.celestialMV, [0, -100, 0, 0]).slice(0, 3);
    F.shadowLightPos = isDay ? F.sunPos : F.moonPos;
    F.upPos = M4.transform(F.view, [0, 100, 0, 0]).slice(0, 3);
    // shadow matrices (Iris ShadowMatrices)
    const sa = F.shadowAngle < 0.25 ? F.shadowAngle + 0.75 : F.shadowAngle - 0.25;
    // OptiFine / classic Iris layout: translate(0,0,-100) * rotations, ortho near 0.05 far 256.
    // (Packs often rely on shadowProjection's exact shape, e.g. for normal-offset bias.)
    let smv = M4.rotateX(M4.rotateZ(M4.rotateX(M4.translation(0, 0, -100), 90 * deg), sa * -2 * Math.PI), spr);
    const I = p.shadowIntervalSize;
    if (I > 0) smv = M4.translate(smv, ...F.cam.map(c => (c % I) - I / 2));
    F.shadowMV = smv; F.shadowMVInv = M4.invert(smv);
    F.shadowProj = M4.ortho(-p.shadowDistance, p.shadowDistance, -p.shadowDistance, p.shadowDistance, 0.05, 256);
    F.shadowProjInv = M4.invert(F.shadowProj);
    // sky & fog colours (vanilla-like)
    const day = Math.min(1, Math.max(0, Math.cos(skyAngle * 2 * Math.PI) * 2 + 0.5));
    const rainDark = 1 - env.rain * 0.6;
    F.day = day;
    F.skyColor = [0.47, 0.65, 1.0].map(c => c * day * rainDark);
    F.fogColor = [0.75, 0.85, 1.0].map(c => c * (day * 0.94 + 0.06) * rainDark);
    const sr = Math.cos(skyAngle * 2 * Math.PI);
    if (sr > -0.4 && sr < 0.4) { // tint fog towards the sunrise colour when looking at the sun
      const i = sr / 0.4 * 0.5 + 0.5, j = (1 - (1 - Math.sin(i * Math.PI)) * 0.99) ** 2;
      const sun = [i * 0.3 + 0.7, i * i * 0.7 + 0.2, 0.2], lookSun = Math.max(0, F.look[0] * Math.sign(-Math.sin(skyAngle * 2 * Math.PI) || 1));
      const k = j * lookSun * 0.6;
      F.fogColor = F.fogColor.map((c, n) => c * (1 - k) + sun[n] * k);
      F.sunrise = [...sun, j];
    } else F.sunrise = null;
    F.rain = env.rain;
    F.wetness = F.wetness === undefined ? env.rain : F.wetness + (env.rain - F.wetness) * (1 - Math.pow(0.5, dt / (env.rain > F.wetness ? p.wetnessHalflife : p.drynessHalflife)));
    F.nightVision = env.nightVision ? 1 : 0;
    // frame counters
    F.frameCounter = this.frame % 720720; F.frameTime = dt; F.frameTimeCounter = this.time % 3600;
    // eye
    const ex = Math.floor(cam.x), ey = Math.floor(cam.y), ez = Math.floor(cam.z);
    const [bl, sl] = W.light(ex, ey, ez);
    F.eyeBrightness = [bl * 16, sl * 16];
    const k = 1 - Math.pow(0.5, dt / p.eyeBrightnessHalflife);
    F.eyeSmoothF = F.eyeSmoothF ? F.eyeSmoothF.map((v, n) => v + (F.eyeBrightness[n] - v) * k) : F.eyeBrightness.slice();
    F.eyeBrightnessSmooth = F.eyeSmoothF.map(Math.round);
    F.inWater = W.get(ex, ey, ez) === B.water ? 1 : 0;
    const dist = W.raycast(F.cam, F.look, env.renderDistance * 2);
    const z = -dist, ndc = (F.proj[10] * z + F.proj[14]) / -z, depth = Math.min(1, ndc * 0.5 + 0.5);
    const kc = 1 - Math.pow(0.5, dt / p.centerDepthHalflife);
    F.centerDepth = F.centerDepth === undefined ? depth : F.centerDepth + (depth - F.centerDepth) * kc;
    // lightmap follows the time of day
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.lightmap);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, computeLightmap(day * rainDark, env.nightVision));
    this.F = F;
    return F;
  }

  // ---------------------------------------------------------------- the frame
  render(cam, env, dt) {
    const gl = this.gl, p = this.pipe;
    this.frame++; this.time += dt; this.drawCalls = 0; this.curProg = null;
    this.ensureSize();
    const F = this.computeFrame(cam, env, dt);
    const far = env.renderDistance;
    const terrainFog = { fogStart: far - Math.min(64, Math.max(4, far / 10)), fogEnd: far, fogDensity: 0.0025, fogMode: 9729 };
    if (F.inWater) Object.assign(terrainFog, { fogStart: 0, fogEnd: 24, fogDensity: 0.08, fogMode: 2048 });
    const chunkD = (c, mv, proj, stage, alphaRef, fog) => {
      const off = [c.origin[0] - F.cam[0], c.origin[1] - F.cam[1], c.origin[2] - F.cam[2]];
      return { mv: M4.translate(mv, ...off), mvCore: mv, proj, chunkOffset: off, stage, alphaRef, ...fog, tex: this.atlas };
    };
    const S = RENDER_STAGES.reduce((o, s, i) => (o[s] = i, o), {});

    // ---- shadow pass
    if (p.hasShadow) {
      this.ensureShadow();
      const sh = this.shadow, res = sh.res;
      const draw = (progName, layer) => {
        const P = p.resolve(progName); if (!P) return;
        this.fbo(P.targets.map(b => (b >= 0 && b < 2 ? sh.color[b] : null)), sh.depth[0]);
        gl.viewport(0, 0, res, res);
        for (const c of this.chunks) {
          if (!c.meshes[layer]) continue;
          const dx = c.center[0] - F.cam[0], dz = c.center[2] - F.cam[2];
          if (Math.abs(dx) > p.shadowDistance + 16 || Math.abs(dz) > p.shadowDistance + 16) continue;
          this.draw(P, c.meshes[layer], chunkD(c, F.shadowMV, F.shadowProj, layer === 'translucent' ? S.TERRAIN_TRANSLUCENT : layer === 'cutout' ? S.TERRAIN_CUTOUT : S.TERRAIN_SOLID, layer === 'translucent' ? -1 : 0.1, terrainFog), 'shadow');
        }
      };
      const P0 = p.resolve('shadow');
      this.fbo(P0.targets.map(b => (b >= 0 && b < 2 ? sh.color[b] : null)), sh.depth[0]);
      gl.viewport(0, 0, res, res);
      gl.colorMask(true, true, true, true); gl.depthMask(true);
      gl.clearBufferfv(gl.DEPTH, 0, [1]);
      for (const t of sh.color) this.clearTex(t, [1, 1, 1, 1]);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.CULL_FACE); this.setBlend(null);
      draw('shadow_solid', 'solid'); draw('shadow_cutout', 'cutout');
      this.copyDepth(sh.depth[0], sh.depth[1]);
      gl.enable(gl.DEPTH_TEST); gl.depthMask(true);
      draw('shadow_water', 'translucent');
    }

    // ---- clear the gbuffers
    for (let i = 0; i < 16; i++) {
      if (!this.colortex[i] && i !== 0) continue;
      const c = this.ct(i);
      if (p.clear[i] === false) continue;
      this.clearTex(c.tex[c.cur], p.clearColor[i] || (i === 0 ? [...F.fogColor, 1] : i === 1 ? [1, 1, 1, 1] : [0, 0, 0, 0]));
    }
    this.fbo([], this.depth[0]); gl.depthMask(true); gl.clearBufferfv(gl.DEPTH, 0, [1]);
    // make sure every buffer a program samples exists before we start
    this.compositeDraw = { mv: M4.identity(), mvCore: M4.identity(), proj: M4.ortho(0, 1, 0, 1, -1, 1), chunkOffset: [0, 0, 0], stage: 0, alphaRef: -1, fogStart: 0, fogEnd: 1, fogDensity: 0, fogMode: 9729 };
    for (const n of p.passes.prepare) this.runComposite(n);

    // ---- sky
    const skyFog = { fogStart: 0, fogEnd: far, fogDensity: 0.0025, fogMode: 9729 };
    const noFog = { fogStart: 1e6, fogEnd: 1e6 + 1, fogDensity: 0, fogMode: 9729 };
    const skyB = new MeshBuilder(40), sc = F.skyColor.map(v => clamp255(v * 255));
    skyB.vertex([0, 16, 0], [...sc, 255], [0, 0], [240, 240], [0, -1, 0]);
    for (let i = 0; i <= 16; i++) { const a = -i / 16 * 2 * Math.PI; skyB.vertex([Math.cos(a) * 512, 16, Math.sin(a) * 512], [...sc, 255], [0, 0], [240, 240], [0, -1, 0]); }
    for (let i = 1; i <= 16; i++) skyB.indices.push(0, i, i + 1);
    this.skyMesh = this.upload(skyB.data(), this.skyMesh);
    const skyD = { mv: F.view, mvCore: F.view, proj: F.proj, chunkOffset: [0, 0, 0], alphaRef: -1, tex: this.white };
    this.gdraw('gbuffers_skybasic', 'vanilla_basic', this.skyMesh, { ...skyD, ...skyFog, stage: S.SKY }, { cull: false, depthWrite: false });
    if (F.sunrise) {
      const [r, g, b, a] = F.sunrise, sgn = Math.sin(F.skyAngle * 2 * Math.PI) < 0 ? 1 : -1;
      const fan = new MeshBuilder(20), col = [r, g, b].map(v => clamp255(v * 255));
      fan.vertex([sgn * 100, 0, 0], [...col, clamp255(a * 255)], [0, 0], [240, 240], [0, 1, 0]);
      for (let i = 0; i <= 16; i++) { const o = i * 2 * Math.PI / 16; fan.vertex([sgn * Math.cos(o) * 120, Math.cos(o) * 40 * a, Math.sin(o) * 120], [...col, 0], [0, 0], [240, 240], [0, 1, 0]); }
      for (let i = 1; i <= 16; i++) fan.indices.push(0, i, i + 1);
      this.sunsetMesh = this.upload(fan.data(), this.sunsetMesh);
      this.gdraw('gbuffers_skybasic', 'vanilla_basic', this.sunsetMesh, { ...skyD, ...noFog, stage: S.SUNSET }, { cull: false, depthWrite: false, blend: ['SRC_ALPHA', 'ONE_MINUS_SRC_ALPHA', 'ONE', 'ZERO'] });
    }
    const celD = { mv: F.celestialMV, mvCore: F.celestialMV, proj: F.proj, chunkOffset: [0, 0, 0], alphaRef: -1, ...noFog };
    const add = ['SRC_ALPHA', 'ONE', 'ONE', 'ZERO'];
    if (p.drawSun) this.gdraw('gbuffers_skytextured', 'vanilla_textured', this.sunMesh, { ...celD, stage: S.SUN, tex: this.sunTex }, { cull: false, depthWrite: false, blend: add });
    if (p.drawMoon) this.gdraw('gbuffers_skytextured', 'vanilla_textured', this.moonMesh, { ...celD, stage: S.MOON, tex: this.moonTex }, { cull: false, depthWrite: false, blend: add });
    let starB = 1 - (Math.cos(F.skyAngle * 2 * Math.PI) * 2 + 0.25); starB = Math.max(0, Math.min(1, starB)); starB = starB * starB * 0.5 * (1 - env.rain);
    if (starB > 0) {
      const lvl = clamp255(starB * 255);
      if (lvl !== this.starLevel) { const sd = this.starData; for (let i = 0; i < sd.count; i++) sd.u8.fill(lvl, i * VFMT.stride + 12, i * VFMT.stride + 16); this.upload(sd.data(), this.stars); this.starLevel = lvl; }
      this.gdraw('gbuffers_skybasic', 'vanilla_basic', this.stars, { ...celD, stage: S.STARS, tex: this.white }, { cull: false, depthWrite: false, blend: add });
    }

    // ---- terrain (solid, then cutout)
    const visible = c => Math.hypot(c.center[0] - F.cam[0], c.center[2] - F.cam[2]) < far + 24;
    for (const [layer, prog, stage] of [['solid', 'gbuffers_terrain_solid', S.TERRAIN_SOLID], ['cutout', 'gbuffers_terrain_cutout', S.TERRAIN_CUTOUT]]) {
      for (const c of this.chunks) if (c.meshes[layer] && visible(c))
        this.gdraw(prog, 'vanilla_textured', c.meshes[layer], chunkD(c, F.view, F.proj, stage, 0.1, terrainFog), { cull: layer === 'solid' });
    }
    for (const n of p.passes.deferred) this.runComposite(n);
    this.copyDepth(this.depth[0], this.depth[1]);
    this.copyDepth(this.depth[0], this.depth[2]);

    // ---- translucent terrain (water, stained glass), sorted back to front
    const trans = this.chunks.filter(c => c.meshes.translucent && visible(c))
      .sort((a, b) => Math.hypot(b.center[0] - F.cam[0], b.center[2] - F.cam[2]) - Math.hypot(a.center[0] - F.cam[0], a.center[2] - F.cam[2]));
    for (const c of trans) this.gdraw('gbuffers_water', 'vanilla_textured', c.meshes.translucent, chunkD(c, F.view, F.proj, S.TERRAIN_TRANSLUCENT, -1, terrainFog),
      { cull: false, blend: ['SRC_ALPHA', 'ONE_MINUS_SRC_ALPHA', 'ONE', 'ONE_MINUS_SRC_ALPHA'] });

    // ---- clouds (a flat, scrolling textured plane like vanilla "fast" clouds)
    if (p.clouds) {
      const cb = new MeshBuilder(4), size = far * 3, y = 128 - F.cam[1], scale = 1 / (256 * 12);
      const drift = this.time * 0.6, cc = clamp255((F.day * 0.85 + 0.15) * 255);
      for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) cb.vertex([x * size, y, z * size], [cc, cc, cc, 204], [(F.cam[0] + x * size + drift) * scale, (F.cam[2] + z * size) * scale], [240, 240], [0, -1, 0]);
      cb.quad();
      this.cloudMesh = this.upload(cb.data(), this.cloudMesh);
      this.gdraw('gbuffers_clouds', 'vanilla_textured', this.cloudMesh, { mv: F.view, mvCore: F.view, proj: F.proj, chunkOffset: [0, 0, 0], stage: S.CLOUDS, alphaRef: 0.1, fogStart: 0, fogEnd: far * 2, fogDensity: 0.001, fogMode: 9729, tex: this.cloudTex },
        { cull: false, blend: ['SRC_ALPHA', 'ONE_MINUS_SRC_ALPHA', 'ONE', 'ONE_MINUS_SRC_ALPHA'] });
    }

    // ---- composite + final
    gl.depthMask(true);
    for (const n of p.passes.composite) this.runComposite(n);
    this.runComposite('final');
    this.drawDebug();
    // remember for gbufferPrevious*
    F.viewSaved = F.view; F.projSaved = F.proj; F.camSaved = F.cam;
    gl.bindVertexArray(null);
  }

  drawDebug() {
    const m = this.debug.mode;
    if (m === 'off') return;
    const gl = this.gl;
    if (!this.debugProg) {
      const mk = (t, s) => { const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh); return sh; };
      const pr = gl.createProgram(); gl.attachShader(pr, mk(gl.VERTEX_SHADER, DEBUG_VS)); gl.attachShader(pr, mk(gl.FRAGMENT_SHADER, DEBUG_FS));
      gl.bindAttribLocation(pr, 0, 'iris_Vertex'); gl.linkProgram(pr); this.debugProg = pr;
    }
    let tex = null, mode = 0;
    let mm;
    if ((mm = m.match(/^colortex(\d+)$/))) { if (this.colortex[+mm[1]]) { const c = this.ct(+mm[1]); tex = c.tex[c.cur]; } }
    else if ((mm = m.match(/^depthtex(\d)$/))) { tex = this.depth[+mm[1]]; mode = 1; }
    else if ((mm = m.match(/^shadowtex(\d)$/))) { tex = this.shadow ? this.shadow.depth[+mm[1]] : null; mode = 2; }
    else if ((mm = m.match(/^shadowcolor(\d)$/))) tex = this.shadow ? this.shadow.color[+mm[1]] : null;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const w = this.vw, h = this.vh, pw = Math.round(w * 0.38), ph = Math.round(m.startsWith('shadow') ? pw : h * 0.38);
    gl.viewport(w - pw - 8, h - ph - 8, pw, ph);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
    gl.useProgram(this.debugProg); this.curProg = null;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex || this.white); gl.bindSampler(0, null);
    gl.uniform1i(gl.getUniformLocation(this.debugProg, 'tex'), 0);
    gl.uniform1i(gl.getUniformLocation(this.debugProg, 'mode'), tex ? mode : 0);
    gl.uniform1f(gl.getUniformLocation(this.debugProg, 'near'), 0.05);
    gl.uniform1f(gl.getUniformLocation(this.debugProg, 'far'), this.F.far * 4);
    gl.bindVertexArray(this.quad.vao);
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_INT, 0);
  }
}
