#version 120
attribute vec4 mc_Entity;
attribute vec4 mc_midTexCoord;
uniform float frameTimeCounter;
uniform mat4 gbufferModelView, gbufferModelViewInverse;
uniform vec3 cameraPosition;
varying vec2 texcoord, lmcoord;
varying vec4 glcolor;
varying vec3 normal;
void main() {
	vec4 viewPos = gl_ModelViewMatrix * gl_Vertex;
	vec3 worldPos = (gbufferModelViewInverse * viewPos).xyz + cameraPosition;
	bool top = gl_MultiTexCoord0.y < mc_midTexCoord.y;
	if (mc_Entity.x == 10001 && top) { // int literal compared with float: auto-fixed
		worldPos.x += sin(frameTimeCounter * 2 + worldPos.z) * 0.1;
	}
	if (mc_Entity.x == 10002.0) worldPos.y += sin(frameTimeCounter * 1.5 + worldPos.x) * 0.03;
	viewPos = gbufferModelView * vec4(worldPos - cameraPosition, 1.0);
	gl_Position = gl_ProjectionMatrix * viewPos;
	texcoord = (gl_TextureMatrix[0] * gl_MultiTexCoord0).xy;
	lmcoord = (gl_TextureMatrix[1] * gl_MultiTexCoord1).xy;
	glcolor = gl_Color;
	normal = gl_NormalMatrix * gl_Normal;
}
