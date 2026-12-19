#version 120
uniform sampler2D colortex0; // what the gbuffers (and composites) drew
varying vec2 texcoord;

void main() {
	vec3 color = texture2D(colortex0, texcoord).rgb;
	gl_FragColor = vec4(color, 1.0); // final writes straight to the screen
}
