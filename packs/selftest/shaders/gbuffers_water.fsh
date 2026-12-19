#version 330 core
uniform sampler2D gtexture;
in vec2 texcoord;
in vec2 lmcoord;
in vec4 glcolor;
in vec3 normal;
/* RENDERTARGETS: 0,1,2 */
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outNormal;
layout(location = 2) out vec4 outLight;
void main() {
	outColor = texture(gtexture, texcoord) * glcolor;
	outNormal = vec4(normalize(normal) * 0.5 + 0.5, 1.0);
	outLight = vec4(lmcoord, 0.0, 1.0);
}
