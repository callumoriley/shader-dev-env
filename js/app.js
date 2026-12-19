// UI glue: pack list, editor, log, controls and the main loop.
'use strict';
{
  const $ = id => document.getElementById(id);
  const canvas = $('c');
  const STORE = 'shaderSandbox.packs.v1';

  // ------------------------------------------------------------ log
  const logEl = $('log');
  let errorCount = 0;
  function log(level, message, loc) {
    const d = document.createElement('div');
    d.className = level;
    const where = loc && loc.file ? `${loc.file}${loc.line ? ':' + loc.line : ''}` : '';
    if (where) {
      const a = document.createElement('a'); a.textContent = where;
      a.onclick = () => openFile(loc.file, loc.line);
      d.append(a, document.createTextNode(' '));
    }
    d.append(document.createTextNode((loc && loc.program ? `[${loc.program}${loc.stage ? ' ' + loc.stage : ''}] ` : '') + message));
    if (loc && loc.generated) {
      const g = document.createElement('a'); g.textContent = ' (view generated GLSL ES)';
      g.onclick = () => showGenerated(loc.program, loc.generated); d.append(g);
    }
    logEl.append(d); logEl.scrollTop = logEl.scrollHeight;
    if (level === 'error') { errorCount++; $('logCount').textContent = `(${errorCount})`; }
    while (logEl.childElementCount > 400) logEl.firstChild.remove();
  }
  $('clearLog').onclick = () => { logEl.textContent = ''; errorCount = 0; $('logCount').textContent = ''; };
  function showGenerated(title, src) {
    $('genTitle').textContent = `Generated GLSL ES for ${title}`;
    $('genPre').textContent = src.split('\n').map((l, i) => String(i + 1).padStart(4) + '  ' + l).join('\n');
    $('genDlg').showModal();
    $('genCopy').onclick = () => navigator.clipboard.writeText(src).catch(() => {});
  }
  $('genClose').onclick = () => $('genDlg').close();

  // ------------------------------------------------------------ world + renderer
  let world, R;
  try {
    world = new World();
    R = new Renderer(canvas, world, log);
  } catch (e) {
    document.body.innerHTML = `<p style="padding:20px">Couldn't start: ${String(e.message).replace(/</g, '&lt;')}</p>`;
    throw e;
  }

  // ------------------------------------------------------------ packs
  let stored = {};
  try { stored = JSON.parse(localStorage.getItem(STORE) || '{}'); } catch { stored = {}; }
  const persist = () => {
    const out = {};
    for (const e of packs) if (e.pack && (e.user || e.edited)) {
      const files = {}; for (const [p, d] of e.pack.files) if (typeof d === 'string') files[p] = d;
      out[e.id] = { name: e.name, user: !!e.user, files };
    }
    try { localStorage.setItem(STORE, JSON.stringify(out)); } catch (err) { log('warn', 'Could not save edits in this browser: ' + err.message); }
  };
  const packs = [{ id: 'vanilla', name: 'No shader pack (vanilla look)', pack: null }];
  for (const b of BUNDLED_PACKS) {
    const s = stored[b.id];
    packs.push({ id: b.id, name: b.name, credit: b.credit, bundled: b, edited: !!s, pack: new ShaderPack(b.name, Object.entries(s ? s.files : b.files)) });
  }
  for (const [id, s] of Object.entries(stored)) if (s.user) packs.push({ id, name: s.name, user: true, pack: new ShaderPack(s.name, Object.entries(s.files)) });

  const sel = $('packSel');
  function fillPackSel() {
    sel.textContent = '';
    for (const [i, e] of packs.entries()) { const o = document.createElement('option'); o.value = i; o.textContent = e.name + (e.edited ? ' (edited)' : ''); sel.append(o); }
    sel.value = cur;
  }
  let cur = 0;
  cur = Math.max(0, packs.findIndex(p => p.id === 'shadow-tutorial'));
  try { const last = localStorage.getItem('shaderSandbox.current'); const i = packs.findIndex(p => p.id === last); if (i >= 0) cur = i; } catch {}
  sel.onchange = () => selectPack(+sel.value);

  function selectPack(i) {
    cur = i; sel.value = i;
    try { localStorage.setItem('shaderSandbox.current', packs[i].id); } catch {}
    fillFiles();
    applyPack();
  }
  let pipeline = null;
  function applyPack() {
    const e = packs[cur];
    const t0 = performance.now();
    let p;
    try {
      p = new Pipeline(R, e.pack, log);
    } catch (err) {
      const errs = err.errors || [{ message: err.message }];
      for (const x of errs) log('error', x.message, x);
      const b = $('banner');
      b.innerHTML = `<b>${errs.length} compile error${errs.length > 1 ? 's' : ''}</b> in ${escapeHtml(e.name)} — ${pipeline ? 'still showing the last version that compiled' : 'showing vanilla'}. First: ${escapeHtml(errs[0].file ? errs[0].file + ':' + errs[0].line + ' ' : '')}${escapeHtml(errs[0].message)}`;
      b.style.display = 'block';
      b.onclick = () => { showTab('log'); if (errs[0].file) openFile(errs[0].file, errs[0].line); };
      if (!pipeline) { pipeline = new Pipeline(R, null, log); R.setPipeline(pipeline); }
      return false;
    }
    if (pipeline) pipeline.destroy();
    pipeline = p;
    R.setPipeline(p);
    $('banner').style.display = 'none';
    const seenNotes = new Set();
    for (const n of p.notes) { const k = n.file + ':' + n.line; if (!seenNotes.has(k)) { seenNotes.add(k); log(n.level, n.message, n); } }
    log('ok', `${e.name}: compiled ${Object.keys(p.programs).filter(k => !k.startsWith('builtin:')).length} programs in ${Math.round(performance.now() - t0)} ms`);
    describePipeline(p);
    return true;
  }
  function describePipeline(p) {
    const name = (prog, bi) => { const P = p.resolve(prog, bi); return P ? (P.name.startsWith('builtin:') ? 'vanilla (built-in)' : P.name) : '—'; };
    const rows = [
      ['shadow pass', p.hasShadow ? `${name('shadow')} · ${p.shadowRes}² · ${p.shadowDistance} blocks` : 'off (no shadow program)'],
      ['sky', name('gbuffers_skybasic', 'vanilla_basic')], ['sun / moon', name('gbuffers_skytextured')],
      ['terrain', name('gbuffers_terrain')], ['water & stained glass', name('gbuffers_water')], ['clouds', p.clouds ? name('gbuffers_clouds') : 'off'],
      ['prepare', p.passes.prepare.join(', ') || '—'], ['deferred', p.passes.deferred.join(', ') || '—'], ['composite', p.passes.composite.join(', ') || '—'],
      ['final', p.programs.final ? 'final' : 'built-in copy of colortex0'],
    ];
    $('pipeInfo').innerHTML = '<b style="color:var(--ink)">Which program draws what</b><br>' + rows.map(([a, b]) => `${a}: <span style="color:var(--ink)">${escapeHtml(b)}</span>`).join('<br>') +
      (packs[cur].credit ? `<br><br>${packs[cur].credit}` : '');
  }
  const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ------------------------------------------------------------ editor
  const code = $('code'), gut = $('gut'), fileSel = $('fileSel');
  let curFile = null;
  function textFiles() { const e = packs[cur]; return e.pack ? [...e.pack.files.keys()].filter(p => typeof e.pack.files.get(p) === 'string').sort() : []; }
  function fillFiles(pick) {
    const files = textFiles();
    fileSel.textContent = '';
    for (const f of files) { const o = document.createElement('option'); o.value = o.textContent = f; fileSel.append(o); }
    const e = packs[cur];
    code.disabled = !e.pack;
    $('revert').disabled = !e.edited; $('newFile').disabled = !e.pack; $('exportZip').disabled = !e.pack;
    if (!e.pack) { code.value = '// "No shader pack" uses the built-in vanilla programs.\n// Pick a pack above, or press "New pack" to start your own.'; curFile = null; updateGutter(); return; }
    const want = pick || (files.includes(curFile) ? curFile : files.find(f => /gbuffers_terrain\.fsh$/.test(f)) || files.find(f => /\.fsh$/.test(f)) || files[0]);
    showFile(want);
  }
  function showFile(f) {
    curFile = f; fileSel.value = f;
    code.value = packs[cur].pack.text(f) ?? '';
    code.scrollTop = 0; updateGutter();
  }
  function openFile(file, line) {
    const e = packs[cur];
    if (!e.pack || !e.pack.has(file)) { if (file && file.startsWith('builtin/')) log('info', 'That file is part of the sandbox, not your pack.'); return; }
    showTab('code'); showFile(file);
    if (line) {
      const lines = code.value.split('\n'); let pos = 0;
      for (let i = 0; i < line - 1 && i < lines.length; i++) pos += lines[i].length + 1;
      code.focus(); code.setSelectionRange(pos, pos + (lines[line - 1] || '').length);
      code.scrollTop = Math.max(0, (line - 6) * 19.5);
      updateGutter();
    }
  }
  function updateGutter() {
    const n = code.value.split('\n').length;
    let s = ''; for (let i = 1; i <= n; i++) s += i + '\n';
    gut.textContent = s; gut.scrollTop = code.scrollTop;
    const before = code.value.slice(0, code.selectionStart).split('\n');
    $('cursor').textContent = `line ${before.length}, col ${before[before.length - 1].length + 1}`;
  }
  code.addEventListener('scroll', () => { gut.scrollTop = code.scrollTop; });
  code.addEventListener('click', updateGutter); code.addEventListener('keyup', updateGutter);
  let saveTimer;
  code.addEventListener('input', () => {
    const e = packs[cur]; if (!e.pack || !curFile) return;
    e.pack.files.set(curFile, code.value);
    if (e.bundled && !e.edited) { e.edited = true; fillPackSel(); $('revert').disabled = false; }
    updateGutter();
    clearTimeout(saveTimer); saveTimer = setTimeout(persist, 400);
  });
  code.addEventListener('keydown', ev => {
    if (ev.key === 'Tab') {
      ev.preventDefault();
      const s = code.selectionStart, t = code.selectionEnd;
      code.setRangeText('\t', s, t, 'end');
      code.dispatchEvent(new Event('input'));
    }
  });
  fileSel.onchange = () => showFile(fileSel.value);
  $('newFile').onclick = () => {
    const name = window.prompt ? null : null; // prompt() is blocked in sandboxed frames; use an inline field instead
    void name;
    const box = document.createElement('input');
    box.placeholder = 'shaders/composite1.fsh'; box.style.cssText = 'flex:1;font:inherit;padding:5px;background:#15171b;color:inherit;border:1px solid var(--acc);border-radius:6px';
    fileSel.replaceWith(box); box.focus();
    const done = ok => {
      box.replaceWith(fileSel);
      let p = box.value.trim().replace(/^\/+/, '');
      if (!ok || !p) return;
      if (!p.startsWith('shaders/')) p = 'shaders/' + p;
      const e = packs[cur];
      if (!e.pack.has(p)) e.pack.files.set(p, /\.vsh$/.test(p) ? '#version 120\n\nvarying vec2 texcoord;\n\nvoid main() {\n\tgl_Position = ftransform();\n\ttexcoord = gl_MultiTexCoord0.xy;\n}\n' : /\.fsh$/.test(p) ? '#version 120\n\nuniform sampler2D colortex0;\nvarying vec2 texcoord;\n\nvoid main() {\n\tvec3 color = texture2D(colortex0, texcoord).rgb;\n/* DRAWBUFFERS:0 */\n\tgl_FragData[0] = vec4(color, 1.0);\n}\n' : '');
      if (e.bundled) e.edited = true;
      persist(); fillPackSel(); fillFiles(p);
    };
    box.onkeydown = ev => { if (ev.key === 'Enter') done(true); if (ev.key === 'Escape') done(false); };
    box.onblur = () => done(true);
  };
  $('revert').onclick = () => {
    const e = packs[cur]; if (!e.bundled) return;
    e.pack = new ShaderPack(e.name, Object.entries(e.bundled.files)); e.edited = false;
    persist(); fillPackSel(); fillFiles(); applyPack();
    log('info', `${e.name}: reverted to the original files`);
  };

  // ------------------------------------------------------------ loading / saving packs
  function addPack(name, pack) {
    let id = 'user-' + Date.now().toString(36);
    packs.push({ id, name, user: true, pack });
    persist(); fillPackSel(); selectPack(packs.length - 1);
    const hasShaders = [...pack.files.keys()].some(p => p.startsWith('shaders/'));
    if (!hasShaders) log('error', `${name}: no "shaders/" folder found. A shader pack zip must contain shaders/ (with gbuffers_*.vsh/.fsh etc.) at its root or one folder down.`);
  }
  $('loadZip').onclick = () => $('zipIn').click();
  $('zipIn').onchange = async ev => {
    const f = ev.target.files[0]; if (!f) return;
    try { addPack(f.name.replace(/\.zip$/i, ''), ShaderPack.fromBinaryMap(f.name, await Zip.read(await f.arrayBuffer()))); }
    catch (e) { log('error', `${f.name}: ${e.message}`); showTab('log'); }
    ev.target.value = '';
  };
  $('loadDir').onclick = () => $('dirIn').click();
  $('dirIn').onchange = async ev => {
    const files = [...ev.target.files]; if (!files.length) return;
    const map = new Map();
    for (const f of files) map.set(f.webkitRelativePath.split('/').slice(1).join('/'), new Uint8Array(await f.arrayBuffer()));
    addPack(files[0].webkitRelativePath.split('/')[0], ShaderPack.fromBinaryMap('folder', map));
    ev.target.value = '';
  };
  addEventListener('dragover', e => e.preventDefault());
  addEventListener('drop', async e => {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (f && /\.zip$/i.test(f.name)) { try { addPack(f.name.replace(/\.zip$/i, ''), ShaderPack.fromBinaryMap(f.name, await Zip.read(await f.arrayBuffer()))); } catch (er) { log('error', er.message); } }
  });
  $('newPack').onclick = () => {
    let n = 1; while (packs.some(p => p.name === `My pack ${n}`)) n++;
    const tpl = BUNDLED_PACKS.find(b => b.id === 'starter');
    addPack(`My pack ${n}`, new ShaderPack(`My pack ${n}`, Object.entries(tpl.files)));
  };
  let downloads = null;
  window.claude?.use?.('downloads').then(d => { downloads = d; }).catch(() => {});
  $('exportZip').onclick = async () => {
    const e = packs[cur]; if (!e.pack) return;
    const enc = new TextEncoder();
    const entries = [...e.pack.files].map(([p, d]) => [p, typeof d === 'string' ? enc.encode(d) : d]);
    const bytes = Zip.write(entries), filename = e.name.replace(/[^\w.-]+/g, '_') + '.zip';
    if (downloads) {
      try { await downloads.save({ filename, data: new Blob([bytes]) }); log('ok', `Saved ${filename}. Put it in .minecraft/shaderpacks/ (no need to unzip).`); }
      catch (err) { log('warn', `Export not saved (${err.code || err.message}).`); }
      return;
    }
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' })); a.download = filename;
    document.body.append(a); a.click(); a.remove();
    log('ok', `Exported ${filename}. Put it in .minecraft/shaderpacks/ (no need to unzip).`);
  };

  // ------------------------------------------------------------ panel & tabs
  function showTab(t) {
    document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
    document.querySelectorAll('.tab').forEach(s => s.classList.toggle('on', s.id === 'tab-' + t));
    if (t === 'code') updateGutter();
  }
  document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => showTab(b.dataset.tab));
  $('togglePanel').onclick = () => $('panel').classList.toggle('hidden');
  $('reload').onclick = () => applyPack();
  addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); persist(); applyPack(); }
    if (e.key === 'F1') { e.preventDefault(); $('panel').classList.toggle('hidden'); }
  });

  // ------------------------------------------------------------ world controls
  const env = { worldTime: 2000, worldDays: 0, rain: 0, fov: 70, renderDistance: 112, nightVision: false };
  const cam = { ...world.spawn };
  const ui = {
    time: () => { env.worldTime = +$('time').value; },
    rain: () => { env.rain = +$('rain').value; $('rainOut').textContent = env.rain.toFixed(2); },
    scale: () => { $('scaleOut').textContent = (+$('scale').value).toFixed(2); },
    rd: () => { env.renderDistance = +$('rd').value; $('rdOut').textContent = `${env.renderDistance} blocks (${env.renderDistance / 16} chunks)`; },
    fov: () => { env.fov = +$('fov').value; $('fovOut').textContent = env.fov + '°'; },
  };
  for (const [k, f] of Object.entries(ui)) { $(k).addEventListener('input', f); f(); }
  document.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { env.worldTime = +b.dataset.t; });
  $('dbg').onchange = () => { R.debug.mode = $('dbg').value; };
  $('nv').onchange = () => { env.nightVision = $('nv').checked; };
  $('home').onclick = () => Object.assign(cam, world.spawn);

  const keys = new Set();
  const typing = () => { const a = document.activeElement; return a && /TEXTAREA|INPUT|SELECT/.test(a.tagName) && document.pointerLockElement !== canvas; };
  addEventListener('keydown', e => {
    if (typing()) return;
    if ((e.ctrlKey || e.metaKey) && !/^Control|^Meta/.test(e.code)) return; // shortcuts like Ctrl+S shouldn't move the camera
    keys.add(e.code);
    if (e.code === 'KeyT') { const s = $('speed'); s.value = s.value === '0' ? '1' : '0'; }
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  });
  addEventListener('keyup', e => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());
  canvas.addEventListener('click', () => { canvas.focus(); try { const r = canvas.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch {} });
  document.addEventListener('pointerlockchange', () => { $('hint').style.display = document.pointerLockElement === canvas ? 'none' : ''; });
  addEventListener('mousemove', e => {
    if (document.pointerLockElement !== canvas) return;
    cam.yaw += e.movementX * 0.12; cam.pitch = Math.max(-90, Math.min(90, cam.pitch + e.movementY * 0.12));
  });

  // ------------------------------------------------------------ main loop
  fillPackSel(); fillFiles(); applyPack();
  let last = performance.now(), fpsT = 0, fpsN = 0, fps = 0;
  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    // movement
    const sp = (keys.has('ControlLeft') || keys.has('ControlRight') ? 30 : 10) * dt, y = cam.yaw * deg;
    const fwd = [-Math.sin(y), Math.cos(y)], right = [-Math.cos(y), -Math.sin(y)];
    if (!typing()) {
      const mv = (k, a, b) => { if (keys.has(k)) { cam.x += a * sp; cam.z += b * sp; } };
      mv('KeyW', fwd[0], fwd[1]); mv('KeyS', -fwd[0], -fwd[1]); mv('KeyD', right[0], right[1]); mv('KeyA', -right[0], -right[1]);
      if (keys.has('Space')) cam.y += sp; if (keys.has('ShiftLeft') || keys.has('ShiftRight')) cam.y -= sp;
      const look = 90 * dt;
      if (keys.has('ArrowLeft')) cam.yaw -= look; if (keys.has('ArrowRight')) cam.yaw += look;
      if (keys.has('ArrowUp')) cam.pitch = Math.max(-90, cam.pitch - look); if (keys.has('ArrowDown')) cam.pitch = Math.min(90, cam.pitch + look);
    }
    // time
    env.worldTime += +$('speed').value * 20 * dt;
    if (env.worldTime >= 24000) { env.worldTime -= 24000; env.worldDays++; }
    if (document.activeElement !== $('time')) $('time').value = Math.floor(env.worldTime);
    const h = (Math.floor(env.worldTime / 1000) + 6) % 24, m = Math.floor((env.worldTime % 1000) * 0.06);
    $('timeOut').textContent = `${Math.floor(env.worldTime)} ticks (${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')})`;
    // size
    const scale = +$('scale').value, view = $('view');
    const w = Math.max(64, Math.round(view.clientWidth * scale)), hh = Math.max(64, Math.round(view.clientHeight * scale));
    if (canvas.width !== w || canvas.height !== hh) { canvas.width = w; canvas.height = hh; }
    try { R.render(cam, env, dt); } catch (e) { log('error', 'render: ' + e.message); console.error(e); }
    fpsN++; fpsT += dt; if (fpsT > 0.5) { fps = Math.round(fpsN / fpsT); fpsN = 0; fpsT = 0; }
    $('hud').textContent = `${fps} fps · ${w}×${hh} · ${R.drawCalls} draws\nxyz ${cam.x.toFixed(1)} ${cam.y.toFixed(1)} ${cam.z.toFixed(1)}  yaw ${(((cam.yaw % 360) + 360) % 360).toFixed(0)} pitch ${cam.pitch.toFixed(0)}`;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  window.__sandbox = { R, cam, env, packs, selectPack, log, get pipeline() { return pipeline; } };
}
