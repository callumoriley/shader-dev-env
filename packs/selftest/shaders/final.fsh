#version 120
uniform sampler2D colortex0;
varying vec2 texcoord;
void main() {
	vec3 c = texture2D(colortex0, texcoord).rgb;
	float vignette = 1 - dot(texcoord - 0.5, texcoord - 0.5) * 0.8; // "1" is an int: auto-fixed
	gl_FragColor = vec4(c * vignette, 1.0);
}
