#version 120
uniform int renderStage;
uniform float viewWidth, viewHeight;
uniform mat4 gbufferProjectionInverse;
uniform vec3 skyColor, fogColor, upPosition;
varying vec4 glcolor;
void main() {
	vec3 color;
	if (renderStage == MC_RENDER_STAGE_STARS) color = glcolor.rgb;
	else {
		vec4 p = gbufferProjectionInverse * vec4(gl_FragCoord.xy / vec2(viewWidth, viewHeight) * 2.0 - 1.0, 1.0, 1.0);
		float up = dot(normalize(p.xyz), normalize(upPosition));
		color = mix(fogColor, skyColor, smoothstep(0.0, 0.4, up));
	}
/* DRAWBUFFERS:0 */
	gl_FragData[0] = vec4(color, 1.0);
}
