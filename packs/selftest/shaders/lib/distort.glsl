vec3 distortShadow(vec3 p) {
	float f = length(p.xy) * 0.9 + 0.1;
	return vec3(p.xy / f, p.z * 0.25);
}
