#version 120

attribute vec4 mc_Entity;

varying vec2 texcoord;
varying vec2 lmcoord;
varying vec4 glcolor;
varying float waterMask;

void main() {
    texcoord = (gl_TextureMatrix[0] * gl_MultiTexCoord0).xy;
    lmcoord = (gl_TextureMatrix[1] * gl_MultiTexCoord1).xy;
    glcolor = gl_Color;
    // block.properties maps minecraft:water to ID 10001; every other translucent block gets mask 0.
    waterMask = (mc_Entity.x > 10000.5 && mc_Entity.x < 10001.5) ? 1.0 : 0.0;
    gl_Position = ftransform();
}
