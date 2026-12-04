import * as THREE from 'three'

/**
 * Matériaux de la ville procédurale et du ciel. Aucune texture : fenêtres et dégradés calculés en shader.
 * Couleurs lues depuis tokens.css (aucun hex dans le code 3D). WebGL2 / GLSL ES 3.00 (gl_InstanceID).
 * Le renderer utilise logarithmicDepthBuffer : ces ShaderMaterial incluent donc les chunks logdepthbuf, sinon
 * leur profondeur ne serait pas comparable à celle des matériaux three (tour, Vale) et l'ordre d'affichage casserait.
 * Brouillard : même formule que THREE.FogExp2 (profondeur en espace vue), pour se fondre avec les matériaux three.
 * Dans ce repo, les tokens `--ice` et `--peach` du brief s'appellent `--prism-ice` et `--prism-peach`.
 */
export function readTokenColor(name: string): THREE.Color {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  if (!raw) throw new Error(`[tower] token manquant : ${name}`)
  return new THREE.Color(raw) // ColorManagement : sRGB → linéaire
}

/** Le soleil couchant de l'acte 1 (seul usage de --sunset-warm hors tokens.css, avec le ciel). */
export function readSunColor(): THREE.Color {
  return readTokenColor('--sunset-warm')
}

export type CityPalette = {
  window1: THREE.Color   // --window-1
  window2: THREE.Color   // --window-2
  windowWarm: THREE.Color // --prism-peach (≤ 3 % des fenêtres)
  facade: THREE.Color    // --graphite
  glass: THREE.Color     // --glass-tower
  roof: THREE.Color      // --void-2
  fog: THREE.Color       // --sky-1
}

export function readCityPalette(): CityPalette {
  return {
    window1: readTokenColor('--window-1'),
    window2: readTokenColor('--window-2'),
    windowWarm: readTokenColor('--prism-peach'),
    facade: readTokenColor('--graphite'),
    glass: readTokenColor('--glass-tower'),
    roof: readTokenColor('--void-2'),
    fog: readTokenColor('--sky-1'),
  }
}

const BUILDING_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
out vec3 vLocal;     // position locale en mètres (base du bâtiment à y = 0)
out vec3 vNormalObj;
out vec3 vNormalW;
out vec3 vWorld;
out float vFogDepth;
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
  vec4 mvPosition = viewMatrix * world;
  vFogDepth = -mvPosition.z;
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
}`

/**
 * Atmosphere shared by the city and the river: in-scattering that thins with altitude (scale height 320 m, so
 * from the summit the far bank stays legible) and grows with distance. Its colour leans toward the horizon sky,
 * and at sunset toward the copper sun in its direction; at night it is the deep blue halo (uFogColor = --sky-1)
 * in which the far towers' lights keep twinkling.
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
vec3 atmosphereColor(vec3 fogColor, vec3 horizon, vec3 sunColor, vec3 sunDir, float sunAmt, vec3 viewDir, float amount) {
  float mu = max(dot(viewDir, normalize(sunDir)), 0.0);
  vec3 c = mix(fogColor, horizon, 0.22 * amount);
  return c + sunColor * (pow(mu, 6.0) * 0.32 + pow(mu, 40.0) * 0.5) * sunAmt;
}
`

/**
 * Dark glass towers: the facade reflects the sky (Fresnel) and, at sunset, catches the sun on its west faces;
 * thin mullion lines, darker spandrels at each floor, a lighter parapet at the roofline.
 * Lit windows are interior-mapped: the view ray, in the building's axes, is cast into a box room behind each
 * pane (ceiling with light panels, back wall with desks and screens in silhouette, side walls, floor), so each
 * office has depth and its perspective shifts as the camera moves. Cool white, ≤ 3 % peach.
 * Far away (a window under ~3 px) the windows regroup into larger cells, so lights stay points that twinkle
 * instead of averaging into grey volumes.
 */
const BUILDING_FRAG = /* glsl */ `
uniform float uLit;
uniform float uTime;
uniform float uFogDensity;
uniform vec3 uFogColor;
uniform vec3 uWindow1;
uniform vec3 uWindow2;
uniform vec3 uWindowWarm;
uniform vec3 uFacade;
uniform vec3 uGlass;
uniform vec3 uRoof;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunAmt;
in vec3 vLocal;
in vec3 vNormalObj;
in vec3 vNormalW;
in vec3 vWorld;
in float vFogDepth;
in float vHeight;
in vec3 vViewObj;
flat in float vId;
#include <logdepthbuf_pars_fragment>

float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
${ATMOSPHERE}

// The room behind a pane: uv = position in the 3 × 4 m cell, rd = view ray (along, up, inward), depth in m.
// Returns the light reaching the eye, relative to the room's light colour.
float interior(vec2 uv, vec3 rd, float depth, float seed) {
  vec2 size = vec2(3.0, 4.0);
  float tu = rd.x > 0.0 ? (size.x - uv.x) / rd.x : -uv.x / min(rd.x, -1e-4);
  float tv = rd.y > 0.0 ? (size.y - uv.y) / rd.y : -uv.y / min(rd.y, -1e-4);
  float tw = depth / max(rd.z, 1e-3);
  float tm = min(min(tu, tv), tw);
  vec3 hit = vec3(uv, 0.0) + rd * tm;
  float fall = mix(1.0, 0.55, hit.z / depth);
  if (tm == tw) {
    // back wall: a row of desks with screens, one partition column, a lit strip of screens
    float desk = step(0.7, hit.y) * step(hit.y, 1.15) * step(0.25, fract(hit.x / 1.5 + seed));
    float screen = step(1.15, hit.y) * step(hit.y, 1.5) * step(0.35, fract(hit.x / 1.5 + seed)) * step(fract(hit.x / 1.5 + seed), 0.8);
    return (0.3 - desk * 0.22 + screen * 0.2) * fall;
  }
  if (tm == tv && rd.y > 0.0) {
    // ceiling: recessed light panels every 1.5 m of depth
    float panel = step(fract(hit.z / 1.5 + seed), 0.28) * step(0.4, hit.x) * step(hit.x, 2.6);
    return (0.55 + panel * 0.8) * fall;
  }
  if (tm == tv) return 0.07 * fall;            // floor
  return 0.2 * fall;                           // side walls
}

void main() {
  #include <logdepthbuf_fragment>
  vec3 N = normalize(vNormalW);
  vec3 V = normalize(cameraPosition - vWorld);
  vec3 R = reflect(-V, N);
  vec3 sky = mix(uSkyHorizon, uSkyZenith, smoothstep(0.0, 0.45, R.y));
  float fres = 0.04 + 0.96 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0);
  vec3 col;
  if (abs(vNormalObj.y) > 0.5) {
    col = uRoof + sky * 0.05; // toits plats
    float amount = atmosphere(cameraPosition, vWorld, uFogDensity);
    gl_FragColor = vec4(mix(col, atmosphereColor(uFogColor, uSkyHorizon, uSunColor, uSunDir, uSunAmt, -V, amount), amount), 1.0);
  } else {
    float along = abs(vNormalObj.x) > 0.5 ? vLocal.z : vLocal.x;
    vec2 cellSize = vec2(3.0, 4.0);                  // colonne 3 m, étage 4 m
    vec2 cell = floor(vec2(along, vLocal.y) / cellSize);
    vec2 f = fract(vec2(along, vLocal.y) / cellSize);
    float mullion = 1.0 - step(0.06, f.x) * step(f.x, 0.94);
    float spandrel = 1.0 - step(0.16, f.y);
    float pane = (1.0 - mullion) * (1.0 - spandrel);
    float parapet = step(vHeight - 1.4, vLocal.y);
    float face = abs(vNormalObj.x) > 0.5 ? sign(vNormalObj.x) : 2.0 * sign(vNormalObj.z);
    vec3 key = vec3(vId, cell.x + face * 97.0, cell.y);
    float h = hash13(key);
    vec3 rdObj = -normalize(vViewObj);
    vec3 rd = vec3(abs(vNormalObj.x) > 0.5 ? rdObj.z : rdObj.x, rdObj.y, dot(rdObj, -vNormalObj));
    float flicker = 0.015 * sin(uTime * 0.2 + vId * 1.7);
    // offices light by bay (3 windows) and floor, with the odd window dark inside a lit bay: real towers at
    // night show lit floors and suites, not confetti
    float bay = hash13(vec3(vId, floor(cell.x / 3.0) + face * 97.0, cell.y));
    float lit = step(bay, uLit + flicker) * step(0.12, h) * pane * (1.0 - parapet);
    float warm = step(hash13(key + 17.0), 0.03);          // ≤ 3 % de fenêtres pêche
    vec3 lightCol = mix(mix(uWindow1, uWindow2, hash13(key + 5.0)), uWindowWarm, warm);
    vec3 glass = uGlass * 0.6 + sky * (fres * 0.5 + 0.04);
    float glint = pow(max(dot(R, normalize(uSunDir)), 0.0), 90.0) * uSunAmt;
    glass += uSunColor * glint * 0.6;
    vec3 frame = mix(uFacade * 0.6, uFacade * 0.9 + sky * 0.06, parapet);
    col = mix(glass, frame, max(max(mullion * 0.8, spandrel * 0.9), parapet));
    vec2 px = fwidth(vec2(along, vLocal.y) / cellSize);
    float pxMax = max(px.x, px.y);
    float far = smoothstep(0.25, 0.5, pxMax);
    vec3 near = col;
    if (far < 1.0 && lit > 0.0) {
      // some rooms dimmer (blinds, deep plans); depth 3.5–7 m
      float room = interior(f * cellSize, rd, 3.5 + 3.5 * hash13(key + 3.0), hash13(key + 7.0)) * mix(0.5, 1.0, hash13(key + 9.0));
      vec3 win = lightCol * room * 1.9;               // ceiling panels > 1 : le bloom les prend
      near = mix(win, glass, fres * 0.7);
    }
    // far: windows regroup into cells 2^n larger (n from the pixel footprint), each one point of light at most
    float lod = clamp(ceil(log2(max(pxMax, 1e-4) / 0.3)), 0.0, 6.0);
    vec2 g = vec2(along, vLocal.y) / (cellSize * exp2(lod));
    vec2 gc = floor(g);
    vec2 gf = fract(g);
    float gh = hash13(vec3(vId, gc.x + face * 53.0, gc.y + lod * 17.0));
    float spot = step(abs(gf.x - 0.5), 0.32) * step(abs(gf.y - 0.5), 0.26) * step(gh, uLit * 0.8) * (1.0 - parapet);
    float twinkle = 0.7 + 0.3 * sin(uTime * (0.6 + 2.2 * gh) + gh * 40.0);
    vec3 farCol = uGlass * 0.45 + sky * fres * 0.25 + mix(uWindow1, uWindowWarm, step(gh, 0.03 * uLit)) * spot * twinkle * 1.8;
    col = mix(near, farCol, far);
    float glow = max(lit * (1.0 - far), spot * far);
    float amount = atmosphere(cameraPosition, vWorld, uFogDensity);
    vec3 haze = atmosphereColor(uFogColor, uSkyHorizon, uSunColor, uSunDir, uSunAmt, -V, amount);
    col = mix(col, haze, amount * mix(1.0, 0.4, glow));
    gl_FragColor = vec4(col, 1.0);
  }
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

export type SkyNow = { zenith: THREE.Color; horizon: THREE.Color; sunAmt: number }

/** The sky's two key colours at a sky state (0 sunset → 1 blue hour → 2 night), for reflections. */
export function skyAt(p: SkyPalette, s: number, out: SkyNow): SkyNow {
  const warmHorizon = new THREE.Color().copy(p.sunsetMid).lerp(p.sunsetHorizon, 0.55)
  if (s < 1) {
    out.zenith.copy(p.sunsetZenith).lerp(p.blueZenith, s)
    out.horizon.copy(warmHorizon).lerp(p.blueHorizon, s)
  } else {
    out.zenith.copy(p.blueZenith).lerp(p.nightZenith, s - 1)
    out.horizon.copy(p.blueHorizon).lerp(p.nightHorizon, s - 1)
  }
  out.sunAmt = Math.max(0, 1 - s * 1.4)
  return out
}

export const SUN_DIR = new THREE.Vector3(-1, -0.03, -0.35).normalize()

export function createBuildingMaterial(p: CityPalette, sun: THREE.Color) {
  return new THREE.ShaderMaterial({
    vertexShader: BUILDING_VERT,
    fragmentShader: BUILDING_FRAG,
    uniforms: {
      uLit: { value: 0.2 },
      uTime: { value: 0 },
      uFogDensity: { value: 0.00045 },
      uFogColor: { value: p.fog.clone() },
      uWindow1: { value: p.window1 },
      uWindow2: { value: p.window2 },
      uWindowWarm: { value: p.windowWarm },
      uFacade: { value: p.facade },
      uGlass: { value: p.glass },
      uRoof: { value: p.roof },
      uSkyZenith: { value: new THREE.Color() },
      uSkyHorizon: { value: new THREE.Color() },
      uSunDir: { value: new THREE.Vector3(-1, 0.05, -0.35).normalize() },
      uSunColor: { value: sun },
      uSunAmt: { value: 1 },
    },
  })
}

export type SkyPalette = {
  sunsetZenith: THREE.Color   // --sky-sunset
  sunsetMid: THREE.Color      // --horizon-sunset (rose crépusculaire)
  sunsetHorizon: THREE.Color  // --sunset-warm (cuivre)
  sunsetGlow: THREE.Color     // --prism-peach
  blueZenith: THREE.Color     // --void
  blueMid: THREE.Color        // --sky-1
  blueHorizon: THREE.Color    // --sky-2
  nightZenith: THREE.Color    // --void
  nightHorizon: THREE.Color   // --void-2
}

export function readSkyPalette(): SkyPalette {
  return {
    sunsetZenith: readTokenColor('--sky-sunset'),
    sunsetMid: readTokenColor('--horizon-sunset'),
    sunsetHorizon: readTokenColor('--sunset-warm'),
    sunsetGlow: readTokenColor('--prism-peach'),
    blueZenith: readTokenColor('--void'),
    blueMid: readTokenColor('--sky-1'),
    blueHorizon: readTokenColor('--sky-2'),
    nightZenith: readTokenColor('--void'),
    nightHorizon: readTokenColor('--void-2'),
  }
}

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
uniform float uSky;        // 0 sunset → 1 heure bleue → 2 nuit bleue (towerState.sky)
uniform vec3 uSunDir;      // direction du soleil couchant (ouest, juste sous l'horizon)
uniform vec3 uSunsetZenith;
uniform vec3 uSunsetMid;
uniform vec3 uSunsetHorizon;
uniform vec3 uSunsetGlow;
uniform vec3 uBlueZenith;
uniform vec3 uBlueMid;
uniform vec3 uBlueHorizon;
uniform vec3 uNightZenith;
uniform vec3 uNightHorizon;
in vec3 vDir;
#include <logdepthbuf_pars_fragment>

vec3 gradient3(vec3 zenith, vec3 mid, vec3 horizon, float y) {
  float h = clamp(y, 0.0, 1.0);
  vec3 low = mix(horizon, mid, smoothstep(0.0, 0.12, h));
  return mix(low, zenith, smoothstep(0.12, 0.55, h));
}

void main() {
  #include <logdepthbuf_fragment>
  vec3 d = normalize(vDir);
  float y = d.y;
  // sunset: copper at the horizon → lilac haze → twilight blue → the void overhead
  vec3 sunset = mix(gradient3(uSunsetZenith, uSunsetMid, uSunsetHorizon, y), uBlueZenith, smoothstep(0.5, 1.0, y));
  float toSun = max(dot(d, normalize(uSunDir)), 0.0);
  float low = 1.0 - smoothstep(0.0, 0.3, y);
  // a wide copper-to-peach glow over the west, the warmest band hugging the horizon
  sunset = mix(sunset, uSunsetHorizon, pow(toSun, 4.0) * low * 0.55);
  sunset += uSunsetGlow * (pow(toSun, 14.0) * 0.7 + pow(toSun, 600.0) * 2.5) * low;
  vec3 blue = gradient3(uBlueZenith, uBlueMid, uBlueHorizon, y);
  vec3 night = mix(uNightHorizon, uNightZenith, smoothstep(0.0, 0.5, y));
  vec3 col = uSky < 1.0 ? mix(sunset, blue, uSky) : mix(blue, night, uSky - 1.0);
  if (y < 0.0) col = mix(col, uNightHorizon, smoothstep(0.0, -0.05, y)); // sous l'horizon : sol sombre
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

export function createSkyMaterial(p: SkyPalette) {
  return new THREE.ShaderMaterial({
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uSky: { value: 0 },
      uSunDir: { value: new THREE.Vector3(-1, -0.03, -0.35).normalize() },
      uSunsetZenith: { value: p.sunsetZenith },
      uSunsetMid: { value: p.sunsetMid },
      uSunsetHorizon: { value: p.sunsetHorizon },
      uSunsetGlow: { value: p.sunsetGlow },
      uBlueZenith: { value: p.blueZenith },
      uBlueMid: { value: p.blueMid },
      uBlueHorizon: { value: p.blueHorizon },
      uNightZenith: { value: p.nightZenith },
      uNightHorizon: { value: p.nightHorizon },
    },
  })
}

/** Sphère de ciel : rayon 5500 m centrée sur l'origine (caméra toujours à < 1700 m du centre, far = 6000). */
export function createSkyGeometry() {
  return new THREE.SphereGeometry(5500, 48, 24)
}

/** Boîte unité dont la base est à y = 0 : l'instanceMatrix porte (largeur, hauteur, profondeur). */
export function createBuildingGeometry() {
  return new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
}

const WATER_VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
out vec3 vWorld;
out float vFogDepth;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vec4 mv = viewMatrix * world;
  vFogDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
  #include <logdepthbuf_vertex>
}`

/**
 * The river, analytic (no reflection pass). The normal sums five travelling wave trains (directions, lengths
 * 9–140 m and speeds of a wind sea) and two octaves of moving value noise, faded with distance so it never
 * aliases. The bent view ray then reads the sky gradient, the tower (a ray–cylinder test: its dark glass and its
 * lit crown), the city's lights (keyed by the reflected ray's azimuth, so they streak toward the viewer and
 * shimmer as the ripples bend them), and the setting sun's glint. Fresnel mixes it over the deep water.
 */
const WATER_FRAG = /* glsl */ `
uniform float uTime;
uniform float uLit;
uniform float uFogDensity;
uniform vec3 uFogColor;
uniform vec3 uDeep;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform vec3 uTowerGlass;
uniform vec3 uWindow1;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunAmt;
in vec3 vWorld;
in float vFogDepth;
#include <logdepthbuf_pars_fragment>

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
// value noise with its analytic gradient (xy: gradient, z: value)
vec3 noised(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec2 du = 6.0 * f * (1.0 - f);
  float a = hash12(i), b = hash12(i + vec2(1.0, 0.0)), c = hash12(i + vec2(0.0, 1.0)), d = hash12(i + vec2(1.0, 1.0));
  return vec3(du * (vec2(b - a, c - a) + (a - b - c + d) * u.yx), a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y);
}
${ATMOSPHERE}

void main() {
  #include <logdepthbuf_fragment>
  vec2 p = vWorld.xz;
  float t = uTime;
  float dist = length(cameraPosition - vWorld);
  // the finest waves fade first: under a pixel they only alias
  float fine = 1.0 - smoothstep(300.0, 1400.0, dist);
  vec2 grad = vec2(0.0);
  // (direction, wavelength m, amplitude m, speed m/s): a long swell up the river and a short wind chop across it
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
  float fres = 0.02 + 0.98 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0);
  vec3 refl = mix(uSkyHorizon, uSkyZenith, smoothstep(0.0, 0.4, R.y));
  // the tower: closest horizontal approach of the reflected ray to its axis
  float s = -dot(vWorld.xz, R.xz) / max(dot(R.xz, R.xz), 1e-5);
  if (s > 0.0) {
    vec3 hp = vWorld + R * s;
    if (length(hp.xz) < 24.0 && hp.y < 600.0 && hp.y > 0.0) {
      refl = uTowerGlass * 0.5 + refl * 0.08;
      refl += uWindow1 * 1.6 * smoothstep(588.0, 594.0, hp.y) * (1.0 - smoothstep(597.0, 600.0, hp.y));
    }
  }
  // the city's lights: one streak per lit tower direction (the reflected ray's azimuth), only where the reflected
  // ray grazes the skyline; the ripples bend R, so each streak breaks into shimmering dashes toward the viewer
  float graze = 1.0 - smoothstep(0.0, 0.09, R.y);
  float az = atan(R.x, R.z) * 220.0;
  float col = hash12(vec2(floor(az), 7.0));
  float streak = step(0.62, col) * smoothstep(0.5, 0.15, abs(fract(az) - 0.5));
  float shimmer = streak * (0.45 + 0.55 * sin(dist * 0.35 - t * 2.4 + col * 30.0));
  refl += mix(uWindow1, uSunColor, 0.1 * step(0.97, col)) * shimmer * graze * uLit * 1.2;
  refl += uSunColor * pow(max(dot(R, normalize(uSunDir)), 0.0), 220.0) * uSunAmt * 3.0;
  vec3 c = mix(uDeep, refl, fres);
  float amount = atmosphere(cameraPosition, vWorld, uFogDensity) * 0.9;
  gl_FragColor = vec4(mix(c, atmosphereColor(uFogColor, uSkyHorizon, uSunColor, uSunDir, uSunAmt, -V, amount), amount), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

export function createWaterMaterial(deep: THREE.Color, towerGlass: THREE.Color, window1: THREE.Color, sun: THREE.Color) {
  return new THREE.ShaderMaterial({
    vertexShader: WATER_VERT,
    fragmentShader: WATER_FRAG,
    uniforms: {
      uTime: { value: 0 },
      uLit: { value: 0.2 },
      uFogDensity: { value: 0.00045 },
      uFogColor: { value: new THREE.Color() },
      uDeep: { value: deep },
      uSkyZenith: { value: new THREE.Color() },
      uSkyHorizon: { value: new THREE.Color() },
      uTowerGlass: { value: towerGlass },
      uWindow1: { value: window1 },
      uSunDir: { value: new THREE.Vector3(-1, 0.04, -0.35).normalize() },
      uSunColor: { value: sun },
      uSunAmt: { value: 1 },
    },
  })
}
