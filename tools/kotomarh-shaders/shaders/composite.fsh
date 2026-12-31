#version 120

// ===== Kotomarh Shaders v1.0 — лёгкие эффекты для слабых ПК =====
// Объёмные облака: 3 шага по слою + дешёвый шум, только по небу.
// Тени: карта 1024, 1 или 4 отсчёта, без тяжёлых фильтров.
// Туман: экспоненциальная дымка вдали, мягко и без god rays.
// Значения по умолчанию совпадают с профилем BALANCED.

#define SHADOWS 1 // [0 1]
#define SHADOW_QUALITY 0 // [0 1]
#define SHADOW_DARKNESS 0.62 // [0.35 0.45 0.55 0.62 0.70 0.80 1.00]
#define VOLUMETRIC_CLOUDS 1 // [0 1]
#define CLOUD_AMOUNT 0.85 // [0.25 0.50 0.75 0.85 1.00]
#define DISTANCE_FOG 1 // [0 1]
#define FOG_STRENGTH 0.42 // [0.00 0.15 0.30 0.42 0.55 0.70]
#define COLOR_GRADE 1 // [0 1]
#define CLOUD_STEPS 3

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
    if (proj.x < 0.002 || proj.x > 0.998 || proj.y < 0.002 || proj.y > 0.998 || proj.z < 0.0 || proj.z > 1.0) return 0.0;
    float bias = 0.0014;
#if SHADOW_QUALITY
    float tx = 1.0 / 1024.0;
    float lit = 0.0;
    lit += step(proj.z - bias, texture2D(shadowtex1, proj.xy + vec2(-tx, -tx)).r);
    lit += step(proj.z - bias, texture2D(shadowtex1, proj.xy + vec2( tx, -tx)).r);
    lit += step(proj.z - bias, texture2D(shadowtex1, proj.xy + vec2(-tx,  tx)).r);
    lit += step(proj.z - bias, texture2D(shadowtex1, proj.xy + vec2( tx,  tx)).r);
    lit *= 0.25;
#else
    float lit = step(proj.z - bias, texture2D(shadowtex1, proj.xy).r);
#endif
    return 1.0 - lit;
}
#endif

#if VOLUMETRIC_CLOUDS
float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
}

float noise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float cloudField(vec2 p, float t) {
    vec2 wind = vec2(t * 0.006, t * 0.002);
    return noise2(p * 0.014 + wind);
}

vec4 volumetricClouds(vec3 ro, vec3 rd, vec3 sunDir, float day, float sunset) {
    float base = 190.0;
    float thick = 26.0;
    float ta = (base - ro.y) / rd.y;
    float tb = (base + thick - ro.y) / rd.y;
    float t0 = max(min(ta, tb), 0.0);
    float t1 = min(max(ta, tb), 1400.0);
    if (t1 <= t0) return vec4(0.0);

    vec2 sunXZ = sunDir.xz;
    float sunLen = max(length(sunXZ), 0.001);
    sunXZ /= sunLen;

    float densitySum = 0.0;
    float lightSum = 0.0;
    for (int i = 0; i < CLOUD_STEPS; i++) {
        float f = (float(i) + 0.5) / float(CLOUD_STEPS);
        float t = mix(t0, t1, f);
        vec3 p = ro + rd * t;
        float n = cloudField(p.xz, frameTimeCounter);
        float d = smoothstep(0.48, 0.72, n);
        if (d > 0.001) {
            float nLit = cloudField(p.xz + sunXZ * 18.0, frameTimeCounter);
            float lit = clamp(0.55 + (n - nLit) * 2.6, 0.12, 1.0);
            densitySum += d;
            lightSum += d * lit;
        }
    }
    float density = densitySum / float(CLOUD_STEPS);
    if (density < 0.002) return vec4(0.0);
    float lit = densitySum > 0.0001 ? lightSum / densitySum : 0.5;

    vec3 sunCol = mix(vec3(0.32, 0.37, 0.50), vec3(1.00, 0.96, 0.88), day);
    sunCol = mix(sunCol, vec3(1.00, 0.62, 0.38), sunset * 0.65);
    vec3 shadeCol = mix(vec3(0.09, 0.11, 0.17), vec3(0.60, 0.67, 0.79), day);
    shadeCol = mix(shadeCol, vec3(0.55, 0.42, 0.48), sunset * 0.45);
    vec3 cloudCol = mix(shadeCol, sunCol, clamp(lit * 1.12, 0.0, 1.0));

    float avgT = mix(t0, t1, 0.5);
    float fade = exp(-avgT * 0.00055);
    float horizon = rd.y > 0.0 ? smoothstep(0.0, 0.10, rd.y) : 1.0;
    float alpha = clamp(density * 1.55, 0.0, 0.92) * horizon * fade * CLOUD_AMOUNT;
    return vec4(cloudCol, alpha);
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
            float lit = (1.0 - shadow) * smoothstep(0.0, 0.25, sunHeight);
            color *= mix(vec3(1.0), vec3(1.04, 1.02, 0.97), lit * 0.55);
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
