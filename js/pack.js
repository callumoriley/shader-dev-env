// Shader pack model: a set of files (paths like "shaders/gbuffers_terrain.fsh"),
// #include resolution, and parsing of shaders.properties / block.properties.
'use strict';

const TEXT_EXT = /\.(vsh|fsh|gsh|csh|glsl|inc|properties|lang|txt|md|json|vert|frag)$/i;

class ShaderPack {
  constructor(name, files) {
    this.name = name;
    this.files = new Map(); // path -> string | Uint8Array
    for (const [p, d] of files) this.files.set(p, d);
    this.normalizeRoot();
  }

  static fromBinaryMap(name, map) {
    const dec = new TextDecoder();
    const files = [];
    for (const [p, d] of map) files.push([p, TEXT_EXT.test(p) || /LICENSE|README/i.test(p) ? dec.decode(d) : d]);
    return new ShaderPack(name, files);
  }

  // Packs are often zipped with an extra top folder ("MyPack/shaders/..."). Strip it.
  normalizeRoot() {
    const paths = [...this.files.keys()];
    const withShaders = paths.find(p => /(^|\/)shaders\//.test(p));
    if (!withShaders) return;
    const prefix = withShaders.slice(0, withShaders.search(/(^|\/)shaders\//) + (withShaders.startsWith('shaders/') ? 0 : 1));
    if (!prefix) return;
    const next = new Map();
    for (const [p, d] of this.files) if (p.startsWith(prefix)) next.set(p.slice(prefix.length), d);
    this.files = next;
  }

  text(path) { const d = this.files.get(path); return typeof d === 'string' ? d : null; }
  has(path) { return this.files.has(path); }

  // Find the source files for a program. Overworld packs may override in shaders/world0/.
  findProgram(name) {
    for (const dir of ['shaders/world0/', 'shaders/']) {
      const v = dir + name + '.vsh', f = dir + name + '.fsh';
      if (this.has(v) && this.has(f)) return { vsh: v, fsh: f, gsh: this.has(dir + name + '.gsh') ? dir + name + '.gsh' : null };
      if (this.has(v) !== this.has(f)) return { incomplete: true, vsh: this.has(v) ? v : null, fsh: this.has(f) ? f : null };
    }
    return null;
  }

  // Inline #include directives. Returns { text, map } where map[i] = {file, line} for output line i (0-based).
  expand(path, depth = 0, stack = []) {
    const src = this.text(path);
    if (src === null) throw new ShaderError(`File not found: ${path}`, stack[stack.length - 1]);
    if (depth > 24) throw new ShaderError(`#include nested too deeply (cycle?) at ${path}`, stack[stack.length - 1]);
    const lines = src.replace(/\r\n?/g, '\n').split('\n');
    const out = [], map = [];
    lines.forEach((line, i) => {
      const m = line.match(/^\s*#\s*include\s+["<]([^">]+)[">]/);
      if (!m) { out.push(line); map.push({ file: path, line: i + 1 }); return; }
      let target = m[1];
      if (target.startsWith('/')) target = 'shaders' + target;
      else target = path.slice(0, path.lastIndexOf('/') + 1) + target;
      target = normalizePath(target);
      const sub = this.expand(target, depth + 1, [...stack, { file: path, line: i + 1 }]);
      out.push(...sub.text.split('\n')); map.push(...sub.map);
    });
    return { text: out.join('\n'), map };
  }

  properties(name, defines) {
    const t = this.text('shaders/world0/' + name) ?? this.text('shaders/' + name);
    return t === null ? new Map() : parseProperties(t, defines);
  }

  // block.properties -> Map(blockName -> id)
  blockIds(defines) {
    const props = this.properties('block.properties', defines), map = new Map();
    for (const [k, v] of props) {
      const m = k.match(/^block\.(\d+)$/); if (!m) continue;
      for (let name of v.split(/\s+/).filter(Boolean)) {
        name = name.replace(/^minecraft:/, '').split(':')[0]; // drop namespace and block states
        if (!map.has(name)) map.set(name, +m[1]);
      }
    }
    return map;
  }
}

class ShaderError extends Error {
  constructor(msg, loc) { super(msg); this.loc = loc; }
}

function normalizePath(p) {
  const out = [];
  for (const s of p.split('/')) { if (s === '..') out.pop(); else if (s && s !== '.') out.push(s); }
  return out.join('/');
}

// .properties files may use #if / #ifdef / #define like a shader, plus backslash line continuations.
function parseProperties(text, defines = {}) {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\\\n/g, ' ').split('\n');
  const macros = { ...defines }, stack = [], out = new Map();
  const active = () => stack.every(s => s.on);
  const evalCond = expr => {
    let e = expr.replace(/defined\s*\(?\s*(\w+)\s*\)?/g, (_, n) => (n in macros ? '1' : '0'));
    e = e.replace(/[A-Za-z_]\w*/g, n => (n in macros ? String(Number(macros[n]) || 0) : '0'));
    if (!/^[\d\s()+\-*/%<>=!&|.]*$/.test(e)) return false;
    try { return !!Function('return (' + e + ')')(); } catch { return false; }
  };
  for (const raw of lines) {
    const line = raw.trim();
    let m;
    if ((m = line.match(/^#\s*(ifdef|ifndef)\s+(\w+)/))) { const d = m[2] in macros; stack.push({ on: m[1] === 'ifdef' ? d : !d, done: false }); stack[stack.length - 1].done = stack[stack.length - 1].on; continue; }
    if ((m = line.match(/^#\s*if\s+(.*)/))) { const on = evalCond(m[1]); stack.push({ on, done: on }); continue; }
    if ((m = line.match(/^#\s*elif\s+(.*)/))) { const s = stack[stack.length - 1]; if (s) { s.on = !s.done && evalCond(m[1]); s.done = s.done || s.on; } continue; }
    if (/^#\s*else/.test(line)) { const s = stack[stack.length - 1]; if (s) { s.on = !s.done; s.done = true; } continue; }
    if (/^#\s*endif/.test(line)) { stack.pop(); continue; }
    if (!active()) continue;
    if ((m = line.match(/^#\s*define\s+(\w+)\s*(.*)/))) { macros[m[1]] = m[2] || '1'; continue; }
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('='); if (eq < 0) continue;
    out.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
  }
  return out;
}
