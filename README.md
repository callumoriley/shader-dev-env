# Shader sandbox

A browser test world for Minecraft Java shader packs (OptiFine / Iris format), so you can
write and debug a pack without running Minecraft. Open `index.html` in Chrome, Edge or Firefox
(it works straight from disk; no server or install needed).

## What it emulates
- Program set and fallbacks: `gbuffers_*` (basic, textured, textured_lit, skybasic, skytextured,
  clouds, terrain, terrain_solid/cutout, water), `shadow*`, `prepare*`, `deferred*`, `composite*`, `final`;
  `world0/` overrides.
- Buffers: colortex0-15 (with format, clear, clear-colour and mipmap directives, ping-pong flipping),
  depthtex0/1/2, shadowtex0/1, shadowcolor0/1, noisetex, lightmap, normals/specular atlases.
- Directives: `DRAWBUFFERS`, `RENDERTARGETS`, `const` options (shadowMapResolution, shadowDistance,
  sunPathRotation, shadowHardwareFiltering, ...), `#include`, block.properties (mc_Entity),
  parts of shaders.properties (blend.*, alphaTest.*, program.*.enabled, sun/moon/clouds, oldLighting).
- Both GLSL styles: `#version 120` compatibility (gl_FragData, ftransform, gl_ModelViewMatrix...)
  and Iris core profile (`vaPosition`, `chunkOffset`, `modelViewMatrix`...).
- ~90 uniforms with Iris/OptiFine semantics (matrices, celestial positions, time, fog, eye brightness...).

## How it works
WebGL2 only accepts GLSL ES 3.00, so `js/translate.js` rewrites each program (keeping line numbers,
so errors point at your file and line). Desktop drivers accept things GLSL ES doesn't. When WebGL rejects
one of these, the sandbox repairs that line, recompiles, and logs what it changed:
- implicit int→float conversions (`mod(frameCounter, 12.0)`, `x / shadowMapResolution`, `i < 4.0`):
  `js/glslfix.js` works out the type of each expression in the failing statement and adds exactly the
  `float(...)`/`vecN(...)` conversions desktop GLSL would make. Integer division is left alone, so the
  result doesn't change;
- NVIDIA-only leniencies: `const` with a non-constant initializer (logged as a warning, since AMD/Mesa
  reject it too), `void` calls inside comma expressions, and a stray `;` after a function body;
- `uniform sampler2D texture;` in `#version 130`+ code, which would otherwise hide the `texture()` function.

16-bit normalized and SNORM buffer formats (`RGBA16`, `RGB16`, `RGBA8_SNORM`...) can't be rendered to in WebGL2,
so they're stored as half floats. A GPU clamps writes to such buffers (to 0..1 or -1..1, NaN becomes 0) and packs rely
on that, so the sandbox clamps those outputs the same way.

## Known gaps vs. real Iris
No geometry/compute shaders (WebGL2 has none), no entities/hand/particles/weather geometry,
no custom uniforms, custom textures (`texture.*`) or `flip.*` directives from shaders.properties, no shader option menu
(edit the `#define`s directly). The world, textures and lighting are procedural stand-ins.
Without a GPU, browsers fall back to SwiftShader, whose `max(0.0, NaN)` returns NaN where GPUs return 0.0; packs that
lean on the GPU behaviour (SEUS does) show bright speckles or halos there.

Files: `js/world.js` (voxels, light, meshing), `js/pipeline.js` (program compile + uniforms),
`js/renderer.js` (passes), `js/translate.js` + `js/glslfix.js` (GLSL translation), `js/app.js` (UI). Bundled packs live in `packs/`;
run `node build-packs.js` after changing them.
