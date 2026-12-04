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
out float vFogDepth;
flat out float vId;
void main() {
  vec3 scale = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  vLocal = position * scale;
  vNormalObj = normal;
  vId = float(gl_InstanceID);
  vec4 mvPosition = viewMatrix * modelMatrix * instanceMatrix * vec4(position, 1.0);
  vFogDepth = -mvPosition.z;
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
}`

const BUILDING_FRAG = /* glsl */ `
uniform float uLit;        // part de fenêtres allumées (towerState.litWindows)
uniform float uTime;
uniform float uFogDensity;
uniform vec3 uFogColor;
uniform vec3 uWindow1;
uniform vec3 uWindow2;
uniform vec3 uWindowWarm;
uniform vec3 uFacade;
uniform vec3 uGlass;
uniform vec3 uRoof;
in vec3 vLocal;
in vec3 vNormalObj;
in float vFogDepth;
flat in float vId;
#include <logdepthbuf_pars_fragment>

float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}

void main() {
  #include <logdepthbuf_fragment>
  vec3 col;
  if (abs(vNormalObj.y) > 0.5) {
    col = uRoof; // toits plats uniquement
  } else {
    float along = abs(vNormalObj.x) > 0.5 ? vLocal.z : vLocal.x;
    vec2 cellSize = vec2(3.0, 4.0);                  // colonne 3 m, étage 4 m
    vec2 cell = floor(vec2(along, vLocal.y) / cellSize);
    vec2 f = fract(vec2(along, vLocal.y) / cellSize);
    float pane = step(0.12, f.x) * step(f.x, 0.88) * step(0.18, f.y) * step(f.y, 0.82);
    float face = abs(vNormalObj.x) > 0.5 ? sign(vNormalObj.x) : 2.0 * sign(vNormalObj.z);
    vec3 key = vec3(vId, cell.x + face * 97.0, cell.y);
    float h = hash13(key);
    float flicker = 0.015 * sin(uTime * 0.2 + vId * 1.7);  // scintillement lent, nuit
    float lit = step(h, uLit + flicker);
    float warm = step(hash13(key + 17.0), 0.03);          // ≤ 3 % de fenêtres pêche
    vec3 lightCol = mix(mix(uWindow1, uWindow2, hash13(key + 5.0)), uWindowWarm, warm);
    float intensity = mix(0.6, 1.0, hash13(key + 9.0)) * 2.2; // > 1 : capté par le bloom sélectif
    vec3 dark = mix(uGlass, uFacade, 0.35);
    col = mix(uFacade, mix(dark, lightCol * intensity, lit), pane);
  }
  float fogF = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
  gl_FragColor = vec4(mix(col, uFogColor, clamp(fogF, 0.0, 1.0)), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`

export function createBuildingMaterial(p: CityPalette) {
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
  float sunAmt = pow(max(dot(d, normalize(uSunDir)), 0.0), 18.0);
  sunset += uSunsetGlow * sunAmt * 0.6 * (1.0 - smoothstep(0.0, 0.25, y));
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
