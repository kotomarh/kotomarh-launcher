#version 120

// Тени: лёгкая карта 1024 и дистанция 128 блоков — дёшево и достаточно красиво.
#define SHADOWS 1 // [0 1]
const int shadowMapResolution = 1024;
const float shadowDistance = 128.0f;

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
