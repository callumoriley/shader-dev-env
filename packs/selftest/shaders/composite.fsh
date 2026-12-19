#version 120
#include "/lib/distort.glsl"
/*
const int colortex0Format = RGBA16F;
const int colortex1Format = RGBA16F;
*/
const int shadowMapResolution = 2048;
const float shadowDistance = 96.0;
const bool shadowHardwareFiltering = true;
const float sunPathRotation = -30.0;

uniform sampler2D colortex0, colortex1, colortex2, depthtex0;
uniform sampler2DShadow shadowtex0;
uniform mat4 gbufferProjectionInverse, gbufferModelViewInverse, shadowModelView, shadowProjection;
uniform vec3 shadowLightPosition, skyColor;
uniform float sunAngle;
varying vec2 texcoord;

void main() {
	vec3 albedo = pow(texture2D(colortex0, texcoord).rgb, vec3(2.2));
	float depth = texture2D(depthtex0, texcoord).r;
	if (depth == 1.0) { gl_FragData[0] = vec4(albedo, 1.0); return; }
	vec3 n = normalize(texture2D(colortex1, texcoord).rgb * 2.0 - 1.0);
	vec2 lm = texture2D(colortex2, texcoord).rg;
	vec4 view = gbufferProjectionInverse * vec4(vec3(texcoord, depth) * 2.0 - 1.0, 1.0);
	view /= view.w;
	vec3 player = (gbufferModelViewInverse * view).xyz + mat3(gbufferModelViewInverse) * n * 0.05;
	vec3 sp = (shadowProjection * (shadowModelView * vec4(player, 1.0))).xyz;
	sp = distortShadow(sp) * 0.5 + 0.5;
	float shadow = shadow2D(shadowtex0, vec3(sp.xy, sp.z - 0.0005)).r;
	float ndl = max(dot(n, normalize(shadowLightPosition)), 0.0);
	float dayness = sunAngle < 0.5 ? 1.0 : 0.08;
	vec3 light = vec3(1.0, 0.92, 0.8) * 2.2 * ndl * shadow * dayness
	           + pow(skyColor, vec3(2.2)) * 0.9 * lm.y * lm.y
	           + vec3(1.0, 0.6, 0.3) * pow(lm.x, 4.0) * 2.0
	           + 0.02;
/* DRAWBUFFERS:0 */
	gl_FragData[0] = vec4(albedo * light, 1.0);
}
