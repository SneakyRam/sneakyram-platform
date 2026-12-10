(() => {
'use strict';
/* ---- gl.js ---- */
/* =====================================================================
   gl.js — WebGL2 painter (v2)
   Expensive work happens once: clouds (3D sphere clusters → ink + watercolor),
   the moon, and the Canvas2D paintings (tree, meadow, viaduct, train, boy).
   Per frame, shaders mostly sample those textures. The scene renders into an
   offscreen buffer at an adaptive resolution; a final pass scales it to the
   screen and lays watercolor-paper grain over everything.
   Scene units: 1 = viewport height; x ∈ [0, aspect], y ∈ [0, 1], y up.
   ===================================================================== */

const GLSL_NOISE = `
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2 hash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
float gnoise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  vec2 u = f*f*f*(f*(f*6.-15.)+10.);
  float a = dot(hash22(i)*2.-1., f);
  float b = dot(hash22(i+vec2(1,0))*2.-1., f-vec2(1,0));
  float c = dot(hash22(i+vec2(0,1))*2.-1., f-vec2(0,1));
  float d = dot(hash22(i+vec2(1,1))*2.-1., f-vec2(1,1));
  return mix(mix(a,b,u.x), mix(c,d,u.x), u.y);
}
float fbm(vec2 p){ float s=0., a=.5; for(int i=0;i<5;i++){ s+=a*gnoise(p); p = mat2(1.6,1.2,-1.2,1.6)*p + 3.1; a*=.5; } return s; }
`;

const GLSL_SKY = `
float nightAt(float night, float y){ return smoothstep(0., 1., clamp(night*1.4 - (1.-y)*0.4, 0., 1.)); }
vec3 skyDay(float y){
  vec3 c = mix(vec3(0.80,0.90,0.97), vec3(0.56,0.76,0.94), smoothstep(0.0, 0.26, y));
  c = mix(c, vec3(0.34,0.57,0.89), smoothstep(0.20, 0.62, y));
  c = mix(c, vec3(0.18,0.37,0.77), smoothstep(0.58, 1.05, y));
  return c;
}
vec3 skyNight(float y){
  vec3 c = mix(vec3(0.15,0.22,0.38), vec3(0.075,0.125,0.26), smoothstep(0.0, 0.24, y));
  c = mix(c, vec3(0.035,0.065,0.16), smoothstep(0.18, 0.60, y));
  c = mix(c, vec3(0.012,0.022,0.06), smoothstep(0.55, 1.05, y));
  return c;
}
vec3 nightGrade(vec3 c){
  float l = dot(c, vec3(0.3, 0.59, 0.11));
  float sat = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
  vec3 d = c * vec3(0.16, 0.20, 0.36);
  return mix(d, vec3(0.56, 0.64, 0.90) * l, smoothstep(0.55, 0.95, l) * (1. - smoothstep(0.12, 0.34, sat)) * 0.6);
}
`;

const VS_FULL = `#version 300 es
layout(location=0) in vec2 aPos;
out vec2 vUv;
void main(){ vUv = aPos*0.5+0.5; gl_Position = vec4(aPos, 0., 1.); }`;

const VS_RECT = `#version 300 es
layout(location=0) in vec2 aPos;
uniform vec4 uRect, uUvRect; uniform vec2 uView;
out vec2 vUv; out vec2 vP;
void main(){ vUv = uUvRect.xy + aPos * uUvRect.zw; vP = uRect.xy + aPos * uRect.zw; gl_Position = vec4(vP / uView * 2. - 1., 0., 1.); }`;

/* ------------------------------ sky ------------------------------ */
const FS_SKY = `#version 300 es
precision highp float;
${GLSL_SKY}
uniform vec2 uRes; uniform float uTime, uNight, uHover, uPaperPx; uniform vec3 uMoon; uniform vec4 uShoot;
uniform sampler2D uNoise, uPaper;
out vec4 o;
float shooting(vec2 p){
  float age = uTime - uShoot.w;
  if (age < 0. || age > 1.3) return 0.;
  vec2 dir = vec2(cos(uShoot.z), sin(uShoot.z));
  vec2 head = uShoot.xy + dir * age * 0.75;
  vec2 rel = p - head;
  float along = -dot(rel, dir), perp = abs(dot(rel, vec2(-dir.y, dir.x)));
  float w = 1.1 / uRes.y;
  float k = smoothstep(0.20, 0.0, along) * step(-w, along) * exp(-perp*perp/(w*w)) + exp(-dot(rel,rel)/(w*w*4.)) * 0.8;
  return k * smoothstep(0., 0.12, age) * smoothstep(1.3, 0.75, age);
}
void main(){
  vec2 p = gl_FragCoord.xy / uRes.y;
  float n = nightAt(uNight, p.y);
  vec3 col = mix(skyDay(p.y), skyNight(p.y), n);
  vec4 a = texture(uNoise, p * vec2(0.21, 0.36) + vec2(uTime * 0.0015, 0.));
  vec4 b = texture(uNoise, p * vec2(0.8, 1.3) + 0.37);
  col *= 1. + ((a.r - 0.5) * 0.075 + (b.g - 0.5) * 0.03) * (1. - n * 0.5);   // uneven watercolor wash
  float rim = max(length(p - uMoon.xy) / uMoon.z - 1., 0.);
  col += vec3(0.42, 0.53, 0.82) * (exp(-rim*2.6)*0.38 + exp(-rim*0.5)*0.13) * n * (1. + uHover*0.45);
  col += vec3(0.85, 0.92, 1.0) * exp(-rim*3.2) * 0.07 * (1. - n) * (1. + uHover);
  if (n > 0.5) col += vec3(0.85, 0.9, 1.0) * shooting(p) * n * 1.5;
  // cold-press paper tooth + a soft vignette (the paintings carry their own grain, baked in)
  vec2 uv = gl_FragCoord.xy / uRes, q = (uv - 0.5) * vec2(1., 1.2);
  col *= (0.955 + 0.09 * texture(uPaper, gl_FragCoord.xy / (256. * uPaperPx)).r) * (1. - dot(q, q) * 0.14);
  o = vec4(col, 1.);
}`;

/* ------------------------------ stars (points) ------------------------------ */
const VS_STARS = `#version 300 es
layout(location=0) in vec4 aS;          // x (fraction of width), y, size (css px), phase
uniform vec2 uView, uOff; uniform float uTime, uNight, uPx; uniform vec3 uMoon;
out float vA;
${GLSL_SKY}
void main(){
  vec2 p = vec2(aS.x * uView.x, aS.y) + uOff;
  gl_Position = vec4(p / uView * 2. - 1., 0., 1.);
  float n = nightAt(uNight, p.y);
  vA = smoothstep(0.45, 1.0, n) * smoothstep(0.16, 0.42, p.y) * smoothstep(1.7, 5.0, length(p - uMoon.xy) / uMoon.z)
     * (0.6 + 0.4 * sin(uTime * (0.5 + aS.w * 1.3) + aS.w * 60.));
  gl_PointSize = max(1., aS.z * uPx);
}`;
const FS_STARS = `#version 300 es
precision highp float;
in float vA; out vec4 o;
void main(){ vec2 c = gl_PointCoord*2.-1.; float a = exp(-dot(c,c)*3.2) * vA; o = vec4(vec3(0.9, 0.94, 1.0) * a, 0.); }`;

/* ------------------------------ moon ------------------------------ */
const FS_MOON_BAKE = `#version 300 es
precision highp float;
${GLSL_NOISE}
in vec2 vUv; out vec4 o;
float blobG(vec2 q, vec2 c, vec2 r){ vec2 d = (q-c)/r; return exp(-dot(d,d)*1.6); }
float maria(vec2 q){
  float k = 1.;
  k *= 1. - blobG(q, vec2(-0.26, 0.42), vec2(0.36, 0.30));
  k *= 1. - blobG(q, vec2( 0.23, 0.40), vec2(0.21, 0.20));
  k *= 1. - blobG(q, vec2( 0.40, 0.10), vec2(0.26, 0.21));
  k *= 1. - blobG(q, vec2( 0.74, 0.30), vec2(0.12, 0.15))*0.9;
  k *= 1. - blobG(q, vec2( 0.60,-0.16), vec2(0.15, 0.21))*0.8;
  k *= 1. - blobG(q, vec2( 0.40,-0.33), vec2(0.12, 0.11))*0.7;
  k *= 1. - blobG(q, vec2(-0.56, 0.02), vec2(0.34, 0.52));
  k *= 1. - blobG(q, vec2(-0.18,-0.35), vec2(0.23, 0.18))*0.85;
  k *= 1. - blobG(q, vec2(-0.48,-0.42), vec2(0.12, 0.12))*0.8;
  k *= 1. - blobG(q, vec2( 0.02, 0.75), vec2(0.42, 0.09))*0.55;
  k *= 1. - blobG(q, vec2( 0.05, 0.19), vec2(0.11, 0.09))*0.7;
  return 1. - k;
}
void main(){
  vec2 q = vUv*2.-1.;
  float z = sqrt(max(0., 1. - dot(q,q)));
  vec2 wq = q + vec2(fbm(q*2.6 + 3.), fbm(q*2.6 + 11.)) * 0.13;
  float m = smoothstep(0.3, 0.85, maria(wq) + fbm(q*4.1 + 7.)*0.35);
  float det = fbm(q*9. + 2.)*0.5 + fbm(q*23. + 9.)*0.28;
  float alb = mix(0.96, 0.70, m) * (0.94 + det*0.18);
  vec2 tq = q - vec2(-0.12, -0.70);
  float tl = length(tq), ang = atan(tq.y, tq.x);
  float rays = pow(clamp(gnoise(vec2(ang*5., 3.))*0.6 + 0.5 + gnoise(vec2(ang*14., 7.))*0.3, 0., 1.), 5.) * exp(-tl*2.4);
  alb += exp(-tl*tl*1100.)*0.35 + rays*0.22*(1.-m*0.7);
  vec2 c1 = q - vec2(-0.30, 0.12), c2 = q - vec2(-0.56, 0.10);
  alb += exp(-dot(c1,c1)*1800.)*0.22 + exp(-dot(c2,c2)*2600.)*0.18;
  o = vec4(alb * mix(0.82, 1.0, pow(z, 0.45)) / 1.5, 0., 0., 1.);     // stored /1.5 so bright craters survive 8 bits
}`;
const FS_MOON = `#version 300 es
precision highp float;
${GLSL_SKY}
in vec2 vUv; in vec2 vP;
uniform sampler2D uTex; uniform float uNight;
out vec4 o;
void main(){
  vec2 q = vUv*2.-1.; float d = length(q);
  float px = fwidth(d) * 1.25;
  float disc = 1. - smoothstep(1. - px, 1. + px, d);
  if (disc <= 0.) discard;
  float alb = texture(uTex, vUv).r * 1.5;
  float n = nightAt(uNight, vP.y);
  float da = clamp(0.3 + (alb - 0.66) * 1.15, 0., 0.66);           // pale day moon: the sky shows through
  vec4 day = vec4(vec3(0.955, 0.975, 1.0) * da, da);
  vec4 night = vec4(vec3(1.0, 0.972, 0.915) * alb * 1.1, 1.);
  o = mix(day, night, n) * disc;
}`;

/* ------------------------------ generic textured layer ------------------------------ */
// uMode 0: one texture, graded toward moonlight at night
//       1: baked day/night pair, cross-faded
//       2: graded + emissive texture B (train windows, the boy's moonlit rim)
const FS_LAYER = `#version 300 es
precision highp float;
${GLSL_SKY}
in vec2 vUv; in vec2 vP;
uniform sampler2D uTexA, uTexB, uNoise;
uniform float uMode, uNight, uTime, uGust, uWarp, uHaze, uBreath, uAlpha;
uniform vec4 uSway;      // amplitude (scene units), kind (0 none · 1 radial from pivot · 2 meadow edge), pivot uv
uniform vec2 uSpan, uClip, uEmit;
uniform vec4 uG;
out vec4 o;
float groundH(float x){ float k = smoothstep(uG.z, uG.w, x); return uG.x + (uG.y - uG.x) * k + (0.005*sin(x*4.1 + 1.3) + 0.003*sin(x*9.7 + 0.2)) * (1. - 0.85*k); }
void main(){
  if (uClip.x < uClip.y && (vP.x < uClip.x || vP.x > uClip.y)) discard;
  vec2 uv = vUv;
  if (uWarp > 0.) {      // clouds slowly breathe
    vec4 nz = texture(uNoise, vP * 1.1 + vec2(uTime * 0.006, uTime * 0.004));
    uv += (nz.rg - 0.5) * uWarp / uSpan;
  }
  if (uSway.y > 0.5) {   // wind
    float w;
    if (uSway.y < 1.5) { w = smoothstep(0.06, 0.75, length((vUv - uSway.zw) * uSpan)); w *= w; }
    else w = smoothstep(0.03, 0.0, groundH(vP.x) - vP.y);
    vec4 a = texture(uNoise, vP * 0.3 - vec2(uTime * 0.045, 0.));          // gust patterns travel left → right
    vec4 b = texture(uNoise, vP * 2.7 - vec2(uTime * 0.35, uTime * 0.2));
    float wave = sin(uTime*0.62 - vP.x*2.2)*0.55 + sin(uTime*1.07 - vP.x*3.7 + 1.3)*0.25 + (a.r - 0.5)*1.4;
    uv -= ((vec2(1., 0.28) * wave * (1. + uGust) + vec2(1., -0.2) * uGust * 0.9 + vec2(0.6, 1.) * (b.g - 0.5) * 0.45) * uSway.x * w) / uSpan;
  }
  if (uBreath > 0.) uv.y -= sin(uTime * 1.25) * uBreath * smoothstep(0.14, 0.6, vUv.y) * smoothstep(0.5, 0.62, vUv.x);
  vec4 c = texture(uTexA, uv);
  float n = uNight > 0.001 ? nightAt(uNight, vP.y) : 0.;
  if (uMode > 0.5 && uMode < 1.5) { if (uNight > 0.001) c = mix(c, texture(uTexB, uv), n); }
  else if (uNight > 0.001 && c.a > 0.002) { vec3 rgb = c.rgb / c.a; c.rgb = mix(rgb, nightGrade(rgb), n) * c.a; }
  if (uMode > 1.5) c.rgb += texture(uTexB, uv).rgb * mix(uEmit.x, uEmit.y, n);
  if (uHaze > 0.) { vec3 sky = mix(skyDay(vP.y), skyNight(vP.y), n); c.rgb = mix(c.rgb, sky * c.a, uHaze * 0.45); c *= 1. - uHaze * 0.25; }
  o = c * uAlpha;
}`;

/* ------------------------------ particles (petals, steam, fireflies) ------------------------------ */
const VS_PART = `#version 300 es
layout(location=0) in vec2 aPos;          // corner -0.5..0.5
layout(location=1) in vec4 iA;            // x, y, size, rotation
layout(location=2) in vec4 iB;            // alpha, atlas cell, flipY, mode (0 graded, 1 glow)
uniform vec2 uView, uCells;
out vec2 vUv; out vec4 vB; out vec2 vP;
void main(){
  vec2 c = vec2(aPos.x, aPos.y * iB.z);
  float s = sin(iA.w), co = cos(iA.w);
  vP = iA.xy + vec2(c.x*co - c.y*s, c.x*s + c.y*co) * iA.z;
  gl_Position = vec4(vP / uView * 2. - 1., 0., 1.);
  vec2 cr = vec2(mod(iB.y, uCells.x), floor(iB.y / uCells.x));
  vUv = vec2((cr.x + aPos.x + 0.5) / uCells.x, 1. - (cr.y + 0.5 - aPos.y) / uCells.y);
  vB = iB;
}`;
const FS_PART = `#version 300 es
precision highp float;
${GLSL_SKY}
in vec2 vUv; in vec4 vB; in vec2 vP;
uniform sampler2D uAtlas; uniform float uNight;
out vec4 o;
void main(){
  vec4 c = texture(uAtlas, vUv);
  if ((vB.w < 0.5 || vB.w > 1.5) && c.a > 0.002) {   // 0: petals, lifted by moonlight · 2: birds and bugs, graded like the tree
    vec3 rgb = c.rgb / c.a; c.rgb = mix(rgb, nightGrade(rgb) * (vB.w > 1.5 ? 1. : 1.5), nightAt(uNight, vP.y)) * c.a;
  }
  o = c * vB.x;
}`;

/* ------------------------------ the breeze: soft tapered ribbons of air ------------------------------ */
const VS_WIND = `#version 300 es
layout(location=0) in vec4 aV;            // x, y (scene units), across the ribbon (-1..1), opacity
uniform vec2 uView;
out vec2 vA;
void main(){ vA = aV.zw; gl_Position = vec4(aV.xy / uView * 2. - 1., 0., 1.); }`;
const FS_WIND = `#version 300 es
precision mediump float;
in vec2 vA; uniform float uNight; out vec4 o;
void main(){
  float d = abs(vA.x);                     // a crisp brushed core in the middle third, a faint halo of moving air around it
  float a = vA.y * min(1., smoothstep(0.42, 0.2, d) * 0.9 + (1. - d) * (1. - d) * 0.22);
  vec3 c = mix(vec3(1.0, 0.995, 0.975), vec3(0.74, 0.81, 1.0), uNight);
  o = vec4(c * a, a);
}`;

/* ------------------------------ copy the cached background to the screen ------------------------------ */
const FS_BLIT = `#version 300 es
precision mediump float;
in vec2 vUv; uniform sampler2D uTex; out vec4 o;
void main(){ o = texture(uTex, vUv); }`;

/* ------------------------------ cloud bake ------------------------------ */
const VS_SPHERE = `#version 300 es
layout(location=0) in vec2 aPos;
layout(location=1) in vec4 aSphere;
uniform vec4 uBounds;
out vec2 vC; out vec4 vS;
void main(){
  vC = aPos * 1.16; vS = aSphere;
  vec2 pos = aSphere.xy + vC * aSphere.w;
  gl_Position = vec4((pos - uBounds.xy) / (uBounds.zw - uBounds.xy) * 2. - 1., 0., 1.);
}`;
const GLSL_LOBE = `float lobe(vec2 c, vec4 S){
  float th = atan(c.y, c.x);
  float sd = fract(S.x*91.7 + S.y*47.3 + S.z*13.1) * 6.283;
  return 1. + 0.075*sin(th*5. + sd) + 0.045*sin(th*9. + sd*1.7) + 0.03*sin(th*14. + sd*2.3);
}`;
const FS_SPHERE_FRONT = `#version 300 es
precision highp float;
in vec2 vC; in vec4 vS; uniform float uZmax; out vec4 o;
${GLSL_LOBE}
void main(){
  float lb = lobe(vC, vS); float d2 = dot(vC, vC) / (lb*lb);
  if (d2 > 1.) discard;
  float z = vS.z + sqrt(1. - d2) * vS.w;
  gl_FragDepth = clamp(0.5 - 0.5 * z / uZmax, 0., 1.);
  o = vec4((vC/lb)*0.5+0.5, 0.5 + 0.5*z/uZmax, 1.);
}`;
const FS_SPHERE_BACK = `#version 300 es
precision highp float;
in vec2 vC; in vec4 vS; uniform float uZmax; out vec4 o;
${GLSL_LOBE}
void main(){
  float lb = lobe(vC, vS); float d2 = dot(vC, vC) / (lb*lb);
  if (d2 > 1.) discard;
  o = vec4(0.5 + 0.5*(vS.z - sqrt(1. - d2) * vS.w)/uZmax, 0., 0., 1.);
}`;
const FS_COMBINE = `#version 300 es
precision highp float;
${GLSL_NOISE}
in vec2 vUv;
uniform sampler2D uFront, uBack; uniform vec4 uBounds; uniform float uZmax, uBaseTilt, uSeed;
out vec4 o;
float zAt(vec2 uv){ vec4 f = texture(uFront, uv); return f.a < 0.5 ? -9.0 : (f.b*2.-1.)*uZmax; }
void main(){
  vec4 f = texture(uFront, vUv);
  if (f.a < 0.5) { o = vec4(0., 0.5, 0.5, 1.); return; }
  float z1 = (f.b*2.-1.)*uZmax, z0 = (texture(uBack, vUv).r*2.-1.)*uZmax;
  float a = 1. - exp(-max(z1 - z0, 0.) * 70.);
  vec2 lp = mix(uBounds.xy, uBounds.zw, vUv);
  float base = uBaseTilt * lp.x + fbm(vec2(lp.x*14., uSeed)) * 0.012;
  a *= smoothstep(base - 0.003, base + 0.009, lp.y + fbm(vec2(lp.x*30., uSeed + 3.))*0.008);
  vec2 span = uBounds.zw - uBounds.xy;
  float occ = 0.;
  for (int i = 0; i < 20; i++){
    float fi = float(i), ang = fi * 2.39996 + uSeed, rad = 0.006 + 0.045 * (fi + 0.5) / 20.;
    occ += clamp((zAt(vUv + vec2(cos(ang), sin(ang)) * rad / span) - z1) / (rad * 1.6), 0., 1.);
  }
  float ao = clamp(1. - occ / 20. * 1.1, 0., 1.);
  vec2 gsum = vec2(0.); float wsum = 0.;
  for (int i = 0; i < 28; i++){
    float fi = float(i), ang = fi * 2.39996 + 1.3, rad = 0.07 * sqrt((fi + 0.5) / 28.);
    vec2 o2 = vec2(cos(ang), sin(ang)) * rad, uv2 = vUv + o2 / span;
    vec4 f2 = texture(uFront, uv2);
    float T = f2.a > 0.5 ? max((f2.b*2.-1.)*uZmax - (texture(uBack, uv2).r*2.-1.)*uZmax, 0.) : 0.;
    gsum += T * o2; wsum += dot(o2, o2);
  }
  vec3 Nmac = normalize(vec3(-gsum / max(wsum, 1e-6) * 0.5, 1.));
  vec3 Nmic = vec3(f.rg*2.-1., 0.); Nmic.z = sqrt(max(0., 1. - dot(Nmic.xy, Nmic.xy)));
  vec3 N = normalize(mix(Nmac, Nmic, 0.66));
  o = vec4(a, N.xy*0.5+0.5, ao);
}`;
// Ink + watercolor: each puff lit on its upper-left, lavender beneath; ink on the silhouette
// (heavier on the shade side) and along the lower edge of every puff that overlaps another.
const FS_CLOUD_STYLE = `#version 300 es
precision highp float;
${GLSL_NOISE}
in vec2 vUv;
uniform sampler2D uComb, uFront;
uniform vec4 uBounds; uniform vec2 uTexel; uniform float uZmax, uSeed, uMode, uHatch, uW;
uniform vec3 uL, uMoonRel;
out vec4 o;
float A(vec2 uv){ return texture(uComb, uv).r; }
float Z(vec2 uv){ vec4 f = texture(uFront, uv); return f.a < 0.5 ? -100. : (f.b*2.-1.)*uZmax; }
void main(){
  vec4 c = texture(uComb, vUv);
  float a = c.r;
  if (a < 0.003) { o = vec4(0.); return; }
  vec2 span = uBounds.zw - uBounds.xy;
  vec2 lp = mix(uBounds.xy, uBounds.zw, vUv);
  vec2 sp = lp * uW;                                  // scene units: brush texture keeps one size on every cloud
  vec2 nxy = c.gb*2.-1.;
  vec3 N = vec3(nxy, sqrt(max(0., 1. - dot(nxy, nxy))));
  vec2 Ld = normalize(uL.xy);
  vec2 st = Ld / span * 0.011;
  float acc = 0.;
  for (int i = 1; i <= 24; i++) acc += A(vUv + st * float(i));
  float sun = exp(-acc * 0.075);
  float lit = clamp(dot(N, normalize(uL)) * 0.6 + 0.42, 0., 1.) * mix(0.72, 1., smoothstep(0.05, 0.7, sun)) * mix(0.8, 1., c.a);
  float wn = fbm(sp * 9. + uSeed), wn2 = fbm(sp * 30. + uSeed * 1.7);
  float t1 = smoothstep(0.52 + wn*0.12, 0.57 + wn*0.12, lit + wn2*0.03);
  float t2 = smoothstep(0.33 + wn*0.10, 0.38 + wn*0.10, lit);
  bool night = uMode > 0.5;
  vec3 cLit = night ? vec3(0.47, 0.53, 0.71) : vec3(0.995, 0.99, 0.975);
  vec3 cSh  = night ? vec3(0.25, 0.29, 0.46) : vec3(0.80, 0.80, 0.93);
  vec3 cDp  = night ? vec3(0.16, 0.19, 0.34) : vec3(0.66, 0.66, 0.87);
  vec3 cInk = night ? vec3(0.07, 0.08, 0.17) : vec3(0.33, 0.27, 0.31);
  vec3 col = mix(mix(cDp, cSh, t2), cLit, t1);
  col = mix(col, cSh * 0.88, 4. * t1 * (1. - t1) * 0.35);                // pigment pools where the wash dried
  col *= 1. - (1. - t1) * (fbm(sp * 260.) + 0.5) * 0.07;               // granulation in the shade
  // hatching in a few shadow patches (spacing fixed in scene units)
  vec2 hp = mat2(0.58, 0.81, -0.81, 0.58) * sp;
  float freq = 190., fw = fwidth(hp.x * freq);
  float line = 1. - smoothstep(fw * 0.5, fw * 1.5, abs(fract(hp.x * freq) - 0.5));
  float dash = step(0.08, gnoise(vec2(floor(hp.x * freq) * 1.7, hp.y * 60.) + uSeed));
  float hmask = (1. - t1) * (1. - t2 * 0.5) * smoothstep(0.08, 0.3, fbm(sp * 6. + uSeed + 5.)) * uHatch;
  col = mix(col, cDp * 0.86, line * dash * hmask * 0.55);
  // silhouette: aMin over a ring; heavier where the edge turns away from the light
  float r = 1.1 + 1.0 * (fbm(sp * 14. + uSeed) + 0.5);
  float aMin = 1.;
  for (int i = 0; i < 8; i++){
    vec2 off = vec2(cos(float(i) * 0.785398), sin(float(i) * 0.785398)) * r * uTexel;
    aMin = min(aMin, A(vUv + off));
  }
  vec2 g = vec2(A(vUv + vec2(uTexel.x*2., 0.)) - A(vUv - vec2(uTexel.x*2., 0.)), A(vUv + vec2(0., uTexel.y*2.)) - A(vUv - vec2(0., uTexel.y*2.)));
  vec2 outN = -normalize(g + 1e-5);
  float away = clamp(-dot(outN, Ld) * 0.5 + 0.5, 0., 1.);
  float sil = smoothstep(0.45, 0.85, a) * smoothstep(0.55, 0.12, aMin) * mix(0.5, 1., away);
  // puff edges: this pixel sits on a puff whose neighbour toward the shade lies further back
  float zc = Z(vUv);
  vec2 dn = -Ld * uTexel;
  float dz = max(zc - Z(vUv + dn * 2.5), zc - Z(vUv + dn * 4.5));
  float puff = smoothstep(0.012, 0.03, dz) * smoothstep(0.5, 0.9, a);
  puff *= smoothstep(-0.05, 0.25, fbm(sp * 4.5 + uSeed + 11.) + 0.12) * (1. - t2 * 0.35);
  float ink = max(sil, puff * 0.8) * (0.72 + 0.28 * (fbm(sp * 40.) + 0.5));
  col = mix(col, cInk, ink * (night ? 0.42 : 0.82));
  if (night) {        // silver lining on the side facing the moon
    vec2 toM = uMoonRel.xy - lp;
    float facing = max(dot(outN, normalize(toM)), 0.);
    float near = exp(-length(toM) * uMoonRel.z);
    float band = smoothstep(0.2, 0.9, a) * smoothstep(0.98, 0.6, aMin + 0.25);
    col += vec3(0.75, 0.82, 1.0) * band * facing * near * 1.5 + vec3(0.45, 0.52, 0.8) * (1. - smoothstep(0., 0.8, a)) * near * 0.6;
  }
  o = vec4(col * a, a);
}`;

/* ============================ JS ============================ */

function glCompile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    throw new Error('Shader compile failed: ' + gl.getShaderInfoLog(s) + '\n' + src.split('\n').map((l, i) => (i + 1) + ': ' + l).join('\n'));
  }
  return s;
}
function glProgram(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, glCompile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, glCompile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); u[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, info.name); }
  return { p, u };
}
/* Compile every program first and only then ask for results: the driver can work on them side by side
   (KHR_parallel_shader_compile) instead of the page stalling once per program. */
function glPrograms(gl, specs) {
  gl.getExtension('KHR_parallel_shader_compile');
  const jobs = [];
  for (const name in specs) {
    const [vsSrc, fsSrc] = specs[name];
    const vs = gl.createShader(gl.VERTEX_SHADER); gl.shaderSource(vs, vsSrc); gl.compileShader(vs);
    const fs = gl.createShader(gl.FRAGMENT_SHADER); gl.shaderSource(fs, fsSrc); gl.compileShader(fs);
    const p = gl.createProgram(); gl.attachShader(p, vs); gl.attachShader(p, fs); gl.linkProgram(p);
    jobs.push({ name, p, vs, fs, vsSrc, fsSrc });
  }
  const out = {};
  for (const j of jobs) {
    if (!gl.getProgramParameter(j.p, gl.LINK_STATUS)) {
      const bad = !gl.getShaderParameter(j.vs, gl.COMPILE_STATUS) ? [j.vs, j.vsSrc] : !gl.getShaderParameter(j.fs, gl.COMPILE_STATUS) ? [j.fs, j.fsSrc] : null;
      throw new Error('Shader "' + j.name + '" failed: ' + (bad ? gl.getShaderInfoLog(bad[0]) + '\n' + bad[1].split('\n').map((l, i) => (i + 1) + ': ' + l).join('\n') : gl.getProgramInfoLog(j.p)));
    }
    const u = {};
    const n = gl.getProgramParameter(j.p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(j.p, i); u[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(j.p, info.name); }
    out[j.name] = { p: j.p, u };
  }
  return out;
}
function glTexture(gl, w, h, opts = {}) {
  const t = gl.createTexture();
  gl.activeTexture(gl.TEXTURE7);          // scratch unit: creating a texture must never displace one a shader is reading
  gl.bindTexture(gl.TEXTURE_2D, t);
  const wrap = opts.repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, opts.mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  if (opts.source) {
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, opts.source);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  } else {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, opts.data || null);
  }
  if (opts.mip) gl.generateMipmap(gl.TEXTURE_2D);
  return t;
}
function glTarget(gl, w, h, withDepth) {
  const tex = glTexture(gl, w, h);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  let rb = null;
  if (withDepth) {
    rb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { tex, fb, rb, w, h };
}
function glFreeTarget(gl, t, keepTex) {
  if (!t) return;
  gl.deleteFramebuffer(t.fb);
  if (t.rb) gl.deleteRenderbuffer(t.rb);
  if (!keepTex) gl.deleteTexture(t.tex);
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// tileable smooth value noise in 0..1
function tileNoise(n, cells, rng) {
  const g = new Float32Array(cells * cells);
  for (let i = 0; i < g.length; i++) g[i] = rng();
  const out = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    const fy = y / n * cells, y0 = Math.floor(fy), ty = fy - y0, sy = ty * ty * (3 - 2 * ty);
    const r0 = (y0 % cells) * cells, r1 = ((y0 + 1) % cells) * cells;
    for (let x = 0; x < n; x++) {
      const fx = x / n * cells, x0 = Math.floor(fx), tx = fx - x0, sx = tx * tx * (3 - 2 * tx);
      const c0 = x0 % cells, c1 = (x0 + 1) % cells;
      const a = g[r0 + c0] + (g[r0 + c1] - g[r0 + c0]) * sx;
      const b = g[r1 + c0] + (g[r1 + c1] - g[r1 + c0]) * sx;
      out[y * n + x] = a + (b - a) * sy;
    }
  }
  return out;
}
function noiseBytes() {
  const n = 256, rng = mulberry32(17);
  const c4 = tileNoise(n, 4, rng), c6 = tileNoise(n, 6, rng), c16 = tileNoise(n, 16, rng), c32 = tileNoise(n, 32, rng);
  const c9 = tileNoise(n, 9, rng), c12 = tileNoise(n, 12, rng);
  const data = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) {
    data[i * 4] = Math.round((c4[i] * 0.62 + c9[i] * 0.38) * 255);
    data[i * 4 + 1] = Math.round((c6[i] * 0.6 + c12[i] * 0.4) * 255);
    data[i * 4 + 2] = Math.round(c16[i] * 255);
    data[i * 4 + 3] = Math.round(c32[i] * 255);
  }
  return data;
}
function makePaperTexture(gl) {
  const n = 256, rng = mulberry32(99);
  const v = new Float32Array(n * n);
  for (const [cells, w] of [[6, 0.3], [20, 0.3], [55, 0.24], [128, 0.16]]) {
    const t = tileNoise(n, cells, rng);
    for (let i = 0; i < v.length; i++) v[i] += t[i] * w;
  }
  let mean = 0; for (const x of v) mean += x; mean /= v.length;
  for (let i = 0; i < v.length; i++) v[i] = 0.5 + (v[i] - mean) * 2.6;
  for (let k = 0; k < n * n * 0.006; k++) {            // tooth pits
    const x = (rng() * n) | 0, y = (rng() * n) | 0, d = 0.12 + rng() * 0.25;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      v[((y + j + n) % n) * n + ((x + i + n) % n)] -= d * (i === 0 && j === 0 ? 1 : 0.35);
    }
  }
  const data = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) {
    const c = Math.max(0, Math.min(255, Math.round(v[i] * 255)));
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = c; data[i * 4 + 3] = 255;
  }
  return glTexture(gl, n, n, { data, repeat: true });
}

/* ---------- cumulus generator: spheres on spheres ---------- */
function profileAt(prof, x) {
  if (x <= prof[0][0] || x >= prof[prof.length - 1][0]) return 0;
  for (let i = 1; i < prof.length; i++) {
    if (x <= prof[i][0]) {
      const [x0, h0] = prof[i - 1], [x1, h1] = prof[i];
      const t = (x - x0) / (x1 - x0), s = t * t * (3 - 2 * t);
      return h0 + (h1 - h0) * s;
    }
  }
  return 0;
}
function genCumulus(seed, spec) {
  const rng = mulberry32(seed);
  const S = [], tilt = spec.tilt || 0, n0 = spec.n0, rmax = spec.rmax;
  for (let i = 0; i < n0; i++) {
    const x = (i + 0.5 + (rng() - 0.5) * 0.7) / n0;
    const H = profileAt(spec.profile, x);
    if (H < 0.03) continue;
    const base = tilt * x;
    let r = Math.max(0.022, Math.min(rmax, H * 0.5)), y = base + r * 0.42, z = (rng() - 0.5) * r * 0.7, guard = 0;
    while (guard++ < 12) {
      S.push([x + (rng() - 0.5) * r * 0.45, y, z, r]);
      if (y + r * 0.9 >= base + H) break;
      y += r * (0.5 + rng() * 0.3); r *= 0.8 + rng() * 0.1; z += (rng() - 0.35) * r * 0.35;
    }
  }
  const counts = spec.counts || [6, 4];
  const ratio = spec.ratio || [0.46, 0.2];
  let parents = S.slice();
  for (let level = 0; level < counts.length; level++) {
    const kids = [];
    for (const [px, py, pz, pr] of parents) {
      for (let k = 0; k < counts[level]; k++) {
        let dx, dy, dz, l2;
        do { dx = rng() * 2 - 1; dy = rng() * 2 - 1; dz = rng() * 2 - 1; l2 = dx * dx + dy * dy + dz * dz; } while (l2 > 1 || l2 < 0.04);
        let l = Math.sqrt(l2); dx /= l; dy /= l; dz /= l;
        dy = dy * 0.75 + 0.42; dz = Math.abs(dz) * 0.85 + 0.12;
        l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
        const cr = pr * (ratio[0] + rng() * ratio[1]);
        const dist = pr - cr * (0.2 + rng() * 0.5);
        const cx = px + dx * dist, cy = py + dy * dist, cz = pz + dz * dist;
        if (cy - cr * 0.25 < tilt * cx + 0.004) continue;
        kids.push([cx, cy, cz, cr]);
      }
    }
    for (const k of kids) S.push(k);
    parents = kids;
  }
  let x0 = Infinity, x1 = -Infinity, y1 = -Infinity, zmax = 0;
  for (const [x, y, z, r] of S) { x0 = Math.min(x0, x - r); x1 = Math.max(x1, x + r); y1 = Math.max(y1, y + r); zmax = Math.max(zmax, Math.abs(z) + r); }
  const m = 0.02;
  return { spheres: S, bounds: [x0 - m, Math.min(0, tilt) - 0.01, x1 + m, y1 + m], zmax: zmax * 1.05, top: y1, tilt };
}

/* Split paintings into `cols` vertical strips, each trimmed to the rows that hold any paint
   (sampled from a small copy). Fully empty strips are dropped. Returns [u0, v0, du, dv] in texture space. */
function trimTiles(canvases, cols, margin) {
  const W = canvases[0].width, H = canvases[0].height;
  const sw = Math.max(cols, Math.min(256, Math.ceil(W / 6))), sh = Math.max(8, Math.min(128, Math.ceil(H / 6)));
  const c = document.createElement('canvas');
  c.width = sw; c.height = sh;
  const g = c.getContext('2d', { willReadFrequently: true });
  for (const src of canvases) g.drawImage(src, 0, 0, sw, sh);
  const px = g.getImageData(0, 0, sw, sh).data;
  const tiles = [];
  for (let t = 0; t < cols; t++) {
    const c0 = Math.floor(t * sw / cols), c1 = Math.floor((t + 1) * sw / cols);
    let top = sh, bot = -1;
    for (let y = 0; y < sh; y++) {
      for (let x = Math.max(0, c0 - 2); x < Math.min(sw, c1 + 2); x++) if (px[(y * sw + x) * 4 + 3] > 0) { top = Math.min(top, y); bot = Math.max(bot, y); break; }
    }
    if (bot < 0) continue;
    const v1 = Math.min(1, 1 - top / sh + margin), v0 = Math.max(0, 1 - (bot + 1) / sh - margin);
    tiles.push([c0 / sw, v0, (c1 - c0) / sw, v1 - v0]);
  }
  return tiles;
}

/* ============================ Painter ============================ */
const NO_SWAY = [0, 0, 0, 0], NO_CLIP = [1, 0], NO_EMIT = [0, 0], NO_SHIFT = [0, 0];

class Painter {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 unavailable');
    this.gl = gl;
    this.P = glPrograms(gl, {
      sky: [VS_FULL, FS_SKY], stars: [VS_STARS, FS_STARS], moonBake: [VS_FULL, FS_MOON_BAKE], moon: [VS_RECT, FS_MOON],
      layer: [VS_RECT, FS_LAYER], part: [VS_PART, FS_PART], blit: [VS_FULL, FS_BLIT], wind: [VS_WIND, FS_WIND],
      front: [VS_SPHERE, FS_SPHERE_FRONT], back: [VS_SPHERE, FS_SPHERE_BACK], combine: [VS_FULL, FS_COMBINE], cstyle: [VS_FULL, FS_CLOUD_STYLE],
    });
    const vao = (setup) => { const v = gl.createVertexArray(); gl.bindVertexArray(v); setup(); gl.bindVertexArray(null); return v; };
    const buf = (data, usage = gl.STATIC_DRAW) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, usage); return b; };
    this.triVao = vao(() => { buf(new Float32Array([-1, -1, 3, -1, -1, 3])); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); });
    this.rectVao = vao(() => { buf(new Float32Array([0, 0, 1, 0, 0, 1, 1, 1])); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0); });
    this.sphVao = vao(() => {
      buf(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1])); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      this.sphBuf = buf(new Float32Array(4)); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(1, 1);
    });
    this.partGroups = {};
    for (const name of ['steam', 'petals', 'flies', 'birds', 'life']) {
      const g = { count: 0 };
      g.vao = vao(() => {
        buf(new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5])); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        g.buf = buf(new Float32Array(256 * 8), gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 0); gl.vertexAttribDivisor(1, 1);
        gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 32, 16); gl.vertexAttribDivisor(2, 1);
      });
      this.partGroups[name] = g;
    }
    this.windVao = vao(() => {
      this.windBuf = buf(new Float32Array(2048 * 4), gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
    });
    this.windStrips = [];
    this.noise = noiseBytes();               // kept on the CPU too, so swayAt() can follow the wind exactly
    this.noiseTex = glTexture(gl, 256, 256, { data: this.noise, repeat: true });
    this.paperTex = makePaperTexture(gl);
    this.layers = {};
    this.clouds = [];
    this.scale = 1;
  }

  // The scene renders straight into the canvas at css size × scale; the compositor scales it to the screen.
  resize(cssW, cssH, scale) {
    this.cssW = cssW; this.cssH = cssH; this.aspect = cssW / cssH;
    this.setScale(scale);
  }
  setScale(scale) {
    const w = Math.max(16, Math.round(this.cssW * scale)), h = Math.max(16, Math.round(this.cssH * scale));
    this.scale = scale;
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
  }
  get pxPerUnit() { return this.canvas.height; }

  bakeMoon() {
    if (this.moonTex) return;
    const gl = this.gl, P = this.P.moonBake;
    const t = glTarget(gl, 512, 512, false);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    gl.viewport(0, 0, 512, 512);
    gl.disable(gl.BLEND);
    gl.useProgram(P.p);
    gl.bindVertexArray(this.triVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    glFreeTarget(gl, t, true);
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.moonTex = t.tex;
  }

  /* one cloud → two textures (day, night): premultiplied ink + watercolor */
  bakeCloud(c, pxPerLocal, moon) {
    const gl = this.gl;
    const gen = c.gen, [bx0, by0, bx1, by1] = gen.bounds;
    const tw = Math.min(2048, Math.max(64, Math.round((bx1 - bx0) * pxPerLocal)));
    const th = Math.min(2048, Math.max(32, Math.round((by1 - by0) * pxPerLocal)));
    const front = glTarget(gl, tw, th, true), back = glTarget(gl, tw, th, false), comb = glTarget(gl, tw, th, false);
    const data = new Float32Array(gen.spheres.length * 4);
    gen.spheres.forEach((s, i) => data.set(s, i * 4));
    gl.bindVertexArray(this.sphVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.sphBuf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.viewport(0, 0, tw, th);
    let P = this.P.front;
    gl.useProgram(P.p);
    gl.uniform4f(P.u.uBounds, bx0, by0, bx1, by1); gl.uniform1f(P.u.uZmax, gen.zmax);
    gl.bindFramebuffer(gl.FRAMEBUFFER, front.fb);
    gl.clearColor(0, 0, 0, 0); gl.clearDepth(1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.depthMask(true); gl.disable(gl.BLEND);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, gen.spheres.length);
    gl.disable(gl.DEPTH_TEST);
    P = this.P.back;
    gl.useProgram(P.p);
    gl.uniform4f(P.u.uBounds, bx0, by0, bx1, by1); gl.uniform1f(P.u.uZmax, gen.zmax);
    gl.bindFramebuffer(gl.FRAMEBUFFER, back.fb);
    gl.clearColor(1, 1, 1, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND); gl.blendEquation(gl.MIN); gl.blendFunc(gl.ONE, gl.ONE);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, gen.spheres.length);
    gl.blendEquation(gl.FUNC_ADD); gl.disable(gl.BLEND);
    P = this.P.combine;
    gl.useProgram(P.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, comb.fb);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, front.tex);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, back.tex);
    gl.uniform1i(P.u.uFront, 0); gl.uniform1i(P.u.uBack, 1);
    gl.uniform4f(P.u.uBounds, bx0, by0, bx1, by1); gl.uniform1f(P.u.uZmax, gen.zmax);
    gl.uniform1f(P.u.uBaseTilt, gen.tilt); gl.uniform1f(P.u.uSeed, c.seed % 97);
    gl.bindVertexArray(this.triVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // stylize → day and night
    const out = [];
    P = this.P.cstyle;
    gl.useProgram(P.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, comb.tex);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, front.tex);
    gl.uniform1i(P.u.uComb, 0); gl.uniform1i(P.u.uFront, 1);
    gl.uniform4f(P.u.uBounds, bx0, by0, bx1, by1); gl.uniform2f(P.u.uTexel, 1 / tw, 1 / th);
    gl.uniform1f(P.u.uZmax, gen.zmax); gl.uniform1f(P.u.uSeed, (c.seed % 53) * 1.3);
    gl.uniform1f(P.u.uHatch, c.hatch ?? 1); gl.uniform1f(P.u.uW, c.w);
    const W = c.w, cxs = c.x + (bx0 + bx1) * 0.5 * W, cys = c.y + (by0 + by1) * 0.5 * W;
    let mdx = moon.x - cxs, mdy = moon.y - cys; const ml = Math.hypot(mdx, mdy) || 1; mdx /= ml; mdy /= ml;
    for (const mode of [0, 1]) {
      const t = glTarget(gl, tw, th, false);
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(P.u.uMode, mode);
      if (mode === 0) gl.uniform3f(P.u.uL, -0.34, 0.80, 0.50);
      else {                                    // moonlight from above-and-toward the moon: puffs stay puffs, not cliffs
        const lx = mdx * 0.55, ly = Math.max(mdy, 0) * 0.5 + 0.72, ll = Math.hypot(lx, ly, 0.35);
        gl.uniform3f(P.u.uL, lx / ll, ly / ll, 0.35 / ll);
      }
      gl.uniform3f(P.u.uMoonRel, (moon.x - c.x) / W, (moon.y - c.y) / W, 1.5 * W);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      glFreeTarget(gl, t, true);
      out.push(t.tex);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    glFreeTarget(gl, front); glFreeTarget(gl, back); glFreeTarget(gl, comb);
    c.layer = { a: out[0], b: out[1], mode: 1, rect: [0, 0, (bx1 - bx0) * W, (by1 - by0) * W] };
  }
  setClouds(list, moon, k) {
    if (this.bg) this.bg.valid = false;
    for (const c of this.clouds) if (c.layer) { this.gl.deleteTexture(c.layer.a); this.gl.deleteTexture(c.layer.b); }
    this.clouds = list;
    for (const c of list) { c.gen = genCumulus(c.seed, c.spec); this.bakeCloud(c, (k || this.pxPerUnit) * c.w, moon); }
  }

  /* named Canvas2D paintings, drawn as textured quads (optionally as trimmed tiles of one texture) */
  setLayer(name, canvasA, canvasB, rect, opts = {}) {
    const gl = this.gl;
    this.dropLayer(name);
    if ((name === 'backdrop' || name === 'skyDetail') && this.bg) this.bg.valid = false;
    const L = { a: glTexture(gl, 0, 0, { source: canvasA }), rect, ...opts };
    L.tiles = opts.tiles ? trimTiles(opts.tiles === true ? [canvasA] : opts.tiles, opts.tileCols || 8, opts.tileMargin || 0.02) : null;
    L.b = canvasB ? glTexture(gl, 0, 0, { source: canvasB }) : null;
    if (opts.alt) L.alt = glTexture(gl, 0, 0, { source: opts.alt });
    this.layers[name] = L;
    return L;
  }
  dropLayer(name) {
    const gl = this.gl, old = this.layers[name];
    if (!old) return;
    gl.deleteTexture(old.a);
    if (old.b) gl.deleteTexture(old.b);
    if (old.alt && old.alt instanceof WebGLTexture) gl.deleteTexture(old.alt);
    delete this.layers[name];
  }
  setStars(rng) {
    if (this.starVao) return;
    const gl = this.gl, n = 280, d = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const big = rng() < 0.06;
      d.set([rng(), 0.18 + Math.pow(rng(), 0.8) * 0.84, big ? 3.2 + rng() * 1.6 : 1.3 + rng() * 1.5, rng()], i * 4);
    }
    this.starVao = gl.createVertexArray();
    gl.bindVertexArray(this.starVao);
    const b = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, d, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    this.starCount = n;
  }
  setAtlas(canvas, cols, rows) {
    if (this.atlas) this.gl.deleteTexture(this.atlas);
    this.atlas = glTexture(this.gl, 0, 0, { source: canvas, mip: true });
    this.atlasCells = [cols, rows];
  }
  setWind(data, verts, strips) {
    this.windStrips = strips;
    if (!verts) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.windBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, Math.min(verts, 2048) * 4);
  }
  drawWind(S) {
    if (!this.windStrips.length) return;
    const gl = this.gl, P = this.P.wind;
    gl.useProgram(P.p);
    gl.uniform2f(P.u.uView, this.aspect, 1);
    gl.uniform1f(P.u.uNight, S.night);
    gl.bindVertexArray(this.windVao);
    for (const [first, count] of this.windStrips) gl.drawArrays(gl.TRIANGLE_STRIP, first, count);
  }
  setParticles(name, data, count) {
    const gl = this.gl, g = this.partGroups[name];
    g.count = Math.min(256, count);
    if (!g.count) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, g.buf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, g.count * 8);
  }

  /* CPU twin of the wind warp in FS_LAYER (keep the two in step): how far the painting of layer `name`,
     drawn at offset `off`, appears shifted at scene point (x, y). Things sitting on the tree add this so
     they ride the very branch under them instead of sliding over it. */
  swayAt(name, x, y, S, off) {
    const L = this.layers[name], sw = L && L.sway;
    if (!sw || sw[1] > 1.5) return NO_SHIFT;
    const r = L.rect, px = r[0] + off[0] + sw[2] * r[2], py = r[1] + off[1] + sw[3] * r[3];
    let w = smoothstep(0.06, 0.75, Math.hypot(x - px, y - py)); w *= w;
    if (w <= 0) return NO_SHIFT;
    const t = S.time, g = S.gust;
    const a = this.noiseAt(x * 0.3 - t * 0.045, y * 0.3, 0), b = this.noiseAt(x * 2.7 - t * 0.35, y * 2.7 - t * 0.2, 1);
    const wave = Math.sin(t * 0.62 - x * 2.2) * 0.55 + Math.sin(t * 1.07 - x * 3.7 + 1.3) * 0.25 + (a - 0.5) * 1.4;
    const k = sw[0] * w, bn = (b - 0.5) * 0.45, wg = wave * (1 + g);
    return [(wg + g * 0.9 + 0.6 * bn) * k, (0.28 * wg - 0.18 * g + bn) * k];
  }
  noiseAt(u, v, ch) {                   // bilinear, repeating: what texture() returns for the 256² noise
    const n = 256, d = this.noise, x = u * n - 0.5, y = v * n - 0.5, i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
    const i0 = ((i % n) + n) % n, i1 = (i0 + 1) % n, j0 = ((j % n) + n) % n, j1 = (j0 + 1) % n;
    const a = d[(j0 * n + i0) * 4 + ch], b = d[(j0 * n + i1) * 4 + ch], c = d[(j1 * n + i0) * 4 + ch], e = d[(j1 * n + i1) * 4 + ch];
    return ((a + (b - a) * fx) * (1 - fy) + (c + (e - c) * fx) * fy) / 255;
  }

  drawLayer(L, x, y, extra) {
    const gl = this.gl, P = this.P.layer, r = L.rect;
    gl.uniform2f(P.u.uSpan, r[2], r[3]);
    gl.uniform1f(P.u.uMode, L.mode || 0);
    gl.uniform1f(P.u.uWarp, extra ? extra.warp || 0 : 0);
    gl.uniform1f(P.u.uHaze, extra ? extra.haze || 0 : 0);
    gl.uniform1f(P.u.uBreath, L.breath || 0);
    gl.uniform1f(P.u.uAlpha, 1);
    const sw = L.sway || NO_SWAY;
    gl.uniform4f(P.u.uSway, sw[0], sw[1], sw[2], sw[3]);
    const cl = L.clip || NO_CLIP, co = extra && extra.clipOff !== undefined ? extra.clipOff : x;
    gl.uniform2f(P.u.uClip, cl[0] + co, cl[1] + co);
    const em = L.emit || NO_EMIT;
    gl.uniform2f(P.u.uEmit, em[0], em[1]);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, L.useAlt && L.alt ? L.alt : L.a);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, L.b || L.a);
    if (!L.tiles) {
      gl.uniform4f(P.u.uRect, r[0] + x, r[1] + y, r[2], r[3]);
      gl.uniform4f(P.u.uUvRect, 0, 0, 1, 1);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return;
    }
    for (const t of L.tiles) {
      gl.uniform4f(P.u.uRect, r[0] + t[0] * r[2] + x, r[1] + t[1] * r[3] + y, t[2] * r[2], t[3] * r[3]);
      gl.uniform4f(P.u.uUvRect, t[0], t[1], t[2], t[3]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }
  useLayerProgram(S) {
    const gl = this.gl, P = this.P.layer;
    gl.useProgram(P.p);
    gl.bindVertexArray(this.rectVao);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, this.noiseTex);
    if (this._layerFrame === this.frameNo) return;     // per-frame uniforms set once
    this._layerFrame = this.frameNo;
    gl.uniform2f(P.u.uView, this.aspect, 1);
    gl.uniform1f(P.u.uTime, S.time); gl.uniform1f(P.u.uNight, S.night); gl.uniform1f(P.u.uGust, S.gust);
    gl.uniform4f(P.u.uG, S.ground[0], S.ground[1], S.ground[2], S.ground[3]);
    gl.uniform1i(P.u.uTexA, 0); gl.uniform1i(P.u.uTexB, 1); gl.uniform1i(P.u.uNoise, 2);
  }
  drawParticles(name, S, additive) {
    const g = this.partGroups[name];
    if (!g.count || !this.atlas) return;
    const gl = this.gl, P = this.P.part;
    gl.useProgram(P.p);
    gl.uniform2f(P.u.uView, this.aspect, 1);
    gl.uniform2f(P.u.uCells, this.atlasCells[0], this.atlasCells[1]);
    gl.uniform1f(P.u.uNight, S.night);
    gl.uniform1i(P.u.uAtlas, 0);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.atlas);
    if (additive) gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindVertexArray(g.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, g.count);
    if (additive) gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  /* sky, stars, moon, clouds and the far side of the valley: everything behind the train */
  drawBackground(S) {
    const gl = this.gl, A = this.aspect, cw = this.canvas.width, ch = this.canvas.height;
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    let P = this.P.sky;
    gl.useProgram(P.p);
    gl.uniform2f(P.u.uRes, cw, ch);
    gl.uniform1f(P.u.uTime, S.time); gl.uniform1f(P.u.uNight, S.night); gl.uniform1f(P.u.uHover, S.moonHover);
    gl.uniform3f(P.u.uMoon, S.moon.x, S.moon.y, S.moon.r);
    gl.uniform4f(P.u.uShoot, S.shoot[0], S.shoot[1], S.shoot[2], S.shoot[3]);
    gl.uniform1i(P.u.uNoise, 0); gl.uniform1i(P.u.uPaper, 1);
    gl.uniform1f(P.u.uPaperPx, Math.max(0.5, this.scale * 0.9));
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.noiseTex);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.paperTex);
    gl.bindVertexArray(this.triVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (this.layers.skyDetail) { this.useLayerProgram(S); this.drawLayer(this.layers.skyDetail, 0, 0); }
    if (S.night > 0.3 && this.starVao) {
      P = this.P.stars;
      gl.useProgram(P.p);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.uniform2f(P.u.uView, A, 1); gl.uniform1f(P.u.uTime, S.time); gl.uniform1f(P.u.uNight, S.night);
      gl.uniform1f(P.u.uPx, this.scale); gl.uniform3f(P.u.uMoon, S.moon.x, S.moon.y, S.moon.r);
      gl.uniform2f(P.u.uOff, S.starOff[0], S.starOff[1]);
      gl.bindVertexArray(this.starVao);
      gl.drawArrays(gl.POINTS, 0, this.starCount);
    }
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (this.moonTex) {
      P = this.P.moon;
      gl.useProgram(P.p);
      gl.uniform2f(P.u.uView, A, 1);
      gl.uniform4f(P.u.uRect, S.moon.x - S.moon.r, S.moon.y - S.moon.r, S.moon.r * 2, S.moon.r * 2);
      gl.uniform4f(P.u.uUvRect, 0, 0, 1, 1);
      gl.uniform1f(P.u.uNight, S.night); gl.uniform1i(P.u.uTex, 0);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.moonTex);
      gl.bindVertexArray(this.rectVao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    this.useLayerProgram(S);
    for (const c of this.clouds) {
      const [bx0, by0] = c.gen.bounds;
      this.drawLayer(c.layer, c.px + bx0 * c.w, c.py + by0 * c.w, c);
    }
    if (this.layers.backdrop) this.drawLayer(this.layers.backdrop, S.mgOff[0], S.mgOff[1]);
  }

  render(S) {
    const gl = this.gl, cw = this.canvas.width, ch = this.canvas.height;
    this.frameNo = (this.frameNo || 0) + 1;
    // The background changes slowly (cloud drift, twinkle) or only on events (day/night, moon hover,
    // parallax): keep it in a texture and repaint it only when something it shows has moved.
    let bg = this.bg;
    if (!bg || bg.w !== cw || bg.h !== ch) {
      if (bg) glFreeTarget(gl, bg.t);
      bg = this.bg = { t: glTarget(gl, cw, ch, false), w: cw, h: ch, valid: false };
    }
    const px = 0.4 / ch, mg = S.mgOff;
    const dirty = !bg.valid || S.time < bg.time || S.time - bg.time > (S.night > 0.05 ? 0.16 : 0.5)
      || Math.abs(S.night - bg.night) > 1e-4 || Math.abs(S.moonHover - bg.hover) > 0.004
      || Math.abs(S.moon.x - bg.mx) > px || Math.abs(S.moon.y - bg.my) > px
      || Math.abs(mg[0] - bg.g0) > px || Math.abs(mg[1] - bg.g1) > px
      || (S.night > 0.5 && S.time - S.shoot[3] < 1.4);
    if (dirty) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, bg.t.fb);
      gl.viewport(0, 0, cw, ch);
      this.drawBackground(S);
      Object.assign(bg, { valid: true, time: S.time, night: S.night, hover: S.moonHover, mx: S.moon.x, my: S.moon.y, g0: mg[0], g1: mg[1] });
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, cw, ch);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    let P = this.P.blit;
    gl.useProgram(P.p);
    gl.uniform1i(P.u.uTex, 0);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, bg.t.tex);
    gl.bindVertexArray(this.triVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    // the moving parts: birds in the sky, the train between the two halves of the valley, then the foreground
    if (this.partGroups.birds.count) this.drawParticles('birds', S);
    this.useLayerProgram(S);
    const Ls = this.layers, fg = S.fgOff;
    if (Ls.train && S.train.visible) {
      const ex = this._trainExtra || (this._trainExtra = { clipOff: 0 });
      ex.clipOff = mg[0];
      this.drawLayer(Ls.train, S.train.x + mg[0], S.train.y + mg[1], ex);
    }
    if (this.partGroups.steam.count) { this.drawParticles('steam', S); this.useLayerProgram(S); }
    if (Ls.backdropFront) this.drawLayer(Ls.backdropFront, mg[0], mg[1]);
    if (Ls.tree) this.drawLayer(Ls.tree, fg[0], fg[1]);
    if (this.partGroups.life.count) { this.drawParticles('life', S); this.useLayerProgram(S); }   // birds and bugs on the tree
    if (Ls.meadow) this.drawLayer(Ls.meadow, fg[0], fg[1]);
    if (this.windStrips.length) { this.drawWind(S); this.useLayerProgram(S); }
    if (Ls.boy) this.drawLayer(Ls.boy, fg[0], fg[1]);
    this.drawParticles('petals', S);
    if (S.night > 0.02) this.drawParticles('flies', S, true);
    gl.disable(gl.BLEND);
  }
}

/* ---- paint.js ---- */
/* =====================================================================
   paint.js — Canvas2D painting in ink + watercolor, done once at load:
   foliage masses, hills, the stone viaduct, the meadow, the train and the
   particle atlas. Coordinates are scene units (1 = viewport height, y up)
   unless noted; a "view" maps them to canvas pixels.
   ===================================================================== */

const LIGHT = [-0.55, 0.83];   // toward the sun, upper-left (matches the clouds and the boy)

const PAL = {
  blossom:     { shade: '#cdc5e5', mid: '#e3def1', base: '#f4f2f8', lit: '#fffefb', pool: 'rgba(128,110,188,0.5)', deep: '104,92,168', deepA: 0.3, ink: '#7a6487', hatch: 'rgba(108,92,166,0.32)' },
  blossomBack: { shade: '#b2a9d3', mid: '#c9c2e3', base: '#ddd8ee', lit: '#efecf7', pool: 'rgba(104,90,166,0.5)', deep: '84,74,148', deepA: 0.38, ink: '#6c5a7e', hatch: 'rgba(92,78,150,0.35)' },
  green:       { shade: '#447e5b', mid: '#62a053', base: '#8cc25a', lit: '#c4e07b', pool: 'rgba(30,76,50,0.6)', deep: '22,54,58', deepA: 0.5, ink: '#233f28', hatch: 'rgba(24,58,40,0.5)' },
  greenWarm:   { shade: '#527e47', mid: '#75a74b', base: '#9fc858', lit: '#d2e47f', pool: 'rgba(48,80,34,0.55)', deep: '38,64,44', deepA: 0.45, ink: '#2b4426', hatch: 'rgba(40,66,34,0.45)' },
  greenFar:    { shade: '#7ba195', mid: '#8eb3a0', base: '#a4c5a4', lit: '#c8dcb8', pool: 'rgba(76,112,104,0.45)', deep: '66,98,110', deepA: 0.3, ink: '#5b7a72', hatch: 'rgba(66,102,98,0.35)' },
  puff:        { shade: '#cbc6dc', base: '#f2f0ee', lit: '#ffffff', pool: 'rgba(150,140,190,0.45)', deep: '118,110,168', deepA: 0.4, ink: '#6a6177', hatch: 'rgba(118,108,160,0.45)' },
};

/* ---------- views & paths ---------- */
function makeView(x0, y0, x1, y1, k, maxPx = 4096) {
  const kk = Math.min(k, maxPx / (x1 - x0), maxPx / (y1 - y0));
  const w = Math.max(1, Math.ceil((x1 - x0) * kk)), h = Math.max(1, Math.ceil((y1 - y0) * kk));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const top = y0 + h / kk;
  // CPU-backed: these paintings are made once, then trimmed (getImageData) and uploaded. On a GPU-backed
  // canvas every read would stall until all queued GPU work (like the cloud bake) had finished.
  return { c, g: c.getContext('2d', { willReadFrequently: true }), k: kk, X: (x) => (x - x0) * kk, Y: (y) => (top - y) * kk, rect: [x0, y0, w / kk, h / kk] };
}
function smoothPath(V, pts) {
  const p = new Path2D(), n = pts.length;
  const P = (i) => pts[((i % n) + n) % n];
  let a = P(0), b = P(1);
  p.moveTo(V.X((a[0] + b[0]) / 2), V.Y((a[1] + b[1]) / 2));
  for (let i = 1; i <= n; i++) {
    const c = P(i), d = P(i + 1);
    p.quadraticCurveTo(V.X(c[0]), V.Y(c[1]), V.X((c[0] + d[0]) / 2), V.Y((c[1] + d[1]) / 2));
  }
  p.closePath();
  return p;
}
function polyPath(V, pts, close) {
  const p = new Path2D();
  p.moveTo(V.X(pts[0][0]), V.Y(pts[0][1]));
  for (let i = 1; i < pts.length; i++) p.lineTo(V.X(pts[i][0]), V.Y(pts[i][1]));
  if (close) p.closePath();
  return p;
}
const _grainCache = new WeakMap();
function grainPattern(g) {
  let p = _grainCache.get(g);
  if (p) return p;
  const c = document.createElement('canvas');
  c.width = c.height = 96;
  const x = c.getContext('2d'), rng = mulberry32(4242);
  for (let i = 0; i < 900; i++) {
    const a = 0.05 + rng() * 0.16;
    x.fillStyle = `rgba(70,60,95,${a.toFixed(3)})`;
    x.fillRect(rng() * 96, rng() * 96, 0.6 + rng() * 1.3, 0.6 + rng() * 1.1);
  }
  p = g.createPattern(c, 'repeat');
  _grainCache.set(g, p);
  return p;
}

/* paper granulation over everything already painted on a canvas: one native-blend pass, not one per shape */
function grainOver(V, alpha = 0.6) {
  const g = V.g;
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'source-atop';
  g.globalAlpha = alpha;
  g.fillStyle = grainPattern(g);
  g.fillRect(0, 0, g.canvas.width, g.canvas.height);
  g.restore();
}

/* A scalloped blob: irregular bumps meeting in sharp inward cusps, like inked foliage or a cumulus puff. */
function scallop(rng, cx, cy, rx, ry, o = {}) {
  const n = o.bumps || 8, h = o.h ?? 0.22, flat = o.flat ?? 0, per = o.per || 9;
  const spans = [];
  let tot = 0;
  for (let i = 0; i < n; i++) { const w = 0.6 + rng() * 0.8; spans.push(w); tot += w; }
  const pts = [];
  let a = rng() * Math.PI * 2;
  const wob = rng() * 6.28;
  for (let i = 0; i < n; i++) {
    const da = spans[i] / tot * Math.PI * 2;
    const hi = h * (0.6 + rng() * 0.7);
    for (let j = 0; j < per; j++) {
      const t = j / per, th = a + da * t;
      const c = Math.cos(th), s = Math.sin(th);
      let r = 1 + hi * (Math.pow(Math.sin(Math.PI * t), 0.55) - 0.7) + 0.05 * Math.sin(th * 2 + wob);
      r = 1 + (r - 1) * (1 - 0.6 * Math.max(0, -s));            // calmer bumps underneath
      let y = cy + s * ry * r;
      if (flat > 0) { const yMin = cy - ry * (1 - flat); if (y < yMin) y = yMin + (y - yMin) * 0.18; }
      pts.push([cx + c * rx * r, y]);
    }
    a += da;
  }
  return pts;
}

/* ink contour: thin everywhere, doubled on the side turned from the light, broken in places on the lit side */
function inkOutline(V, pts, cx, cy, col, w, rng, o = {}) {
  const g = V.g, n = pts.length, brk = o.breaks ?? 0.12;
  const thin = new Path2D(), thick = new Path2D();
  let gap = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const mx = (a[0] + b[0]) / 2 - cx, my = (a[1] + b[1]) / 2 - cy, ml = Math.hypot(mx, my) || 1;
    const shade = -(mx * LIGHT[0] + my * LIGHT[1]) / ml;
    if (gap > 0) { gap--; continue; }
    if (shade < -0.3 && rng() < brk) { gap = 1 + ((rng() * 4) | 0); continue; }
    thin.moveTo(V.X(a[0]), V.Y(a[1])); thin.lineTo(V.X(b[0]), V.Y(b[1]));
    if (shade > 0.15) { thick.moveTo(V.X(a[0]), V.Y(a[1])); thick.lineTo(V.X(b[0]), V.Y(b[1])); }
  }
  g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = col;
  g.lineWidth = w; g.stroke(thin);
  g.lineWidth = w * 1.85; g.stroke(thick);
}

/* short parallel hatch strokes in patches on the shade side */
function hatchMass(V, rng, m, col, amount) {
  if (amount <= 0) return;
  const g = V.g, k = V.k, r = Math.max(m.rx, m.ry), rp = r * k;
  if (rp < 9) return;
  const patches = Math.round(Math.min(14, rp * rp / 260) * amount);
  const p = new Path2D(), gapPx = Math.max(1.8, rp * 0.045);
  for (let i = 0; i < patches; i++) {
    const ang = rng() * Math.PI * 2, rr = 0.25 + Math.sqrt(rng()) * 0.7;
    const x = m.x + Math.cos(ang) * m.rx * rr, y = m.y + Math.sin(ang) * m.ry * rr;
    if (((x - m.x) * LIGHT[0] + (y - m.y) * LIGHT[1]) / r > -0.12) continue;
    const px = V.X(x), py = V.Y(y), lines = 3 + ((rng() * 4) | 0), len = gapPx * (2.2 + rng() * 2.4);
    for (let j = 0; j < lines; j++) {
      const ox = px + j * gapPx * 0.8, oy = py + j * gapPx * 0.6, l = len * (0.6 + rng() * 0.5);
      p.moveTo(ox, oy); p.lineTo(ox + l * 0.55, oy - l * 0.83);
    }
  }
  g.strokeStyle = col; g.lineWidth = Math.max(0.7, rp * 0.012); g.lineCap = 'round';
  g.stroke(p);
}

/* one painted foliage / blossom / puff mass */
function paintMass(V, rng, m, pal, o = {}) {
  const g = V.g, k = V.k, L = LIGHT;
  const r = Math.max(m.rx, m.ry), rp = r * k;
  const bumps = o.bumps || Math.max(5, Math.min(12, Math.round(4 + rp / 16)));
  const outline = scallop(rng, m.x, m.y, m.rx, m.ry, { bumps, h: o.h ?? 0.24, flat: o.flat ?? 0.3 });
  const path = smoothPath(V, outline);
  g.save();
  g.fillStyle = pal.shade; g.fill(path);
  g.clip(path);
  const midO = scallop(rng, m.x + L[0] * r * 0.17, m.y + L[1] * r * 0.17, m.rx * 0.9, m.ry * 0.86, { bumps: bumps + 1, h: 0.3, flat: 0.08 });
  const midP = smoothPath(V, midO);
  g.fillStyle = pal.base; g.fill(midP);
  g.lineWidth = Math.max(1, rp * 0.03); g.strokeStyle = pal.pool; g.stroke(midP);     // pigment pools at the wash edge
  const litO = scallop(rng, m.x + L[0] * r * 0.38, m.y + L[1] * r * 0.38, m.rx * 0.56, m.ry * 0.52, { bumps: Math.max(4, bumps - 2), h: 0.32 });
  g.fillStyle = pal.lit; g.fill(smoothPath(V, litO));
  const fx = V.X(m.x - L[0] * r * 0.95), fy = V.Y(m.y - L[1] * r * 0.95);
  const gr = g.createRadialGradient(fx, fy, 0, fx, fy, rp * 1.15);
  gr.addColorStop(0, `rgba(${pal.deep},${pal.deepA})`); gr.addColorStop(1, `rgba(${pal.deep},0)`);
  g.fillStyle = gr;
  const bx = V.X(m.x - m.rx * 1.35), by = V.Y(m.y + m.ry * 1.35), bw = m.rx * 2.7 * k, bh = m.ry * 2.7 * k;
  g.fillRect(bx, by, bw, bh);
  hatchMass(V, rng, m, pal.hatch, o.hatch ?? 1);
  if (o.inside) o.inside(m, r);
  g.restore();
  const w = Math.max(0.75, (o.ink ?? 1) * Math.min(2.1, 0.65 + rp * 0.018));
  inkOutline(V, outline, m.x, m.y, pal.ink, w, rng, o);
  // a few inner arcs on the shade side suggest sub-clumps
  const arcs = new Path2D();
  let on = false;
  for (let i = 0; i < midO.length; i++) {
    const p = midO[i], q = midO[(i + 1) % midO.length];
    const side = ((p[0] - m.x) * L[0] + (p[1] - m.y) * L[1]) / r;
    if (i % 7 === 0) on = side < -0.05 && rng() < 0.55;
    if (!on) continue;
    arcs.moveTo(V.X(p[0]), V.Y(p[1])); arcs.lineTo(V.X(q[0]), V.Y(q[1]));
  }
  g.lineWidth = w * 0.7; g.strokeStyle = pal.ink; g.stroke(arcs);
  return outline;
}

/* little five-petal flowers sprinkled through a blossom mass */
function blossomDots(V, rng, m, r, fr) {
  const g = V.g, k = V.k, frp = fr * k;
  if (frp < 0.9) return;
  const n = Math.min(160, Math.round((m.rx * m.ry * k * k) / (frp * frp * 22)));
  const lit = new Path2D(), sh = new Path2D(), ctr = new Path2D();
  for (let i = 0; i < n; i++) {
    const a = rng() * Math.PI * 2, rr = Math.pow(rng(), 0.45);
    const x = m.x + Math.cos(a) * m.rx * rr, y = m.y + Math.sin(a) * m.ry * rr;
    const side = ((x - m.x) * LIGHT[0] + (y - m.y) * LIGHT[1]) / r;
    const P = side > -0.15 ? lit : sh, px = V.X(x), py = V.Y(y), s = frp * (0.7 + rng() * 0.6), rot = rng() * 6.28;
    for (let j = 0; j < 5; j++) {
      const t = rot + j * 1.2566, qx = px + Math.cos(t) * s * 0.62, qy = py + Math.sin(t) * s * 0.62;
      P.moveTo(qx + s * 0.44, qy); P.arc(qx, qy, s * 0.44, 0, Math.PI * 2);
    }
    ctr.moveTo(px + s * 0.22, py); ctr.arc(px, py, s * 0.22, 0, Math.PI * 2);
  }
  g.fillStyle = '#fffefa'; g.fill(lit);
  g.fillStyle = '#d7cfec'; g.fill(sh);
  g.fillStyle = 'rgba(176,170,74,0.85)'; g.fill(ctr);
}

/* little sprays of flowers sitting on a mass's outline, so the silhouette reads as blossom, not cloud */
function edgeBlossoms(V, rng, outline, m, fr, count) {
  const g = V.g, k = V.k, f = fr * k;
  if (f < 0.9) return;
  const r = Math.max(m.rx, m.ry);
  const lit = new Path2D(), sh = new Path2D(), ctr = new Path2D();
  for (let i = 0; i < count; i++) {
    const q = outline[(rng() * outline.length) | 0];
    const dx = q[0] - m.x, dy = q[1] - m.y, dl = Math.hypot(dx, dy) || 1;
    const side = (dx * LIGHT[0] + dy * LIGHT[1]) / dl;
    if (side < -0.55 && rng() < 0.7) continue;                 // fewer on the shaded underside
    const cx = q[0] + dx / dl * fr * 0.6, cy = q[1] + dy / dl * fr * 0.6;
    const n = 3 + ((rng() * 4) | 0);
    for (let j = 0; j < n; j++) {
      const a = rng() * 6.283, d = Math.sqrt(rng()) * fr * 2.2;
      const px = V.X(cx + Math.cos(a) * d), py = V.Y(cy + Math.sin(a) * d), sz = f * (0.65 + rng() * 0.5), rot = rng() * 6.28;
      const P = side > -0.2 ? lit : sh;
      for (let t = 0; t < 5; t++) {
        const b = rot + t * 1.2566, qx = px + Math.cos(b) * sz * 0.58, qy = py + Math.sin(b) * sz * 0.58;
        P.moveTo(qx + sz * 0.42, qy); P.arc(qx, qy, sz * 0.42, 0, 6.283);
      }
      ctr.moveTo(px + sz * 0.2, py); ctr.arc(px, py, sz * 0.2, 0, 6.283);
    }
  }
  const d = Math.max(0.6, f * 0.22);
  g.save();
  g.translate(d * 0.7, d); g.fillStyle = 'rgba(120,100,180,0.45)'; g.fill(lit); g.fill(sh);
  g.restore();
  g.fillStyle = '#fffefa'; g.fill(lit);
  g.fillStyle = '#dcd4ef'; g.fill(sh);
  g.lineWidth = Math.max(0.4, f * 0.1); g.strokeStyle = 'rgba(110,90,140,0.55)'; g.stroke(lit); g.stroke(sh);
  g.fillStyle = 'rgba(188,176,78,0.95)'; g.fill(ctr);
}

/* tiny leaves peeking out at a mass's edge */
function leafTicks(V, rng, outline, count, size) {
  const g = V.g, k = V.k, L = size * k;
  if (L < 1.5) return;
  const a = new Path2D(), b = new Path2D();
  for (let i = 0; i < count; i++) {
    const p = outline[(rng() * outline.length) | 0];
    const px = V.X(p[0]), py = V.Y(p[1]), rot = rng() * 6.28, P = rng() < 0.5 ? a : b;
    const c = Math.cos(rot), s = Math.sin(rot);
    P.moveTo(px, py);
    P.quadraticCurveTo(px + (c * 0.5 - s * 0.3) * L, py + (s * 0.5 + c * 0.3) * L, px + c * L, py + s * L);
    P.quadraticCurveTo(px + (c * 0.5 + s * 0.3) * L, py + (s * 0.5 - c * 0.3) * L, px, py);
  }
  g.fillStyle = '#8cc85c'; g.fill(a);
  g.fillStyle = '#4f9a4a'; g.fill(b);
  g.lineWidth = Math.max(0.5, L * 0.08); g.strokeStyle = 'rgba(32,70,40,0.7)'; g.stroke(a); g.stroke(b);
}

/* A foliage or blossom mass built from many small clumps: shade-side clumps first, lit ones over them,
   each clump's lower edge drawn in pooled pigment; optional little flowers; a thin broken ink contour. */
function paintClumpMass(V, rng, m, pal, o = {}) {
  const g = V.g, k = V.k, L = LIGHT;
  const r = Math.max(m.rx, m.ry), rp = r * k;
  const bumps = o.bumps || Math.max(6, Math.min(16, Math.round(5 + rp / 11)));
  const outline = scallop(rng, m.x, m.y, m.rx, m.ry, { bumps, h: o.h ?? 0.2, flat: o.flat ?? 0.28 });
  const path = smoothPath(V, outline);
  g.save();
  g.fillStyle = pal.shade; g.fill(path);
  g.clip(path);
  const cr = r * (o.clump || 0.3);
  const n = Math.max(4, Math.min(40, Math.round((m.rx * m.ry) / (cr * cr) * 2.0), Math.round(rp * rp / 110)));
  const cl = [];
  for (let i = 0; i < n; i++) {
    const a = rng() * Math.PI * 2, rr = Math.sqrt(rng()) * 0.95;
    const x = m.x + Math.cos(a) * m.rx * rr, y = m.y + Math.sin(a) * m.ry * rr;
    cl.push({ x, y, proj: ((x - m.x) * L[0] + (y - m.y) * L[1]) / r + (rng() - 0.5) * 0.3, rr: cr * (0.7 + rng() * 0.55) });
  }
  cl.sort((a, b) => a.proj - b.proj);
  const edges = new Path2D();
  const fr = (o.flowers || 0) * k;
  const fLit = new Path2D(), fSh = new Path2D(), fCtr = new Path2D();
  // clumps are already sorted shade → light, so one path per tone keeps the same overlap with 4 fills, not 40
  const tones = [new Path2D(), new Path2D(), new Path2D(), new Path2D()], toneCol = [pal.shade, pal.mid, pal.base, pal.lit];
  let flowers = 0;
  const maxFlowers = o.maxFlowers || 90;
  for (const c of cl) {
    const t = (c.proj + (o.lift ?? 0.45)) / 1.25;
    const pts = scallop(rng, c.x, c.y, c.rr, c.rr * 0.86, { bumps: 5 + ((rng() * 3) | 0), h: 0.34, flat: 0.12, per: c.rr * k > 14 ? 7 : 5 });
    tones[t > 0.66 ? 3 : t > 0.36 ? 2 : t > 0.12 ? 1 : 0].addPath(smoothPath(V, pts));
    let on = false;
    for (let i = 0; i < pts.length; i++) {
      const q = pts[i], q2 = pts[(i + 1) % pts.length];
      const side = ((q[0] - c.x) * L[0] + (q[1] - c.y) * L[1]) / c.rr;
      if (i % 4 === 0) on = side < -0.15;
      if (on) { edges.moveTo(V.X(q[0]), V.Y(q[1])); edges.lineTo(V.X(q2[0]), V.Y(q2[1])); }
    }
    if (fr > 0.9 && flowers < maxFlowers) {
      const nf = Math.min(o.flowersPerClump || 4, 1 + ((c.rr * c.rr * k * k) / (fr * fr * 9) | 0));
      flowers += nf;
      for (let j = 0; j < nf; j++) {
        const a = rng() * 6.283, d = Math.sqrt(rng()) * c.rr * 0.85;
        const px = V.X(c.x + Math.cos(a) * d), py = V.Y(c.y + Math.sin(a) * d * 0.86), s = fr * (0.7 + rng() * 0.6), rot = rng() * 6.28;
        const P = t > 0.3 ? fLit : fSh;
        for (let q = 0; q < 5; q++) {
          const tt = rot + q * 1.2566, qx = px + Math.cos(tt) * s * 0.6, qy = py + Math.sin(tt) * s * 0.6;
          P.moveTo(qx + s * 0.42, qy); P.arc(qx, qy, s * 0.42, 0, Math.PI * 2);
        }
        fCtr.moveTo(px + s * 0.2, py); fCtr.arc(px, py, s * 0.2, 0, Math.PI * 2);
      }
    }
  }
  for (let i = 0; i < 4; i++) { g.fillStyle = toneCol[i]; g.fill(tones[i]); }
  g.lineCap = 'round'; g.strokeStyle = pal.pool; g.lineWidth = Math.max(0.7, rp * 0.014); g.stroke(edges);
  if (fr > 0.9) {
    const d = Math.max(0.6, fr * 0.22);
    g.translate(d * 0.7, d);                       // each flower casts a little lavender shadow
    g.fillStyle = 'rgba(146,128,200,0.38)'; g.fill(fLit);
    g.translate(-d * 0.7, -d);
    g.fillStyle = '#fffefa'; g.fill(fLit);
    g.fillStyle = '#d9d1ed'; g.fill(fSh);
    g.fillStyle = 'rgba(196,182,84,0.9)'; g.fill(fCtr);
  }
  const fx = V.X(m.x - L[0] * r * 0.95), fy = V.Y(m.y - L[1] * r * 0.95);
  const gr = g.createRadialGradient(fx, fy, 0, fx, fy, rp * 1.1);
  gr.addColorStop(0, `rgba(${pal.deep},${pal.deepA})`); gr.addColorStop(1, `rgba(${pal.deep},0)`);
  g.fillStyle = gr;
  const bx = V.X(m.x - m.rx * 1.35), by = V.Y(m.y + m.ry * 1.35), bw = m.rx * 2.7 * k, bh = m.ry * 2.7 * k;
  g.fillRect(bx, by, bw, bh);
  hatchMass(V, rng, m, pal.hatch, o.hatch ?? 0.7);
  if (o.stipple) {                       // ink stipple, thickest in the deepest shade
    const st = new Path2D(), n = Math.round(rp * rp / 55 * o.stipple), dr = Math.max(0.45, k * 0.0006);
    for (let i = 0; i < n; i++) {
      const a = rng() * 6.283, rr = Math.sqrt(rng()) * 0.95;
      const x = m.x + Math.cos(a) * m.rx * rr, y = m.y + Math.sin(a) * m.ry * rr;
      const side = ((x - m.x) * LIGHT[0] + (y - m.y) * LIGHT[1]) / r;
      if (side > -0.1 - rng() * 0.5) continue;
      st.moveTo(V.X(x) + dr, V.Y(y)); st.arc(V.X(x), V.Y(y), dr * (0.6 + rng() * 0.7), 0, 6.283);
    }
    g.fillStyle = pal.ink; g.globalAlpha = 0.55; g.fill(st); g.globalAlpha = 1;
  }
  g.restore();
  const w = Math.max(0.6, (o.ink ?? 1) * Math.min(1.6, 0.5 + rp * 0.008));
  inkOutline(V, outline, m.x, m.y, pal.ink, w, rng, { breaks: o.breaks ?? 0.2 });
  return outline;
}

/* a dense band of woodland: undergrowth, a back row of crowns, then a front row */
function paintForest(V, rng, x0, x1, yBase, hLo, hHi, pals, o = {}) {
  const g = V.g, k = V.k;
  const body = new Path2D();
  body.moveTo(V.X(x0), V.Y(yBase - 0.02));
  for (let x = x0; x <= x1 + 0.005; x += 0.005) {      // the undergrowth slopes down at both ends instead of stopping in a wall
    const e = smoothstep(x0, x0 + 0.07, x) * smoothstep(x1, x1 - 0.07, x);
    body.lineTo(V.X(x), V.Y(yBase - 0.02 + (0.02 + hLo * (0.45 + 0.15 * Math.sin(x * 37 + 1.3))) * Math.sqrt(e)));
  }
  body.lineTo(V.X(x1), V.Y(yBase - 0.02)); body.closePath();
  for (let x = x0 + 0.03 + rng() * 0.05; x < x1 - 0.02; x += (o.tallGap || 0.09) + rng() * 0.08) {
    paintRoundTree(V, rng, x, yBase - 0.005, hHi * (o.tall || 1.5) * (1 + rng() * 0.33), rng() < 0.5 ? pals[0] : pals[1], { masses: 4, hatch: 0.7, ink: o.ink ?? 0.9 });
  }
  g.fillStyle = o.under || '#3a6a48'; g.fill(body);
  const rows = [[hHi, pals[0], 0.75], [hLo, pals[1], 1]];
  for (const [h, pal, sc] of rows) {
    const items = [];
    for (let x = x0 + rng() * 0.02; x < x1; x += h * (0.42 + rng() * 0.22)) items.push(x);
    for (const x of items) {
      const hh = h * (0.75 + rng() * 0.4), R = hh * 0.36 * sc + h * 0.06;
      paintClumpMass(V, rng, { x: x + (rng() - 0.5) * 0.01, y: yBase + hh - R * 0.9, rx: R, ry: R * (0.85 + rng() * 0.15) }, pal, { hatch: 0.6, clump: 0.32, ink: o.ink ?? 0.9 });
    }
  }
}

/* a round tree: short trunk + stacked masses, top ones first so lower ones overlap them */
function paintRoundTree(V, rng, x, yb, h, pal, o = {}) {
  const g = V.g, k = V.k;
  const tw = h * 0.055, lean = (rng() - 0.5) * h * 0.08;
  if (o.trunk !== false) {
    const t = polyPath(V, [[x - tw, yb], [x - tw * 0.55 + lean, yb + h * 0.55], [x + tw * 0.55 + lean, yb + h * 0.55], [x + tw, yb]], true);
    g.fillStyle = o.trunkCol || '#6a4a3a'; g.fill(t);
    g.lineWidth = Math.max(0.6, h * k * 0.012); g.strokeStyle = pal.ink; g.stroke(t);
  }
  const cy = yb + h * 0.6, R = h * 0.34;
  const ms = [{ x: x + lean, y: cy + R * 0.25, rx: R * 0.78, ry: R * 0.7 }];
  const n = o.masses || 4;
  for (let i = 0; i < n; i++) {
    const a = Math.PI * (0.1 + 0.8 * (i + rng() * 0.6) / n);
    ms.push({ x: x + lean + Math.cos(a) * R * 0.62 * (rng() < 0.5 ? 1 : -1), y: cy + Math.sin(a) * R * 0.15 - R * 0.18, rx: R * (0.5 + rng() * 0.2), ry: R * (0.44 + rng() * 0.16) });
  }
  ms.sort((a, b) => b.y - a.y);
  for (const m of ms) paintClumpMass(V, rng, m, pal, o);
}

/* a soft-edged watercolor hill with an inked ridge */
function paintHill(V, rng, topFn, x0, x1, yBot, cols, o = {}) {
  const g = V.g, k = V.k, step = 3 / k;
  const top = [];
  for (let x = x0; x <= x1 + step; x += step) top.push([x, topFn(x)]);
  const path = new Path2D();
  path.moveTo(V.X(x0), V.Y(yBot));
  for (const p of top) path.lineTo(V.X(p[0]), V.Y(p[1]));
  path.lineTo(V.X(x1), V.Y(yBot)); path.closePath();
  let yMax = -1; for (const p of top) yMax = Math.max(yMax, p[1]);
  const gr = g.createLinearGradient(0, V.Y(yMax), 0, V.Y(yBot));
  gr.addColorStop(0, cols[0]); gr.addColorStop(1, cols[1]);
  g.save();
  g.fillStyle = gr; g.fill(path);
  g.clip(path);
  for (let i = 0; i < (o.blobs ?? 14); i++) {       // variegated wash
    const bx = x0 + rng() * (x1 - x0), by = yBot + rng() * (yMax - yBot), br = (0.03 + rng() * 0.08) * k;
    const rg = g.createRadialGradient(V.X(bx), V.Y(by), 0, V.X(bx), V.Y(by), br);
    const c = rng() < 0.5 ? cols[2] : cols[3];
    rg.addColorStop(0, c); rg.addColorStop(1, c.replace(/[\d.]+\)$/, '0)'));
    g.fillStyle = rg; g.fillRect(V.X(bx) - br, V.Y(by) - br, br * 2, br * 2);
  }
  if (o.strokes) {                                   // dry-brush strokes following the slope
    const p = new Path2D();
    for (let i = 0; i < o.strokes; i++) {
      const x = x0 + rng() * (x1 - x0), yt = topFn(x), y = yt - rng() * (yt - yBot) * 0.9;
      const len = (0.006 + rng() * 0.018) * k, px = V.X(x), py = V.Y(y);
      const slope = Math.max(-1.2, Math.min(1.2, (topFn(x + 0.01) - yt) / 0.01));
      p.moveTo(px, py); p.lineTo(px + len, py - slope * len);
    }
    g.strokeStyle = o.strokeCol; g.lineWidth = Math.max(0.6, k * 0.0009); g.stroke(p);
  }
  g.restore();
  // inked ridge, broken in places
  const ink = new Path2D();
  let gap = 0;
  for (let i = 0; i < top.length - 1; i++) {
    if (gap > 0) { gap--; continue; }
    if (rng() < 0.03) { gap = 2 + ((rng() * 6) | 0); continue; }
    ink.moveTo(V.X(top[i][0]), V.Y(top[i][1])); ink.lineTo(V.X(top[i + 1][0]), V.Y(top[i + 1][1]));
  }
  g.lineCap = 'round'; g.strokeStyle = o.ink; g.lineWidth = o.inkW || Math.max(0.8, k * 0.0012); g.stroke(ink);
}

/* ------------------------------ the stone viaduct ------------------------------ */
function viaductGeom(v) {
  const pitch = (v.x1 - v.x0) / v.n;
  const pier = pitch * 0.22, abut = pier * 1.3;
  const open = ((v.x1 - v.x0) - 2 * abut - (v.n - 1) * pier) / v.n, r = open / 2;
  const s = v.trainH / 0.032;
  const corn = 0.011 * s, crown = v.rail - corn - 0.013 * s, spring = crown - r;
  const arches = [];
  for (let i = 0; i < v.n; i++) { const a = v.x0 + abut + i * (open + pier); arches.push({ a, b: a + open, cx: a + r }); }
  return { pier, open, r, corn, crown, spring, arches, s };
}
function archPath(V, arc, spring, r, yLow, dx = 0, dy = 0) {
  const p = new Path2D();
  p.moveTo(V.X(arc.a + dx), V.Y(yLow));
  p.lineTo(V.X(arc.a + dx), V.Y(spring + dy));
  p.arc(V.X(arc.cx + dx), V.Y(spring + dy), r * V.k, Math.PI, 0, false);
  p.lineTo(V.X(arc.b + dx), V.Y(yLow));
  p.closePath();
  return p;
}
function paintViaduct(V, rng, v) {
  const g = V.g, k = V.k, G = viaductGeom(v), { r, corn, crown, spring, arches, s } = G;
  const yLow = v.base - 0.02;
  const body = new Path2D();
  body.rect(V.X(v.x0), V.Y(v.rail), (v.x1 - v.x0) * k, (v.rail - yLow) * k);
  for (const a of arches) body.addPath(archPath(V, a, spring, r, yLow));
  g.save();
  g.fillStyle = '#d9d0c1'; g.fill(body, 'evenodd');
  g.clip(body, 'evenodd');
  // light falls from the upper left; the lower piers sit in the trees' shade
  const sh = g.createLinearGradient(0, V.Y(crown), 0, V.Y(v.base));
  sh.addColorStop(0, 'rgba(120,108,150,0)'); sh.addColorStop(1, 'rgba(110,98,150,0.42)');
  g.fillStyle = sh; g.fillRect(V.X(v.x0), V.Y(crown), (v.x1 - v.x0) * k, (crown - yLow) * k);
  // coursed stone: per-stone tone, then mortar joints
  const ch = 0.0062 * s, joints = new Path2D(), light = new Path2D(), dark = new Path2D();
  let row = 0;
  for (let y = yLow; y < v.rail - corn; y += ch, row++) {
    joints.moveTo(V.X(v.x0), V.Y(y)); joints.lineTo(V.X(v.x1), V.Y(y));
    let x = v.x0 + (row % 2 ? ch * 0.9 : 0) - rng() * ch;
    while (x < v.x1) {
      const w = ch * (1.4 + rng() * 1.6);
      joints.moveTo(V.X(x), V.Y(y)); joints.lineTo(V.X(x), V.Y(y + ch));
      const q = rng();
      if (q < 0.22) light.rect(V.X(x), V.Y(y + ch), w * k, ch * k);
      else if (q < 0.36) dark.rect(V.X(x), V.Y(y + ch), w * k, ch * k);
      x += w;
    }
  }
  g.fillStyle = 'rgba(255,249,236,0.32)'; g.fill(light);
  g.fillStyle = 'rgba(122,108,128,0.16)'; g.fill(dark);
  g.strokeStyle = 'rgba(112,98,112,0.5)'; g.lineWidth = Math.max(0.6, k * 0.0008); g.stroke(joints);
  // rain streaks under the cornice
  const streak = new Path2D();
  for (let i = 0; i < (v.x1 - v.x0) * 70; i++) {
    const x = v.x0 + rng() * (v.x1 - v.x0), l = (0.01 + rng() * 0.04) * s;
    streak.rect(V.X(x), V.Y(v.rail - corn), Math.max(1, k * 0.0016), l * k);
  }
  g.fillStyle = 'rgba(96,86,104,0.12)'; g.fill(streak);
  // voussoirs (arch rings) and keystones
  const vw = r * 0.24, ring = new Path2D(), rays = new Path2D(), keys = new Path2D();
  for (const a of arches) {
    const cx = V.X(a.cx), cy = V.Y(spring);
    ring.moveTo(cx - (r + vw) * k, cy); ring.arc(cx, cy, (r + vw) * k, Math.PI, 0, false);
    ring.lineTo(cx + r * k, cy); ring.arc(cx, cy, r * k, 0, Math.PI, true); ring.closePath();
    const m = Math.max(7, Math.round(Math.PI * r / (ch * 0.95)));
    for (let j = 1; j < m; j++) {
      const t = Math.PI + j / m * Math.PI, c = Math.cos(t), sn = Math.sin(t);
      rays.moveTo(cx + c * r * k, cy + sn * r * k); rays.lineTo(cx + c * (r + vw) * k, cy + sn * (r + vw) * k);
    }
    const kw = 0.11;
    keys.moveTo(cx + Math.cos(-Math.PI / 2 - kw) * r * k, cy + Math.sin(-Math.PI / 2 - kw) * r * k);
    keys.lineTo(cx + Math.cos(-Math.PI / 2 - kw * 1.25) * (r + vw * 1.25) * k, cy + Math.sin(-Math.PI / 2 - kw * 1.25) * (r + vw * 1.25) * k);
    keys.lineTo(cx + Math.cos(-Math.PI / 2 + kw * 1.25) * (r + vw * 1.25) * k, cy + Math.sin(-Math.PI / 2 + kw * 1.25) * (r + vw * 1.25) * k);
    keys.lineTo(cx + Math.cos(-Math.PI / 2 + kw) * r * k, cy + Math.sin(-Math.PI / 2 + kw) * r * k);
    keys.closePath();
  }
  g.fillStyle = '#e4dccd'; g.fill(ring);
  g.strokeStyle = 'rgba(100,88,104,0.6)'; g.lineWidth = Math.max(0.6, k * 0.0008); g.stroke(rays);
  g.fillStyle = '#ece5d6'; g.fill(keys);
  // cornice band + the shadow it casts
  g.fillStyle = '#e8e0d1'; g.fillRect(V.X(v.x0), V.Y(v.rail), (v.x1 - v.x0) * k, corn * k);
  g.fillStyle = 'rgba(104,94,160,0.5)'; g.fillRect(V.X(v.x0), V.Y(v.rail - corn), (v.x1 - v.x0) * k, corn * 0.4 * k);
  g.restore();
  // inside each opening: the arch's underside and the far jamb, in shadow
  for (const a of arches) {
    const open = archPath(V, a, spring, r, yLow);
    g.save();
    g.clip(open);
    const band = new Path2D();
    band.rect(V.X(a.a - r), V.Y(crown + r), (2 * r + 2 * r) * k, (crown - yLow + 2 * r) * k);
    band.addPath(archPath(V, a, spring, r, yLow - 0.05, -r * 0.16, -r * 0.24));
    const sg = g.createLinearGradient(0, V.Y(crown), 0, V.Y(v.base));
    sg.addColorStop(0, '#6c64a6'); sg.addColorStop(1, '#8e87c0');
    g.fillStyle = sg; g.fill(band, 'evenodd');
    g.restore();
  }
  // ink
  const ink = new Path2D(), thinInk = new Path2D();
  ink.moveTo(V.X(v.x0), V.Y(v.rail)); ink.lineTo(V.X(v.x1), V.Y(v.rail));
  thinInk.moveTo(V.X(v.x0), V.Y(v.rail - corn)); thinInk.lineTo(V.X(v.x1), V.Y(v.rail - corn));
  for (const a of arches) {
    ink.addPath(archPath(V, a, spring, r, yLow));
    const cx = V.X(a.cx), cy = V.Y(spring);
    const t0 = Math.PI + 0.15 + rng() * 0.3, t1 = 2 * Math.PI - 0.15 - rng() * 0.3;
    thinInk.moveTo(cx + Math.cos(t0) * (r + vw) * k, cy + Math.sin(t0) * (r + vw) * k);
    thinInk.arc(cx, cy, (r + vw) * k, t0, t1, false);
  }
  g.lineJoin = 'round'; g.lineCap = 'round';
  g.strokeStyle = '#3b3346'; g.lineWidth = Math.max(0.9, k * 0.0014); g.stroke(ink);
  g.lineWidth = Math.max(0.6, k * 0.0008); g.strokeStyle = 'rgba(59,51,70,0.75)'; g.stroke(thinInk);
  return G;
}
function paintParapet(V, rng, v) {
  const g = V.g, k = V.k, s = v.trainH / 0.032;
  const y0 = v.rail - 0.0015, y1 = v.rail + v.trainH * 0.26;
  const x0 = v.x0 - 0.01, x1 = v.x1 + 0.01;
  g.fillStyle = '#d6cdbd'; g.fillRect(V.X(x0), V.Y(y1), (x1 - x0) * k, (y1 - y0) * k);
  g.fillStyle = '#ebe4d6'; g.fillRect(V.X(x0), V.Y(y1), (x1 - x0) * k, (y1 - y0) * 0.3 * k);        // coping catches the light
  const j = new Path2D();
  for (let x = x0 + rng() * 0.01; x < x1; x += 0.0105 * s * (0.8 + rng() * 0.4)) { j.moveTo(V.X(x), V.Y(y1 - (y1 - y0) * 0.3)); j.lineTo(V.X(x), V.Y(y0)); }
  g.strokeStyle = 'rgba(112,98,112,0.55)'; g.lineWidth = Math.max(0.6, k * 0.0008); g.stroke(j);
  g.fillStyle = 'rgba(104,94,160,0.4)'; g.fillRect(V.X(x0), V.Y(y0 + (y1 - y0) * 0.22), (x1 - x0) * k, (y1 - y0) * 0.22 * k);
  const ink = new Path2D();
  ink.moveTo(V.X(x0), V.Y(y1)); ink.lineTo(V.X(x1), V.Y(y1));
  ink.moveTo(V.X(x0), V.Y(y0)); ink.lineTo(V.X(x1), V.Y(y0));
  g.strokeStyle = '#3b3346'; g.lineWidth = Math.max(0.8, k * 0.0012); g.stroke(ink);
}

/* ------------------------------ backdrop: valley, viaduct, trees ------------------------------ */
function backdropFrame(L) {
  const A = L.A, v = L.via, land = L.landscape;
  const x0 = -0.08, x1 = A + 0.08, yb = 0.02;
  const yTop = Math.min(1, v.rail + v.trainH * 2.6 + 0.04);
  const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const mid = land
    ? (x) => 0.088 + 0.01 * Math.sin(x * 5.2 + 1.7) + 0.006 * Math.sin(x * 13 + 0.3) + 0.03 * sm(A * 0.62, A * 0.9, x)
    : (x) => 0.12 + 0.02 * Math.sin(x * 11 + 1.7) + 0.02 * sm(A * 0.5, A, x);
  const vx0 = land ? v.x0 - 0.03 : x0, vx1 = land ? v.x1 + 0.03 : x1;
  return { A, v, land, x0, x1, yb, yTop, sm, mid, vx0, vx1 };
}
/* behind the train: far hills, the valley slope, distant woods, the viaduct */
function buildBackdropBack(L, k) {
  const { A, v, land, x0, x1, yb, yTop, sm, mid, vx0, vx1 } = backdropFrame(L), rng = mulberry32(57);
  const B = makeView(x0, yb, x1, yTop, k);
  const far = land
    ? (x) => 0.112 + 0.016 * Math.sin(x * 3.3 + 0.6) + 0.009 * Math.sin(x * 8.1 + 2.2) + 0.075 * sm(A * 0.5, A * 0.95, x) - 0.012 * (1 - sm(0, A * 0.3, x))
    : (x) => 0.17 + 0.03 * Math.sin(x * 9 + 0.6) + 0.012 * Math.sin(x * 21 + 2.2) + 0.06 * sm(A * 0.4, A, x);
  paintHill(B, rng, far, x0, x1, yb, ['#b2cdd0', '#9fc0bb', 'rgba(150,180,200,0.35)', 'rgba(170,200,170,0.3)'], { ink: 'rgba(84,112,124,0.6)', blobs: 10 });
  paintHill(B, rng, mid, x0, x1, yb, ['#a9cf6a', '#7fb158', 'rgba(200,225,120,0.45)', 'rgba(70,130,90,0.3)'],
    { ink: '#3c5f33', blobs: 18, strokes: Math.round((x1 - x0) * 260), strokeCol: 'rgba(58,100,52,0.5)' });
  const farBase = land ? 0.085 : 0.12;
  for (let x = vx0; x < vx1; x += 0.03 + rng() * 0.018) {
    const h = (land ? 0.085 : 0.11) + rng() * 0.05;
    paintRoundTree(B, rng, x, farBase, h, PAL.greenFar, { masses: 3, hatch: 0.4, ink: 0.7, trunk: false });
  }
  if (land) {           // a few bushes out on the slopes beyond each end
    for (const [x, r] of [[v.x0 - 0.2, 0.016], [v.x0 - 0.15, 0.022], [v.x1 + 0.14, 0.024], [v.x1 + 0.2, 0.018]]) {
      if (x < x0 || x > x1) continue;
      paintClumpMass(B, rng, { x, y: mid(x) + r * 0.25, rx: r * 1.3, ry: r }, PAL.greenFar, { hatch: 0.3, flat: 0.45, ink: 0.7 });
    }
  }
  paintViaduct(B, rng, v);
  grainOver(B, 0.6);
  return { canvas: B.c, rect: B.rect };
}
/* in front of the train: woodland around the piers, the trees that hide the line at each end, the parapet */
function buildBackdropFront(L, k) {
  const { v, land, x0, x1, yb, yTop, vx0, vx1 } = backdropFrame(L), rng = mulberry32(58);
  const F = makeView(x0, yb, x1, yTop, k);
  paintForest(F, rng, vx0 - 0.02, vx1 + 0.02, land ? 0.065 : 0.07, land ? 0.07 : 0.075, land ? 0.1 : 0.095, [PAL.greenWarm, PAL.green],
    land ? {} : { tall: 1.35, tallGap: 0.16 });
  paintParapet(F, rng, v);
  if (v.ends) {
    // a big tree at each end: its crown sits on the deck, so the train slips in behind the leaves
    for (const [cx, dir] of [[v.x0, -1], [v.x1, 1]]) {
      const ty = v.rail + 0.004, R = 0.066;
      const trunk = polyPath(F, [[cx - 0.011, 0.075], [cx - 0.006, ty - R * 0.6], [cx + 0.006, ty - R * 0.6], [cx + 0.011, 0.075]], true);
      F.g.fillStyle = '#5c4234'; F.g.fill(trunk);
      F.g.lineWidth = Math.max(0.8, F.k * 0.0012); F.g.strokeStyle = '#2a201c'; F.g.stroke(trunk);
      const crowns = [
        [dir * 0.012, ty + R * 0.72, R * 0.62, R * 0.55], [-dir * 0.05, ty + R * 0.25, R * 0.55, R * 0.5],
        [0, ty, R * 1.05, R * 0.82], [dir * 0.055, ty - R * 0.35, R * 0.6, R * 0.52], [-dir * 0.04, ty - R * 0.55, R * 0.55, R * 0.48],
        [dir * 0.01, ty - R * 1.15, R * 0.62, R * 0.5], [-dir * 0.05, ty - R * 1.35, R * 0.5, R * 0.45],
      ];
      for (const [dx, y, rx, ry] of crowns) {
        paintClumpMass(F, rng, { x: cx + dx, y, rx, ry }, rng() < 0.6 ? PAL.green : PAL.greenWarm, { hatch: 0.8, clump: 0.27 });
      }
    }
  }
  grainOver(F, 0.6);
  return { canvas: F.c, rect: F.rect };
}

/* ------------------------------ the meadow (foreground ground) ------------------------------ */
function buildMeadow(L, k) {
  const G = L.ground, A = L.A, rng = mulberry32(31);
  const x0 = -0.06, x1 = A + 0.06, y0 = -0.03, yTop = Math.max(G[0], G[1]) + 0.04;
  const V = makeView(x0, y0, x1, yTop, k), g = V.g;
  const gh = (x) => groundHeight(G, x);
  const step = 2 / V.k, span = x1 - x0, dens = Math.min(1, k / 1100);
  const body = new Path2D();
  body.moveTo(V.X(x0), V.Y(y0));
  for (let x = x0; x <= x1 + step; x += step) body.lineTo(V.X(x), V.Y(gh(x)));
  body.lineTo(V.X(x1), V.Y(y0)); body.closePath();
  const yHi = Math.max(G[0], G[1]);
  const gr = g.createLinearGradient(0, V.Y(yHi), 0, V.Y(y0));
  gr.addColorStop(0, '#cde27a'); gr.addColorStop(0.28, '#a3cc58'); gr.addColorStop(0.7, '#6aa748'); gr.addColorStop(1, '#4b863d');
  g.save();
  g.fillStyle = gr; g.fill(body);
  g.clip(body);
  const W = span * k, H = (yTop - y0) * k;
  const blob = (bx, by, br, c, sx = 1) => {
    const rg = g.createRadialGradient(0, 0, 0, 0, 0, br);
    rg.addColorStop(0, c); rg.addColorStop(1, c.replace(/[\d.]+\)$/, '0)'));
    g.save(); g.translate(V.X(bx), V.Y(by)); g.scale(sx, 1);
    g.fillStyle = rg; g.fillRect(-br, -br, br * 2, br * 2);
    g.restore();
  };
  for (let i = 0; i < 30; i++) {          // variegated wash
    const c = ['rgba(214,232,120,0.3)', 'rgba(60,120,80,0.22)', 'rgba(120,170,70,0.25)', 'rgba(90,110,170,0.12)'][(rng() * 4) | 0];
    blob(x0 + rng() * span, y0 + rng() * (yHi - y0), (0.04 + rng() * 0.12) * k, c);
  }
  for (let i = 0; i < span * 14; i++) {    // sunlit dapples, stretched along the ground
    blob(x0 + rng() * span, y0 + rng() * (yHi - y0) * 0.9, (0.012 + rng() * 0.03) * k, 'rgba(236,246,150,0.32)', 2.6);
  }
  // the tree's cool shadow on the grass, dappled at the edge
  if (L.shade) {
    const [sx, srx] = L.shade;
    const sy = gh(sx) - 0.016;
    const pts = scallop(rng, sx, sy, srx, 0.022, { bumps: 14, h: 0.35 });
    g.fillStyle = 'rgba(70,92,150,0.3)'; g.fill(smoothPath(V, pts));
    const pts2 = scallop(rng, sx + srx * 0.1, sy - 0.004, srx * 0.6, 0.012, { bumps: 9, h: 0.3 });
    g.fillStyle = 'rgba(70,92,150,0.22)'; g.fill(smoothPath(V, pts2));
  }
  // grass: fine strokes leaning with the wind, lighter near the horizon, ink in the foreground
  const cols = ['#d6ea8a', '#b3d465', '#8cc055', '#5f9a44', '#3c7036', '#26492a'];
  const paths = cols.map(() => new Path2D());
  const nStrokes = Math.round(span * 4400 * dens);
  for (let i = 0; i < nStrokes; i++) {
    const x = x0 + rng() * span, top = gh(x);
    const t = Math.pow(rng(), 0.8);
    const y = top - 0.002 - t * (top - y0);
    const len = (0.0026 + t * 0.0085) * (0.6 + rng() * 0.8) * k;
    const lean = 0.35 + (rng() - 0.5) * 0.55;
    let ci = Math.min(4, Math.floor(t * 4.2 + rng() * 1.3));
    if (t > 0.5 && rng() < 0.1) ci = 5;
    const p = paths[ci], px = V.X(x), py = V.Y(y);
    p.moveTo(px, py); p.quadraticCurveTo(px + lean * len * 0.3, py - len * 0.6, px + lean * len, py - len);
  }
  g.lineCap = 'round';
  paths.forEach((p, i) => { g.strokeStyle = cols[i]; g.lineWidth = Math.max(0.6, k * (i === 5 ? 0.0008 : 0.0011)); g.stroke(p); });
  // clover: little trefoils tucked between the blades
  const clover = new Path2D(), cloverHi = new Path2D();
  for (let i = 0; i < span * 110 * dens; i++) {
    const x = x0 + rng() * span, t = Math.pow(rng(), 0.7), y = gh(x) - 0.006 - t * (gh(x) - y0) * 0.9;
    const r = (0.0009 + t * 0.0012) * k, px = V.X(x), py = V.Y(y), rot = rng() * 6.28;
    for (let j = 0; j < 3; j++) {
      const a = rot + j * 2.094, qx = px + Math.cos(a) * r, qy = py + Math.sin(a) * r * 0.7;
      clover.moveTo(qx + r, qy); clover.arc(qx, qy, r, 0, 6.283);
      cloverHi.moveTo(qx + r * 0.35, qy - r * 0.2); cloverHi.arc(qx, qy - r * 0.2, r * 0.35, 0, 6.283);
    }
  }
  g.fillStyle = '#4f8f43'; g.fill(clover);
  g.fillStyle = 'rgba(190,226,130,0.7)'; g.fill(cloverHi);
  // hatching in the low foreground
  const hp = new Path2D();
  for (let i = 0; i < span * 150; i++) {
    const x = x0 + rng() * span, y = y0 + rng() * (gh(x) - y0) * 0.55;
    const px = V.X(x), py = V.Y(y), gap = k * 0.002;
    for (let j = 0; j < 4; j++) { hp.moveTo(px + j * gap, py); hp.lineTo(px + j * gap + gap * 1.2, py - gap * 2.6); }
  }
  g.strokeStyle = 'rgba(34,74,40,0.32)'; g.lineWidth = Math.max(0.5, k * 0.0007); g.stroke(hp);
  // ink stipple
  const dots = new Path2D();
  for (let i = 0; i < span * 420 * dens; i++) {
    const x = x0 + rng() * span, y = y0 + rng() * (gh(x) - y0), r = (0.3 + rng() * 0.45) * Math.max(1, k / 1000);
    dots.moveTo(V.X(x) + r, V.Y(y)); dots.arc(V.X(x), V.Y(y), r, 0, 6.283);
  }
  g.fillStyle = 'rgba(30,64,36,0.45)'; g.fill(dots);
  // flowers, small and many: daisies with real petals, buttercups, violets
  const daisy = new Path2D(), daisyEdge = new Path2D(), yellow = new Path2D(), violet = new Path2D(), eye = new Path2D();
  for (let i = 0; i < span * 380 * dens; i++) {
    const x = x0 + rng() * span, t = Math.pow(rng(), 0.6), y = gh(x) - 0.005 - t * (gh(x) - y0) * 0.95;
    const s = (0.0009 + t * 0.0021) * k, px = V.X(x), py = V.Y(y), q = rng();
    if (q < 0.5) {
      const n = 7 + ((rng() * 3) | 0), rot = rng() * 6.28;
      for (let j = 0; j < n; j++) {
        const a = rot + j * 6.283 / n, ex = px + Math.cos(a) * s * 0.75, ey = py + Math.sin(a) * s * 0.45;
        daisy.moveTo(ex + s * 0.42, ey); daisy.ellipse(ex, ey, s * 0.42, s * 0.18, a, 0, 6.283);
      }
      if (s > 3) { daisyEdge.moveTo(px + s * 1.1, py); daisyEdge.ellipse(px, py, s * 1.1, s * 0.62, 0, 0, 6.283); }
      eye.moveTo(px + s * 0.26, py); eye.arc(px, py, s * 0.26, 0, 6.283);
    } else if (q < 0.8) {
      for (let j = 0; j < 5; j++) { const a = j * 1.2566 + rng() * 0.3, ex = px + Math.cos(a) * s * 0.45, ey = py + Math.sin(a) * s * 0.3; yellow.moveTo(ex + s * 0.36, ey); yellow.arc(ex, ey, s * 0.36, 0, 6.283); }
    } else {
      for (let j = 0; j < 5; j++) { const a = j * 1.2566, ex = px + Math.cos(a) * s * 0.4, ey = py + Math.sin(a) * s * 0.28; violet.moveTo(ex + s * 0.3, ey); violet.arc(ex, ey, s * 0.3, 0, 6.283); }
    }
  }
  g.fillStyle = 'rgba(70,110,60,0.25)'; g.fill(daisyEdge);
  g.fillStyle = '#fbfaf2'; g.fill(daisy);
  g.fillStyle = '#f0cf4a'; g.fill(yellow); g.fill(eye);
  g.fillStyle = '#b9a2e3'; g.fill(violet);
  // dandelion clocks: a thin stem and a ball of seed threads
  const stems = new Path2D(), threads = new Path2D(), heads = new Path2D();
  for (let i = 0; i < span * 14; i++) {
    const x = x0 + rng() * span, t = 0.45 + rng() * 0.55, base = gh(x) - 0.004 - t * (gh(x) - y0) * 0.9;
    const h = (0.009 + rng() * 0.012) * k, r = (0.0028 + rng() * 0.0016) * k, px = V.X(x), py = V.Y(base), lean = (rng() - 0.5) * h * 0.25;
    const hx = px + lean, hy = py - h;
    stems.moveTo(px, py); stems.quadraticCurveTo(px + lean * 0.2, py - h * 0.5, hx, hy);
    heads.moveTo(hx + r * 0.85, hy); heads.arc(hx, hy, r * 0.85, 0, 6.283);
    for (let j = 0; j < 16; j++) { const a = j * 0.3927 + rng() * 0.2; threads.moveTo(hx, hy); threads.lineTo(hx + Math.cos(a) * r, hy + Math.sin(a) * r); }
  }
  g.strokeStyle = 'rgba(60,96,52,0.9)'; g.lineWidth = Math.max(0.6, k * 0.0006); g.stroke(stems);
  g.fillStyle = 'rgba(255,255,250,0.35)'; g.fill(heads);
  g.strokeStyle = 'rgba(255,255,252,0.9)'; g.lineWidth = Math.max(0.4, k * 0.00035); g.stroke(threads);
  // a few tall seed-head stalks in the very front
  const stalks = new Path2D(), seeds = new Path2D();
  for (let i = 0; i < span * 22; i++) {
    const x = x0 + rng() * span, base = y0 + rng() * 0.02, px = V.X(x), py = V.Y(base);
    const h = (0.018 + rng() * 0.02) * k, bend = (0.35 + rng() * 0.3) * h * 0.4;
    const tx = px + bend, ty = py - h;
    stalks.moveTo(px, py); stalks.quadraticCurveTo(px + bend * 0.2, py - h * 0.6, tx, ty);
    for (let j = 0; j < 6; j++) {
      const u = 0.55 + j * 0.08, sx = px + bend * u * u, sy = py - h * u, side = j % 2 ? 1 : -1;
      seeds.moveTo(sx + side * h * 0.05 + h * 0.03, sy); seeds.ellipse(sx + side * h * 0.05, sy, h * 0.03, h * 0.012, side * 0.6, 0, 6.283);
    }
  }
  g.strokeStyle = 'rgba(120,138,62,0.9)'; g.lineWidth = Math.max(0.6, k * 0.0006); g.stroke(stalks);
  g.fillStyle = '#c9c27a'; g.fill(seeds);
  // fallen petals near the tree
  if (L.shade) {
    const pp = new Path2D();
    for (let i = 0; i < 110; i++) {
      const x = L.shade[0] + (rng() - 0.5) * L.shade[1] * 2.4, y = gh(x) - 0.002 - rng() * 0.04;
      const px = V.X(x), py = V.Y(y), s = (0.0011 + rng() * 0.001) * k;
      pp.moveTo(px + s, py); pp.ellipse(px, py, s, s * 0.55, rng() * 3, 0, 6.283);
    }
    g.fillStyle = '#fbf8ff'; g.fill(pp);
  }
  g.restore();
  // the inked horizon line, with fine tufts standing proud of it
  const ink = new Path2D();
  let gap = 0;
  for (let x = x0; x < x1; x += step * 2) {
    if (gap > 0) { gap--; continue; }
    if (rng() < 0.02) { gap = 3 + ((rng() * 8) | 0); continue; }
    ink.moveTo(V.X(x), V.Y(gh(x))); ink.lineTo(V.X(x + step * 2), V.Y(gh(x + step * 2)));
  }
  g.lineCap = 'round'; g.strokeStyle = '#335a2f'; g.lineWidth = Math.max(0.8, k * 0.001); g.stroke(ink);
  const bladeCols = ['#c4e27e', '#98c85a', '#6aa64a', '#3f7a3a', '#2a522a'];
  const blades = bladeCols.map(() => new Path2D());
  for (let x = x0; x < x1; x += 0.0014 + rng() * 0.0026) {
    const n = 1 + ((rng() * 3) | 0), tall = rng() < 0.07 ? 1.7 : 1;
    for (let j = 0; j < n; j++) {
      const bx = x + (rng() - 0.5) * 0.002, by = gh(bx) - 0.0015;
      const h = (0.003 + rng() * 0.0075) * tall, lean = (0.5 + (rng() - 0.5) * 0.9) * h, w = 0.0005 + rng() * 0.0006;
      const P = blades[(rng() * 5) | 0];
      P.moveTo(V.X(bx - w), V.Y(by));
      P.quadraticCurveTo(V.X(bx + lean * 0.3), V.Y(by + h * 0.6), V.X(bx + lean), V.Y(by + h));
      P.quadraticCurveTo(V.X(bx + lean * 0.25 + w * 0.4), V.Y(by + h * 0.5), V.X(bx + w), V.Y(by));
      P.closePath();
    }
  }
  blades.forEach((p, i) => { g.fillStyle = bladeCols[i]; g.fill(p); });
  g.strokeStyle = 'rgba(38,74,36,0.7)'; g.lineWidth = Math.max(0.4, k * 0.0005); g.stroke(blades[4]); g.stroke(blades[3]);
  grainOver(V, 0.75);
  return { canvas: V.c, rect: V.rect };
}

/* ------------------------------ the train ------------------------------ */
// An original little steam train: green and brass engine, chocolate-and-cream coaches.
// Train units: rail at y = 0, chimney top at y = 1, the front buffer at x = 0; it runs to the left.
const TRAIN_LEN = 7.46;
function buildTrain(k, H) {
  const u = H * k;
  const padL = 1.6, padR = 0.3, padT = 0.4, padB = 0.12;
  const w = Math.ceil((TRAIN_LEN + padL + padR) * u), h = Math.ceil((1 + padT + padB) * u);
  const mk = () => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); g.setTransform(u, 0, 0, -u, padL * u, h - padB * u); return [c, g]; };
  const [c, g] = mk(), [e, eg] = mk();
  const px = (v) => v / u;
  const INK = '#1d1a26';
  const shape = (pathFn, fill, lw = 1) => { const p = new Path2D(); pathFn(p); g.fillStyle = fill; g.fill(p); g.lineWidth = px(lw); g.strokeStyle = INK; g.lineJoin = 'round'; g.stroke(p); return p; };
  const rect = (x, y, ww, hh) => (p) => p.rect(x, y, ww, hh);
  const rrect = (x, y, ww, hh, r) => (p) => { p.moveTo(x + r, y); p.lineTo(x + ww - r, y); p.quadraticCurveTo(x + ww, y, x + ww, y + r); p.lineTo(x + ww, y + hh - r); p.quadraticCurveTo(x + ww, y + hh, x + ww - r, y + hh); p.lineTo(x + r, y + hh); p.quadraticCurveTo(x, y + hh, x, y + hh - r); p.lineTo(x, y + r); p.quadraticCurveTo(x, y, x + r, y); p.closePath(); };
  const wheel = (cx, cy, r, spokes) => {
    shape((p) => p.arc(cx, cy, r, 0, Math.PI * 2), '#2b2a31', 1);
    g.beginPath(); g.arc(cx, cy, r * 0.78, 0, Math.PI * 2); g.lineWidth = px(0.9); g.strokeStyle = '#77737e'; g.stroke();
    if (spokes) {
      g.beginPath();
      for (let i = 0; i < spokes; i++) { const a = i / spokes * Math.PI * 2 + 0.2; g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a) * r * 0.76, cy + Math.sin(a) * r * 0.76); }
      g.lineWidth = px(0.7); g.strokeStyle = '#5d5a64'; g.stroke();
    }
    g.beginPath(); g.arc(cx, cy, r * 0.18, 0, Math.PI * 2); g.fillStyle = '#d6a548'; g.fill();
  };
  // ---- couplings
  g.lineWidth = px(1.4); g.strokeStyle = INK;
  g.beginPath(); g.moveTo(2.0, 0.2); g.lineTo(2.22, 0.2); g.moveTo(3.28, 0.2); g.lineTo(3.42, 0.2); g.moveTo(5.38, 0.2); g.lineTo(5.5, 0.2); g.stroke();
  // ---- coaches
  for (const xs of [3.4, 5.46]) {
    shape(rect(xs + 0.08, 0.08, 1.84, 0.08), '#26252c', 0.8);
    for (const bx of [xs + 0.3, xs + 0.56, xs + 1.44, xs + 1.7]) wheel(bx, 0.1, 0.1, 0);
    shape(rect(xs, 0.15, 2.0, 0.3), '#5c3b2d', 1);
    g.fillStyle = '#47291f'; g.fillRect(xs, 0.15, 2.0, 0.07);
    shape(rect(xs, 0.45, 2.0, 0.36), '#efe2c3', 1);
    g.fillStyle = '#d6c59f'; g.fillRect(xs, 0.45, 2.0, 0.06);
    g.fillStyle = '#c99a3c'; g.fillRect(xs, 0.44, 2.0, px(1.1));
    shape((p) => { p.moveTo(xs - 0.03, 0.81); p.quadraticCurveTo(xs + 1.0, 0.95, xs + 2.03, 0.81); p.closePath(); }, '#8a8690', 1);
    for (let i = 0; i < 5; i++) {
      const wx = xs + 0.17 + i * 0.35;
      shape(rrect(wx, 0.53, 0.24, 0.21, 0.04), '#a9d0ea', 0.9);
      g.fillStyle = '#7fb0d6'; g.fillRect(wx, 0.53, 0.24, 0.07);
      g.beginPath(); g.moveTo(wx + 0.05, 0.7); g.lineTo(wx + 0.11, 0.6); g.lineWidth = px(0.8); g.strokeStyle = 'rgba(255,255,255,0.8)'; g.stroke();
      eg.shadowColor = 'rgba(255,180,90,0.9)'; eg.shadowBlur = u * 0.22;
      eg.fillStyle = '#ffd27a'; eg.fillRect(wx + 0.01, 0.54, 0.22, 0.19);
    }
    g.beginPath(); g.moveTo(xs + 0.1, 0.2); g.lineTo(xs + 0.1, 0.78); g.moveTo(xs + 1.9, 0.2); g.lineTo(xs + 1.9, 0.78);
    g.lineWidth = px(0.8); g.strokeStyle = 'rgba(29,26,38,0.7)'; g.stroke();
  }
  // ---- tender
  shape(rect(2.2, 0.1, 1.08, 0.07), '#26252c', 0.8);
  for (const bx of [2.44, 2.76, 3.08]) wheel(bx, 0.12, 0.12, 6);
  shape((p) => { p.moveTo(2.28, 0.74); p.quadraticCurveTo(2.5, 0.86, 2.7, 0.8); p.quadraticCurveTo(2.95, 0.88, 3.2, 0.74); p.closePath(); }, '#2b2830', 1);
  shape(rect(2.18, 0.16, 1.12, 0.58), '#2f5e4e', 1);
  g.fillStyle = '#4c8572'; g.fillRect(2.18, 0.62, 1.12, 0.1);
  g.strokeStyle = '#d6a548'; g.lineWidth = px(1); g.strokeRect(2.27, 0.24, 0.94, 0.4);
  // ---- engine
  shape(rect(0.1, 0.12, 1.96, 0.12), '#26252c', 0.9);                                       // frames
  shape(rect(0.22, 0.17, 0.32, 0.15), '#2f5e4e', 0.9);                                      // cylinder
  wheel(0.33, 0.12, 0.12, 6);
  for (const dx of [0.8, 1.24, 1.68]) wheel(dx, 0.2, 0.2, 10);
  g.lineWidth = px(1.6); g.strokeStyle = '#a5a4ae'; g.lineCap = 'round';
  g.beginPath(); g.moveTo(0.8, 0.27); g.lineTo(1.68, 0.27); g.moveTo(0.5, 0.24); g.lineTo(1.24, 0.27); g.stroke();
  shape(rect(0.03, 0.15, 0.08, 0.17), '#b33a2e', 1);                                       // buffer beam
  shape(rect(-0.06, 0.2, 0.1, 0.06), '#26252c', 0.8);                                      // buffer
  for (const sx of [0.8, 1.24, 1.68]) shape((p) => { p.moveTo(sx - 0.24, 0.33); p.arc(sx, 0.33, 0.24, Math.PI, 0, true); p.closePath(); }, '#2f5e4e', 0.9);   // splashers
  shape(rect(0.08, 0.31, 2.0, 0.04), '#26252c', 0.9);                                      // running board
  shape(rect(0.4, 0.35, 0.94, 0.37), '#2f5e4e', 1.1);                                      // boiler
  g.fillStyle = '#4f8a74'; g.fillRect(0.4, 0.62, 0.94, 0.08);
  g.fillStyle = '#22463a'; g.fillRect(0.4, 0.35, 0.94, 0.07);
  for (const bx of [0.64, 0.9, 1.16]) { g.fillStyle = '#d6a548'; g.fillRect(bx, 0.35, 0.03, 0.37); }
  shape(rrect(0.1, 0.34, 0.33, 0.4, 0.08), '#2a2a30', 1.1);                                 // smokebox
  g.fillStyle = '#4a4a54'; g.fillRect(0.14, 0.64, 0.26, 0.05);
  shape(rect(0.18, 0.73, 0.13, 0.19), '#2a2a30', 1);                                       // chimney
  shape(rrect(0.15, 0.9, 0.19, 0.1, 0.03), '#b8733a', 1);                                  // copper cap
  shape((p) => { p.moveTo(0.74, 0.71); p.quadraticCurveTo(0.76, 0.87, 0.86, 0.87); p.quadraticCurveTo(0.96, 0.87, 0.98, 0.71); p.closePath(); }, '#d6a548', 1);   // dome
  shape(rect(1.08, 0.71, 0.07, 0.08), '#d6a548', 0.8);                                     // safety valve
  shape(rect(1.32, 0.35, 0.74, 0.6), '#2f5e4e', 1.1);                                      // cab
  g.strokeStyle = '#d6a548'; g.lineWidth = px(0.9); g.strokeRect(1.4, 0.42, 0.58, 0.18);
  shape(rrect(1.44, 0.64, 0.27, 0.21, 0.05), '#a9d0ea', 0.9);                              // cab window
  shape(rect(1.8, 0.48, 0.16, 0.4), '#1f2b2a', 0.9);                                       // cab opening
  shape((p) => { p.moveTo(1.26, 0.95); p.quadraticCurveTo(1.69, 1.03, 2.12, 0.95); p.lineTo(2.12, 0.92); p.lineTo(1.26, 0.92); p.closePath(); }, '#26252c', 1);   // roof
  shape(rrect(0.03, 0.33, 0.08, 0.08, 0.02), '#26252c', 0.8);                               // lamp
  g.fillStyle = '#fff6da'; g.beginPath(); g.arc(0.06, 0.37, 0.025, 0, Math.PI * 2); g.fill();
  // ---- night glow: firebox, cab window, headlamp throwing light ahead
  eg.shadowColor = 'rgba(255,150,60,0.95)'; eg.shadowBlur = u * 0.3;
  eg.fillStyle = '#ffb35e'; eg.fillRect(1.81, 0.5, 0.14, 0.36);
  eg.fillStyle = '#ffc878'; eg.fillRect(1.45, 0.65, 0.25, 0.19);
  eg.shadowBlur = 0;
  const halo = eg.createRadialGradient(0.06, 0.37, 0, 0.06, 0.37, 0.42);
  halo.addColorStop(0, 'rgba(255,246,210,1)'); halo.addColorStop(0.12, 'rgba(255,232,170,0.7)'); halo.addColorStop(0.45, 'rgba(255,214,140,0.16)'); halo.addColorStop(1, 'rgba(255,200,120,0)');
  eg.fillStyle = halo; eg.fillRect(-0.4, -0.08, 0.9, 0.9);
  eg.save();
  eg.translate(0.06, 0.37); eg.scale(3.4, 1);                 // the beam: a stretched glow thrown ahead along the line
  const beam = eg.createRadialGradient(0, 0, 0, 0, 0, 0.42);
  beam.addColorStop(0, 'rgba(255,226,160,0.45)'); beam.addColorStop(0.5, 'rgba(255,214,140,0.1)'); beam.addColorStop(1, 'rgba(255,200,120,0)');
  eg.fillStyle = beam; eg.fillRect(-0.44, -0.42, 0.44, 0.84);
  eg.restore();
  return { canvas: c, glow: e, rect: [-padL * H, -padB * H, w / k, h / k], len: TRAIN_LEN * H, chimney: [0.245 * H, 1.0 * H] };
}

/* ------------------------------ the sky's own detail ------------------------------ */
// By day: watercolor blooms (pigment pooled or lifted, each with a dried edge), dry-brush streaks and soft
// cirrus combed out by the wind. By night: the Milky Way rising beside the moon (a glowing band, its bright
// clumps, a dark dust rift and thousands of faint stars), faint nebula tints and star dust everywhere else.
// Painted once at three-quarter resolution into the cached background, so it costs nothing per frame.
function buildSkyDetail(L, k) {
  const A = L.A, rng = mulberry32(73), kk = k * 0.75;
  const D = makeView(0, 0, A, 1, kk), N = makeView(0, 0, A, 1, kk);
  const nearMoon = (x, y, r) => Math.hypot(x - L.moon.x, y - L.moon.y) < L.moon.r + r;
  let g = D.g;
  for (let i = 0; i < 16 + A * 12; i++) {
    const x = rng() * A, y = 0.22 + rng() * 0.8, rx = 0.05 + rng() * 0.16, ry = rx * (0.3 + rng() * 0.35);
    const pth = smoothPath(D, scallop(rng, x, y, rx, ry, { bumps: 9 + ((rng() * 6) | 0), h: 0.16 }));
    const dark = rng() < 0.6;
    g.fillStyle = dark ? 'rgba(26,60,150,0.055)' : 'rgba(255,255,255,0.05)'; g.fill(pth);
    g.lineWidth = Math.max(1, kk * 0.0016); g.strokeStyle = dark ? 'rgba(24,54,140,0.075)' : 'rgba(40,80,170,0.06)'; g.stroke(pth);
  }
  const streak = new Path2D();
  for (let i = 0; i < 80 + A * 60; i++) {
    const x = rng() * A, y = 0.45 + Math.pow(rng(), 0.7) * 0.55, len = (0.04 + rng() * 0.16) * kk;
    let px = D.X(x), py = D.Y(y);
    streak.moveTo(px, py);
    for (let j = 1; j <= 6; j++) { px += len / 6; py += (rng() - 0.5) * kk * 0.002; if (rng() < 0.18) streak.moveTo(px, py); else streak.lineTo(px, py); }
  }
  g.lineCap = 'round'; g.strokeStyle = 'rgba(22,58,150,0.05)'; g.lineWidth = Math.max(1.2, kk * 0.003); g.stroke(streak);
  // cirrus: soft strands, each brushed three times (wide and faint → narrow and brighter) so it reads as vapour
  const wisp = new Path2D(), hair = new Path2D();
  let groups = 0;
  for (let tries = 0; groups < 3 + Math.round(A * 2) && tries < 40; tries++) {
    const cx = rng() * A, cy = 0.78 + rng() * 0.18, len = 0.1 + rng() * 0.16, bend = (rng() - 0.5) * 0.03;
    if (nearMoon(cx + len * 0.5, cy, 0.05)) continue;
    groups++;
    for (let line = 0, nl = 3 + ((rng() * 4) | 0); line < nl; line++) {
      const x0 = cx + (rng() - 0.5) * 0.05, y0 = cy + (rng() - 0.5) * 0.02, l2 = len * (0.5 + rng() * 0.5);
      const x1 = x0 + l2, y1 = y0 + bend + (rng() - 0.5) * 0.008, mx = (x0 + x1) / 2, my = (y0 + y1) / 2 + 0.006 + rng() * 0.008;
      wisp.moveTo(D.X(x0), D.Y(y0)); wisp.quadraticCurveTo(D.X(mx), D.Y(my), D.X(x1), D.Y(y1));
      for (let f = 0; f < 4; f++) {      // wind-combed hairs trailing off the strand
        const t = 0.15 + rng() * 0.8, fx = (1 - t) * (1 - t) * x0 + 2 * (1 - t) * t * mx + t * t * x1, fy = (1 - t) * (1 - t) * y0 + 2 * (1 - t) * t * my + t * t * y1;
        const fl = 0.008 + rng() * 0.014;
        hair.moveTo(D.X(fx), D.Y(fy)); hair.quadraticCurveTo(D.X(fx - fl * 0.5), D.Y(fy - fl * 0.12), D.X(fx - fl), D.Y(fy - fl * 0.42));
      }
    }
  }
  for (const [wd, al] of [[0.013, 0.05], [0.007, 0.08], [0.0028, 0.16]]) { g.lineWidth = kk * wd; g.strokeStyle = `rgba(255,255,255,${al})`; g.stroke(wisp); }
  for (const [wd, al] of [[0.004, 0.05], [0.0014, 0.12]]) { g.lineWidth = kk * wd; g.strokeStyle = `rgba(255,255,255,${al})`; g.stroke(hair); }

  // ---- night
  g = N.g;
  const glow = (V, x, y, r, c0, c1) => {
    const X = V.X(x), Y = V.Y(y), R = r * V.k, rg = V.g.createRadialGradient(X, Y, 0, X, Y, R);
    rg.addColorStop(0, c0); rg.addColorStop(1, c1);
    V.g.fillStyle = rg; V.g.fillRect(X - R, Y - R, R * 2, R * 2);
  };
  for (let i = 0; i < 16; i++) {          // faint nebula tints scattered over the sky
    const x = rng() * A, y = 0.3 + rng() * 0.7, r = 0.08 + rng() * 0.18, t = (rng() * 3) | 0;
    glow(N, x, y, r, ['rgba(120,90,200,0.045)', 'rgba(60,140,170,0.04)', 'rgba(200,120,170,0.03)'][t], 'rgba(0,0,0,0)');
  }
  // the Milky Way: a band rising beside the moon, clear of the big cloud bank and the tree
  const P0 = L.landscape ? [A * 0.3, 0.36] : [A * -0.02, 0.58], P1 = L.landscape ? [A * 0.47, 1.08] : [A * 0.42, 1.08];
  const dx = P1[0] - P0[0], dy = P1[1] - P0[1], dl = Math.hypot(dx, dy), ux = dx / dl, uy = dy / dl, nx = -uy, ny = ux;
  const bw = L.landscape ? 0.1 : 0.075;
  const at = (t, off) => {                 // a point on the band: t along it, off across it (in half-widths)
    const w = bw * (0.75 + 0.35 * Math.sin(t * 7.3 + 1.1)), m = 0.02 * Math.sin(t * 4.7 + 0.4);
    return [P0[0] + dx * t + nx * (off * w + m), P0[1] + dy * t + ny * (off * w + m)];
  };
  // brightest between the cloud bank and the moon, fading out low down toward the horizon haze
  const lum = (t) => smoothstep(0.02, 0.4, t) * (0.65 + 0.35 * Math.sin(Math.PI * Math.min(1, t * 1.15)));
  const gauss = () => (rng() + rng() + rng() - 1.5) * 0.8;
  const rgba = (c, a) => `rgba(${c},${a.toFixed(3)})`;
  for (let i = 0; i < 52; i++) {           // its broad glow
    const t = rng(), [x, y] = at(t, gauss() * 0.7);
    glow(N, x, y, bw * (0.6 + rng() * 0.8), rgba('160,180,255', 0.08 * lum(t)), rgba('160,180,255', 0));
  }
  for (let i = 0; i < 34; i++) {           // brighter clumps, a few of them warm
    const t = rng(), [x, y] = at(t, gauss() * 0.5), c = rng() < 0.3 ? '255,226,196' : '225,230,255';
    glow(N, x, y, bw * (0.15 + rng() * 0.3), rgba(c, 0.1 * lum(t)), rgba(c, 0));
  }
  const rift = new Path2D();
  for (let i = 0; i < 16; i++) {           // the dark dust rift, stretched along the band, a little off its centre
    const t = 0.15 + rng() * 0.8, [x, y] = at(t, 0.25 + gauss() * 0.3), rx = 0.012 + rng() * 0.035, ry = 0.003 + rng() * 0.006;
    const pts = scallop(rng, 0, 0, rx, ry, { bumps: 7, h: 0.3 }).map(([px, py]) => [x + px * ux - py * uy, y + px * uy + py * ux]);
    rift.addPath(smoothPath(N, pts));
  }
  g.fillStyle = 'rgba(6,10,30,0.2)'; g.fill(rift);
  const dust = [new Path2D(), new Path2D(), new Path2D()], dr = Math.max(0.45, kk * 0.0005);
  const dot = (P, x, y, r) => { const X = N.X(x), Y = N.Y(y); P.moveTo(X + r, Y); P.arc(X, Y, r, 0, 6.283); };
  const nBand = Math.round(3400 * Math.min(1, kk / 800));
  for (let i = 0; i < nBand; i++) {
    const t = rng();
    if (rng() > lum(t) + 0.1) continue;
    const [x, y] = at(t, gauss() * 1.1);
    dot(dust[(rng() * 3) | 0], x, y, dr * (0.45 + rng() * 0.9));
  }
  for (let i = 0; i < 700; i++) dot(dust[(rng() * 3) | 0], rng() * A, 0.2 + rng() * 0.8, dr * (0.4 + rng() * 0.6));
  g.fillStyle = 'rgba(235,240,255,0.8)'; g.fill(dust[0]);
  g.fillStyle = 'rgba(190,210,255,0.65)'; g.fill(dust[1]);
  g.fillStyle = 'rgba(255,230,200,0.6)'; g.fill(dust[2]);
  const bright = new Path2D();
  for (let i = 0; i < 14; i++) {           // a few brighter stars caught in the band
    const t = 0.2 + rng() * 0.8, [x, y] = at(t, gauss() * 1.3);
    glow(N, x, y, 0.003 + rng() * 0.003, 'rgba(240,244,255,0.45)', 'rgba(240,244,255,0)');
    dot(bright, x, y, dr * (1.2 + rng() * 0.8));
  }
  g.fillStyle = 'rgba(250,252,255,0.95)'; g.fill(bright);
  return { day: D.c, night: N.c, rect: D.rect };
}

/* ------------------------------ particle atlas ------------------------------ */
// 8 × 4 cells of 128 px.
//  row 0:  0 petal front · 1 petal back · 2 firefly glow · 3–5 steam puffs · 6–7 far bird (wings up, down)
//  row 1:  8–14  robin:      idle · peck · crouch · wings up · wings down · wings spread · asleep
//  row 2: 16–22  white-eye:  the same seven poses
//  row 3: 24–25 ant (two strides) · 26 ladybird · 27 ladybird, wings open · 28 beetle
const ATLAS_COLS = 8, ATLAS_ROWS = 4;
const BIRD_POSES = ['idle', 'peck', 'crouch', 'up', 'down', 'spread', 'sleep'];
const BIRD_PALS = [
  { back: '#87603f', breast: '#ee7b37', belly: '#f6e9d2', wing: '#6f4f30', far: '#4f3720', edge: '#c49466', beak: '#3a2a22', leg: '#4e352a', ring: null },   // robin
  { back: '#97b13a', breast: '#f3d53c', belly: '#f2f2de', wing: '#79932f', far: '#58701f', edge: '#d3e384', beak: '#3a3330', leg: '#5c5248', ring: '#ffffff' }, // white-eye
];

/* A small songbird, side on and facing right, in a 128 px cell centred on (0, 0) with its feet at y = +34.
   Ink silhouette first (a thick stroke the fills then cover), so only the outer contour stays inked. */
function paintSongbird(g, pose, Pl) {
  const INK = '#2a2030';
  const fly = pose === 'up' || pose === 'down', sleep = pose === 'sleep', peck = pose === 'peck', crouch = pose === 'crouch', spread = pose === 'spread';
  const tilt = fly ? -0.06 : sleep ? -0.14 : peck ? -0.12 : spread ? -0.6 : crouch ? -0.28 : -0.42;
  const bx = fly ? -2 : -4, by = fly ? 2 : crouch ? 14 : sleep ? 13 : spread ? 8 : 10;
  const rx = sleep ? 25 : fly ? 27 : 26, ry = sleep ? 20 : fly ? 14 : 17;
  const ct = Math.cos(tilt), st = Math.sin(tilt);
  const at = (d, q = 0) => [bx + ct * d - st * q, by + st * d + ct * q];          // d along the body, q below its axis
  const head = fly ? [24, -4, 11.5] : peck ? [25, 7, 12] : crouch ? [16, -3, 12.5] : spread ? [10, -17, 12.5] : sleep ? [11, -4, 12] : [15, -12, 12.5];
  const body = () => { g.beginPath(); g.ellipse(bx, by, rx, ry, tilt, 0, 6.283); };
  const headP = () => { g.beginPath(); g.arc(head[0], head[1], head[2], 0, 6.283); };
  g.lineJoin = 'round'; g.lineCap = 'round';
  const wing = (pts, fill, feathers) => {             // pts: root, leading control, tip, trailing control, back
    g.beginPath(); g.moveTo(pts[0][0], pts[0][1]);
    g.quadraticCurveTo(pts[1][0], pts[1][1], pts[2][0], pts[2][1]);
    g.quadraticCurveTo(pts[3][0], pts[3][1], pts[4][0], pts[4][1]);
    g.closePath();
    g.fillStyle = fill; g.fill(); g.lineWidth = 2.6; g.strokeStyle = INK; g.stroke();
    if (feathers) {
      g.beginPath();
      for (let i = 1; i <= 3; i++) {
        const t = i / 4, u = 1 - t;
        const x = u * u * pts[2][0] + 2 * u * t * pts[3][0] + t * t * pts[4][0], y = u * u * pts[2][1] + 2 * u * t * pts[3][1] + t * t * pts[4][1];
        g.moveTo(x, y); g.lineTo(x + (pts[0][0] - x) * 0.35, y + (pts[0][1] - y) * 0.35);
      }
      g.lineWidth = 1.6; g.strokeStyle = 'rgba(42,32,48,0.7)'; g.stroke();
      g.beginPath(); g.moveTo(pts[0][0], pts[0][1]); g.quadraticCurveTo(pts[1][0], pts[1][1], pts[2][0], pts[2][1]);
      g.lineWidth = 2; g.strokeStyle = Pl.edge; g.stroke();
    }
  };
  // the far wing, behind the body
  if (pose === 'up') wing([at(rx * 0.25, -ry * 0.4), [14, -36], [0, -48], [-26, -30], at(-rx * 0.55, -ry * 0.45)], Pl.far, false);
  if (spread) wing([at(rx * 0.25, -ry * 0.5), [30, -36], [26, -52], [2, -40], at(-rx * 0.25, -ry * 0.6)], Pl.far, false);
  // tail
  {
    const base = fly ? at(-rx * 0.9, -1) : at(-rx * 0.82, 1);
    const dir = fly ? [-1, 0.06] : sleep ? [-0.75, 0.66] : [-ct * 0.97 - 0.2, -st + 0.25];
    const dl = Math.hypot(dir[0], dir[1]), dx = dir[0] / dl, dy = dir[1] / dl, nx = -dy, ny = dx, L = sleep ? 18 : 23;
    g.beginPath();
    g.moveTo(base[0] + nx * 5, base[1] + ny * 5);
    g.lineTo(base[0] + dx * L + nx * 7, base[1] + dy * L + ny * 7);
    g.lineTo(base[0] + dx * (L - 3), base[1] + dy * (L - 3));
    g.lineTo(base[0] + dx * L - nx * 7, base[1] + dy * L - ny * 7);
    g.lineTo(base[0] - nx * 5, base[1] - ny * 5);
    g.closePath();
    g.fillStyle = Pl.wing; g.fill(); g.lineWidth = 2.6; g.strokeStyle = INK; g.stroke();
  }
  // legs
  g.strokeStyle = Pl.leg; g.lineWidth = 2.4;
  if (fly) { g.beginPath(); const a = at(-rx * 0.15, ry * 0.85), b = at(-rx * 0.55, ry * 0.95); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); }
  else {
    const hipA = at(-2, ry * 0.8), hipB = at(5, ry * 0.8);
    g.beginPath();
    if (crouch) { g.moveTo(hipA[0], hipA[1]); g.lineTo(-7, 30); g.lineTo(-3, 34); g.moveTo(hipB[0], hipB[1]); g.lineTo(1, 30); g.lineTo(5, 34); }
    else { g.moveTo(hipA[0], hipA[1]); g.lineTo(-3, 34); g.moveTo(hipB[0], hipB[1]); g.lineTo(5, 34); }
    g.moveTo(-9, 34); g.lineTo(2, 34); g.moveTo(-1, 34); g.lineTo(11, 33.5); g.moveTo(-3, 34); g.lineTo(-8, 36);
    g.stroke();
  }
  // ink silhouette, then the fills over it
  g.lineWidth = 5.2; g.strokeStyle = INK;
  body(); g.stroke(); headP(); g.stroke();
  g.fillStyle = Pl.back; body(); g.fill(); headP(); g.fill();
  g.save(); body(); g.clip();
  g.fillStyle = Pl.breast; g.beginPath(); { const c = at(rx * 0.5, ry * 0.3); g.ellipse(c[0], c[1], 16, 17, tilt, 0, 6.283); } g.fill();
  g.fillStyle = Pl.belly; g.beginPath(); { const c = at(-rx * 0.05, ry * 0.85); g.ellipse(c[0], c[1], 18, 9, tilt, 0, 6.283); } g.fill();
  const sh = g.createLinearGradient(0, by - ry, 0, by + ry);
  sh.addColorStop(0, 'rgba(255,255,255,0.18)'); sh.addColorStop(0.45, 'rgba(255,255,255,0)'); sh.addColorStop(1, 'rgba(40,24,48,0.28)');
  g.fillStyle = sh; g.fillRect(bx - 40, by - 40, 80, 80);
  g.restore();
  g.save(); headP(); g.clip();
  g.fillStyle = Pl.breast; g.beginPath(); g.ellipse(head[0] + 5, head[1] + 8, 11, 9, 0, 0, 6.283); g.fill();
  const hs = g.createLinearGradient(0, head[1] - head[2], 0, head[1] + head[2]);
  hs.addColorStop(0, 'rgba(255,255,255,0.22)'); hs.addColorStop(0.5, 'rgba(255,255,255,0)'); hs.addColorStop(1, 'rgba(40,24,48,0.18)');
  g.fillStyle = hs; g.fillRect(head[0] - 20, head[1] - 20, 40, 40);
  g.restore();
  // the near wing
  if (pose === 'up') wing([at(rx * 0.3, -ry * 0.45), [4, -42], [-14, -52], [-36, -30], at(-rx * 0.65, -ry * 0.5)], Pl.wing, true);
  else if (pose === 'down') wing([at(rx * 0.3, -ry * 0.2), [12, 26], [-4, 42], [-28, 22], at(-rx * 0.6, -ry * 0.05)], Pl.wing, true);
  else if (spread) wing([at(rx * 0.32, -ry * 0.42), [20, -44], [8, -54], [-20, -36], at(-rx * 0.45, -ry * 0.5)], Pl.wing, true);
  else wing([at(rx * 0.32, -ry * 0.3), at(-rx * 0.2, -ry * (sleep ? 1.2 : 1.05)), at(-rx * 1.22, -ry * 0.05), at(-rx * 0.45, ry * 0.42), at(rx * 0.32, -ry * 0.3)], Pl.wing, true);
  // face: eye (or a sleeping lid), the white-eye's ring, the beak
  const ex = head[0] + (peck ? 5 : 4), ey = head[1] - (peck ? 1 : 3);
  if (sleep) {
    g.beginPath(); g.arc(ex, ey + 1, 3.2, 0.2, Math.PI - 0.2); g.lineWidth = 2; g.strokeStyle = INK; g.stroke();
  } else {
    if (Pl.ring) { g.beginPath(); g.arc(ex, ey, 5, 0, 6.283); g.fillStyle = Pl.ring; g.fill(); }
    g.beginPath(); g.arc(ex, ey, 3, 0, 6.283); g.fillStyle = '#16101a'; g.fill();
    g.beginPath(); g.arc(ex + 1, ey - 1.1, 1.1, 0, 6.283); g.fillStyle = '#ffffff'; g.fill();
  }
  {
    const r = head[2], a = peck ? 0.75 : sleep ? 0.55 : 0.05, len = sleep ? 7 : 10;
    const ca = Math.cos(a), sa = Math.sin(a), ox = head[0] + ca * r * 0.82, oy = head[1] + sa * r * 0.82 + 1;
    g.beginPath();                                  // base across the beak's direction, then the tip
    g.moveTo(ox + sa * 3.8, oy - ca * 3.8);
    g.lineTo(ox + ca * len, oy + sa * len);
    g.lineTo(ox - sa * 3.8, oy + ca * 3.8);
    g.closePath();
    g.fillStyle = Pl.beak; g.fill(); g.lineWidth = 1.4; g.strokeStyle = INK; g.stroke();
  }
}

/* bugs seen from above, heading up the cell (scene +y once uploaded), centred on (0, 0) */
function paintAnt(g, stride) {
  const INK = '#120c0a', RIM = 'rgba(255,228,196,0.6)';
  g.lineCap = 'round'; g.lineJoin = 'round';
  const legs = new Path2D();
  for (const sd of [1, -1]) {
    const f = (sd > 0) === (stride === 0);          // tripod gait: the two sides alternate
    const legsXY = f
      ? [[5, -8, 16, -16, 21, -30], [5, -2, 18, -3, 28, 5], [5, 4, 15, 12, 22, 28]]
      : [[5, -8, 17, -11, 25, -19], [5, -2, 18, -5, 28, -9], [5, 4, 16, 9, 26, 19]];
    for (const [ax, ay, kx, ky, fx, fy] of legsXY) { legs.moveTo(ax * sd, ay); legs.lineTo(kx * sd, ky); legs.lineTo(fx * sd, fy); }
    legs.moveTo(3 * sd, -27); legs.quadraticCurveTo(5 * sd, -37, 8 * sd, -39); legs.lineTo(14 * sd, -46);
  }
  const body = new Path2D();
  for (const [x, y, rx, ry] of [[0, 26, 11, 15], [0, 10, 3.5, 3.5], [0, -2, 6, 10], [0, -20, 8, 8.5]]) { body.moveTo(x + rx, y); body.ellipse(x, y, rx, ry, 0, 0, 6.283); }
  g.strokeStyle = RIM; g.lineWidth = 6.5; g.stroke(legs); g.lineWidth = 7; g.stroke(body);   // the pale rim first
  g.strokeStyle = INK; g.lineWidth = 3.2; g.stroke(legs);
  g.fillStyle = '#1d1411'; g.fill(body); g.lineWidth = 2; g.stroke(body);
  g.fillStyle = 'rgba(170,120,90,0.6)';
  for (const [x, y, rx, ry] of [[-3.5, 20, 3.5, 6], [-2, -5, 2, 4], [-3, -23, 2.6, 2.8]]) { g.beginPath(); g.ellipse(x, y, rx, ry, -0.3, 0, 6.283); g.fill(); }
}
function paintLadybird(g, open) {
  const INK = '#140c0c';
  g.lineCap = 'round'; g.lineJoin = 'round';
  g.strokeStyle = INK; g.lineWidth = 3;
  g.beginPath();
  for (const sd of [1, -1]) for (const [a, b, c, d] of [[24, -10, 33, -17], [28, 4, 38, 4], [24, 18, 32, 27]]) { g.moveTo(a * sd, b); g.lineTo(c * sd, d); }
  g.stroke();
  if (open) {                                       // the gauzy flight wings unfold from under the shell
    for (const sd of [1, -1]) {
      g.beginPath(); g.ellipse(sd * 22, 22, 14, 30, sd * -0.5, 0, 6.283);
      g.fillStyle = 'rgba(232,238,244,0.78)'; g.fill(); g.lineWidth = 1.5; g.strokeStyle = 'rgba(90,100,120,0.7)'; g.stroke();
    }
    g.beginPath(); g.ellipse(0, 12, 13, 22, 0, 0, 6.283); g.fillStyle = '#1a1010'; g.fill();
  }
  const shell = (sd) => {                           // one wing case, a half disc; open, it swings out from the front
    g.save();
    if (open) { g.translate(sd * 3, -12); g.rotate(-sd * 0.6); g.translate(-sd * 3, 12); }
    g.beginPath(); g.moveTo(0, -24); g.arc(0, 6, 30, -Math.PI / 2, Math.PI / 2, sd < 0); g.closePath();
    const gr = g.createRadialGradient(-10, -6, 2, 0, 6, 34);
    gr.addColorStop(0, '#f2654c'); gr.addColorStop(0.55, '#d8352a'); gr.addColorStop(1, '#9c2119');
    g.fillStyle = gr; g.fill(); g.lineWidth = 2.4; g.strokeStyle = INK; g.stroke();
    g.fillStyle = INK;
    for (const [x, y, r] of [[14, -2, 5.5], [18, 14, 6], [9, 26, 5]]) { g.beginPath(); g.arc(x * sd, y, r, 0, 6.283); g.fill(); }
    g.restore();
  };
  if (!open) { g.beginPath(); g.arc(0, 6, 31, 0, 6.283); g.lineWidth = 6; g.strokeStyle = 'rgba(255,236,214,0.55)'; g.stroke(); }
  shell(1); shell(-1);
  if (!open) { g.beginPath(); g.arc(0, -10, 5.5, 0, 6.283); g.fillStyle = INK; g.fill(); }
  g.beginPath(); g.ellipse(0, -22, 19, 11, 0, Math.PI, 0); g.closePath(); g.fillStyle = '#18100f'; g.fill();
  g.fillStyle = '#f4efe6';
  for (const sd of [1, -1]) { g.beginPath(); g.ellipse(sd * 10, -25, 5, 3.6, 0, 0, 6.283); g.fill(); }
  g.beginPath(); g.ellipse(0, -33, 8, 5.5, 0, 0, 6.283); g.fillStyle = '#18100f'; g.fill();
  if (!open) { g.beginPath(); g.arc(-12, -4, 7, Math.PI * 1.05, Math.PI * 1.6); g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,0.55)'; g.stroke(); }
}
function paintBeetle(g) {
  const INK = '#0c1414';
  g.lineCap = 'round'; g.lineJoin = 'round';
  g.strokeStyle = INK; g.lineWidth = 3;
  g.beginPath();
  for (const sd of [1, -1]) {
    for (const [a, b, c, d, e, f] of [[12, -22, 24, -30, 28, -42], [16, -4, 30, -2, 36, 8], [14, 14, 26, 26, 30, 40]]) { g.moveTo(a * sd, b); g.lineTo(c * sd, d); g.lineTo(e * sd, f); }
    g.moveTo(4 * sd, -40); g.quadraticCurveTo(10 * sd, -52, 18 * sd, -56);
  }
  g.stroke();
  const shell = (x, y, rx, ry) => {
    g.beginPath(); g.ellipse(x, y, rx, ry, 0, 0, 6.283);
    const gr = g.createLinearGradient(-rx, y - ry, rx, y + ry);
    gr.addColorStop(0, '#5cc28a'); gr.addColorStop(0.45, '#23885e'); gr.addColorStop(1, '#0f3d36');
    g.fillStyle = gr; g.fill(); g.lineWidth = 2.4; g.strokeStyle = INK; g.stroke();
  };
  g.beginPath(); g.ellipse(0, 10, 23, 32, 0, 0, 6.283); g.moveTo(17, -24); g.ellipse(0, -24, 17, 11, 0, 0, 6.283);
  g.lineWidth = 6; g.strokeStyle = 'rgba(255,240,200,0.5)'; g.stroke();
  shell(0, 10, 21, 30); shell(0, -24, 16, 10);
  g.beginPath(); g.ellipse(0, -37, 9, 7, 0, 0, 6.283); g.fillStyle = '#10201f'; g.fill(); g.lineWidth = 2; g.stroke();
  g.beginPath(); g.moveTo(0, -18); g.lineTo(0, 39); g.lineWidth = 2; g.strokeStyle = INK; g.stroke();
  g.beginPath(); g.moveTo(-12, -8); g.quadraticCurveTo(-15, 10, -9, 30); g.lineWidth = 3.5; g.strokeStyle = 'rgba(230,255,190,0.6)'; g.stroke();
  g.beginPath(); g.moveTo(-9, -27); g.lineTo(-3, -30); g.lineWidth = 2.5; g.stroke();
}

function buildAtlas() {
  const C = 128, c = document.createElement('canvas');
  c.width = C * ATLAS_COLS; c.height = C * ATLAS_ROWS;
  const g = c.getContext('2d');
  const cell = (i, fn) => { g.save(); g.translate((i % ATLAS_COLS) * C + C / 2, Math.floor(i / ATLAS_COLS) * C + C / 2); fn(); g.restore(); };
  const petal = (i, fill0, fill1, edge) => cell(i, () => {
    const s = C * 0.36;
    g.beginPath();
    g.moveTo(-s, 0);
    g.bezierCurveTo(-s * 0.6, -s * 0.8, s * 0.6, -s * 0.75, s * 1.05, -s * 0.12);
    g.lineTo(s * 0.8, 0);
    g.lineTo(s * 1.05, s * 0.12);
    g.bezierCurveTo(s * 0.6, s * 0.75, -s * 0.6, s * 0.8, -s, 0);
    const gr = g.createLinearGradient(-s, 0, s, 0);
    gr.addColorStop(0, fill0); gr.addColorStop(1, fill1);
    g.fillStyle = gr; g.fill();
    g.lineWidth = 3; g.strokeStyle = edge; g.stroke();
    g.beginPath(); g.moveTo(-s * 0.85, 0); g.quadraticCurveTo(0, -s * 0.05, s * 0.6, 0); g.lineWidth = 2.2; g.strokeStyle = 'rgba(160,140,200,0.35)'; g.stroke();
  });
  petal(0, '#ece6f6', '#fffefa', 'rgba(120,98,150,0.55)');
  petal(1, '#cbc3e6', '#dcd7f0', 'rgba(100,84,140,0.6)');
  cell(2, () => {
    const fg = g.createRadialGradient(0, 0, 0, 0, 0, C / 2);
    fg.addColorStop(0, 'rgba(240,255,180,1)'); fg.addColorStop(0.16, 'rgba(214,246,130,0.7)'); fg.addColorStop(0.45, 'rgba(170,226,96,0.16)'); fg.addColorStop(1, 'rgba(160,220,90,0)');
    g.fillStyle = fg; g.fillRect(-C / 2, -C / 2, C, C);
  });
  const farBird = (i, up) => cell(i, () => {
    const s = C * 0.4, tip = up ? -0.46 : 0.34, mid = up ? -0.22 : 0.4;
    g.fillStyle = '#2a2937';
    g.beginPath();
    g.moveTo(-s, tip * s);
    g.quadraticCurveTo(-s * 0.48, mid * s - s * 0.1, -s * 0.07, 0);
    g.lineTo(s * 0.07, 0);
    g.quadraticCurveTo(s * 0.48, mid * s - s * 0.1, s, tip * s);
    g.quadraticCurveTo(s * 0.44, mid * s + s * 0.06, s * 0.06, s * 0.11);
    g.lineTo(-s * 0.06, s * 0.11);
    g.quadraticCurveTo(-s * 0.44, mid * s + s * 0.06, -s, tip * s);
    g.fill();
    g.beginPath(); g.ellipse(0, s * 0.07, s * 0.11, s * 0.065, 0, 0, 6.283); g.fill();
  });
  farBird(6, true); farBird(7, false);
  const rng = mulberry32(808);
  for (let i = 0; i < 3; i++) {
    const n = 3 + i, cx = (n % ATLAS_COLS) * C, cy = Math.floor(n / ATLAS_COLS) * C;
    const V = { g, k: C, X: (x) => cx + x * C, Y: (y) => cy + (1 - y) * C };
    paintMass(V, rng, { x: 0.5, y: 0.48, rx: 0.34 - i * 0.02, ry: 0.29 + i * 0.015 }, PAL.puff, { flat: 0.25, hatch: 0.6, ink: 2.2, bumps: 7 + i });
  }
  BIRD_PALS.forEach((pl, k) => BIRD_POSES.forEach((pose, j) => cell(8 + k * 8 + j, () => paintSongbird(g, pose, pl))));
  cell(24, () => paintAnt(g, 0)); cell(25, () => paintAnt(g, 1));
  cell(26, () => paintLadybird(g, false)); cell(27, () => paintLadybird(g, true));
  cell(28, () => paintBeetle(g));
  return c;
}

/* ---- tree.js ---- */
/* =====================================================================
   tree.js — the white-blossom tree, painted once into a canvas in ink + watercolor.
   Tree space: origin = trunk base on the ground, y up, 1 unit = viewport height.
   The GPU sways the canopy later (FS_LAYER), so this stays a static texture.
   ===================================================================== */

const TREE_COLORS = { dark: '#2a1810', base: '#4c2c1c', mid: '#6f4129', hi: '#a9653c', rim: '#d39363', ink: '#1f120c' };

/* Painted in steps (a generator) so the page can breathe between them while it opens; buildTree() runs
   all the steps at once. */
function buildTree(opt) {
  const it = buildTreeSteps(opt);
  let r;
  while (!(r = it.next()).done);
  return r.value;
}
function* buildTreeSteps(opt) {
  const rng = mulberry32(opt.seed);
  const s = opt.s;
  const segs = [];
  const clusters = [];
  const env = { cx: -0.15 * s, cy: 0.41 * s, rx: 0.42 * s, ry: 0.2 * s };
  const envD = (x, y) => ((x - env.cx) / env.rx) ** 2 + ((y - env.cy) / env.ry) ** 2;
  const LX = LIGHT[0], LY = LIGHT[1];

  function seg(x0, y0, ang, len, w0, w1, depth, bend) {
    const x1 = x0 + Math.cos(ang) * len, y1 = y0 + Math.sin(ang) * len;
    const cx = (x0 + x1) / 2 - Math.sin(ang) * len * bend;
    const cy = (y0 + y1) / 2 + Math.cos(ang) * len * bend;
    const o = { x0, y0, cx, cy, x1, y1, w0, w1, depth, len };
    segs.push(o);
    return o;
  }
  function onSeg(o, t) {
    const u = 1 - t;
    return [u * u * o.x0 + 2 * u * t * o.cx + t * t * o.x1, u * u * o.y0 + 2 * u * t * o.cy + t * t * o.y1];
  }
  function grow(x, y, ang, len, w, depth) {
    let l = len;
    if (depth >= 2) {
      const lim = 1 + rng() * 0.45;
      for (let k = 0; k < 6; k++) {
        if (envD(x + Math.cos(ang) * l, y + Math.sin(ang) * l) < lim) break;
        l *= 0.72;
      }
    }
    const wEnd = Math.max(w * (depth < 2 ? 0.74 : 0.66), 0.0008 * s);
    const o = seg(x, y, ang, l, w, wEnd, depth, (rng() - 0.5) * 0.32);
    if (depth >= 4) {
      const n = Math.floor(l / (0.07 * s));
      for (let i = 1; i <= n; i++) {
        const [px, py] = onSeg(o, i / (n + 1));
        clusters.push({ x: px + (rng() - 0.5) * 0.02 * s, y: py + (rng() - 0.35) * 0.02 * s, r: (0.018 + rng() * 0.012) * s, z: rng() });
      }
    }
    if (depth >= 6 || wEnd < 0.0014 * s || l < 0.018 * s) {
      clusters.push({ x: o.x1, y: o.y1, r: (0.026 + rng() * 0.014) * s, z: 0.35 + rng() * 0.65 });
      return;
    }
    const nk = depth < 1 ? 3 : (rng() < 0.55 ? 2 : 3);
    const spread = depth < 2 ? 0.6 : 0.5;
    for (let i = 0; i < nk; i++) {
      let a = nk === 2
        ? ang + (i ? 1 : -1) * spread * (0.55 + rng() * 0.6)
        : ang + (i - 1) * spread * (0.8 + rng() * 0.45);
      a += (rng() - 0.5) * 0.3;
      a += (Math.PI / 2 - a) * 0.1;
      if (depth >= 3) a -= Math.cos(a) * 0.13;   // outer branches spread and droop a little
      grow(o.x1, o.y1, a, l * (0.7 + rng() * 0.14), wEnd * (i === 0 ? 1 : 0.8 + rng() * 0.12), depth + 1);
    }
  }

  // art-directed trunk and main limbs, then recursion
  const trunk = seg(0, 0, Math.PI * 0.54, 0.26 * s, 0.064 * s, 0.046 * s, 0, 0.07);
  const tx = trunk.x1, ty = trunk.y1;
  grow(tx, ty, Math.PI * 0.84, 0.22 * s, 0.035 * s, 1);   // long limb reaching left over the boy
  grow(tx, ty, Math.PI * 0.6, 0.2 * s, 0.033 * s, 1);     // up
  grow(tx, ty, Math.PI * 0.3, 0.15 * s, 0.026 * s, 1);    // right, out of frame
  const [lx, ly] = onSeg(trunk, 0.72);
  grow(lx, ly, Math.PI * 0.74, 0.16 * s, 0.017 * s, 2);   // lower side branch

  // blossom masses spread over the crown (farthest-point sampling over the twig tips)
  const tips = clusters.filter(c => c.r > 0.025 * s);
  const picks = [];
  if (tips.length) {
    picks.push(tips.reduce((a, b) => (b.y > a.y ? b : a)));
    while (picks.length < 22) {
      let best = null, bd = -1;
      for (const t of tips) {
        let d = Infinity;
        for (const m of picks) d = Math.min(d, Math.hypot(t.x - m.x, t.y - m.y));
        if (d > bd) { bd = d; best = t; }
      }
      if (!best) break;
      picks.push(best);
    }
  }
  const masses = picks.map((m) => {
    const R = (0.08 + rng() * 0.045) * s;
    return { x: m.x, y: m.y + R * 0.08, rx: R, ry: R * (0.72 + rng() * 0.12), z: rng() };
  });
  for (const c of clusters) if (rng() < 0.22) masses.push({ x: c.x, y: c.y, rx: c.r * 1.25, ry: c.r * 1.0, z: rng(), small: true });

  // bounds
  let X0 = Infinity, X1 = -Infinity, Y1 = -Infinity;
  for (const o of segs) { X0 = Math.min(X0, o.x0, o.x1); X1 = Math.max(X1, o.x0, o.x1); Y1 = Math.max(Y1, o.y0, o.y1); }
  for (const m of masses) { X0 = Math.min(X0, m.x - m.rx * 1.3); X1 = Math.max(X1, m.x + m.rx * 1.3); Y1 = Math.max(Y1, m.y + m.ry * 1.3); }
  const pad = 0.04 * s;
  X0 -= pad; X1 += pad; Y1 += pad;
  const Y0 = -0.06 * s;
  const V = makeView(X0, Y0, X1, Y1, opt.pxPerUnit);
  const g = V.g, k = V.k, PX = V.X, PY = V.Y;

  function drawBranch(o) {
    const lenPx = o.len * k;
    const N = Math.max(4, Math.ceil(lenPx / 5));
    const left = [], right = [], hiIn = [], hiOut = [], shIn = [];
    let litSide = 0;
    for (let i = 0; i <= N; i++) {
      const t = i / N, u = 1 - t;
      const x = u * u * o.x0 + 2 * u * t * o.cx + t * t * o.x1;
      const y = u * u * o.y0 + 2 * u * t * o.cy + t * t * o.y1;
      let dx = 2 * u * (o.cx - o.x0) + 2 * t * (o.x1 - o.cx);
      let dy = 2 * u * (o.cy - o.y0) + 2 * t * (o.y1 - o.cy);
      const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
      const nx = -dy, ny = dx;
      if (i === 0) litSide = (nx * LX + ny * LY) >= 0 ? 1 : -1;
      const w = (o.w0 + (o.w1 - o.w0) * t) / 2;
      const j = 1 + (rng() - 0.5) * 0.12;
      left.push([x + nx * w * j, y + ny * w * j]);
      right.push([x - nx * w * j, y - ny * w * j]);
      const hw = 0.42 + (rng() - 0.5) * 0.25;
      hiOut.push([x + litSide * nx * w * 0.92, y + litSide * ny * w * 0.92]);
      hiIn.push([x + litSide * nx * w * (0.92 - hw * 1.8), y + litSide * ny * w * (0.92 - hw * 1.8)]);
      shIn.push([x - litSide * nx * w * 0.45, y - litSide * ny * w * 0.45]);
    }
    const poly = (a, b, col) => {
      g.beginPath();
      g.moveTo(PX(a[0][0]), PY(a[0][1]));
      for (const p of a) g.lineTo(PX(p[0]), PY(p[1]));
      for (let i = b.length - 1; i >= 0; i--) g.lineTo(PX(b[i][0]), PY(b[i][1]));
      g.closePath();
      g.fillStyle = col;
      g.fill();
    };
    const line = (a, w) => {
      g.beginPath();
      g.moveTo(PX(a[0][0]), PY(a[0][1]));
      for (const p of a) g.lineTo(PX(p[0]), PY(p[1]));
      g.lineWidth = w; g.strokeStyle = TREE_COLORS.ink; g.lineCap = 'round'; g.lineJoin = 'round'; g.stroke();
    };
    const wpx = o.w0 * k;
    g.fillStyle = wpx < 3 ? TREE_COLORS.dark : TREE_COLORS.base;
    g.beginPath(); g.arc(PX(o.x0), PY(o.y0), o.w0 * k / 2, 0, Math.PI * 2); g.fill();
    if (wpx < 3) { poly(left, right, TREE_COLORS.dark); return; }
    poly(left, right, TREE_COLORS.base);
    const shadowEdge = litSide > 0 ? right : left;
    poly(shadowEdge, shIn, TREE_COLORS.dark);
    poly(hiOut, hiIn, wpx > 10 ? TREE_COLORS.mid : TREE_COLORS.hi);
    if (wpx > 10) {
      const rimIn = hiOut.map((p, i) => [p[0] + (hiIn[i][0] - p[0]) * 0.45, p[1] + (hiIn[i][1] - p[1]) * 0.45]);
      poly(hiOut, rimIn, TREE_COLORS.hi);
    }
    if (wpx > 18) {
      const rim2 = hiOut.map((p, i) => [p[0] + (hiIn[i][0] - p[0]) * 0.14, p[1] + (hiIn[i][1] - p[1]) * 0.14]);
      poly(hiOut, rim2, TREE_COLORS.rim);
      // bark: ink strokes along the grain, gathered into one stroke per branch
      const bark = new Path2D();
      const nStroke = Math.floor(lenPx / 8);
      for (let i = 0; i < nStroke; i++) {
        const t = rng(), u = 1 - t;
        const x = u * u * o.x0 + 2 * u * t * o.cx + t * t * o.x1;
        const y = u * u * o.y0 + 2 * u * t * o.cy + t * t * o.y1;
        let dx = 2 * u * (o.cx - o.x0) + 2 * t * (o.x1 - o.cx), dy = 2 * u * (o.cy - o.y0) + 2 * t * (o.y1 - o.cy);
        const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
        const w = (o.w0 + (o.w1 - o.w0) * t) / 2;
        const off = (rng() * 2 - 1) * w * 0.75;
        const L = (0.008 + rng() * 0.02) * s;
        const bx = x - dy * off, by = y + dx * off;
        bark.moveTo(PX(bx), PY(by));
        bark.lineTo(PX(bx + dx * L + (rng() - 0.5) * 0.003 * s), PY(by + dy * L));
      }
      g.strokeStyle = 'rgba(25,14,9,0.78)'; g.lineCap = 'round'; g.lineWidth = Math.max(1, wpx * 0.05);
      g.stroke(bark);
      // long cracks, a knot or two, lichen
      const cracks = new Path2D(), knots = new Path2D(), knotHi = new Path2D(), lichen = new Path2D();
      for (let i = 0; i < Math.floor(lenPx / 40); i++) {
        let t = 0.1 + rng() * 0.8, side = (rng() * 2 - 1) * 0.5;
        const pts = [];
        for (let j = 0; j < 5; j++, t += 0.025 + rng() * 0.02) {
          const uu = 1 - t, x = uu * uu * o.x0 + 2 * uu * t * o.cx + t * t * o.x1, y = uu * uu * o.y0 + 2 * uu * t * o.cy + t * t * o.y1;
          let dx = 2 * uu * (o.cx - o.x0) + 2 * t * (o.x1 - o.cx), dy = 2 * uu * (o.cy - o.y0) + 2 * t * (o.y1 - o.cy);
          const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
          const w = (o.w0 + (o.w1 - o.w0) * t) / 2;
          side += (rng() - 0.5) * 0.12;
          pts.push([x - dy * side * w, y + dx * side * w]);
        }
        cracks.moveTo(PX(pts[0][0]), PY(pts[0][1]));
        for (const q of pts) cracks.lineTo(PX(q[0]), PY(q[1]));
      }
      for (let i = 0; i < Math.min(3, Math.floor(lenPx / 90)); i++) {
        const t = 0.15 + rng() * 0.7, uu = 1 - t;
        const x = uu * uu * o.x0 + 2 * uu * t * o.cx + t * t * o.x1, y = uu * uu * o.y0 + 2 * uu * t * o.cy + t * t * o.y1;
        const kw = (o.w0 + (o.w1 - o.w0) * t) * k * (0.12 + rng() * 0.08), off = (rng() - 0.5) * (o.w0 + (o.w1 - o.w0) * t) * k * 0.5;
        const ang = Math.atan2(-(o.y1 - o.y0), o.x1 - o.x0);
        knotHi.moveTo(PX(x) + off + kw * 1.35, PY(y)); knotHi.ellipse(PX(x) + off, PY(y), kw * 1.35, kw * 0.75, ang, 0, 6.283);
        knots.moveTo(PX(x) + off + kw, PY(y)); knots.ellipse(PX(x) + off, PY(y), kw, kw * 0.5, ang, 0, 6.283);
      }
      for (let i = 0; i < Math.floor(lenPx / 6); i++) {
        const t = rng() * (o.depth === 0 ? 0.6 : 0.4), uu = 1 - t;
        const x = uu * uu * o.x0 + 2 * uu * t * o.cx + t * t * o.x1, y = uu * uu * o.y0 + 2 * uu * t * o.cy + t * t * o.y1;
        const w = (o.w0 + (o.w1 - o.w0) * t) / 2, off = (rng() * 2 - 1) * w * 0.8, rr = Math.max(0.5, wpx * (0.008 + rng() * 0.012));
        lichen.moveTo(PX(x + off) + rr, PY(y)); lichen.arc(PX(x + off), PY(y + (rng() - 0.5) * w), rr, 0, 6.283);
      }
      g.strokeStyle = 'rgba(20,11,7,0.85)'; g.lineWidth = Math.max(0.8, wpx * 0.035); g.stroke(cracks);
      g.fillStyle = 'rgba(200,140,90,0.55)'; g.fill(knotHi);
      g.fillStyle = TREE_COLORS.ink; g.fill(knots);
      g.fillStyle = 'rgba(150,170,140,0.55)'; g.fill(lichen);
    }
    const iw = Math.max(0.8, Math.min(2.4, wpx * 0.075));
    line(left, iw); line(right, iw);
  }

  // root flare (inked)
  const flare = new Path2D();
  // (the trunk leans left, so the flare meets it a little left of centre: no corner may poke out beside it)
  flare.moveTo(PX(-0.078 * s), PY(-0.02 * s));
  flare.bezierCurveTo(PX(-0.044 * s), PY(-0.005 * s), PX(-0.031 * s), PY(0.02 * s), PX(-0.03 * s), PY(0.06 * s));
  flare.lineTo(PX(0.014 * s), PY(0.06 * s));
  flare.bezierCurveTo(PX(0.02 * s), PY(0.02 * s), PX(0.036 * s), PY(-0.005 * s), PX(0.078 * s), PY(-0.02 * s));
  flare.lineTo(PX(0.07 * s), PY(-0.06 * s)); flare.lineTo(PX(-0.07 * s), PY(-0.06 * s));
  flare.closePath();
  g.fillStyle = TREE_COLORS.base; g.fill(flare);
  g.lineWidth = Math.max(1, k * 0.0016 * s); g.strokeStyle = TREE_COLORS.ink; g.stroke(flare);

  const fr = 0.0033 * s;
  const paintBlossom = (m, back) => {
    const pal = back ? PAL.blossomBack : PAL.blossom;
    const outline = paintClumpMass(V, rng, m, pal, {
      flat: 0.22, h: 0.18, hatch: back ? 0.5 : 0.8, breaks: 0.22, clump: m.small ? 0.42 : 0.27,
      flowers: fr * (back ? 0.85 : 1), flowersPerClump: 5, ink: 0.85, lift: back ? 0.62 : 0.95, maxFlowers: back ? 100 : 170,
      stipple: back ? 0.8 : 0.5,
    });
    edgeBlossoms(V, rng, outline, m, fr * (back ? 0.85 : 1), m.small ? 3 : back ? 5 : 9);
    if (!back && !m.small) leafTicks(V, rng, outline, 3 + ((rng() * 4) | 0), 0.009 * s);
  };
  const back = masses.filter(m => m.z < 0.36).sort((a, b) => b.y - a.y);
  const front = masses.filter(m => m.z >= 0.36).sort((a, b) => b.y - a.y);
  for (const m of back) paintBlossom(m, true);
  yield;
  segs.sort((a, b) => b.w0 - a.w0);
  for (const o of segs) drawBranch(o);
  yield;
  const half = front.length >> 1;
  for (let i = 0; i < front.length; i++) { paintBlossom(front[i], false); if (i === half) yield; }
  grainOver(V, 0.5);

  const curve = (o) => ({ x0: o.x0, y0: o.y0, cx: o.cx, cy: o.cy, x1: o.x1, y1: o.y1, w0: o.w0, w1: o.w1, depth: o.depth });
  return {
    canvas: V.c,
    rect: V.rect,                                    // tree units (relative to the base)
    pivotUv: [(0 - V.rect[0]) / V.rect[2], (0 - V.rect[1]) / V.rect[3]],
    clusters: front.map(m => [m.x, m.y, m.rx]),
    env,
    // the painted geometry, for whatever lives on the tree: branches (quadratic curves with their widths,
    // the trunk first) and the front blossom masses in the order they were painted (later ones cover earlier)
    geo: { trunk: curve(trunk), branches: segs.filter(o => o !== trunk && o.w0 > 0.006 * s).map(curve), front: front.map(m => ({ x: m.x, y: m.y, rx: m.rx, ry: m.ry })) },
  };
}

/* ---- boy.js ---- */
/* =====================================================================
   boy.js — the character, drawn as SVG from a skeleton, then rasterized once
   into textures (eyes open, eyes closed for the blink, and the moonlit rim).
   Char units (CU): ground at y = 0, SVG y-down, hip joint at (0,-40), facing left.
   Sitting height ≈ 395 CU (ground → top of hair).
   ===================================================================== */

const BOY_SIT_CU = 395;
const BOY_VIEW = [-480, -430, 840, 452];   // viewBox x, y, w, h (CU)

const Boy = (() => {
  const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
  const mul = (a, k) => [a[0] * k, a[1] * k];
  const nrm = (a) => { const l = Math.hypot(a[0], a[1]) || 1; return [a[0] / l, a[1] / l]; };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
  const perp = (a) => [-a[1], a[0]];
  const lerpP = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const f = (n) => (Math.round(n * 10) / 10).toString();
  const LIGHT = nrm([-0.55, -0.83]);          // toward the sun/moon (upper-left)

  function smooth(pts, closed = true, k = 1) {
    const n = pts.length;
    const P = (i) => closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))];
    let d = `M${f(pts[0][0])},${f(pts[0][1])}`;
    const segs = closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
      const c1 = [p1[0] + (p2[0] - p0[0]) / 6 * k, p1[1] + (p2[1] - p0[1]) / 6 * k];
      const c2 = [p2[0] - (p3[0] - p1[0]) / 6 * k, p2[1] - (p3[1] - p1[1]) / 6 * k];
      d += `C${f(c1[0])},${f(c1[1])} ${f(c2[0])},${f(c2[1])} ${f(p2[0])},${f(p2[1])}`;
    }
    return closed ? d + 'Z' : d;
  }
  // outline around a chain of joints with per-joint radii
  function limb(joints, radii) {
    const n = joints.length, A = [], B = [];
    for (let i = 0; i < n; i++) {
      const dir = nrm(sub(joints[Math.min(n - 1, i + 1)], joints[Math.max(0, i - 1)]));
      const nn = perp(dir);
      A.push(add(joints[i], mul(nn, radii[i])));
      B.push(sub(joints[i], mul(nn, radii[i])));
    }
    const dEnd = nrm(sub(joints[n - 1], joints[n - 2])), dStart = nrm(sub(joints[0], joints[1]));
    const capE = [add(add(joints[n - 1], mul(dEnd, radii[n - 1] * 0.75)), mul(perp(dEnd), radii[n - 1] * 0.55)),
                  add(joints[n - 1], mul(dEnd, radii[n - 1] * 0.95)),
                  add(add(joints[n - 1], mul(dEnd, radii[n - 1] * 0.75)), mul(perp(dEnd), -radii[n - 1] * 0.55))];
    const capS = [add(add(joints[0], mul(dStart, radii[0] * 0.75)), mul(perp(dStart), -radii[0] * 0.55)),
                  add(joints[0], mul(dStart, radii[0] * 0.95)),
                  add(add(joints[0], mul(dStart, radii[0] * 0.75)), mul(perp(dStart), radii[0] * 0.55))];
    const pts = [...A, ...capE, ...B.slice().reverse(), ...capS];
    // the side facing the light, for rim light
    const mid = Math.floor(n / 2);
    const nMid = perp(nrm(sub(joints[n - 1], joints[0])));
    const litA = dot(nMid, LIGHT) > 0;
    void mid;
    return { d: smooth(pts), lit: litA ? A : B, joints, radii };
  }
  // hard-stop gradient across a limb (cel shading toward the light)
  let gid = 0;
  function celGrad(defs, joints, r, lit, shade, cut = 0.55) {
    const a = joints[0], b = joints[joints.length - 1];
    const m = lerpP(a, b, 0.5);
    let nn = perp(nrm(sub(b, a)));
    if (dot(nn, LIGHT) < 0) nn = mul(nn, -1);
    const p1 = add(m, mul(nn, r)), p2 = sub(m, mul(nn, r));
    const id = 'bg' + (gid++);
    defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${f(p1[0])}" y1="${f(p1[1])}" x2="${f(p2[0])}" y2="${f(p2[1])}">` +
      `<stop offset="0" stop-color="${lit}"/><stop offset="${cut}" stop-color="${lit}"/>` +
      `<stop offset="${cut + 0.08}" stop-color="${shade}"/><stop offset="1" stop-color="${shade}"/></linearGradient>`);
    return `url(#${id})`;
  }
  function lock(root, tip, w, bend) {
    const d = sub(tip, root), L = Math.hypot(d[0], d[1]);
    const dir = nrm(d), nn = perp(dir);
    const mid = add(lerpP(root, tip, 0.5), mul(nn, bend * L));
    const r1 = add(root, mul(nn, w / 2)), r2 = sub(root, mul(nn, w / 2));
    const m1 = add(mid, mul(nn, w * 0.28)), m2 = sub(mid, mul(nn, w * 0.28));
    return `M${f(r1[0])},${f(r1[1])}Q${f(m1[0])},${f(m1[1])} ${f(tip[0])},${f(tip[1])}Q${f(m2[0])},${f(m2[1])} ${f(r2[0])},${f(r2[1])}Z`;
  }

  const C = {
    ink: '#1a1c2e', skin: '#eab894', skinS: '#c98a68', blush: '#ec8a80',
    hair: '#16171f', hairHi: '#4d62ad', shirt: '#f6f8fd', shirtS: '#b4c3ec', shirtD: '#8c9ed6',
    pants: '#2c3a6c', pantsS: '#1b2548', pantsHi: '#4a5d9a',
    shoe: '#f5f6f9', shoeS: '#c5cde2', sole: '#e2e4eb', accent: '#3e5bd6',
    grass: '#86bd52', grassHi: '#bfe07a', grassD: '#4f8c3e',
  };

  // opts: { w, h } pixel size · blink: eyes shut · rimOnly: just the moonlight rim strokes
  function build(opts = {}) {
    gid = 0;
    const defs = [], back = [], mid = [], front = [], top = [], grass = [], rims = [];
    const P = (d, fill, sw = 3, extra = '') => `<path d="${d}" fill="${fill}" stroke="${C.ink}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round" ${extra}/>`;
    const S_ = (d, sw = 2, extra = '') => `<path d="${d}" fill="none" stroke="${C.ink}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" ${extra}/>`;

    /* ---------- skeleton ---------- */
    const deg = Math.PI / 180;
    const H = [0, -40];
    const lean = 28 * deg;
    const u = [Math.sin(lean), -Math.cos(lean)], fw = [-Math.cos(lean), -Math.sin(lean)];
    const T = (a, b) => add(H, add(mul(u, a), mul(fw, b)));
    const collarF = T(243, 14), collarB = T(244, -14);
    const Nb = lerpP(collarF, collarB, 0.5);
    const nd = [Math.sin(38 * deg), -Math.cos(38 * deg)];
    const Nt = add(Nb, mul(nd, 27));
    const Sh = T(222, -8);
    const headTilt = 46;

    /* ---------- contact shadow ---------- */
    back.push(`<ellipse cx="-70" cy="1" rx="270" ry="13" fill="#15301f" opacity="0.32" filter="url(#bSoft)"/>`);

    /* ---------- far leg + shoe (in shade) ---------- */
    const Hf = [-6, -38], Kf = [-178, -50], Af = [-350, -34];
    const farThigh = limb([Hf, lerpP(Hf, Kf, 0.5), Kf], [29, 27, 22]);
    const farShin = limb([Kf, lerpP(Kf, Af, 0.4), Af], [21, 20, 15]);
    back.push(P(farShin.d, C.pantsS));
    back.push(P(farThigh.d, C.pantsS));
    back.push(shoe(Af, 62, true, true));

    /* ---------- far arm (behind the torso) ---------- */
    const Sf = add(Sh, [12, -5]), Wf = [258, -16];
    const Ef = add(lerpP(Sf, Wf, 0.526), [3, -2]);
    const cuffF = lerpP(Ef, Wf, 0.36);
    back.push(P(limb([cuffF, Wf], [10, 8.5]).d, C.skinS));
    back.push(hand(Wf, true));
    back.push(P(limb([Sf, Ef, cuffF], [20, 16.5, 15]).d, C.shirtD));

    /* ---------- torso (shirt) ---------- */
    const torsoPts = [
      T(-14, -52), T(28, -50), T(72, -43), T(122, -45), T(172, -51), T(207, -46), T(232, -30), T(245, -12),
      T(244, 12), T(230, 36), T(200, 51), T(160, 55), T(110, 53), T(60, 53), T(18, 56), T(-6, 34), T(-22, -12),
    ];
    const torsoFill = celGrad(defs, [T(120, 0), T(121, 0)], 1, C.shirt, C.shirtS, 0.5);
    void torsoFill;
    // gradient across the torso: front/chest lit, back in shade
    const tg = 'bg' + (gid++);
    const tg1 = T(150, 52), tg2 = T(150, -50);
    defs.push(`<linearGradient id="${tg}" gradientUnits="userSpaceOnUse" x1="${f(tg1[0])}" y1="${f(tg1[1])}" x2="${f(tg2[0])}" y2="${f(tg2[1])}">` +
      `<stop offset="0" stop-color="${C.shirt}"/><stop offset="0.46" stop-color="${C.shirt}"/><stop offset="0.54" stop-color="${C.shirtS}"/>` +
      `<stop offset="0.9" stop-color="${C.shirtS}"/><stop offset="1" stop-color="${C.shirtD}"/></linearGradient>`);
    mid.push(P(smooth(torsoPts), `url(#${tg})`, 3.2));
    // shirt folds
    mid.push(S_(smooth([T(60, -40), T(95, -18), T(118, -6)], false), 1.8, 'opacity=".7"'));
    mid.push(S_(smooth([T(26, -44), T(48, -20), T(58, 2)], false), 1.6, 'opacity=".6"'));
    mid.push(S_(smooth([T(170, 40), T(196, 26), T(214, 8)], false), 1.5, 'opacity=".55"'));
    rims.push(smooth([T(244, 12), T(230, 36), T(200, 51), T(160, 55), T(110, 53)], false));

    /* ---------- near arm ---------- */
    const Sn = add(Sh, [-2, 6]), Wn = [238, -15];
    const En = add(lerpP(Sn, Wn, 0.526), [2.6, -1.6]);
    const cuffN = lerpP(En, Wn, 0.36);
    const fore = limb([cuffN, lerpP(cuffN, Wn, 0.5), Wn], [10.5, 9.8, 8.5]);
    mid.push(P(fore.d, celGrad(defs, [cuffN, Wn], 10, C.skin, C.skinS, 0.5)));
    mid.push(hand(Wn, false));
    const sleeve = limb([Sn, lerpP(Sn, En, 0.5), En, cuffN], [21, 19.5, 17, 15.5]);
    mid.push(P(sleeve.d, celGrad(defs, [Sn, cuffN], 20, C.shirt, C.shirtS, 0.5)));
    // rolled cuff
    const cd = nrm(sub(Wn, En)), cn = perp(cd);
    const c0 = sub(cuffN, mul(cd, 7));
    mid.push(P(smooth([add(c0, mul(cn, 17)), add(cuffN, mul(cn, 17.5)), add(add(cuffN, mul(cd, 3)), mul(cn, 15)), add(add(cuffN, mul(cd, 3)), mul(cn, -15)), add(cuffN, mul(cn, -17.5)), add(c0, mul(cn, -17))]), C.shirt, 2.6));
    mid.push(S_(smooth([lerpP(Sn, En, 0.3), add(lerpP(Sn, En, 0.55), mul(perp(nrm(sub(En, Sn))), 6)), lerpP(Sn, En, 0.8)], false), 1.5, 'opacity=".55"'));
    rims.push(smooth(sleeve.lit.slice(0, 3), false));

    /* ---------- near leg (knee up) ---------- */
    const Hn = [-22, -46], Kn = [-128.6, -193.2], An = [-217.8, -25.4];
    const shin = limb([Kn, lerpP(Kn, An, 0.3), lerpP(Kn, An, 0.7), An], [21, 22, 17, 15.5]);
    const thigh = limb([Hn, lerpP(Hn, Kn, 0.4), Kn], [33, 30, 22.5]);
    front.push(P(shin.d, celGrad(defs, [Kn, An], 20, C.pants, C.pantsS, 0.5)));
    front.push(shoe(An, 0, false));
    // pants hem over the shoe
    const hd = nrm(sub(An, Kn)), hn = perp(hd);
    front.push(P(smooth([add(sub(An, mul(hd, 14)), mul(hn, 15.5)), add(add(An, mul(hd, 1)), mul(hn, 17)), add(add(An, mul(hd, 3)), mul(hn, -17)), add(sub(An, mul(hd, 14)), mul(hn, -15.5))]), C.pantsS, 2.4));
    front.push(P(thigh.d, celGrad(defs, [Hn, Kn], 30, C.pants, C.pantsS, 0.52)));
    front.push(S_(smooth([lerpP(Hn, Kn, 0.55), add(lerpP(Hn, Kn, 0.78), [6, 10]), add(Kn, [16, 14])], false), 1.6, 'opacity=".6"'));
    front.push(S_(smooth([add(Kn, [-8, 30]), add(lerpP(Kn, An, 0.32), [4, 2]), add(lerpP(Kn, An, 0.36), [16, 6])], false), 1.5, 'opacity=".55"'));
    rims.push(smooth(thigh.lit, false));
    rims.push(smooth(shin.lit.slice(0, 3), false));

    /* ---------- neck + collar ---------- */
    const neck = limb([Nb, lerpP(Nb, Nt, 0.5), Nt], [16, 15, 14.5]);
    top.push(P(neck.d, celGrad(defs, [Nb, Nt], 15, C.skin, C.skinS, 0.42), 2.8));
    // standing collar band behind the neck, and the open front point
    top.push(P(smooth([T(238, -26), add(collarB, mul(nd, 13)), add(add(collarB, mul(nd, 12)), mul(perp(nd), 7)), add(collarB, mul(perp(nd), 6)), T(236, -12)]), C.shirtS, 2.3));
    top.push(P(smooth([add(collarF, mul(nd, 4)), T(226, 30), T(210, 33), T(230, 16)]), C.shirt, 2.3));

    /* ---------- head (built facing left, then tilted back to the sky) ---------- */
    top.push(`<g transform="translate(${f(Nt[0])} ${f(Nt[1])}) rotate(${headTilt}) scale(1.13)"><g class="boy__head">${head(defs)}</g></g>`);

    /* ---------- grass in front, so he sits in it ---------- */
    const tufts = [[-30, 20, 10], [40, 17, 8], [150, 15, 7], [276, 20, 10], [330, 15, 7], [-190, 17, 8], [-300, 18, 10], [-380, 16, 8], [-430, 13, 7]];
    let g = '';
    let seed = 3;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (const [x, h, n] of tufts) {
      for (let i = 0; i < n; i++) {
        const bx = x + (rnd() - 0.5) * 34, bh = h * (0.55 + rnd() * 0.6), lean2 = 4 + rnd() * 8, w = 2 + rnd() * 2;
        const col = rnd() < 0.35 ? C.grassHi : rnd() < 0.5 ? C.grass : C.grassD;
        const inked = col === C.grassD ? ` stroke="#264a24" stroke-width="0.9" stroke-linejoin="round"` : '';
        g += `<path d="M${f(bx - w)},3Q${f(bx + lean2 * 0.4)},${f(-bh * 0.6)} ${f(bx + lean2)},${f(-bh)}Q${f(bx + lean2 * 0.3 + w * 0.3)},${f(-bh * 0.5)} ${f(bx + w)},3Z" fill="${col}"${inked}/>`;
      }
    }
    grass.push(`<g class="boy__grass">${g}</g>`);

    /* ---------- moonlight rim (night) ---------- */
    const rimHead = `<g transform="translate(${f(Nt[0])} ${f(Nt[1])}) rotate(${headTilt}) scale(1.13)">` +
      `<path d="M-30,-66C-38,-56 -40,-44 -40,-37C-39,-31 -42,-24 -50,-12C-46,-6 -43,-4 -42.5,0C-40,4 -41,8 -37,13" fill="none"/></g>`;
    const rimSvg = rims.map(d => `<path d="${d}" fill="none"/>`).join('') + rimHead;

    const size = opts.w ? ` width="${opts.w}" height="${opts.h}" preserveAspectRatio="none"` : '';
    const body = opts.rimOnly
      ? `<g stroke="#d6e4ff" stroke-width="3.6" stroke-linecap="round" filter="url(#bRim)">${rimSvg}</g>`
      : `<g>${back.join('')}</g><g>${mid.join('')}${top.join('')}</g><g>${front.join('')}</g>${grass.join('')}`;
    return `<svg viewBox="${BOY_VIEW.join(' ')}"${size} xmlns="http://www.w3.org/2000/svg">
<defs>
  <filter id="bSoft" x="-20%" y="-200%" width="140%" height="500%"><feGaussianBlur stdDeviation="7"/></filter>
  <filter id="bRim" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="1.6"/></filter>
  ${defs.join('\n  ')}
</defs>
${body}
</svg>`;

    /* ---------- parts ---------- */
    function shoe(A, rot, shaded, snap) {
      const base = shaded ? C.shoeS : C.shoe;
      const pts = [[20, -12], [-6, -16], [-30, -10], [-55, -3], [-76, 8], [-84, 18], [-82, 25.4], [-40, 26], [20, 26], [29, 15], [26, -2]];
      const sole = [[-84, 18], [-82, 25.4], [-40, 26.4], [21, 26.4], [29, 18], [20, 19.5], [-40, 19], [-78, 16]];
      const A0 = A;
      const tr = (p) => {
        const c = Math.cos(rot * Math.PI / 180), s = Math.sin(rot * Math.PI / 180);
        return [A0[0] + p[0] * c - p[1] * s, A0[1] + p[0] * s + p[1] * c];
      };
      let up = pts.map(tr), so = sole.map(tr);
      if (snap) {   // rest the lowest point of the sole on the ground
        const maxY = Math.max(...up.map(p => p[1]), ...so.map(p => p[1]));
        const dy = 1 - maxY;
        up = up.map(p => [p[0], p[1] + dy]); so = so.map(p => [p[0], p[1] + dy]);
        A = [A[0], A[1] + dy];
      }
      let o = `<path d="${smooth(up)}" fill="${base}" stroke="${C.ink}" stroke-width="2.8" stroke-linejoin="round"/>`;
      o += `<path d="${smooth(so)}" fill="${C.sole}" stroke="${C.ink}" stroke-width="2.2" stroke-linejoin="round"/>`;
      const tr2 = (p) => { const q = tr(p); return snap ? [q[0], q[1] + (A[1] - A0[1])] : q; };
      const lace = [[-14, -10], [-24, -6], [-34, -2], [-44, 2]].map(tr2);
      for (const l of lace) o += `<path d="M${f(l[0] - 4)},${f(l[1] - 2)}l8,4" stroke="${C.ink}" stroke-width="1.6" stroke-linecap="round"/>`;
      const tab = [[18, -10], [27, -1], [28, 10], [20, 6]].map(tr2);
      o += `<path d="${smooth(tab)}" fill="${C.accent}"/>`;
      const stripe = [[-6, 2], [10, 12], [14, 16], [-10, 8]].map(tr2);
      o += `<path d="${smooth(stripe)}" fill="${C.accent}" opacity=".85"/>`;
      return `<g>${o}</g>`;
    }
    function hand(W, shaded) {
      const pts = [[-4, -9], [16, -11.5], [36, -9.5], [52, -6.5], [68, -3.5], [75, 3.5], [71, 12.5], [40, 14.5], [12, 14], [2, 10], [-4, 4]]
        .map(p => [W[0] + p[0], W[1] + p[1]]);
      let o = `<path d="${smooth(pts)}" fill="${shaded ? C.skinS : C.skin}" stroke="${C.ink}" stroke-width="2.6" stroke-linejoin="round"/>`;
      o += `<path d="M${f(W[0] + 40)},${f(W[1] - 3)}Q${f(W[0] + 54)},${f(W[1] - 1)} ${f(W[0] + 67)},${f(W[1] + 2)}" fill="none" stroke="${C.ink}" stroke-width="1.4" stroke-linecap="round" opacity=".8"/>`;
      o += `<path d="M${f(W[0] + 42)},${f(W[1] + 4)}Q${f(W[0] + 55)},${f(W[1] + 5)} ${f(W[0] + 66)},${f(W[1] + 8)}" fill="none" stroke="${C.ink}" stroke-width="1.3" stroke-linecap="round" opacity=".7"/>`;
      if (!shaded) o += `<path d="M${f(W[0] + 14)},${f(W[1] + 4)}Q${f(W[0] + 30)},${f(W[1] + 3)} ${f(W[0] + 44)},${f(W[1] + 10)}Q${f(W[0] + 30)},${f(W[1] + 12)} ${f(W[0] + 16)},${f(W[1] + 10)}Z" fill="${C.skinS}" stroke="${C.ink}" stroke-width="1.6" stroke-linejoin="round"/>`;
      return `<g>${o}</g>`;
    }
    function head(defs) {
      // skin: face + skull (skull mostly hidden by hair)
      const face = [[-24, -72], [-34, -60], [-39, -46], [-40, -37], [-38.5, -31], [-42, -24], [-50, -12], [-49.5, -8], [-43, -6], [-42.8, 0],
        [-39.5, 3], [-41, 6.5], [-37, 13], [-31, 18], [-18, 17.5], [-4, 9], [8, -4], [18, -24], [24, -44], [16, -66], [-4, -78]];
      const hg = 'bg' + (gid++);
      defs.push(`<linearGradient id="${hg}" gradientUnits="userSpaceOnUse" x1="-40" y1="-30" x2="20" y2="-20">` +
        `<stop offset="0" stop-color="${C.skin}"/><stop offset="0.55" stop-color="${C.skin}"/><stop offset="0.66" stop-color="${C.skinS}"/><stop offset="1" stop-color="${C.skinS}"/></linearGradient>`);
      let o = '';
      // back hair (behind the head)
      const backLocks = [
        [[30, -80], [66, -64], 24, 0.06], [[44, -62], [70, -40], 22, 0.05], [[46, -42], [62, -18], 20, 0.05], [[36, -22], [44, -2], 16, 0.02],
      ];
      for (const [r, t, w, b] of backLocks) o += `<path d="${lock(r, t, w, b)}" fill="${C.hair}" stroke="${C.ink}" stroke-width="4" stroke-linejoin="round"/>`;
      for (const [r, t, w, b] of backLocks) o += `<path d="${lock(r, t, w, b)}" fill="${C.hair}"/>`;
      o += `<path d="${smooth(face)}" fill="url(#${hg})" stroke="${C.ink}" stroke-width="2.8" stroke-linejoin="round"/>`;
      // jaw shadow + blush
      o += `<path d="M-30,18C-20,19 -6,12 4,-2C2,8 -8,16 -20,20Z" fill="${C.skinS}" opacity=".7"/>`;
      o += `<ellipse cx="-25" cy="-12" rx="8.5" ry="4.6" fill="${C.blush}" opacity=".55" filter="url(#bSoft)"/>`;
      // ear
      o += `<path d="M6,-36C16,-41 23,-31 21,-22C20,-13 14,-9 7,-12C10,-18 9,-28 6,-36Z" fill="${C.skin}" stroke="${C.ink}" stroke-width="2.2" stroke-linejoin="round"/>`;
      o += `<path d="M11,-30C15,-29 16,-23 13,-18" fill="none" stroke="${C.ink}" stroke-width="1.4" stroke-linecap="round" opacity=".8"/>`;
      // eye (open, looking up at the sky)
      o += `<g class="boy__eyeWrap" transform="translate(-31 -28) scale(1.22) translate(31 28)"><g class="boy__eye"${opts.blink ? ' transform="translate(-31 -27) scale(1 0.12) translate(31 27)"' : ''}>`;
      o += `<path d="M-26,-31.5Q-31,-28.5 -33.6,-24.6Q-30,-23.6 -27.2,-25.2Z" fill="#fbfbff"/>`;
      o += `<ellipse cx="-31.6" cy="-27.4" rx="2.9" ry="4.1" fill="#1b2140"/>`;
      o += `<ellipse cx="-31.9" cy="-25.6" rx="1.9" ry="1.9" fill="#4f6fc9" opacity=".75"/>`;
      o += `<circle cx="-32.6" cy="-29" r="1.05" fill="#fff"/>`;
      o += `<path d="M-24.5,-32.5Q-30.5,-33.5 -35.5,-26.8L-37.6,-25.2" fill="none" stroke="${C.ink}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>`;
      o += `<path d="M-33.4,-23.4Q-30.4,-22.4 -27.4,-23.8" fill="none" stroke="${C.ink}" stroke-width="1.1" stroke-linecap="round"/>`;
      o += `</g></g>`;
      o += `<path d="M-25,-41Q-32,-44 -39,-40.6" fill="none" stroke="${C.ink}" stroke-width="2.3" stroke-linecap="round"/>`;
      o += `<path d="M-45.5,-7.4Q-43.5,-5.6 -41.4,-7.2" fill="none" stroke="${C.ink}" stroke-width="1.2" stroke-linecap="round" opacity=".8"/>`;
      o += `<path d="M-41.6,2.6Q-39.6,3.8 -37.2,3" fill="none" stroke="${C.ink}" stroke-width="1.3" stroke-linecap="round"/>`;
      // hair mass: every clump stroked first, then all filled on top → ink only on the silhouette
      const cap = [[-32, -59], [-40, -73], [-31, -91], [-8, -101], [20, -99], [42, -86], [52, -64], [52, -42], [44, -22], [30, -8], [20, -10], [18, -26], [10, -42], [-8, -54], [-22, -57]];
      const clumps = [
        [[-34, -64], [-16, -102], 26, -0.1], [[-22, -82], [14, -112], 30, -0.08], [[-6, -95], [38, -108], 30, -0.07],
        [[10, -99], [58, -90], 28, -0.06], [[26, -92], [70, -68], 26, -0.05], [[40, -76], [70, -48], 22, -0.04],
        [[-10, -58], [18, -44], 18, 0.06], [[0, -68], [32, -54], 16, 0.05], [[-37, -72], [-50, -90], 15, -0.1],
      ];
      const hairShapes = [smooth(cap), ...clumps.map(([r, t, w, b]) => lock(r, t, w, b))];
      for (const d of hairShapes) o += `<path d="${d}" fill="${C.hair}" stroke="${C.ink}" stroke-width="4.4" stroke-linejoin="round"/>`;
      for (const d of hairShapes) o += `<path d="${d}" fill="${C.hair}"/>`;
      // strand lines + blue sheen on the lit (front/top) side
      const strand = '#2b3354';
      o += `<path d="M-14,-86Q8,-98 40,-92" fill="none" stroke="${strand}" stroke-width="1.6" stroke-linecap="round"/>`;
      o += `<path d="M8,-78Q30,-82 50,-66" fill="none" stroke="${strand}" stroke-width="1.5" stroke-linecap="round"/>`;
      o += `<path d="M28,-58Q42,-52 48,-36" fill="none" stroke="${strand}" stroke-width="1.4" stroke-linecap="round"/>`;
      o += `<path d="${lock([-33, -70], [-6, -99], 5, -0.12)}" fill="${C.hairHi}" opacity=".9"/>`;
      o += `<path d="${lock([-24, -64], [4, -90], 4, -0.1)}" fill="${C.hairHi}" opacity=".7"/>`;
      o += `<path d="${lock([6, -95], [40, -98], 3.5, -0.08)}" fill="${C.hairHi}" opacity=".55"/>`;
      // flyaway strands (animated)
      const fly = [[[-18, -92], [-34, -108], 5, 0.14], [[10, -100], [6, -116], 4.5, -0.15], [[34, -90], [48, -104], 4.5, 0.14], [[54, -60], [70, -64], 4, -0.1]];
      fly.forEach(([r, t, w, b], i) => {
        o += `<path class="boy__fly" data-rx="${r[0]}" data-ry="${r[1]}" data-i="${i}" d="${lock(r, t, w, b)}" fill="${C.hair}" stroke="${C.ink}" stroke-width="1.6" stroke-linejoin="round"/>`;
      });
      return o;
    }
  }
  // SVG → canvas at `scale` px per CU (an <img> from a blob: URL is allowed by the site's CSP)
  function raster(opts, scale) {
    const w = Math.max(2, Math.ceil(BOY_VIEW[2] * scale)), h = Math.max(2, Math.ceil(BOY_VIEW[3] * scale));
    const url = URL.createObjectURL(new Blob([build(Object.assign({ w, h }, opts))], { type: 'image/svg+xml' }));
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        resolve(c);
      };
      img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
      img.src = url;
    });
  }
  return { build, raster };
})();

/* ---- fx.js ---- */
/* =====================================================================
   fx.js — blossom petals (day & night), fireflies (night), the engine's steam, a flock of birds now
   and then (by day), and the breeze under the title: tapered ribbons of air combed left → right.
   Particles are simulated in scene units and drawn by the GPU as instanced sprites.
   Instance layout (8 floats): x, y, size, rotation, alpha, atlas cell, flipY, mode.
   The wind blows left → right everywhere: grass, petals, steam and the breeze agree.
   ===================================================================== */
const FX = {
  init() {
    this.petals = []; this.flies = []; this.steam = []; this.ribbons = []; this.birds = [];
    this.bufP = new Float32Array(256 * 8);
    this.bufF = new Float32Array(64 * 8);
    this.bufS = new Float32Array(256 * 8);
    this.bufB = new Float32Array(32 * 8);
    this.bufW = new Float32Array(2048 * 4);
    this.strips = [];
    this.pv = [0, 0]; this.pp = null;
    this.steamAcc = 0; this.puffNo = 0;
    this.nextGust = 0.3; this.nextFlock = 6 + Math.random() * 8;
  },
  resize(L) {
    this.L = L;
    const [bx, by] = L.treeBase || [L.trunkX, 0.1];
    this.src = (L.tree ? L.tree.clusters : []).filter(c => c[1] > 0.12 * L.treeS).map(([x, y, r]) => [bx + x, by + y, r]);
    this.petals = [];
    const n = Math.round(Math.min(36, 12 + L.A * 13));
    for (let i = 0; i < n; i++) this.petals.push(this.spawn(true));
    const nb = L.breeze ? (L.landscape ? 11 : 6) : 0;
    for (let i = 0; i < nb; i++) this.petals.push(this.spawnBreeze(true));
    this.flies = [];
    for (let i = 0; i < 16; i++) this.flies.push(this.spawnFly());
    this.steam = []; this.ribbons = []; this.birds = [];
    this.nextGust = 0.3;
  },
  spawn(initial) {
    const s = this.src[(Math.random() * this.src.length) | 0] || [this.L.A * 0.8, 0.5, 0.01];
    const p = {
      x: s[0] + (Math.random() - 0.5) * s[2] * 1.6, y: s[1] + (Math.random() - 0.7) * s[2],
      vx: 0.004 + Math.random() * 0.014, vy: -(0.009 + Math.random() * 0.016),
      rot: Math.random() * 6.283, vr: (Math.random() - 0.5) * 2.4,
      flip: Math.random() * 6.283, vf: 1.6 + Math.random() * 2.6,
      size: 0.0029 + Math.random() * 0.0031,
      delay: initial ? Math.random() * 6 : Math.random() * 2.5, life: initial ? 1 : 0, breeze: false,
    };
    if (initial) {   // pre-age some petals so the air isn't empty on load
      const age = Math.random() * 9;
      p.x += p.vx * age; p.y += p.vy * age;
      p.delay = Math.random() < 0.55 ? 0 : p.delay;
    }
    return p;
  },
  // petals carried in from the left by the breeze: they ride the current under the title, then settle
  spawnBreeze(initial) {
    const B = this.L.breeze;
    const p = {
      x: B.x0 - Math.random() * 0.05, y: B.y + (Math.random() - 0.5) * B.h,
      vx: 0.08 + Math.random() * 0.04, vy: 0,
      rot: Math.random() * 6.283, vr: (Math.random() - 0.5) * 4,
      flip: Math.random() * 6.283, vf: 3 + Math.random() * 3,
      size: 0.0025 + Math.random() * 0.0025,
      delay: initial ? Math.random() * 8 : 0.6 + Math.random() * 4, life: 0, breeze: true,
      bv: 0.08 + Math.random() * 0.05, ph: Math.random() * 6.283, lane: (Math.random() - 0.5) * B.h * 0.8,
    };
    if (initial && Math.random() < 0.5) { p.delay = 0; p.life = 1; p.x = B.x0 + Math.random() * (B.x1 - B.x0); p.y = B.y + p.lane; }
    return p;
  },
  spawnFly() {
    const L = this.L;
    const x0 = L.trunkX - 0.75 - Math.random() * 0.2, x1 = L.trunkX + 0.05;
    return { x: x0 + Math.random() * (x1 - x0), y: 0.06 + Math.random() * 0.22, ph: Math.random() * 100, sp: 0.15 + Math.random() * 0.3 };
  },
  pointer(x, y) {   // scene units
    if (this.pp) { this.pv[0] = this.pv[0] * 0.6 + (x - this.pp[0]) * 0.4; this.pv[1] = this.pv[1] * 0.6 + (y - this.pp[1]) * 0.4; }
    this.pp = [x, y];
  },

  /* One gust of air: 2–3 parallel ribbons on a shared path that draw themselves left → right under the
     title and, about half the time, curl up at the end into a brushed swirl (concentric, so the lines
     stay parallel through the turn). Each path is sampled once; every frame only the visible window
     [tail, head] of it is turned into a tapered triangle strip. */
  spawnGust() {
    const B = this.L.breeze;
    const n = 2 + (Math.random() < 0.4 ? 1 : 0);
    const span = (B.x1 - B.x0) * (0.5 + Math.random() * 0.4);
    const x0 = B.x0 + Math.random() * (B.x1 - B.x0 - span) * 0.7;
    const y0 = B.y + (Math.random() - 0.5) * B.h * 0.7;
    const amp = B.h * (0.2 + Math.random() * 0.3), cyc = 0.8 + Math.random() * 1.4, ph = Math.random() * 6.283;
    const rise = (Math.random() - 0.35) * B.h * 0.5;
    const curl = Math.random() < 0.55 ? B.h * (0.3 + Math.random() * 0.16) : 0;
    const turn = Math.PI * (1.3 + Math.random() * 0.5);
    const gap = B.h * (0.15 + Math.random() * 0.07);
    const v = 0.13 + Math.random() * 0.06, len = 0.1 + Math.random() * 0.1;
    const w = B.w * (0.8 + Math.random() * 0.4), a = 0.65 + Math.random() * 0.25;
    for (let i = 0; i < n; i++) {
      const dy = (i - (n - 1) / 2) * gap;
      this.ribbons.push(this.makeRibbon(x0 + (Math.random() - 0.5) * 0.02, x0 + span, y0, dy, amp, cyc, ph, rise, curl, turn,
        { v: v * (0.96 + Math.random() * 0.08), len: len * (0.85 + Math.random() * 0.3), w: w * (i === 1 ? 1 : 0.8), a, t: -(i * 0.07 + Math.random() * 0.08) }));
    }
  },
  makeRibbon(xs, xe, y0, dy, amp, cyc, ph, rise, curl, turn, r) {
    const pts = [];
    const N1 = 40;
    for (let j = 0; j <= N1; j++) {   // flat at both ends (sin² envelope), so the curl joins without a kink
      const u = j / N1, e = Math.sin(Math.PI * u);
      pts.push(xs + (xe - xs) * u, y0 + dy + rise * u * u * (3 - 2 * u) + amp * e * e * Math.sin(u * cyc * 6.283 + ph));
    }
    const R = curl - dy;            // shared centre: the lower line swings wider, the upper one tighter
    if (curl && R > 0.004) {
      const cx = xe, cy = y0 + rise + curl, N2 = 28;
      for (let j = 1; j <= N2; j++) {
        const u = j / N2, th = -Math.PI / 2 + turn * u, rr = R * (1 - 0.5 * u);
        pts.push(cx + rr * Math.cos(th), cy + rr * Math.sin(th));
      }
    }
    const n = pts.length / 2, cl = new Float32Array(n);
    for (let j = 1; j < n; j++) cl[j] = cl[j - 1] + Math.hypot(pts[2 * j] - pts[2 * j - 2], pts[2 * j + 1] - pts[2 * j - 1]);
    return Object.assign(r, { pts: new Float32Array(pts), cl, total: cl[n - 1] });
  },
  updateBreeze(dt, S, P) {
    const B = this.L.breeze;
    if (!B || REDUCED) { if (this.strips.length) { this.strips = []; P.setWind(this.bufW, 0, this.strips); } return; }
    this.nextGust -= dt * (1 + S.gust * 0.9);              // gusts come quicker when the wind picks up
    if (this.nextGust <= 0) {
      if (this.ribbons.length < 15) this.spawnGust();
      this.nextGust = 1.1 + Math.random() * 1.2;
    }
    const D = this.bufW, strips = this.strips, fg = S.fgOff, minW = 4 / P.pxPerUnit;
    const night = 1 - S.night * 0.35;
    strips.length = 0;
    let nv = 0;
    for (let i = 0; i < this.ribbons.length; i++) {
      const r = this.ribbons[i];
      r.t += dt;
      if (r.t <= 0) continue;
      const head = Math.min(r.total, r.v * r.t), tail = r.v * r.t - r.len;
      if (tail >= r.total) { this.ribbons.splice(i--, 1); continue; }
      const t0 = Math.max(0, tail), span = head - t0;
      if (span < 1e-4) continue;
      const M = Math.max(6, Math.min(36, Math.ceil(span / 0.005)));
      if (nv + M * 2 > 2048) break;
      const alpha = r.a * night * Math.min(1, r.t / 0.3) * Math.min(1, (r.total - tail) / (r.len * 0.7));
      const first = nv, pts = r.pts, cl = r.cl;
      let seg = 0;
      for (let j = 0; j < M; j++) {
        const u = j / (M - 1), s = t0 + span * u;
        while (seg < cl.length - 2 && cl[seg + 1] < s) seg++;
        const s0 = cl[seg], s1 = cl[seg + 1], f = s1 > s0 ? Math.min(1, (s - s0) / (s1 - s0)) : 0;
        const ax = pts[seg * 2], ay = pts[seg * 2 + 1], bx = pts[seg * 2 + 2], by = pts[seg * 2 + 3];
        let tx = bx - ax, ty = by - ay;
        const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
        // a brush stroke: pointed at both ends, fullest a little behind the head
        const prof = Math.pow(Math.sin(Math.PI * Math.pow(u, 0.75)), 0.7);
        const hw = Math.max(minW, r.w * prof) * 0.5, nx = -ty * hw, ny = tx * hw;
        const x = ax + (bx - ax) * f + fg[0], y = ay + (by - ay) * f + fg[1], al = alpha * Math.min(1, prof * 1.6);
        const o = nv * 4;
        D[o] = x + nx; D[o + 1] = y + ny; D[o + 2] = 1; D[o + 3] = al;
        D[o + 4] = x - nx; D[o + 5] = y - ny; D[o + 6] = -1; D[o + 7] = al;
        nv += 2;
      }
      strips.push([first, nv - first]);
    }
    P.setWind(D, nv, strips);
  },

  /* a small flock crosses the sky every half minute or so, by day: flapping, then gliding */
  spawnFlock() {
    const L = this.L, dir = Math.random() < 0.7 ? 1 : -1;
    const n = 4 + ((Math.random() * 4) | 0);
    const y0 = L.landscape ? 0.6 + Math.random() * 0.24 : 0.62 + Math.random() * 0.22, v = (0.05 + Math.random() * 0.025) * dir;
    for (let i = 0; i < n; i++) {
      const side = i % 2 ? 1 : -1, rank = Math.ceil(i / 2);      // a loose V behind the leader
      this.birds.push({
        x: (dir > 0 ? -0.05 : L.A + 0.05) - dir * (rank * 0.028 + Math.random() * 0.012),
        y: y0 + side * rank * 0.011 + (Math.random() - 0.5) * 0.008,
        vx: v * (0.95 + Math.random() * 0.1), t: -Math.random() * 0.3, seed: Math.random() * 6.283,
        ph: Math.random() * 6.283, hz: 3 + Math.random() * 2, flapping: Math.random() < 0.75, left: Math.random() * 1.5,
        size: 0.016 + Math.random() * 0.006, tilt: (Math.random() - 0.5) * 0.12,
      });
    }
  },
  updateBirds(dt, S, P) {
    const L = this.L;
    this.nextFlock -= dt;
    if (this.nextFlock <= 0) {
      this.nextFlock = 18 + Math.random() * 17;
      if (S.night < 0.3 && !this.birds.length && !REDUCED) this.spawnFlock();
    }
    const Bf = this.bufB, fade = Math.max(0, 1 - S.night * 2.5), mg = S.mgOff;
    let c = 0;
    for (let i = 0; i < this.birds.length; i++) {
      const b = this.birds[i];
      b.t += dt;
      if (b.t < 0) continue;
      b.x += b.vx * dt;
      if ((b.vx > 0 && b.x > L.A + 0.06) || (b.vx < 0 && b.x < -0.06) || fade <= 0) { this.birds.splice(i--, 1); continue; }
      b.left -= dt;
      if (b.left <= 0) { b.flapping = !b.flapping; b.left = b.flapping ? 1.2 + Math.random() * 1.6 : 0.8 + Math.random() * 1.4; }
      if (b.flapping) b.ph += dt * b.hz * 6.283;
      const o = c * 8;
      Bf[o] = b.x + mg[0] * 0.5; Bf[o + 1] = b.y + Math.sin(b.t * 1.1 + b.seed) * 0.004 + mg[1] * 0.5;
      Bf[o + 2] = b.size; Bf[o + 3] = b.tilt;
      Bf[o + 4] = 0.85 * fade * Math.min(1, b.t / 0.5);
      Bf[o + 5] = b.flapping && Math.sin(b.ph) > 0 ? 6 : 7; Bf[o + 6] = 1; Bf[o + 7] = 0;
      if (++c >= 32) break;
    }
    P.setParticles('birds', Bf, c);
  },

  update(dt, S, P) {
    const L = this.L, n = S.night, fg = S.fgOff, mg = S.mgOff, Bz = L.breeze;
    // ---- petals
    const wind = 0.012 + S.gust * 0.055;
    const pv = this.pv, pp = this.pp, B = this.bufP;
    let c = 0;
    for (let i = 0; i < this.petals.length; i++) {
      const p = this.petals[i];
      if (p.delay > 0) { p.delay -= dt; continue; }
      p.life += dt;
      if (p.breeze && p.x < Bz.x1) {          // riding the current under the title
        const yc = Bz.y + p.lane + Math.sin(p.x * 9 + p.ph + S.time * 0.8) * Bz.h * 0.3;
        p.vx += (p.bv * (1 + S.gust * 0.5) - p.vx) * Math.min(1, dt * 2);
        p.vy += ((yc - p.y) * 1.6 - p.vy) * Math.min(1, dt * 2.5);
      } else {                                 // falling, drifting downwind
        p.vx += (wind + Math.sin(S.time * 0.6 + p.y * 10.8) * 0.011 - p.vx) * Math.min(1, dt * 0.7);
        p.vy += (-0.018 - p.vy) * Math.min(1, dt * 0.4);
      }
      if (pp) {
        const dx = p.x - pp[0], dy = p.y - pp[1], d2 = dx * dx + dy * dy;
        if (d2 < 0.02) { const k = (1 - d2 / 0.02) * 2.2; p.vx += pv[0] * k; p.vy += pv[1] * k; }
      }
      p.x += (p.vx + Math.sin(S.time * 1.9 + p.flip) * 0.01) * dt;
      p.y += (p.vy + Math.cos(S.time * 1.4 + p.flip) * 0.0056) * dt;
      p.rot += p.vr * dt; p.flip += p.vf * dt;
      const gy = groundHeight(L.ground, p.x);
      if (p.x > L.A + 0.04 || p.x < -0.2 || p.y < gy - 0.004 || p.y > 1.1) { this.petals[i] = p.breeze ? this.spawnBreeze(false) : this.spawn(false); continue; }
      const fade = Math.min(1, p.life * 2) * Math.min(1, (p.y - gy + 0.004) / 0.033);
      const fl = Math.cos(p.flip), o = c * 8;
      B[o] = p.x + fg[0]; B[o + 1] = p.y + fg[1]; B[o + 2] = p.size * 2.8; B[o + 3] = -p.rot;
      B[o + 4] = 0.92 * fade; B[o + 5] = fl > 0 ? 0 : 1; B[o + 6] = Math.max(0.12, Math.abs(fl)); B[o + 7] = 0;
      if (++c >= 256) break;
    }
    P.setParticles('petals', B, c);
    // ---- fireflies
    c = 0;
    if (n > 0.02) {
      const F = this.bufF;
      for (const f of this.flies) {
        const t = S.time * f.sp + f.ph;
        const pulse = Math.pow(Math.max(0, Math.sin(S.time * (0.9 + f.sp) + f.ph * 3)), 3);
        const o = c * 8;
        F[o] = f.x + Math.sin(t * 1.3) * 0.029 + Math.sin(t * 0.37) * 0.044 + fg[0];
        F[o + 1] = f.y + Math.sin(t * 1.7 + 1) * 0.016 + Math.cos(t * 0.29) * 0.024 + fg[1];
        F[o + 2] = 0.02 + pulse * 0.016; F[o + 3] = 0;
        F[o + 4] = n * (0.15 + 0.85 * pulse); F[o + 5] = 2; F[o + 6] = 1; F[o + 7] = 1;
        c++;
      }
      P.setParticles('flies', F, c);
    } else P.setParticles('flies', this.bufF, 0);
    // ---- steam: puffs leave the chimney and hang in the air as the engine pulls away
    const T = S.train, H = L.via.trainH;
    if (T.emit && T.chimney) {
      this.steamAcc += dt;
      const every = 0.17;
      while (this.steamAcc > every) {
        this.steamAcc -= every;
        if (this.steam.length < 60) {
          const k = this.puffNo++;
          this.steam.push({
            x: T.chimney[0] + (Math.random() - 0.5) * H * 0.1, y: T.chimney[1], age: this.steamAcc,
            life: 2.8 + Math.random() * 0.9, s0: H * (0.45 + Math.random() * 0.15), s1: H * (2.0 + Math.random() * 0.9),
            vx: 0.001 + (Math.random() - 0.5) * 0.004, vy: 0.012 + Math.random() * 0.006,
            rot: Math.random() * 6.283, vr: (Math.random() - 0.5) * 0.5, cell: 3 + (k % 3),
          });
        }
      }
    } else this.steamAcc = 0;
    const SB = this.bufS;
    c = 0;
    for (let i = 0; i < this.steam.length; i++) {
      const p = this.steam[i];
      p.age += dt;
      if (p.age >= p.life) { this.steam.splice(i--, 1); continue; }
      const t = p.age / p.life, ease = 1 - Math.pow(1 - t, 2.2);
      p.x += (p.vx + wind * 0.15) * dt; p.y += p.vy * (1 - t * 0.6) * dt; p.rot += p.vr * dt;
      const o = c * 8;
      SB[o] = p.x + mg[0] + Math.sin(p.age * 1.3 + i) * H * 0.08; SB[o + 1] = p.y + mg[1];
      SB[o + 2] = p.s0 + (p.s1 - p.s0) * ease; SB[o + 3] = p.rot;
      SB[o + 4] = Math.min(1, p.age / 0.2) * Math.pow(1 - t, 1.3) * 0.95; SB[o + 5] = p.cell; SB[o + 6] = 1; SB[o + 7] = 0;
      if (++c >= 256) break;
    }
    P.setParticles('steam', SB, c);
    this.updateBreeze(dt, S, P);
    this.updateBirds(dt, S, P);
    this.pv[0] *= 0.9; this.pv[1] *= 0.9;
  },
};

/* ---- life.js ---- */
/* =====================================================================
   life.js — the tree is lived in. Songbirds (robins and white-eyes) perch on its branches and on top of
   the blossom: they look about, peck, hop and shake out their wings, chase each other round the crown,
   fly off and come back, and sleep there at night. A trail of ants runs up and down the trunk (the
   ones coming down carry bits of blossom home), and a ladybird and a beetle wander the bark.
   Perches and paths come from the tree's own painted geometry, and perched birds ride the same wind
   warp as the branch under them (Painter.swayAt mirrors the shader), so nothing slides.
   Everything is drawn as instanced sprites from the atlas, in one batch straight after the tree.
   ===================================================================== */
const BIRD_CELL = { idle: 0, peck: 1, crouch: 2, up: 3, down: 4, spread: 5, sleep: 6 };   // + 8 robin, + 16 white-eye
const FEET = 34 / 128;              // a bird's feet sit this far below the centre of its sprite
const ANT = 24, LADY = 26, LADY_OPEN = 27, BEETLE = 28;
const easeIO = (t) => t * t * (3 - 2 * t);
const clampTilt = (vx, vy) => Math.max(-0.45, Math.min(0.45, Math.atan2(vy, Math.abs(vx) + 1e-6) * 0.5));
const turnToward = (a, b, k) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k;

function quadAt(o, t) {             // point and unit tangent on a painted branch (a quadratic curve)
  const u = 1 - t;
  const dx = 2 * u * (o.cx - o.x0) + 2 * t * (o.x1 - o.cx), dy = 2 * u * (o.cy - o.y0) + 2 * t * (o.y1 - o.cy);
  const dl = Math.hypot(dx, dy) || 1;
  return [u * u * o.x0 + 2 * u * t * o.cx + t * t * o.x1, u * u * o.y0 + 2 * u * t * o.cy + t * t * o.y1, dx / dl, dy / dl];
}

/* Places a small bird can sit and be seen: the tops of branches where no blossom covers them, and the
   tops of blossom masses that nothing painted later hides. Tree space in, scene space out. */
function findPerches(geo, s, ox, oy, A) {
  const F = geo.front;
  const hidden = (x, y, from = 0, k = 1.12) => {
    for (let i = from; i < F.length; i++) { const m = F[i]; if (((x - m.x) / (m.rx * k)) ** 2 + ((y - m.y) / (m.ry * k)) ** 2 < 1) return true; }
    return false;
  };
  const cand = [];
  for (const o of geo.branches) {
    for (let t = 0.12; t <= 0.9; t += 0.04) {
      const [x, y, tx, ty] = quadAt(o, t);
      if (Math.abs(ty) > 0.5) continue;                          // steeper than 30°: nothing to stand on
      const w = o.w0 + (o.w1 - o.w0) * t;
      if (w < 0.0075 * s) continue;                               // too thin to hold a bird
      let nx = -ty, ny = tx;
      if (ny < 0) { nx = -nx; ny = -ny; }
      const px = x + nx * w * 0.4, py = y + ny * w * 0.4;         // on top of the branch
      if (hidden(px, py)) continue;
      cand.push({ x: px, y: py, kind: 'branch', score: 1 + w / (0.02 * s) + (hidden(px, py + 0.016 * s) ? 0 : 0.5) });
    }
  }
  F.forEach((m, i) => {
    if (m.rx < 0.05 * s) return;
    for (const f of [-0.35, 0, 0.35]) {
      const x = m.x + f * m.rx, y = m.y + m.ry * Math.sqrt(1 - f * f) * 0.8;   // a little into the flowers, never floating
      if (hidden(x, y, i + 1, 1.05) || hidden(x, y + 0.02 * s, i + 1, 1.05)) continue;
      cand.push({ x, y, kind: 'bloom', score: 0.9 });
    }
  });
  cand.sort((a, b) => b.score - a.score);
  const out = [], gap = 0.045 * s;
  for (const c of cand) {
    const X = ox + c.x, Y = oy + c.y;
    if (X < 0.03 || X > A - 0.03 || Y > 0.95) continue;
    if (out.some(p => Math.hypot(p.x - X, p.y - Y) < gap)) continue;
    out.push({ x: X, y: Y, kind: c.kind, bird: null });
    if (out.length >= 18) break;
  }
  return out;
}

const Life = {
  init() {
    this.buf = new Float32Array(256 * 8);
    this.birds = []; this.ants = []; this.crawlers = []; this.perches = [];
  },
  resize(L) {
    this.L = L;
    this.birds = []; this.ants = []; this.crawlers = []; this.perches = []; this.trunk = null;
    const geo = L.tree && L.tree.geo;
    if (!geo) return;
    const [ox, oy] = L.treeBase, s = L.treeS, k = Math.max(s, 0.85);
    this.perches = findPerches(geo, s, ox, oy, L.A);
    const T = geo.trunk;
    this.trunk = { x0: ox + T.x0, y0: oy + T.y0, cx: ox + T.cx, cy: oy + T.cy, x1: ox + T.x1, y1: oy + T.y1, w0: T.w0, w1: T.w1 };
    this.trunkLen = Math.hypot(T.x1 - T.x0, T.y1 - T.y0);
    this.birdSize = 0.058 * k; this.antSize = 0.012 * k; this.ladySize = 0.019 * k; this.beetleSize = 0.021 * k;
    const n = Math.min(L.landscape ? 4 : 3, this.perches.length);
    for (let i = 0; i < n; i++) {
      const b = { sp: i % 2, face: Math.random() < 0.5 ? 1 : -1, x: 0, y: 0, st: 'away', wait: 2 + i * 2, perch: null, pose: 'idle', poseT: 0, then: null,
        att: 0, tilt: 0, ph: Math.random() * 6.283, next: 1, stay: 4 + Math.random() * 9, hopT: 0, bob: 0 };
      if (i < n - 1) { const p = this.freePerch(); if (p) this.sit(b, p); }   // most are home already when the page opens
      this.birds.push(b);
    }
    for (let i = 0; i < 9; i++) {
      const up = i % 3 !== 2;
      this.ants.push({ dir: up ? 1 : -1, t: Math.random() * 0.9, ph: Math.random() * 6.283, sp: 0.85 + Math.random() * 0.35, pause: 0, wait: 0,
        carry: !up && Math.random() < 0.65, cool: 0, crumb: Math.random() * 6.283 });
    }
    this.crawlers.push({ kind: 'lady', t: 0.55, v: 0.35, hd: 0.4, sp: 0.0032, pause: 0, flyIn: 18 + Math.random() * 20, fly: null });
    this.crawlers.push({ kind: 'beetle', t: 0.24, v: 0.05, hd: -0.3, sp: 0.0022, pause: 1, flyIn: Infinity, fly: null });
  },

  /* ------------------------------ birds ------------------------------ */
  freePerch(near) {
    const free = this.perches.filter(p => !p.bird);
    if (!free.length) return null;
    if (near) {
      const close = free.filter(p => { const d = Math.hypot(p.x - near[0], p.y - near[1]); return d > 0.04 && d < 0.35; });
      if (close.length) return close[(Math.random() * close.length) | 0];
    }
    return free[(Math.random() * free.length) | 0];
  },
  sit(b, p) {
    b.perch = p; p.bird = b; b.x = p.x; b.y = p.y; b.st = 'perch'; b.att = 1; b.tilt = 0;
    b.pose = 'idle'; b.poseT = 0; b.then = null; b.next = 0.5 + Math.random() * 1.5; b.stay = 5 + Math.random() * 9;
  },
  // fly to (tx, ty) along an arc and settle on `land` (a perch), or vanish off-screen when there is none
  flyTo(b, tx, ty, land, speed, mode, airborne) {
    if (b.perch) { b.perch.bird = null; b.perch = null; }
    if (land) land.bird = b;
    const dx = tx - b.x, dy = ty - b.y, d = Math.hypot(dx, dy);
    let cx, cy;
    if (mode === 'return') { cx = tx + (b.x - tx) * 0.4; cy = ty + 0.1; }                       // swoop down onto the perch
    else if (mode === 'leave') { cx = b.x + dx * 0.3; cy = Math.max(b.y, ty) + 0.04; }           // climb away
    else { cx = b.x + dx * 0.5 + (Math.random() - 0.5) * d * 0.25; cy = Math.max(b.y, ty) + Math.min(0.12, 0.03 + d * 0.3); }
    b.fl = { x0: b.x, y0: b.y, cx, cy, x1: tx, y1: ty, t: 0, dur: Math.max(0.45, d * 1.15 / speed), land, mode, fromPerch: !airborne && b.att > 0 };
    b.face = dx >= 0 ? 1 : -1;
    if (airborne) { b.st = 'fly'; b.pose = 'up'; }
    else { b.st = 'takeoff'; b.pose = 'crouch'; b.poseT = 0.09; }
  },
  leave(b, speed) {
    const A = this.L.A, r = Math.random();
    const [tx, ty] = r < 0.45 ? [A * (0.2 + Math.random() * 0.5), 1.12] : r < 0.75 ? [-0.08, 0.62 + Math.random() * 0.3] : [A + 0.08, 0.6 + Math.random() * 0.35];
    this.flyTo(b, tx, ty, null, speed, 'leave', b.st === 'fly' || b.st === 'play');
  },
  comeBack(b) {
    const p = this.freePerch();
    if (!p) { b.wait = 3; return; }
    const A = this.L.A, r = Math.random();
    const [sx, sy] = r < 0.4 ? [p.x + (Math.random() - 0.5) * 0.6, 1.1] : r < 0.7 ? [-0.08, 0.65 + Math.random() * 0.25] : [A + 0.08, 0.62 + Math.random() * 0.3];
    b.x = sx; b.y = sy; b.att = 0;
    this.flyTo(b, p.x, p.y, p, 0.36, 'return', true);
  },
  // two birds take off together and chase each other round a little loop above the crown, then settle again
  play(a, c) {
    const G = { cx: (a.x + c.x) / 2, cy: Math.max(a.y, c.y) + 0.07, dur: 2.4 + Math.random() * 1.4, R: 0.045 + Math.random() * 0.02,
      w: (Math.random() < 0.5 ? 1 : -1) * 2 * Math.PI / (1.1 + Math.random() * 0.4) };
    [a, c].forEach((b, i) => {
      if (b.perch) { b.perch.bird = null; b.perch = null; }
      Object.assign(b, { st: 'play', game: G, gph: i * Math.PI * 0.85, gx: b.x, gy: b.y, gt: -i * 0.25, pose: 'crouch', then: null, poseT: 0 });
    });
  },
  decide(b) {
    b.stay = 6 + Math.random() * 10;
    const r = Math.random();
    const mates = this.birds.filter(o => o !== b && o.st === 'perch' && Math.hypot(o.x - b.x, o.y - b.y) < 0.5);
    if (r < 0.24 && mates.length) return this.play(b, mates[(Math.random() * mates.length) | 0]);
    if (r < 0.5) return this.leave(b, 0.42);
    const p = this.freePerch([b.x, b.y]);
    if (p) this.flyTo(b, p.x, p.y, p, 0.3, 'flit');
  },
  // a click or tap near the tree: birds close by take fright, the ladybird takes off
  poke(x, y) {
    for (const b of this.birds) if (b.st === 'perch' && Math.hypot(b.x - x, b.y + 0.012 - y) < 0.1) this.leave(b, 0.5);
    for (const c of this.crawlers) if (c.kind === 'lady' && !c.fly && this.trunk) {
      const [cx, cy] = this.trunkAt(c.t, c.v);
      if (Math.hypot(cx - x, cy - y) < 0.06) c.flyIn = 0;
    }
  },
  updateBird(b, dt, S) {
    const night = S.night > 0.6;
    if (b.st === 'away') {
      b.wait -= night ? dt * 4 : dt;                    // home to roost when it gets dark
      if (b.wait <= 0) { if (REDUCED) b.wait = 5; else this.comeBack(b); }
      return;
    }
    if (b.st === 'perch') {
      if (b.bob > 0) b.bob = Math.max(0, b.bob - dt);
      if (b.hopT > 0) b.hopT = Math.max(0, b.hopT - dt);
      if (b.poseT > 0) {
        b.poseT -= dt;
        if (b.poseT <= 0) { b.pose = 'idle'; const f = b.then; b.then = null; if (f) f(); }
      }
      if (night) { if (b.poseT <= 0 && b.hopT <= 0) b.pose = 'sleep'; return; }
      if (b.pose === 'sleep') { b.pose = 'idle'; b.next = 0.3; }
      b.next -= dt; b.stay -= dt;
      if (b.next <= 0 && b.poseT <= 0 && b.hopT <= 0) {
        b.next = 0.6 + Math.random() * 2;
        const r = Math.random();
        if (r < 0.26) { b.face = -b.face; b.bob = 0.1; }                                       // look the other way
        else if (r < 0.5) { b.pose = 'peck'; b.poseT = 0.2; if (Math.random() < 0.5) b.then = () => { b.pose = 'peck'; b.poseT = 0.18; }; }
        else if (r < 0.68) { b.pose = 'crouch'; b.poseT = 0.1; b.then = () => { b.hopT = 0.28; if (Math.random() < 0.5) b.face = -b.face; }; }
        else if (r < 0.78) { b.pose = 'spread'; b.poseT = 0.14; b.then = () => { b.pose = 'spread'; b.poseT = 0.12; }; }   // shake out the wings
      }
      if (b.stay <= 0 && b.poseT <= 0 && b.hopT <= 0 && !REDUCED) this.decide(b);
      return;
    }
    if (b.st === 'takeoff') {
      b.poseT -= dt;
      if (b.poseT <= 0) { b.st = 'fly'; b.pose = 'up'; }
      return;
    }
    if (b.st === 'play') {
      const G = b.game;
      b.gt += dt;
      const t = b.gt;
      if (t < 0) return;                                 // the second bird gives chase a moment later
      const th = t * G.w + b.gph;
      const cx = G.cx + Math.sin(t * 0.9) * 0.05, cy = G.cy + Math.sin(t * 1.7) * 0.02;
      const k = easeIO(Math.min(1, t / 0.45));
      const nx = b.gx + (cx + Math.cos(th) * G.R - b.gx) * k, ny = b.gy + (cy + Math.sin(th) * G.R * 0.55 - b.gy) * k;
      const vx = nx - b.x, vy = ny - b.y;
      b.x = nx; b.y = ny;
      if (Math.abs(vx) > 1e-5) b.face = vx > 0 ? 1 : -1;
      b.tilt = clampTilt(vx, vy);
      b.ph += dt * 6.283 * 12; b.pose = Math.sin(b.ph) > 0 ? 'up' : 'down';
      b.att = Math.max(0, 1 - t / 0.15);
      if (t > G.dur) {
        const p = Math.random() < 0.25 ? null : this.freePerch([b.x, b.y]);
        if (p) this.flyTo(b, p.x, p.y, p, 0.3, 'flit', true); else this.leave(b, 0.4);
      }
      return;
    }
    // flying along an arc
    const f = b.fl;
    f.t += dt;
    const u = Math.min(1, f.t / f.dur);
    const e = f.mode === 'leave' ? u * u : f.mode === 'return' ? 1 - (1 - u) * (1 - u) : easeIO(u);
    const w = 1 - e;
    const x = w * w * f.x0 + 2 * w * e * f.cx + e * e * f.x1, y = w * w * f.y0 + 2 * w * e * f.cy + e * e * f.y1;
    const vx = 2 * w * (f.cx - f.x0) + 2 * e * (f.x1 - f.cx), vy = 2 * w * (f.cy - f.y0) + 2 * e * (f.y1 - f.cy);
    b.x = x; b.y = y;
    if (Math.abs(vx) > 1e-4) b.face = vx > 0 ? 1 : -1;
    b.tilt = clampTilt(vx, vy);
    // still riding the branch for a moment after leaving it, and again just before touching down
    b.att = Math.max(f.fromPerch ? 1 - f.t / 0.15 : 0, f.land ? 1 - (f.dur - f.t) / 0.15 : 0, 0);
    const long = f.mode !== 'flit';
    b.ph += dt * 6.283 * 11;
    if (f.land && u > 0.82) b.pose = 'spread';                                         // braking to land
    else if (long && f.t % 0.62 > 0.44) b.pose = 'down';                                // bounding flight: a beat of gliding
    else b.pose = Math.sin(b.ph) > 0 ? 'up' : 'down';
    if (u >= 1) {
      if (f.land) { this.sit(b, f.land); b.bob = 0.14; }
      else { b.st = 'away'; b.wait = 6 + Math.random() * 10; }
    }
  },
  putBird(b, S, P, B, c) {
    const fg = S.fgOff;
    let fx = b.x + fg[0], fy = b.y + fg[1];
    if (b.att > 0) { const d = P.swayAt('tree', fx, fy, S, fg); fx += d[0] * b.att; fy += d[1] * b.att; }
    if (b.hopT > 0) { const u = 1 - b.hopT / 0.28; fy += 4 * u * (1 - u) * this.birdSize * 0.2; }
    if (b.bob > 0) fy -= Math.sin(Math.PI * b.bob / 0.14) * this.birdSize * 0.04;
    const sz = this.birdSize, th = b.tilt, right = b.face > 0, off = FEET * sz, o = c * 8;
    B[o] = fx + (right ? -1 : 1) * Math.sin(th) * off; B[o + 1] = fy + Math.cos(th) * off;
    B[o + 2] = sz; B[o + 3] = right ? th : Math.PI - th;
    B[o + 4] = 1; B[o + 5] = 8 + b.sp * 8 + BIRD_CELL[b.pose]; B[o + 6] = right ? 1 : -1; B[o + 7] = 2;
  },

  /* ------------------------------ bugs on the trunk ------------------------------ */
  // a point on the bark: t up the trunk (0 at the roots, 1 at the fork), v across it (-1 left edge … 1 right edge)
  trunkAt(t, v) {
    const o = this.trunk, [x, y, tx, ty] = quadAt(o, t), w = (o.w0 + (o.w1 - o.w0) * t) / 2;
    return [x + ty * v * w, y - tx * v * w, tx, ty];
  },
  antLane(a, t) { return (a.dir > 0 ? -0.05 : 0.28) + 0.07 * Math.sin(t * 38 + a.ph); },
  updateAnts(dt) {
    const speed = 0.013 / this.trunkLen, A = this.ants;
    for (const a of A) {
      if (a.wait > 0) {                                  // in among the branches, or home under the grass
        a.wait -= dt;
        if (a.wait <= 0) { a.dir = -a.dir; a.carry = a.dir < 0 && Math.random() < 0.65; }
        continue;
      }
      if (a.cool > 0) a.cool -= dt;
      if (a.pause > 0) a.pause -= dt;
      else {
        a.t += a.dir * a.sp * speed * dt;
        if (Math.random() < dt * 0.12) a.pause = 0.25 + Math.random() * 0.7;
      }
      if (a.t > 0.93) { a.t = 0.93; a.wait = 1.5 + Math.random() * 4; }
      if (a.t < -0.05) { a.t = -0.05; a.wait = 1 + Math.random() * 3.5; }
    }
    for (let i = 0; i < A.length; i++) for (let j = i + 1; j < A.length; j++) {   // ants meeting on the trail stop to touch antennae
      const a = A[i], b = A[j];
      if (a.dir !== b.dir && a.wait <= 0 && b.wait <= 0 && a.cool <= 0 && b.cool <= 0 && Math.abs(a.t - b.t) < 0.012) { a.pause = b.pause = 0.55; a.cool = b.cool = 4; }
    }
  },
  updateCrawler(c, dt, S) {
    const halfW = (t) => (this.trunk.w0 + (this.trunk.w1 - this.trunk.w0) * t) / 2;
    if (c.fly) {
      c.fly.t += dt;
      if (c.fly.t >= c.fly.dur) { c.t = c.fly.to[0]; c.v = c.fly.to[1]; c.fly = null; c.pause = 1 + Math.random(); }
      return;
    }
    if (c.kind === 'lady' && S.night > 0.6) return;       // the ladybird sleeps; the beetle is out at night
    c.flyIn -= dt;
    if (c.flyIn <= 0 && !REDUCED) {                       // open the wing cases and hop to another spot on the bark
      c.fly = { t: 0, dur: 1.1, from: [c.t, c.v], to: [0.15 + Math.random() * 0.6, -0.3 + Math.random() * 0.9] };
      c.flyIn = 22 + Math.random() * 26;
      return;
    }
    if (c.pause > 0) { c.pause -= dt; return; }
    if (Math.random() < dt * 0.22) { c.pause = 0.8 + Math.random() * 2.5; return; }
    c.hd += (Math.random() - 0.5) * 3 * dt;
    // stay on the open bark: above the grass, below the fork, clear of the boy's shoulder
    if (c.t < 0.18) c.hd = turnToward(c.hd, 0, dt * 2.5);
    else if (c.t > 0.78) c.hd = turnToward(c.hd, Math.PI, dt * 2.5);
    if (c.v < -0.35) c.hd = turnToward(c.hd, Math.PI / 2, dt * 2.5);
    else if (c.v > 0.7) c.hd = turnToward(c.hd, -Math.PI / 2, dt * 2.5);
    c.t += Math.cos(c.hd) * c.sp * dt / this.trunkLen;
    c.v += Math.sin(c.hd) * c.sp * dt / halfW(c.t);
  },

  update(dt, S, P) {
    if (!this.trunk) { P.setParticles('life', this.buf, 0); return; }
    const pp = FX.pp, pv = FX.pv;
    if (pp && Math.hypot(pv[0], pv[1]) > 0.005) {         // a quick pointer sweep near a bird startles it
      for (const b of this.birds) if (b.st === 'perch' && Math.hypot(b.x - pp[0], b.y + 0.012 - pp[1]) < 0.05) this.leave(b, 0.5);
    }
    for (const b of this.birds) this.updateBird(b, dt, S);
    this.updateAnts(dt);
    for (const c of this.crawlers) this.updateCrawler(c, dt, S);

    const B = this.buf, fg = S.fgOff;
    let n = 0;
    const put = (x, y, size, rot, alpha, cell, flip) => {
      const o = n * 8;
      B[o] = x + fg[0]; B[o + 1] = y + fg[1]; B[o + 2] = size; B[o + 3] = rot; B[o + 4] = alpha; B[o + 5] = cell; B[o + 6] = flip; B[o + 7] = 2;
      n++;
    };
    for (const a of this.ants) {
      if (a.wait > 0) continue;
      const alpha = smoothstep(-0.05, 0, a.t) * (1 - smoothstep(0.86, 0.93, a.t));
      if (alpha <= 0.01) continue;
      const [x, y] = this.trunkAt(a.t, this.antLane(a, a.t)), t2 = a.t + 0.004 * a.dir;
      const [x2, y2] = this.trunkAt(t2, this.antLane(a, t2));
      const hd = Math.atan2(y2 - y, x2 - x), walking = a.pause <= 0;
      put(x, y, this.antSize, hd - Math.PI / 2, alpha, ANT + (walking ? (Math.floor(S.time * 10 + a.ph) & 1) : 0), 1);
      if (a.carry) put(x + Math.cos(hd) * this.antSize * 0.42, y + Math.sin(hd) * this.antSize * 0.42, this.antSize * 0.75, a.crumb, alpha, 0, 0.7);
    }
    for (const c of this.crawlers) {
      const big = c.kind === 'lady' ? this.ladySize : this.beetleSize;
      if (c.fly) {
        const u = c.fly.t / c.fly.dur, e = easeIO(u);
        const [x0, y0] = this.trunkAt(c.fly.from[0], c.fly.from[1]), [x1, y1, tx, ty] = this.trunkAt(c.fly.to[0], c.fly.to[1]);
        const lift = Math.sin(Math.PI * u);
        const x = x0 + (x1 - x0) * e + ty * lift * 0.03, y = y0 + (y1 - y0) * e - tx * lift * 0.03 + lift * 0.01;
        put(x, y, big * (1 + 0.5 * lift), Math.atan2(y1 - y0, x1 - x0) - Math.PI / 2 + Math.sin(S.time * 30) * 0.08, 1, LADY_OPEN, 1);
        continue;
      }
      const [x, y, tx, ty] = this.trunkAt(c.t, c.v);
      const dx = Math.cos(c.hd) * tx + Math.sin(c.hd) * ty, dy = Math.cos(c.hd) * ty - Math.sin(c.hd) * tx;
      const moving = c.pause <= 0 && !(c.kind === 'lady' && S.night > 0.6);
      put(x, y, big, Math.atan2(dy, dx) - Math.PI / 2 + (moving ? Math.sin(S.time * 14 + c.t * 40) * 0.07 : 0), 1, c.kind === 'lady' ? LADY : BEETLE, 1);
    }
    for (const b of this.birds) if (b.st !== 'away') { this.putBird(b, S, P, B, n); n++; }
    P.setParticles('life', B, n);
  },
};

/* ---- hunt.js ---- */
/* =====================================================================
   hunt.js — the page under the painting: "a Bug Bounty Hunter", drawn as a page of Ram's sketchbook
   that comes alive (from his concept sketch). Pencil doodles are redrawn every frame with a hand-made
   wobble that "boils" a few times a second, like drawn animation:
   · a stick man with a bug net stands on a ledge that runs into the code monster — a craggy heap of
     falling 0s and 1s with two eyes, a toothy mouth and a CTF flag on top — which keeps spitting bugs;
   · he swings at them, now and then overreaches, tumbles down the arrow into the "fell" panel ("ugh"),
     dusts himself off and climbs back up;
   · visitors can catch bugs too: click or tap one and it is circled in red pencil, named, and tallied.
     Poke the stick man and he falls; poke the monster and it spits; click the flag for… a flag.
   Title, list and closing line are real HTML laid over the drawing; this only draws and places them.
   It runs only while the section is on screen.
   ===================================================================== */
const HUNT_FONT = '"Reenie Beanie", "Comic Sans MS", cursive';
const BUG_NAMES = ['XSS', 'IDOR', 'SSRF', 'CSRF', 'SQLi', 'open redirect', 'broken access control', 'race condition',
  'info leak', 'path traversal', 'XXE', 'subdomain takeover', 'CORS misconfig', 'clickjacking'];
const CODE_GLYPHS = '01010110100101101001$#%~';
const HUNT_FLAG = 'flag{st1ck_m4n_n3v3r_qu1ts}';

function hrand(a, b) {                     // a small integer hash → [0, 1): stable wobble per point and boil frame
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function mixRGB(a, b, t) {
  const p = (s, i) => parseInt(s.slice(1 + i * 2, 3 + i * 2), 16);
  return `rgb(${[0, 1, 2].map(i => Math.round(p(a, i) + (p(b, i) - p(a, i)) * t)).join(',')})`;
}
const bez3 = (p, t) => {                   // cubic Bézier point
  const u = 1 - t;
  return [u * u * u * p[0][0] + 3 * u * u * t * p[1][0] + 3 * u * t * t * p[2][0] + t * t * t * p[3][0],
          u * u * u * p[0][1] + 3 * u * u * t * p[1][1] + 3 * u * t * t * p[2][1] + t * t * t * p[3][1]];
};

/* ---- the stick man: joints in units of his height, y up, feet at the origin ---- */
const MAN = {
  stand:  { head: [0.03, 0.9], neck: [0.02, 0.78], hip: [0, 0.44], eL: [-0.1, 0.62], hL: [-0.12, 0.47], eR: [0.13, 0.67], hR: [0.22, 0.6],
            kL: [-0.07, 0.22], fL: [-0.11, 0], kR: [0.06, 0.22], fR: [0.11, 0], net: 1.05 },
  windup: { head: [-0.01, 0.9], neck: [0, 0.78], hip: [0, 0.44], eL: [-0.12, 0.64], hL: [-0.05, 0.52], eR: [0.03, 0.92], hR: [-0.05, 1.02],
            kL: [-0.09, 0.22], fL: [-0.14, 0], kR: [0.07, 0.21], fR: [0.12, 0], net: 2.4 },
  strike: { head: [0.09, 0.87], neck: [0.07, 0.76], hip: [0.01, 0.43], eL: [-0.08, 0.6], hL: [-0.17, 0.55], eR: [0.21, 0.7], hR: [0.33, 0.63],
            kL: [-0.06, 0.2], fL: [-0.13, 0], kR: [0.1, 0.22], fR: [0.17, 0], net: -0.2 },
  reach:  { head: [0.22, 0.79], neck: [0.17, 0.69], hip: [0.04, 0.42], eL: [-0.07, 0.75], hL: [-0.13, 0.88], eR: [0.32, 0.66], hR: [0.45, 0.58],
            kL: [-0.04, 0.2], fL: [-0.12, 0], kR: [0.12, 0.27], fR: [0.21, 0.13], net: -0.55 },
  flail:  { head: [0, 0.9], neck: [0, 0.78], hip: [0, 0.44], eL: [-0.17, 0.86], hL: [-0.21, 1.01], eR: [0.16, 0.87], hR: [0.23, 1.0],
            kL: [-0.11, 0.25], fL: [-0.21, 0.11], kR: [0.1, 0.25], fR: [0.19, 0.07], net: 1.7 },
  // flat on his back, head to the left, one arm up — "ugh" (origin under his middle)
  lie:    { head: [-0.42, 0.1], neck: [-0.3, 0.09], hip: [0.06, 0.07], eL: [-0.24, 0.26], hL: [-0.19, 0.42], eR: [-0.13, 0.04], hR: [0.0, 0.02],
            kL: [0.25, 0.15], fL: [0.43, 0.04], kR: [0.27, 0.05], fR: [0.46, 0.01], net: 0.12 },
};
const JOINTS = ['head', 'neck', 'hip', 'eL', 'hL', 'eR', 'hR', 'kL', 'fL', 'kR', 'fR'];
function mixPose(a, b, t) {
  const o = {};
  for (const j of JOINTS) o[j] = [a[j][0] + (b[j][0] - a[j][0]) * t, a[j][1] + (b[j][1] - a[j][1]) * t];
  o.net = a.net + (b.net - a.net) * t;
  return o;
}
function walkPose(ph) {
  const s = Math.sin(ph), c = Math.cos(ph);
  return { head: [0.05, 0.9], neck: [0.04, 0.78], hip: [0.01, 0.44 + 0.015 * Math.abs(c)], eL: [-0.05 - 0.07 * s, 0.62], hL: [-0.05 - 0.13 * s, 0.48],
    eR: [0.07, 0.66], hR: [0.09, 0.74], kL: [0.02 + 0.07 * s, 0.22], fL: [0.15 * s, 0.05 * Math.max(0, c)], kR: [0.02 - 0.07 * s, 0.22],
    fR: [-0.15 * s, 0.05 * Math.max(0, -c)], net: 2.5 };
}

const Hunt = {
  init() {
    this.el = document.querySelector('.hunt');
    if (!this.el) return;
    this.cv = this.el.querySelector('.hunt__scene');
    this.g = this.cv.getContext('2d');
    this.tear = this.el.querySelector('.hunt__tear path');
    this.live = this.el.querySelector('.hunt__live');
    this.t = 0; this.last = 0; this.boil = 0; this.on = false; this.reveal = 0; this.drawn = false;
    this.bugs = []; this.pops = []; this.swish = []; this.tally = 0; this.nextSpit = 1; this.mouth = 0; this.blink = 0; this.nextBlink = 3;
    this.bubble = 0; this.hint = 0; this.interacted = false; this.ptr = null; this.reduced = REDUCED;
    this.man = { st: 'idle', t: 0, misses: 0, pose: MAN.stand, face: 1, x: 0, y: 0, rot: 0, net: null, cool: 1.5 };
    this.layout();
    if ('ResizeObserver' in window) new ResizeObserver(() => this.layout()).observe(this.el);
    else addEventListener('resize', () => this.layout());
    if ('IntersectionObserver' in window) {
      new IntersectionObserver((es) => {
        const e = es[0];
        this.on = e.isIntersecting;
        if (e.isIntersecting && e.intersectionRatio > 0.22 && !this.drawn) { this.drawn = true; this.el.classList.add('is-drawn'); }
        if (this.on) this.kick();
      }, { threshold: [0, 0.22, 0.5] }).observe(this.el);
    } else { this.on = true; this.drawn = true; this.el.classList.add('is-drawn'); }
    this.cv.addEventListener('pointermove', (e) => { this.ptr = [e.offsetX, e.offsetY]; });
    this.cv.addEventListener('pointerleave', () => { this.ptr = null; });
    this.cv.addEventListener('click', (e) => this.poke(e.offsetX, e.offsetY));
    if (document.fonts && document.fonts.load) document.fonts.load(`40px ${HUNT_FONT}`).then(() => { this.fontOK = true; this.layout(); }, () => {});
    this._frame = (now) => this.frame(now);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && this.on) this.kick(); });
    this.kick();
    try { console.log('%cpsst — the monster is guarding a flag. go get it.', 'font: 15px cursive; color: #c0392b'); } catch (e) { /* ignore */ }
  },
  kick() { if (!this.running) { this.running = true; this.last = 0; requestAnimationFrame(this._frame); } },

  /* ------------------------------ layout ------------------------------ */
  layout() {
    const W = this.el.clientWidth, H = this.el.clientHeight;
    if (!W || !H) return;
    const coarse = matchMedia('(pointer: coarse)').matches;
    const dpr = Math.min(window.devicePixelRatio || 1, coarse ? 1.5 : 2);   // pencil stays crisp enough; phones redraw a lot less
    this.dpr = dpr; this.W = W; this.H = H;
    this.cv.width = Math.round(W * dpr); this.cv.height = Math.round(H * dpr);
    const wide = W / H >= 1.1;
    const L = { W, H, wide };
    const titleEl = this.el.querySelector('.hunt__title'), alsoEl = this.el.querySelector('.hunt__also');
    const em = (el) => el.scrollWidth / (parseFloat(getComputedStyle(el).fontSize) || 1);   // text width per pixel of type size
    if (wide) {
      const u = Math.min(W / 1440, H / 860);
      L.u = u;
      L.ledgeY = H * 0.56;
      const mw = Math.min(W * 0.3, H * 0.54), mh = H * 0.7;
      L.mon = { x0: W * 0.955 - mw, y0: L.ledgeY - mh * 0.6, w: mw, h: mh };     // its jaw at the ledge: the ledge is its tongue
      L.title = { x: W * 0.25, y: H * 0.07, size: Math.max(46, 104 * u) };
      const room = L.mon.x0 - W * 0.09;
      L.title.size = Math.min(L.title.size, room / (em(titleEl) || 7));
      L.title.x = Math.max(W * 0.06, Math.min(L.title.x, L.mon.x0 - em(titleEl) * L.title.size - W * 0.03));
      L.man = { x: W * 0.235, h: H * 0.2 };
      L.panel = { x0: W * 0.1, y0: H * 0.67, w: Math.max(190, H * 0.3), h: H * 0.18 };
      L.list = { x: W * 0.37, y: H * 0.65, size: Math.max(27, 44 * u) };
      L.also = { x: W * 0.1, y: H * 0.88, size: Math.max(32, 62 * u) };
      L.also.size = Math.min(L.also.size, (L.mon.x0 - L.also.x - W * 0.02) / (em(alsoEl) || 12));
      L.bugK = 1;
    } else {
      const u = Math.min(W / 420, H / 900);
      L.u = u;
      L.ledgeY = H * 0.42;
      const mw = W * 0.44, mh = H * 0.3;
      L.mon = { x0: W * 0.98 - mw, y0: L.ledgeY - mh * 0.6, w: mw, h: mh };
      L.title = { x: W * 0.07, y: H * 0.03, size: Math.max(36, 66 * u) };
      L.title.size = Math.min(L.title.size, W * 0.86 / (em(titleEl) || 7));
      L.man = { x: W * 0.2, h: H * 0.115 };
      L.panel = { x0: W * 0.07, y0: H * 0.52, w: W * 0.46, h: H * 0.13 };
      L.list = { x: W * 0.07, y: H * 0.685, size: Math.max(24, 30 * u) };
      L.also = { x: W * 0.07, y: H * 0.835, size: Math.max(28, 44 * u) };
      L.bugK = 0.8;
    }
    L.ledgeX0 = L.man.x - L.man.h * 0.3;
    L.tongue = [L.mon.x0 + L.mon.w * 0.06, L.ledgeY];
    const p = L.panel, cx = p.x0 + p.w * 0.5;
    // the arrow: from under his feet, down and round into the top of the "fell" box
    L.arrow = [[L.ledgeX0 + L.man.h * 0.06, L.ledgeY + 10 * L.u], [L.ledgeX0 - L.man.h * 0.55, L.ledgeY + (p.y0 - L.ledgeY) * 0.75],
      [cx - p.w * 0.35, p.y0 - (p.y0 - L.ledgeY) * 0.35], [cx, p.y0 - 4]];
    L.lieAt = [cx + p.w * 0.06, p.y0 + p.h * 0.8];
    this.L = L;
    this.px = Math.max(0.85, L.u * 1.15);               // pencil weight
    this.jit = 0.9 * Math.max(0.8, L.u);                // wobble
    this.monster();
    if (this.man.st === 'idle' || !this.man.x) { this.man.x = L.man.x; this.man.y = L.ledgeY; }
    // place the real text
    const st = this.el.style;
    st.setProperty('--title-x', L.title.x + 'px'); st.setProperty('--title-y', L.title.y + 'px'); st.setProperty('--title-size', L.title.size + 'px');
    st.setProperty('--list-x', L.list.x + 'px'); st.setProperty('--list-y', L.list.y + 'px'); st.setProperty('--list-size', L.list.size + 'px');
    st.setProperty('--also-x', L.also.x + 'px'); st.setProperty('--also-y', L.also.y + 'px'); st.setProperty('--also-size', L.also.size + 'px');
    st.setProperty('--also-w', (W * 0.86) + 'px');
    this.el.classList.add('is-laid');
    this.el.classList.toggle('is-tall', !wide);
    // the torn top edge of the page
    if (this.tear) {
      const svg = this.tear.ownerSVGElement, hh = 26, pts = [];
      svg.setAttribute('viewBox', `0 0 ${W} ${hh}`);
      let x = 0, k = 0;
      while (x < W) { pts.push(`${x.toFixed(1)},${(8 + hrand(k, 3) * 12 + (k % 2) * 4).toFixed(1)}`); x += 5 + hrand(k, 7) * 14; k++; }
      pts.push(`${W},${(10 + hrand(k, 3) * 10).toFixed(1)}`);
      this.tear.setAttribute('d', `M0,${hh} L${pts.join(' L')} L${W},${hh} Z`);
    }
  },
  // the monster: a craggy heap with stepped (pixel) edges on its left, round bulges on its right and drips
  // below; its tongue is the ledge the stick man stands on
  monster() {
    const M = this.L.mon, P = (u, v) => [M.x0 + u * M.w, M.y0 + v * M.h];
    const shape = [[0.42, 0], [0.56, 0.08], [0.61, 0.15], [0.74, 0.19], [0.82, 0.29], [0.95, 0.36], [0.97, 0.45], [0.91, 0.51], [1, 0.58],
      [0.97, 0.66], [0.9, 0.73], [0.86, 0.8], [0.79, 0.84], [0.74, 0.9], [0.7, 1], [0.66, 0.9], [0.58, 0.86], [0.51, 0.95], [0.46, 0.85],
      [0.36, 0.8], [0.27, 0.73], [0.19, 0.67], [0.12, 0.63], [0.06, 0.6], [0.11, 0.56], [0.11, 0.49], [0.19, 0.49], [0.19, 0.4],
      [0.27, 0.4], [0.27, 0.3], [0.34, 0.3], [0.34, 0.2], [0.38, 0.2], [0.38, 0.09]];
    this.mon = { pts: shape.map(([u, v]) => P(u, v)), P };
    const path = new Path2D();
    this.mon.pts.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
    path.closePath();
    this.mon.path = path;
    this.mon.eyes = [P(0.42, 0.37), P(0.7, 0.37)];
    this.mon.eyeR = [M.w * 0.075, M.h * 0.065];
    this.mon.flag = P(0.42, -0.13);
    // code rain columns
    const colW = Math.max(20, 32 * this.L.u), lineH = colW * 1.3;
    this.rain = { colW, lineH, cols: [] };
    for (let x = M.x0 + colW * 0.5; x < M.x0 + M.w; x += colW) {
      const glyphs = [];
      for (let i = 0; i < 40; i++) glyphs.push(CODE_GLYPHS[(Math.random() * CODE_GLYPHS.length) | 0]);
      this.rain.cols.push({ x: x + (Math.random() - 0.5) * colW * 0.3, sp: lineH * (0.6 + Math.random() * 0.9), off: Math.random() * 100, glyphs, a: 0.35 + Math.random() * 0.4 });
    }
    this.glyphCache = null;
  },

  /* ------------------------------ pencil ------------------------------ */
  // a pencil line through pts: two passes, every point nudged by a wobble that changes each boil frame;
  // `upto` draws only the first part (so lines can draw themselves in); `curve` smooths through midpoints
  line(pts, o = {}) {
    const g = this.g, n = pts.length;
    if (n < 2) return;
    const m = o.upto === undefined ? n : Math.max(0, Math.min(n, Math.ceil(n * o.upto)));
    if (m < 2) return;
    const seed = o.seed || 1, jit = (o.jit === undefined ? 1 : o.jit) * this.jit, b = this.boilKey;
    g.strokeStyle = o.color || this.ink;
    g.lineCap = 'round'; g.lineJoin = 'round';
    for (let pass = 0; pass < 2; pass++) {
      const k = seed * 131 + pass * 977 + b;
      g.beginPath();
      let px, py;
      for (let i = 0; i < m; i++) {
        const x = pts[i][0] + (hrand(k, i * 2) - 0.5) * 2 * jit, y = pts[i][1] + (hrand(k, i * 2 + 1) - 0.5) * 2 * jit;
        if (!i) g.moveTo(x, y);
        else if (o.curve && i < m - 1) g.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
        else if (o.curve) { g.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2); g.lineTo(x, y); }
        else g.lineTo(x, y);
        px = x; py = y;
      }
      if (o.closed && m === n) g.closePath();
      g.lineWidth = (o.w || 1.6) * this.px * (pass ? 0.55 : 1);
      g.globalAlpha = (o.alpha === undefined ? 1 : o.alpha) * (pass ? 0.38 : 0.9);
      g.stroke();
    }
    g.globalAlpha = 1;
  },
  seg(x0, y0, x1, y1, step = 22) {          // a straight stroke, broken into points so it wobbles by hand
    const n = Math.max(2, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step) + 1), out = [];
    for (let i = 0; i < n; i++) out.push([x0 + (x1 - x0) * i / (n - 1), y0 + (y1 - y0) * i / (n - 1)]);
    return out;
  },
  oval(cx, cy, rx, ry, turns = 1.08, rot = 0, a0 = 0.7) {   // a hand-drawn loop that overshoots its start a little
    const n = Math.max(12, Math.ceil((rx + ry) * 0.35)), out = [];
    for (let i = 0; i <= n * turns; i++) {
      const a = a0 + i / n * 6.283, x = Math.cos(a) * rx, y = Math.sin(a) * ry;
      out.push([cx + x * Math.cos(rot) - y * Math.sin(rot), cy + x * Math.sin(rot) + y * Math.cos(rot)]);
    }
    return out;
  },
  text(s, x, y, size, o = {}) {
    const g = this.g;
    g.font = o.mono ? `${size * 0.62}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` : `${size}px ${HUNT_FONT}`;
    g.textAlign = o.align || 'left'; g.textBaseline = o.base || 'alphabetic';
    g.fillStyle = o.color || this.ink; g.globalAlpha = o.alpha === undefined ? 0.92 : o.alpha;
    g.fillText(s, x, y);
    g.globalAlpha = 1;
  },

  /* ------------------------------ the stick man ------------------------------ */
  // feet at (x, y), height h, pose joints (y up); face mirrors him; rot tumbles him around his middle
  drawMan(x, y, h, P, o = {}) {
    const f = o.face || 1, rot = o.rot || 0, c = Math.cos(rot), s = Math.sin(rot), mid = 0.45;
    const J = (p) => {
      let px = p[0] * f * h, py = (p[1] - (rot ? mid : 0)) * h;
      if (rot) { const rx = px * c - py * s, ry = px * s + py * c; px = rx; py = ry + mid * h; }
      return [x + px, y - py];
    };
    const al = o.alpha === undefined ? 1 : o.alpha, dash = o.dashed, g = this.g, w = 1.9;
    if (dash) g.setLineDash([5 * this.px, 6 * this.px]);
    const head = J(P.head), neck = J(P.neck), hip = J(P.hip);
    const lim = (a, b, cc, sd) => this.line([a, b, cc], { w, alpha: al, seed: sd, jit: 0.8 });
    this.line(this.oval(head[0], head[1], h * 0.1, h * 0.1), { w, alpha: al, seed: 11 });
    this.line(this.seg(neck[0], neck[1], hip[0], hip[1], h * 0.12), { w, alpha: al, seed: 12 });
    lim(neck, J(P.eL), J(P.hL), 13); lim(neck, J(P.eR), J(P.hR), 14);
    lim(hip, J(P.kL), J(P.fL), 15); lim(hip, J(P.kR), J(P.fR), 16);
    if (dash) g.setLineDash([]);
    // the bug net: a pole from his right hand, a hoop with a mesh
    if (!dash && P.net !== undefined && !o.noNet) {
      const hand = J(P.hR), a = (f > 0 ? P.net : Math.PI - P.net) + rot;
      const L = h * 0.5, hx = hand[0] + Math.cos(a) * L, hy = hand[1] - Math.sin(a) * L, r = h * 0.13;
      this.line(this.seg(hand[0], hand[1], hx - Math.cos(a) * r, hy + Math.sin(a) * r, h * 0.12), { w: 1.7, alpha: al, seed: 17 });
      const cx = hx, cy = hy;
      this.line(this.oval(cx, cy, r, r * 0.92, 1.06, -a), { w: 1.7, alpha: al, seed: 18 });
      const g2 = this.g;
      g2.save(); g2.beginPath(); g2.arc(cx, cy, r * 0.95, 0, 6.283); g2.clip();
      for (let i = -2; i <= 2; i++) {          // the mesh, turned with the hoop
        const d = i * r * 0.38, ca = Math.cos(-a), sa = Math.sin(-a);
        this.line([[cx + ca * d - sa * -r, cy + sa * d + ca * -r], [cx + ca * d - sa * r, cy + sa * d + ca * r]], { w: 0.9, alpha: al * 0.55, seed: 20 + i, jit: 0.5 });
        this.line([[cx + ca * -r - sa * d, cy + sa * -r + ca * d], [cx + ca * r - sa * d, cy + sa * r + ca * d]], { w: 0.9, alpha: al * 0.55, seed: 30 + i, jit: 0.5 });
      }
      g2.restore();
      this.man.hoop = [cx, cy, r];
    }
  },
  updateMan(dt) {
    const M = this.man, L = this.L, h = L.man.h;
    M.t += dt;
    const shoulder = [M.x + 0.02 * h, L.ledgeY - 0.78 * h];
    switch (M.st) {
      case 'idle': {
        M.pose = mixPose(MAN.stand, MAN.windup, 0.06 + 0.06 * Math.sin(this.t * 1.7));
        M.cool -= dt;
        if (M.cool <= 0) {                     // a bug in reach? take a swing
          const reach = h * 0.75;
          const bug = this.bugs.find(b => b.st === 'fly' && b.x > M.x - h * 0.1 && Math.hypot(b.x - shoulder[0], b.y - shoulder[1]) < reach * 1.15 && b.x - shoulder[0] < reach);
          if (bug) { M.st = 'windup'; M.t = 0; M.prey = bug; }
        }
        break;
      }
      case 'windup':
        M.pose = mixPose(MAN.stand, MAN.windup, easeIO(Math.min(1, M.t / 0.2)));
        if (M.t >= 0.2) { M.st = 'strike'; M.t = 0; M.hit = null; }
        break;
      case 'strike': {
        const k = Math.min(1, M.t / 0.17);
        M.pose = mixPose(MAN.windup, MAN.strike, easeIO(k));
        if (!M.hit && M.hoop) {                // the hoop sweeps through the air: anything inside is caught (mostly)
          const [cx, cy, r] = M.hoop;
          const b = this.bugs.find(bb => bb.st === 'fly' && Math.hypot(bb.x - cx, bb.y - cy) < r * 1.35);
          if (b && Math.random() < 0.72) { b.st = 'netted'; b.t = 0; M.hit = b; }
        }
        if (k >= 1) {
          M.st = 'follow'; M.t = 0;
          if (M.hit) { M.misses = 0; this.pop(M.hit.name, M.hit.x, M.hit.y - 20 * this.L.u, false); }
          else {
            M.misses++;
            this.swish.push({ x: M.hoop ? M.hoop[0] : M.x + h * 0.4, y: M.hoop ? M.hoop[1] : L.ledgeY - h * 0.5, t: 0 });
            if (M.misses >= 4 || Math.random() < 0.08) { M.st = 'slip'; M.t = 0; M.misses = 0; }
          }
        }
        break;
      }
      case 'follow':
        M.pose = mixPose(MAN.strike, MAN.stand, easeIO(Math.min(1, M.t / 0.45)));
        if (M.t >= 0.45) { M.st = 'idle'; M.t = 0; M.cool = 0.9 + Math.random() * 1.6; if (M.hit) { M.hit.st = 'gone'; M.hit = null; } }
        break;
      case 'slip':                            // overreached: wobble on the edge… and over he goes
        M.pose = mixPose(MAN.strike, MAN.reach, easeIO(Math.min(1, M.t / 0.3)));
        M.x = L.man.x + Math.sin(M.t * 30) * h * 0.015;
        if (M.t >= 0.55) { M.st = 'fall'; M.t = 0; }
        break;
      case 'fall': {                          // down the arrow, tumbling
        const k = Math.min(1, M.t / 0.95), A = L.arrow;
        const start = [L.man.x, L.ledgeY], p = k < 0.15 ? [start[0] + (A[0][0] - start[0]) * k / 0.15, start[1] + (A[0][1] - start[1]) * (k / 0.15) ** 2] : bez3(A, (k - 0.15) / 0.85);
        M.x = p[0]; M.y = p[1]; M.rot = -k * Math.PI * 2.5; M.pose = MAN.flail;
        if (k >= 1) { M.st = 'land'; M.t = 0; M.rot = 0; }
        break;
      }
      case 'land': {
        const k = Math.min(1, M.t / 0.22);
        M.x = L.arrow[3][0] + (L.lieAt[0] - L.arrow[3][0]) * k; M.y = L.arrow[3][1] + (L.lieAt[1] - L.arrow[3][1]) * k * k;
        M.pose = MAN.lie;
        if (k >= 1) { M.st = 'ugh'; M.t = 0; }
        break;
      }
      case 'ugh':
        M.pose = MAN.lie; M.x = L.lieAt[0]; M.y = L.lieAt[1];
        if (M.t >= 2.4) { M.st = 'getup'; M.t = 0; }
        break;
      case 'getup':
        M.pose = mixPose(MAN.lie, MAN.stand, easeIO(Math.min(1, M.t / 0.45)));
        if (M.t >= 0.5) { M.st = 'climb'; M.t = 0; }
        break;
      case 'climb': {                         // back up the arrow, net over his shoulder
        const dur = 2.6, k = Math.min(1, M.t / dur), A = L.arrow, start = [L.man.x, L.ledgeY];
        let p, q;
        if (k < 0.12) { const u = k / 0.12; p = [L.lieAt[0] + (A[3][0] - L.lieAt[0]) * u, L.lieAt[1] + (A[3][1] - L.lieAt[1]) * u]; q = A[3]; }
        else if (k < 0.88) { const u = 1 - (k - 0.12) / 0.76; p = bez3(A, u); q = bez3(A, Math.max(0, u - 0.02)); }
        else { const u = (k - 0.88) / 0.12; p = [A[0][0] + (start[0] - A[0][0]) * u, A[0][1] + (start[1] - A[0][1]) * u]; q = start; }
        M.face = q[0] >= p[0] ? 1 : -1;
        M.x = p[0]; M.y = p[1]; M.pose = walkPose(M.t * 9);
        if (k >= 1) { M.st = 'idle'; M.t = 0; M.face = 1; M.x = L.man.x; M.y = L.ledgeY; M.cool = 1.2; }
        break;
      }
    }
    if (M.st === 'idle' || M.st === 'windup' || M.st === 'strike' || M.st === 'follow') { M.x = L.man.x; M.y = L.ledgeY; }
  },

  /* ------------------------------ bugs ------------------------------ */
  spit() {                                 // the monster opens up and out flies a bug
    const L = this.L, u = L.u;
    const mx = this.mon.P(0.3, 0.6);
    this.mouthT = 0.45;
    const sp = (70 + Math.random() * 55) * Math.max(0.7, u);
    this.bugs.push({ st: 'fly', x: mx[0], y: mx[1], vx: -sp, vy: -sp * (0.2 + Math.random() * 0.5), sp, t: 0, ph: Math.random() * 6.283,
      size: (13 + Math.random() * 5) * Math.max(0.75, u) * L.bugK, trail: [], trailT: 0, hops: 2 + ((Math.random() * 3) | 0), way: null,
      name: BUG_NAMES[(Math.random() * BUG_NAMES.length) | 0], seed: (Math.random() * 1e6) | 0, alpha: 1 });
  },
  wayFor(b) {                              // somewhere in the open air left of the monster, above the ledge
    const L = this.L;
    if (b.hops-- <= 0) return Math.random() < 0.6 ? [-80, L.H * (0.1 + Math.random() * 0.35)] : this.mon.P(0.3, 0.6);
    return [L.W * 0.04 + Math.random() * (L.mon.x0 - L.W * 0.08), L.H * 0.06 + Math.random() * (L.ledgeY - L.man.h * 0.35 - L.H * 0.06)];
  },
  updateBugs(dt) {
    const L = this.L, max = L.wide ? 7 : 5;
    this.nextSpit -= dt;
    const flying = this.bugs.filter(b => b.st === 'fly').length;
    if (this.nextSpit <= 0 && flying < max && this.reveal > 0.6) { this.spit(); this.nextSpit = 1.6 + Math.random() * 1.8; }
    for (let i = 0; i < this.bugs.length; i++) {
      const b = this.bugs[i];
      b.t += dt;
      if (b.st === 'gone') { this.bugs.splice(i--, 1); continue; }
      if (b.st === 'netted') { if (this.man.hoop) { b.x = this.man.hoop[0] + Math.sin(b.t * 40) * 2; b.y = this.man.hoop[1] + 2; } continue; }
      if (b.st === 'caught') { b.alpha = Math.max(0, 1 - Math.max(0, b.t - 0.7) / 0.5); if (b.t > 1.2) b.st = 'gone'; continue; }
      if (!b.way) b.way = this.wayFor(b);
      const dx = b.way[0] - b.x, dy = b.way[1] - b.y, d = Math.hypot(dx, dy);
      if (d < 30) {
        if (b.way[0] < 0) { b.st = 'gone'; continue; }
        const mouth = this.mon.P(0.3, 0.6);
        if (Math.hypot(b.way[0] - mouth[0], b.way[1] - mouth[1]) < 2) { b.st = 'gone'; this.mouthT = 0.3; continue; }   // back home
        b.way = this.wayFor(b);
      }
      // steer: turn toward the waypoint, flutter sideways, shy away from the pointer a little
      let ax = dx / (d || 1) * b.sp - b.vx, ay = dy / (d || 1) * b.sp - b.vy;
      if (this.ptr) {
        const px = b.x - this.ptr[0], py = b.y - this.ptr[1], pd = Math.hypot(px, py);
        if (pd < 70 && pd > 1) { ax += px / pd * 260; ay += py / pd * 260; }
      }
      b.vx += ax * Math.min(1, dt * 2.2); b.vy += ay * Math.min(1, dt * 2.2);
      const fl = Math.sin(b.t * 7 + b.ph) * 38;
      b.x += (b.vx + -b.vy / (b.sp || 1) * fl) * dt; b.y += (b.vy + b.vx / (b.sp || 1) * fl) * dt;
      b.trailT += dt;
      if (b.trailT > 0.045) { b.trailT = 0; b.trail.push([b.x, b.y]); if (b.trail.length > 16) b.trail.shift(); }
    }
  },
  drawBug(b) {
    const g = this.g, s = b.size, dir = Math.atan2(b.vy, b.vx), al = b.alpha;
    // dotted trail behind it
    if (b.st === 'fly' && b.trail.length > 2) {
      g.setLineDash([7 * this.px, 7 * this.px]); g.lineDashOffset = -this.t * 30;
      g.strokeStyle = this.ink; g.lineWidth = 1.5 * this.px; g.lineCap = 'round';
      for (let i = 1; i < b.trail.length; i++) {
        g.globalAlpha = (i / b.trail.length) * 0.7 * al;
        g.beginPath(); g.moveTo(b.trail[i - 1][0], b.trail[i - 1][1]); g.lineTo(b.trail[i][0], b.trail[i][1]); g.stroke();
      }
      g.setLineDash([]); g.globalAlpha = 1;
    }
    if (this.night > 0.3) {                // at night they glow like fireflies
      const back = [b.x - Math.cos(dir) * s, b.y - Math.sin(dir) * s], gr = g.createRadialGradient(back[0], back[1], 0, back[0], back[1], s * 2.6);
      gr.addColorStop(0, `rgba(226,255,150,${0.55 * this.night * al})`); gr.addColorStop(1, 'rgba(226,255,150,0)');
      g.fillStyle = gr; g.fillRect(back[0] - s * 3, back[1] - s * 3, s * 6, s * 6);
    }
    g.save(); g.translate(b.x, b.y); g.rotate(dir);
    const flap = b.st === 'fly' ? Math.abs(Math.sin(b.t * 32 + b.ph)) : 0.5;
    const save = this.boilKey; this.boilKey = save + b.seed;
    // wings: two loops above the back, beating
    this.line(this.oval(-s * 0.2, -s * (0.75 + 0.35 * flap), s * 0.55, s * (0.28 + 0.5 * flap), 1.05, -0.35), { w: 1.2, alpha: 0.8 * al, seed: 3, jit: 0.4 });
    this.line(this.oval(s * 0.25, -s * (0.7 + 0.3 * flap), s * 0.45, s * (0.24 + 0.45 * flap), 1.05, 0.35), { w: 1.2, alpha: 0.8 * al, seed: 4, jit: 0.4 });
    // body and its stripes, head, feelers
    g.fillStyle = this.paperRGB; g.globalAlpha = al; g.beginPath(); g.ellipse(-s * 0.15, 0, s * 0.95, s * 0.6, 0, 0, 6.283); g.fill(); g.globalAlpha = 1;
    this.line(this.oval(-s * 0.15, 0, s * 0.95, s * 0.6), { w: 1.5, alpha: al, seed: 5, jit: 0.4 });
    for (let k = -1; k <= 1; k++) this.line([[-s * 0.15 + k * s * 0.42, -s * 0.5], [-s * 0.2 + k * s * 0.42, s * 0.5]], { w: 1.2, alpha: 0.75 * al, seed: 6 + k, jit: 0.3 });
    this.line(this.oval(s * 1.05, 0, s * 0.33, s * 0.33), { w: 1.4, alpha: al, seed: 9, jit: 0.3 });
    this.line([[s * 1.3, -s * 0.15], [s * 1.75, -s * 0.6], [s * 1.95, -s * 0.55]], { w: 1, alpha: 0.8 * al, seed: 10, jit: 0.3 });
    this.line([[s * 1.3, s * 0.1], [s * 1.8, s * 0.35], [s * 2, s * 0.25]], { w: 1, alpha: 0.8 * al, seed: 11, jit: 0.3 });
    this.boilKey = save;
    g.restore();
    if (b.st === 'caught') {               // circled in red pencil
      const k = Math.min(1, b.t / 0.3), r = s * 2.4;
      this.line(this.oval(b.x, b.y, r, r * 0.85, 1.15 * k), { w: 2, color: this.red, alpha: 0.9, seed: 40 });
    }
  },

  // the monster's code, each glyph drawn once into a little image and stamped (much cheaper than text every frame)
  glyphSprites(lineH, color) {
    const key = `${lineH}|${color}|${this.dpr}|${this.fontOK ? 1 : 0}`;
    if (this.glyphCache && this.glyphCache.key === key) return this.glyphCache.map;
    const map = {}, size = lineH, px = Math.ceil(size * 1.2 * this.dpr);
    for (const ch of new Set(CODE_GLYPHS)) {
      const c = document.createElement('canvas');
      c.width = px; c.height = px;
      const g = c.getContext('2d');
      g.scale(this.dpr, this.dpr);
      g.font = `${size}px ${HUNT_FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = color;
      g.fillText(ch, px / (2 * this.dpr), px / (2 * this.dpr));
      map[ch] = c;
    }
    this.glyphCache = { key, map };
    return map;
  },

  /* ------------------------------ the monster ------------------------------ */
  drawMonster() {
    const g = this.g, M = this.mon, L = this.L, rv = this.reveal;
    const breathe = 1 + Math.sin(this.t * 1.3) * 0.006, cx = L.mon.x0 + L.mon.w * 0.5, cy = L.mon.y0 + L.mon.h;
    g.save(); g.translate(cx, cy); g.scale(breathe, breathe); g.translate(-cx, -cy);
    // the code it is made of, falling slowly inside its outline
    if (rv > 0.15) {
      g.save(); g.clip(M.path);
      const R = this.rain, sprites = this.glyphSprites(R.lineH, this.night > 0.5 ? this.codeNight : this.ink);
      for (const c of R.cols) {
        const off = (this.t * c.sp + c.off * R.lineH) % R.lineH, base = Math.floor((this.t * c.sp) / R.lineH + c.off);
        for (let y = L.mon.y0 - R.lineH + off, j = 0; y < L.mon.y0 + L.mon.h + R.lineH; y += R.lineH, j++) {
          const sp = sprites[c.glyphs[(base - j + 4000) % c.glyphs.length]];
          g.globalAlpha = c.a * Math.min(1, (rv - 0.15) * 2) * (0.55 + 0.45 * hrand(j, this.boil + c.x | 0));
          g.drawImage(sp, c.x - sp.width / (2 * this.dpr), y - sp.height / (2 * this.dpr), sp.width / this.dpr, sp.height / this.dpr);
        }
      }
      g.globalAlpha = 1;
      g.restore();
    }
    const k = Math.min(1, rv * 1.6), round = M.pts.slice(0, 24), steps = M.pts.slice(23).concat([M.pts[0]]);
    this.line(round, { w: 2.2, upto: Math.min(1, k * 1.6), seed: 50, jit: 1.1, curve: true });
    this.line(steps, { w: 2.2, upto: Math.max(0, k * 2.6 - 1.6), seed: 51, jit: 1.1 });
    // eyes — the left an O, the right crossed out, both following whatever is moving
    if (rv > 0.5) {
      const al = Math.min(1, (rv - 0.5) * 3), [ex, ey] = M.eyeR;
      const look = this.ptr || (this.man.st === 'idle' ? [this.man.x, this.L.ledgeY - this.L.man.h * 0.6] : [this.man.x, this.man.y]);
      const blink = this.blink > 0 ? Math.max(0.08, Math.abs(Math.cos(this.blink * Math.PI / 0.16))) : 1;
      M.eyes.forEach(([x, y], i) => {
        g.fillStyle = this.paperRGB; g.globalAlpha = al; g.beginPath(); g.ellipse(x, y, ex, ey * blink, 0, 0, 6.283); g.fill(); g.globalAlpha = 1;
        this.line(this.oval(x, y, ex, ey * blink), { w: 2, alpha: al, seed: 60 + i });
        if (blink > 0.5) {
          const dx = look[0] - x, dy = look[1] - y, d = Math.hypot(dx, dy) || 1;
          const px = x + dx / d * ex * 0.42, py = y + dy / d * ey * 0.42;
          g.fillStyle = this.ink; g.globalAlpha = al * 0.9; g.beginPath(); g.ellipse(px, py, ex * 0.3, ey * 0.32, 0, 0, 6.283); g.fill(); g.globalAlpha = 1;
        }
        if (i === 1) this.line([[x - ex * 1.15, y + ey * 1.1], [x + ex * 1.15, y - ey * 1.1]], { w: 1.9, alpha: al, seed: 64 });
      });
    }
    // the mouth: two rows of teeth that part when it spits
    if (rv > 0.4) {
      const al = Math.min(1, (rv - 0.4) * 3), open = this.mouth, n = 9;
      const a = M.P(0.17, 0.585), b2 = M.P(0.88, 0.585), tooth = L.mon.h * 0.035, gap = L.mon.h * (0.006 + 0.03 * open);
      const top = [], bot = [];
      for (let i = 0; i <= n * 2; i++) {
        const u = i / (n * 2), x = a[0] + (b2[0] - a[0]) * u, y = a[1] + (b2[1] - a[1]) * u - Math.sin(u * Math.PI) * L.mon.h * 0.025;
        top.push([x, y - gap + (i % 2 ? tooth : 0)]);
        bot.push([x, y + gap - (i % 2 ? 0 : tooth) + tooth * 0.4]);
      }
      if (open > 0.05) {
        g.save(); g.beginPath(); top.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); bot.slice().reverse().forEach(([x, y]) => g.lineTo(x, y)); g.clip();
        g.fillStyle = this.paperRGB; g.fillRect(a[0] - 10, a[1] - L.mon.h * 0.1, b2[0] - a[0] + 20, L.mon.h * 0.2);
        const step = 5 * Math.max(0.8, L.u);
        for (let x = a[0] - L.mon.h * 0.1; x < b2[0] + 10; x += step) this.line([[x, a[1] + L.mon.h * 0.08], [x + L.mon.h * 0.1, a[1] - L.mon.h * 0.08]], { w: 1, alpha: 0.6 * open * al, seed: 72 + ((x / step) | 0), jit: 0.6 });
        g.restore();
      }
      this.line(top, { w: 1.9, alpha: al, seed: 70 }); this.line(bot, { w: 1.9, alpha: al, seed: 71 });
    }
    g.restore();
    // the flag on top, flapping
    if (rv > 0.7) {
      const al = Math.min(1, (rv - 0.7) * 4), [fx, fy] = M.flag, top = M.pts[0], fw = L.mon.w * 0.2, fh = L.mon.h * 0.055;
      this.line(this.seg(top[0], top[1], fx, fy, 14), { w: 1.8, alpha: al, seed: 80 });
      const flag = [];
      for (let i = 0; i <= 8; i++) {
        const u = i / 8, wave = Math.sin(this.t * 5 - u * 5) * fh * 0.22 * u;
        flag.push([fx + u * fw, fy + wave + (i === 8 ? fh * 0.5 : 0)]);
      }
      for (let i = 8; i >= 0; i--) { const u = i / 8, wave = Math.sin(this.t * 5 - u * 5) * fh * 0.22 * u; flag.push([fx + u * fw * (i === 8 ? 0.82 : 1), fy + fh + wave - (i === 8 ? fh * 0.5 : 0)]); }
      this.line(flag, { w: 1.6, alpha: al, seed: 81 });
      this.text('flag', fx + fw * 0.46, fy + fh * 0.68, fh * 0.85, { align: 'center', alpha: 0.8 * al });
      if (this.bubble > 0) {                   // you found it
        // a speech bubble beside the flag (to its left: there is no room above it), its tail pointing at the flag
        const bh = 40 * Math.max(0.8, L.u), size = bh * 0.62;
        g.font = `${size * 0.62}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
        const bw = g.measureText(HUNT_FLAG).width + bh * 0.9, bx = Math.max(6, fx - bw - bh * 0.6), by = Math.max(6, fy - bh * 0.1);
        const k = Math.min(1, this.bubble / 0.4), tip = [fx - 4, by + bh * 0.5];
        g.fillStyle = this.paperRGB; g.globalAlpha = k; g.fillRect(bx, by, bw, bh); g.globalAlpha = 1;
        this.line([[bx, by], [bx + bw, by], [bx + bw, by + bh * 0.3], tip, [bx + bw, by + bh * 0.62], [bx + bw, by + bh], [bx, by + bh], [bx, by]], { w: 1.6, alpha: k, seed: 82 });
        this.text(HUNT_FLAG, bx + bw / 2, by + bh * 0.64, size, { align: 'center', color: this.red, alpha: k, mono: true });
      }
    }
  },

  /* ------------------------------ the rest of the page's doodles ------------------------------ */
  drawLedge() {
    const L = this.L, rv = this.reveal, [tx, ty] = L.tongue, x0 = L.ledgeX0;
    const k = Math.min(1, Math.max(0, rv * 1.8 - 0.1));
    this.line(this.seg(x0, L.ledgeY, tx, ty, 26), { w: 2.1, upto: k, seed: 90 });
    // the tongue thickens into the monster's jaw
    const under = this.seg(x0 + (tx - x0) * 0.78, L.ledgeY + 1, tx, ty + 7 * Math.max(0.8, L.u), 22);
    this.line(under, { w: 1.6, upto: Math.max(0, k * 2 - 1), seed: 91, alpha: 0.85 });
  },
  drawArrowAndPanel() {
    const L = this.L, rv = this.reveal, A = L.arrow, p = L.panel;
    const k = Math.max(0, Math.min(1, rv * 1.7 - 0.45));
    if (k <= 0) return;
    // the arrow: a hand-drawn double line ending in a head
    const left = [], right = [], n = 22, wd = 7 * Math.max(0.8, L.u);
    for (let i = 0; i <= n; i++) {
      const t = i / n, [x, y] = bez3(A, t), [x2, y2] = bez3(A, Math.min(1, t + 0.01)), [x1, y1] = bez3(A, Math.max(0, t - 0.01));
      const dx = x2 - x1, dy = y2 - y1, d = Math.hypot(dx, dy) || 1, nx = -dy / d, ny = dx / d;
      left.push([x + nx * wd, y + ny * wd]); right.push([x - nx * wd, y - ny * wd]);
    }
    this.line(left.slice(0, n - 1), { w: 1.6, upto: k, seed: 100, curve: true });
    this.line(right.slice(0, n - 1), { w: 1.6, upto: k, seed: 101, curve: true });
    if (k > 0.95) {
      const [hx, hy] = A[3], s = wd * 2.4;
      this.line([[hx - s, hy - s * 1.1], [hx, hy + 2], [hx + s, hy - s * 1.1]], { w: 1.8, seed: 102 });
    }
    // the "fell" box
    const kp = Math.max(0, Math.min(1, rv * 1.6 - 0.6));
    if (kp <= 0) return;
    const r = 18 * Math.max(0.7, L.u), x0 = p.x0, y0 = p.y0, x1 = p.x0 + p.w, y1 = p.y0 + p.h, box = [];
    const corner = (cx, cy, a0) => { for (let i = 0; i <= 4; i++) { const a = a0 + i / 4 * Math.PI / 2; box.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); } };
    corner(x1 - r, y0 + r, -Math.PI / 2); corner(x1 - r, y1 - r, 0); corner(x0 + r, y1 - r, Math.PI / 2); corner(x0 + r, y0 + r, Math.PI);
    box.push(box[0]);
    const pts = [];
    for (let i = 0; i < box.length - 1; i++) { const s = this.seg(box[i][0], box[i][1], box[i + 1][0], box[i + 1][1], 26); pts.push(...s.slice(0, -1)); }
    pts.push(box[box.length - 1]);
    this.line(pts, { w: 1.8, upto: kp, seed: 110 });
    if (kp > 0.9) {
      const fs = p.h * 0.36;
      this.text('fell', x0 + p.w * 0.36, y0 + fs * 1.05, fs, { align: 'center' });
      const M = this.man, here = M.st === 'land' || M.st === 'ugh' || M.st === 'getup';
      if (!here) this.drawMan(L.lieAt[0], L.lieAt[1], L.man.h * 0.72, MAN.lie, { dashed: true, alpha: 0.4 });   // his outline, where he always lands
      if (M.st === 'ugh') {
        const h = L.man.h * 0.72, hx = L.lieAt[0] - h * 0.42, hy = L.lieAt[1] - h * 0.1;
        this.text('ugh', hx + h * 0.32, hy - h * 0.18, h * 0.3, { alpha: Math.min(1, M.t * 3) });
        for (let i = 0; i < 3; i++) {          // seeing stars
          const a = this.t * 3 + i * 2.09, sx = hx + Math.cos(a) * h * 0.22, sy = hy - h * 0.2 + Math.sin(a) * h * 0.07, ss = h * 0.04;
          this.line([[sx - ss, sy], [sx + ss, sy]], { w: 1.1, seed: 120 + i }); this.line([[sx, sy - ss], [sx, sy + ss]], { w: 1.1, seed: 123 + i });
        }
      }
    }
  },
  drawLabelAndTally() {
    const L = this.L, rv = this.reveal;
    if (rv > 0.8) {                          // "stick man", pointing at him
      const h = L.man.h, al = Math.min(1, (rv - 0.8) * 5);
      const lx = L.wide ? L.man.x - h * 0.95 : L.man.x + h * 0.95, ly = L.wide ? L.ledgeY - h * 0.05 : L.ledgeY + h * 0.42, size = Math.max(20, h * 0.2);
      this.text('stick', lx, ly, size, { align: 'center', alpha: al });
      this.text('man', lx + size * 0.6, ly + size * 0.78, size, { align: 'center', alpha: al });
      if (this.man.st === 'idle' || this.man.st === 'windup' || this.man.st === 'strike' || this.man.st === 'follow' || this.man.st === 'slip') {
        const from = L.wide ? [lx + size * 0.75, ly - size * 0.55] : [lx - size * 0.6, ly - size * 0.7], to = L.wide ? [L.man.x - h * 0.12, L.ledgeY - h * 0.42] : [L.man.x + h * 0.08, L.ledgeY - h * 0.12];
        this.line(this.seg(from[0], from[1], to[0], to[1], 14), { w: 1.4, alpha: al * 0.8, seed: 130 });
      }
    }
    if (this.tally > 0) {                    // the visitor's catches, as tally marks under the list
      const lst = this.el.querySelector('.hunt__list'), rect = lst ? lst.getBoundingClientRect() : null, own = this.el.getBoundingClientRect();
      let x = rect ? rect.left - own.left : L.list.x, y = rect ? rect.bottom - own.top + L.list.size * 0.9 : L.list.y + 200;
      if (!L.wide) { x = L.panel.x0 + L.panel.w + L.W * 0.05; y = L.panel.y0 + L.panel.h * 0.45; }
      const size = L.list.size * 0.9;
      this.text('you caught', x, y, size, { color: this.blue });
      let mx = L.wide ? x + size * 4.3 : x;
      if (!L.wide) y += size * 1.1;
      for (let i = 0; i < Math.min(this.tally, 40); i++) {
        const grp = (i / 5) | 0, j = i % 5, gx = mx + grp * size * 1.25;
        if (j < 4) this.line([[gx + j * size * 0.22, y - size * 0.7], [gx + j * size * 0.22 + 1, y + size * 0.05]], { w: 1.6, color: this.blue, seed: 140 + i });
        else this.line([[gx - size * 0.12, y - size * 0.15], [gx + size * 0.82, y - size * 0.6]], { w: 1.6, color: this.blue, seed: 140 + i });
      }
    }
    if (this.hint > 0 && !this.interacted) {     // a nudge to play along
      const al = Math.min(1, this.hint * 2), x = L.wide ? L.W * 0.06 : L.W * 0.08, y = L.wide ? L.H * 0.33 : L.H * 0.17;
      this.text(matchMedia('(hover: hover)').matches ? 'psst… click a bug' : 'psst… tap a bug', x, y, Math.max(22, 30 * L.u), { color: this.blue, alpha: al });
    }
  },
  pop(name, x, y, mine) { this.pops.push({ name, x, y, t: 0, mine }); },
  drawPops(dt) {
    for (let i = 0; i < this.pops.length; i++) {
      const p = this.pops[i];
      p.t += dt;
      if (p.t > 1.8) { this.pops.splice(i--, 1); continue; }
      const al = Math.min(1, p.t * 5) * (1 - Math.max(0, p.t - 1.2) / 0.6), size = Math.max(22, 30 * this.L.u);
      this.text(p.name + (p.mine ? '!' : ''), p.x, p.y - p.t * 26, size, { align: 'center', color: p.mine ? this.red : this.ink, alpha: al });
    }
    for (let i = 0; i < this.swish.length; i++) {   // a whiff: a couple of speed lines
      const s = this.swish[i];
      s.t += dt;
      if (s.t > 0.45) { this.swish.splice(i--, 1); continue; }
      const al = 1 - s.t / 0.45, r = 16 * Math.max(0.8, this.L.u);
      for (let k = 0; k < 3; k++) this.line(this.seg(s.x - r * 1.4, s.y - r + k * r, s.x + r * 0.6, s.y - r * 0.7 + k * r, 10), { w: 1.2, alpha: al * 0.7, seed: 150 + k });
    }
  },

  /* ------------------------------ input ------------------------------ */
  poke(x, y) {
    if (!this.L || this.reveal < 0.5) return;
    this.interacted = true;
    const L = this.L, M = this.man;
    // a bug under the pointer: caught
    let best = null, bd = Math.max(34, 40 * L.u);
    for (const b of this.bugs) if (b.st === 'fly') { const d = Math.hypot(b.x - x, b.y - y); if (d < bd) { bd = d; best = b; } }
    if (best) {
      best.st = 'caught'; best.t = 0; this.tally++;
      this.pop(best.name, best.x, best.y - best.size * 3, true);
      if (this.live) this.live.textContent = `Caught one: ${best.name}. ${this.tally} so far.`;
      return;
    }
    // the flag
    const [fx, fy] = this.mon.flag, fw = L.mon.w * 0.2, fh = L.mon.h * 0.055;
    if (x > fx - 10 && x < fx + fw + 10 && y > fy - 14 && y < fy + fh + 14) { this.bubble = 4; return; }
    // the stick man himself: poke him and over he goes
    if (M.st === 'idle' && Math.abs(x - M.x) < L.man.h * 0.3 && y > L.ledgeY - L.man.h * 1.05 && y < L.ledgeY + 6) { M.st = 'slip'; M.t = 0; return; }
    // the monster: poke the code and it spits out a bug
    if (this.g.isPointInPath(this.mon.path, x * this.dpr, y * this.dpr)) { this.spit(); this.blink = 0.16; return; }
    this.swish.push({ x, y, t: 0 });
  },

  /* ------------------------------ frame ------------------------------ */
  frame(now) {
    if (!this.on || document.hidden) { this.running = false; return; }
    requestAnimationFrame(this._frame);
    const raw = this.last ? (now - this.last) / 1000 : 0;
    const coarse = this.coarse === undefined ? (this.coarse = matchMedia('(pointer: coarse)').matches) : this.coarse;
    if (coarse && raw < 0.028 && this.last) return;      // phones: thirty frames a second is plenty for pencil
    this.last = now;
    let dt = Math.min(0.05, raw);
    if (this.reduced) dt *= 0.5;
    this.t += dt;
    if (this.drawn) this.reveal = Math.min(1, this.reveal + dt / (this.reduced ? 0.01 : 1.8));
    if (this.reveal > 0.6 && !this.seeded) {
      this.seeded = true;
      for (let i = 0; i < 3; i++) {
        this.spit();
        const b = this.bugs[this.bugs.length - 1], L = this.L;
        b.x = L.W * (0.12 + i * 0.2) + Math.random() * L.W * 0.08; b.y = L.H * (0.18 + Math.random() * 0.2); b.trail = [];
      }
    }
    this.boil = this.reduced ? 0 : Math.floor(this.t * 8);
    this.boilKey = this.boil * 7919;
    this.night = (typeof App !== 'undefined' && App.S) ? App.S.night : 0;
    this.ink = mixRGB('#3a3c43', '#dde3ee', this.night);
    this.red = mixRGB('#c23a2c', '#ff9888', this.night);
    this.blue = mixRGB('#24439c', '#a8bcff', this.night);
    this.paperRGB = mixRGB('#f1f2ee', '#151b2c', this.night);
    this.codeNight = mixRGB('#3a3c43', '#93d8ff', this.night);
    this.mouthT = Math.max(0, (this.mouthT || 0) - dt);
    this.mouth += ((this.mouthT > 0 ? 1 : 0) - this.mouth) * Math.min(1, dt * 14);
    this.nextBlink -= dt;
    if (this.nextBlink <= 0) { this.blink = 0.16; this.nextBlink = 2.5 + Math.random() * 4; }
    if (this.blink > 0) this.blink = Math.max(0, this.blink - dt);
    if (this.bubble > 0) this.bubble = Math.max(0, this.bubble - dt);
    if (this.reveal >= 1 && this.hintAt === undefined) this.hintAt = this.t + 3.5;     // a nudge, a few seconds in, for a while
    if (this.reveal >= 1 && !this.interacted) { const k = this.t - this.hintAt; this.hint = k < 0 ? 0 : Math.min(1, k / 0.6) * (k < 9 ? 1 : Math.max(0, 1 - (k - 9) / 0.6)); }
    this.updateBugs(dt);
    if (this.reveal > 0.55) this.updateMan(dt);

    const g = this.g, L = this.L;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, L.W, L.H);
    this.drawMonster();
    this.drawLedge();
    this.drawArrowAndPanel();
    const M = this.man;
    if (this.reveal > 0.55) {
      const al = Math.min(1, (this.reveal - 0.55) * 4);
      const lying = M.st === 'land' || M.st === 'ugh';
      this.drawMan(M.x, M.y, L.man.h * (lying || M.st === 'getup' ? 0.72 : 1) * (M.st === 'climb' ? 0.86 + 0.14 * Math.min(1, M.t / 2.6) : 1),
        M.pose, { face: M.face, rot: M.rot, alpha: al, noNet: lying });
    }
    this.drawLabelAndTally();
    for (const b of this.bugs) this.drawBug(b);
    this.drawPops(dt);
  },
};

/* ---- sound.js ---- */
/* =====================================================================
   sound.js — the forest ambience. Nothing is downloaded until sound starts.
   Browsers forbid audio before the visitor interacts, so it begins softly on
   their first tap / click / key (unless they muted it before), and the sound
   button turns it on and off. The loop is decoded with Web Audio and played
   gaplessly; at night it is muffled and quieter.
   ===================================================================== */
const Sound = {
  KEY: 'sneakyram-sound',
  init(btn) {
    this.btn = btn;
    this.src = btn.getAttribute('data-src');
    this.on = false;
    this.night = 0;
    let pref = null;
    try { pref = localStorage.getItem(this.KEY); } catch (e) { /* storage can be unavailable */ }
    this.wanted = pref !== 'off';
    this.sync();
    btn.addEventListener('click', () => (this.on ? this.stop() : this.start()));
    // the first real gesture anywhere else starts it (unless this visitor muted it last time)
    const first = (e) => {
      if (e.target && e.target.closest && e.target.closest('.sound')) return;   // the button handles itself
      for (const t of ['pointerup', 'touchend', 'keydown']) window.removeEventListener(t, first, true);
      if (this.wanted && !this.on) this.start();
    };
    for (const t of ['pointerup', 'touchend', 'keydown']) window.addEventListener(t, first, true);
    document.addEventListener('visibilitychange', () => {
      if (!this.ctx) return;
      if (document.hidden) this.ctx.suspend();
      else if (this.on) this.ctx.resume();
    });
  },
  save(v) { try { localStorage.setItem(this.KEY, v); } catch (e) { /* ignore */ } },
  sync() {
    this.btn.setAttribute('aria-pressed', this.on ? 'true' : 'false');
    this.btn.setAttribute('aria-label', this.on ? 'Turn sound off' : 'Turn sound on');
  },
  level() { return 0.42 * (1 - 0.4 * this.night); },
  start() {
    this.on = true; this.wanted = true;
    this.save('on'); this.sync();
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) throw new Error('no Web Audio');
        this.ctx = new AC();
        this.gain = this.ctx.createGain();
        this.gain.gain.value = 0;
        this.filter = this.ctx.createBiquadFilter();
        this.filter.type = 'lowpass';
        this.filter.Q.value = 0.5;
        this.filter.frequency.value = this.cutoff();
        this.filter.connect(this.gain);
        this.gain.connect(this.ctx.destination);
      }
      this.ctx.resume();                         // called inside the gesture, as browsers require
    } catch (e) { return this.fail(e); }
    this.load().then(() => {
      if (!this.on) return;
      if (!this.source) {
        const s = this.ctx.createBufferSource();
        s.buffer = this.buffer;
        s.loop = true;
        s.loopStart = this.loopStart;
        s.loopEnd = this.loopEnd;
        s.connect(this.filter);
        s.start(0, this.loopStart);
        this.source = s;
      }
      this.ramp(this.level(), 2.5);
    }).catch((e) => this.fail(e));
  },
  stop() {
    this.on = false; this.wanted = false;
    this.save('off'); this.sync();
    if (!this.ctx) return;
    this.ramp(0, 0.6);
    clearTimeout(this.sleep);
    this.sleep = setTimeout(() => { if (!this.on) this.ctx.suspend(); }, 700);
  },
  fail(e) {
    console.warn('[hero] sound unavailable', e);
    this.on = false; this.sync();
  },
  load() {
    if (!this.loading) {
      this.loading = fetch(this.src)
        .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); })
        .then((data) => new Promise((ok, no) => this.ctx.decodeAudioData(data, ok, no)))
        .then((buf) => {
          this.buffer = buf;
          // trim any encoder padding (true silence never occurs in a forest), so the loop is seamless
          const d = buf.getChannelData(0), sr = buf.sampleRate, lim = Math.min(d.length, sr * 0.25);
          let a = 0, b = d.length - 1;
          while (a < lim && Math.abs(d[a]) < 1e-4) a++;
          while (b > d.length - lim && Math.abs(d[b]) < 1e-4) b--;
          this.loopStart = a / sr;
          this.loopEnd = (b + 1) / sr;
        });
    }
    return this.loading;
  },
  ramp(to, secs) {
    const t = this.ctx.currentTime, g = this.gain.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(to, t + secs);
  },
  cutoff() { return 18000 * Math.pow(1500 / 18000, this.night); },   // night muffles the treble
  setNight(n) {
    if (Math.abs(n - this.night) < 0.01 && n !== 0 && n !== 1) return;
    this.night = n;
    if (!this.ctx || !this.on) return;
    const t = this.ctx.currentTime;
    this.filter.frequency.setTargetAtTime(this.cutoff(), t, 0.3);
    this.gain.gain.setTargetAtTime(this.level(), t, 0.5);
  },
};

/* ---- main.js ---- */
/* =====================================================================
   main.js — composition (from the sketch), day/night, the train's timetable,
   parallax, adaptive resolution and the frame loop
   ===================================================================== */

const params = new URLSearchParams(location.search);
const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ground height — must match groundH() in FS_LAYER */
function groundHeight(G, x) {
  const k = smoothstep(G[2], G[3], x);
  return G[0] + (G[1] - G[0]) * k + (0.005 * Math.sin(x * 4.1 + 1.3) + 0.003 * Math.sin(x * 9.7 + 0.2)) * (1 - 0.85 * k);
}
function smoothstep(a, b, x) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }
function lerp(a, b, t) { return a + (b - a) * t; }
function easeInOut(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }

/* All positions in scene units (1 = viewport height, origin bottom-left, y up).
   Landscape follows the pencil sketch: big cloud bank top-left, moon upper-centre, tree on the right
   with the boy under it, title left — and now a stone viaduct across the valley between them. */
function computeLayout(W, H) {
  const A = W / H;
  const L = { A, W, H };
  const t = smoothstep(0.75, 1.45, A);           // 0 = tall phone, 1 = wide desktop
  L.landscape = A >= 1.1;
  if (L.landscape) {
    const wide = smoothstep(1.2, 1.75, A);          // 0 ≈ 4:3, 1 ≈ 16:9 and wider
    L.moon = { x: A * lerp(0.5, 0.535, wide), y: 0.79, r: lerp(0.08, 0.088, wide) };
    L.trunkX = A - lerp(0.09, 0.115, wide);
    L.treeS = lerp(0.74, 1.0, wide);
    L.boyH = lerp(0.17, 0.2, wide);
    const bw = 0.74 * Math.min(1.1, Math.max(0.74, A / 1.78));
    L.groundLo = 0.062; L.groundHi = 0.112;
    L.clouds = [
      { seed: 37, x: A * 0.72, y: 0.82, w: 0.27, par: 0.008, amp: 0.02, per: 80, hatch: 0.6,
        spec: { n0: 6, rmax: 0.1, tilt: 0, profile: [[0, 0.03], [0.25, 0.15], [0.5, 0.2], [0.75, 0.12], [1, 0.02]] } },
      { seed: 23, x: A * 0.335, y: 0.43, w: 0.34, par: 0.011, amp: 0.025, per: 70, hatch: 0.8,
        spec: { n0: 9, rmax: 0.1, tilt: 0.02, profile: [[0, 0.04], [0.16, 0.14], [0.4, 0.22], [0.62, 0.18], [0.82, 0.11], [1, 0.03]] } },
      { seed: 11, x: -0.09, y: 0.53, w: bw, par: 0.016, amp: 0.014, per: 110, hatch: 1,
        spec: { n0: 10, rmax: 0.14, tilt: 0.06, profile: [[0, 0.22], [0.06, 0.34], [0.18, 0.40], [0.3, 0.37], [0.44, 0.29], [0.58, 0.21], [0.72, 0.13], [0.86, 0.07], [1, 0.02]] } },
    ];
    L.title = { size: Math.min(H * 0.16, W * 0.1), x: W * 0.075 };
  } else {
    L.moon = { x: A * 0.68, y: 0.80, r: lerp(0.058, 0.075, t) };
    L.trunkX = A - 0.05;
    L.treeS = lerp(0.5, 0.78, t);
    L.boyH = lerp(0.13, 0.16, t);
    L.groundLo = 0.05; L.groundHi = 0.08;
    L.clouds = [
      { seed: 23, x: A * 0.64, y: 0.6, w: 0.15, par: 0.01, amp: 0.008, per: 70, hatch: 0.5,
        spec: { n0: 6, rmax: 0.1, tilt: 0, profile: [[0, 0.03], [0.2, 0.12], [0.42, 0.17], [0.66, 0.13], [0.85, 0.08], [1, 0.02]] } },
      { seed: 11, x: -0.08, y: 0.74, w: A * 0.68, par: 0.014, amp: 0.01, per: 110, hatch: 1,
        spec: { n0: 13, rmax: 0.11, tilt: 0.05, profile: [[0, 0.24], [0.08, 0.36], [0.2, 0.4], [0.36, 0.34], [0.52, 0.26], [0.7, 0.15], [0.86, 0.07], [1, 0.02]] } },
    ];
    L.title = { size: Math.min(W * 0.18, H * 0.09), x: W * 0.08, bottom: H * 0.52 };
  }
  // the boy sits just left of the trunk, hands planted near its roots
  const cu = L.boyH / BOY_SIT_CU;                 // scene units per char unit
  L.hipX = L.trunkX - 335 * cu;
  const feetX = L.hipX - 450 * cu;
  // ground: low meadow under the title, rising to a knoll that is flat under the boy
  const rampEnd = feetX - 0.03;
  L.ground = [L.groundLo, L.groundHi, rampEnd - (L.landscape ? 0.45 : 0.3), rampEnd];
  L.shade = [L.trunkX - 0.17 * L.treeS, 0.36 * L.treeS];
  if (L.landscape) L.title.bottom = (groundHeight(L.ground, (W * 0.1) / H) + 0.085) * H;   // room for the breeze below
  // the viaduct: between the title and the boy in landscape; behind the tree, under the title, in portrait
  if (L.landscape) {
    const titleRight = (L.title.x + L.title.size * 2.12) / H;
    const x0 = Math.max(A * 0.355, titleRight + 0.09), x1 = Math.min(A * 0.70, feetX - 0.02);   // clear the title by an end-tree crown
    const trainH = lerp(0.034, 0.04, smoothstep(1.2, 1.75, A));
    L.via = { x0, x1, rail: 0.31, base: 0.07, n: Math.max(3, Math.round((x1 - x0) / 0.095)), trainH, speed: 0.048, ends: true };
    // the breeze: a current of air just over the grass, flowing left → right beneath the lettering
    const gy = groundHeight(L.ground, L.title.x / H + 0.12) + 0.015, base = (L.title.bottom + L.title.size * 0.08) / H;   // grass tips, letters' feet
    L.breeze = { x0: -0.1, x1: titleRight + 0.2, y: lerp(gy, base, 0.5), h: (base - gy) * 0.6, w: 0.012 };
  } else {
    const x0 = -0.2, x1 = A + 0.2;
    L.via = { x0, x1, rail: 0.455, base: 0.07, n: Math.max(3, Math.round((x1 - x0) / 0.125)), trainH: 0.032, speed: 0.042, ends: false };
    const base = (L.title.bottom + L.title.size * 0.08) / H, roof = L.via.rail + L.via.trainH * 1.3;
    L.breeze = { x0: -0.1, x1: A * 0.9, y: lerp(roof, base, 0.5), h: Math.max(0.012, (base - roof) * 0.6), w: 0.0095 };
  }
  return L;
}

/* ------------------------------ app ------------------------------ */
const App = {
  S: {
    time: params.has('t') ? parseFloat(params.get('t')) : 3,
    night: 0, nightFrom: 0, nightTo: 0, nightT0: -1, nightDur: 2.6,
    moonHover: 0, gust: 0, gustT: 0,
    par: [0, 0], parT: [0, 0],
    shoot: [0, 0, 0, -99], nextShoot: 6,
    starOff: [0, 0], fgOff: [0, 0], mgOff: [0, 0],
    moon: { x: 0, y: 0, r: 0.08 },
    ground: [0, 0, 0, 0],
    train: { visible: false, running: false, emit: false, x: 0, y: 0, chimney: null },
  },
  init() {
    this.hero = document.querySelector('.hero');
    this.canvas = document.querySelector('.scene');
    this.frozen = params.has('freeze');
    this.visible = true;
    this.buildToken = 0;
    this.makePainter();
    this.canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.painter = null; });
    this.canvas.addEventListener('webglcontextrestored', () => { this.makePainter(); this.build(true); });
    const forced = params.get('mode');
    const hour = new Date().getHours();
    const startNight = forced ? forced === 'night' : (hour < 6 || hour >= 18);
    this.S.night = this.S.nightFrom = this.S.nightTo = startNight ? 1 : 0;
    if (params.has('night')) this.S.night = parseFloat(params.get('night'));   // preview a mid-transition frame
    this.applyNightToDom(this.S.night);
    FX.init();
    Life.init();
    this.ft = [];
    if (typeof this.afterInit === 'function') this.afterInit();
    this.build(true);
    let rt;
    window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => this.build(false), 180); });
    window.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse') return;                  // a finger dragging shouldn't swing the sky around
      this.S.parT[0] = (e.clientX / innerWidth) * 2 - 1;
      this.S.parT[1] = (e.clientY / innerHeight) * 2 - 1;
    }, { passive: true });
    if ('IntersectionObserver' in window) {
      new IntersectionObserver((es) => { this.visible = es[0].isIntersecting && es[0].intersectionRatio > 0; }, { threshold: [0, 0.001] }).observe(this.hero);   // merely touching the edge of the screen doesn't count
    }
    this.last = performance.now();
    this.frames = 0;
    this._frame = (t) => this.frame(t);
    requestAnimationFrame(this._frame);
    if (params.has('bench')) window.__bench = { App: this, FX, Life, Hunt, buildTree, buildBackdropBack, buildBackdropFront, buildMeadow, buildSkyDetail, paintClumpMass, makeView, PAL, mulberry32 };   // test hook, only with ?bench
  },
  makePainter() {
    try {
      this.painter = new Painter(this.canvas);
    } catch (e) {
      console.warn('[hero] WebGL2 unavailable, using the CSS fallback.', e);
      document.documentElement.classList.add('no-webgl');
      this.painter = null;
    }
  },
  build(force) {
    const W = this.hero.clientWidth, H = this.hero.clientHeight;
    if (!force && W === this.W && H === this.H) return;        // mobile URL bars resize the window, not the hero
    this.W = W; this.H = H;
    const mobile = Math.min(W, H) < 700;
    let cdpr = Math.min(window.devicePixelRatio || 1, 2);
    if (W * H * cdpr * cdpr > 4.2e6) cdpr = Math.sqrt(4.2e6 / (W * H));
    if (params.has('dpr')) cdpr = parseFloat(params.get('dpr'));
    this.dpr = cdpr;
    if (!this.qScale) this.qScale = this.qStart = params.has('scale') ? parseFloat(params.get('scale')) : Math.min(cdpr, mobile ? 1.4 : 1.5);
    this.qMin = 0.75;
    const token = ++this.buildToken;
    this.building = true;
    this.paint(computeLayout(W, H), W, H, token).catch((e) => { console.error('[hero] painting failed', e); this.building = false; });
  },
  /* Paint the scene in slices, yielding between them so the page stays responsive while it opens.
     Nothing is shown until every layer is ready; the old frame stays on screen during a rebuild. */
  async paint(L, W, H, token) {
    const P = this.painter, S = this.S;
    const bt = this.buildMs = {}, now = () => performance.now(), t0 = now();
    let tp = t0;
    const lap = (key) => { const t = now(); bt[key] = Math.round(t - tp); tp = t; };
    const slice = () => new Promise((r) => setTimeout(r, 0));
    const alive = () => token === this.buildToken && P === this.painter;
    let boyLayer = null;
    if (P) {
      const k = Math.round(H * this.qScale);                // the canvas height this paint is for
      P.bakeMoon();
      P.setStars(mulberry32(5));
      P.setClouds(L.clouds.map(c => Object.assign({ warp: 0.005 }, c)), L.moon, k); lap('clouds');
      // the boy's three textures decode off the main thread while the rest is painted
      const cuPx = (L.boyH * k) / BOY_SIT_CU;
      const boyJob = Promise.all([Boy.raster({}, cuPx), Boy.raster({ blink: true }, cuPx), Boy.raster({ rimOnly: true }, cuPx)])
        .catch((e) => { console.warn('[hero] could not paint the boy', e); return null; });
      await slice(); if (!alive()) return;
      const sky = buildSkyDetail(L, k);
      P.setLayer('skyDetail', sky.day, sky.night, sky.rect, { mode: 1, tiles: [sky.day, sky.night], tileCols: 8 }); lap('sky');
      await slice(); if (!alive()) return;
      const steps = buildTreeSteps({ seed: 7, s: L.treeS, pxPerUnit: k });
      let st;
      while (!(st = steps.next()).done) { await slice(); if (!alive()) return; }
      const tree = st.value;
      const baseY = groundHeight(L.ground, L.trunkX) - 0.012;
      L.tree = tree; L.treeBase = [L.trunkX, baseY];
      P.setLayer('tree', tree.canvas, null, [L.trunkX + tree.rect[0], baseY + tree.rect[1], tree.rect[2], tree.rect[3]],
        { sway: [0.007, 1, tree.pivotUv[0], tree.pivotUv[1]], tiles: true, tileCols: 6, tileMargin: 0.04 });
      tree.canvas = null; lap('tree');
      await slice(); if (!alive()) return;
      const back = buildBackdropBack(L, k);
      P.setLayer('backdrop', back.canvas, null, back.rect, { tiles: true, tileCols: 10 }); lap('valley');
      await slice(); if (!alive()) return;
      const front = buildBackdropFront(L, k);
      P.setLayer('backdropFront', front.canvas, null, front.rect, { tiles: true, tileCols: 10 }); lap('woods');
      await slice(); if (!alive()) return;
      const md = buildMeadow(L, k);
      P.setLayer('meadow', md.canvas, null, md.rect, { sway: [0.0026, 2, 0, 0] }); lap('meadow');
      const tr = L.train = buildTrain(k, L.via.trainH);
      P.setLayer('train', tr.canvas, tr.glow, tr.rect, { mode: 2, emit: [0.03, 1.0], clip: L.via.ends ? [L.via.x0 + 0.004, L.via.x1 - 0.004] : null });
      if (!P.atlas) P.setAtlas(buildAtlas(), ATLAS_COLS, ATLAS_ROWS);
      lap('train+atlas');
      const boy = await boyJob;
      if (!alive()) return;
      P.dropLayer('boy');
      if (boy) {
        const [open, shut, rim] = boy, cu = L.boyH / BOY_SIT_CU, gy = groundHeight(L.ground, L.hipX);
        boyLayer = P.setLayer('boy', open, rim, [L.hipX + BOY_VIEW[0] * cu, gy - (BOY_VIEW[1] + BOY_VIEW[3]) * cu, BOY_VIEW[2] * cu, BOY_VIEW[3] * cu],
          { mode: 2, emit: [0, 0.9], alt: shut, breath: 0.006 });
      }
      lap('boy');
      // timetable: one deterministic loop (handy for screenshots), already on the bridge at load
      const v = L.via;
      const startX = v.ends ? v.x1 + 0.01 : L.A + 0.03, endX = v.ends ? v.x0 - 0.01 : -0.03;
      const run = (startX - endX + tr.len) / v.speed;
      this.timetable = { startX, run, period: run + 6.5, offset: ((startX - (v.ends ? v.x1 - (v.x1 - v.x0) * 0.32 : L.A * 0.62)) / v.speed) - 3 };
      P.resize(W, H, this.qScale);
    } else {
      L.tree = null; L.treeBase = [L.trunkX, 0.1];
    }
    // commit: the new layout goes live in one step
    this.L = L;
    S.ground = L.ground;
    S.moon.r = L.moon.r;
    FX.resize(L);
    Life.resize(L);
    this.boyReady = true;
    this.nextBlink = S.time + 2.5;
    this.ft.length = 0; this.sinceCommit = 0;
    bt.total = Math.round(now() - t0);
    this.building = false;
    if (typeof this.afterBuild === 'function') this.afterBuild();
    if (!this.shown) { this.shown = true; if (typeof this.onFirstPaint === 'function') this.onFirstPaint(); }
    return boyLayer;
  },
  toggleNight() {
    const S = this.S;
    S.nightFrom = S.night;
    S.nightTo = S.nightTo > 0.5 ? 0 : 1;
    S.nightT0 = S.time;
    S.nightDur = REDUCED ? 0.01 : 2.6;
    if (typeof this.onToggle === 'function') this.onToggle(S.nightTo);
  },
  applyNightToDom(n) {
    document.documentElement.style.setProperty('--night', n.toFixed(4));
    if (typeof Sound !== 'undefined' && Sound.btn) Sound.setNight(n);
  },
  /* Drop resolution (not frames) when the device can't keep up; decide within about a second.
     If it later runs calmly at the display's rate, step back up once; if that can't hold, stay put. */
  govern(rawMs) {
    if (this.frozen || params.has('scale') || !this.painter) return;
    if (++this.sinceCommit < 45 || rawMs > 250) return;     // let startup GPU work drain; ignore tab switches
    this.ft.push(rawMs);
    if (this.ft.length < 24) return;
    const a = this.ft.slice().sort((x, y) => x - y), p50 = a[12], p80 = a[19];
    this.ft.length = 0;
    if (p50 > 21 && this.qScale <= this.qMin + 0.01) {
      this.minInterval = 31;                 // even the lowest resolution can't hold it: a steady 30 fps beats a jittery 45
    } else if (p50 > 21) {
      if (this.upTried) this.lockUp = true;
      this.qScale = Math.max(this.qMin, this.qScale * 0.82);
      this.painter.setScale(this.qScale);
      this.calm = 0;
    } else if (p80 < 18.5 && this.qScale < this.qStart - 0.01 && !this.lockUp) {
      if (++this.calm >= 3) {
        this.qScale = Math.min(this.qStart, this.qScale / 0.82);
        this.painter.setScale(this.qScale);
        this.calm = 0; this.upTried = true;
      }
    } else this.calm = 0;
  },
  frame(now) {
    requestAnimationFrame(this._frame);
    const rawMs = now - this.last;
    if (rawMs < (this.minInterval || 9.5) && !this.frozen) return;      // 120 Hz screens: paint every other refresh
    this.last = now;
    if (this.building || !this.visible || document.hidden) return;
    this.govern(rawMs);
    const S = this.S, L = this.L;
    let dt = Math.min(0.05, rawMs / 1000);
    if (this.frozen) dt = 0;
    if (REDUCED) dt *= 0.35;
    S.time += dt;
    // day ↔ night easing
    if (S.nightT0 >= 0) {
      const k = Math.min(1, (S.time - S.nightT0) / S.nightDur);
      S.night = lerp(S.nightFrom, S.nightTo, easeInOut(k));
      if (k >= 1) S.nightT0 = -1;
      this.applyNightToDom(S.night);
    }
    // parallax follows the pointer, softly
    const pk = 1 - Math.exp(-dt * 2.2);
    S.par[0] += (S.parT[0] - S.par[0]) * pk;
    S.par[1] += (S.parT[1] - S.par[1]) * pk;
    const px = S.par[0], py = -S.par[1];
    const m = REDUCED ? 0 : 1;
    S.moon.x = L.moon.x - px * 0.006 * m;
    S.moon.y = L.moon.y - py * 0.005 * m;
    S.starOff = [px * 0.004 * m, py * 0.003 * m];
    S.mgOff = [-px * 0.008 * m, -py * 0.003 * m];
    S.fgOff = [-px * 0.02 * m, -py * 0.008 * m];
    // gusts now and then
    S.gustT -= dt;
    if (S.gustT <= 0) { S.gustT = 7 + Math.random() * 9; S.gustAmp = 0.5 + Math.random() * 0.7; S.gustStart = S.time; }
    const ga = S.time - (S.gustStart || -99);
    S.gust = ga < 4 ? Math.sin(Math.PI * ga / 4) * (S.gustAmp || 0) : 0;
    // shooting stars at night
    if (S.night > 0.9 && S.time > S.nextShoot && !REDUCED) {
      S.shoot = [L.A * (0.15 + Math.random() * 0.55), 0.78 + Math.random() * 0.18, Math.PI * (1.08 + Math.random() * 0.14), S.time];
      S.nextShoot = S.time + 9 + Math.random() * 14;
    }
    const P = this.painter;
    if (P) {
      // the train crosses the viaduct, waits, and comes round again
      const T = S.train, tt = this.timetable;
      if (tt && L.train) {
        const ph = ((S.time + tt.offset) % tt.period + tt.period) % tt.period;
        T.running = ph < tt.run;
        T.visible = T.running;
        T.x = tt.startX - L.via.speed * ph;
        T.y = L.via.rail;
        T.chimney = [T.x + L.train.chimney[0], T.y + L.train.chimney[1]];
        const lo = L.via.ends ? L.via.x0 - 0.06 : -0.1, hi = L.via.ends ? L.via.x1 + 0.06 : L.A + 0.1;
        T.emit = T.running && T.chimney[0] > lo && T.chimney[0] < hi;
      }
      for (const c of P.clouds) {
        const ph = (c.seed % 17) * 0.7;
        c.px = c.x + Math.sin(S.time * 2 * Math.PI / c.per + ph) * c.amp - px * c.par * m;
        c.py = c.y + Math.sin(S.time * 2 * Math.PI / (c.per * 1.3) + ph * 2) * c.amp * 0.15 - py * c.par * 0.5 * m;
      }
      // blink
      const boy = P.layers.boy;
      if (boy) {
        boy.useAlt = false;
        if (S.time > this.nextBlink) {
          if (S.time - this.nextBlink < 0.13) boy.useAlt = true;
          else this.nextBlink = S.time + 3 + Math.random() * 4;
        }
      }
      FX.update(dt, S, P);
      Life.update(dt, S, P);
      if (typeof this.afterFrame === 'function') this.afterFrame(dt);
      P.render(S);
    }
    this.frames++;
    if (this.frames >= 3 && this.boyReady && !this.building) window.__ready = true;
  },
};

/* ---- ui.js ---- */
/* =====================================================================
   ui.js — title placement, the day/night switch (button + moon), entrance, boot
   ===================================================================== */

App.afterInit = function () {
  const S = this.S;
  this.btn = document.querySelector('.toggle');
  const syncBtn = (toNight) => {
    this.btn.setAttribute('aria-pressed', toNight ? 'true' : 'false');
    this.btn.setAttribute('aria-label', toNight ? 'Switch to day' : 'Switch to night');
    document.documentElement.classList.toggle('is-night', !!toNight);
  };
  syncBtn(S.nightTo > 0.5);
  this.onToggle = syncBtn;
  this.btn.addEventListener('click', () => this.toggleNight());
  const sb = document.querySelector('.sound');
  if (sb) { Sound.night = S.nightTo; Sound.init(sb); }
  // the moon is a switch too; petals dodge the pointer
  const toScene = (e) => {
    const r = this.hero.getBoundingClientRect();
    return [(e.clientX - r.left) / r.height, 1 - (e.clientY - r.top) / r.height];
  };
  this.hero.addEventListener('pointermove', (e) => {
    const [x, y] = toScene(e);
    const over = this.overMoon(x, y);
    if (over !== this.moonOver) { this.hero.style.cursor = over ? 'pointer' : ''; this.moonOver = over; }
    FX.pointer(x, y);
  }, { passive: true });
  this.hero.addEventListener('click', (e) => {
    const [x, y] = toScene(e);
    if (this.overMoon(x, y)) this.toggleNight(); else Life.poke(x, y);   // a tap near the tree startles the birds
  });
};

// one orchestrated entrance, once the whole painting is ready: it fades up, then the title is brushed in
App.onFirstPaint = function () {
  requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.add('is-in')));
};

App.overMoon = function (x, y) {
  const m = this.S.moon;
  return Math.hypot(x - m.x, y - m.y) < m.r * 1.08;
};

App.afterBuild = function () {
  const T = this.L.title;
  const title = document.querySelector('.title');
  title.style.setProperty('--title-size', T.size + 'px');
  title.style.setProperty('--title-x', T.x + 'px');
  title.style.setProperty('--title-b', T.bottom + 'px');
};

App.afterFrame = function (dt) {
  const S = this.S;
  S.moonHover += ((this.moonOver ? 1 : 0) - S.moonHover) * Math.min(1, dt * 6);
};

function boot() {
  App.init();
  try { Hunt.init(); } catch (e) { console.error(e); }   // the sketchbook page below must never take the painting down with it
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();

})();
