#version 120

#define SHADOWS 1 // [0 1]

varying vec2 texcoord;
varying vec4 glcolor;

void main() {
    texcoord = (gl_TextureMatrix[0] * gl_MultiTexCoord0).xy;
    glcolor = gl_Color;
#if SHADOWS
    gl_Position = ftransform();
#else
    // В профиле «Максимум FPS» теней нет — вершины уводятся за пределы клипа.
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
#endif
}
