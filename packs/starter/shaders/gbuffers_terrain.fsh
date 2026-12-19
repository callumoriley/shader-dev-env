#version 120
// gbuffers_terrain.fsh runs once per pixel of every block face.

uniform sampler2D texture;   // the block texture atlas
uniform sampler2D lightmap;  // 16x16 lighting lookup table

varying vec2 texcoord;
varying vec2 lmcoord;
varying vec4 glcolor;

void main() {
	vec4 color = texture2D(texture, texcoord) * glcolor;
	color *= texture2D(lightmap, lmcoord);

	// Try it: uncomment one line, then press Ctrl+S.
	// color.rgb = vec3(lmcoord, 0.0);        // see the lightmap coordinates
	// color.rgb = 1.0 - color.rgb;           // inverted colours

/* DRAWBUFFERS:0 */
	gl_FragData[0] = color; // write to colortex0
}
