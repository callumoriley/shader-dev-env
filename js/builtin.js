// Built-in programs. These stand in for Minecraft's own "vanilla" rendering when a pack does not
// provide a gbuffers program for some geometry (exactly what Iris does), and for "no shader pack".
// They are written in the same #version 120 style as a pack and go through the same translator.
'use strict';

const BUILTIN = {
  'vanilla_textured.vsh': `#version 120
varying vec2 texcoord;
varying vec2 lmcoord;
varying vec4 glcolor;
void main() {
  gl_Position = ftransform();
  texcoord = (gl_TextureMatrix[0] * gl_MultiTexCoord0).xy;
  lmcoord = (gl_TextureMatrix[1] * gl_MultiTexCoord1).xy;
  glcolor = gl_Color;
  gl_FogFragCoord = length((gl_ModelViewMatrix * gl_Vertex).xyz);
}`,
  'vanilla_textured.fsh': `#version 120
uniform sampler2D texture;
uniform sampler2D lightmap;
uniform int renderStage;
varying vec2 texcoord;
varying vec2 lmcoord;
varying vec4 glcolor;
void main() {
  vec4 color = texture2D(texture, texcoord) * glcolor;
  bool lit = renderStage != MC_RENDER_STAGE_SUN && renderStage != MC_RENDER_STAGE_MOON && renderStage != MC_RENDER_STAGE_CLOUDS;
  if (lit) color *= texture2D(lightmap, lmcoord);
  float fog = clamp((gl_FogFragCoord - gl_Fog.start) * gl_Fog.scale, 0.0, 1.0);
  color.rgb = mix(color.rgb, gl_Fog.color.rgb, fog);
/* DRAWBUFFERS:0 */
  gl_FragData[0] = color;
}`,
  'vanilla_basic.vsh': `#version 120
varying vec4 glcolor;
void main() {
  gl_Position = ftransform();
  glcolor = gl_Color;
  gl_FogFragCoord = length((gl_ModelViewMatrix * gl_Vertex).xyz);
}`,
  'vanilla_basic.fsh': `#version 120
varying vec4 glcolor;
void main() {
  vec4 color = glcolor;
  float fog = clamp((gl_FogFragCoord - gl_Fog.start) * gl_Fog.scale, 0.0, 1.0);
  color.rgb = mix(color.rgb, gl_Fog.color.rgb, fog);
/* DRAWBUFFERS:0 */
  gl_FragData[0] = color;
}`,
  // Used when a pack has no final.fsh: copy colortex0 to the screen.
  'final.vsh': `#version 120
varying vec2 texcoord;
void main() { gl_Position = ftransform(); texcoord = gl_MultiTexCoord0.xy; }`,
  'final.fsh': `#version 120
uniform sampler2D colortex0;
varying vec2 texcoord;
void main() { gl_FragColor = texture2D(colortex0, texcoord); }`,
};

// Buffer viewer (sandbox tool, not part of any pack). Plain GLSL ES.
const DEBUG_VS = `#version 300 es
in vec4 iris_Vertex; out vec2 uv;
void main() { uv = iris_Vertex.xy; gl_Position = vec4(iris_Vertex.xy * 2.0 - 1.0, 0.0, 1.0); }`;
const DEBUG_FS = `#version 300 es
precision highp float;
uniform sampler2D tex; uniform int mode; uniform float near; uniform float far;
in vec2 uv; out vec4 color;
void main() {
  vec4 c = texture(tex, uv);
  if (mode == 1) { float z = c.r * 2.0 - 1.0; float lin = 2.0 * near * far / (far + near - z * (far - near)); c = vec4(vec3(1.0 - clamp(lin / far, 0.0, 1.0)), 1.0); }
  else if (mode == 2) c = vec4(c.rrr, 1.0);
  else c.a = 1.0;
  color = c;
}`;
