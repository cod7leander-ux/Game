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

export type AircraftShape = 'f35' | 'fighter' | 'delta' | 'heavy';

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
 * Airframe shown parked on military ramps for close inspection. Per-base
 * airframe assignment is a later data change; the asset system does not care
 * which id is used here.
 */
export const displayAircraftId = F35_ASSET.assetId;

export const resolveAircraftAsset = (assetId: string): AircraftAsset | undefined =>
  registry.get(assetId);

export const aircraftAssets = (): AircraftAsset[] => [...registry.values()];
