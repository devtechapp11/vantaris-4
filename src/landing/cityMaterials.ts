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
flat out float vId;
void main() {
  vec3 scale = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  vLocal = position * scale;
  vHeight = scale.y;
  vNormalObj = normal;
  vNormalW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
  vId = float(gl_InstanceID);
  vec4 world = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vec4 mvPosition = viewMatrix * world;
  vFogDepth = -mvPosition.z;
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
}`

/**
 * Dark glass towers: the facade reflects the sky (Fresnel) and, at sunset, catches the sun on its west faces;
 * thin mullion lines, darker spandrels at each floor, a lighter parapet at the roofline. Lit windows have depth
 * (a ceiling-lit gradient inside each pane), cool white with ≤ 3 % peach, and pierce the fog more than the glass.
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
flat in float vId;
#include <logdepthbuf_pars_fragment>

float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

void main() {
  #include <logdepthbuf_fragment>
  vec3 N = normalize(vNormalW);
  vec3 V = normalize(cameraPosition - vWorld);
  vec3 R = reflect(-V, N);
  vec3 sky = mix(uSkyHorizon, uSkyZenith, smoothstep(0.0, 0.45, R.y));
  float fres = 0.04 + 0.96 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 5.0);
  float fogF = clamp(1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth), 0.0, 1.0);
  vec3 col;
  if (abs(vNormalObj.y) > 0.5) {
    col = uRoof + sky * 0.05; // toits plats
    gl_FragColor = vec4(mix(col, uFogColor, fogF), 1.0);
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
    float flicker = 0.015 * sin(uTime * 0.2 + vId * 1.7);
    // offices light by bay (3 windows) and floor, with the odd window dark inside a lit bay: real towers at
    // night show lit floors and suites, not confetti
    float bay = hash13(vec3(vId, floor(cell.x / 3.0) + face * 97.0, cell.y));
    float lit = step(bay, uLit + flicker) * step(0.12, h) * pane * (1.0 - parapet);
    float warm = step(hash13(key + 17.0), 0.03);          // ≤ 3 % de fenêtres pêche
    vec3 lightCol = mix(mix(uWindow1, uWindow2, hash13(key + 5.0)), uWindowWarm, warm);
    // depth: brighter under the ceiling, falling to the sill; some rooms dimmer (blinds, deep plans)
    float depth = mix(0.55, 1.0, smoothstep(0.2, 0.95, f.y)) * mix(0.45, 1.0, hash13(key + 9.0));
    vec3 glass = uGlass * 0.6 + sky * (fres * 0.5 + 0.04);
    float glint = pow(max(dot(R, normalize(uSunDir)), 0.0), 90.0) * uSunAmt;
    glass += uSunColor * glint * 0.6;
    vec3 frame = mix(uFacade * 0.6, uFacade * 0.9 + sky * 0.06, parapet);
    col = mix(glass, frame, max(max(mullion * 0.8, spandrel * 0.9), parapet));
    vec3 win = lightCol * depth * 2.3;               // > 1 : le bloom les prend
    vec3 near = mix(col, win, lit);
    // far away a window is under a pixel: show the facade's average light instead of aliasing noise
    // once a window cell shrinks under ~2 px it can only alias: fade to the facade's average light instead
    vec2 px = fwidth(vec2(along, vLocal.y) / cellSize);
    float far = smoothstep(0.25, 0.6, max(px.x, px.y));
    // far: the dark glass (its sky reflection is a sliver at that size) under the facade's average light
    vec3 avg = mix(col * 0.4, mix(uWindow1, uWindow2, 0.5), uLit * 0.22 * (0.3 + 1.2 * hash13(vec3(vId, face, 3.0))));
    col = mix(near, avg, far);
    col = mix(col, uFogColor, fogF * mix(1.0, 0.45, lit * (1.0 - far)));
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
  vec3 sunset = gradient3(uSunsetZenith, uSunsetMid, uSunsetHorizon, y);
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
 * The river, analytic (no reflection pass): procedural ripples bend the view ray, which then reads the sky
 * gradient, the tower (a ray–cylinder test: its dark glass and its lit crown), the city's lights as shimmering
 * columns near the horizon, and the setting sun's glint.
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

void main() {
  #include <logdepthbuf_fragment>
  vec2 p = vWorld.xz;
  float t = uTime;
  vec2 g = vec2(
    sin(p.x * 0.045 + t * 0.6) * 0.5 + sin(p.x * 0.11 - p.y * 0.07 + t * 1.1) * 0.3 + sin((p.x + p.y) * 0.23 + t * 1.7) * 0.15,
    sin(p.y * 0.05 + t * 0.5) * 0.5 + sin(p.y * 0.13 + p.x * 0.05 - t * 0.9) * 0.3 + sin((p.y - p.x) * 0.27 + t * 1.5) * 0.15
  );
  float n2 = hash12(floor(p * 0.08)) - 0.5;
  vec3 N = normalize(vec3(g.x * 0.014 + n2 * 0.006, 1.0, g.y * 0.02 + n2 * 0.008));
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
  // the city's lights, smeared into vertical columns by the ripples, only near the horizon
  float graze = 1.0 - smoothstep(0.0, 0.09, R.y);
  float col = hash12(floor(vec2(p.x * 0.18 + g.x * 2.0, 0.0)));
  float shimmer = step(0.6, col) * (0.5 + 0.5 * sin(p.y * 0.9 + t * 2.0 + col * 20.0));
  refl += uWindow1 * shimmer * graze * uLit * 0.9;
  refl += uSunColor * pow(max(dot(R, normalize(uSunDir)), 0.0), 220.0) * uSunAmt * 3.0;
  vec3 c = mix(uDeep, refl, fres);
  float fogF = clamp(1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth), 0.0, 1.0);
  gl_FragColor = vec4(mix(c, uFogColor, fogF * 0.85), 1.0);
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
