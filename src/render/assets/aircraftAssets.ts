/**
 * Aircraft asset registry.
 *
 * Gameplay refers to an aircraft's appearance only by `assetId` (the tactical
 * profile carries it, the renderer resolves it). Adding an F-22, Rafale or
 * Su-35 means registering another entry here — the flight model, targeting,
 * radar, damage and save code never learn about specific airframes.
 *
 * Today every asset is drawn by the procedural shape builder in
 * `units/aircraftGeometry.ts`. `modelUrl` is the reserved hook for the GLB
 * pipeline: when a real model ships, point it at the file and the renderer
 * swaps the geometry without any gameplay change.
 */

export type AircraftShape =
  | 'f35'
  | 'f22'
  | 'f16'
  | 'f15'
  | 'su35'
  | 'j20'
  | 'fighter'
  | 'delta'
  | 'heavy';

/**
 * Surface treatment: `panel` is the bold faceted RAM patchwork used by the
 * stealth jets, `smooth` is the finer, lower-contrast panelling of a
 * conventionally finished airframe.
 */
export type AircraftSurface = 'panel' | 'smooth';

export interface AircraftPalette {
  /** Main skin, panel and glass colours as CSS hex. */
  body: string;
  panel: string;
  accent: string;
  glass: string;
  metal: string;
  cavity: string;
}

export interface AircraftAsset {
  /** Stable identity, e.g. `aircraft:f35`. */
  assetId: string;
  /** Human readable airframe name, used by tooling and future UI. */
  name: string;
  /**
   * Real-world size in metres. The procedural builder authors geometry in
   * metres and scales it to `length` scene units, so proportions survive any
   * later scale tweak.
   */
  real: { length: number; span: number; height: number };
  /** Overall length in scene units (globe radius is 10). */
  length: number;
  shape: AircraftShape;
  palette: AircraftPalette;
  /** Optional surface treatment, defaults to the stealth panel finish. */
  surface?: AircraftSurface;
  /** Reserved for the GLB pipeline; null means the procedural shape is used. */
  modelUrl: string | null;
  materialId: string;
  /**
   * Camera distance (scene units) below which each LOD is used. The hero mesh
   * is used under `hero`, the simplified one under `mid`, the silhouette
   * beyond that.
   */
  lodDistance: { hero: number; mid: number };
}

const F35_PALETTE: AircraftPalette = {
  body: '#4b5057',
  panel: '#3c4147',
  accent: '#8a929b',
  glass: '#0b141a',
  metal: '#3a3b3e',
  cavity: '#14171a',
};

const F22_PALETTE: AircraftPalette = {
  body: '#5b6169',
  panel: '#4a5058',
  accent: '#9aa2ab',
  // The Raptor's canopy carries a warm gold coating.
  glass: '#3b3626',
  metal: '#43454a',
  cavity: '#141719',
};

const F16_PALETTE: AircraftPalette = {
  body: '#6b7178',
  panel: '#575d64',
  accent: '#aab0b7',
  // The Viper's canopy carries a faint gold-tinted coating.
  glass: '#2c332f',
  metal: '#4a4d51',
  cavity: '#101315',
};

const F15_PALETTE: AircraftPalette = {
  // Air-superiority ghost greys: a lighter, slightly cooler finish than the
  // Raptor's, so the two grey fighters stay distinguishable side by side.
  body: '#79818a',
  panel: '#636b74',
  accent: '#b0b8c0',
  glass: '#26302f',
  metal: '#4c5056',
  cavity: '#0f1315',
};

const SU35_PALETTE: AircraftPalette = {
  // Modern Russian fighter greys: a cooler, darker scheme than the USAF ghost
  // greys, with the painted aerodynamic panels sitting a shade below the skin.
  body: '#5f676f',
  panel: '#4d545c',
  accent: '#99a2ab',
  glass: '#1d2529',
  metal: '#4a4d52',
  cavity: '#101315',
};

const J20_PALETTE: AircraftPalette = {
  // PLAAF stealth greys: darker and cooler than the USAF ghost greys, with the
  // RAM panels only a shade below the skin so the faceting carries the shape.
  body: '#565c63',
  panel: '#464c53',
  accent: '#97a0a9',
  glass: '#0e161b',
  metal: '#43474c',
  cavity: '#0d1013',
};

const registry = new Map<string, AircraftAsset>();

export const registerAircraftAsset = (asset: AircraftAsset): AircraftAsset => {
  registry.set(asset.assetId, asset);
  return asset;
};

/**
 * The F-35A Lightning II: 15.7 m long, 10.7 m span, twin canted tails and a
 * single engine. Registered once at module load so every consumer resolves the
 * same instance.
 */
export const F35_ASSET = registerAircraftAsset({
  assetId: 'aircraft:f35',
  name: 'F-35A Lightning II',
  real: { length: 15.7, span: 10.7, height: 4.38 },
  // The strategic token size the aircraft archetype has always used.
  length: 0.026,
  shape: 'f35',
  palette: F35_PALETTE,
  modelUrl: null,
  materialId: 'mat.aircraft.f35',
  lodDistance: { hero: 0.14, mid: 0.42 },
});

/**
 * The F-22A Raptor: 18.9 m long, 13.6 m span, twin canted tails and twin
 * engines. Same scene-unit scale per metre as the F-35, so the two airframes
 * keep their real-world size relationship in the world.
 */
export const F22_ASSET = registerAircraftAsset({
  assetId: 'aircraft:f22',
  name: 'F-22A Raptor',
  real: { length: 18.92, span: 13.56, height: 5.08 },
  length: 0.0313,
  shape: 'f22',
  palette: F22_PALETTE,
  modelUrl: null,
  materialId: 'mat.aircraft.f22',
  lodDistance: { hero: 0.16, mid: 0.48 },
});

/**
 * The F-16C Fighting Falcon: 15.1 m long, 10 m span, a single vertical tail, one
 * ventral intake and one engine. Same scene-unit scale per metre as the other
 * airframes, so it sits correctly beside the Raptor and the Lightning II.
 */
export const F16_ASSET = registerAircraftAsset({
  assetId: 'aircraft:f16',
  name: 'F-16C Fighting Falcon',
  real: { length: 15.06, span: 9.96, height: 4.88 },
  length: 0.0249,
  shape: 'f16',
  palette: F16_PALETTE,
  surface: 'smooth',
  modelUrl: null,
  materialId: 'mat.aircraft.f16',
  lodDistance: { hero: 0.13, mid: 0.4 },
});

/**
 * The F-15C Eagle: 19.4 m long, 13 m span, twin tails, twin engines and the
 * large shoulder-mounted intake trunks of the Eagle. Same scene-unit scale per
 * metre as the other airframes, so its real-world size relationship holds.
 */
export const F15_ASSET = registerAircraftAsset({
  assetId: 'aircraft:f15',
  name: 'F-15C Eagle',
  real: { length: 19.43, span: 13.05, height: 5.63 },
  length: 0.0321,
  shape: 'f15',
  palette: F15_PALETTE,
  surface: 'smooth',
  modelUrl: null,
  materialId: 'mat.aircraft.f15',
  lodDistance: { hero: 0.165, mid: 0.5 },
});

/**
 * The Su-35S Flanker-E: 21.9 m long, 15.3 m span, the big blended Flanker wing,
 * twin widely spaced engine nacelles and twin canted tails. Same scene-unit
 * scale per metre as the other airframes.
 */
export const SU35_ASSET = registerAircraftAsset({
  assetId: 'aircraft:su35',
  name: 'Su-35S Flanker-E',
  real: { length: 21.9, span: 15.3, height: 5.9 },
  length: 0.0362,
  shape: 'su35',
  palette: SU35_PALETTE,
  surface: 'smooth',
  modelUrl: null,
  materialId: 'mat.aircraft.su35',
  lodDistance: { hero: 0.185, mid: 0.56 },
});

/**
 * The Chengdu J-20 Mighty Dragon: 20.4 m long, 13.5 m span, the long chined
 * stealth forebody with its big forward canards, delta wing, twin nacelles and
 * twin canted all-moving fins. Same scene-unit scale per metre as the rest of
 * the fleet.
 */
export const J20_ASSET = registerAircraftAsset({
  assetId: 'aircraft:j20',
  name: 'Chengdu J-20 Mighty Dragon',
  real: { length: 20.4, span: 13.5, height: 4.45 },
  length: 0.0337,
  shape: 'j20',
  palette: J20_PALETTE,
  modelUrl: null,
  materialId: 'mat.aircraft.j20',
  lodDistance: { hero: 0.17, mid: 0.52 },
});

/**
 * Country airframe roster: the registered airframes a country fields for a unit
 * slot, in preference order. This is look-up data only — cost, stats, weapons
 * and handling stay in the unit catalogue, so swapping an airframe never
 * changes gameplay or balance.
 *
 * A slot with more than one entry cycles through them across a country's armies
 * (see `airframeFor`), which is how the USA fields Raptors, Eagles, Vipers and
 * Lightning IIs without duplicating any aircraft system. Any country or slot
 * without an entry keeps the tactical profile's airframe.
 */
const COUNTRY_AIRFRAMES: Record<string, Record<string, readonly string[]>> = {
  USA: {
    air_fighter: [F22_ASSET.assetId, F15_ASSET.assetId, F16_ASSET.assetId, F35_ASSET.assetId],
  },
  // Russia's fighter fleet is the Flanker line; the Su-35S is the only Russian
  // airframe registered so far, and further Flankers slot in ahead of it here.
  RUS: {
    air_fighter: [SU35_ASSET.assetId],
  },
  // China's fighter fleet is the Chengdu line; the J-20 is the first PLAAF
  // airframe registered, and further Chinese types slot in behind it here.
  CHN: {
    air_fighter: [J20_ASSET.assetId],
  },
};

/**
 * Resolves the airframe a country fields for a unit slot, falling back to the
 * profile default. `variant` (the index of the army the unit belongs to) picks
 * one entry from a multi-airframe roster deterministically, so a given unit
 * always renders as the same airframe. Returns undefined when nothing is
 * registered, which keeps the renderer on the generic archetype silhouette.
 */
export const airframeFor = (
  countryId: string | null | undefined,
  unitId: string,
  fallback: string | null | undefined,
  variant = 0,
): string | undefined => {
  const roster = countryId ? COUNTRY_AIRFRAMES[countryId]?.[unitId] : undefined;
  if (!roster || roster.length === 0) return fallback ?? undefined;
  const index = ((variant % roster.length) + roster.length) % roster.length;
  return roster[index];
};

/**
 * Every airframe a country can field for a unit slot, primary first. Bases use
 * this to park one of each airframe the country flies.
 */
export const airframesFor = (
  countryId: string | null | undefined,
  unitId: string,
  fallback: string | null | undefined,
): string[] => {
  const roster = countryId ? COUNTRY_AIRFRAMES[countryId]?.[unitId] : undefined;
  const listed = roster ? roster.filter((assetId) => registry.has(assetId)) : [];
  if (listed.length > 0) return [...new Set(listed)];
  return fallback ? [fallback] : [];
};

/**
 * Airframe shown parked on military ramps for close inspection. Bases follow
 * their country's roster entry and fall back to this one.
 */
export const displayAircraftId = F35_ASSET.assetId;

export const resolveAircraftAsset = (assetId: string): AircraftAsset | undefined =>
  registry.get(assetId);

export const aircraftAssets = (): AircraftAsset[] => [...registry.values()];
