#version 120

// ===== Kotomarh Shaders v1.2 - lightweight effects for low-end PCs =====
// Volumetric clouds: 3D noise, 8-step ray march with sun self-shadowing, sky pixels only.
// Shadows: 512 map, 64 block distance, 1 / 4 / 9 taps, no heavy filters.
// Fog: exponential distance haze, soft and without god rays.
// Default values must match the BALANCED profile.

#define SHADOWS 1 // [0 1]
#define SHADOW_QUALITY 1 // [0 1 2]
#define SHADOW_DARKNESS 0.62 // [0.35 0.45 0.55 0.62 0.70 0.80 1.00]
#define VOLUMETRIC_CLOUDS 1 // [0 1]
#define CLOUD_AMOUNT 0.85 // [0.25 0.50 0.75 0.85 1.00]
#define DISTANCE_FOG 1 // [0 1]
#define FOG_STRENGTH 0.42 // [0.00 0.15 0.30 0.42 0.55 0.70]
#define COLOR_GRADE 1 // [0 1]
#define CLOUD_STEPS 8

// Cloud layer: world Y range and ray march range in blocks.
const float CLOUD_BASE = 180.0;
const float CLOUD_TOP = 226.0;
const float CLOUD_THICK = 46.0;
const float CLOUD_FAR = 520.0;
const float CLOUD_EXTINCTION = 0.075;

uniform sampler2D gcolor;
uniform sampler2D depthtex0;
#if SHADOWS
uniform sampler2D shadowtex1;
uniform mat4 shadowProjection;
uniform mat4 shadowModelView;
#endif

uniform mat4 gbufferProjectionInverse;
uniform mat4 gbufferModelViewInverse;
uniform vec3 cameraPosition;
uniform vec3 sunPosition;
uniform vec3 fogColor;
uniform ivec2 eyeBrightnessSmooth;
uniform float near;
uniform float far;
uniform float frameTimeCounter;
uniform int isEyeInWater;

varying vec2 texcoord;

#if SHADOWS
float getShadow(vec3 playerPos) {
    vec4 sp = shadowProjection * (shadowModelView * vec4(playerPos, 1.0));
    if (sp.w <= 0.0001) return 0.0;
    vec3 proj = sp.xyz / sp.w * 0.5 + 0.5;
    if (proj.x < 0.0 || proj.x > 1.0 || proj.y < 0.0 || proj.y > 1.0 || proj.z < 0.0 || proj.z > 1.0) return 0.0;

    // Fade shadows out near the shadow map border instead of cutting them off abruptly.
    float edgeX = smoothstep(0.0, 0.05, proj.x) * (1.0 - smoothstep(0.95, 1.0, proj.x));
    float edgeY = smoothstep(0.0, 0.05, proj.y) * (1.0 - smoothstep(0.95, 1.0, proj.y));
    float edge = edgeX * edgeY;

    float bias = 0.0014;
    float tx = 1.0 / 512.0;
    float lit = 0.0;
#if SHADOW_QUALITY == 2
    // 9 taps with 1-2-1 weights (softest, BEAUTIFUL profile).
    for (int x = -1; x <= 1; x++) {
        for (int y = -1; y <= 1; y++) {
            float w = (x == 0 ? 2.0 : 1.0) * (y == 0 ? 2.0 : 1.0);
            lit += w * step(proj.z - bias, texture2D(shadowtex1, proj.xy + vec2(float(x), float(y)) * tx).r);
        }
    }
    lit /= 16.0;
#elif SHADOW_QUALITY == 1
    // 4 taps at half-texel offsets (soft, BALANCED profile).
    vec2 h = vec2(0.5 * tx);
    lit += step(proj.z - bias, texture2D(shadowtex1, proj.xy + vec2(-h.x, -h.y)).r);
    lit += step(proj.z - bias, texture2D(shadowtex1, proj.xy + vec2( h.x, -h.y)).r);
    lit += step(proj.z - bias, texture2D(shadowtex1, proj.xy + vec2(-h.x,  h.y)).r);
    lit += step(proj.z - bias, texture2D(shadowtex1, proj.xy + vec2( h.x,  h.y)).r);
    lit *= 0.25;
#else
    // 1 tap (fastest, used by the FPS profile when shadows are enabled).
    lit = step(proj.z - bias, texture2D(shadowtex1, proj.xy).r);
#endif
    return (1.0 - lit) * edge;
}
#endif

#if VOLUMETRIC_CLOUDS
float hash31(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
}

float noise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    vec3 u = f * f * (3.0 - 2.0 * f);
    float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
    float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
    float nx00 = mix(n000, n100, u.x);
    float nx10 = mix(n010, n110, u.x);
    float nx01 = mix(n001, n101, u.x);
    float nx11 = mix(n011, n111, u.x);
    return mix(mix(nx00, nx10, u.y), mix(nx01, nx11, u.y), u.z);
}

// True 3D density field: rounded top, eroded base and soft edges, drifting with wind.
float cloudDensity(vec3 p) {
    float h = (p.y - CLOUD_BASE) / CLOUD_THICK;
    if (h <= 0.0 || h >= 1.0) return 0.0;
    vec3 q = p * vec3(0.018, 0.062, 0.018);
    q += vec3(frameTimeCounter * 0.006, 0.0, frameTimeCounter * 0.002);
    float n = noise3(q);
    float bottomBias = -0.28 * (1.0 - smoothstep(0.0, 0.30, h));
    float topBias = -0.40 * smoothstep(0.35, 1.0, h);
    float dens = smoothstep(0.46, 0.68, n + bottomBias + topBias);
    return dens * smoothstep(0.0, 0.04, h);
}

vec4 volumetricClouds(vec3 ro, vec3 rd, vec3 sunDir, float day, float sunset) {
    if (abs(rd.y) < 0.0005) return vec4(0.0);
    float tA = (CLOUD_BASE - ro.y) / rd.y;
    float tB = (CLOUD_TOP - ro.y) / rd.y;
    float t0 = max(min(tA, tB), 0.0);
    float t1 = min(max(tA, tB), CLOUD_FAR);
    if (t1 <= t0) return vec4(0.0);

    vec3 sunCol = mix(vec3(0.32, 0.37, 0.50), vec3(1.00, 0.96, 0.88), day);
    sunCol = mix(sunCol, vec3(1.00, 0.62, 0.38), sunset * 0.65);
    vec3 shadeCol = mix(vec3(0.09, 0.11, 0.17), vec3(0.60, 0.67, 0.79), day);
    shadeCol = mix(shadeCol, vec3(0.55, 0.42, 0.48), sunset * 0.45);
    vec3 lightDir = normalize(sunDir + vec3(0.0, 0.25, 0.0));

    float span = t1 - t0;
    float trans = 1.0;
    vec3 scatter = vec3(0.0);
    for (int i = 0; i < CLOUD_STEPS; i++) {
        // Quadratic spacing: dense samples near the camera (important when inside a cloud),
        // sparse samples far away. Segment length weights match the sample spacing.
        float u = (float(i) + 0.5) / float(CLOUD_STEPS);
        float t = t0 + span * u * u;
        float dt = span * (2.0 * float(i) + 1.0) / (float(CLOUD_STEPS) * float(CLOUD_STEPS));
        vec3 p = ro + rd * t;
        float dens = cloudDensity(p);
        if (dens > 0.002) {
            float densSun = cloudDensity(p + lightDir * 18.0);
            float lit = clamp(0.56 + (dens - densSun) * 1.9, 0.10, 1.0);
            float h = clamp((p.y - CLOUD_BASE) / CLOUD_THICK, 0.0, 1.0);
            lit *= mix(0.66, 1.0, smoothstep(0.10, 0.85, h));
            vec3 cloudCol = mix(shadeCol, sunCol, clamp(lit * 1.15, 0.0, 1.0));
            float a = 1.0 - exp(-dens * dt * CLOUD_EXTINCTION);
            scatter += trans * a * cloudCol;
            trans *= 1.0 - a;
            if (trans < 0.015) break;
        }
    }
    float optical = 1.0 - trans;
    if (optical < 0.003) return vec4(0.0);
    float distFade = 1.0 - smoothstep(CLOUD_FAR * 0.65, CLOUD_FAR, t0);
    float horizon = rd.y > 0.0 ? smoothstep(0.0, 0.10, rd.y) : 1.0;
    float alpha = clamp(optical * horizon * distFade * CLOUD_AMOUNT, 0.0, 0.92);
    return vec4(scatter / max(optical, 0.0001), alpha);
}
#endif

void main() {
    vec3 color = texture2D(gcolor, texcoord).rgb;
    float depth = texture2D(depthtex0, texcoord).r;
    bool sky = depth >= 0.99995;

    vec4 clip = vec4(texcoord * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
    vec4 viewPos = gbufferProjectionInverse * clip;
    viewPos /= viewPos.w;
    vec4 playerPos = gbufferModelViewInverse * viewPos;

    vec3 sunDirWorld = normalize(mat3(gbufferModelViewInverse) * sunPosition);
    float sunHeight = sunDirWorld.y;
    float day = smoothstep(-0.08, 0.22, sunHeight);
    float sunset = (1.0 - smoothstep(0.0, 0.30, abs(sunHeight))) * smoothstep(-0.12, 0.06, sunHeight);
    vec3 fogTint = mix(fogColor, vec3(1.00, 0.60, 0.38), sunset * 0.40);
    fogTint = mix(fogTint * 0.55, fogTint, day);

    if (sky) {
        vec3 rd = normalize(mat3(gbufferModelViewInverse) * viewPos.xyz);
#if DISTANCE_FOG
        if (isEyeInWater == 0) {
            float horizon = 1.0 - smoothstep(-0.02, 0.30, rd.y);
            color = mix(color, fogTint, clamp(horizon, 0.0, 1.0) * 0.40 * FOG_STRENGTH);
        }
#endif
#if VOLUMETRIC_CLOUDS
        if (isEyeInWater == 0 && abs(rd.y) > 0.01) {
            vec4 cl = volumetricClouds(cameraPosition, rd, sunDirWorld, day, sunset);
            color = mix(color, cl.rgb, cl.a);
        }
#endif
    } else {
#if SHADOWS
        if (sunHeight > -0.02) {
            float shadow = getShadow(playerPos.xyz);
            float eyeSky = float(eyeBrightnessSmooth.y) / 240.0;
            shadow *= smoothstep(-0.02, 0.14, sunHeight) * smoothstep(0.04, 0.30, eyeSky);
            vec3 shadowMul = vec3(SHADOW_DARKNESS, SHADOW_DARKNESS * 1.02, SHADOW_DARKNESS * 1.13);
            color *= mix(vec3(1.0), shadowMul, shadow);
        }
#endif
#if DISTANCE_FOG
        if (isEyeInWater == 0) {
            float dist = length(viewPos.xyz);
            float fogAmt = (1.0 - exp(-dist * 0.0022)) * FOG_STRENGTH;
            color = mix(color, fogTint, clamp(fogAmt, 0.0, 0.80));
        }
#endif
    }

    /* DRAWBUFFERS:0 */
    gl_FragData[0] = vec4(clamp(color, 0.0, 1.0), 1.0);
}
