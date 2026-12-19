#version 120
// gbuffers_terrain runs once per vertex of every block face.
// Its job: put the vertex on screen (gl_Position) and pass data to the fragment shader.

varying vec2 texcoord;  // where to read the block texture
varying vec2 lmcoord;   // lightmap coordinate: x = block light (torches), y = sky light
varying vec4 glcolor;   // vertex colour: grass/leaf tint and vanilla ambient occlusion

void main() {
	gl_Position = ftransform(); // same as gl_ProjectionMatrix * gl_ModelViewMatrix * gl_Vertex
	texcoord = (gl_TextureMatrix[0] * gl_MultiTexCoord0).xy;
	lmcoord  = (gl_TextureMatrix[1] * gl_MultiTexCoord1).xy;
	glcolor  = gl_Color;
}
