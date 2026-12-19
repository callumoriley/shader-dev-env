#version 120
uniform sampler2D texture;
varying vec2 texcoord, lmcoord;
varying vec4 glcolor;
varying vec3 normal;
void main() {
	vec4 albedo = texture2D(texture, texcoord) * glcolor;
/* DRAWBUFFERS:012 */
	gl_FragData[0] = albedo;
	gl_FragData[1] = vec4(normalize(normal) * 0.5 + 0.5, 1.0);
	gl_FragData[2] = vec4(lmcoord, 0.0, 1.0);
}
