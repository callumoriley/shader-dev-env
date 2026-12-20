// Type-aware repair of desktop GLSL's implicit int -> float conversions, for GLSL ES 3.00.
//
// Desktop GLSL (1.20+) silently converts int to float in arithmetic, comparisons, function
// arguments, initializers, assignments and return values. GLSL ES never does. When WebGL rejects a
// statement for a type mismatch, the pipeline asks this module to rewrite that statement: it builds
// a symbol table for the whole shader (globals, structs, functions, locals, #defines), types each
// expression in the statement and wraps exactly the int-typed operands that desktop GLSL would
// have converted, e.g.  mod(frameCounter, 12.0)  ->  mod(float(frameCounter), 12.0).
// Integer division and other int-only expressions are left alone, so the meaning doesn't change.
//
// Edits only insert text or rewrite a literal on its own line, so line numbers never move.
'use strict';

const GlslFix = (() => {
  const FAIL = new Error('glslfix: cannot parse');
  const TOKEN_RE = /\s+|#[^\n]*|(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?[fF]?|\d+[eE][+-]?\d+[fF]?|0[xX][0-9a-fA-F]+[uU]?|\d+[uU]?|[A-Za-z_]\w*|<<=|>>=|\+\+|--|<<|>>|<=|>=|==|!=|&&|\|\||\^\^|[-+*/%&|^]=|\S/gy;

  function tokenize(src) {
    const out = [];
    TOKEN_RE.lastIndex = 0;
    let m;
    while (TOKEN_RE.lastIndex < src.length && (m = TOKEN_RE.exec(src))) {
      const v = m[0], c = v[0];
      if (/\s/.test(c)) continue;
      const tok = { v, s: m.index, e: m.index + v.length, k: 'op' };
      if (c === '#') tok.k = 'pp';
      else if (/[\d.]/.test(c) && v !== '.') {
        tok.k = 'num';
        tok.nt = /^0[xX]/.test(v) ? (/[uU]$/.test(v) ? 'uint' : 'int') : /[.eE]/.test(v) ? 'float' : /[uU]$/.test(v) ? 'uint' : 'int';
      } else if (/[A-Za-z_]/.test(c)) tok.k = 'id';
      out.push(tok);
    }
    return out;
  }

  // ---------------------------------------------------------------- types
  const BUILTIN_TYPE = /^(?:void|float|int|uint|bool|[biu]?vec[234]|mat[234](?:x[234])?|[iu]?sampler\w+)$/;
  const QUALIFIERS = new Set(['const', 'uniform', 'in', 'out', 'inout', 'attribute', 'varying', 'flat', 'smooth',
    'noperspective', 'centroid', 'invariant', 'highp', 'mediump', 'lowp', 'precise', 'layout', 'buffer', 'shared']);
  const BUILTIN_VARS = { gl_FragCoord: 'vec4', gl_Position: 'vec4', gl_PointSize: 'float', gl_FragDepth: 'float',
    gl_VertexID: 'int', gl_InstanceID: 'int', gl_FrontFacing: 'bool', gl_PointCoord: 'vec2' };

  function info(t) {
    if (!t || t.endsWith('[]')) return { base: 'other', n: 0 };
    if (t === 'float' || t === 'int' || t === 'uint' || t === 'bool') return { base: t, n: 1 };
    let m = t.match(/^([biu]?)vec([234])$/);
    if (m) return { base: { '': 'float', i: 'int', u: 'uint', b: 'bool' }[m[1]], n: +m[2] };
    m = t.match(/^mat([234])(?:x([234]))?$/);
    if (m) return { base: 'mat', cols: +m[1], rows: +(m[2] || m[1]), n: 0 };
    return { base: 'other', n: 0 };
  }
  const isIntish = t => { const b = info(t).base; return b === 'int' || b === 'uint'; };
  const isFloatish = t => { const b = info(t).base; return b === 'float' || b === 'mat'; };
  const make = (base, n) => (n === 1 ? base : { float: '', int: 'i', uint: 'u', bool: 'b' }[base] + 'vec' + n);
  const toFloat = t => make('float', info(t).n);

  // result type of + - * / once both operands have the same base type
  function arith(a, b, op) {
    const A = info(a), B = info(b);
    if (A.base === 'mat' || B.base === 'mat') {
      if (op === '*') {
        if (A.base === 'mat' && B.base === 'mat') return a === b ? a : null;
        if (A.base === 'mat') return B.n === 1 ? a : make('float', A.rows);
        return A.n === 1 ? b : make('float', B.cols);
      }
      return A.base === 'mat' ? a : b;
    }
    if (A.n === B.n) return a;
    if (A.n === 1) return b;
    if (B.n === 1) return a;
    return null;
  }
  const widest = types => (types.some(t => !t) ? null : types.reduce((w, t) => (info(t).n > info(w).n ? t : w)));

  const FLOAT_ONLY = new Set(('radians degrees sin cos tan asin acos atan sinh cosh tanh asinh acosh atanh pow exp log ' +
    'exp2 log2 sqrt inversesqrt floor trunc round roundEven ceil fract mod step smoothstep mix normalize faceforward ' +
    'reflect refract dFdx dFdy fwidth length distance dot cross isnan isinf').split(' '));
  const INT_OR_FLOAT = new Set(['abs', 'sign', 'min', 'max', 'clamp']);
  const TEXTURE_FUNCS = new Set(['texture', 'textureLod', 'textureProj', 'textureProjLod', 'textureGrad', 'textureProjGrad',
    'textureOffset', 'textureLodOffset', 'textureGradOffset', 'textureProjOffset', 'textureProjLodOffset', 'iris_shadow2D', 'iris_shadow2DLod']);
  function samplerResult(st, fn) {
    if (fn.startsWith('iris_shadow')) return 'vec4';
    if (!st || !/sampler/.test(st)) return null;
    if (/Shadow$/.test(st)) return 'float';
    return st.startsWith('isampler') ? 'ivec4' : st.startsWith('usampler') ? 'uvec4' : 'vec4';
  }

  // ---------------------------------------------------------------- symbol table
  function buildContext(T) {
    const ctx = { T, globals: [], funcs: new Map(), structs: new Map(), macros: [], scopes: [] };
    const isType = i => T[i] && T[i].k === 'id' && (BUILTIN_TYPE.test(T[i].v) || ctx.structs.has(T[i].v));
    const skipQuals = i => {
      while (T[i] && QUALIFIERS.has(T[i].v)) {
        if (T[i].v === 'layout' && T[i + 1] && T[i + 1].v === '(') i = match(i + 1) + 1; else i++;
      }
      return i;
    };
    const match = i => { // index of the bracket closing the one at i
      const open = T[i].v, close = { '(': ')', '[': ']', '{': '}' }[open];
      for (let d = 0; i < T.length; i++) { if (T[i].v === open) d++; else if (T[i].v === close && --d === 0) return i; }
      return T.length - 1;
    };
    // declarators after a type at i: name [ [..] ] [= ...] {, ...} ; -> calls add(name, type, pos), returns index after
    const declarators = (i, type, add) => {
      while (T[i] && T[i].k === 'id') {
        const name = T[i].v, pos = i;
        let t = type;
        i++;
        if (T[i] && T[i].v === '[') { i = match(i) + 1; t = type + '[]'; }
        add(name, t, pos);
        if (T[i] && T[i].v === '=') {
          for (let d = 0; i < T.length; i++) {
            const v = T[i].v;
            if (v === '(' || v === '[' || v === '{') d++; else if (v === ')' || v === ']' || v === '}') d--;
            else if (d === 0 && (v === ',' || v === ';')) break;
          }
        }
        if (T[i] && T[i].v === ',') i++; else break;
      }
      return i;
    };
    const structBody = (i, fields) => { // i at '{'
      const end = match(i);
      for (let j = i + 1; j < end;) {
        j = skipQuals(j);
        if (isType(j)) { const type = T[j].v; j = declarators(j + 1, type, (n, t) => fields.set(n, t)); }
        while (j < end && T[j].v !== ';') j++;
        j++;
      }
      return end;
    };

    for (let i = 0; i < T.length;) {
      const tok = T[i];
      if (tok.k === 'pp') {
        const m = tok.v.match(/^#\s*define\s+(\w+)(?!\()\s*(.*)$/);
        if (m) ctx.macros.push({ name: m[1], value: m[2].trim(), pos: i });
        i++; continue;
      }
      if (tok.v === 'struct' && T[i + 1] && T[i + 1].k === 'id' && T[i + 2] && T[i + 2].v === '{') {
        const name = T[i + 1].v, fields = new Map();
        ctx.structs.set(name, fields);
        i = structBody(i + 2, fields) + 1;
        i = declarators(i, name, (n, t, pos) => ctx.globals.push({ name: n, type: t, pos }));
        continue;
      }
      let j = skipQuals(i);
      if (j > i && T[j] && T[j].k === 'id' && !isType(j) && T[j + 1] && T[j + 1].v === '{') { // interface block
        const fields = new Map(), end = structBody(j + 1, fields);
        for (const [n, t] of fields) ctx.globals.push({ name: n, type: t, pos: j });
        i = end + 1; continue;
      }
      if (isType(j) && T[j + 1] && T[j + 1].k === 'id') {
        const type = T[j].v;
        if (T[j + 2] && T[j + 2].v === '(') { // function
          const name = T[j + 1].v, close = match(j + 2), params = [], locals = [];
          for (let k = j + 3; k < close;) {
            k = skipQuals(k);
            if (!isType(k)) break;
            let pt = T[k].v; k++;
            if (T[k] && T[k].k === 'id') {
              const pn = T[k].v; k++;
              if (T[k] && T[k].v === '[') { k = match(k) + 1; pt += '[]'; }
              locals.push({ name: pn, type: pt, pos: close });
            }
            if (pt !== 'void') params.push(pt);
            if (T[k] && T[k].v === ',') k++; else break;
          }
          if (!ctx.funcs.has(name)) ctx.funcs.set(name, []);
          ctx.funcs.get(name).push({ ret: type, params });
          if (T[close + 1] && T[close + 1].v === '{') {
            const start = close + 1, end = match(start);
            for (let k = start + 1; k < end; k++) {
              const p = T[k - 1].v;
              if (!(p === '{' || p === '}' || p === ';' || T[k - 1].k === 'pp' || (p === '(' && T[k - 2] && T[k - 2].v === 'for'))) continue;
              const q = skipQuals(k);
              if (isType(q) && T[q + 1] && T[q + 1].k === 'id' && !(T[q + 2] && T[q + 2].v === '('))
                declarators(q + 1, T[q].v, (n, t, pos) => locals.push({ name: n, type: t, pos }));
            }
            ctx.scopes.push({ start, end, ret: type, locals });
            i = end + 1;
          } else i = close + 1;
          continue;
        }
        i = declarators(j + 1, type, (n, t, pos) => ctx.globals.push({ name: n, type: t, pos }));
        continue;
      }
      if (tok.v === '{') { i = match(i) + 1; continue; }
      i++;
    }

    ctx.scopeAt = pos => ctx.scopes.find(s => pos > s.start && pos < s.end) || null;
    ctx.typeOf = (name, pos, depth = 0) => {
      const sc = ctx.scopeAt(pos);
      const latest = list => { let best = null; for (const d of list) if (d.name === name && d.pos <= pos && (!best || d.pos > best.pos)) best = d; return best; };
      let d = sc && latest(sc.locals);
      if (d) return d.type;
      d = latest(ctx.globals) || ctx.globals.find(g => g.name === name);
      if (d) return d.type;
      const mac = latest(ctx.macros);
      if (mac && depth < 8) return macroType(mac.value, pos, depth + 1);
      return BUILTIN_VARS[name] || null;
    };
    const macroType = (value, pos, depth) => {
      const mt = tokenize(value);
      if (!mt.length) return null;
      if (mt.length === 1 && mt[0].k === 'num') return mt[0].nt;
      if (mt.length === 1 && mt[0].k === 'id') return ctx.typeOf(mt[0].v, pos, depth);
      try {
        const p = new Parser(mt, 0, mt.length, { ...ctx, typeOf: (n) => ctx.typeOf(n, pos, depth), scopeAt: () => ctx.scopeAt(pos) }, null);
        const n = p.expr();
        return p.i === mt.length ? n.t : null;
      } catch { return null; }
    };
    return ctx;
  }

  // ---------------------------------------------------------------- expression typing
  const PREC = { '||': 1, '^^': 2, '&&': 3, '|': 4, '^': 5, '&': 6, '==': 7, '!=': 7, '<': 8, '>': 8, '<=': 8, '>=': 8,
    '<<': 9, '>>': 9, '+': 10, '-': 10, '*': 11, '/': 11, '%': 11 };
  const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '%=', '<<=', '>>=', '&=', '|=', '^=']);

  class Parser {
    // edits === null: dry run (types only)
    constructor(T, i, end, ctx, edits) { this.T = T; this.i = i; this.end = end; this.ctx = ctx; this.edits = edits; }
    v(o = 0) { const t = this.i + o < this.end ? this.T[this.i + o] : null; return t ? t.v : null; }
    next() { if (this.i >= this.end) throw FAIL; return this.T[this.i++]; }
    expect(v) { if (this.v() !== v) throw FAIL; return this.next(); }
    isType(v) { return v !== null && (BUILTIN_TYPE.test(v) || this.ctx.structs.has(v)); }

    coerce(n) {
      if (!isIntish(n.t)) return;
      const ft = toFloat(n.t);
      if (this.edits) {
        const toks = this.T.slice(n.s, n.e + 1);
        const lit = toks.length === 1 ? toks[0] : toks.length === 2 && (toks[0].v === '-' || toks[0].v === '+') ? toks[1] : null;
        if (lit && lit.k === 'num' && /^(?:0|[1-9]\d*)[uU]?$/.test(lit.v)) this.edits.push({ pos: lit.s, end: lit.e, text: lit.v.replace(/[uU]$/, '') + '.0' });
        else {
          const seq = this.edits.length;
          this.edits.push({ pos: this.T[n.s].s, open: ft + '(', seq }, { pos: this.T[n.e].e, close: ')', seq });
        }
      }
      n.t = ft;
    }
    unify(a, b) {
      if (!a.t || !b.t) return;
      if (isFloatish(a.t) && isIntish(b.t)) this.coerce(b);
      else if (isFloatish(b.t) && isIntish(a.t)) this.coerce(a);
    }

    expr() {
      let n = this.assign();
      while (this.v() === ',') { this.next(); const r = this.assign(); n = { t: r.t, s: n.s, e: r.e }; }
      return n;
    }
    assign() {
      const l = this.cond();
      if (ASSIGN.has(this.v())) {
        const op = this.next().v, r = this.assign();
        if (['=', '+=', '-=', '*=', '/='].includes(op) && isFloatish(l.t) && isIntish(r.t)) this.coerce(r);
        return { t: l.t, s: l.s, e: r.e };
      }
      return l;
    }
    cond() {
      const c = this.binary(1);
      if (this.v() !== '?') return c;
      this.next();
      const a = this.assign(); this.expect(':'); const b = this.assign();
      this.unify(a, b);
      return { t: a.t && b.t ? (info(a.t).n >= info(b.t).n ? a.t : b.t) : null, s: c.s, e: b.e };
    }
    binary(min) {
      let l = this.unary();
      for (;;) {
        const op = this.v(), p = PREC[op];
        if (!p || p < min) return l;
        this.next();
        const r = this.binary(p + 1);
        let t;
        if (p <= 3) t = 'bool';
        else if (p === 7 || p === 8) { this.unify(l, r); t = 'bool'; }
        else if (p >= 10 && op !== '%') { this.unify(l, r); t = l.t && r.t ? arith(l.t, r.t, op) : null; }
        else t = l.t;
        l = { t, s: l.s, e: r.e };
      }
    }
    unary() {
      const op = this.v();
      if (['-', '+', '!', '~', '++', '--'].includes(op)) {
        const s = this.i; this.next();
        const n = this.unary();
        return { t: op === '!' ? 'bool' : n.t, s, e: n.e };
      }
      return this.postfix();
    }
    postfix() {
      let n = this.primary();
      for (;;) {
        const v = this.v();
        if (v === '[') {
          this.next(); this.expr(); this.expect(']');
          const t = n.t, I = info(t);
          const et = !t ? null : t.endsWith('[]') ? t.slice(0, -2) : I.base === 'mat' ? make('float', I.rows) : I.n > 1 ? I.base : null;
          n = { t: et, s: n.s, e: this.i - 1 };
        } else if (v === '.') {
          this.next();
          const m = this.next();
          if (m.k !== 'id') throw FAIL;
          let t = null;
          if (this.v() === '(') { this.next(); this.expect(')'); t = 'int'; } // .length()
          else if (n.t && this.ctx.structs.has(n.t)) t = this.ctx.structs.get(n.t).get(m.v) || null;
          else {
            const I = info(n.t);
            if (I.n >= 1 && /^(?:[xyzw]{1,4}|[rgba]{1,4}|[stpq]{1,4})$/.test(m.v)) t = make(I.base, m.v.length);
          }
          n = { t, s: n.s, e: this.i - 1 };
        } else if (v === '++' || v === '--') { this.next(); n = { t: n.t, s: n.s, e: this.i - 1 }; }
        else return n;
      }
    }
    primary() {
      const s = this.i, tok = this.next();
      if (tok.k === 'num') return { t: tok.nt, s, e: s };
      if (tok.v === '(') { const n = this.expr(); this.expect(')'); return { t: n.t, s, e: this.i - 1 }; }
      if (tok.k !== 'id') throw FAIL;
      if (tok.v === 'true' || tok.v === 'false') return { t: 'bool', s, e: s };
      if (this.v() === '[' && this.isType(tok.v)) throw FAIL; // array constructor
      if (this.v() === '(') {
        this.next();
        const args = [];
        if (this.v() === 'void') this.next();
        if (this.v() !== ')') { do args.push(this.assign()); while (this.v() === ',' && this.next()); }
        this.expect(')');
        return { t: this.call(tok.v, args), s, e: this.i - 1 };
      }
      return { t: this.ctx.typeOf(tok.v, s), s, e: s };
    }

    call(name, args) {
      if (this.isType(name)) return name; // constructor: converts by itself
      const user = this.ctx.funcs.get(name);
      if (user) {
        const cands = user.filter(f => f.params.length === args.length);
        let best = null, bestCost = Infinity;
        for (const f of cands) {
          let cost = 0, ok = true;
          f.params.forEach((pt, i) => {
            const at = args[i].t;
            if (!at || at === pt) return;
            if (isIntish(at) && toFloat(at) === pt) cost++; else ok = false;
          });
          if (ok && cost < bestCost) { best = f; bestCost = cost; }
        }
        if (best) {
          best.params.forEach((pt, i) => { if (args[i].t && args[i].t !== pt && isIntish(args[i].t)) this.coerce(args[i]); });
          return best.ret;
        }
        return new Set(cands.map(f => f.ret)).size === 1 ? cands[0].ret : null;
      }
      const types = () => args.map(a => a.t);
      if (FLOAT_ONLY.has(name)) {
        args.forEach(a => this.coerce(a));
        if (name === 'length' || name === 'distance' || name === 'dot') return 'float';
        if (name === 'cross') return 'vec3';
        const w = widest(types());
        if (name === 'isnan' || name === 'isinf') return w && make('bool', info(w).n);
        return w;
      }
      if (INT_OR_FLOAT.has(name)) {
        if (args.some(a => isFloatish(a.t))) args.forEach(a => this.coerce(a));
        return widest(types());
      }
      if (TEXTURE_FUNCS.has(name)) {
        args.forEach((a, i) => { if (i > 0 && !(name.endsWith('Offset') && i === args.length - 1)) this.coerce(a); });
        return samplerResult(args[0] && args[0].t, name);
      }
      if (name === 'texelFetch' || name === 'texelFetchOffset') return samplerResult(args[0] && args[0].t, name);
      if (name === 'textureSize') { const st = args[0] && args[0].t; return st ? (/3D|Array/.test(st) ? 'ivec3' : 'ivec2') : null; }
      const a0 = args[0] && args[0].t, n0 = info(a0).n || 1;
      switch (name) {
        case 'any': case 'all': return 'bool';
        case 'not': case 'transpose': case 'inverse': case 'modf': return a0;
        case 'determinant': return 'float';
        case 'lessThan': case 'lessThanEqual': case 'greaterThan': case 'greaterThanEqual': case 'equal': case 'notEqual': return make('bool', n0);
        case 'floatBitsToInt': return make('int', n0);
        case 'floatBitsToUint': return make('uint', n0);
        case 'intBitsToFloat': case 'uintBitsToFloat': return make('float', n0);
        case 'packUnorm2x16': case 'packSnorm2x16': case 'packHalf2x16': case 'packUnorm4x8': case 'packSnorm4x8': return 'uint';
        case 'unpackUnorm2x16': case 'unpackSnorm2x16': case 'unpackHalf2x16': return 'vec2';
        case 'unpackUnorm4x8': case 'unpackSnorm4x8': return 'vec4';
      }
      return null;
    }

    // ---- statements
    statement() {
      const v = this.v(), tok = this.T[this.i];
      if (v === ';' || v === '{' || v === '}' || tok.k === 'pp' || v === 'else' || v === 'do' ||
          v === 'break' || v === 'continue' || v === 'discard') { this.next(); return; }
      if (v === 'if' || v === 'while' || v === 'switch') { this.next(); this.expect('('); this.expr(); this.expect(')'); return; }
      if (v === 'for') {
        this.next(); this.expect('(');
        if (this.v() !== ';') this.declOrExpr();
        this.expect(';');
        if (this.v() !== ';') this.expr();
        this.expect(';');
        if (this.v() !== ')') this.expr();
        this.expect(')');
        return;
      }
      if (v === 'case' || v === 'default') { while (this.v() !== ':') this.next(); this.next(); return; }
      if (v === 'return') {
        const at = this.i; this.next();
        if (this.v() !== ';' && this.i < this.end) {
          const n = this.expr(), sc = this.ctx.scopeAt(at);
          if (sc && isFloatish(sc.ret) && isIntish(n.t)) this.coerce(n);
        }
        if (this.v() === ';') this.next();
        return;
      }
      this.declOrExpr();
      if (this.i < this.end) this.expect(';');
    }
    declOrExpr() {
      let j = this.i;
      while (j < this.end && QUALIFIERS.has(this.T[j].v) && this.T[j].v !== 'layout') j++;
      if (j < this.end - 1 && this.isType(this.T[j].v) && this.T[j + 1].k === 'id') {
        const type = this.T[j].v;
        this.i = j + 1;
        for (;;) {
          this.next();
          let arr = false;
          if (this.v() === '[') { this.next(); if (this.v() !== ']') this.expr(); this.expect(']'); arr = true; }
          if (this.v() === '=') {
            this.next();
            const n = this.assign();
            if (!arr && isFloatish(type) && isIntish(n.t)) this.coerce(n);
          }
          if (this.v() !== ',') return;
          this.next();
        }
      }
      if (j !== this.i) throw FAIL;
      this.expr();
    }
  }

  function applyEdits(src, edits) {
    const rank = e => (e.close ? 0 : e.open ? 1 : 2);
    edits.sort((a, b) => a.pos - b.pos || rank(a) - rank(b) || (a.close ? a.seq - b.seq : b.seq - a.seq));
    let out = '', cur = 0;
    for (const e of edits) {
      if (e.pos < cur) continue;
      out += src.slice(cur, e.pos);
      if (e.text !== undefined) { out += e.text; cur = e.end; } else { out += e.open || e.close; cur = e.pos; }
    }
    return out + src.slice(cur);
  }

  // The statement around token idx: [start, end) token indices.
  function statementAt(T, idx) {
    let s = idx, depth = 0;
    for (let j = idx - 1; j >= 0; j--) {
      const v = T[j].v;
      if (T[j].k === 'pp') break;
      if (v === ')' || v === ']') depth++;
      else if (v === '(' || v === '[') depth--;
      else if (depth <= 0 && (v === ';' || v === '{' || v === '}')) break;
      s = j;
    }
    let e = T.length;
    depth = 0;
    for (let k = s; k < T.length; k++) {
      const v = T[k].v;
      if (T[k].k === 'pp' && k > idx) { e = k; break; }
      if (v === '(' || v === '[') depth++;
      else if (v === ')' || v === ']') depth--;
      else if (depth === 0 && v === ';') { e = k + 1; break; }
      else if (depth === 0 && (v === '{' || v === '}') && k >= idx) { e = k; break; }
    }
    return [s, e];
  }

  /**
   * Rewrite the statements on the given (1-based) lines of src so that desktop-GLSL implicit int->float
   * conversions become explicit. Returns { text, changed: Set(line) }.
   */
  function fixLines(src, lines) {
    const T = tokenize(src), ctx = buildContext(T);
    const lineStarts = [0];
    for (let i = 0; i < src.length; i++) if (src[i] === '\n') lineStarts.push(i + 1);
    const lineOf = pos => { let lo = 0, hi = lineStarts.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (lineStarts[m] <= pos) lo = m; else hi = m - 1; } return lo + 1; };
    const edits = [], ranges = [], changed = new Set();
    for (const line of lines) {
      const a = lineStarts[line - 1], b = line < lineStarts.length ? lineStarts[line] : Infinity;
      // every statement that has a token on this line
      for (let idx = T.findIndex(t => t.s >= a); idx >= 0 && idx < T.length && T[idx].s < b; idx++) {
        if (T[idx].k === 'pp' || ranges.some(([s, e]) => idx >= s && idx < e)) continue;
        const st = statementAt(T, idx);
        const seen = ranges.some(([s]) => s === st[0]);
        ranges.push(st[1] > idx ? st : [idx, idx + 1]);
        if (seen) continue;
        const mine = [];
        try {
          const p = new Parser(T, st[0], st[1], ctx, mine);
          while (p.i < st[1]) p.statement();
        } catch (e) { if (e !== FAIL) throw e; continue; }
        for (const e of mine) { edits.push(e); changed.add(lineOf(e.pos)); }
      }
    }
    return { text: edits.length ? applyEdits(src, edits) : src, changed };
  }


  // "void f() { ... };" -- the stray ';' after a function body is an empty declaration NVIDIA accepts
  // and GLSL ES rejects. Blank it (struct and block definitions keep their required ';').
  function removeStraySemicolons(src) {
    const T = tokenize(src);
    let out = src, depth = 0, fnBody = false;
    for (let i = 0; i < T.length; i++) {
      const v = T[i].v;
      if (v === '{') { if (depth === 0) fnBody = i > 0 && T[i - 1].v === ')'; depth++; }
      else if (v === '}') {
        depth--;
        if (depth === 0 && fnBody && T[i + 1] && T[i + 1].v === ';') { const s = T[i + 1].s; out = out.slice(0, s) + ' ' + out.slice(s + 1); }
      }
    }
    return out;
  }

  // "a *= 2.0, f(a), a /= 2.0;" with f returning void: the sequence operator can't take void operands in
  // GLSL ES. Rewrite the expression statement on that line as "{ a *= 2.0; f(a); a /= 2.0; }".
  function splitVoidSequence(src, line) {
    const T = tokenize(src);
    const lineStarts = [0];
    for (let i = 0; i < src.length; i++) if (src[i] === '\n') lineStarts.push(i + 1);
    const a = lineStarts[line - 1], b = line < lineStarts.length ? lineStarts[line] : Infinity;
    const idx = T.findIndex(t => t.s >= a && t.s < b && t.k !== 'pp');
    if (idx < 0) return src;
    let [s, e] = statementAt(T, idx);
    if (!T[e - 1] || T[e - 1].v !== ';') return src;
    // skip "if (...)", "while (...)", "else" in front of a braceless body
    for (;;) {
      if (T[s].v === 'else') { s++; continue; }
      if ((T[s].v === 'if' || T[s].v === 'while') && T[s + 1] && T[s + 1].v === '(') {
        let d = 0, k = s + 1;
        for (; k < e; k++) { if (T[k].v === '(') d++; else if (T[k].v === ')' && --d === 0) break; }
        s = k + 1; continue;
      }
      break;
    }
    if (s >= e - 1 || BUILTIN_TYPE.test(T[s].v) || QUALIFIERS.has(T[s].v) || ['return', 'for', 'do', 'switch', 'case'].includes(T[s].v)) return src;
    const commas = [];
    for (let k = s, d = 0; k < e - 1; k++) {
      const v = T[k].v;
      if (v === '(' || v === '[' || v === '{') d++; else if (v === ')' || v === ']' || v === '}') d--;
      else if (v === ',' && d === 0) commas.push(k);
    }
    if (!commas.length) return src;
    const edits = [{ pos: T[s].s, open: '{ ', seq: 0 }, { pos: T[e - 1].e, close: ' }', seq: 0 }];
    for (const k of commas) edits.push({ pos: T[k].s, end: T[k].e, text: ';' });
    return applyEdits(src, edits);
  }

  return { fixLines, tokenize, removeStraySemicolons, splitVoidSequence };
})();
