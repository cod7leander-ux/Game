import {
  F15_ASSET,
  F16_ASSET,
  F22_ASSET,
  F35_ASSET,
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
for (const asset of [F35_ASSET, F22_ASSET, F16_ASSET, F15_ASSET]) {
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

log('aircraft — models and LODs');
for (const asset of [F35_ASSET, F22_ASSET, F16_ASSET, F15_ASSET]) {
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

if (failures.length > 0) {
  // eslint-disable-next-line no-console
  console.error(`\naircraft-smoke: ${failures.length} failure(s) out of ${checks} checks`);
  for (const failure of failures) console.error(`  ✗ ${failure}`);
  throw new Error('aircraft-smoke failed');
}

// eslint-disable-next-line no-console
console.log(`✓ aircraft-smoke: ${checks} checks passed (F-35, F-22, F-16, F-15 registry, roster and LODs)`);
