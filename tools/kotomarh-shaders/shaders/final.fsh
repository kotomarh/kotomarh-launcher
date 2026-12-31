#version 120

#define COLOR_GRADE 1 // [0 1]
#define VIGNETTE 0 // [0 1]

uniform sampler2D gcolor;
uniform float rainStrength;
uniform float thunderStrength;

varying vec2 texcoord;

void main() {
    vec3 color = texture2D(gcolor, texcoord).rgb;

    // Weather dimming covers the whole world (terrain, sky, clouds, water and particles):
    // rain darkens slightly, a thunderstorm darkens strongly. Uniforms ramp smoothly by themselves.
    float rain = clamp(rainStrength, 0.0, 1.0);
    float storm = clamp(thunderStrength, 0.0, 1.0);
    float weatherDim = mix(1.0, 0.86, smoothstep(0.0, 0.90, rain)) * mix(1.0, 0.62, smoothstep(0.0, 0.85, storm));
    color *= weatherDim;

#if COLOR_GRADE
    // Subtle color grade: no brightness lift and no color tint.
    float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
    color = mix(vec3(luma), color, 1.04);
    color = clamp((color - 0.5) * 1.02 + 0.5, 0.0, 1.0);
#endif

#if VIGNETTE
    vec2 q = texcoord - 0.5;
    float vig = clamp(1.0 - dot(q, q) * 0.55, 0.78, 1.0);
    color *= vig;
#endif

    gl_FragData[0] = vec4(clamp(color, 0.0, 1.0), 1.0);
}
