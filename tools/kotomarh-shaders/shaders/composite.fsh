#version 120

// ===== Kotomarh Shaders v1.5 - lightweight effects for low-end PCs =====
// Clouds: 2-octave 3D noise, 32-step ray march with sun self-shadowing, depth-aware so they cover terrain too.
// Shadows: 512 map, 64 block distance, 1 / 4 / 9 taps, no heavy filters.
// Fog: dynamic visibility (200 blocks day / 150 night, about 55 near bright light), smooth haze,
//      rain haze that fades in gradually ~10 seconds after rain starts, heavier haze and dark clouds in a thunderstorm.
// Default values must match the BALANCED profile.

#define SHADOWS 1 // [0 1]
#define SHADOW_QUALITY 1 // [0 1 2]
#define SHADOW_DARKNESS 0.62 // [0.35 0.45 0.55 0.62 0.70 0.80 1.00]
#define VOLUMETRIC_CLOUDS 1 // [0 1]
#define CLOUD_AMOUNT 0.85 // [0.25 0.50 0.75 0.85 1.00]
#define DISTANCE_FOG 1 // [0 1]
#define FOG_STRENGTH 0.42 // [0.00 0.15 0.30 0.42 0.55 0.70]
#define COLOR_GRADE 1 // [0 1]
#define CLOUD_STEPS 32

// Cloud layer: world Y range and ray march range in blocks.
const float CLOUD_BASE = 180.0;
const float CLOUD_TOP = 228.0;
const float CLOUD_THICK = 48.0;
const float CLOUD_FAR = 520.0;
const float CLOUD_MARCH = 300.0;
const float CLOUD_EXTINCTION = 0.10;

// Visibility limits in blocks.
const float VIS_DAY = 200.0;
const float VIS_NIGHT = 150.0;
const float VIS_LIGHT = 55.0;
const float VIS_RAIN_MUL = 0.86;
const float VIS_STORM_MUL = 0.78;
// Rain haze ramp: wetness accumulates smoothly while raining and lags behind rainStrength,
// so the haze starts about 8-10 seconds after rain begins and fades in gradually over ~20 seconds.
// The rain gate keeps it at zero before rain starts and clears it quickly when rain stops.
const float RAIN_WET_START = 0.035;
const float RAIN_WET_FULL = 0.26;
const float RAIN_GATE_START = 0.35;
const float RAIN_GATE_FULL = 0.90;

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
uniform float rainStrength;
uniform float thunderStrength;
uniform float wetness;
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

// Two-octave 3D noise: large puffs plus smaller billows, no 2D layers.
float cloudField(vec3 p) {
    vec3 q = p * vec3(0.018, 0.030, 0.018);
    q += vec3(frameTimeCounter * 0.006, 0.0, frameTimeCounter * 0.002);
    return noise3(q) * 0.66 + noise3(q * 2.07 + vec3(7.3, 13.1, 5.7)) * 0.34;
}

// Soft 3D density: rounded puffs inside the layer, zero at both borders.
float cloudDensity(vec3 p) {
    float h = (p.y - CLOUD_BASE) / CLOUD_THICK;
    if (h <= 0.0 || h >= 1.0) return 0.0;
    float env = smoothstep(0.0, 0.18, h) * (1.0 - smoothstep(0.82, 1.0, h));
    float n = cloudField(p);
    float shape = n + (env - 0.62) * 0.42;
    return smoothstep(0.54, 0.74, shape);
}

vec4 volumetricClouds(vec3 ro, vec3 rd, vec3 sunDir, float day, float sunset, float maxT, float overcast, float storm) {
    float t0;
    float tExit;
    if (abs(rd.y) < 0.0005) {
        // Horizontal ray: inside the layer it stays in the slab for the whole march.
        if (ro.y <= CLOUD_BASE || ro.y >= CLOUD_TOP) return vec4(0.0);
        t0 = 0.0;
        tExit = CLOUD_MARCH;
    } else {
        float tA = (CLOUD_BASE - ro.y) / rd.y;
        float tB = (CLOUD_TOP - ro.y) / rd.y;
        t0 = max(min(tA, tB), 0.0);
        tExit = max(tA, tB);
    }
    if (t0 >= CLOUD_FAR || t0 >= maxT) return vec4(0.0);
    // March a bounded 300-block segment of the layer in 32 small steps, stopping at terrain.
    float t1 = min(min(tExit, t0 + CLOUD_MARCH), maxT);
    if (t1 <= t0) return vec4(0.0);

    vec3 sunCol = mix(vec3(0.30, 0.35, 0.48), vec3(1.00, 0.97, 0.90), day);
    sunCol = mix(sunCol, vec3(1.00, 0.64, 0.40), sunset * 0.65);
    vec3 shadeCol = mix(vec3(0.07, 0.09, 0.15), vec3(0.58, 0.65, 0.79), day);
    shadeCol = mix(shadeCol, vec3(0.52, 0.40, 0.46), sunset * 0.45);
    // Rain turns clouds grey and darker; a thunderstorm makes them almost black.
    vec3 rainSun = mix(vec3(0.17, 0.19, 0.24), vec3(0.55, 0.58, 0.63), day);
    vec3 rainShade = mix(vec3(0.055, 0.065, 0.09), vec3(0.26, 0.29, 0.34), day);
    sunCol = mix(sunCol, rainSun, overcast * 0.85);
    shadeCol = mix(shadeCol, rainShade, overcast * 0.85);
    vec3 stormSun = vec3(0.075, 0.080, 0.095);
    vec3 stormShade = vec3(0.020, 0.023, 0.032);
    sunCol = mix(sunCol, stormSun, storm * 0.95);
    shadeCol = mix(shadeCol, stormShade, storm * 0.95);
    float weatherDens = 1.0 + overcast * 0.18 + storm * 0.25;
    vec3 lightDir = normalize(sunDir + vec3(0.0, 0.25, 0.0));

    float span = t1 - t0;
    float dt = span / float(CLOUD_STEPS);
    float trans = 1.0;
    vec3 scatter = vec3(0.0);
    for (int i = 0; i < CLOUD_STEPS; i++) {
        float t = t0 + (float(i) + 0.5) * dt;
        vec3 p = ro + rd * t;
        float dens = cloudDensity(p);
        if (dens > 0.003) {
            float densSun = cloudDensity(p + lightDir * 16.0);
            float lit = clamp(0.52 + (dens - densSun) * 1.9, 0.10, 1.0);
            float h = clamp((p.y - CLOUD_BASE) / CLOUD_THICK, 0.0, 1.0);
            lit *= mix(0.62, 1.0, smoothstep(0.08, 0.88, h));
            vec3 cloudCol = mix(shadeCol, sunCol, clamp(lit * 1.20 + 0.06, 0.0, 1.0));
            float a = 1.0 - exp(-dens * dt * CLOUD_EXTINCTION * CLOUD_AMOUNT * weatherDens);
            scatter += trans * a * cloudCol;
            trans *= 1.0 - a;
            if (trans < 0.015) break;
        }
    }
    float optical = 1.0 - trans;
    if (optical < 0.003) return vec4(0.0);
    float distFade = 1.0 - smoothstep(CLOUD_FAR * 0.65, CLOUD_FAR, t0);
    float horizon = rd.y > 0.0 ? smoothstep(0.0, 0.10, rd.y) : 1.0;
    float alpha = clamp(optical * horizon * distFade, 0.0, 0.97);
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
    // Weather: rainStrength and thunderStrength ramp smoothly in vanilla, so clouds and dimming follow them.
    // The rain haze waits for wetness to build up, so it appears gradually several seconds after rain starts.
    float rain = clamp(rainStrength, 0.0, 1.0);
    float storm = clamp(thunderStrength, 0.0, 1.0);
    float rainDim = smoothstep(0.0, 0.90, rain);
    float stormDim = smoothstep(0.0, 0.85, storm);
    float rainGate = smoothstep(RAIN_GATE_START, RAIN_GATE_FULL, rain);
    float rainHaze = smoothstep(RAIN_WET_START, RAIN_WET_FULL, clamp(wetness, 0.0, 1.0)) * rainGate;

    vec3 fogTint = mix(fogColor, vec3(1.00, 0.60, 0.38), sunset * 0.40);
    fogTint = mix(fogTint * 0.55, fogTint, day);
    float fogGrey = dot(fogTint, vec3(0.299, 0.587, 0.114));
    fogTint = mix(fogTint, vec3(fogGrey) * vec3(0.90, 0.94, 1.02), clamp(rainDim * 0.55 + stormDim * 0.25, 0.0, 1.0));

    vec3 rd = normalize(mat3(gbufferModelViewInverse) * viewPos.xyz);
    float sceneDist = sky ? 100000.0 : length(viewPos.xyz);

#if DISTANCE_FOG
    // Day sees about 200 blocks, night about 150. Standing near a bright block light source
    // (campfire, torch, lava, lamp) adapts the eyes and shrinks visibility to roughly 55 blocks.
    float visibility = mix(VIS_NIGHT, VIS_DAY, day);
    float eyeBlock = clamp(float(eyeBrightnessSmooth.x) / 240.0, 0.0, 1.0);
    float lightAdapt = smoothstep(0.25, 0.85, eyeBlock);
    visibility = mix(visibility, VIS_LIGHT, lightAdapt);
    visibility *= mix(1.0, VIS_RAIN_MUL, rainHaze);
    visibility *= mix(1.0, VIS_STORM_MUL, stormDim);
    float fogK = FOG_STRENGTH / 0.42;
#endif

    if (sky) {
#if DISTANCE_FOG
        if (isEyeInWater == 0) {
            float horizon = 1.0 - smoothstep(-0.02, 0.30, rd.y);
            float skyHaze = clamp(FOG_STRENGTH * (0.40 + 0.62 * rainHaze + 0.30 * stormDim), 0.0, 1.0);
            color = mix(color, fogTint, clamp(horizon, 0.0, 1.0) * skyHaze);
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
            // Soft power curve: clear at short range, light haze mid-range, almost opaque at the limit,
            // so distant terrain fades into fog instead of popping out at a hard cutoff.
            float fogX = sceneDist * 1.45 / max(visibility, 1.0);
            float fogAmt = 1.0 - exp(-pow(fogX, 4.0) * fogK);
            color = mix(color, fogTint, clamp(fogAmt, 0.0, 1.0));
        }
#endif
    }

#if VOLUMETRIC_CLOUDS
    // Clouds are composited on every pixel, not only on sky: when flying at cloud height
    // they must cover the terrain below and wrap the camera in white inside a cloud.
    if (isEyeInWater == 0) {
        vec4 cl = volumetricClouds(cameraPosition, rd, sunDirWorld, day, sunset, sceneDist, rainDim, stormDim);
        color = mix(color, cl.rgb, cl.a);
    }
#endif

    /* DRAWBUFFERS:0 */
    gl_FragData[0] = vec4(clamp(color, 0.0, 1.0), 1.0);
}
