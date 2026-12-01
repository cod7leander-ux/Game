import {
  F15_ASSET,
  F16_ASSET,
  F22_ASSET,
  F35_ASSET,
  SU35_ASSET,
  airframeFor,
  airframesFor,
  aircraftAssets,
  resolveAircraftAsset,
} from '../src/render/assets/aircraftAssets';
import type { BufferGeometry } from 'three';
import { aircraftModel } from '../src/render/units/aircraftGeometry';

/**
 * Headless aircraft-asset suite.
 *
 * Builds every registered airframe at all three LODs (the real procedural
 * builder, no renderer) and checks the registry, the USA roster and the
 * geometry's proportions, orientation and LOD budget. No browser is involved.
 */

const failures: string[] = [];
let checks = 0;

const assert = (condition: unknown, message: string): void => {
  checks += 1;
  if (!condition) failures.push(message);
};

const log = (message: string): void => {
  // eslint-disable-next-line no-console
  console.log(`  ${message}`);
};

/** Extent of a geometry along one axis, origin-independent. */
const extent = (geometry: BufferGeometry, axis: 'x' | 'y' | 'z'): number => {
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  if (!box) return Number.NaN;
  return box.max[axis] - box.min[axis];
};

log('aircraft — registry');
const registered = aircraftAssets();
for (const asset of [F35_ASSET, F22_ASSET, F16_ASSET, F15_ASSET, SU35_ASSET]) {
  assert(registered.includes(asset), `${asset.assetId} is registered`);
  assert(resolveAircraftAsset(asset.assetId) === asset, `${asset.assetId} resolves to itself`);
  assert(asset.modelUrl === null, `${asset.assetId} uses the procedural builder`);
  assert(asset.length > 0, `${asset.assetId} declares a scene length`);
}
assert(
  new Set(registered.map((asset) => asset.assetId)).size === registered.length,
  'asset ids are unique',
);
assert(
  new Set(registered.map((asset) => asset.materialId)).size === registered.length,
  'material ids are unique',
);

log('aircraft — F-15 Eagle');
assert(F15_ASSET.assetId === 'aircraft:f15', 'the Eagle is registered as aircraft:f15');
assert(F15_ASSET.name === 'F-15C Eagle', 'the Eagle is the F-15C variant');
assert(
  F15_ASSET.real.length === 19.43 &&
    F15_ASSET.real.span === 13.05 &&
    F15_ASSET.real.height === 5.63,
  'the Eagle carries its real dimensions (19.43 x 13.05 x 5.63 m)',
);
assert(F15_ASSET.shape === 'f15', 'the Eagle selects its own geometry builder');
assert(F15_ASSET.surface === 'smooth', 'the Eagle uses the conventional grey finish');

log('aircraft — USA roster');
const roster = airframesFor('USA', 'air_fighter', 'aircraft:f35');
assert(roster.length === 4, 'the USA fighter roster holds four airframes');
assert(
  roster[0] === F22_ASSET.assetId &&
    roster[1] === F15_ASSET.assetId &&
    roster[2] === F16_ASSET.assetId &&
    roster[3] === F35_ASSET.assetId,
  'the USA roster resolves F-22, F-15, F-16, F-35 in order',
);
const picked = [0, 1, 2, 3, 4, 5, 6, 7].map((variant) =>
  airframeFor('USA', 'air_fighter', 'aircraft:f35', variant),
);
assert(
  new Set(picked).size === 4,
  'per-army selection reaches every USA airframe',
);
assert(
  picked[0] === picked[4] && picked[1] === picked[5],
  'per-army selection is deterministic',
);

log('aircraft — Su-35S Flanker-E');
assert(SU35_ASSET.assetId === 'aircraft:su35', 'the Flanker is registered as aircraft:su35');
assert(SU35_ASSET.name === 'Su-35S Flanker-E', 'the Flanker is the Su-35S variant');
assert(
  SU35_ASSET.real.length === 21.9 &&
    SU35_ASSET.real.span === 15.3 &&
    SU35_ASSET.real.height === 5.9,
  'the Flanker carries its real dimensions (21.9 x 15.3 x 5.9 m)',
);
assert(SU35_ASSET.shape === 'su35', 'the Flanker selects its own geometry builder');
assert(SU35_ASSET.surface === 'smooth', 'the Flanker uses the conventional painted finish');
assert(SU35_ASSET.modelUrl === null, 'the Flanker stays procedural for now');

log('aircraft — Russia roster');
const russianRoster = airframesFor('RUS', 'air_fighter', 'aircraft:f35');
assert(russianRoster.length === 1, 'the Russian fighter roster holds one airframe so far');
assert(russianRoster[0] === SU35_ASSET.assetId, 'the Russian roster resolves the Su-35S');
assert(
  !russianRoster.includes(F35_ASSET.assetId),
  'the Russian roster does not fall back to a USAF airframe',
);
const russianPicks = [0, 1, 2, 3].map((variant) =>
  airframeFor('RUS', 'air_fighter', 'aircraft:f35', variant),
);
assert(
  russianPicks.every((assetId) => assetId === SU35_ASSET.assetId),
  'Russian per-army selection is deterministic',
);
assert(
  airframesFor('USA', 'air_fighter', 'aircraft:f35').length === 4,
  'the Russian roster did not disturb the USA roster',
);

log('aircraft — models and LODs');
for (const asset of [F35_ASSET, F22_ASSET, F16_ASSET, F15_ASSET, SU35_ASSET]) {
  const model = aircraftModel(asset.assetId);
  if (!model) {
    assert(false, `${asset.assetId} builds a model`);
    continue;
  }
  assert(model.lods.length === 3, `${asset.assetId} has three LODs`);
  const [hero, mid, low] = model.lods;
  assert(hero.triangles > 0 && mid.triangles > 0 && low.triangles > 0, `${asset.assetId} LODs are non-empty`);
  assert(
    hero.triangles >= mid.triangles && mid.triangles >= low.triangles,
    `${asset.assetId} LOD triangle budget decreases`,
  );
  assert(hero.triangles > low.triangles * 2, `${asset.assetId} hero LOD carries the detail`);

  for (const lod of model.lods) {
    lod.geometry.computeBoundingBox();
    const positions = lod.geometry.getAttribute('position');
    let finite = true;
    for (let index = 0; index < positions.count; index += 1) {
      if (
        !Number.isFinite(positions.getX(index)) ||
        !Number.isFinite(positions.getY(index)) ||
        !Number.isFinite(positions.getZ(index))
      ) {
        finite = false;
        break;
      }
    }
    assert(finite, `${asset.assetId} geometry has no invalid vertices`);

    const length = extent(lod.geometry, 'z');
    const span = extent(lod.geometry, 'x');
    assert(
      Math.abs(length / asset.length - 1) < 0.1,
      `${asset.assetId} LOD length matches the declared scene length`,
    );
    assert(
      Math.abs(span / length - asset.real.span / asset.real.length) < 0.08,
      `${asset.assetId} LOD span keeps the real aspect ratio`,
    );
  }

  const heroSpan = extent(hero.geometry, 'x');
  const heroLength = extent(hero.geometry, 'z');
  const heroHeight = extent(hero.geometry, 'y');
  assert(heroSpan > 0 && heroLength > 0 && heroHeight > 0, `${asset.assetId} occupies all three axes`);
}

log('aircraft — Eagle silhouette');
{
  const hero = aircraftModel(F15_ASSET.assetId)?.lods[0];
  if (!hero) throw new Error('No F-15 hero LOD');
  hero.geometry.computeBoundingBox();
  const box = hero.geometry.boundingBox;
  if (!box) throw new Error('No F-15 bounding box');
  // Twin tails stand well above the canopy: the fin tops are the highest points
  // and sit in the aft half of the airframe.
  assert(
    box.max.y > box.max.z * 0.11,
    'the F-15 tail height is in proportion to the airframe',
  );
  const spanToLength = extent(hero.geometry, 'x') / extent(hero.geometry, 'z');
  assert(
    spanToLength > 0.65 && spanToLength < 0.7,
    'the F-15 wingspan reads as the Eagle, not a Viper or Raptor',
  );
  // The Eagle is visibly longer and broader than the Viper at the same scale.
  const viper = aircraftModel(F16_ASSET.assetId)?.lods[0];
  if (viper) {
    viper.geometry.computeBoundingBox();
    assert(
      extent(hero.geometry, 'z') > extent(viper.geometry, 'z') &&
        extent(hero.geometry, 'x') > extent(viper.geometry, 'x'),
      'the F-15 is larger than the F-16 in scene units',
    );
  }
}

log('aircraft — Flanker silhouette');
{
  const model = aircraftModel(SU35_ASSET.assetId);
  if (!model) throw new Error('No Su-35 model');
  const hero = model.lods[0];
  hero.geometry.computeBoundingBox();
  const box = hero.geometry.boundingBox;
  if (!box) throw new Error('No Su-35 bounding box');
  const scale = SU35_ASSET.length / SU35_ASSET.real.length;
  assert(
    box.max.y > box.min.y + 3.3 * scale,
    'the Flanker twin tails stand above the canopy',
  );
  const spanToLength = extent(hero.geometry, 'x') / extent(hero.geometry, 'z');
  assert(
    spanToLength > 0.66 && spanToLength < 0.72,
    'the Flanker wingspan reads as a Su-35, not an Eagle or Raptor',
  );
  // The Flanker is visibly longer and broader than the Viper at the same scale.
  const viper = aircraftModel(F16_ASSET.assetId)?.lods[0];
  if (viper) {
    viper.geometry.computeBoundingBox();
    assert(
      extent(hero.geometry, 'z') > extent(viper.geometry, 'z') &&
        extent(hero.geometry, 'x') > extent(viper.geometry, 'x'),
      'the Su-35 is larger than the F-16 in scene units',
    );
  }

  // Twin tails and twin engines must survive into every LOD, including the far
  // silhouette: both sides of the airframe have to carry geometry high aft and
  // geometry aft-most either side of the centreline.
  for (const [index, lod] of model.lods.entries()) {
    lod.geometry.computeBoundingBox();
    const bounds = lod.geometry.boundingBox;
    if (!bounds) throw new Error(`No Su-35 LOD ${index} bounding box`);
    const positions = lod.geometry.getAttribute('position');
    let tailPort = false;
    let tailStarboard = false;
    let enginePort = false;
    let engineStarboard = false;
    for (let vertex = 0; vertex < positions.count; vertex += 1) {
      const x = positions.getX(vertex);
      const y = positions.getY(vertex);
      const z = positions.getZ(vertex);
      if (y > bounds.min.y + 2.4 * scale) {
        if (x > 0.3 * scale) tailStarboard = true;
        if (x < -0.3 * scale) tailPort = true;
      }
      if (z < bounds.min.z + 0.9 * scale) {
        if (x > 0.5 * scale) engineStarboard = true;
        if (x < -0.5 * scale) enginePort = true;
      }
    }
    const label = index === 0 ? 'hero' : index === 1 ? 'mid' : 'low';
    assert(tailPort && tailStarboard, `the Su-35 ${label} LOD keeps both canted tails`);
    assert(enginePort && engineStarboard, `the Su-35 ${label} LOD keeps both exhausts`);
  }
}

if (failures.length > 0) {
  // eslint-disable-next-line no-console
  console.error(`\naircraft-smoke: ${failures.length} failure(s) out of ${checks} checks`);
  for (const failure of failures) console.error(`  ✗ ${failure}`);
  throw new Error('aircraft-smoke failed');
}

// eslint-disable-next-line no-console
console.log(`✓ aircraft-smoke: ${checks} checks passed (F-35, F-22, F-16, F-15, Su-35 registry, rosters and LODs)`);
