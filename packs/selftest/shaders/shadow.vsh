#version 120
#include "/lib/distort.glsl"
attribute vec4 mc_Entity;
varying vec2 texcoord;
varying vec4 glcolor;
void main() {
	gl_Position = ftransform();
	gl_Position.xyz = distortShadow(gl_Position.xyz);
	texcoord = gl_MultiTexCoord0.xy;
	glcolor = gl_Color;
}
