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

export type AircraftShape = 'f35' | 'f22' | 'fighter' | 'delta' | 'heavy';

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
 * Country airframe roster: which registered airframe a country fields for a
 * given unit slot. This is look-up data only — cost, stats, weapons and
 * handling stay in the unit catalogue, so swapping an airframe never changes
 * gameplay or balance.
 *
 * Any country without an entry keeps the tactical profile's airframe.
 */
const COUNTRY_AIRFRAMES: Record<string, Record<string, string>> = {
  USA: { air_fighter: F22_ASSET.assetId },
};

/**
 * Resolves the airframe a country fields for a unit slot, falling back to the
 * profile default. Returns undefined when nothing is registered, which keeps
 * the renderer on the generic archetype silhouette.
 */
export const airframeFor = (
  countryId: string | null | undefined,
  unitId: string,
  fallback: string | null | undefined,
): string | undefined =>
  (countryId ? COUNTRY_AIRFRAMES[countryId]?.[unitId] : undefined) ?? fallback ?? undefined;

/**
 * Airframe shown parked on military ramps for close inspection. Bases follow
 * their country's roster entry and fall back to this one.
 */
export const displayAircraftId = F35_ASSET.assetId;

export const resolveAircraftAsset = (assetId: string): AircraftAsset | undefined =>
  registry.get(assetId);

export const aircraftAssets = (): AircraftAsset[] => [...registry.values()];
