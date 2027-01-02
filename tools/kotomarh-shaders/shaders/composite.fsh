#version 120

// ===== Kotomarh Shaders v2.2.2 - lightweight effects for low-end PCs =====
// Clouds: 2-octave 3D noise, 32-step ray march with sun self-shadowing, depth-aware so they cover terrain too.
// End (The End): no clouds at all; instead a procedural starry sky with a black hole and a glowing accretion disk.
// Shadows: 512 map, 64 block distance, 1 / 4 / 9 taps, no heavy filters.
// Fog: dynamic visibility (200 blocks day / 150 night, about 55 near bright light), smooth haze,
//      rain haze that fades in gradually ~10 seconds after rain starts, heavier haze and dark clouds in a thunderstorm.
// Water: depth-based teal absorption, natural sky/scene reflections (SSR + procedural sky), wind waves,
//        varied rain droplet rings on every water surface (4 rotated layers, per-drop random position/size/speed),
//        waterfall spray: large lively rising mist puffs and arcing droplets only where falling water touches a still pool,
//        plus underwater fog, caustics, Snell window and sun shafts.
//        No block IDs or custom terrain shaders: water is found from depthtex0/depthtex1 and surface orientation.
// Heat haze: rising hot-air refraction above lava (color/depth scan, no block IDs). In hot biomes
//        a weaker shimmer appears only near the distance-fog boundary; in the Nether it replaces
//        the fog across the scene (Iris-only biome/dimension uniforms).
// Default values must match the BALANCED profile.

#define SHADOWS 1 // [0 1]
#define SHADOW_QUALITY 1 // [0 1 2]
#define SHADOW_DARKNESS 0.62 // [0.35 0.45 0.55 0.62 0.70 0.80 1.00]
#define VOLUMETRIC_CLOUDS 1 // [0 1]
#define CLOUD_AMOUNT 0.85 // [0.25 0.50 0.75 0.85 1.00]
#define DISTANCE_FOG 1 // [0 1]
#define FOG_STRENGTH 0.42 // [0.00 0.15 0.30 0.42 0.55 0.70]
#define COLOR_GRADE 1 // [0 1]
#define WATER_EFFECTS 1 // [0 1]
#define END_SKY 1 // [0 1]
#define HEAT_HAZE 1 // [0 1]
#define CLOUD_STEPS 32
#define SSR_STEPS 14
#define SHAFT_STEPS 10

// Cloud layer: world Y range and ray march range in blocks.
const float CLOUD_BASE = 180.0;
const float CLOUD_TOP = 228.0;
const float CLOUD_THICK = 48.0;
const float CLOUD_FAR = 520.0;
const float CLOUD_MARCH = 300.0;
const float CLOUD_EXTINCTION = 0.10;

// Water: maximum absorption depth in blocks, and waterfall particle cell size in blocks.
const float WATER_MAX_DEPTH = 28.0;
const float WF_CELL = 0.62;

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
#if WATER_EFFECTS
uniform sampler2D depthtex1;
uniform mat4 gbufferProjection;
uniform mat4 gbufferModelView;
#endif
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
#if END_SKY || HEAT_HAZE
// Iris-only dimension flags (OptiFine does not define them; guarded by IS_IRIS in main).
uniform bool hasCeiling;
uniform bool hasSkylight;
#endif
#if HEAT_HAZE
uniform float viewWidth;
uniform float viewHeight;
#ifdef IS_IRIS
uniform float temperature;
#endif
#endif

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

// Single-tap sun visibility for underwater shafts: 1 = sunlit, 0 = shadowed.
// Outside the shadow map it returns 1 (sunlit), unlike getShadow which fades to 0.
float sunVisibilityAt(vec3 playerPos) {
    vec4 sp = shadowProjection * (shadowModelView * vec4(playerPos, 1.0));
    if (sp.w <= 0.0001) return 1.0;
    vec3 proj = sp.xyz / sp.w * 0.5 + 0.5;
    if (proj.x < 0.0 || proj.x > 1.0 || proj.y < 0.0 || proj.y > 1.0 || proj.z < 0.0 || proj.z > 1.0) return 1.0;
    float lit = step(proj.z - 0.0014, texture2D(shadowtex1, proj.xy).r);
    float edge = smoothstep(0.0, 0.05, proj.x) * (1.0 - smoothstep(0.95, 1.0, proj.x))
               * smoothstep(0.0, 0.05, proj.y) * (1.0 - smoothstep(0.95, 1.0, proj.y));
    return mix(1.0, lit, edge);
}
#endif

#if VOLUMETRIC_CLOUDS
float hash31(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
}

float cloudNoise3(vec3 p) {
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
    return cloudNoise3(q) * 0.66 + cloudNoise3(q * 2.07 + vec3(7.3, 13.1, 5.7)) * 0.34;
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

#if END_SKY
// The End sky: a deep black-purple star field with a distant black hole and a glowing accretion
// disk. Everything is derived from the view direction, so the sky is anchored to the world.
float endHash21(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

float endHash31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
}

float endNoise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float n000 = endHash31(i + vec3(0.0, 0.0, 0.0));
    float n100 = endHash31(i + vec3(1.0, 0.0, 0.0));
    float n010 = endHash31(i + vec3(0.0, 1.0, 0.0));
    float n110 = endHash31(i + vec3(1.0, 1.0, 0.0));
    float n001 = endHash31(i + vec3(0.0, 0.0, 1.0));
    float n101 = endHash31(i + vec3(1.0, 0.0, 1.0));
    float n011 = endHash31(i + vec3(0.0, 1.0, 1.0));
    float n111 = endHash31(i + vec3(1.0, 1.0, 1.0));
    return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
               mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
}

// Stars: dense 3D grid of tiny pinpoint stars with their own colour, size and twinkle.
// Cells are checked in a 2x2x2 block around the view ray, so stars are never clipped at
// cell faces and the sky has no square seams. The soft halo is round in 3D space too.
vec3 endStarLayer(vec3 d, float scale, float keep, float sizeMin, float sizeMax, float t, float gain) {
    vec3 p = d * scale;
    vec3 base = floor(p - 0.5);
    vec3 acc = vec3(0.0);
    for (int ix = 0; ix < 2; ix++) {
        for (int iy = 0; iy < 2; iy++) {
            for (int iz = 0; iz < 2; iz++) {
                vec3 c = base + vec3(float(ix), float(iy), float(iz));
                float h0 = endHash31(c + vec3(1.7, 9.2, 3.5));
                if (h0 < keep) {
                    float h1 = endHash31(c + vec3(8.3, 2.1, 5.9));
                    float h2 = endHash31(c + vec3(4.7, 6.5, 1.3));
                    float h3 = endHash31(c + vec3(7.9, 0.6, 8.1));
                    float h4 = endHash31(c + vec3(2.4, 5.1, 6.6));
                    vec3 q = c + vec3(0.22 + 0.56 * h1, 0.22 + 0.56 * h2, 0.22 + 0.56 * h3);
                    float dist = length(p - q);
                    float size = mix(sizeMin, sizeMax, h4 * h4);
                    if (dist < size * 2.6) {
                        float core = 1.0 - smoothstep(0.35 * size, size, dist);
                        float halo = exp(-dist * dist / (size * size * 3.5)) * 0.30;
                        float tw = 0.72 + 0.28 * sin(t * (0.6 + 2.2 * h1) + h2 * 6.2831 + h3 * 4.7);
                        float bright = (0.55 + 0.75 * h4) * gain * tw;
                        vec3 tint = mix(vec3(0.72, 0.82, 1.00), vec3(1.00, 0.88, 0.72), step(0.72, h3));
                        acc += tint * bright * (core + halo);
                    }
                }
            }
        }
    }
    return acc;
}

vec3 endSkyColor(vec3 d, float t) {
    vec3 bhDir = normalize(vec3(0.42, 0.58, 0.70));
    vec3 bhRight = normalize(cross(vec3(0.0, 1.0, 0.0), bhDir));
    vec3 bhUp = cross(bhDir, bhRight);
    vec3 col = vec3(0.004, 0.002, 0.010);
    float facing = dot(d, bhDir);
    vec2 p = vec2(0.0);
    float pr = 100.0;
    vec3 dStars = d;
    if (facing > 0.08) {
        p = vec2(dot(d, bhRight), dot(d, bhUp)) / facing;
        pr = length(p);
        // Gravity bends the view rays around the hole: stars near it smear tangentially.
        dStars = normalize(d + bhDir * (0.034 / (pr * pr + 0.022)));
    }
    // Dense field of tiny stars plus rare brighter ones, all round and world-anchored.
    col += endStarLayer(dStars, 36.0, 0.82, 0.030, 0.070, t, 1.00);
    col += endStarLayer(dStars + vec3(0.37, 0.11, 0.73), 15.0, 0.30, 0.035, 0.075, t * 0.7, 1.10);
    // Faint purple-blue nebulae with fine structure.
    float nb1 = endNoise3(d * 2.6 + vec3(1.7, 0.0, 4.2));
    float nb2 = endNoise3(d * 5.3 + vec3(8.1, 3.3, 0.0));
    float nb3 = endNoise3(d * 11.0 + vec3(0.0, 5.1, 2.7));
    float nb = smoothstep(0.40, 0.86, nb1 + (nb3 - 0.5) * 0.18);
    col += mix(vec3(0.030, 0.014, 0.070), vec3(0.012, 0.045, 0.080), nb2) * nb * (0.70 + 0.50 * nb3) * 0.85;

    if (facing > 0.08) {
        float rs = 0.105;
        // Disk plane: tilted slightly, rp.y > 0 is the far side of the disk.
        vec2 rp = vec2(p.x * 0.906 + p.y * 0.423, -p.x * 0.423 + p.y * 0.906);
        vec2 e = vec2(rp.x, rp.y / 0.30);
        float re = length(e);
        // Very slow rigid rotation of the whole accretion disk in one fixed direction.
        // The pattern is rotated in angle only: radial structure stays put, so nothing
        // flows inward or outward as a wave in radius.
        const float BH_SPIN = 0.030;
        float spin = t * BH_SPIN;
        float cs = cos(spin);
        float sn = sin(spin);
        vec2 er = vec2(e.x * cs - e.y * sn, e.x * sn + e.y * cs);
        float ar = atan(er.y, er.x);
        // Turbulent streaks and radial lanes keep fixed radii and turn rigidly with the disk.
        float turb = endNoise3(vec3(er.x * 7.0, er.y * 9.0, re * 18.0));
        float turb2 = endNoise3(vec3(er.x * 19.0, er.y * 23.0, re * 36.0));
        float lanes = 0.70 + 0.30 * sin(re * 55.0 + ar * 2.0 + turb * 4.0);
        float streak = 0.76 + 0.24 * sin(ar * 7.0 + re * 26.0 + turb2 * 5.0);
        float disk = smoothstep(0.125, 0.180, re) * (1.0 - smoothstep(0.30, 0.44, re));
        // Hot inner edge, a bright thin mid ring and a softer outer ring.
        float d1 = (re - 0.205) / 0.022;
        float d2 = (re - 0.275) / 0.018;
        float rings = 0.52 + 0.32 * exp(-d1 * d1) + 0.16 * exp(-d2 * d2);
        float heat = clamp(1.0 - (re - 0.14) / 0.30, 0.0, 1.0);
        // Relativistic beaming: the approaching (left) side is hotter and brighter.
        float dop = 0.60 + 0.65 * clamp(0.5 - 0.5 * (rp.x / max(re, 0.001)), 0.0, 1.0);
        vec3 diskCol = mix(vec3(0.95, 0.24, 0.04), vec3(1.00, 0.55, 0.14), smoothstep(0.0, 0.55, heat));
        diskCol = mix(diskCol, vec3(1.00, 0.92, 0.78), pow(heat, 3.0));
        diskCol *= (0.60 + 0.40 * heat) * (0.82 + 0.30 * turb) * dop * 1.35;
        float diskA = clamp(disk * rings * streak * lanes * (0.55 + 0.45 * heat) * 1.30, 0.0, 1.0);
        float front = 1.0 - smoothstep(-0.045, 0.045, rp.y);
        float shadow = 1.0 - smoothstep(rs * 0.92, rs * 1.04, pr);
        // Far half of the disk first, then the black event horizon, then the near half crossing in front.
        col = mix(col, diskCol, diskA * (1.0 - front));
        col *= 1.0 - shadow;
        col = mix(col, diskCol, diskA * front);
        // Lensed image of the far side arching over the top of the shadow.
        float ad = (pr - rs * 1.14) / 0.016;
        float arch = exp(-ad * ad) * smoothstep(0.0, 0.028, rp.y);
        col += vec3(1.00, 0.74, 0.44) * arch * 0.85;
        // Thin bright photon ring around the shadow, a fainter wider ring and a warm outer halo.
        float rd = (pr - rs * 1.045) / 0.005;
        float ring = exp(-rd * rd);
        float rd2 = (pr - rs * 1.26) / 0.020;
        float ring2 = exp(-rd2 * rd2);
        col += vec3(1.00, 0.80, 0.52) * ring * 1.55;
        col += vec3(1.00, 0.56, 0.28) * ring2 * 0.22;
        float halo = exp(-max(pr - rs, 0.0) * 24.0) * (1.0 - shadow);
        col += vec3(1.00, 0.48, 0.20) * halo * 0.20;
    }
    return col;
}
#endif

#if WATER_EFFECTS
float hash21(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

// Cheap value noise in world XZ for waterfall spray particles.
float waterNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// One rotated layer of rain droplets. Every grid cell gets its own drop: random position
// inside the cell, maximum radius, expansion speed, wavelength and strength. A single
// fixed ring template per cell looked copy-pasted on every block, so four rotated layers
// with different scales overlap to break the grid. density hides most drops in drizzle
// and lets them all appear in steady rain or a thunderstorm.
void addRipple(vec2 p, float scale, float angle, float speed, vec2 seed, float t, float density, inout vec2 slope, inout float crest) {
    float cs = cos(angle);
    float sn = sin(angle);
    vec2 pr = vec2(p.x * cs - p.y * sn, p.x * sn + p.y * cs);
    vec2 q = pr / scale + seed;
    vec2 id = floor(q);
    vec2 f = fract(q);

    float h0 = hash21(id + vec2(11.3, 4.7));
    float h1 = hash21(id + vec2(37.1, 81.3));
    float h2 = hash21(id + vec2(5.2, 17.9));
    float h3 = hash21(id + vec2(23.9, 61.4));
    float h4 = hash21(id + vec2(43.7, 9.2));
    float h5 = hash21(id + vec2(71.3, 29.6));
    float h6 = hash21(id + vec2(53.1, 47.8));

    // Per-drop rain threshold: light rain shows only a few sparse drops.
    float th = h6 * 0.72;
    float rainActive = smoothstep(th, th + 0.16, density);
    if (rainActive <= 0.001) return;

    // Keep each ring inside its cell (no seams), with a different size per drop.
    float maxR = 0.26 + 0.20 * h2;
    float margin = maxR + 0.02;
    vec2 center = vec2(margin + (1.0 - 2.0 * margin) * h0,
                       margin + (1.0 - 2.0 * margin) * h1);

    float phase = fract(t * speed * (0.70 + 0.60 * h3) + h4);
    float radius = phase * maxR;
    vec2 d = f - center;
    float dist = length(d);
    float ring = dist - radius;
    float fade = 1.0 - phase;
    fade *= fade;
    float env = exp(-ring * ring * 45.0) * fade;
    float k = 20.0 + 12.0 * h5;
    float snW = sin(ring * k);
    float csW = cos(ring * k);
    // Radial derivative of env * sin(k * ring), with per-drop strength.
    float amp = rainActive * (0.70 + 0.60 * h5);
    float dh = env * (k * csW - 90.0 * ring * snW) * amp;
    vec2 dir = d / max(dist, 0.0001);
    // Slope in rotated cell space -> back to world XZ by the inverse rotation.
    vec2 worldDir = vec2(cs * dir.x + sn * dir.y, -sn * dir.x + cs * dir.y);
    slope += worldDir * dh * (0.014 / scale);
    crest += max(snW, 0.0) * env * rainActive * (0.65 + 0.55 * h5);
}

// Probe points in a small world-space disc above the pool surface. If translucent water
// covers the projected probe closer than the probe point itself, there is a vertical water
// column (a waterfall) at that place. Returns smooth 0..1 proximity to the actual contact:
// high right around the column footprint and zero beyond ~1.25 blocks, so the spray stays
// strictly at the water-water contact. No block IDs are needed.
float waterfallProximity(vec3 poolWorld, vec3 poolRel) {
    float best = 0.0;
    for (int ri = 0; ri < 4; ri++) {
        float rad = 0.45 + float(ri) * 0.50;
        float a0 = float(ri) * 0.55;
        for (int ai = 0; ai < 6; ai++) {
            float ang = a0 + float(ai) * 1.0471976;
            vec2 off = vec2(cos(ang), sin(ang)) * rad;
            vec3 probeRel = poolRel + vec3(off.x, 0.55, off.y);
            vec3 probeView = (gbufferModelView * vec4(probeRel, 1.0)).xyz;
            float probeLin = -probeView.z;
            if (probeLin > 0.05) {
                vec4 probeClip = gbufferProjection * vec4(probeView, 1.0);
                if (probeClip.w > 0.0001) {
                    vec2 puv = probeClip.xy / probeClip.w * 0.5 + 0.5;
                    if (puv.x > 0.002 && puv.x < 0.998 && puv.y > 0.002 && puv.y < 0.998) {
                        float pd0 = texture2D(depthtex0, puv).r;
                        if (pd0 < 0.99995) {
                            vec4 h0 = gbufferProjectionInverse * vec4(puv * 2.0 - 1.0, pd0 * 2.0 - 1.0, 1.0);
                            h0 /= h0.w;
                            float lin0 = -h0.z;
                            if (lin0 < probeLin - 0.08) {
                                float pd1 = texture2D(depthtex1, puv).r;
                                bool translucent = pd1 >= 0.99995;
                                if (!translucent && pd1 > pd0 + 0.0000005) {
                                    vec4 h1 = gbufferProjectionInverse * vec4(puv * 2.0 - 1.0, pd1 * 2.0 - 1.0, 1.0);
                                    h1 /= h1.w;
                                    translucent = (-h1.z) - lin0 > 0.03;
                                }
                                if (translucent) {
                                    vec3 hw = (gbufferModelViewInverse * h0).xyz + cameraPosition;
                                    float hd = length(poolWorld.xz - hw.xz);
                                    float w = 1.0 - smoothstep(0.12, 1.25, hd);
                                    best = max(best, w);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    return best;
}

// Project a world-space sprite center into screen UV and return true when the current pixel
// lies inside its disc. spriteUV is normalized to the disc (0 at center, 1 at the rim).
bool waterSprite(vec3 worldCenter, float radius, vec2 screenUV, out vec2 spriteUV) {
    spriteUV = vec2(0.0);
    vec3 vp = (gbufferModelView * vec4(worldCenter - cameraPosition, 1.0)).xyz;
    if (vp.z > -0.12) return false;
    vec4 cp = gbufferProjection * vec4(vp, 1.0);
    if (cp.w <= 0.0001) return false;
    vec2 cuv = cp.xy / cp.w * 0.5 + 0.5;
    vec2 rad = vec2(gbufferProjection[0][0], gbufferProjection[1][1]) * (radius / cp.w) * 0.5;
    if (rad.x < 0.00002 || rad.y < 0.00002) return false;
    spriteUV = (screenUV - cuv) / rad;
    return dot(spriteUV, spriteUV) < 1.0;
}

// Waterfall spray particles, localized to the contact field (fallProx) on the pool surface:
// world-anchored large soft mist puffs that billow up, expand and fade like campfire smoke,
// plus bright droplets that arc up high and fall back. Each 0.62-block world cell emits its
// own puffs with random phase, drift, lifetime and size; no flat white sheet or surface wash.
void waterfallParticles(vec3 wpos, float fallProx, float day, float weatherTone, float ft, vec2 screenUV, inout vec3 color) {
    vec2 baseCell = floor(wpos.xz / WF_CELL);
    for (int cx = -3; cx <= 3; cx++) {
        for (int cz = -3; cz <= 3; cz++) {
            vec2 cid = baseCell + vec2(float(cx), float(cz));
            float h0 = hash21(cid + vec2(3.1, 17.7));
            float h1 = hash21(cid + vec2(29.3, 7.9));
            float h2 = hash21(cid + vec2(11.9, 43.1));
            float h3 = hash21(cid + vec2(47.3, 23.7));
            float h4 = hash21(cid + vec2(61.7, 5.3));
            float h5 = hash21(cid + vec2(83.1, 37.9));
            float h6 = hash21(cid + vec2(97.3, 59.1));
            float h7 = hash21(cid + vec2(13.7, 71.3));

            // Rising mist puffs, like campfire smoke: most cells keep emitting lively billows.
            if (h7 > 0.22) {
                float rainActive = smoothstep(0.08, 0.62, fallProx + (h0 - 0.5) * 0.36);
                if (rainActive > 0.01) {
                    float ph = fract(ft * (0.34 + 0.24 * h1) + h2);
                    float life = smoothstep(0.0, 0.14, ph) * (1.0 - smoothstep(0.52, 0.90, ph));
                    if (life > 0.01) {
                        vec2 jit = vec2(0.12 + 0.76 * h3, 0.12 + 0.76 * h4);
                        vec2 anchor = (cid + jit) * WF_CELL;
                        float ang = h5 * 6.2831853;
                        vec2 drift = vec2(cos(ang), sin(ang)) * (0.20 + 0.46 * h6);
                        vec2 pxz = anchor + drift * ph;
                        float rise = (0.62 + 0.70 * h6) * ph * (0.35 + 0.65 * ph);
                        float radius = 0.14 + 0.36 * ph;
                        vec3 center = vec3(pxz.x, wpos.y + 0.05 + rise, pxz.y);
                        vec2 sd;
                        if (waterSprite(center, radius, screenUV, sd)) {
                            float dist = length(sd);
                            vec2 nq = sd * 1.7 + vec2(h0 * 19.0, h1 * 13.0) + vec2(ft * 0.30, -ft * 0.20);
                            float n = waterNoise(nq);
                            float shape = (1.0 - smoothstep(0.10, 0.94, dist + (n - 0.5) * 0.70))
                                        * (1.0 - smoothstep(0.72, 1.0, dist));
                            vec3 mistCol = mix(vec3(0.16, 0.22, 0.29), vec3(0.88, 0.94, 0.99), day) * weatherTone;
                            color = mix(color, mistCol, clamp(shape * life * rainActive * 0.72, 0.0, 0.82));
                        }
                    }
                }
            }

            // Large bright spray droplets thrown up at the contact and falling back.
            if (h7 < 0.86) {
                float dAct = smoothstep(0.10, 0.62, fallProx + (h4 - 0.5) * 0.40);
                if (dAct > 0.01) {
                    float dph = fract(ft * (0.82 + 0.58 * h6) + h3);
                    float dLife = smoothstep(0.0, 0.08, dph) * (1.0 - smoothstep(0.74, 1.0, dph));
                    if (dLife > 0.01) {
                        vec2 jit2 = vec2(0.14 + 0.72 * h5, 0.14 + 0.72 * h2);
                        vec2 anchor2 = (cid + jit2) * WF_CELL;
                        float ang2 = h0 * 6.2831853;
                        vec2 dir2 = vec2(cos(ang2), sin(ang2));
                        vec2 pxz2 = anchor2 + dir2 * dph * (0.32 + 0.26 * h1);
                        float arc = 4.0 * (0.42 + 0.30 * h3) * dph * (1.0 - dph);
                        float radius2 = 0.036 + 0.028 * h5;
                        vec3 center2 = vec3(pxz2.x, wpos.y + 0.04 + arc, pxz2.y);
                        vec2 sd2;
                        if (waterSprite(center2, radius2, screenUV, sd2)) {
                            float dist2 = length(sd2);
                            float dotA = (1.0 - smoothstep(0.20, 1.0, dist2)) * dLife * dAct;
                            vec3 dropCol = vec3(0.70, 0.89, 1.00) * (0.42 + 0.58 * day) * weatherTone;
                            color = mix(color, dropCol, clamp(dotA * 1.05, 0.0, 0.95));
                        }
                    }
                }
            }
        }
    }
}

// Two moving caustic webs: the bright lines trace where the warped sine products cross zero.
float waterCaustic(vec2 p, float t) {
    float a1 = sin(p.x * 1.9 + sin(p.y * 1.4 + t * 0.9) * 1.5 + t * 0.7);
    float b1 = sin(p.y * 2.2 + sin(p.x * 1.2 - t * 0.6) * 1.4 - t * 0.9);
    vec2 q = vec2(p.x * 0.72 + p.y * 0.69, -p.x * 0.69 + p.y * 0.72) * 2.6;
    float a2 = sin(q.x + t * 1.3 + sin(q.y * 0.7 - t) * 1.2);
    float b2 = sin(q.y - t * 0.8 + sin(q.x * 0.9 + t * 0.6) * 1.1);
    float c1 = pow(clamp(1.0 - abs(a1 * b1), 0.0, 1.0), 4.0);
    float c2 = pow(clamp(1.0 - abs(a2 * b2), 0.0, 1.0), 4.0);
    return c1 * 0.65 + c2 * 0.35;
}

// Underwater sun shafts: march the view ray up to ~24 blocks, test sun visibility in the
// shadow map and modulate the scattering with moving streaks aligned with the sun direction.
vec3 underwaterShafts(vec3 rd, vec3 sunDir, float sunVis, float len) {
    if (sunVis <= 0.001) return vec3(0.0);
    vec3 rdView = mat3(gbufferModelView) * rd;
    vec2 perp = normalize(vec2(-sunDir.z, sunDir.x) + vec2(0.0001, 0.0));
    float stepLen = len / float(SHAFT_STEPS);
    float acc = 0.0;
    for (int i = 0; i < SHAFT_STEPS; i++) {
        float t = (float(i) + 0.5) * stepLen;
        vec3 pRel = mat3(gbufferModelViewInverse) * (rdView * t);
        vec3 pWorld = pRel + cameraPosition;
        float sv = 1.0;
#if SHADOWS
        sv = sunVisibilityAt(pRel);
#endif
        float along = dot(pWorld.xz, perp);
        float b1 = sin(along * 0.70 + pWorld.y * 0.13 + frameTimeCounter * 0.85);
        float b2 = sin(along * 1.75 - pWorld.y * 0.21 - frameTimeCounter * 1.25 + 1.7);
        float streak = smoothstep(0.08, 0.92, 0.5 + 0.30 * b1 + 0.20 * b2);
        acc += sv * streak * exp(-t * 0.045);
    }
    acc /= float(SHAFT_STEPS);
    float cosA = dot(rd, sunDir);
    float phase = 0.35 + 0.65 * pow(clamp(cosA * 0.5 + 0.5, 0.0, 1.0), 2.5);
    return vec3(0.42, 0.78, 0.80) * (acc * phase * sunVis * 0.62);
}

// Procedural sky/cloud fallback for water reflection rays that miss screen-space geometry.
vec3 waterSkyReflection(vec3 wpos, vec3 R, vec3 sunDir, float day, float sunset, float rainDim, float stormDim, float endDim) {
#if END_SKY
    // In the End the reflection is the starry black-hole sky, never clouds.
    if (endDim > 0.5) return endSkyColor(R, frameTimeCounter) * 0.9;
#endif
    float up = clamp(R.y, 0.0, 1.0);
    float horizonMix = pow(1.0 - up, 3.0);
    vec3 daySky = mix(vec3(0.16, 0.36, 0.72), vec3(0.62, 0.76, 0.88), horizonMix);
    vec3 nightSky = mix(vec3(0.010, 0.020, 0.050), vec3(0.035, 0.050, 0.085), horizonMix);
    vec3 col = mix(nightSky, daySky, day);
    vec3 sunsetSky = mix(vec3(0.30, 0.20, 0.34), vec3(1.00, 0.54, 0.32), horizonMix);
    col = mix(col, sunsetSky, sunset * 0.70);
    float sunGlow = pow(max(dot(R, sunDir), 0.0), 6.0);
    col += vec3(1.00, 0.82, 0.60) * sunGlow * 0.30 * smoothstep(-0.08, 0.15, sunDir.y);

    // Bad weather greys the sky and darkens it; a thunderstorm makes it lead-grey.
    col = mix(col, vec3(0.32, 0.35, 0.40) * (0.18 + 0.82 * day), rainDim * 0.78);
    col = mix(col, vec3(0.045, 0.052, 0.065) * (0.30 + 0.70 * day), stormDim * 0.92);

#if VOLUMETRIC_CLOUDS
    // Cloud puffs above the horizon: one cheap density sample at the cloud layer's midpoint.
    if (R.y > 0.015) {
        float tc = (CLOUD_BASE + CLOUD_THICK * 0.45 - wpos.y) / R.y;
        if (tc > 0.0 && tc < CLOUD_FAR * 1.4) {
            float dens = cloudDensity(wpos + R * tc);
            float cover = smoothstep(0.06, 0.70, dens);
            vec3 cSun = mix(vec3(0.30, 0.35, 0.48), vec3(1.00, 0.97, 0.90), day);
            cSun = mix(cSun, vec3(1.00, 0.64, 0.40), sunset * 0.65);
            vec3 cShade = mix(vec3(0.07, 0.09, 0.15), vec3(0.58, 0.65, 0.79), day);
            cShade = mix(cShade, vec3(0.52, 0.40, 0.46), sunset * 0.45);
            vec3 cRainSun = mix(vec3(0.17, 0.19, 0.24), vec3(0.55, 0.58, 0.63), day);
            vec3 cRainShade = mix(vec3(0.055, 0.065, 0.09), vec3(0.26, 0.29, 0.34), day);
            cSun = mix(cSun, cRainSun, rainDim * 0.85);
            cShade = mix(cShade, cRainShade, rainDim * 0.85);
            cSun = mix(cSun, vec3(0.075, 0.080, 0.095), stormDim * 0.95);
            cShade = mix(cShade, vec3(0.020, 0.023, 0.032), stormDim * 0.95);
            vec3 cCol = mix(cShade, cSun, 0.62);
            float cfade = 1.0 - smoothstep(CLOUD_FAR * 0.8, CLOUD_FAR * 1.4, tc);
            col = mix(col, cCol, cover * 0.85 * cfade);
        }
    }
#endif
    return col;
}
#endif

#if HEAT_HAZE
// Orange-yellow lava/fire pixels. Bright red channel with a large red-blue gap and low blue.
float lavaColorMask(vec3 c) {
    float bright = smoothstep(0.50, 0.85, c.r);
    float orange = smoothstep(0.25, 0.55, c.r - c.b) * smoothstep(0.10, 0.28, c.r - c.g);
    float lowBlue = 1.0 - smoothstep(0.18, 0.40, c.b);
    return bright * orange * lowBlue;
}

// Heat contribution of a lava pixel found below/next to the current pixel. Only pixels that are
// not closer than the lava are refracted by it, so a block in front of lava stays sharp.
float lavaHeatTap(vec2 baseUV, float rawDepth, vec2 offset, float weight) {
    vec2 suv = baseUV + offset;
    if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) return 0.0;
    float d = texture2D(depthtex0, suv).r;
    if (d >= 0.99995) return 0.0;
    if (rawDepth < d - 0.0025) return 0.0;
    float m = lavaColorMask(texture2D(gcolor, suv).rgb);
    return m * weight;
}
#endif

void main() {
    vec2 baseUV = texcoord;
    float rawDepth = texture2D(depthtex0, baseUV).r;
    bool rawSky = rawDepth >= 0.99995;

    vec4 rawClip = vec4(baseUV * 2.0 - 1.0, rawDepth * 2.0 - 1.0, 1.0);
    vec4 rawViewPos = gbufferProjectionInverse * rawClip;
    rawViewPos /= rawViewPos.w;
    vec3 rawRd = normalize(mat3(gbufferModelViewInverse) * rawViewPos.xyz);
    float rawDist = rawSky ? 100000.0 : length(rawViewPos.xyz);

    float warmBiome = 0.0;
    float netherDim = 0.0;
    float heatFog = 0.0;
#if HEAT_HAZE
#ifdef IS_IRIS
    warmBiome = smoothstep(0.84, 1.00, temperature);
    netherDim = (hasCeiling && !hasSkylight) ? 1.0 : 0.0;
#endif
    heatFog = max(warmBiome, netherDim);

    // 1) Lava haze: scan downward for lava pixels (no block IDs). Hot air rises, so the
    //    column above and slightly around lava refracts the scene behind it.
    float aspect = max(viewWidth, 1.0) / max(viewHeight, 1.0);
    float lavaHeat = 0.0;
    lavaHeat = max(lavaHeat, lavaHeatTap(baseUV, rawDepth, vec2( 0.000,        -0.028), 1.00));
    lavaHeat = max(lavaHeat, lavaHeatTap(baseUV, rawDepth, vec2( 0.012 / aspect, -0.070), 0.94));
    lavaHeat = max(lavaHeat, lavaHeatTap(baseUV, rawDepth, vec2(-0.012 / aspect, -0.070), 0.94));
    lavaHeat = max(lavaHeat, lavaHeatTap(baseUV, rawDepth, vec2( 0.020 / aspect, -0.120), 0.88));
    lavaHeat = max(lavaHeat, lavaHeatTap(baseUV, rawDepth, vec2(-0.020 / aspect, -0.120), 0.88));
    lavaHeat = max(lavaHeat, lavaHeatTap(baseUV, rawDepth, vec2( 0.028 / aspect, -0.180), 0.80));
    lavaHeat = max(lavaHeat, lavaHeatTap(baseUV, rawDepth, vec2(-0.028 / aspect, -0.180), 0.80));
    lavaHeat = max(lavaHeat, lavaHeatTap(baseUV, rawDepth, vec2( 0.000,        -0.260), 0.68));
    lavaHeat = max(lavaHeat, lavaHeatTap(baseUV, rawDepth, vec2( 0.000,        -0.350), 0.56));

    // 2) Ambient heat: the Nether shimmers almost everywhere. Warm biomes stay calm up close and
    //    shimmer only around the distance-fog boundary (roughly 45-85% of visibility), weaker
    //    than the first version, so only the far haze edge distorts. Rain cools the air.
    vec3 heatSunRaw = mat3(gbufferModelViewInverse) * sunPosition;
    float heatSunLen = length(heatSunRaw);
    float heatSunH = heatSunLen > 0.0001 ? heatSunRaw.y / heatSunLen : 0.0;
    float heatDay = smoothstep(-0.08, 0.22, heatSunH);
    float heatRain = clamp(rainStrength, 0.0, 1.0);
    float heatStormDim = smoothstep(0.0, 0.85, clamp(thunderStrength, 0.0, 1.0));
    float heatRainHaze = smoothstep(RAIN_WET_START, RAIN_WET_FULL, clamp(wetness, 0.0, 1.0))
                       * smoothstep(RAIN_GATE_START, RAIN_GATE_FULL, heatRain);
    float heatVisibility = mix(VIS_NIGHT, VIS_DAY, heatDay);
    float heatEyeBlock = clamp(float(eyeBrightnessSmooth.x) / 240.0, 0.0, 1.0);
    heatVisibility = mix(heatVisibility, VIS_LIGHT, smoothstep(0.25, 0.85, heatEyeBlock));
    heatVisibility *= mix(1.0, VIS_RAIN_MUL, heatRainHaze);
    heatVisibility *= mix(1.0, VIS_STORM_MUL, heatStormDim);
    float warmBand = smoothstep(heatVisibility * 0.45, heatVisibility * 0.85, rawDist);
    float weatherCool = 1.0 - 0.45 * heatRain;
    float warmHeat = warmBiome * weatherCool * warmBand;
    if (rawSky) {
        float horizonBand = 1.0 - smoothstep(0.0, 0.42, rawRd.y);
        warmHeat *= 0.25 + 0.55 * horizonBand;
    }
    float netherHeat = netherDim * (0.36 + 0.64 * smoothstep(5.0, 62.0, rawDist));
    float heat = clamp(warmHeat * 0.15 + netherHeat * 0.82 + lavaHeat * 1.05, 0.0, 1.40);

    vec2 uv = baseUV;
    if (heat > 0.004 && isEyeInWater == 0) {
        float t = frameTimeCounter;
        // Rising pattern: waves travel toward +y as time advances (y*k - t*speed).
        float wx = sin(baseUV.y * 44.0 - t * 3.3 + baseUV.x * 12.0) * 0.62
                 + sin(baseUV.y * 97.0 - t * 5.2 - baseUV.x * 27.0 + 1.3) * 0.28;
        float wy = cos(baseUV.x * 39.0 + baseUV.y * 15.0 + t * 2.6) * 0.60
                 + sin(baseUV.x * 77.0 - baseUV.y * 57.0 - t * 4.5 + 0.7) * 0.30;
        float ampPx = heat * (max(viewHeight, 240.0) / 1080.0) * 3.2;
        vec2 px = vec2(1.0) / vec2(max(viewWidth, 1.0), max(viewHeight, 1.0));
        uv = clamp(baseUV + vec2(wx * 0.72, wy) * ampPx * px, vec2(0.001), vec2(0.999));
    }
#else
    vec2 uv = texcoord;
#endif

    vec3 color = texture2D(gcolor, uv).rgb;
    float depth = texture2D(depthtex0, uv).r;
    bool sky = depth >= 0.99995;

    vec4 clip = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
    vec4 viewPos = gbufferProjectionInverse * clip;
    viewPos /= viewPos.w;
    vec4 playerPos = gbufferModelViewInverse * viewPos;

    vec3 sunRaw = mat3(gbufferModelViewInverse) * sunPosition;
    float sunLen = length(sunRaw);
    vec3 sunDirWorld = sunLen > 0.0001 ? sunRaw / sunLen : vec3(0.0, 1.0, 0.0);
    float sunHeight = sunDirWorld.y;
    float day = smoothstep(-0.08, 0.22, sunHeight);
    float sunset = (1.0 - smoothstep(0.0, 0.30, abs(sunHeight))) * smoothstep(-0.12, 0.06, sunHeight);
#if END_SKY
#ifdef IS_IRIS
    // Iris dimension flags: the End has neither skylight nor a ceiling, the Nether has a ceiling,
    // the Overworld has skylight. OptiFine has no such uniforms, so there the End keeps the normal sky.
    bool endDim = !hasSkylight && !hasCeiling;
#else
    bool endDim = false;
#endif
#else
    bool endDim = false;
#endif
    float endDimF = endDim ? 1.0 : 0.0;
    if (endDim) {
        // No sun in the End: keep water and terrain bright, disable sun glint, shafts and caustics.
        day = 1.0;
        sunset = 0.0;
        sunHeight = -1.0;
    }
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

    vec3 underwaterScatter = vec3(0.0);
#if WATER_EFFECTS
    // Water is found without block IDs or custom terrain programs (those switched Sodium to a
    // block-ID vertex format and broke cutout plants). Instead compare depthtex0 (includes
    // translucent surfaces) with depthtex1 (opaque scene behind), and require a mostly horizontal
    // surface normal from screen-space derivatives so vertical glass panes are left alone.
    float opaqueDepth = texture2D(depthtex1, uv).r;
    bool skyBehind = opaqueDepth >= 0.99995;
    float surfaceDist = sky ? 100000.0 : length(viewPos.xyz);
    float bottomDist = 100000.0;
    if (!skyBehind) {
        vec4 bottomView = gbufferProjectionInverse * vec4(uv * 2.0 - 1.0, opaqueDepth * 2.0 - 1.0, 1.0);
        bottomView /= bottomView.w;
        bottomDist = length(bottomView.xyz);
    }
    vec3 surfNormalWorld = vec3(0.0, 1.0, 0.0);
    if (!sky) {
        vec3 surfCross = cross(dFdx(viewPos.xyz), dFdy(viewPos.xyz));
        float surfLen = length(surfCross);
        if (surfLen > 0.000001) surfNormalWorld = normalize(mat3(gbufferModelViewInverse) * (surfCross / surfLen));
    }
    float surfThickness = (!skyBehind && !sky) ? max(bottomDist - surfaceDist, 0.0) : 0.0;
    bool waterSurface = !sky && abs(surfNormalWorld.y) > 0.60 && (skyBehind || surfThickness > 0.02);

    if (waterSurface) {
        // Water thickness along this view ray: surface from depthtex0, opaque bottom from depthtex1.
        float thickness = clamp(skyBehind ? WATER_MAX_DEPTH : surfThickness, 0.0, WATER_MAX_DEPTH);

        // World-anchored waves + rain droplet rings (same pattern in every pond, pool or ocean block).
        vec3 wpos = playerPos.xyz + cameraPosition;
        float waveT = frameTimeCounter;
        float wind = 1.0 + rainDim * 0.8 + stormDim * 1.2;
        vec2 slope = vec2(0.0);
        float ph1 = wpos.x * 0.55 + wpos.z * 0.33 + waveT * 1.10;
        slope += vec2(0.55, 0.33) * cos(ph1) * (0.035 * wind);
        float ph2 = wpos.z * 0.91 - wpos.x * 1.27 + waveT * 1.70;
        slope += vec2(-1.27, 0.91) * cos(ph2) * (0.018 * wind);
        float ph3 = wpos.x * 2.63 - wpos.z * 1.97 + waveT * 2.35;
        slope += vec2(2.63, -1.97) * cos(ph3) * (0.008 * wind);

        // Ripples react to rainStrength directly, so they start with the first drops (not delayed like fog).
        // Four rotated grids of different sizes plus per-drop random size/speed/wavelength make
        // every block and every pond surface look different instead of repeating one ring stamp.
        float rippleAmt = smoothstep(0.02, 0.30, rain) * (1.0 + 0.30 * stormDim);
        float rippleDensity = clamp(rippleAmt, 0.0, 1.0);
        float rippleGain = min(rippleAmt, 1.15);
        float rippleCrest = 0.0;
        if (rippleDensity > 0.001) {
            vec2 rippleSlope = vec2(0.0);
            addRipple(wpos.xz, 0.75, 0.37, 1.10, vec2(0.0, 0.0), waveT, rippleDensity, rippleSlope, rippleCrest);
            addRipple(wpos.xz, 1.35, 1.13, 0.88, vec2(13.7, 7.1), waveT, rippleDensity, rippleSlope, rippleCrest);
            addRipple(wpos.xz, 2.30, 2.21, 0.68, vec2(31.4, 19.8), waveT, rippleDensity, rippleSlope, rippleCrest);
            addRipple(wpos.xz, 3.80, 0.79, 0.50, vec2(57.2, 43.6), waveT, rippleDensity, rippleSlope, rippleCrest);
            slope += rippleSlope * rippleGain;
            rippleCrest *= rippleGain;
        }
        vec3 N = normalize(vec3(-slope.x, 1.0, -slope.y));

        // Waterfall contact is probed only from above water: from below, probe rays would cross
        // the pool surface itself and falsely mark the whole surface as a waterfall.
        float fallProx = 0.0;
        if (isEyeInWater == 0) {
            fallProx = waterfallProximity(wpos, playerPos.xyz);
        }

        if (isEyeInWater == 1) {
            // Seen from underwater: Snell's window. Looking up shows sky/clouds/sun, oblique angles turn
            // into the dark water mirror; wave slopes distort the window and rain rings stay readable.
            float ndv = clamp(dot(N, rd), 0.0, 1.0);
            float window = smoothstep(0.22, 0.82, ndv);
            vec3 skyDir = normalize(vec3(rd.x, max(rd.y, 0.06), rd.z));
            vec3 skyCol = waterSkyReflection(wpos, skyDir, sunDirWorld, day, sunset, rainDim, stormDim, endDimF);
            float sunGlow = pow(max(dot(rd, sunDirWorld), 0.0), 8.0) * smoothstep(-0.04, 0.15, sunHeight)
                            * (1.0 - 0.85 * rainDim) * (1.0 - 0.95 * stormDim);
            skyCol += vec3(1.00, 0.88, 0.68) * sunGlow * 0.35;
            vec3 underRefl = mix(vec3(0.010, 0.050, 0.075), vec3(0.025, 0.190, 0.230), day);
            float underLuma = dot(underRefl, vec3(0.299, 0.587, 0.114));
            underRefl = mix(underRefl, vec3(underLuma) * vec3(0.82, 0.93, 1.00), clamp(rainDim * 0.50 + stormDim * 0.35, 0.0, 0.75));
            vec3 surfCol = mix(underRefl, skyCol, window * 0.92);
            color = mix(color, surfCol, 0.88);
            color += vec3(0.62, 0.82, 0.92) * clamp(rippleCrest, 0.0, 1.0) * 0.26 * (0.35 + 0.65 * day) * (1.0 - 0.50 * stormDim);
        } else {
            // Above water: absorption first (clear shallow tint -> teal-blue depths, darker at night/bad weather).
            float depthT = 1.0 - exp(-thickness * 0.060);
            vec3 deepCol = mix(vec3(0.005, 0.018, 0.030), vec3(0.018, 0.105, 0.160), day);
            float deepLuma = dot(deepCol, vec3(0.299, 0.587, 0.114));
            deepCol = mix(deepCol, vec3(deepLuma) * vec3(0.85, 0.93, 1.00), clamp(rainDim * 0.50 + stormDim * 0.30, 0.0, 0.75));
            vec3 shallowTint = mix(vec3(0.72, 0.86, 0.88), vec3(0.66, 0.90, 0.90), day);
            color *= mix(vec3(1.0), shallowTint, depthT * 0.75);
            color = mix(color, deepCol, depthT * 0.80);

            // Fresnel: mirror-like at grazing angles, mostly transparent when looking straight down.
            float ndv = clamp(dot(N, -rd), 0.0, 1.0);
            float fresnel = clamp(0.02 + 0.98 * pow(1.0 - ndv, 5.0), 0.0, 0.88);

            vec3 R = reflect(rd, N);
            if (R.y < 0.02) {
                R.y = 0.02;
                R = normalize(R);
            }
            vec3 skyRefl = waterSkyReflection(wpos, R, sunDirWorld, day, sunset, rainDim, stormDim, endDimF);
            vec3 reflCol = skyRefl;

            // Short screen-space reflection march against opaque scene depth (depthtex1).
            vec3 rayDirView = mat3(gbufferModelView) * R;
            vec3 startPos = viewPos.xyz + (mat3(gbufferModelView) * N) * 0.05;
            float rayT = 0.0;
            float stepLen = 0.32;
            for (int i = 0; i < SSR_STEPS; i++) {
                vec3 rayP = startPos + rayDirView * rayT;
                vec4 rayClip = gbufferProjection * vec4(rayP, 1.0);
                if (rayClip.w <= 0.0001) break;
                vec2 rayUV = rayClip.xy / rayClip.w * 0.5 + 0.5;
                if (rayUV.x < 0.0 || rayUV.x > 1.0 || rayUV.y < 0.0 || rayUV.y > 1.0) break;
                float rayDepth = texture2D(depthtex1, rayUV).r;
                if (rayDepth < 0.99995) {
                    vec4 hitView = gbufferProjectionInverse * vec4(rayUV * 2.0 - 1.0, rayDepth * 2.0 - 1.0, 1.0);
                    hitView /= hitView.w;
                    float rayLin = -rayP.z;
                    float sceneLin = -hitView.z;
                    if (rayLin > sceneLin + 0.06 + 0.012 * rayLin) {
                        float edge = smoothstep(0.0, 0.10, rayUV.x) * (1.0 - smoothstep(0.90, 1.0, rayUV.x))
                                   * smoothstep(0.0, 0.10, rayUV.y) * (1.0 - smoothstep(0.90, 1.0, rayUV.y));
                        reflCol = mix(skyRefl, texture2D(gcolor, rayUV).rgb, edge);
                        break;
                    }
                }
                rayT += stepLen;
                stepLen *= 1.28;
            }

            // Sun glint, muted while raining or storming.
            float glint = pow(max(dot(R, sunDirWorld), 0.0), 220.0);
            reflCol += vec3(1.00, 0.93, 0.80) * glint * smoothstep(-0.04, 0.15, sunHeight)
                       * (1.0 - 0.90 * rainDim) * (1.0 - 0.97 * stormDim) * (1.0 - endDimF);

            float reflAmt = clamp(fresnel * (1.0 - 0.15 * rainDim - 0.15 * stormDim), 0.0, 0.90);
            color = mix(color, reflCol, reflAmt);
            // Bright crests make rain rings and wave motion readable even when looking straight down.
            color += vec3(0.62, 0.82, 0.92) * clamp(rippleCrest, 0.0, 1.0) * 0.22 * (0.25 + 0.75 * day) * (1.0 - 0.55 * stormDim);
        }

        // Waterfall spray: small rising mist puffs (like campfire smoke) and arcing droplets,
        // only on water right around the contact where falling water meets this pool.
        if (fallProx > 0.01) {
            float weatherTone = 1.0 - 0.22 * stormDim - 0.08 * rainDim;
            waterfallParticles(wpos, fallProx, day, weatherTone, frameTimeCounter, uv, color);
        }
    }

    if (isEyeInWater == 1) {
        // Underwater absorption and distance fog: red fades first, everything melts into teal-blue.
        vec3 waterFogCol = mix(vec3(0.004, 0.016, 0.028), vec3(0.020, 0.115, 0.165), day);
        float fogLuma = dot(waterFogCol, vec3(0.299, 0.587, 0.114));
        waterFogCol = mix(waterFogCol, vec3(fogLuma) * vec3(0.82, 0.92, 1.00), clamp(rainDim * 0.45 + stormDim * 0.35, 0.0, 0.80));
        float pathDist = sceneDist;
        color *= exp(-pathDist * vec3(0.050, 0.016, 0.010));
        float wFog = 1.0 - exp(-pathDist * 0.050);
        color = mix(color, waterFogCol, clamp(wFog, 0.0, 0.94));

        float sunVis = smoothstep(-0.02, 0.25, sunHeight) * (1.0 - 0.80 * rainDim) * (1.0 - 0.95 * stormDim);

        // Moving caustic webs on underwater terrain and objects, only where the sun can reach them.
        if (!waterSurface && !sky && sunVis > 0.001) {
            float caus = waterCaustic(playerPos.xz + cameraPosition.xz, frameTimeCounter);
            float upFacing = smoothstep(0.25, 0.75, abs(surfNormalWorld.y));
            float cFade = exp(-sceneDist * 0.028);
            color += vec3(0.42, 0.76, 0.78) * caus * sunVis * upFacing * (0.08 + 0.20 * cFade);
        }

        // Volumetric sun shafts through the water, visible when the sun is up and not hidden by storm.
        if (sunVis > 0.001 && !waterSurface) {
            float shaftLen = clamp(sceneDist, 4.0, 24.0);
            underwaterScatter = underwaterShafts(rd, sunDirWorld, sunVis, shaftLen);
        }
    }
#endif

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
#if END_SKY
        if (endDim) {
            // The End: stars and a black hole instead of clouds and hazy sky.
            if (isEyeInWater == 0) color = endSkyColor(rd, frameTimeCounter);
        } else {
#if DISTANCE_FOG
            if (isEyeInWater == 0) {
                float horizon = 1.0 - smoothstep(-0.02, 0.30, rd.y);
                float skyHaze = clamp(FOG_STRENGTH * (0.40 + 0.62 * rainHaze + 0.30 * stormDim), 0.0, 1.0);
                skyHaze *= 1.0 - heatFog;
                color = mix(color, fogTint, clamp(horizon, 0.0, 1.0) * skyHaze);
            }
#endif
        }
#else
#if DISTANCE_FOG
        if (isEyeInWater == 0) {
            float horizon = 1.0 - smoothstep(-0.02, 0.30, rd.y);
            float skyHaze = clamp(FOG_STRENGTH * (0.40 + 0.62 * rainHaze + 0.30 * stormDim), 0.0, 1.0);
            skyHaze *= 1.0 - heatFog;
            color = mix(color, fogTint, clamp(horizon, 0.0, 1.0) * skyHaze);
        }
#endif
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
            // In hot biomes and in the Nether the heat haze replaces the distance fog.
            fogAmt *= 1.0 - heatFog;
            color = mix(color, fogTint, clamp(fogAmt, 0.0, 1.0));
        }
#endif
    }

#if VOLUMETRIC_CLOUDS
    // Clouds are composited on every pixel, not only on sky: when flying at cloud height
    // they must cover the terrain below and wrap the camera in white inside a cloud.
    if (isEyeInWater == 0 && !endDim) {
        vec4 cl = volumetricClouds(cameraPosition, rd, sunDirWorld, day, sunset, sceneDist, rainDim, stormDim);
        color = mix(color, cl.rgb, cl.a);
    }
#endif

#if WATER_EFFECTS
    // Add sun shafts after fog/shadows so they scatter in front of dark underwater terrain too.
    if (isEyeInWater == 1) color += underwaterScatter;
#endif

    /* DRAWBUFFERS:0 */
    gl_FragData[0] = vec4(clamp(color, 0.0, 1.0), 1.0);
}
