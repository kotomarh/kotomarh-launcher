#version 120

// Keeps the vanilla look for all translucent terrain (water, ice, glass, portals).
// Colortex 0 gets the usual texture * color * lightmap; colortex 1 stores 1.0 for water only.

uniform sampler2D gtexture;
uniform sampler2D lightmap;

varying vec2 texcoord;
varying vec2 lmcoord;
varying vec4 glcolor;
varying float waterMask;

void main() {
    vec4 color = texture2D(gtexture, texcoord) * glcolor;
    color.rgb *= texture2D(lightmap, lmcoord).rgb;
    /* DRAWBUFFERS:01 */
    gl_FragData[0] = color;
    gl_FragData[1] = vec4(waterMask, 0.0, 0.0, 1.0);
}
