#version 120

// Тени: карта 512 и дистанция 64 блока — та же плотность пикселей, но в 4 раза дешевле.
// shadowDistanceRenderMul ограничивает отрисовку кастеров теней ~48 блоками.
#define SHADOWS 1 // [0 1]
const int shadowMapResolution = 512;
const float shadowDistance = 64.0f;
const float shadowDistanceRenderMul = 0.75f;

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
