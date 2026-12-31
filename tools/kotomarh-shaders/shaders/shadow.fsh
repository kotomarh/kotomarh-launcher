#version 120

// Shadows: 512 map and 64 block distance - same texel density, 4x cheaper.
// shadowDistanceRenderMul = 1.0 matches the caster culling radius to the shadow map edge.
#define SHADOWS 1 // [0 1]
const int shadowMapResolution = 512;
const float shadowDistance = 64.0f;
const float shadowDistanceRenderMul = 1.0f;

uniform sampler2D texture;

varying vec2 texcoord;
varying vec4 glcolor;

void main() {
#if SHADOWS
    gl_FragData[0] = texture2D(texture, texcoord) * glcolor;
#else
    discard;
#endif
}
