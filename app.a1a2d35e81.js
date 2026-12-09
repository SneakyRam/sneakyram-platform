(() => {
'use strict';
/* ---- gl.js ---- */
/* =====================================================================
   gl.js — WebGL2 painting: sky, moon, stars, clouds, tree, ground
   Scene units: 1 unit = viewport height. x ∈ [0, aspect], y ∈ [0, 1], y up.
   ===================================================================== */

const GLSL_COMMON = `
precision highp float;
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
// night factor with a gentle top-down sweep while the sky changes
float nightAt(float night, float y){ return smoothstep(0., 1., clamp(night*1.4 - (1.-y)*0.4, 0., 1.)); }
vec3 skyDay(float y){
  vec3 c = mix(vec3(0.74,0.87,0.965), vec3(0.45,0.68,0.92), smoothstep(0.0, 0.26, y));
  c = mix(c, vec3(0.22,0.45,0.85), smoothstep(0.20, 0.62, y));
  c = mix(c, vec3(0.10,0.25,0.64), smoothstep(0.58, 1.05, y));
  return c;
}
vec3 skyNight(float y){
  vec3 c = mix(vec3(0.15,0.22,0.38), vec3(0.075,0.125,0.26), smoothstep(0.0, 0.24, y));
  c = mix(c, vec3(0.035,0.065,0.16), smoothstep(0.18, 0.60, y));
  c = mix(c, vec3(0.012,0.022,0.06), smoothstep(0.55, 1.05, y));
  return c;
}
`;

const VS_FULL = `#version 300 es
layout(location=0) in vec2 aPos;
out vec2 vUv;
void main(){ vUv = aPos*0.5+0.5; gl_Position = vec4(aPos, 0., 1.); }`;

// quad placed in scene units
const VS_RECT = `#version 300 es
layout(location=0) in vec2 aPos;
uniform vec4 uRect;   // x0, y0, w, h (scene units)
uniform vec2 uView;   // (aspect, 1)
out vec2 vUv; out vec2 vP;
void main(){
  vUv = aPos;
  vP = uRect.xy + aPos * uRect.zw;
  gl_Position = vec4(vP / uView * 2. - 1., 0., 1.);
}`;

/* ---------------------------- SKY ---------------------------- */
const FS_SKY = `#version 300 es
${GLSL_COMMON}
uniform vec2 uRes;
uniform float uTime, uNight, uHover;
uniform vec3 uMoon;     // x, y, radius (scene units, parallax applied)
uniform vec2 uStarOff;
uniform vec4 uShoot;    // x, y, angle, start time
out vec4 o;

float blobG(vec2 q, vec2 c, vec2 r){ vec2 d = (q-c)/r; return exp(-dot(d,d)*1.6); }
float maria(vec2 q){
  // soft union of the near-side maria: Imbrium, Serenitatis, Tranquillitatis, Crisium,
  // Fecunditatis, Nectaris, Procellarum, Nubium, Humorum, Frigoris, Vaporum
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
float moonAlbedo(vec2 q){
  vec2 wq = q + vec2(fbm(q*2.6 + 3.), fbm(q*2.6 + 11.)) * 0.13;
  float m = smoothstep(0.3, 0.85, maria(wq) + fbm(q*4.1 + 7.)*0.35);
  float det = fbm(q*9. + 2.)*0.5 + fbm(q*23. + 9.)*0.28;
  float alb = mix(0.96, 0.70, m) * (0.94 + det*0.18);
  vec2 tq = q - vec2(-0.12, -0.70);             // Tycho + rays
  float tl = length(tq);
  float ang = atan(tq.y, tq.x);
  float rays = pow(clamp(gnoise(vec2(ang*5., 3.))*0.6 + 0.5 + gnoise(vec2(ang*14., 7.))*0.3, 0., 1.), 5.) * exp(-tl*2.4);
  alb += exp(-tl*tl*1100.)*0.35 + rays*0.22*(1.-m*0.7);
  vec2 c1 = q - vec2(-0.30, 0.12), c2 = q - vec2(-0.56, 0.10), c3 = q - vec2(0.62, 0.55);
  alb += exp(-dot(c1,c1)*1800.)*0.22 + exp(-dot(c2,c2)*2600.)*0.18 + exp(-dot(c3,c3)*2400.)*0.12;
  return alb;
}
vec3 stars(vec2 p){
  vec3 acc = vec3(0.);
  float pxs = 1. / uRes.y;
  for (int L = 0; L < 3; L++){
    float fl = float(L);
    float sc = 30. + fl * 34.;
    vec2 g = p * sc + fl * 13.7;
    vec2 id = floor(g);
    vec2 f = fract(g);
    float h = hash12(id + fl*31.);
    if (h < 0.885 + fl*0.025) continue;
    vec2 c = 0.15 + 0.7*hash22(id + 5.3);
    float dist = length((f - c) / sc) / pxs;               // in device pixels
    float b = pow(hash12(id*1.37 + 2.), 3.0) * (1.25 - fl*0.3) + 0.08;
    float tw = 0.6 + 0.4 * sin(uTime * (1.2 + h*4.) + h*60.);
    float s = exp(-dist*dist / (0.55 + b*1.9)) * b * tw;
    vec3 tint = mix(vec3(0.72,0.83,1.0), vec3(1.0,0.93,0.82), hash12(id+9.));
    acc += tint * s * 1.7;
  }
  return acc;
}
float shooting(vec2 p){
  float age = uTime - uShoot.w;
  if (age < 0. || age > 1.3) return 0.;
  vec2 dir = vec2(cos(uShoot.z), sin(uShoot.z));
  vec2 head = uShoot.xy + dir * age * 0.75;
  vec2 rel = p - head;
  float along = -dot(rel, dir);
  float perp = abs(dot(rel, vec2(-dir.y, dir.x)));
  float w = 1.1 / uRes.y;
  float k = smoothstep(0.20, 0.0, along) * step(-w, along) * exp(-perp*perp/(w*w));
  k += exp(-dot(rel,rel)/(w*w*4.)) * 0.8;
  return k * smoothstep(0., 0.12, age) * smoothstep(1.3, 0.75, age);
}
void main(){
  vec2 p = gl_FragCoord.xy / uRes.y;
  float y = p.y;
  float n = nightAt(uNight, y);
  vec3 col = mix(skyDay(y), skyNight(y), n);
  // slow painterly variation in the sky wash
  col *= 1.0 + (fbm(p*vec2(1.1, 2.2) + vec2(uTime*0.004, 0.))*0.07) * (1. - n*0.5);

  vec2 mq = (p - uMoon.xy) / uMoon.z;
  float md = length(mq);
  float rim = max(md - 1., 0.);
  // night: big soft halo + brighter sky around the moon
  col += vec3(0.42, 0.53, 0.82) * (exp(-rim*2.6)*0.38 + exp(-rim*0.5)*0.13) * n * (1. + uHover*0.45);
  // day: faint bright air around it
  col += vec3(0.85, 0.92, 1.0) * exp(-rim*3.2) * 0.07 * (1. - n) * (1. + uHover);

  float starVis = smoothstep(0.45, 1.0, n) * smoothstep(0.16, 0.42, y) * smoothstep(1.6, 5.0, md);
  if (starVis > 0.002) col += stars(p + uStarOff) * starVis;
  col += vec3(0.85, 0.9, 1.0) * shooting(p) * n * 1.5;

  // the moon
  float px = 1.25 / (uRes.y * uMoon.z);
  float disc = 1. - smoothstep(1. - px, 1. + px, md);
  if (disc > 0.) {
    float z = sqrt(max(0., 1. - md*md));
    float alb = moonAlbedo(mq) * mix(0.82, 1.0, pow(z, 0.45));
    vec3 moonN = vec3(1.0, 0.972, 0.915) * alb * 1.10;
    // daytime moon: the blue sky shows through the dark maria
    vec3 moonD = mix(col, vec3(0.955, 0.975, 1.0), clamp(0.3 + (alb - 0.66) * 1.15, 0., 0.66));
    col = mix(col, mix(moonD, moonN, n), disc);
  }
  col += (hash12(gl_FragCoord.xy + fract(uTime)*91.) - 0.5) * (1.5/255.);
  o = vec4(col, 1.);
}`;

/* ------------------------- CLOUD BAKE ------------------------- */
// Each cloud is a cluster of 3D spheres ("cauliflower" cumulus). We render it once,
// orthographically from the front, into textures: front-surface normal + depth (depth test),
// and back-surface depth (MIN blend). Thickness → alpha, heightfield → ambient occlusion.
const VS_SPHERE = `#version 300 es
layout(location=0) in vec2 aPos;      // quad corner -1..1
layout(location=1) in vec4 aSphere;   // x, y, z, r (cloud-local units)
uniform vec4 uBounds;                 // x0, y0, x1, y1
out vec2 vC; out vec4 vS;
void main(){
  vC = aPos * 1.16; vS = aSphere;
  vec2 pos = aSphere.xy + vC * aSphere.w;
  vec2 uv = (pos - uBounds.xy) / (uBounds.zw - uBounds.xy);
  gl_Position = vec4(uv*2.-1., 0., 1.);
}`;
const FS_SPHERE_FRONT = `#version 300 es
precision highp float;
in vec2 vC; in vec4 vS;
uniform float uZmax;
out vec4 o;
float lobe(vec2 c, vec4 S){
  float th = atan(c.y, c.x);
  float sd = fract(S.x*91.7 + S.y*47.3 + S.z*13.1) * 6.283;
  return 1. + 0.075*sin(th*5. + sd) + 0.045*sin(th*9. + sd*1.7) + 0.03*sin(th*14. + sd*2.3);
}
void main(){
  float lb = lobe(vC, vS);
  float d2 = dot(vC, vC) / (lb*lb);
  if (d2 > 1.) discard;
  float s = sqrt(1. - d2);
  float z = vS.z + s * vS.w;
  gl_FragDepth = clamp(0.5 - 0.5 * z / uZmax, 0., 1.);
  o = vec4((vC/lb)*0.5+0.5, 0.5 + 0.5*z/uZmax, 1.);
}`;
const FS_SPHERE_BACK = `#version 300 es
precision highp float;
in vec2 vC; in vec4 vS;
uniform float uZmax;
out vec4 o;
float lobe(vec2 c, vec4 S){
  float th = atan(c.y, c.x);
  float sd = fract(S.x*91.7 + S.y*47.3 + S.z*13.1) * 6.283;
  return 1. + 0.075*sin(th*5. + sd) + 0.045*sin(th*9. + sd*1.7) + 0.03*sin(th*14. + sd*2.3);
}
void main(){
  float lb = lobe(vC, vS);
  float d2 = dot(vC, vC) / (lb*lb);
  if (d2 > 1.) discard;
  float z = vS.z - sqrt(1. - d2) * vS.w;
  o = vec4(0.5 + 0.5*z/uZmax, 0., 0., 1.);
}`;
const FS_COMBINE = `#version 300 es
${GLSL_COMMON}
in vec2 vUv;
uniform sampler2D uFront, uBack;
uniform vec4 uBounds;
uniform float uZmax, uBaseTilt, uSeed;
out vec4 o;
float zAt(vec2 uv){ vec4 f = texture(uFront, uv); return f.a < 0.5 ? -9.0 : (f.b*2.-1.)*uZmax; }
void main(){
  vec4 f = texture(uFront, vUv);
  if (f.a < 0.5) { o = vec4(0., 0.5, 0.5, 1.); return; }
  float z1 = (f.b*2.-1.)*uZmax;
  float z0 = (texture(uBack, vUv).r*2.-1.)*uZmax;
  float a = 1. - exp(-max(z1 - z0, 0.) * 70.);
  vec2 lp = mix(uBounds.xy, uBounds.zw, vUv);
  // soft, slightly ragged flat base
  float base = uBaseTilt * lp.x + (fbm(vec2(lp.x*14., uSeed)) * 0.012);
  a *= smoothstep(base - 0.01, base + 0.05, lp.y + fbm(vec2(lp.x*30., uSeed + 3.))*0.01);
  // ambient occlusion from the front heightfield
  vec2 span = uBounds.zw - uBounds.xy;
  float occ = 0.;
  for (int i = 0; i < 20; i++){
    float fi = float(i);
    float ang = fi * 2.39996 + uSeed;
    float rad = 0.006 + 0.045 * (fi + 0.5) / 20.;
    vec2 off = vec2(cos(ang), sin(ang)) * rad / span;
    float zs = zAt(vUv + off);
    occ += clamp((zs - z1) / (rad * 1.6), 0., 1.);
  }
  float ao = clamp(1. - occ / 20. * 1.1, 0., 1.);
  // big-form normal: least-squares gradient of the blurred thickness field
  vec2 gsum = vec2(0.); float wsum = 0.;
  for (int i = 0; i < 28; i++){
    float fi = float(i);
    float ang = fi * 2.39996 + 1.3;
    float rad = 0.07 * sqrt((fi + 0.5) / 28.);
    vec2 o2 = vec2(cos(ang), sin(ang)) * rad;
    vec2 uv2 = vUv + o2 / span;
    vec4 f2 = texture(uFront, uv2);
    float T = 0.;
    if (f2.a > 0.5) T = max((f2.b*2.-1.)*uZmax - (texture(uBack, uv2).r*2.-1.)*uZmax, 0.);
    gsum += T * o2; wsum += dot(o2, o2);
  }
  vec2 grad = gsum / max(wsum, 1e-6);
  vec3 Nmac = normalize(vec3(-grad * 0.5, 1.));
  vec3 Nmic = vec3(f.rg*2.-1., 0.);
  Nmic.z = sqrt(max(0., 1. - dot(Nmic.xy, Nmic.xy)));
  vec3 N = normalize(mix(Nmac, Nmic, 0.5));
  o = vec4(a, N.xy*0.5+0.5, ao);
}`;

/* --------------------------- CLOUDS --------------------------- */
const FS_CLOUD = `#version 300 es
${GLSL_COMMON}
in vec2 vUv; in vec2 vP;
uniform sampler2D uTex;
uniform vec4 uBounds;
uniform float uTime, uNight, uSeed, uHaze, uTop;
uniform vec3 uMoon;
out vec4 o;
float bump(vec2 q){ return gnoise(q*55.)*0.6 + gnoise(q*120. + 3.)*0.3; }
float selfShadow(vec2 uv, vec2 dirLocal, vec2 span, float jit){
  vec2 st = dirLocal / span * 0.021;
  float acc = 0.;
  for (int i = 0; i < 16; i++) acc += texture(uTex, uv + st * (float(i) + 0.75 + jit * 0.25)).r;
  return exp(-acc * 0.125);
}
void main(){
  float t = uTime;
  vec2 span = uBounds.zw - uBounds.xy;
  vec2 w1 = vec2(gnoise(vUv*vec2(2.4, 2.4*span.y/span.x) + vec2(t*0.017, uSeed)),
                 gnoise(vUv*vec2(2.4, 2.4*span.y/span.x) + vec2(uSeed + 4.1, -t*0.015)));
  vec2 w2 = vec2(gnoise(vUv*9. + vec2(t*0.045, uSeed*1.7)), gnoise(vUv*9. + vec2(-t*0.04, uSeed + 9.)));
  vec2 uv = vUv + (w1*0.011 + w2*0.0035) * vec2(1., span.x/span.y);
  vec4 b = texture(uTex, uv);
  float a = b.r;
  if (a < 0.003) discard;
  vec2 lp = mix(uBounds.xy, uBounds.zw, uv);
  vec2 nxy = b.gb*2.-1.;
  // painterly micro-billows that slowly boil
  vec2 q = lp + vec2(t*0.0015, -t*0.001);
  float e = 0.0025;
  vec2 g = vec2(bump(q + vec2(e,0.)) - bump(q - vec2(e,0.)), bump(q + vec2(0.,e)) - bump(q - vec2(0.,e))) / (2.*e);
  nxy -= g * 0.0016;
  nxy *= min(1., 0.999 / max(length(nxy), 1e-4));
  vec3 N = vec3(nxy, sqrt(max(0., 1. - dot(nxy, nxy))));
  float ao = b.a;
  float hb = clamp(lp.y / uTop, 0., 1.);
  float n = nightAt(uNight, vP.y);
  vec3 sky = mix(skyDay(vP.y), skyNight(vP.y), n);

  /* ---- day: sun high, front-left ---- */
  vec3 L = normalize(vec3(-0.34, 0.80, 0.50));
  float jit = hash12(gl_FragCoord.xy);
  float sun = selfShadow(uv, normalize(L.xy), span, jit);
  float d = dot(N, L);
  float sh = smoothstep(-0.2, 0.75, d) * mix(0.2, 1.0, smoothstep(0.06, 0.7, sun));
  vec3 cDeep = vec3(0.35, 0.45, 0.76), cShad = vec3(0.58, 0.66, 0.88), cMid = vec3(0.87, 0.9, 0.975), cLit = vec3(1.0, 0.995, 0.982);
  vec3 day = mix(cShad, cMid, smoothstep(0.18, 0.5, sh));
  day = mix(day, cLit, smoothstep(0.55, 0.88, sh));
  day = mix(cDeep, day, smoothstep(0.25, 0.85, ao));
  day = mix(day, sky * 1.12, (1. - sh) * 0.22);                 // sky-blue fill in the shadows
  day = mix(day * vec3(0.80, 0.85, 0.96), day, smoothstep(0.0, 0.42, hb)); // shaded underside
  float thinD = 1. - smoothstep(0.0, 0.75, a);
  day += vec3(1.0) * thinD * 0.10 * smoothstep(0.3, 0.9, sh);   // sunlit translucent edges

  /* ---- night: lit only by the moon (behind the cloud layer) ---- */
  vec2 toM = uMoon.xy - vP;
  float dm = length(toM);
  vec3 Lm = normalize(vec3(toM, -0.32));
  float near = exp(-dm * 1.5);
  float msh = n > 0.01 ? selfShadow(uv, toM / max(dm, 1e-4), span, jit) : 1.;
  vec3 night = vec3(0.105, 0.125, 0.205) * (0.55 + 0.45*ao) * (0.72 + 0.28*hb);
  night += vec3(0.16, 0.19, 0.30) * max(N.y, 0.) * (0.5 + 0.5*msh);                 // sky-dome light on the tops
  night += vec3(0.36, 0.42, 0.60) * max(dot(N, Lm)*0.7 + 0.3, 0.) * (0.2 + 0.95*near) * mix(0.2, 1., msh);
  float side = max(dot(normalize(N.xy + 1e-4), toM / max(dm, 1e-4)), 0.);
  float rim = pow(1. - N.z, 2.5) * side;
  night += vec3(0.80, 0.87, 1.0) * rim * (0.25 + 2.2*near) * mix(0.35, 1., msh);   // silver lining
  night += vec3(0.58, 0.67, 0.95) * thinD * (0.08 + 1.3*near);
  night = mix(night, sky, 0.18);

  vec3 col = mix(day, night, n);
  col = mix(col, sky, uHaze * 0.45);
  a *= 1. - uHaze * 0.25;
  o = vec4(col * a, a);
}`;

/* ---------------------------- TREE ---------------------------- */
const FS_TREE = `#version 300 es
${GLSL_COMMON}
in vec2 vUv; in vec2 vP;
uniform sampler2D uTex;
uniform vec2 uPivot;     // trunk base, in uv
uniform vec2 uSpan;      // tree texture size in scene units
uniform float uTime, uNight, uGust;
out vec4 o;
void main(){
  float t = uTime;
  vec2 d = (vUv - uPivot) * uSpan;
  float r = length(d);
  float w = smoothstep(0.06, 0.75, r); w *= w;
  float wave = sin(t*0.62 - vP.x*2.2) * 0.55 + sin(t*1.07 - vP.x*3.7 + 1.3) * 0.25 + gnoise(vP*2.2 + vec2(t*0.23, 0.)) * 0.6;
  wave *= 1. + uGust;
  float flutter = gnoise(vP*34. + vec2(t*1.6, -t*0.9));
  vec2 disp = (vec2(1.0, 0.28) * wave * 0.0065 + vec2(0.6, 1.0) * flutter * 0.0014 * smoothstep(0.15, 0.4, r)) * w;
  vec4 c = texture(uTex, vUv - disp / uSpan);
  if (c.a < 0.004) discard;
  vec3 rgb = c.rgb / c.a;
  float n = nightAt(uNight, vP.y);
  float l = dot(rgb, vec3(0.3, 0.59, 0.11));
  vec3 nightC = rgb * vec3(0.17, 0.21, 0.36);
  nightC = mix(nightC, vec3(0.58, 0.66, 0.92) * l, smoothstep(0.55, 0.95, l) * 0.62);
  rgb = mix(rgb, nightC, n);
  o = vec4(rgb * c.a, c.a);
}`;

/* --------------------------- GROUND --------------------------- */
const FS_GROUND = `#version 300 es
${GLSL_COMMON}
uniform vec2 uRes;
uniform float uTime, uNight, uGust;
uniform vec2 uOff;
uniform vec4 uG;        // base height, plateau height, ramp start x, ramp end x
uniform vec4 uShade;    // shadow centre x, half width, strength, trunk x
uniform vec3 uMoon;
out vec4 o;
float groundH(float x){
  float k = smoothstep(uG.z, uG.w, x);
  return uG.x + (uG.y - uG.x) * k + (0.005*sin(x*4.1 + 1.3) + 0.003*sin(x*9.7 + 0.2)) * (1. - 0.85*k);
}
float hillsH(float x){
  float h = 0.085 + 0.03*sin(x*2.3 + 0.7) + 0.018*sin(x*5.1 + 2.0) + 0.01*fbm(vec2(x*3.,1.));
  return mix(h, groundH(x) - 0.02, smoothstep(uG.z, uG.w, x));   // sink behind the knoll
}
float blades(vec2 p, float g, float dens, float hmax, float seed, out float hn){
  hn = 0.;
  float h = p.y - g;
  if (h > hmax) return 0.;
  if (h < 0.) { hn = 0.; return 1.; }
  float gust = 0.55 + 0.45*sin(uTime*0.9 + p.x*2.2 + seed);
  float sway = (0.28 + 0.18*sin(uTime*2.3 + p.x*15. + seed*3.)) * gust * (1. + uGust);
  float x = p.x + sway * h * 1.1;
  float c = floor(x * dens);
  float u = fract(x * dens);
  float bh = mix(0.3, 1.0, hash12(vec2(c, seed)));
  float ctr = 0.5 + (hash12(vec2(c, seed + 7.)) - 0.5) * 0.5;
  hn = h / (hmax * bh);
  float width = 0.48 * max(0., 1. - hn);
  float aa = dens / uRes.y * 1.3;
  return smoothstep(width + aa, width - aa, abs(u - ctr));
}
void main(){
  vec2 p = gl_FragCoord.xy / uRes.y - uOff;
  float n = nightAt(uNight, gl_FragCoord.y / uRes.y);
  float g = groundH(p.x);
  if (p.y > g + 0.05) {
    // distant hills (aerial perspective), only where the near ground isn't
    float hh = hillsH(p.x + uOff.x * 0.6);
    if (p.y > hh) discard;
    vec3 hd = mix(vec3(0.56, 0.76, 0.80), vec3(0.42, 0.66, 0.66), smoothstep(hh, hh - 0.06, p.y));
    vec3 hn = mix(vec3(0.10, 0.16, 0.27), vec3(0.06, 0.10, 0.18), smoothstep(hh, hh - 0.06, p.y));
    float ah = smoothstep(0., 0.002, hh - p.y);
    o = vec4(mix(hd, hn, n) * ah, ah);
    return;
  }
  float h1, h2, h3;
  float m1 = blades(p, g, 150., 0.026, 1.0, h1);
  float m2 = blades(p, g - 0.004, 95., 0.036, 5.0, h2);
  float m3 = blades(p, g - 0.002, 230., 0.016, 9.0, h3);
  float mask = max(max(m1, m2), m3);
  float hills = 0.;
  if (mask < 0.01) {
    float hh = hillsH(p.x + uOff.x * 0.6);
    if (p.y > hh) discard;
    vec3 hd = mix(vec3(0.56, 0.76, 0.80), vec3(0.42, 0.66, 0.66), smoothstep(hh, hh - 0.06, p.y));
    vec3 hn = mix(vec3(0.10, 0.16, 0.27), vec3(0.06, 0.10, 0.18), smoothstep(hh, hh - 0.06, p.y));
    o = vec4(mix(hd, hn, n), 1.);
    return;
  }
  float depth = max(g - p.y, 0.);
  float tip = clamp(max(max(h1*m1, h2*m2), h3*m3), 0., 1.);
  vec3 dTop = vec3(0.62, 0.83, 0.40), dMid = vec3(0.34, 0.65, 0.31), dLow = vec3(0.15, 0.43, 0.27);
  vec3 day = mix(dTop, dMid, smoothstep(0.0, 0.05, depth));
  day = mix(day, dLow, smoothstep(0.04, 0.14, depth));
  day = mix(day, mix(dMid, dTop * 1.08, tip), step(depth, 0.0001));
  day *= 0.9 + 0.2 * fbm(vec2(p.x*7., p.y*22.));
  // shade of the tree + dappled sunlight (komorebi)
  float sx = (p.x - uShade.x) / uShade.y;
  float shade = smoothstep(1.0, 0.55, abs(sx)) * uShade.z * smoothstep(-0.02, 0.06, p.y - (g - 0.12));
  float dapple = smoothstep(0.60, 0.74, gnoise(vec2(p.x*16. + sin(uTime*0.5)*0.35, p.y*46.) + vec2(uTime*0.05, 0.)) * 0.5 + 0.5);
  shade *= 1. - dapple * 0.75;
  day = mix(day, day * vec3(0.52, 0.66, 0.78), shade);
  // fallen petals under the tree
  vec2 pc = p * vec2(110., 220.);
  vec2 pid = floor(pc);
  float ph = hash12(pid + 3.);
  float under = smoothstep(0.9, 0.2, abs(sx));
  float petal = step(0.982, ph) * under * step(0.004, depth) * smoothstep(0.3, 0.08, length((fract(pc) - 0.5) * vec2(1., 0.55)));
  day = mix(day, vec3(0.97, 0.97, 1.0), petal * 0.9);

  vec3 nTop = vec3(0.10, 0.20, 0.25), nLow = vec3(0.025, 0.06, 0.09);
  vec3 night = mix(nTop, nLow, smoothstep(0.0, 0.12, depth));
  night = mix(night, vec3(0.30, 0.44, 0.56), tip * step(depth, 0.0001) * 0.85);
  night *= 0.9 + 0.2 * fbm(vec2(p.x*7., p.y*22.));
  night = mix(night, vec3(0.45, 0.52, 0.75), petal * 0.4);
  vec3 col = mix(day, night, n);
  o = vec4(col * mask, mask);
}`;

/* ============================ JS side ============================ */

function glCompile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    const numbered = src.split('\n').map((l, i) => (i + 1) + ': ' + l).join('\n');
    throw new Error('Shader compile failed: ' + log + '\n' + numbered);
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
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    u[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, info.name);
  }
  return { p, u };
}
function glTexture(gl, w, h, opts = {}) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  const filter = opts.nearest ? gl.NEAREST : gl.LINEAR;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if (opts.source) {
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, opts.source);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  } else {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  }
  return t;
}
function glTarget(gl, w, h, withDepth) {
  const tex = glTexture(gl, w, h, { nearest: false });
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
function glFreeTarget(gl, t) {
  if (!t) return;
  gl.deleteFramebuffer(t.fb);
  if (t.rb) gl.deleteRenderbuffer(t.rb);
}

/* ---------- seeded randomness ---------- */
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- cumulus generator: spheres on spheres ---------- */
function profileAt(prof, x) {
  if (x <= prof[0][0] || x >= prof[prof.length - 1][0]) return 0;
  for (let i = 1; i < prof.length; i++) {
    if (x <= prof[i][0]) {
      const [x0, h0] = prof[i - 1], [x1, h1] = prof[i];
      const t = (x - x0) / (x1 - x0);
      const s = t * t * (3 - 2 * t);
      return h0 + (h1 - h0) * s;
    }
  }
  return 0;
}
function genCumulus(seed, spec) {
  const rng = mulberry32(seed);
  const S = [];
  const tilt = spec.tilt || 0;
  const n0 = spec.n0;
  const rmax = spec.rmax;
  for (let i = 0; i < n0; i++) {
    const x = (i + 0.5 + (rng() - 0.5) * 0.7) / n0;
    const H = profileAt(spec.profile, x);
    if (H < 0.03) continue;
    const base = tilt * x;
    let r = Math.max(0.022, Math.min(rmax, H * 0.5));
    let y = base + r * 0.42;
    let z = (rng() - 0.5) * r * 0.7;
    let guard = 0;
    while (guard++ < 12) {
      S.push([x + (rng() - 0.5) * r * 0.45, y, z, r]);
      if (y + r * 0.9 >= base + H) break;
      y += r * (0.5 + rng() * 0.3);
      r *= 0.8 + rng() * 0.1;
      z += (rng() - 0.35) * r * 0.35;
    }
  }
  // a few deeper "volume" spheres so the cloud has a body behind the front billows
  const counts = spec.counts || [7, 5, 3];
  let parents = S.slice();
  for (let level = 0; level < counts.length; level++) {
    const kids = [];
    for (const [px, py, pz, pr] of parents) {
      for (let k = 0; k < counts[level]; k++) {
        let dx, dy, dz, l2;
        do { dx = rng() * 2 - 1; dy = rng() * 2 - 1; dz = rng() * 2 - 1; l2 = dx * dx + dy * dy + dz * dz; } while (l2 > 1 || l2 < 0.04);
        let l = Math.sqrt(l2); dx /= l; dy /= l; dz /= l;
        dy = dy * 0.75 + 0.42;
        dz = Math.abs(dz) * 0.85 + 0.12;
        l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l;
        const cr = pr * (0.42 + rng() * 0.2);
        const dist = pr - cr * (0.2 + rng() * 0.5);
        const cx = px + dx * dist, cy = py + dy * dist, cz = pz + dz * dist;
        if (cy - cr * 0.25 < tilt * cx + 0.004) continue;    // keep the base calm
        kids.push([cx, cy, cz, cr]);
      }
    }
    for (const k of kids) S.push(k);
    parents = kids;
  }
  let x0 = Infinity, x1 = -Infinity, y1 = -Infinity, zmax = 0;
  for (const [x, y, z, r] of S) {
    x0 = Math.min(x0, x - r); x1 = Math.max(x1, x + r); y1 = Math.max(y1, y + r);
    zmax = Math.max(zmax, Math.abs(z) + r);
  }
  const m = 0.02;
  const y0 = Math.min(0, tilt) - 0.01;
  return { spheres: S, bounds: [x0 - m, y0, x1 + m, y1 + m], zmax: zmax * 1.05, top: y1, tilt };
}

/* ======================= Painter (renderer) ======================= */
class Painter {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, premultipliedAlpha: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 unavailable');
    this.gl = gl;
    this.progs = {
      sky: glProgram(gl, VS_FULL, FS_SKY),
      front: glProgram(gl, VS_SPHERE, FS_SPHERE_FRONT),
      back: glProgram(gl, VS_SPHERE, FS_SPHERE_BACK),
      combine: glProgram(gl, VS_FULL, FS_COMBINE),
      cloud: glProgram(gl, VS_RECT, FS_CLOUD),
      tree: glProgram(gl, VS_RECT, FS_TREE),
      ground: glProgram(gl, VS_FULL, FS_GROUND),
    };
    // full-screen triangle
    this.triVao = gl.createVertexArray();
    gl.bindVertexArray(this.triVao);
    const tb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, tb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    // unit quad (0..1) for rects
    this.rectVao = gl.createVertexArray();
    gl.bindVertexArray(this.rectVao);
    const rb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, rb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    // instanced corners for sphere impostors
    this.sphVao = gl.createVertexArray();
    gl.bindVertexArray(this.sphVao);
    const cb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, cb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.sphBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.sphBuf);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);
    this.clouds = [];
    this.tree = null;
  }

  resize(cssW, cssH, dpr) {
    const w = Math.max(1, Math.round(cssW * dpr)), h = Math.max(1, Math.round(cssH * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w; this.canvas.height = h;
    }
    this.w = w; this.h = h; this.aspect = cssW / cssH;
  }

  /* bake one cloud into an RGBA texture: alpha, normal.xy, ao */
  bakeCloud(c, pxPerUnit) {
    const gl = this.gl;
    const [bx0, by0, bx1, by1] = c.gen.bounds;
    const tw = Math.min(2048, Math.max(64, Math.round((bx1 - bx0) * pxPerUnit)));
    const th = Math.min(2048, Math.max(32, Math.round((by1 - by0) * pxPerUnit)));
    const front = glTarget(gl, tw, th, true);
    const back = glTarget(gl, tw, th, false);
    const out = glTarget(gl, tw, th, false);
    const data = new Float32Array(c.gen.spheres.length * 4);
    c.gen.spheres.forEach((s, i) => data.set(s, i * 4));
    gl.bindVertexArray(this.sphVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.sphBuf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.viewport(0, 0, tw, th);
    // front surface (closest sphere wins)
    let P = this.progs.front;
    gl.useProgram(P.p);
    gl.uniform4f(P.u.uBounds, bx0, by0, bx1, by1);
    gl.uniform1f(P.u.uZmax, c.gen.zmax);
    gl.bindFramebuffer(gl.FRAMEBUFFER, front.fb);
    gl.clearColor(0, 0, 0, 0); gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, c.gen.spheres.length);
    gl.disable(gl.DEPTH_TEST);
    // back surface (minimum depth)
    P = this.progs.back;
    gl.useProgram(P.p);
    gl.uniform4f(P.u.uBounds, bx0, by0, bx1, by1);
    gl.uniform1f(P.u.uZmax, c.gen.zmax);
    gl.bindFramebuffer(gl.FRAMEBUFFER, back.fb);
    gl.clearColor(1, 1, 1, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND); gl.blendEquation(gl.MIN); gl.blendFunc(gl.ONE, gl.ONE);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, c.gen.spheres.length);
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.BLEND);
    // combine → alpha, normal, AO
    P = this.progs.combine;
    gl.useProgram(P.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, out.fb);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, front.tex);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, back.tex);
    gl.uniform1i(P.u.uFront, 0); gl.uniform1i(P.u.uBack, 1);
    gl.uniform4f(P.u.uBounds, bx0, by0, bx1, by1);
    gl.uniform1f(P.u.uZmax, c.gen.zmax);
    gl.uniform1f(P.u.uBaseTilt, c.gen.tilt);
    gl.uniform1f(P.u.uSeed, c.seed % 97);
    gl.bindVertexArray(this.triVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteTexture(front.tex); glFreeTarget(gl, front);
    gl.deleteTexture(back.tex); glFreeTarget(gl, back);
    glFreeTarget(gl, out);
    if (c.tex) gl.deleteTexture(c.tex);
    c.tex = out.tex;
  }

  setClouds(list, pxPerUnit) {
    for (const c of this.clouds) if (c.tex) this.gl.deleteTexture(c.tex);
    this.clouds = list;
    for (const c of list) {
      c.gen = genCumulus(c.seed, c.spec);
      this.bakeCloud(c, pxPerUnit * c.w * 1.0);
    }
  }

  setTree(canvas2d, rect, pivotUv) {
    const gl = this.gl;
    if (this.tree && this.tree.tex) gl.deleteTexture(this.tree.tex);
    const tex = glTexture(gl, 0, 0, { source: canvas2d });
    this.tree = { tex, rect, pivotUv };
  }

  render(S) {
    const gl = this.gl;
    const A = this.aspect;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.w, this.h);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    // sky
    let P = this.progs.sky;
    gl.useProgram(P.p);
    gl.uniform2f(P.u.uRes, this.w, this.h);
    gl.uniform1f(P.u.uTime, S.time);
    gl.uniform1f(P.u.uNight, S.night);
    gl.uniform1f(P.u.uHover, S.moonHover);
    gl.uniform3f(P.u.uMoon, S.moon.x, S.moon.y, S.moon.r);
    gl.uniform2f(P.u.uStarOff, S.starOff[0], S.starOff[1]);
    gl.uniform4f(P.u.uShoot, S.shoot[0], S.shoot[1], S.shoot[2], S.shoot[3]);
    gl.bindVertexArray(this.triVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    // clouds (far → near)
    P = this.progs.cloud;
    gl.useProgram(P.p);
    gl.uniform2f(P.u.uView, A, 1);
    gl.uniform1f(P.u.uTime, S.time);
    gl.uniform1f(P.u.uNight, S.night);
    gl.uniform3f(P.u.uMoon, S.moon.x, S.moon.y, S.moon.r);
    gl.uniform1i(P.u.uTex, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(this.rectVao);
    for (const c of this.clouds) {
      const [bx0, by0, bx1, by1] = c.gen.bounds;
      const X = c.px, Y = c.py, W = c.w;           // placement: local (0,0) → scene (X, Y); local unit → W
      gl.bindTexture(gl.TEXTURE_2D, c.tex);
      gl.uniform4f(P.u.uRect, X + bx0 * W, Y + by0 * W, (bx1 - bx0) * W, (by1 - by0) * W);
      gl.uniform4f(P.u.uBounds, bx0, by0, bx1, by1);
      gl.uniform1f(P.u.uSeed, (c.seed % 53) * 1.7);
      gl.uniform1f(P.u.uHaze, c.haze || 0);
      gl.uniform1f(P.u.uTop, c.gen.top);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    // tree
    if (this.tree) {
      P = this.progs.tree;
      gl.useProgram(P.p);
      const r = this.tree.rect;
      gl.uniform2f(P.u.uView, A, 1);
      gl.uniform4f(P.u.uRect, r[0] + S.fgOff[0], r[1] + S.fgOff[1], r[2], r[3]);
      gl.uniform2f(P.u.uPivot, this.tree.pivotUv[0], this.tree.pivotUv[1]);
      gl.uniform2f(P.u.uSpan, r[2], r[3]);
      gl.uniform1f(P.u.uTime, S.time);
      gl.uniform1f(P.u.uNight, S.night);
      gl.uniform1f(P.u.uGust, S.gust);
      gl.uniform1i(P.u.uTex, 0);
      gl.bindTexture(gl.TEXTURE_2D, this.tree.tex);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    // ground
    P = this.progs.ground;
    gl.useProgram(P.p);
    gl.uniform2f(P.u.uRes, this.w, this.h);
    gl.uniform1f(P.u.uTime, S.time);
    gl.uniform1f(P.u.uNight, S.night);
    gl.uniform1f(P.u.uGust, S.gust);
    gl.uniform2f(P.u.uOff, S.fgOff[0], S.fgOff[1]);
    gl.uniform4f(P.u.uG, S.ground[0], S.ground[1], S.ground[2], S.ground[3]);
    gl.uniform4f(P.u.uShade, S.shade[0], S.shade[1], S.shade[2], S.shade[3]);
    gl.uniform3f(P.u.uMoon, S.moon.x, S.moon.y, S.moon.r);
    gl.bindVertexArray(this.triVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
  }
}

/* ---- tree.js ---- */
/* =====================================================================
   tree.js — procedural anime blossom tree, painted once into a canvas.
   Tree space: origin = trunk base on the ground, y up, 1 unit = viewport height.
   The GPU later sways the canopy (see FS_TREE), so this stays a static texture.
   ===================================================================== */

const TREE_COLORS = {
  dark: '#26160f', base: '#4a2a1b', mid: '#6e3d27', hi: '#b5683d', rim: '#dc9560',
  leaf: ['#b4e27a', '#7cc556', '#4c9a43'],
  petal: ['#fdfdff', '#e4e9f6', '#bcc6e2', '#98a6cf'],
  edge: ['#cdd5ec', '#b7c1de', '#94a2cc', '#7584b8'],
};

function makeFlowerSprite(size, tone, squash) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const R = size * 0.45;
  g.translate(size / 2, size / 2);
  g.scale(1, squash);
  for (let i = 0; i < 5; i++) {
    g.save();
    g.rotate(i * Math.PI * 2 / 5 + 0.3);
    g.beginPath();
    g.moveTo(0, 0);
    g.bezierCurveTo(R * 0.62, -R * 0.12, R * 0.7, -R * 0.96, R * 0.1, -R * 1.0);
    g.lineTo(0, -R * 0.88);
    g.lineTo(-R * 0.1, -R * 1.0);
    g.bezierCurveTo(-R * 0.7, -R * 0.96, -R * 0.62, -R * 0.12, 0, 0);
    g.fillStyle = TREE_COLORS.petal[tone];
    g.fill();
    g.lineWidth = size * 0.025;
    g.strokeStyle = TREE_COLORS.edge[tone];
    g.stroke();
    g.restore();
  }
  const grd = g.createRadialGradient(0, 0, 0, 0, 0, R * 0.6);
  grd.addColorStop(0, 'rgba(140,165,95,0.55)');
  grd.addColorStop(1, 'rgba(140,165,95,0)');
  g.fillStyle = grd;
  g.beginPath(); g.arc(0, 0, R * 0.6, 0, Math.PI * 2); g.fill();
  g.fillStyle = tone > 1 ? '#a9b24f' : '#d6df63';
  g.beginPath(); g.arc(0, 0, R * 0.15, 0, Math.PI * 2); g.fill();
  g.fillStyle = tone > 1 ? '#b59a3c' : '#e9c548';
  for (let i = 0; i < 8; i++) {
    const a = i / 8 * Math.PI * 2;
    g.beginPath(); g.arc(Math.cos(a) * R * 0.3, Math.sin(a) * R * 0.3, size * 0.02, 0, Math.PI * 2); g.fill();
  }
  return c;
}

function buildTree(opt) {
  const rng = mulberry32(opt.seed);
  const s = opt.s;
  const segs = [];
  const clusters = [];
  const env = { cx: -0.15 * s, cy: 0.41 * s, rx: 0.42 * s, ry: 0.2 * s };
  const envD = (x, y) => ((x - env.cx) / env.rx) ** 2 + ((y - env.cy) / env.ry) ** 2;
  const LX = -0.55, LY = 0.83;  // toward the sun (upper-left)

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
  grow(tx, ty, Math.PI * 0.6, 0.2 * s, 0.033 * s, 1);  // up
  grow(tx, ty, Math.PI * 0.3, 0.15 * s, 0.026 * s, 1);  // right, out of frame
  const [lx, ly] = onSeg(trunk, 0.72);
  grow(lx, ly, Math.PI * 0.74, 0.16 * s, 0.017 * s, 2);  // lower side branch

  // foliage masses: spread over the crown, each a lit dome of blossom clusters
  const tips = clusters.filter(c => c.r > 0.025 * s);
  const masses = [];
  if (tips.length) {
    masses.push(tips.reduce((a, b) => (b.y > a.y ? b : a)));
    const want = Math.round(21 * (opt.massScale || 1));
    while (masses.length < want) {
      let best = null, bd = -1;
      for (const t of tips) {
        let d = Infinity;
        for (const m of masses) d = Math.min(d, Math.hypot(t.x - m.x, t.y - m.y));
        if (d > bd) { bd = d; best = t; }
      }
      if (!best) break;
      masses.push(best);
    }
  }
  const massClusters = [];
  for (const m of masses) {
    const R = (0.05 + rng() * 0.035) * s;
    const z = rng();
    const nC = Math.round(7 + (R / s) * 110);
    for (let i = 0; i < nC; i++) {
      const a = rng() * Math.PI * 2, rr = Math.pow(rng(), 0.7) * R;
      const cx = m.x + Math.cos(a) * rr, cy = m.y + Math.sin(a) * rr * 0.78 + R * 0.12;
      const inMass = ((cx - m.x) * LX + (cy - m.y) * LY) / R;     // dome light within the mass
      massClusters.push({ x: cx, y: cy, r: (0.02 + rng() * 0.012) * s, z: z + (rng() - 0.5) * 0.06, dome: inMass });
    }
  }
  // keep a few airy single clusters on other tips, drop the rest (masses carry the crown)
  const airy = clusters.filter(() => rng() < 0.3).map(c => Object.assign(c, { r: c.r * 0.75, dome: 0.2 }));
  clusters.length = 0;
  for (const c of massClusters) clusters.push(c);
  for (const c of airy) clusters.push(c);

  // bounds
  let X0 = Infinity, X1 = -Infinity, Y1 = -Infinity;
  for (const o of segs) { X0 = Math.min(X0, o.x0, o.x1); X1 = Math.max(X1, o.x0, o.x1); Y1 = Math.max(Y1, o.y0, o.y1); }
  for (const c of clusters) { X0 = Math.min(X0, c.x - c.r); X1 = Math.max(X1, c.x + c.r); Y1 = Math.max(Y1, c.y + c.r); }
  const pad = 0.04 * s;
  X0 -= pad; X1 += pad; Y1 += pad;
  const Y0 = -0.06 * s;
  const k = opt.pxPerUnit;
  const cw = Math.min(4096, Math.ceil((X1 - X0) * k)), ch = Math.min(4096, Math.ceil((Y1 - Y0) * k));
  const kx = cw / (X1 - X0), ky = ch / (Y1 - Y0);
  const cv = document.createElement('canvas');
  cv.width = cw; cv.height = ch;
  const g = cv.getContext('2d');
  const PX = (x) => (x - X0) * kx;
  const PY = (y) => (Y1 - y) * ky;

  // sprites
  const fpx = Math.max(12, Math.round(0.0122 * s * k));
  const sprites = [];
  for (let tone = 0; tone < 4; tone++) sprites.push([makeFlowerSprite(fpx * 2, tone, 1), makeFlowerSprite(fpx * 2, tone, 0.55)]);

  function drawLeaf(x, y, rot, size, tone) {
    g.save();
    g.translate(PX(x), PY(y));
    g.rotate(rot);
    const L = size * k;
    g.beginPath();
    g.moveTo(0, 0);
    g.quadraticCurveTo(L * 0.45, -L * 0.32, L, 0);
    g.quadraticCurveTo(L * 0.45, L * 0.32, 0, 0);
    g.fillStyle = TREE_COLORS.leaf[tone];
    g.fill();
    g.beginPath(); g.moveTo(0, 0); g.lineTo(L * 0.9, 0);
    g.strokeStyle = 'rgba(40,90,40,0.45)'; g.lineWidth = Math.max(0.6, L * 0.05); g.stroke();
    g.restore();
  }
  function crownLight(x, y) {
    const dx = (x - env.cx) / env.rx, dy = (y - env.cy) / env.ry;
    return dx * LX * 0.8 + dy * LY * 1.1;   // ~ -1.4 .. 1.4
  }
  function drawCluster(cl, darker) {
    const cLit = crownLight(cl.x, cl.y);
    const n = Math.round(7 + (cl.r / s) * 440);
    const items = [];
    for (let i = 0; i < n; i++) {
      const a = rng() * Math.PI * 2, rr = Math.sqrt(rng()) * cl.r;
      const x = cl.x + Math.cos(a) * rr, y = cl.y + Math.sin(a) * rr * 0.82;
      const lit = ((x - cl.x) * LX + (y - cl.y) * LY) / cl.r;
      items.push({ x, y, lit, z: rng() + lit * 0.35, kind: rng() < 0.3 ? 0 : 1, rot: rng() * Math.PI * 2, sc: 0.72 + rng() * 0.5 });
    }
    items.sort((a, b) => a.z - b.z);
    for (const it of items) {
      const lv = it.lit * 0.45 + (cl.dome || 0) * 0.7 + cLit * 0.6;
      let tone = lv > 0.15 ? 0 : lv > -0.45 ? 1 : lv > -1.0 ? 2 : 3;
      tone = Math.min(3, tone + darker);
      if (it.kind === 0) {
        drawLeaf(it.x, it.y, it.rot, 0.0135 * s * it.sc, Math.min(2, tone));
      } else {
        const sp = sprites[tone][rng() < 0.3 ? 1 : 0];
        const size = fpx * it.sc * 1.0;
        g.save();
        g.translate(PX(it.x), PY(it.y));
        g.rotate(it.rot);
        g.drawImage(sp, -size, -size, size * 2, size * 2);
        g.restore();
      }
    }
  }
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
      hiIn.push([x + litSide * nx * w * (0.92 - hw * 2 * 0.9), y + litSide * ny * w * (0.92 - hw * 2 * 0.9)]);
      shIn.push([x - litSide * nx * w * (1 - 0.55), y - litSide * ny * w * (1 - 0.55)]);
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
    const wpx = o.w0 * k;
    // joint caps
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
      // bark strokes
      g.strokeStyle = 'rgba(25,14,9,0.75)';
      g.lineCap = 'round';
      const nStroke = Math.floor(lenPx / 9);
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
        g.lineWidth = Math.max(1, wpx * (0.03 + rng() * 0.04));
        g.beginPath();
        g.moveTo(PX(bx), PY(by));
        g.lineTo(PX(bx + dx * L + (rng() - 0.5) * 0.003 * s), PY(by + dy * L));
        g.stroke();
      }
    }
  }

  // root flare
  g.fillStyle = TREE_COLORS.base;
  g.beginPath();
  g.moveTo(PX(-0.075 * s), PY(-0.02 * s));
  g.bezierCurveTo(PX(-0.04 * s), PY(-0.005 * s), PX(-0.034 * s), PY(0.02 * s), PX(-0.032 * s), PY(0.06 * s));
  g.lineTo(PX(0.03 * s), PY(0.06 * s));
  g.bezierCurveTo(PX(0.032 * s), PY(0.02 * s), PX(0.04 * s), PY(-0.005 * s), PX(0.075 * s), PY(-0.02 * s));
  g.lineTo(PX(0.07 * s), PY(-0.06 * s)); g.lineTo(PX(-0.07 * s), PY(-0.06 * s));
  g.closePath(); g.fill();

  const back = clusters.filter(c => c.z < 0.38);
  const front = clusters.filter(c => c.z >= 0.38);
  for (const c of back) drawCluster(c, 1);
  segs.sort((a, b) => b.w0 - a.w0);
  for (const o of segs) drawBranch(o);
  for (const c of front) drawCluster(c, 0);

  return {
    canvas: cv,
    rect: [X0, Y0, X1 - X0, Y1 - Y0],         // tree units (relative to the base)
    pivotUv: [(0 - X0) / (X1 - X0), (0 - Y0) / (Y1 - Y0)],
    clusters: front.map(c => [c.x, c.y, c.r]),
    env,
  };
}

/* ---- boy.js ---- */
/* =====================================================================
   boy.js — the character, drawn as SVG from a skeleton.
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
    ink: 'var(--b-ink)', skin: 'var(--b-skin)', skinS: 'var(--b-skin-s)', blush: 'var(--b-blush)',
    hair: 'var(--b-hair)', hairHi: 'var(--b-hair-hi)', shirt: 'var(--b-shirt)', shirtS: 'var(--b-shirt-s)', shirtD: 'var(--b-shirt-d)',
    pants: 'var(--b-pants)', pantsS: 'var(--b-pants-s)', pantsHi: 'var(--b-pants-hi)',
    shoe: 'var(--b-shoe)', shoeS: 'var(--b-shoe-s)', sole: 'var(--b-sole)', accent: 'var(--b-accent)',
    grass: '#4f9a44', grassHi: '#86c95b', grassD: '#2f6e3a',
  };

  function build(host) {
    gid = 0;
    const cs = getComputedStyle(host || document.documentElement);
    for (const k of Object.keys(C)) {
      const m = /^var\((--[\w-]+)\)$/.exec(C[k]);
      if (m) C[k] = cs.getPropertyValue(m[1]).trim() || '#888';
    }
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
    const tufts = [[-30, 30, 7], [40, 26, 6], [150, 22, 5], [276, 30, 7], [330, 22, 5], [-190, 26, 6], [-300, 28, 7], [-380, 24, 6], [-430, 20, 5]];
    let g = '';
    let seed = 3;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (const [x, h, n] of tufts) {
      for (let i = 0; i < n; i++) {
        const bx = x + (rnd() - 0.5) * 34, bh = h * (0.55 + rnd() * 0.6), lean2 = -6 - rnd() * 12, w = 3 + rnd() * 3;
        const col = rnd() < 0.35 ? C.grassHi : rnd() < 0.5 ? C.grass : C.grassD;
        g += `<path d="M${f(bx - w)},3Q${f(bx + lean2 * 0.4)},${f(-bh * 0.6)} ${f(bx + lean2)},${f(-bh)}Q${f(bx + lean2 * 0.3 + w * 0.3)},${f(-bh * 0.5)} ${f(bx + w)},3Z" fill="${col}"/>`;
      }
    }
    grass.push(`<g class="boy__grass">${g}</g>`);

    /* ---------- moonlight rim (night) ---------- */
    const rimHead = `<g transform="translate(${f(Nt[0])} ${f(Nt[1])}) rotate(${headTilt}) scale(1.13)">` +
      `<path d="M-30,-66C-38,-56 -40,-44 -40,-37C-39,-31 -42,-24 -50,-12C-46,-6 -43,-4 -42.5,0C-40,4 -41,8 -37,13" fill="none"/></g>`;
    const rimSvg = rims.map(d => `<path d="${d}" fill="none"/>`).join('') + rimHead;

    return `<svg class="boy__svg" viewBox="${BOY_VIEW.join(' ')}" xmlns="http://www.w3.org/2000/svg">
<defs>
  <filter id="bSoft" x="-20%" y="-200%" width="140%" height="500%"><feGaussianBlur stdDeviation="7"/></filter>
  <filter id="bPaint" x="-5%" y="-5%" width="110%" height="110%" color-interpolation-filters="sRGB">
    <feColorMatrix class="boy__night" type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 0"/>
  </filter>
  <filter id="bRim" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="1.6"/></filter>
  ${defs.join('\n  ')}
</defs>
<g filter="url(#bPaint)">
  <g class="boy__back">${back.join('')}</g>
  <g class="boy__torso">${mid.join('')}${top.join('')}</g>
  <g class="boy__legs">${front.join('')}</g>
  ${grass.join('')}
</g>
<g class="boy__rim" stroke="#d6e4ff" stroke-width="3.2" stroke-linecap="round" filter="url(#bRim)">${rimSvg}</g>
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
      o += `<g class="boy__eyeWrap" transform="translate(-31 -28) scale(1.22) translate(31 28)"><g class="boy__eye">`;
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
  return { build };
})();

/* ---- fx.js ---- */
/* =====================================================================
   fx.js — falling blossom petals (day & night) and fireflies (night)
   ===================================================================== */
const FX = {
  init(canvas) {
    this.c = canvas;
    this.g = canvas.getContext('2d');
    this.petals = [];
    this.flies = [];
    this.pv = [0, 0];
    this.pp = null;
  },
  resize(W, H, dpr, L) {
    this.W = W; this.H = H; this.dpr = dpr; this.L = L;
    this.c.width = Math.round(W * dpr); this.c.height = Math.round(H * dpr);
    const [bx, by] = L.treeBase || [L.trunkX, 0.1];
    this.src = (L.tree ? L.tree.clusters : []).filter(c => c[1] > 0.12).map(([x, y, r]) => [(bx + x) * H, H - (by + y) * H, r * H]);
    const n = Math.round(Math.min(44, 14 + W / 55));
    this.petals = [];
    for (let i = 0; i < n; i++) this.petals.push(this.spawn(true));
    this.flies = [];
    for (let i = 0; i < 16; i++) this.flies.push(this.spawnFly(i));
  },
  spawn(initial) {
    const s = this.src[(Math.random() * this.src.length) | 0] || [this.W * 0.8, this.H * 0.45, 10];
    const p = {
      x: s[0] + (Math.random() - 0.5) * s[2] * 2, y: s[1] + (Math.random() - 0.3) * s[2],
      vx: -(10 + Math.random() * 20), vy: 8 + Math.random() * 14,
      rot: Math.random() * 6.283, vr: (Math.random() - 0.5) * 2.4,
      flip: Math.random() * 6.283, vf: 1.6 + Math.random() * 2.6,
      size: (2.6 + Math.random() * 2.8) * Math.max(0.8, this.H / 900),
      delay: initial ? Math.random() * 6 : Math.random() * 2.5, life: initial ? 1 : 0,
    };
    if (initial) {   // pre-age some petals so the air isn't empty on load
      const age = Math.random() * 9;
      p.x += p.vx * age * 1.6; p.y += p.vy * age;
      p.delay = Math.random() < 0.55 ? 0 : p.delay;
    }
    return p;
  },
  spawnFly(i) {
    const L = this.L, H = this.H;
    const x0 = (L.trunkX - 0.75 - Math.random() * 0.2) * H, x1 = (L.trunkX + 0.05) * H;
    return { x: x0 + Math.random() * (x1 - x0), y: H - (0.06 + Math.random() * 0.22) * H, ph: Math.random() * 100, sp: 0.15 + Math.random() * 0.3, i };
  },
  pointer(x, y) {
    if (this.pp) { this.pv[0] = this.pv[0] * 0.6 + (x - this.pp[0]) * 0.4; this.pv[1] = this.pv[1] * 0.6 + (y - this.pp[1]) * 0.4; }
    this.pp = [x, y];
  },
  update(dt, S, off) {
    const g = this.g, H = this.H, W = this.W, dpr = this.dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const n = S.night;
    const wind = -18 - S.gust * 55;
    const pv = this.pv, pp = this.pp;
    // petals
    const front = [253 - 70 * n, 253 - 62 * n, 255 - 22 * n], back = [222 - 92 * n, 228 - 88 * n, 244 - 60 * n];
    for (let i = 0; i < this.petals.length; i++) {
      const p = this.petals[i];
      if (p.delay > 0) { p.delay -= dt; continue; }
      p.life += dt;
      p.vx += (wind + Math.sin(S.time * 0.6 + p.y * 0.012) * 10 - p.vx) * Math.min(1, dt * 0.7);
      p.vy += (16 - p.vy) * Math.min(1, dt * 0.4);
      if (pp) {
        const dx = p.x - pp[0], dy = p.y - pp[1], d2 = dx * dx + dy * dy;
        if (d2 < 16000) { const k = (1 - d2 / 16000) * 2.2; p.vx += pv[0] * k; p.vy += pv[1] * k; }
      }
      p.x += (p.vx + Math.sin(S.time * 1.9 + p.flip) * 9) * dt;
      p.y += (p.vy + Math.cos(S.time * 1.4 + p.flip) * 5) * dt;
      p.rot += p.vr * dt; p.flip += p.vf * dt;
      const gy = H - groundHeight(this.L.ground, p.x / H) * H;
      if (p.x < -30 || p.y > gy + 4 || p.y > H + 20) { this.petals[i] = this.spawn(false); continue; }
      const fade = Math.min(1, p.life * 2) * Math.min(1, (gy + 4 - p.y) / 30);
      const fl = Math.cos(p.flip);
      const c = fl > 0 ? front : back;
      g.save();
      g.translate(p.x + off[0], p.y + off[1]);
      g.rotate(p.rot);
      g.scale(1, Math.max(0.12, Math.abs(fl)));
      g.globalAlpha = 0.92 * fade;
      g.fillStyle = `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;
      const s = p.size;
      g.beginPath();
      g.moveTo(-s, 0);
      g.bezierCurveTo(-s * 0.6, -s * 0.8, s * 0.6, -s * 0.75, s * 1.05, -s * 0.12);
      g.lineTo(s * 0.8, 0);
      g.lineTo(s * 1.05, s * 0.12);
      g.bezierCurveTo(s * 0.6, s * 0.75, -s * 0.6, s * 0.8, -s, 0);
      g.fill();
      g.restore();
    }
    // fireflies
    if (n > 0.02) {
      g.globalCompositeOperation = 'lighter';
      for (const f of this.flies) {
        const t = S.time * f.sp + f.ph;
        const x = f.x + Math.sin(t * 1.3) * 26 + Math.sin(t * 0.37) * 40 + off[0];
        const y = f.y + Math.sin(t * 1.7 + 1) * 14 + Math.cos(t * 0.29) * 22 + off[1];
        const pulse = Math.pow(Math.max(0, Math.sin(S.time * (0.9 + f.sp) + f.ph * 3)), 3);
        const a = n * (0.15 + 0.85 * pulse);
        const r = 9 + pulse * 7;
        const gr = g.createRadialGradient(x, y, 0, x, y, r);
        gr.addColorStop(0, `rgba(236,255,170,${0.95 * a})`);
        gr.addColorStop(0.25, `rgba(200,240,120,${0.45 * a})`);
        gr.addColorStop(1, 'rgba(160,220,90,0)');
        g.fillStyle = gr;
        g.beginPath(); g.arc(x, y, r, 0, 6.283); g.fill();
      }
      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = 1;
    }
    this.pv[0] *= 0.9; this.pv[1] *= 0.9;
  },
};

/* ---- main.js ---- */
/* =====================================================================
   main.js — composition (from the sketch), day/night, parallax, loop
   ===================================================================== */

const params = new URLSearchParams(location.search);
const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ground height — must match groundH() in FS_GROUND */
function groundHeight(G, x) {
  const k = smoothstep(G[2], G[3], x);
  return G[0] + (G[1] - G[0]) * k + (0.005 * Math.sin(x * 4.1 + 1.3) + 0.003 * Math.sin(x * 9.7 + 0.2)) * (1 - 0.85 * k);
}
function smoothstep(a, b, x) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }
function lerp(a, b, t) { return a + (b - a) * t; }
function easeInOut(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }

/* All positions in scene units (1 = viewport height, origin bottom-left, y up).
   Landscape follows the pencil sketch: big cloud bank top-left, moon upper-centre,
   small clouds centre + top-right, tree on the right with the boy under it, title left. */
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
    const bw = 0.86 * Math.min(1.1, Math.max(0.74, A / 1.78));
    L.groundLo = 0.062; L.groundHi = 0.112;
    L.clouds = [
      { seed: 53, x: A * 0.3, y: 0.125, w: 0.46, haze: 0.6, par: 0.005, amp: 0.012, per: 95,
        spec: { n0: 10, rmax: 0.075, tilt: 0, profile: [[0, 0.02], [0.14, 0.09], [0.34, 0.12], [0.55, 0.085], [0.78, 0.065], [1, 0.015]] } },
      { seed: 37, x: A * 0.72, y: 0.82, w: 0.27, haze: 0.06, par: 0.008, amp: 0.02, per: 80,
        spec: { n0: 6, rmax: 0.1, tilt: 0, profile: [[0, 0.03], [0.25, 0.15], [0.5, 0.2], [0.75, 0.12], [1, 0.02]] } },
      { seed: 23, x: A * 0.335, y: 0.43, w: 0.34, haze: 0.08, par: 0.011, amp: 0.025, per: 70,
        spec: { n0: 9, rmax: 0.1, tilt: 0.02, profile: [[0, 0.04], [0.16, 0.14], [0.4, 0.22], [0.62, 0.18], [0.82, 0.11], [1, 0.03]] } },
      { seed: 11, x: -0.09, y: 0.505, w: bw, haze: 0, par: 0.016, amp: 0.014, per: 110,
        spec: { n0: 10, rmax: 0.14, tilt: 0.06, counts: [6, 5, 3], profile: [[0, 0.22], [0.06, 0.34], [0.18, 0.40], [0.3, 0.37], [0.44, 0.29], [0.58, 0.21], [0.72, 0.13], [0.86, 0.07], [1, 0.02]] } },
    ];
  } else {
    L.moon = { x: A * 0.68, y: 0.80, r: lerp(0.058, 0.075, t) };
    L.trunkX = A - 0.05;
    L.treeS = lerp(0.5, 0.78, t);
    L.boyH = lerp(0.13, 0.16, t);
    L.groundLo = 0.05; L.groundHi = 0.08;
    L.clouds = [
      { seed: 53, x: -0.04, y: 0.10, w: 0.34, haze: 0.55, par: 0.004, amp: 0.008, per: 95,
        spec: { n0: 8, rmax: 0.075, tilt: 0, profile: [[0, 0.02], [0.2, 0.1], [0.45, 0.12], [0.7, 0.08], [1, 0.02]] } },
      { seed: 23, x: A * 0.64, y: 0.565, w: 0.15, haze: 0.08, par: 0.01, amp: 0.008, per: 70,
        spec: { n0: 6, rmax: 0.1, tilt: 0, profile: [[0, 0.03], [0.2, 0.12], [0.42, 0.17], [0.66, 0.13], [0.85, 0.08], [1, 0.02]] } },
      { seed: 11, x: -0.08, y: 0.70, w: A * 0.78, haze: 0, par: 0.014, amp: 0.01, per: 110,
        spec: { n0: 13, rmax: 0.11, tilt: 0.05, profile: [[0, 0.24], [0.08, 0.36], [0.2, 0.4], [0.36, 0.34], [0.52, 0.26], [0.7, 0.15], [0.86, 0.07], [1, 0.02]] } },
    ];
  }
  // the boy sits just left of the trunk, hands planted near its roots
  const cu = L.boyH / BOY_SIT_CU;                 // scene units per char unit
  L.hipX = L.trunkX - 335 * cu;
  const feetX = L.hipX - 450 * cu;
  // ground: low meadow under the title, rising to a knoll that is flat under the boy
  const rampEnd = feetX - 0.03;
  L.ground = [L.groundLo, L.groundHi, rampEnd - (L.landscape ? 0.45 : 0.3), rampEnd];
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
    starOff: [0, 0], fgOff: [0, 0],
    moon: { x: 0, y: 0, r: 0.08 },
    ground: [0, 0, 0, 0], shade: [0, 0, 0, 0],
  },
  init() {
    this.hero = document.querySelector('.hero');
    this.canvas = document.querySelector('.scene');
    this.frozen = params.has('freeze');
    try {
      this.painter = new Painter(this.canvas);
    } catch (e) {
      console.warn('[hero] WebGL2 unavailable, using the CSS fallback.', e);
      document.documentElement.classList.add('no-webgl');
    }
    const forced = params.get('mode');
    const hour = new Date().getHours();
    const startNight = forced ? forced === 'night' : (hour < 6 || hour >= 18);
    this.S.night = this.S.nightFrom = this.S.nightTo = startNight ? 1 : 0;
    if (params.has('night')) this.S.night = parseFloat(params.get('night'));   // preview a mid-transition frame
    this.applyNightToDom(this.S.night);
    if (typeof this.afterInit === 'function') this.afterInit();
    this.build();
    let rt;
    window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => this.build(), 180); });
    window.addEventListener('pointermove', (e) => {
      this.S.parT[0] = (e.clientX / innerWidth) * 2 - 1;
      this.S.parT[1] = (e.clientY / innerHeight) * 2 - 1;
      this.pointer = [e.clientX, e.clientY];
    }, { passive: true });
    this.last = performance.now();
    this.frames = 0;
    requestAnimationFrame((t) => this.frame(t));
  },
  build() {
    const W = this.hero.clientWidth, H = this.hero.clientHeight;
    this.W = W; this.H = H;
    const cap = params.has('dpr') ? parseFloat(params.get('dpr')) : (Math.min(W, H) < 700 ? 1.35 : 1.6);
    this.dpr = Math.min(window.devicePixelRatio || 1, cap);
    const L = this.L = computeLayout(W, H);
    const S = this.S;
    S.ground = L.ground;
    S.moon.r = L.moon.r;
    S.shade = [L.trunkX - 0.21 * L.treeS, 0.44 * L.treeS, 0.85, L.trunkX];
    if (this.painter) {
      const P = this.painter;
      P.resize(W, H, this.dpr);
      const pxPerUnit = H * this.dpr;
      P.setClouds(L.clouds.map(c => Object.assign({}, c)), pxPerUnit);
      const tree = buildTree({ seed: 7, s: L.treeS, pxPerUnit });
      const baseY = groundHeight(L.ground, L.trunkX) - 0.012;
      L.tree = tree;
      L.treeBase = [L.trunkX, baseY];
      P.setTree(tree.canvas, [L.trunkX + tree.rect[0], baseY + tree.rect[1], tree.rect[2], tree.rect[3]], tree.pivotUv);
    }
    if (typeof this.afterBuild === 'function') this.afterBuild();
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
  },
  frame(now) {
    const S = this.S, L = this.L;
    let dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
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
    S.fgOff = [-px * 0.02 * m, -py * 0.008 * m];
    // gusts now and then
    S.gustT -= dt;
    if (S.gustT <= 0) { S.gustT = 7 + Math.random() * 9; S.gustAmp = 0.5 + Math.random() * 0.7; S.gustStart = S.time; }
    const ga = S.time - (S.gustStart || -99);
    S.gust = ga < 4 ? Math.sin(Math.PI * ga / 4) * (S.gustAmp || 0) : 0;
    // shooting stars at night
    if (S.night > 0.9 && S.time > S.nextShoot && !REDUCED) {
      const A = L.A;
      S.shoot = [A * (0.15 + Math.random() * 0.55), 0.78 + Math.random() * 0.18, Math.PI * (1.08 + Math.random() * 0.14), S.time];
      S.nextShoot = S.time + 9 + Math.random() * 14;
    }
    if (this.painter) {
      for (const c of this.painter.clouds) {
        const ph = (c.seed % 17) * 0.7;
        c.px = c.x + Math.sin(S.time * 2 * Math.PI / c.per + ph) * c.amp - px * c.par * m;
        c.py = c.y + Math.sin(S.time * 2 * Math.PI / (c.per * 1.3) + ph * 2) * c.amp * 0.15 - py * c.par * 0.5 * m;
      }
      this.painter.render(S);
    }
    if (typeof this.afterFrame === 'function') this.afterFrame(dt);
    this.frames++;
    if (this.frames === 3) window.__ready = true;
    requestAnimationFrame((t) => this.frame(t));
  },
};

/* ---- ui.js ---- */
/* =====================================================================
   ui.js — title, the boy, petals, toggle, grain, load sequence, boot
   ===================================================================== */

const NIGHT_M = [0.19, 0.08, 0.04, 0, 0.0,  0.06, 0.25, 0.08, 0, 0.0,  0.06, 0.14, 0.5, 0, 0.02,  0, 0, 0, 1, 0];
const ID_M = [1, 0, 0, 0, 0,  0, 1, 0, 0, 0,  0, 0, 1, 0, 0,  0, 0, 0, 1, 0];

App.afterInit = function () {
  const S = this.S;
  this.fxCanvas = document.querySelector('.fx');
  FX.init(this.fxCanvas);
  this.btn = document.querySelector('.toggle');
  const syncBtn = (toNight) => {
    this.btn.setAttribute('aria-pressed', toNight ? 'true' : 'false');
    this.btn.setAttribute('aria-label', toNight ? 'Switch to day' : 'Switch to night');
    document.documentElement.classList.toggle('is-night', !!toNight);
  };
  syncBtn(S.nightTo > 0.5);
  this.onToggle = syncBtn;
  this.btn.addEventListener('click', () => this.toggleNight());
  // the moon is a switch too
  this.hero.addEventListener('pointermove', (e) => {
    const over = this.overMoon(e.clientX, e.clientY);
    this.hero.style.cursor = over ? 'pointer' : '';
    this.moonOver = over;
    FX.pointer(e.clientX, e.clientY);
  });
  this.hero.addEventListener('click', (e) => { if (this.overMoon(e.clientX, e.clientY)) this.toggleNight(); });
  // paper grain (static), shared by WebGL + SVG + text
  const gc = document.createElement('canvas');
  gc.width = gc.height = 256;
  const gg = gc.getContext('2d');
  const img = gg.createImageData(256, 256);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = 128 + (Math.random() - 0.5) * 70;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255;
  }
  gg.putImageData(img, 0, 0);
  document.querySelector('.grain').style.backgroundImage = `url(${gc.toDataURL()})`;
  // one orchestrated entrance: the painting fades up, then the title is brushed in
  requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.add('is-in')));
};

App.overMoon = function (x, y) {
  const S = this.S, H = this.H;
  const mx = S.moon.x * H, my = H - S.moon.y * H;
  return Math.hypot(x - mx, y - my) < S.moon.r * H * 1.08;
};

App.afterBuild = function () {
  const L = this.L, H = this.H, W = this.W;
  // title — landscape: left column under the big cloud (as in the sketch); portrait: middle-left
  const title = document.querySelector('.title');
  const size = L.landscape ? Math.min(H * 0.2, W * 0.125) : Math.min(W * 0.22, H * 0.11);
  title.style.setProperty('--title-size', size + 'px');
  title.style.setProperty('--title-x', (L.landscape ? W * 0.075 : W * 0.08) + 'px');
  const groundAtLeft = groundHeight(L.ground, (W * 0.1) / H);
  title.style.setProperty('--title-b', (L.landscape ? (groundAtLeft + 0.06) * H : H * 0.465) + 'px');
  // the boy
  const el = this.boyEl || (this.boyEl = document.querySelector('.boy'));
  if (!el.firstChild) {
    el.innerHTML = Boy.build(el);
    this.boyTorso = el.querySelector('.boy__torso');
    this.boyHead = el.querySelector('.boy__head');
    this.boyEye = el.querySelector('.boy__eye');
    this.boyFly = [...el.querySelectorAll('.boy__fly')];
    this.boyNight = el.querySelector('.boy__night');
    this.lastNightM = -1;
  }
  const k = (L.boyH * H) / BOY_SIT_CU;
  const X = L.hipX * H, Y = H - groundHeight(L.ground, L.hipX) * H;
  el.style.width = BOY_VIEW[2] * k + 'px';
  el.style.height = BOY_VIEW[3] * k + 'px';
  el.style.left = X + BOY_VIEW[0] * k + 'px';
  el.style.top = Y + BOY_VIEW[1] * k + 'px';
  FX.resize(W, H, this.dpr, L);
  this.nextBlink = this.S.time + 2;
};

App.afterFrame = function (dt) {
  const S = this.S, H = this.H;
  S.moonHover += ((this.moonOver ? 1 : 0) - S.moonHover) * Math.min(1, dt * 6);
  const ox = S.fgOff[0] * H, oy = -S.fgOff[1] * H;
  if (this.boyEl) {
    this.boyEl.style.transform = `translate3d(${ox.toFixed(2)}px, ${oy.toFixed(2)}px, 0)`;
    const t = S.time;
    const still = REDUCED ? 0 : 1;
    // breathing (around the hip) + a slow, dreamy head drift
    this.boyTorso.setAttribute('transform', `rotate(${(Math.sin(t * 1.25) * 0.55 * still).toFixed(3)} 0 -40)`);
    this.boyHead.setAttribute('transform', `rotate(${((Math.sin(t * 0.37) * 1.4 + Math.sin(t * 0.83) * 0.5) * still).toFixed(3)})`);
    // hair caught by the breeze
    for (const p of this.boyFly) {
      const i = +p.dataset.i;
      const a = (Math.sin(t * (2.1 + i * 0.37) + i * 1.7) * 7 + S.gust * 9) * still;
      p.setAttribute('transform', `rotate(${a.toFixed(2)} ${p.dataset.rx} ${p.dataset.ry})`);
    }
    // blink
    let k = 1;
    if (t > this.nextBlink) {
      const b = (t - this.nextBlink) / 0.16;
      k = b < 1 ? Math.abs(1 - 2 * b) * 0.9 + 0.1 : 1;
      if (b >= 1) this.nextBlink = t + 3 + Math.random() * 4;
    }
    this.boyEye.setAttribute('transform', `translate(-31 -27) scale(1 ${k.toFixed(3)}) translate(31 27)`);
    // moonlight grade
    const n = Math.round(S.night * 200) / 200;
    if (n !== this.lastNightM) {
      this.lastNightM = n;
      this.boyNight.setAttribute('values', ID_M.map((v, i) => (v + (NIGHT_M[i] - v) * n).toFixed(4)).join(' '));
    }
  }
  FX.update(dt, S, [ox, oy]);
};

function boot() { App.init(); }
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();

})();
