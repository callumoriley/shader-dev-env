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
so errors point at your file and line). Desktop GLSL allows implicit int→float conversions that GLSL ES
doesn't; the sandbox fixes those lines automatically and logs them.

## Known gaps vs. real Iris
No geometry/compute shaders (WebGL2 has none), no entities/hand/particles/weather geometry,
no custom uniforms or custom textures from shaders.properties, no shader option menu
(edit the `#define`s directly). The world, textures and lighting are procedural stand-ins.

Files: `js/world.js` (voxels, light, meshing), `js/pipeline.js` (program compile + uniforms),
`js/renderer.js` (passes), `js/translate.js`, `js/app.js` (UI). Bundled packs live in `packs/`;
run `node build-packs.js` after changing them.
