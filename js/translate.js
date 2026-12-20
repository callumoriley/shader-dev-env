// Translates OptiFine/Iris-style desktop GLSL (usually "#version 120" compatibility profile,
// sometimes "#version 330 core" with Iris' vaPosition attributes) into GLSL ES 3.00 for WebGL2.
//
// The rule: line N of the expanded user source stays on line (preambleLines + N) of the output,
// so compiler errors can be mapped back to the original file and line.
'use strict';

const STANDARD_MACROS = {
  MC_VERSION: '12101', MC_GL_VERSION: '330', MC_GLSL_VERSION: '330', IS_IRIS: '', IRIS_VERSION: '10800',
  MC_OS_LINUX: '', MC_GL_VENDOR_OTHER: '', MC_GL_RENDERER_OTHER: '', MC_MIPMAP_LEVEL: '4',
  MC_RENDER_QUALITY: '1.0', MC_SHADOW_QUALITY: '1.0', MC_NORMAL_MAP: '', MC_SPECULAR_MAP: '',
  MC_HAND_DEPTH: '0.125', MAX_COLOR_BUFFERS: '16', IRIS_SANDBOX: '',
};
const RENDER_STAGES = ['NONE', 'SKY', 'SUNSET', 'CUSTOM_SKY', 'SUN', 'MOON', 'STARS', 'VOID', 'TERRAIN_SOLID',
  'TERRAIN_CUTOUT_MIPPED', 'TERRAIN_CUTOUT', 'ENTITIES', 'BLOCK_ENTITIES', 'DESTROY', 'OUTLINE', 'DEBUG', 'HAND_SOLID',
  'TERRAIN_TRANSLUCENT', 'TRIPWIRE', 'PARTICLES', 'CLOUDS', 'RAIN_SNOW', 'WORLD_BORDER', 'HAND_TRANSLUCENT'];
RENDER_STAGES.forEach((s, i) => STANDARD_MACROS['MC_RENDER_STAGE_' + s] = String(i));

// Fixed attribute locations, shared by every vertex array in the sandbox (see world.js VFMT)
const ATTRIB_LOCATIONS = {
  iris_Vertex: 0, vaPosition: 0, iris_Color: 1, vaColor: 1, iris_MultiTexCoord0: 2, vaUV0: 2,
  iris_MultiTexCoord1: 3, iris_Normal: 4, vaNormal: 4, mc_Entity: 5, mc_midTexCoord: 6, at_tangent: 7,
  at_midBlock: 8, iris_MultiTexCoord2: 9, vaUV1: 10, vaUV2: 11, iris_MultiTexCoord3: 12,
};

// Words that are legal names in desktop GLSL 1.20 but reserved in GLSL ES 3.00
const RESERVED_ES = ['sample', 'filter', 'input', 'output', 'common', 'partition', 'active', 'half', 'fixed', 'superp',
  'resource', 'patch', 'cast', 'sizeof', 'namespace', 'using', 'union', 'enum', 'class', 'template', 'this', 'goto',
  'inline', 'noinline', 'public', 'static', 'extern', 'external', 'interface', 'long', 'short', 'unsigned', 'hvec2',
  'hvec3', 'hvec4', 'fvec2', 'fvec3', 'fvec4', 'buffer', 'shared', 'coherent', 'restrict', 'readonly', 'writeonly', 'atomic_uint'];

// gl_* built-ins of the compatibility profile -> sandbox replacements
const COMPAT_UNIFORMS = {
  gl_ModelViewMatrixInverse: 'iris_ModelViewMatrixInverse', gl_ProjectionMatrixInverse: 'iris_ProjectionMatrixInverse',
  gl_ModelViewProjectionMatrix: 'iris_ModelViewProjectionMatrix', gl_ModelViewMatrix: 'iris_ModelViewMatrix',
  gl_ProjectionMatrix: 'iris_ProjectionMatrix', gl_NormalMatrix: 'iris_NormalMatrix', gl_TextureMatrix: 'iris_TextureMatrix',
  gl_Fog: 'iris_Fog',
};
const UNIFORM_DECLS = {
  iris_ModelViewMatrix: 'uniform mat4 iris_ModelViewMatrix;', iris_ProjectionMatrix: 'uniform mat4 iris_ProjectionMatrix;',
  iris_ModelViewProjectionMatrix: 'uniform mat4 iris_ModelViewProjectionMatrix;', iris_NormalMatrix: 'uniform mat3 iris_NormalMatrix;',
  iris_TextureMatrix: 'uniform mat4 iris_TextureMatrix[3];', iris_ModelViewMatrixInverse: 'uniform mat4 iris_ModelViewMatrixInverse;',
  iris_ProjectionMatrixInverse: 'uniform mat4 iris_ProjectionMatrixInverse;',
  iris_Fog: 'struct iris_FogParameters { vec4 color; float density; float start; float end; float scale; }; uniform iris_FogParameters iris_Fog;',
};
const TEXTURE_FUNCS = [
  ['texture2DGradARB', 'textureGrad'], ['texture2DGrad', 'textureGrad'], ['texture2DLodEXT', 'textureLod'],
  ['texture2DProjLod', 'textureProjLod'], ['texture2DProj', 'textureProj'], ['texture2DLod', 'textureLod'], ['texture2D', 'texture'],
  ['texture3DLod', 'textureLod'], ['texture3D', 'texture'], ['textureCubeLod', 'textureLod'], ['textureCube', 'texture'],
  ['shadow2DLod', 'iris_shadow2DLod'], ['shadow2D', 'iris_shadow2D'], ['texelFetch2D', 'texelFetch'], ['texelFetch3D', 'texelFetch'],
  ['textureSize2D', 'textureSize'],
];

// iris_unorm / iris_snorm: clamp like a write to a normalized texture, NaN -> 0 (selected without arithmetic,
// so a NaN can't leak through). One line, because preamble entries must each be a single line.
const NORMALIZED_HELPERS = ['float', 'vec2', 'vec3', 'vec4'].map(t => (t === 'float'
  ? 'float iris_unorm(float v) { return v > 0.0 ? min(v, 1.0) : 0.0; } float iris_snorm(float v) { return abs(v) >= 0.0 ? clamp(v, -1.0, 1.0) : 0.0; }'
  : `${t} iris_unorm(${t} v) { return mix(${t}(0.0), min(v, ${t}(1.0)), greaterThan(v, ${t}(0.0))); } ` +
    `${t} iris_snorm(${t} v) { return mix(${t}(0.0), clamp(v, -1.0, 1.0), greaterThanEqual(abs(v), ${t}(0.0))); }`)).join(' ');

// Replace comments with whitespace, keeping newlines (and therefore line numbers).
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, m => m.replace(/[^\n]/g, ' '));
}

// Read OptiFine "directives" that live in comments or const declarations.
function scanDirectives(rawText) {
  const d = { drawBuffers: null, renderTargets: null };
  let m;
  const re1 = /\/\*\s*DRAWBUFFERS\s*:\s*([0-9A-Fa-f]+)\s*\*\//g;
  while ((m = re1.exec(rawText))) d.drawBuffers = m[1].split('').map(c => parseInt(c, 16));
  const re2 = /\/\*\s*RENDERTARGETS\s*:\s*([\d,\s]+?)\s*\*\//g;
  while ((m = re2.exec(rawText))) d.renderTargets = m[1].split(',').map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n));
  return d;
}

// Collect "const <type> <name> = <value>;" option directives, resolving simple #define macros.
function scanConsts(rawText) {
  const defines = {};
  let m;
  const reDef = /^[ \t]*#define[ \t]+(\w+)[ \t]+([^\s/]+)/gm;
  while ((m = reDef.exec(rawText))) defines[m[1]] = m[2];
  const consts = {};
  const re = /const\s+(int|float|bool|vec4|vec3)\s+(\w+)\s*=\s*([^;]+);/g;
  while ((m = re.exec(rawText))) {
    let v = m[3].trim();
    for (let i = 0; i < 4 && defines[v] !== undefined; i++) v = defines[v];
    consts[m[2]] = v;
  }
  return consts;
}

function parseVersion(text) {
  const m = text.match(/^[ \t]*#version[ \t]+(\d+)[ \t]*(\w+)?/m);
  return m ? { version: +m[1], profile: m[2] || (+m[1] >= 150 ? 'core' : 'compatibility') } : { version: 110, profile: 'compatibility' };
}

/**
 * Translate one program (vertex + fragment, already #include-expanded).
 * opts: { name, kind: 'gbuffers'|'shadow'|'composite'|'final'|'builtin', alphaTest: bool,
 *         clampFor?: buffer index -> 'unorm' | 'snorm' | null  (see "normalized formats" below) }
 * returns { vs, fs, vsPre, fsPre, outputs:[{location, name, type}], drawBuffers, intIdents:{vs,fs}, warnings }
 */
function translateProgram(vsText, fsText, opts) {
  const warnings = [];
  const vInfo = parseVersion(vsText), fInfo = parseVersion(fsText);
  const dirs = scanDirectives(fsText);

  const prep = (text, info, stage) => {
    let t = GlslFix.removeStraySemicolons(stripComments(text));
    t = t.replace(/^[ \t]*#version[^\n]*/m, '');
    t = t.replace(/^[ \t]*#extension[^\n]*/gm, m => { warnings.push(`${stage}: ignored "${m.trim()}" (not needed in WebGL2)`); return ''; });
    // float suffixes (1.0f) are not allowed in GLSL ES 3.00
    t = t.replace(/(\b\d+\.\d*|\.\d+|\b\d+)([eE][+-]?\d+)?[fF]\b/g, (s, a, e) => (/[.eE]/.test(a + (e || '')) ? a + (e || '') : a + '.0'));
    // 'texture' is an ordinary identifier in #version 120 (often the atlas sampler), but a function later.
    // Packs written for 130+ still often declare "uniform sampler2D texture;" and call texture2D(texture, ...);
    // desktop GLSL lets the variable hide the function. Rename it before texture2D() becomes texture().
    if (info.version < 130 || /\b[iu]?sampler\w*\s+texture\b/.test(t)) t = t.replace(/\btexture\b/g, 'iris_texture');
    for (const w of RESERVED_ES) t = t.replace(new RegExp('\\b' + w + '\\b', 'g'), 'iris_kw_' + w);
    for (const [a, b] of TEXTURE_FUNCS) t = t.replace(new RegExp('\\b' + a + '\\s*\\(', 'g'), b + '(');
    for (const [a, b] of Object.entries(COMPAT_UNIFORMS)) t = t.replace(new RegExp('\\b' + a + '\\b', 'g'), b);
    t = t.replace(/\bgl_TexCoord\b/g, 'iris_TexCoord').replace(/\bgl_FogFragCoord\b/g, 'iris_FogFragCoord');
    if (stage === 'vertex') {
      t = t.replace(/\bftransform\s*\(\s*\)/g, '(iris_ModelViewProjectionMatrix * iris_Vertex)');
      t = t.replace(/\bgl_Vertex\b/g, 'iris_Vertex').replace(/\bgl_Color\b/g, 'iris_Color').replace(/\bgl_Normal\b/g, 'iris_Normal')
        .replace(/\bgl_MultiTexCoord([0-3])\b/g, 'iris_MultiTexCoord$1')
        .replace(/\bgl_(FrontColor|BackColor)\b/g, 'iris_FrontColor').replace(/\bgl_(FrontSecondaryColor|BackSecondaryColor)\b/g, 'iris_SecondaryColor');
      t = t.replace(/\battribute\b/g, 'in').replace(/\bvarying\b/g, 'out');
    } else {
      t = t.replace(/\bgl_Color\b/g, 'iris_FrontColor').replace(/\bgl_SecondaryColor\b/g, 'iris_SecondaryColor');
      t = t.replace(/\bvarying\b/g, 'in');
      t = t.replace(/\bgl_FragColor\b/g, 'iris_FragData0');
      t = t.replace(/\bgl_FragData\s*\[\s*(\d+)\s*\]/g, 'iris_FragData$1');
      if (/\bgl_FragData\b/.test(t)) throw new ShaderError('gl_FragData must be indexed with a constant number in this sandbox (e.g. gl_FragData[1])');
    }
    return t;
  };

  let vs = prep(vsText, vInfo, 'vertex');
  let fs = prep(fsText, fInfo, 'fragment');
  const used = (src, id) => new RegExp('\\b' + id + '\\b').test(src);

  // ---- vertex preamble
  const common = [
    '#version 300 es',
    ...Object.entries(STANDARD_MACROS).map(([k, v]) => `#define ${k} ${v}`.trimEnd()),
    'precision highp float;', 'precision highp int;', 'precision highp sampler2D;', 'precision highp sampler2DShadow;',
    'precision highp sampler3D;', 'precision highp isampler2D;', 'precision highp usampler2D;', 'precision highp samplerCube;',
  ];
  const vsPre = [...common];
  for (const [id, decl] of Object.entries(UNIFORM_DECLS)) if (used(vs, id)) vsPre.push(decl);
  const attrs = { iris_Vertex: 'vec4', iris_Color: 'vec4', iris_Normal: 'vec3', iris_MultiTexCoord0: 'vec4', iris_MultiTexCoord1: 'vec4', iris_MultiTexCoord2: 'vec4', iris_MultiTexCoord3: 'vec4' };
  for (const [id, type] of Object.entries(attrs)) if (used(vs, id)) vsPre.push(`in ${type} ${id};`);
  const varyings = [['iris_FrontColor', 'vec4'], ['iris_SecondaryColor', 'vec4'], ['iris_TexCoord', 'vec4', '[4]'], ['iris_FogFragCoord', 'float']];
  for (const [id, type, arr = ''] of varyings) if (used(vs, id) || used(fs, id)) vsPre.push(`out ${type} ${id}${arr};`);

  // ---- fragment preamble
  const fsPre = [...common];
  for (const [id, decl] of Object.entries(UNIFORM_DECLS)) if (used(fs, id)) fsPre.push(decl);
  for (const [id, type, arr = ''] of varyings) if (used(fs, id)) fsPre.push(`in ${type} ${id}${arr};`);
  const shadowHelpers = 'vec4 iris_shadow2D(sampler2DShadow s, vec3 c) { return vec4(texture(s, c)); } vec4 iris_shadow2DLod(sampler2DShadow s, vec3 c, float l) { return vec4(texture(s, c)); }';
  if (used(fs, 'iris_shadow2D') || used(fs, 'iris_shadow2DLod')) fsPre.push(shadowHelpers);
  if (used(vs, 'iris_shadow2D') || used(vs, 'iris_shadow2DLod')) vsPre.push(shadowHelpers.replace(/texture\(s, c\)\)/g, 'textureLod(s, c, 0.0))'));

  // ---- fragment outputs
  const outputs = [];
  const compatOuts = [...new Set([...fs.matchAll(/\biris_FragData(\d+)\b/g)].map(m => +m[1]))].sort((a, b) => a - b);
  for (const i of compatOuts) { fsPre.push(`layout(location = ${i}) out vec4 iris_FragData${i};`); outputs.push({ location: i, name: 'iris_FragData' + i, type: 'vec4' }); }
  // user-declared "out vec4 foo;" (core-style). Add locations in declaration order where missing.
  let auto = 0;
  fs = fs.replace(/^([ \t]*)(layout\s*\(([^)]*)\)\s*)?out\s+(\w+)\s+(\w+)\s*;/gm, (all, ind, lay, layInner, type, name) => {
    let loc = lay && /location\s*=\s*(\d+)/.exec(layInner);
    loc = loc ? +loc[1] : auto;
    auto = loc + 1;
    outputs.push({ location: loc, name, type });
    return `${ind}layout(location = ${loc}) out ${type} ${name};`;
  });

  // Alpha test: the fixed-function pipeline discarded pixels with alpha < 0.1 for cutout geometry
  // (leaves, grass). Iris injects this into compatibility-profile gbuffers programs; so do we.
  let fsPost = '';
  if (opts.alphaTest && compatOuts.includes(0) && fInfo.profile !== 'core') {
    fs = fs.replace(/\bvoid\s+main\s*\(\s*(void)?\s*\)/, 'void iris_user_main()');
    fsPre.push('uniform float iris_alphaTestRef;');
    fsPost = '\nvoid main() { iris_user_main(); if (iris_FragData0.a < iris_alphaTestRef) discard; }\n';
  }

  // Normalized formats: WebGL2 can't render to 16-bit normalized (RGBA16...) or SNORM textures, so the
  // sandbox stores those buffers as half floats. A real GPU clamps every write to such a buffer to
  // 0..1 (or -1..1) and stores NaN as 0, and packs rely on it. So clamp those outputs the same way.
  const targetList = dirs.renderTargets || dirs.drawBuffers;
  const clamps = !opts.clampFor ? [] : outputs
    .map(o => ({ ...o, mode: opts.clampFor(targetList ? targetList[o.location] : o.location) }))
    .filter(o => o.mode && /^(float|vec[234])$/.test(o.type));
  if (clamps.length && (fsPost || /\bvoid\s+main\s*\(\s*(void)?\s*\)/.test(fs))) {
    if (!fsPost) {
      fs = fs.replace(/\bvoid\s+main\s*\(\s*(void)?\s*\)/, 'void iris_user_main()');
      fsPost = '\nvoid main() { iris_user_main(); }\n';
    }
    fsPre.push(NORMALIZED_HELPERS);
    fsPost = fsPost.replace(/\s*\}\n$/, clamps.map(o => ` ${o.name} = iris_${o.mode}(${o.name});`).join('') + ' }\n');
  }

  // Collect int-typed globals for the implicit int->float fixer (in compile step)
  const intIdents = src => {
    const s = new Set();
    for (const m of src.matchAll(/\b(?:uniform\s+|const\s+)?(int|ivec2|ivec3|ivec4)\s+(\w+)\s*(?:=|;|,)/g)) s.add(m[2] + ':' + m[1]);
    return s;
  };
  return {
    vs: vsPre.join('\n') + '\n' + vs, fs: fsPre.join('\n') + '\n' + fs + fsPost,
    vsPreLines: vsPre.length, fsPreLines: fsPre.length,
    outputs, dirs, versions: { vs: vInfo, fs: fInfo }, warnings,
    intIdents: { vertex: intIdents(vs), fragment: intIdents(fs) },
  };
}

// ---------------------------------------------------------------- implicit conversion fixer
// Desktop GLSL silently converts int -> float ("float x = 1;", "1.0 / shadowMapResolution").
// GLSL ES does not. When WebGL rejects a statement for a type mismatch, GlslFix (glslfix.js) types the
// statement and inserts exactly the conversions desktop GLSL would have made. If it can't make sense of
// a line, this blunter fallback rewrites just that line:
//   level 1: integer literals -> float literals (outside simple [] indices, int declarations and int constructors)
//   level 2: also wrap known int variables in float(...)
const CONVERSION_ERR = /cannot convert|wrong operand types|no matching overloaded function|dimension mismatch|mismatch|type mismatch|constructor|operands|implicit|return is not matching/i;

function floatifyLine(line, level, ints) {
  // protect simple index expressions, int declarations' initializers and integer constructors
  const keep = [];
  const protect = m => { keep.push(m); return `\u0001${keep.length - 1}\u0001`; };
  let s = line.replace(/#\w+.*$/, protect)
    .replace(/\b(?:int|uint|ivec[234]|uvec[234])\s+\w+\s*=[^,;]*/g, protect)
    .replace(/\[[^\[\]()]*\]|\b(?:int|ivec[234]|uint|uvec[234]|texelFetch|textureSize|bool)\s*\([^()]*\)/g, protect);
  // only plain decimal integers become floats; 1e-06, 0x1F, 2u and 1.5 are left alone
  s = s.replace(/(^|[^\w.])((?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?|\d+[eE][+-]?\d+|0[xX][0-9a-fA-F]+[uU]?|\d+[uU]?)(?![\w.]|\u0001)/g,
    (m, pre, num) => (/^\d+$/.test(num) ? pre + num + '.0' : m));
  if (level >= 2) {
    for (const entry of ints) {
      const [name, type] = entry.split(':');
      const ft = type === 'int' ? 'float' : 'vec' + type.slice(-1);
      s = s.replace(new RegExp('(^|[^\\w.])' + name + '\\b(?!\\s*[\\[(]|\\s*=(?!=)|\\s*\\.\\s*[xyzwrgba]+\\s*=)', 'g'), (m, pre) => `${pre}${ft}(${name})`);
    }
  }
  return s.replace(/\u0001(\d+)\u0001/g, (_, i) => keep[+i]);
}
