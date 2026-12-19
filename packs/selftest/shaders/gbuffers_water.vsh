#version 330 core
// Iris core-profile style: vaPosition is chunk-relative, chunkOffset moves it next to the camera.
in vec3 vaPosition;
in vec4 vaColor;
in vec2 vaUV0;
in ivec2 vaUV2;
in vec3 vaNormal;
uniform mat4 modelViewMatrix, projectionMatrix;
uniform mat3 normalMatrix;
uniform vec3 chunkOffset;
out vec2 texcoord;
out vec2 lmcoord;
out vec4 glcolor;
out vec3 normal;
void main() {
	gl_Position = projectionMatrix * modelViewMatrix * vec4(vaPosition + chunkOffset, 1.0);
	texcoord = vaUV0;
	lmcoord = (vec2(vaUV2) + 8.0) / 256.0;
	glcolor = vaColor;
	normal = normalMatrix * vaNormal;
}
