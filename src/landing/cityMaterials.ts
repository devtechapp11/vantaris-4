import * as THREE from 'three'

/**
 * The landing's sky, procedural city and river: no textures, everything computed in GLSL ES 3.00 (WebGL2,
 * gl_InstanceID). Colours are read from tokens.css (no hex in the 3D code). The logdepthbuf chunks stay in
 * these ShaderMaterials (they compile to nothing with the standard depth buffer the landing now uses: no
 * gl_FragDepth, so the GPU's early depth test skips every hidden fragment of these heavy shaders).
 *
 * One light, held for the whole descent: golden hour over New York. The sun stands ~7° above the south-west
 * horizon. `skyColor(dir)` is the single description of that sky; the dome draws it, the city's glass and the
 * river reflect it, and the aerial perspective fades distant towers into the horizon colour behind them. So
 * every reflection and every haze matches the sky it should, and no shot ever falls into night.
 */
export function readTokenColor(name: string): THREE.Color {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  if (!raw) throw new Error(`[tower] missing token: ${name}`)
  return new THREE.Color(raw) // ColorManagement: sRGB → linear
}

/** Toward the sun: south-west, ~7° above the horizon. Lights, shaders and the sky all read this one vector. */
export const SUN_DIR = new THREE.Vector3(-0.6, 0.125, 0.8).normalize()

export type GoldenPalette = {
  gold: THREE.Color     // --sunset-gold: the band hugging the horizon under the sun
  warm: THREE.Color     // --sunset-warm: copper
  haze: THREE.Color     // --horizon-sunset: lilac haze, away from the sun
  high: THREE.Color     // --sky-2: the deep, luminous dusk blue above
  zenith: THREE.Color   // --sky-zenith: overhead (never black)
  glow: THREE.Color     // --prism-peach: the halo around the sun
  sun: THREE.Color      // --sun-key: the sun itself, and the key light
  hemiSky: THREE.Color  // --window-2: the sky's fill
  ground: THREE.Color   // --hemi-ground: the fill from below
}

export function readGoldenPalette(): GoldenPalette {
  return {
    gold: readTokenColor('--sunset-gold'),
    warm: readTokenColor('--sunset-warm'),
    haze: readTokenColor('--horizon-sunset'),
    high: readTokenColor('--sky-2'),
    zenith: readTokenColor('--sky-zenith'),
    glow: readTokenColor('--prism-peach'),
    sun: readTokenColor('--sun-key'),
    hemiSky: readTokenColor('--window-2'),
    ground: readTokenColor('--hemi-ground'),
  }
}

/** The haze three's own materials fog into (FogExp2): the horizon's average, between lilac and copper. */
export function hazeColor(p: GoldenPalette) {
  return p.haze.clone().lerp(p.warm, 0.3)
}

/** Uniforms of the shared sky (the same Color objects everywhere: one palette, read once). */
function skyUniforms(p: GoldenPalette) {
  return {
    uSunDir: { value: SUN_DIR },
    uGold: { value: p.gold },
    uWarm: { value: p.warm },
    uHaze: { value: p.haze },
    uHigh: { value: p.high },
    uZenith: { value: p.zenith },
    uGlow: { value: p.glow },
    uSunKey: { value: p.sun },
    uGround: { value: p.ground },
  }
}

const SKY_GLSL = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uGold;
uniform vec3 uWarm;
uniform vec3 uHaze;
uniform vec3 uHigh;
uniform vec3 uZenith;
uniform vec3 uGlow;
uniform vec3 uSunKey;
uniform vec3 uGround;
// Henyey-Greenstein phase (per steradian): the share of light scattered at cos θ = mu by particles of anisotropy g.
float hgPhase(float mu, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (12.5664 * pow(max(1.0 + g2 - 2.0 * g * mu, 1e-4), 1.5));
}
// Golden hour in direction d (unit), without the sun's disc. Toward the sun the horizon band is gold and
// thick; away from it, copper melting into lilac haze. Above: the haze gives way to a luminous dusk blue, then
// the zenith. Under the horizon: the haze darkens into the ground colour (never black).
vec3 skyColor(vec3 d) {
  vec3 s = normalize(uSunDir);
  float h = max(d.y, 0.0);
  float l = length(d.xz);
  float side = l > 1e-4 ? 0.5 + 0.5 * dot(d.xz / l, normalize(s.xz)) : 0.5;
  float warmSide = smoothstep(0.08, 1.0, side);
  vec3 band = mix(mix(uHaze, uWarm, 0.62), uGold, warmSide);
  float bh = mix(0.07, 0.16, warmSide);
  vec3 c = mix(band, mix(uHaze, uWarm, 0.3 * warmSide), smoothstep(0.0, bh, h));
  c = mix(c, uHigh * 1.45, smoothstep(bh * 0.8, 0.34, h));
  c = mix(c, uZenith * 1.35, smoothstep(0.34, 0.9, h));
  // single scattering, the phase functions of glsl-atmosphere (wwwtyro, public domain): Rayleigh brightens the
  // sky a little toward and away from the sun; Mie (Henyey-Greenstein) makes the forward-scattered halo, a broad
  // golden one in the haze near the horizon (g 0.65) and a tight aureole around the disc (g 0.85)
  float mu = dot(d, s);
  float rayleigh = 0.75 * (1.0 + mu * mu);
  c *= mix(0.94, 1.06, rayleigh - 0.75);
  c += uGold * hgPhase(mu, 0.65) * 0.4 * (1.0 - smoothstep(0.0, 0.55, h));
  c += uGlow * hgPhase(mu, 0.85) * 0.13;
  if (d.y < 0.0) c = mix(band * 0.9, mix(uGround * 2.2, uHaze * 0.35, 0.4), smoothstep(0.0, -0.35, d.y));
  return c;
}
// Aerial perspective: the horizon colour in the view direction (so the city fades into the sky behind it),
// with the sun's forward scattering already inside skyColor.
vec3 hazeAlong(vec3 viewDir) {
  return skyColor(normalize(vec3(viewDir.x, clamp(viewDir.y, 0.0, 0.06), viewDir.z)));
}
`

/**
 * In-scattering that thins with altitude (scale height 320 m: from the summit the far bank stays legible) and
 * grows with distance.
 */
const ATMOSPHERE = /* glsl */ `
float atmosphere(vec3 cam, vec3 p, float density) {
  float dist = length(p - cam);
  float b = 1.0 / 320.0;
  float dy = p.y - cam.y;
  float h = abs(dy) < 1.0 ? exp(-b * max(cam.y, 0.0)) : (exp(-b * max(cam.y, 0.0)) - exp(-b * max(p.y, 0.0))) / (b * dy);
  float od = density * 1.05 * dist * mix(0.35, 1.0, clamp(h, 0.0, 1.0));
  return 1.0 - exp(-od * od * 0.9 - od * 0.25);
}
`

const HASH = /* glsl */ `
float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
`

/* ------------------------------------------------------------------ sky */

const SKY_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
out vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}`

const SKY_FRAG = /* glsl */ `
in vec3 vDir;
#include <logdepthbuf_pars_fragment>
${SKY_GLSL}
${HASH}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    v += a * vnoise(p);
    p = p * 2.03 + vec2(17.1, 9.2);
    a *= 0.5;
  }
  return v;
}
void main() {
  #include <logdepthbuf_fragment>
  vec3 d = normalize(vDir);
  vec3 col = skyColor(d);
  vec3 s = normalize(uSunDir);
  float toSun = max(dot(d, s), 0.0);
  // thin cirrus, lit from below by the low sun: peach and gold near it, lilac away from it
  if (d.y > 0.0) {
    vec2 uv = d.xz / (d.y + 0.14);
    float n = fbm(uv * vec2(0.55, 1.9) + vec2(2.3, 0.4));
    float cover = smoothstep(0.55, 0.8, n) * smoothstep(0.015, 0.09, d.y) * (1.0 - smoothstep(0.3, 0.62, d.y));
    vec3 lit = mix(mix(uHaze, uGlow, 0.5) * 1.05, mix(uGlow, uGold, 0.55) * 1.45, pow(toSun, 2.5));
    col = mix(col, lit, cover * 0.5);
    // a lower deck of broken altocumulus, lit from below by the sun under the horizon: copper to peach
    // undersides (--sunset-warm → --sunset-gold), lilac and dusk-blue tops. One extra sample toward the sun
    // gives each cloud its light side and its shaded side (a cheap volumetric look).
    vec2 uv2 = d.xz / (d.y + 0.05) * 0.8 + vec2(5.7, -3.1);
    float c1 = fbm(uv2 * 1.25);
    float dens = smoothstep(0.5, 0.74, c1) * smoothstep(0.008, 0.045, d.y) * (1.0 - smoothstep(0.16, 0.36, d.y));
    if (dens > 0.0) {
      float c2 = fbm((uv2 + normalize(s.xz) * 0.12) * 1.25);
      float lightSide = clamp(0.5 + (c1 - c2) * 4.0, 0.0, 1.0);
      vec3 under = mix(uWarm, uGold, pow(toSun, 1.2)) * mix(0.85, 1.4, lightSide);
      vec3 shaded = mix(uHaze, uHigh * 1.6, 0.45);
      col = mix(col, mix(shaded, under, mix(0.35, 1.0, lightSide)), dens * 0.62);
    }
  }
  // the sun: a small bright disc (the bloom pass gives it its glare) and a tight halo
  col += uSunKey * (smoothstep(0.99988, 0.99994, toSun) * 9.0 + pow(toSun, 900.0) * 1.1);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

export function createSkyMaterial(p: GoldenPalette) {
  return new THREE.ShaderMaterial({
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: skyUniforms(p),
  })
}

/** Sky sphere: radius 5500 m around the camera (it rides with it; far = 6000). */
export function createSkyGeometry() {
  return new THREE.SphereGeometry(5500, 48, 24)
}

/* ------------------------------------------------------------------ city */

/** Unit box with its base at y = 0: the instanceMatrix carries (width, height, depth). */
export function createBuildingGeometry() {
  return new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
}

const BUILDING_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
out vec3 vLocal;     // local position in metres (base of the building at y = 0)
out vec3 vNormalObj;
out vec3 vNormalW;
out vec3 vWorld;
out float vHeight;
out vec3 vViewObj;   // fragment → camera, in the building's own axes (metres): drives the interior mapping
flat out float vId;
void main() {
  vec3 scale = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  mat3 rot = mat3(modelMatrix) * mat3(instanceMatrix[0].xyz / scale.x, instanceMatrix[1].xyz / scale.y, instanceMatrix[2].xyz / scale.z);
  vLocal = position * scale;
  vHeight = scale.y;
  vNormalObj = normal;
  vNormalW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
  vId = float(gl_InstanceID);
  vec4 world = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vViewObj = transpose(rot) * (cameraPosition - world.xyz);
  gl_Position = projectionMatrix * viewMatrix * world;
  #include <logdepthbuf_vertex>
}`

/**
 * Three families of facades, chosen per building:
 *  - curtain wall (55 %): tinted glass in 3 × 4 m cells, fine mullions, darker spandrels at each floor;
 *  - masonry (30 %): warm limestone or dark stone, punched windows, a projecting cornice with its shadow line;
 *  - steel and glass (15 %): deep vertical fins of brushed steel that catch the sun.
 * Lit by the low sun (warm on the faces turned to it) and the sky (cool fill on the others); the glass reflects
 * skyColor, so south-west faces burn gold while the north-east ones hold the dusk blue.
 * Every pane near the camera opens onto a room (interior mapping: the view ray, in the building's axes, cast
 * into a box behind the glass; ceiling panels, a back wall with desks and screens, side walls, a floor), lit by
 * its office lights or by the daylight coming through. Far away the windows regroup into larger cells, so the
 * facade stays a texture of light, never grey noise.
 */
const BUILDING_FRAG = /* glsl */ `
uniform float uLit;
uniform float uTime;
uniform float uFogDensity;
uniform vec3 uWindow1;
uniform vec3 uWindow2;
uniform vec3 uWindowWarm;
uniform vec3 uFacade;
uniform vec3 uGlass;
uniform vec3 uRoof;
uniform vec3 uStone;
uniform vec3 uDarkStone;
uniform vec3 uSteel;
uniform vec3 uHemiSky;
uniform float uSunI;
uniform float uHemiI;
in vec3 vLocal;
in vec3 vNormalObj;
in vec3 vNormalW;
in vec3 vWorld;
in float vHeight;
in vec3 vViewObj;
flat in float vId;
#include <logdepthbuf_pars_fragment>
${SKY_GLSL}
${ATMOSPHERE}
${HASH}

vec3 lightOf(vec3 N) {
  float ndl = max(dot(N, normalize(uSunDir)), 0.0);
  vec3 hemi = mix(uGround, uHemiSky, 0.5 + 0.5 * N.y);
  return uSunKey * ndl * uSunI + hemi * uHemiI;
}

// The room behind a pane: uv = position in the 3 × 4 m cell, rd = view ray (along, up, inward), depth in m.
// Returns the light reaching the eye, relative to the room's light.
float interior(vec2 uv, vec3 rd, float depth, float seed) {
  vec2 size = vec2(3.0, 4.0);
  float tu = rd.x > 0.0 ? (size.x - uv.x) / rd.x : -uv.x / min(rd.x, -1e-4);
  float tv = rd.y > 0.0 ? (size.y - uv.y) / rd.y : -uv.y / min(rd.y, -1e-4);
  float tw = depth / max(rd.z, 1e-3);
  float tm = min(min(tu, tv), tw);
  vec3 hit = vec3(uv, 0.0) + rd * tm;
  float fall = mix(1.0, 0.55, hit.z / depth);
  if (tm == tw) {
    float desk = step(0.7, hit.y) * step(hit.y, 1.15) * step(0.25, fract(hit.x / 1.5 + seed));
    float screen = step(1.15, hit.y) * step(hit.y, 1.5) * step(0.35, fract(hit.x / 1.5 + seed)) * step(fract(hit.x / 1.5 + seed), 0.8);
    return (0.34 - desk * 0.24 + screen * 0.22) * fall;
  }
  if (tm == tv && rd.y > 0.0) {
    float panel = step(fract(hit.z / 1.5 + seed), 0.28) * step(0.4, hit.x) * step(hit.x, 2.6);
    return (0.5 + panel * 0.85) * fall;
  }
  if (tm == tv) return 0.12 * fall;            // floor
  return 0.24 * fall;                          // side walls
}

void main() {
  #include <logdepthbuf_fragment>
  vec3 N = normalize(vNormalW);
  vec3 V = normalize(cameraPosition - vWorld);
  vec3 R = reflect(-V, N);
  vec3 L = normalize(uSunDir);
  vec3 refl = skyColor(normalize(vec3(R.x, max(R.y, -0.2), R.z)));
  float rl = max(dot(R, L), 0.0);
  float sunSpec = (pow(rl, 260.0) * 7.0 + pow(rl, 22.0) * 0.55) * uSunI;
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float kindH = hash13(vec3(vId, 3.7, 1.3));
  float kind = kindH < 0.55 ? 0.0 : (kindH < 0.85 ? 1.0 : 2.0);
  vec3 col;
  if (abs(vNormalObj.y) > 0.5) {
    // flat roofs: gravel and plant, lit by the grazing sun and the sky
    col = uRoof * 2.2 * lightOf(N) + refl * 0.03;
  } else {
    float along = abs(vNormalObj.x) > 0.5 ? vLocal.z : vLocal.x;
    vec2 cellSize = vec2(3.0, 4.0);
    vec2 cell = floor(vec2(along, vLocal.y) / cellSize);
    vec2 f = fract(vec2(along, vLocal.y) / cellSize);
    float face = abs(vNormalObj.x) > 0.5 ? sign(vNormalObj.x) : 2.0 * sign(vNormalObj.z);
    vec3 key = vec3(vId, cell.x + face * 97.0, cell.y);
    float h = hash13(key);
    // window opening per family: curtain wall (fine mullions), masonry (punched), steel (deep fins)
    float mw = kind == 2.0 ? 0.14 : 0.06;
    float pane = kind == 1.0
      ? step(0.2, f.x) * step(f.x, 0.8) * step(0.26, f.y) * step(f.y, 0.86)
      : step(mw, f.x) * step(f.x, 1.0 - mw) * step(0.16, f.y);
    float top = vHeight - vLocal.y;
    float cornice = kind == 1.0 ? step(top, 1.8) : step(top, 1.3);
    float shadowLine = kind == 1.0 ? step(1.8, top) * step(top, 2.25) : 0.0;
    pane *= 1.0 - cornice - shadowLine;
    // frame albedo and its lighting
    float stoneTone = hash13(vec3(vId, 9.1, 4.4));
    vec3 albedo = kind == 0.0 ? mix(uFacade * 1.6, uSteel * 0.45, step(0.5, stoneTone)) : (kind == 1.0 ? mix(uStone * 0.5, uDarkStone * 1.25, step(0.6, stoneTone)) : uSteel * 0.55);
    albedo *= mix(1.0, 1.35, cornice) * mix(1.0, 0.35, shadowLine);
    vec3 frame = albedo * lightOf(N) + refl * (kind == 2.0 ? 0.22 : 0.035) + uSunKey * sunSpec * (kind == 2.0 ? 0.4 : 0.03);
    // the glass: Fresnel over the room behind it
    float F0 = kind == 1.0 ? 0.06 : (kind == 2.0 ? 0.16 : 0.22);
    float fres = F0 + (1.0 - F0) * pow(1.0 - ndv, 5.0);
    vec3 glassRefl = refl * fres + uSunKey * sunSpec * 0.6;
    // Near, each pane sits a hair off true (±0.4°, as real curtain-wall glass does): the low sun's glint and the
    // sky break into a mosaic, pane by pane, and no two panes are quite as flat (±8 % reflectance)
    vec3 Tu = vec3(0.0, 1.0, 0.0);
    vec3 Tv = normalize(cross(Tu, N));
    vec3 Np = normalize(N + Tu * (hash13(key + 21.0) - 0.5) * 0.01396 + Tv * (hash13(key + 23.0) - 0.5) * 0.01396);
    vec3 Rp = reflect(-V, Np);
    float rlp = max(dot(Rp, L), 0.0);
    float sunSpecP = (pow(rlp, 260.0) * 7.0 + pow(rlp, 22.0) * 0.55) * uSunI;
    vec3 glassReflNear = (skyColor(normalize(vec3(Rp.x, max(Rp.y, -0.2), Rp.z))) * fres + uSunKey * sunSpecP * 0.6) * (0.92 + 0.16 * hash13(key + 29.0));
    float tintH = hash13(vec3(vId, 5.3, 8.1));
    vec3 tint = tintH < 0.45 ? normalize(uGlass + 1e-3) * 1.5 : (tintH < 0.75 ? normalize(uWarm + 1e-3) * 1.45 : vec3(1.0));
    vec3 trans = mix(vec3(1.0), tint, 0.45) * (1.0 - fres) * 0.7;
    glassRefl *= mix(vec3(1.0), tint, 0.25);
    float bay = hash13(vec3(vId, floor(cell.x / 3.0) + face * 97.0, cell.y));
    float lit = step(bay, uLit) * step(0.12, h);
    float warm = step(hash13(key + 17.0), 0.03);
    vec3 office = mix(mix(uWindow1, uWindow2, hash13(key + 5.0)), uWindowWarm, warm) * 1.7;
    // daylight in an unlit room: the sky through the glass, brighter on the faces the sun reaches
    vec3 daylight = mix(uHaze, uHemiSky, 0.4) * (0.16 + 0.5 * max(dot(N, L), 0.0) * uGold);
    vec3 roomLight = mix(daylight, office, lit);
    vec2 px = fwidth(vec2(along, vLocal.y) / cellSize);
    float pxMax = max(px.x, px.y);
    float far = smoothstep(0.25, 0.5, pxMax);
    vec3 near = vec3(0.0);
    if (far < 1.0) {
      vec3 rdObj = -normalize(vViewObj);
      vec3 rd = vec3(abs(vNormalObj.x) > 0.5 ? rdObj.z : rdObj.x, rdObj.y, dot(rdObj, -vNormalObj));
      float room = interior(f * cellSize, rd, 3.5 + 3.5 * hash13(key + 3.0), hash13(key + 7.0)) * mix(0.55, 1.0, hash13(key + 9.0));
      near = mix(frame, roomLight * room * trans + glassReflNear * mix(vec3(1.0), tint, 0.25), pane);
    }
    // far: rooms averaged, lit ones regrouped into cells 2^n larger, each one point of light at most
    float lod = clamp(ceil(log2(max(pxMax, 1e-4) / 0.3)), 0.0, 6.0);
    vec2 g = vec2(along, vLocal.y) / (cellSize * exp2(lod));
    vec2 gc = floor(g);
    vec2 gf = fract(g);
    float gh = hash13(vec3(vId, gc.x + face * 53.0, gc.y + lod * 17.0));
    float spot = step(abs(gf.x - 0.5), 0.3) * step(abs(gf.y - 0.5), 0.24) * step(gh, uLit * 0.7) * (1.0 - cornice);
    float coverage = kind == 1.0 ? 0.36 : (kind == 2.0 ? 0.6 : 0.78);
    vec3 farPane = daylight * 0.22 * trans + glassRefl;
    vec3 farCol = mix(frame, farPane, coverage) + uWindow1 * spot * 0.55;
    col = mix(near, farCol, far);
  }
  float amount = atmosphere(cameraPosition, vWorld, uFogDensity);
  col = mix(col, hazeAlong(-V), amount);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

export type CityPalette = {
  window1: THREE.Color
  window2: THREE.Color
  windowWarm: THREE.Color
  facade: THREE.Color
  glass: THREE.Color
  roof: THREE.Color
  stone: THREE.Color
  darkStone: THREE.Color
  steel: THREE.Color
}

export function readCityPalette(): CityPalette {
  return {
    window1: readTokenColor('--window-1'),
    window2: readTokenColor('--window-2'),
    windowWarm: readTokenColor('--prism-peach'),
    facade: readTokenColor('--steel-700'),
    glass: readTokenColor('--glass-tower'),
    roof: readTokenColor('--steel-800'),
    stone: readTokenColor('--ticket-paper'),
    darkStone: readTokenColor('--steel-700'),
    steel: readTokenColor('--chrome-600'),
  }
}

/** Golden-hour light intensities, shared by the city shader and three's lights (TowerScene). */
export const LIGHT = { sun: 2.4, hemi: 1.1, env: 1.35, lit: 0.26 } as const

export function createBuildingMaterial(sky: GoldenPalette, p: CityPalette) {
  return new THREE.ShaderMaterial({
    vertexShader: BUILDING_VERT,
    fragmentShader: BUILDING_FRAG,
    uniforms: {
      ...skyUniforms(sky),
      uLit: { value: LIGHT.lit },
      uTime: { value: 0 },
      uFogDensity: { value: 0.0003 },
      uWindow1: { value: p.window1 },
      uWindow2: { value: p.window2 },
      uWindowWarm: { value: p.windowWarm },
      uFacade: { value: p.facade },
      uGlass: { value: p.glass },
      uRoof: { value: p.roof },
      uStone: { value: p.stone },
      uDarkStone: { value: p.darkStone },
      uSteel: { value: p.steel },
      uHemiSky: { value: sky.hemiSky },
      uSunI: { value: LIGHT.sun * 0.6 },
      uHemiI: { value: LIGHT.hemi * 0.38 },
    },
  })
}

/* ------------------------------------------------------------------ river */

const WATER_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
out vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
  #include <logdepthbuf_vertex>
}`

/**
 * The river, analytic (no reflection pass). The normal sums five travelling wave trains (directions, lengths
 * 9–140 m, the speeds of a wind sea) and two octaves of moving value noise, faded with distance so it never
 * aliases. The bent view ray reads the golden-hour sky (skyColor), the tower (a ray–cylinder test: its glass
 * catching the sun, its lit crown), the city's lights, and the sun's path: a broad golden road of glints toward
 * the viewer. Fresnel mixes it over the deep water.
 */
const WATER_FRAG = /* glsl */ `
uniform float uTime;
uniform float uLit;
uniform float uFogDensity;
uniform vec3 uDeep;
uniform vec3 uTowerGlass;
uniform vec3 uWindow1;
in vec3 vWorld;
#include <logdepthbuf_pars_fragment>
${SKY_GLSL}
${ATMOSPHERE}
${HASH}
// value noise with its analytic gradient (xy: gradient, z: value)
vec3 noised(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec2 du = 6.0 * f * (1.0 - f);
  float a = hash12(i), b = hash12(i + vec2(1.0, 0.0)), c = hash12(i + vec2(0.0, 1.0)), d = hash12(i + vec2(1.0, 1.0));
  return vec3(du * (vec2(b - a, c - a) + (a - b - c + d) * u.yx), a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y);
}

void main() {
  #include <logdepthbuf_fragment>
  vec2 p = vWorld.xz;
  float t = uTime;
  float dist = length(cameraPosition - vWorld);
  float fine = 1.0 - smoothstep(300.0, 1400.0, dist);
  vec2 grad = vec2(0.0);
  vec4 W[5] = vec4[5](vec4(1.0, 0.18, 140.0, 0.35), vec4(0.8, -0.6, 63.0, 0.18), vec4(0.3, 1.0, 31.0, 0.09), vec4(-0.7, 0.7, 17.0, 0.05), vec4(0.95, 0.3, 9.0, 0.025));
  for (int i = 0; i < 5; i++) {
    vec2 dir = normalize(W[i].xy);
    float k = 6.2832 / W[i].z;
    float speed = sqrt(9.81 / k);
    float amp = W[i].w * (i >= 3 ? fine : 1.0);
    grad += dir * (amp * k * cos(dot(dir, p) * k - t * speed * k));
  }
  vec3 n1 = noised(p * 0.07 + vec2(t * 0.05, t * 0.03));
  vec3 n2 = noised(p * 0.19 - vec2(t * 0.09, -t * 0.06));
  grad += (n1.xy * 0.07 * 0.12 + n2.xy * 0.19 * 0.05 * fine);
  vec3 N = normalize(vec3(-grad.x, 1.0, -grad.y));
  vec3 V = normalize(cameraPosition - vWorld);
  vec3 R = reflect(-V, N);
  vec3 L = normalize(uSunDir);
  float fres = 0.02 + 0.98 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0);
  vec3 refl = skyColor(normalize(vec3(R.x, max(R.y, 0.0), R.z)));
  // the tower: closest horizontal approach of the reflected ray to its axis; its south glass burns gold
  float s = -dot(vWorld.xz, R.xz) / max(dot(R.xz, R.xz), 1e-5);
  if (s > 0.0) {
    vec3 hp = vWorld + R * s;
    if (length(hp.xz) < 24.0 && hp.y < 600.0 && hp.y > 0.0) {
      refl = uTowerGlass * 0.5 + mix(uWarm, uGold, 0.5) * 0.32 + refl * 0.1;
      refl += uWindow1 * 1.2 * smoothstep(588.0, 594.0, hp.y) * (1.0 - smoothstep(597.0, 600.0, hp.y));
    }
  }
  // the city's lights: one streak per lit tower direction, broken into shimmering dashes by the ripples
  float graze = 1.0 - smoothstep(0.0, 0.09, R.y);
  float az = atan(R.x, R.z) * 220.0;
  float col = hash12(vec2(floor(az), 7.0));
  float streak = step(0.7, col) * smoothstep(0.5, 0.15, abs(fract(az) - 0.5));
  float shimmer = streak * (0.45 + 0.55 * sin(dist * 0.35 - t * 2.4 + col * 30.0));
  refl += uWindow1 * shimmer * graze * uLit * 0.7;
  // the sun's road: a tight glint and a broad golden sheen, both broken up by the waves
  float rl = max(dot(R, L), 0.0);
  refl += uSunKey * (pow(rl, 400.0) * 9.0 + pow(rl, 60.0) * 1.1) + uGold * pow(rl, 9.0) * 0.35;
  // glitter on the sun's road: facets catching the sun, about a pixel wide at any distance, flickering
  vec2 gc = floor(p / max(dist * 0.0028, 0.35));
  float glint = step(0.965, hash12(gc + floor(t * 7.0 + hash12(gc) * 7.0)));
  refl += uSunKey * glint * pow(rl, 24.0) * 3.2;
  vec3 c = mix(uDeep, refl, fres);
  float amount = atmosphere(cameraPosition, vWorld, uFogDensity) * 0.9;
  gl_FragColor = vec4(mix(c, hazeAlong(-V), amount), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

export function createWaterMaterial(sky: GoldenPalette, towerGlass: THREE.Color, window1: THREE.Color) {
  return new THREE.ShaderMaterial({
    vertexShader: WATER_VERT,
    fragmentShader: WATER_FRAG,
    uniforms: {
      ...skyUniforms(sky),
      uTime: { value: 0 },
      uLit: { value: LIGHT.lit },
      uFogDensity: { value: 0.0003 },
      uDeep: { value: sky.ground.clone().multiplyScalar(0.35) },
      uTowerGlass: { value: towerGlass },
      uWindow1: { value: window1 },
    },
  })
}

/* ------------------------------------------------------------------ rooftops, beacons, traffic */

const KIT_VERT = /* glsl */ `
#include <common>
out vec3 vNormalW;
out vec3 vWorld;
flat out float vId;
void main() {
  vNormalW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
  vId = float(gl_InstanceID);
  vec4 world = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}`

/**
 * What stands on the roofs (cityLayout.buildRoofKit): plant rooms, cooling blocks, parapets and masts. Matte
 * concrete and steel in the city's own light (the same sun, sky fill and aerial perspective as the facades).
 */
const KIT_FRAG = /* glsl */ `
uniform float uFogDensity;
uniform vec3 uRoof;
uniform vec3 uSteel;
uniform vec3 uHemiSky;
uniform float uSunI;
uniform float uHemiI;
in vec3 vNormalW;
in vec3 vWorld;
flat in float vId;
${SKY_GLSL}
${ATMOSPHERE}
${HASH}
void main() {
  vec3 N = normalize(vNormalW);
  vec3 V = normalize(cameraPosition - vWorld);
  float ndl = max(dot(N, normalize(uSunDir)), 0.0);
  vec3 hemi = mix(uGround, uHemiSky, 0.5 + 0.5 * N.y);
  float tone = hash13(vec3(vId, 2.1, 7.7));
  vec3 albedo = mix(uRoof * 2.6, uSteel * 0.7, step(0.55, tone)) * mix(0.8, 1.2, fract(tone * 13.0));
  vec3 col = albedo * (uSunKey * ndl * uSunI + hemi * uHemiI);
  col = mix(col, hazeAlong(-V), atmosphere(cameraPosition, vWorld, uFogDensity));
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

export function createRoofKitMaterial(sky: GoldenPalette, p: CityPalette) {
  return new THREE.ShaderMaterial({
    vertexShader: KIT_VERT,
    fragmentShader: KIT_FRAG,
    uniforms: {
      ...skyUniforms(sky),
      uFogDensity: { value: 0.0003 },
      uRoof: { value: p.roof },
      uSteel: { value: p.steel },
      uHemiSky: { value: sky.hemiSky },
      uSunI: { value: LIGHT.sun * 0.6 },
      uHemiI: { value: LIGHT.hemi * 0.38 },
    },
  })
}

/**
 * The masts' aviation lights: red points that breathe (about 40 a minute, each mast its own phase), a few
 * pixels wide at any distance, fading into the haze.
 */
const BEACON_VERT = /* glsl */ `
attribute float aPhase;
uniform float uTime;
uniform float uScale;
varying float vGlow;
varying float vHaze;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float dist = -mv.z;
  float pulse = pow(0.5 + 0.5 * sin(uTime * 4.2 + aPhase * 6.2832), 3.0);
  vGlow = 0.25 + 0.75 * pulse;
  vHaze = 1.0 - exp(-dist * 0.00035);
  gl_PointSize = clamp(540.0 / max(dist, 1.0), 2.5, 7.0) * uScale; // uScale: the drawing buffer's pixel ratio
  gl_Position = projectionMatrix * mv;
}`

const BEACON_FRAG = /* glsl */ `
uniform vec3 uColor;
varying float vGlow;
varying float vHaze;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float a = smoothstep(1.0, 0.0, r);
  gl_FragColor = vec4(uColor * (a * a * 2.6 + a * 0.6) * vGlow * (1.0 - 0.7 * vHaze), 1.0);
}`

export function createBeaconMaterial(color: THREE.Color, scale: number) {
  return new THREE.ShaderMaterial({
    vertexShader: BEACON_VERT,
    fragmentShader: BEACON_FRAG,
    uniforms: { uTime: { value: 0 }, uColor: { value: color }, uScale: { value: scale } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  })
}

/**
 * Traffic in the avenues, at street level: every street of the city's 29° grid carries two lanes, headlights
 * one way (--window-1), tail-lights the other (--beacon), cars 4.5 m long in moving streams with gaps. Drawn
 * additively over the ground, under the buildings (depth-tested). Lanes thinner than a pixel and cars shorter
 * than one fade to their average (no shimmer): from altitude the avenues read as continuous rivers of light.
 */
const TRAFFIC_VERT = /* glsl */ `
out vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}`

const TRAFFIC_FRAG = /* glsl */ `
uniform float uTime;
uniform float uFogDensity;
uniform vec3 uHead;
uniform vec3 uTail;
in vec3 vWorld;
${SKY_GLSL}
${ATMOSPHERE}
${HASH}
// one lane: offset from the street's centre line (m), direction, the streets' index
float lane(float across, float along, float off, float dir, float line, float pxA, float pxL) {
  float w = 0.9;
  float d = abs(across - off);
  float wA = max(w, pxA);
  float cov = (1.0 - smoothstep(wA * 0.6, wA, d)) * (w / wA);
  float speed = 9.0 + 5.0 * hash12(vec2(line, off));
  float s = (along + dir * uTime * speed + hash12(vec2(line, 3.1)) * 40.0) / 18.0;
  float carId = floor(s);
  float present = step(0.35, hash12(vec2(carId, line + off)));
  float body = step(fract(s), 0.25) * present;
  float avg = 0.25 * 0.65;
  float k = smoothstep(0.08, 0.3, pxL / 18.0);
  return cov * mix(body, avg, k);
}
void main() {
  vec2 p = vWorld.xz;
  if (length(p) < 60.0) discard;
  // into the grid's own axes (29°), street centre lines between the blocks (pitch 32 m, offset 16)
  float c = cos(0.50615), sn = sin(0.50615);
  vec2 g = vec2(p.x * c + p.y * sn, -p.x * sn + p.y * c);
  vec2 cell = (g - 16.0) / 32.0;
  vec2 line = floor(cell + 0.5);
  vec2 across = (cell - line) * 32.0;
  vec2 px = fwidth(g);
  float pxM = max(px.x, px.y);
  // avenues (every line of w) both ways; cross streets every fourth line of u
  float head = lane(across.x, g.y, 2.4, 1.0, line.x, px.x, px.y) + step(mod(line.y, 4.0), 0.5) * lane(across.y, g.x, -2.4, -1.0, line.y + 91.0, px.y, px.x);
  float tail = lane(across.x, g.y, -2.4, -1.0, line.x + 47.0, px.x, px.y) + step(mod(line.y, 4.0), 0.5) * lane(across.y, g.x, 2.4, 1.0, line.y + 13.0, px.y, px.x);
  vec3 col = uHead * head * 0.85 + uTail * tail * 0.7;
  col *= 1.0 - atmosphere(cameraPosition, vWorld, uFogDensity);
  col *= 1.0 - smoothstep(4.0, 9.0, pxM); // beyond a few kilometres: gone into the haze
  gl_FragColor = vec4(col, 1.0);
}`

export function createTrafficMaterial(sky: GoldenPalette, head: THREE.Color, tail: THREE.Color) {
  return new THREE.ShaderMaterial({
    vertexShader: TRAFFIC_VERT,
    fragmentShader: TRAFFIC_FRAG,
    uniforms: { ...skyUniforms(sky), uTime: { value: 0 }, uFogDensity: { value: 0.0003 }, uHead: { value: head }, uTail: { value: tail } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  })
}
