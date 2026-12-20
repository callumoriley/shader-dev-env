// The Iris-style rendering pipeline: compiles a pack's programs, owns colortex/depthtex/shadow
// buffers, supplies uniforms, and runs the passes in Minecraft's order each frame.
'use strict';

// ---------------------------------------------------------------- program tables
const GBUFFER_FALLBACK = {
  gbuffers_basic: null, gbuffers_textured: 'gbuffers_basic', gbuffers_textured_lit: 'gbuffers_textured',
  gbuffers_skybasic: 'gbuffers_basic', gbuffers_skytextured: 'gbuffers_textured', gbuffers_clouds: 'gbuffers_textured',
  gbuffers_terrain: 'gbuffers_textured_lit', gbuffers_terrain_solid: 'gbuffers_terrain', gbuffers_terrain_cutout: 'gbuffers_terrain',
  gbuffers_water: 'gbuffers_terrain',
  shadow: null, shadow_solid: 'shadow', shadow_cutout: 'shadow', shadow_water: 'shadow',
};
const COMPOSITE_GROUPS = ['prepare', 'deferred', 'composite'];

// Formats the sandbox stores as half floats although the real format is normalized: writes get clamped (translate.js).
const EMULATED_NORMALIZED = { R16: 'unorm', RG16: 'unorm', RGB16: 'unorm', RGBA16: 'unorm',
  R8_SNORM: 'snorm', RGBA8_SNORM: 'snorm', RGBA16_SNORM: 'snorm', RGB16_SNORM: 'snorm' };
const FORMATS = { // OptiFine format name -> [internalFormat, format, type, needsFloatExt]
  R8: ['R8', 'RED', 'UNSIGNED_BYTE'], RG8: ['RG8', 'RG', 'UNSIGNED_BYTE'], RGB8: ['RGBA8', 'RGBA', 'UNSIGNED_BYTE'],
  RGBA8: ['RGBA8', 'RGBA', 'UNSIGNED_BYTE'], RGBA: ['RGBA8', 'RGBA', 'UNSIGNED_BYTE'], RGB: ['RGBA8', 'RGBA', 'UNSIGNED_BYTE'],
  RGB10_A2: ['RGB10_A2', 'RGBA', 'UNSIGNED_INT_2_10_10_10_REV'], RGB5_A1: ['RGBA8', 'RGBA', 'UNSIGNED_BYTE'],
  R11F_G11F_B10F: ['R11F_G11F_B10F', 'RGB', 'HALF_FLOAT', true],
  R16F: ['R16F', 'RED', 'HALF_FLOAT', true], RG16F: ['RG16F', 'RG', 'HALF_FLOAT', true],
  RGB16F: ['RGBA16F', 'RGBA', 'HALF_FLOAT', true], RGBA16F: ['RGBA16F', 'RGBA', 'HALF_FLOAT', true],
  R32F: ['R32F', 'RED', 'FLOAT', true], RG32F: ['RG32F', 'RG', 'FLOAT', true],
  RGB32F: ['RGBA32F', 'RGBA', 'FLOAT', true], RGBA32F: ['RGBA32F', 'RGBA', 'FLOAT', true],
  // 16-bit normalized formats aren't renderable in WebGL2; half floats hold the same 0..1 range well enough.
  R16: ['R16F', 'RED', 'HALF_FLOAT', true], RG16: ['RG16F', 'RG', 'HALF_FLOAT', true],
  RGB16: ['RGBA16F', 'RGBA', 'HALF_FLOAT', true], RGBA16: ['RGBA16F', 'RGBA', 'HALF_FLOAT', true],
  R8_SNORM: ['R16F', 'RED', 'HALF_FLOAT', true], RGBA8_SNORM: ['RGBA16F', 'RGBA', 'HALF_FLOAT', true],
  RGBA16_SNORM: ['RGBA16F', 'RGBA', 'HALF_FLOAT', true], RGB16_SNORM: ['RGBA16F', 'RGBA', 'HALF_FLOAT', true],
};
const LEGACY_BUFFER_NAMES = { gcolor: 0, gdepth: 1, gnormal: 2, composite: 3, gaux1: 4, gaux2: 5, gaux3: 6, gaux4: 7 };

class ShaderCompileError extends Error {
  constructor(program, errors, sources) { super(errors.map(e => e.message).join('\n')); this.program = program; this.errors = errors; this.sources = sources; }
}

let TEX_ID = 1;

// ---------------------------------------------------------------- compiling
const FIX_NOTES = {
  conv: ['info', 'auto-converted int → float (desktop GLSL allows the implicit conversion; WebGL doesn\'t). Iris accepts the original; writing e.g. 2.0 instead of 2, or float(i), is the portable form.'],
  seq: ['info', 'split a comma expression with a void call into separate statements (GLSL ES doesn\'t allow void operands of ","; NVIDIA does).'],
  const: ['warn', 'removed "const": its initializer isn\'t a constant expression. NVIDIA\'s driver accepts that, but strict compilers (AMD/Mesa, macOS, WebGL) reject it, so the pack may fail there too. Drop the "const" to make it portable.'],
};

// Compile one stage. When WebGL rejects code that desktop GLSL accepts, repair the offending lines and retry:
//  - a "const" whose initializer isn't constant (NVIDIA-only leniency): drop the const;
//  - a comma expression with a void call in it (also NVIDIA-only): split it into statements;
//  - implicit int -> float conversions: GlslFix types the statement and adds explicit conversions;
//    lines it can't handle get the older literal-rewriting fallback (floatifyLine).
function compileWithFixes(gl, type, src, preLines, map, ints, programName, stageName, notes) {
  let text = src;
  const fixedBy = {}, typerTried = new Set(), legacy = {}; // line -> note kind / tried / {level, base}
  for (let iter = 0; iter < 80; iter++) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, text);
    gl.compileShader(sh);
    if (gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      for (const [l, kind] of Object.entries(fixedBy)) {
        const loc = map[l - preLines - 1];
        if (loc) notes.push({ level: FIX_NOTES[kind][0], program: programName, file: loc.file, line: loc.line, message: FIX_NOTES[kind][1] });
      }
      return sh;
    }
    const log = gl.getShaderInfoLog(sh) || 'unknown compile error';
    gl.deleteShader(sh);
    const errs = [...log.matchAll(/ERROR:\s*\d+:(\d+):\s*(.*)/g)].map(m => ({ line: +m[1], msg: m[2] }));
    const userErrs = errs.filter(e => e.line > preLines);
    const lines = text.split('\n');
    let changed = false;

    for (const e of userErrs) {
      if (!/assigning non-constant to 'const/.test(e.msg) || fixedBy[e.line] === 'const') continue;
      const next = lines[e.line - 1].replace(/\bconst\s+/, '');
      if (next !== lines[e.line - 1]) { lines[e.line - 1] = next; fixedBy[e.line] = 'const'; changed = true; }
    }
    if (changed) { text = lines.join('\n'); continue; }

    for (const l of new Set(userErrs.filter(e => /sequence operator is not allowed for void/.test(e.msg)).map(e => e.line))) {
      if (fixedBy[l] === 'seq') continue;
      const next = GlslFix.splitVoidSequence(text, l);
      if (next !== text) { text = next; fixedBy[l] = 'seq'; changed = true; }
    }
    if (changed) continue;

    const conv = [...new Set(userErrs.filter(e => CONVERSION_ERR.test(e.msg)).map(e => e.line))];
    const fresh = conv.filter(l => !typerTried.has(l));
    if (fresh.length) {
      const r = GlslFix.fixLines(text, fresh);
      fresh.forEach(l => typerTried.add(l));
      for (const l of r.changed) { typerTried.add(l); fixedBy[l] = fixedBy[l] || 'conv'; }
      if (r.text !== text) { text = r.text; continue; }
    }
    for (const l of conv) {
      if (fixedBy[l] === 'conv' && !legacy[l]) continue; // GlslFix already handled this line; don't second-guess it
      const st = legacy[l] || (legacy[l] = { level: 0, base: lines[l - 1] });
      if (st.level >= 2) continue;
      st.level++;
      const next = floatifyLine(st.base, st.level, ints);
      if (next !== lines[l - 1]) { lines[l - 1] = next; fixedBy[l] = 'conv'; changed = true; }
    }
    if (changed) { text = lines.join('\n'); continue; }

    const list = (errs.length ? errs : [{ line: 0, msg: log }]).map(e => {
      const loc = map[e.line - preLines - 1];
      return { program: programName, stage: stageName, file: loc ? loc.file : '(generated preamble)', line: loc ? loc.line : e.line, message: e.msg.trim() };
    });
    throw new ShaderCompileError(programName, list, text);
  }
  throw new ShaderCompileError(programName, [{ program: programName, stage: stageName, file: '?', line: 0, message: 'too many automatic fixes; giving up' }], src);
}

// ---------------------------------------------------------------- the pipeline
class Pipeline {
  /**
   * R: Renderer (shared GL resources).  pack: ShaderPack or null for "no shaders" (vanilla).
   * log(level, message, loc?) is used for warnings and info.
   */
  constructor(R, pack, log) {
    this.R = R; this.gl = R.gl; this.pack = pack; this.log = log;
    this.programs = {}; this.notes = [];
    this.props = pack ? pack.properties('shaders.properties', STANDARD_MACROS) : new Map();
    this.blockIds = pack ? pack.blockIds(STANDARD_MACROS) : new Map();
    this.consts = {};
    this.compileAll();
    this.configure();
  }

  // ---- shaders.properties helpers
  prop(key) { return this.props.get(key); }
  programEnabled(name) { const v = this.prop(`program.${name}.enabled`) ?? this.prop(`program.world0/${name}.enabled`); return !(v && /^\s*false\s*$/.test(v)); }

  compileAll() {
    const pack = this.pack, names = [];
    if (pack) {
      for (const n of Object.keys(GBUFFER_FALLBACK)) names.push(n);
      for (const g of COMPOSITE_GROUPS) { names.push(g); for (let i = 1; i < 100; i++) names.push(g + i); }
      names.push('final');
    }
    const errors = [];
    const sourcesSeen = [], jobs = [];
    for (const name of names) {
      const found = pack.findProgram(name);
      if (!found) continue;
      if (found.incomplete) { this.log('warn', `${name}: has only ${found.vsh ? '.vsh' : '.fsh'}; a program needs both files, so it is skipped`); continue; }
      if (found.gsh) { this.log('error', `${name}: uses a geometry shader (${found.gsh}). WebGL2 has no geometry shaders, so this program is skipped and its fallback is used.`); continue; }
      if (!this.programEnabled(name)) { this.log('info', `${name}: disabled by shaders.properties`); continue; }
      const kind = name.startsWith('gbuffers_') ? 'gbuffers' : name.startsWith('shadow') ? 'shadow' : name === 'final' ? 'final' : 'composite';
      try {
        const v = pack.expand(found.vsh), f = pack.expand(found.fsh);
        sourcesSeen.push(v.text, f.text);
        jobs.push({ name, kind, v, f });
      } catch (e) {
        errors.push({ program: name, file: e.loc ? e.loc.file : '', line: e.loc ? e.loc.line : 0, message: e.message });
      }
    }
    // option consts (buffer formats...) first: compiling needs to know which buffers are normalized
    for (const t of sourcesSeen) Object.assign(this.consts, scanConsts(t));
    for (const { name, kind, v, f } of jobs) {
      try {
        this.programs[name] = this.compile(name, kind, v, f);
      } catch (e) {
        if (e instanceof ShaderCompileError) errors.push(...e.errors.map(x => ({ ...x, generated: e.sources })));
        else errors.push({ program: name, file: e.loc ? e.loc.file : '', line: e.loc ? e.loc.line : 0, message: e.message });
      }
    }
    for (const n of ['vanilla_textured', 'vanilla_basic', 'final']) {
      const mk = ext => { const text = BUILTIN[n + ext]; return { text, map: text.split('\n').map((_, i) => ({ file: 'builtin/' + n + ext, line: i + 1 })) }; };
      this.programs['builtin:' + n] = this.compile('builtin:' + n, n === 'final' ? 'final' : 'gbuffers', mk('.vsh'), mk('.fsh'));
    }
    if (errors.length) { this.destroy(); throw new ShaderCompileError('pack', errors, ''); }
  }

  // colortex<i>Format, also under its legacy name (gaux3Format...)
  colortexFormat(i) {
    let f;
    for (const nm of ['colortex' + i, ...Object.entries(LEGACY_BUFFER_NAMES).filter(([, v]) => v === i).map(([k]) => k)])
      if (this.consts[nm + 'Format']) f = this.consts[nm + 'Format'];
    return f;
  }
  // 'unorm' / 'snorm' if writes from a program of this kind to buffer i must be clamped (see EMULATED_NORMALIZED)
  normalizedMode(kind, i) {
    if (i === undefined || i < 0) return null;
    const c = this.consts;
    const f = kind === 'shadow' ? (i === 0 ? c.shadowcolor0Format || c.shadowcolorFormat : i === 1 ? c.shadowcolor1Format : null)
      : kind === 'gbuffers' || kind === 'composite' ? this.colortexFormat(i) : null;
    return EMULATED_NORMALIZED[f] || null;
  }

  compile(name, kind, v, f) {
    const gl = this.gl;
    const tr = translateProgram(v.text, f.text, { name, kind, alphaTest: kind === 'gbuffers' || kind === 'shadow',
      clampFor: i => this.normalizedMode(kind, i) });
    for (const w of tr.warnings) this.log('info', `${name}: ${w}`);
    const vs = compileWithFixes(gl, gl.VERTEX_SHADER, tr.vs, tr.vsPreLines, v.map, tr.intIdents.vertex, name, 'vertex', this.notes);
    const fs = compileWithFixes(gl, gl.FRAGMENT_SHADER, tr.fs, tr.fsPreLines, f.map, tr.intIdents.fragment, name, 'fragment', this.notes);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs); gl.attachShader(prog, fs);
    for (const [n, loc] of Object.entries(ATTRIB_LOCATIONS)) gl.bindAttribLocation(prog, loc, n);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog);
      throw new ShaderCompileError(name, [{ program: name, stage: 'link', file: v.map[0]?.file || name, line: 0, message: 'link failed: ' + log }], tr.vs + '\n\n// ---- fragment ----\n' + tr.fs);
    }
    gl.deleteShader(vs); gl.deleteShader(fs);
    return this.introspect(name, kind, prog, tr, v, f);
  }

  introspect(name, kind, prog, tr, v, f) {
    const gl = this.gl, P = { name, kind, prog, tr, uniforms: [], perDraw: [], samplers: [], src: { vs: tr.vs, fs: tr.fs } };
    P.isCore = tr.versions.vs.profile === 'core' || /\bvaPosition\b/.test(v.text);
    // which colortex/shadowcolor each output location writes to
    let targets = tr.dirs.renderTargets || tr.dirs.drawBuffers;
    const maxLoc = tr.outputs.reduce((m, o) => Math.max(m, o.location), -1);
    if (!targets) targets = [...Array(maxLoc + 1).keys()];
    P.targets = []; // [location] -> buffer index or -1
    for (let loc = 0; loc <= maxLoc; loc++) P.targets[loc] = tr.outputs.some(o => o.location === loc) && targets[loc] !== undefined ? targets[loc] : -1;
    P.written = new Set(P.targets.filter(t => t >= 0));

    const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
    gl.useProgram(prog);
    let unit = 1;
    const samplerTypes = [gl.SAMPLER_2D, gl.SAMPLER_2D_SHADOW, gl.SAMPLER_3D, gl.SAMPLER_CUBE, gl.INT_SAMPLER_2D, gl.UNSIGNED_INT_SAMPLER_2D];
    const usesWaterShadow = /\bwatershadow\b/.test(tr.fs + tr.vs);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(prog, i), loc = gl.getUniformLocation(prog, info.name);
      if (samplerTypes.includes(info.type)) {
        const desc = this.resolveSampler(info.name, kind, usesWaterShadow);
        if (!desc) { this.log('warn', `${name}: sampler "${info.name}" isn't something this sandbox provides (it reads texture unit 0)`); continue; }
        if (info.type === gl.SAMPLER_3D || info.type === gl.SAMPLER_CUBE) { this.log('warn', `${name}: ${info.name} is not a 2D sampler; unsupported`); continue; }
        gl.uniform1i(loc, unit);
        P.samplers.push({ name: info.name, unit, desc, shadow: info.type === gl.SAMPLER_2D_SHADOW });
        unit++;
        continue;
      }
      const base = info.name.replace(/\[0\]$/, '');
      const provider = UNIFORMS[base];
      if (!provider) { if (!base.startsWith('iris_')) this.log('warn', `${name}: uniform "${base}" isn't provided by the sandbox (stays 0)`); else this.log('warn', `${name}: internal uniform ${base} missing`); continue; }
      const u = { name: base, loc, type: info.type, size: info.size, get: provider };
      (PER_DRAW.has(base) ? P.perDraw : P.uniforms).push(u);
    }
    return P;
  }

  resolveSampler(raw, kind, usesWaterShadow) {
    const nm = raw.replace(/^iris_/, '');
    const geo = kind === 'gbuffers' || kind === 'shadow';
    if (['texture', 'gtexture', 'tex'].includes(nm)) return geo ? { t: 'atlas' } : { t: 'colortex', i: 0 };
    if (nm === 'lightmap') return { t: 'lightmap' };
    if (nm === 'normals') return geo ? { t: 'normals' } : { t: 'colortex', i: 2 };
    if (nm === 'specular') return geo ? { t: 'specular' } : null;
    let m;
    if ((m = nm.match(/^colortex(\d+)$/))) return { t: 'colortex', i: +m[1] };
    if (nm in LEGACY_BUFFER_NAMES) return { t: 'colortex', i: LEGACY_BUFFER_NAMES[nm] };
    if (nm === 'depthtex0' || nm === 'gdepthtex') return { t: 'depth', i: 0 };
    if (nm === 'depthtex1') return { t: 'depth', i: 1 };
    if (nm === 'depthtex2') return { t: 'depth', i: 2 };
    if (nm === 'shadowtex0' || nm === 'watershadow') return { t: 'shadowtex', i: 0 };
    if (nm === 'shadow') return { t: 'shadowtex', i: usesWaterShadow ? 1 : 0 };
    if (nm === 'shadowtex1') return { t: 'shadowtex', i: 1 };
    if (nm === 'shadowcolor' || nm === 'shadowcolor0') return { t: 'shadowcolor', i: 0 };
    if (nm === 'shadowcolor1') return { t: 'shadowcolor', i: 1 };
    if (nm === 'noisetex') return { t: 'noise' };
    return null;
  }

  // ---- read option consts + properties into concrete settings
  configure() {
    const c = this.consts, num = (k, d) => (c[k] !== undefined && !isNaN(parseFloat(c[k])) ? parseFloat(c[k]) : d);
    const bool = (k, d) => (c[k] === undefined ? d : c[k] === 'true');
    this.hasShadow = !!(this.programs.shadow || this.programs.shadow_solid || this.programs.shadow_cutout);
    this.shadowRes = Math.min(4096, num('shadowMapResolution', 1024));
    this.shadowDistance = num('shadowDistance', 160);
    this.sunPathRotation = num('sunPathRotation', 0);
    this.shadowIntervalSize = num('shadowIntervalSize', 2);
    this.shadowHardwareFiltering = bool('shadowHardwareFiltering', false) || bool('shadowHardwareFiltering0', false);
    this.ambientOcclusionLevel = num('ambientOcclusionLevel', 1);
    this.noiseRes = num('noiseTextureResolution', 256);
    this.eyeBrightnessHalflife = num('eyeBrightnessHalflife', 10);
    this.centerDepthHalflife = num('centerDepthHalflife', 1);
    this.wetnessHalflife = num('wetnessHalflife', 600);
    this.drynessHalflife = num('drynessHalflife', 200);
    this.formats = {}; this.clear = {}; this.clearColor = {}; this.mipmap = {};
    for (let i = 0; i < 16; i++) {
      const names = ['colortex' + i, ...Object.entries(LEGACY_BUFFER_NAMES).filter(([, v]) => v === i).map(([k]) => k)];
      for (const nm of names) {
        if (c[nm + 'Format']) this.formats[i] = c[nm + 'Format'];
        if (c[nm + 'Clear'] !== undefined) this.clear[i] = c[nm + 'Clear'] !== 'false';
        if (c[nm + 'ClearColor']) { const v = c[nm + 'ClearColor'].match(/[-\d.]+/g); if (v) this.clearColor[i] = v.map(Number).concat([1, 1, 1, 1]).slice(0, 4); }
        if (c[nm + 'MipmapEnabled'] === 'true') this.mipmap[i] = true;
      }
    }
    this.shadowFormats = { 0: c.shadowcolor0Format || c.shadowcolorFormat, 1: c.shadowcolor1Format };
    this.shadowColorNearest = { 0: bool('shadowcolor0Nearest', false) || bool('shadowcolorNearest', false), 1: bool('shadowcolor1Nearest', false) };
    for (const [k, v] of Object.entries(this.formats)) if (!FORMATS[v]) this.log('warn', `colortex${k}Format = ${v} isn't supported here; using RGBA16F`);
    // properties
    const p = k => (this.prop(k) || '').trim().toLowerCase();
    this.drawSun = p('sun') !== 'false'; this.drawMoon = p('moon') !== 'false';
    this.clouds = p('clouds') !== 'off';
    this.oldLighting = !this.pack || p('oldLighting') === 'true';
    for (const k of this.props.keys()) if (/^(uniform|variable)\./.test(k)) { this.log('warn', `shaders.properties: custom uniforms ("${k}") aren't supported by the sandbox yet`); break; }
    // composite list
    this.passes = {};
    for (const g of COMPOSITE_GROUPS) {
      this.passes[g] = [];
      if (this.programs[g]) this.passes[g].push(g);
      for (let i = 1; i < 100; i++) if (this.programs[g + i]) this.passes[g].push(g + i);
    }
    this.finalProgram = this.programs.final || this.programs['builtin:final'];
  }

  // resolve the program for a geometry type, walking the fallback chain; null -> built-in
  resolve(name, builtin = 'vanilla_textured') {
    for (let n = name; n; n = GBUFFER_FALLBACK[n]) if (this.programs[n]) return this.programs[n];
    return name.startsWith('shadow') ? null : this.programs['builtin:' + builtin];
  }

  blendFor(programName, fallback) {
    const v = this.prop('blend.' + programName);
    if (!v) return fallback;
    if (/^\s*off\s*$/i.test(v)) return null;
    const parts = v.trim().split(/\s+/);
    return parts.length === 4 ? parts : fallback;
  }
  alphaFor(programName, fallback) {
    const v = this.prop('alphaTest.' + programName);
    if (!v) return fallback;
    if (/^\s*off\s*$/i.test(v)) return -1;
    const m = v.match(/([\d.]+)/); return m ? +m[1] : fallback;
  }

  destroy() {
    for (const P of Object.values(this.programs)) this.gl.deleteProgram(P.prog);
  }
}

// ---------------------------------------------------------------- uniforms
// Each provider gets (F = frame state, D = draw state). Values: number, or array (vec/mat).
const PER_DRAW = new Set(['iris_ModelViewMatrix', 'iris_ProjectionMatrix', 'iris_ModelViewProjectionMatrix', 'iris_NormalMatrix',
  'iris_TextureMatrix', 'iris_ModelViewMatrixInverse', 'iris_ProjectionMatrixInverse', 'modelViewMatrix', 'modelViewMatrixInverse',
  'projectionMatrix', 'projectionMatrixInverse', 'normalMatrix', 'textureMatrix', 'chunkOffset', 'renderStage', 'iris_alphaTestRef',
  'alphaTestRef', 'iris_Fog.color', 'iris_Fog.density', 'iris_Fog.start', 'iris_Fog.end', 'iris_Fog.scale', 'fogStart', 'fogEnd',
  'entityId', 'blockEntityId', 'entityColor', 'fogMode', 'fogDensity']);
const LIGHTMAP_MATRIX = (() => { const m = M4.identity(); m[0] = m[5] = m[10] = 1 / 256; m[12] = m[13] = m[14] = 8 / 256; return m; })();

const UNIFORMS = {
  // compatibility-profile matrices (per draw)
  iris_ModelViewMatrix: (F, D) => D.mv, iris_ProjectionMatrix: (F, D) => D.proj,
  iris_ModelViewProjectionMatrix: (F, D) => M4.mul(D.proj, D.mv), iris_NormalMatrix: (F, D) => M4.normalMatrix(D.mv),
  iris_TextureMatrix: (F, D) => { const a = new Float32Array(48); a.set(M4.identity(), 0); a.set(LIGHTMAP_MATRIX, 16); a.set(LIGHTMAP_MATRIX, 32); return a; },
  iris_ModelViewMatrixInverse: (F, D) => M4.invert(D.mv), iris_ProjectionMatrixInverse: (F, D) => M4.invert(D.proj),
  iris_alphaTestRef: (F, D) => D.alphaRef, alphaTestRef: (F, D) => Math.max(0, D.alphaRef),
  'iris_Fog.color': F => [...F.fogColor, 1], 'iris_Fog.density': (F, D) => D.fogDensity,
  'iris_Fog.start': (F, D) => D.fogStart, 'iris_Fog.end': (F, D) => D.fogEnd, 'iris_Fog.scale': (F, D) => 1 / Math.max(1e-4, D.fogEnd - D.fogStart),
  // core-profile (Iris) matrices
  modelViewMatrix: (F, D) => D.mvCore, modelViewMatrixInverse: (F, D) => M4.invert(D.mvCore), projectionMatrix: (F, D) => D.proj,
  projectionMatrixInverse: (F, D) => M4.invert(D.proj), normalMatrix: (F, D) => M4.normalMatrix(D.mvCore), textureMatrix: () => M4.identity(),
  chunkOffset: (F, D) => D.chunkOffset,
  // per-draw state
  renderStage: (F, D) => D.stage, entityId: () => -1, blockEntityId: () => -1, entityColor: () => [0, 0, 0, 0],
  fogStart: (F, D) => D.fogStart, fogEnd: (F, D) => D.fogEnd, fogMode: (F, D) => D.fogMode, fogDensity: (F, D) => D.fogDensity,
  fogShape: () => 1, currentRenderedItemId: () => 0,
  // camera / matrices
  gbufferModelView: F => F.view, gbufferModelViewInverse: F => F.viewInv, gbufferProjection: F => F.proj,
  gbufferProjectionInverse: F => F.projInv, gbufferPreviousModelView: F => F.prevView, gbufferPreviousProjection: F => F.prevProj,
  shadowModelView: F => F.shadowMV, shadowModelViewInverse: F => F.shadowMVInv, shadowProjection: F => F.shadowProj,
  shadowProjectionInverse: F => F.shadowProjInv,
  cameraPosition: F => F.cam, previousCameraPosition: F => F.prevCam, eyePosition: F => F.cam, relativeEyePosition: () => [0, 0, 0],
  cameraPositionInt: F => F.cam.map(Math.floor), cameraPositionFract: F => F.cam.map(v => v - Math.floor(v)),
  previousCameraPositionInt: F => F.prevCam.map(Math.floor), previousCameraPositionFract: F => F.prevCam.map(v => v - Math.floor(v)),
  playerLookVector: F => F.look, playerBodyVector: F => F.look, eyeAltitude: F => F.cam[1],
  viewWidth: F => F.vw, viewHeight: F => F.vh, aspectRatio: F => F.vw / F.vh, near: () => 0.05, far: F => F.far,
  // time & celestial
  worldTime: F => F.worldTime, worldDay: F => F.worldDay, moonPhase: F => F.moonPhase,
  sunAngle: F => F.sunAngle, shadowAngle: F => F.shadowAngle, sunPosition: F => F.sunPos, moonPosition: F => F.moonPos,
  shadowLightPosition: F => F.shadowLightPos, upPosition: F => F.upPos,
  frameCounter: F => F.frameCounter, frameTime: F => F.frameTime, frameTimeCounter: F => F.frameTimeCounter,
  currentDate: () => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()]; },
  currentTime: () => { const d = new Date(); return [d.getHours(), d.getMinutes(), d.getSeconds()]; },
  // environment
  skyColor: F => F.skyColor, fogColor: F => F.fogColor, rainStrength: F => F.rain, wetness: F => F.wetness,
  thunderStrength: () => 0, isEyeInWater: F => F.inWater, eyeBrightness: F => F.eyeBrightness,
  eyeBrightnessSmooth: F => F.eyeBrightnessSmooth, centerDepthSmooth: F => F.centerDepth,
  blindness: () => 0, nightVision: F => F.nightVision, darknessFactor: () => 0, darknessLightFactor: () => 0,
  screenBrightness: () => 1, hideGUI: () => 0, playerMood: () => 0, constantMood: () => 0,
  heldItemId: () => -1, heldItemId2: () => -1, heldBlockLightValue: () => 0, heldBlockLightValue2: () => 0,
  lightningBoltPosition: () => [0, 0, 0, 0], biome: () => 1, biome_category: () => 1, biome_precipitation: () => 1,
  temperature: () => 0.8, rainfall: () => 0.4, is_on_ground: () => 0, is_sneaking: () => 0, is_sprinting: () => 0,
  ambientLight: () => 0, bossBattle: () => 0, dimension: () => 0,
  atlasSize: () => [ATLAS_SIZE, ATLAS_SIZE], terrainTextureSize: () => [ATLAS_SIZE, ATLAS_SIZE], terrainIconSize: () => TILE,
};
