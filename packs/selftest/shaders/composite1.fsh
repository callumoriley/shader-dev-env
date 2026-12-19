#version 120
// reads the HDR result of composite and writes colortex0 again (tests buffer flipping)
uniform sampler2D colortex0;
varying vec2 texcoord;
void main() {
	vec3 c = texture2D(colortex0, texcoord).rgb;
	c = c / (1.0 + c);           // Reinhard tonemap
	c = pow(c, vec3(1.0 / 2.2)); // back to sRGB
/* DRAWBUFFERS:03 */
	gl_FragData[0] = vec4(c, 1.0);
	gl_FragData[1] = vec4(c, 1.0);
}
