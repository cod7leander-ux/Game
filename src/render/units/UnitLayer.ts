import {
  AdditiveBlending,
  Color,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  Raycaster,
  RingGeometry,
  Vector3,
} from 'three';
import { GAME } from '../../core/config';
import type { UnitTokenView } from '../../game/types';
import type { UnitArchetype } from '../../gameplay/tactical/archetypes';
import { aircraftModel, type AircraftModel } from './aircraftGeometry';
import { archetypeFootprint, placeholderGeometry } from './placeholderGeometry';

/**
 * Instanced 3D unit renderer.
 *
 * One InstancedMesh per archetype draws every visible unit — the whole point of
 * the layer is that a thousand units still cost a handful of draw calls. Tokens
 * arrive as pure projection data (lon/lat + local offset/altitude), so this file
 * has no knowledge of armies, combat or saves.
 *
 * Tokens whose tactical profile points at a registered airframe asset (for
 * example `aircraft:f35`) are drawn from the aircraft model instead of the
 * generic archetype silhouette. Every model level of detail is an InstancedMesh
 * over the same cached geometry, and each token is assigned to the level that
 * matches its distance from the camera, so detail exists only where it can be
 * seen.
 */
const R = GAME.globeRadius;
const CAPACITY = 384;
const UP = new Vector3(0, 1, 0);
const ARCHETYPES: UnitArchetype[] = [
  'infantry',
  'tank',
  'artillery',
  'aircraft',
  'helicopter',
  'drone',
  'ship',
  'installation',
];
const TONES: Record<UnitTokenView['tone'], string> = {
  player: '#8affe0',
  enemy: '#ff7264',
  ally: '#8fd0ff',
};

interface ArchetypeMesh {
  mesh: InstancedMesh;
  ids: string[];
}

/** One level of detail of one aircraft model. */
interface ModelLodMesh {
  mesh: InstancedMesh;
  ids: string[];
}

interface ModelSet {
  model: AircraftModel;
  lods: ModelLodMesh[];
}

interface TokenRecord {
  unit: UnitTokenView;
  matrix: Matrix4;
  position: Vector3;
  color: Color;
  footprint: number;
  model: ModelSet | null;
  lod: number;
}

export class UnitLayer {
  readonly object = new Group();

  private readonly meshes = new Map<UnitArchetype, ArchetypeMesh>();
  private readonly material = new MeshStandardMaterial({
    roughness: 0.55,
    metalness: 0.35,
    vertexColors: false,
  });
  private readonly modelSets = new Map<string, ModelSet>();
  private readonly records: TokenRecord[] = [];
  private readonly camera = new Vector3(0, 0, 100);
  private readonly selection: InstancedMesh;
  private readonly selectionMaterial = new MeshBasicMaterial({
    color: '#8affe0',
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    toneMapped: false,
    blending: AdditiveBlending,
  });
  private readonly dummy = new Object3D();
  private readonly color = new Color();
  private readonly tint = new Color();
  private readonly modelTint = new Color();
  private readonly normal = new Vector3();
  private readonly east = new Vector3();
  private readonly north = new Vector3();
  private readonly forward = new Vector3();
  private readonly right = new Vector3();
  private readonly basis = new Matrix4();
  private readonly rotation = new Matrix4();
  private readonly position = new Vector3();
  private specs: UnitTokenView[] = [];

  constructor() {
    for (const archetype of ARCHETYPES) {
      const mesh = new InstancedMesh(placeholderGeometry(archetype), this.material, CAPACITY);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.renderOrder = 5;
      mesh.visible = false;
      this.meshes.set(archetype, { mesh, ids: [] });
      this.object.add(mesh);
    }

    const ring = new RingGeometry(0.62, 0.82, 20);
    ring.rotateX(-Math.PI / 2);
    this.selection = new InstancedMesh(ring, this.selectionMaterial, 64);
    this.selection.count = 0;
    this.selection.frustumCulled = false;
    this.selection.instanceMatrix.setUsage(DynamicDrawUsage);
    this.selection.renderOrder = 6;
    this.object.add(this.selection);
  }

  setUnits(units: UnitTokenView[]): void {
    this.specs = units;
    this.records.length = 0;

    for (const unit of this.specs) {
      this.frame(unit.lon, unit.lat);
      this.forward
        .copy(this.north)
        .multiplyScalar(Math.cos(unit.heading))
        .addScaledVector(this.east, Math.sin(unit.heading))
        .normalize();
      this.right.crossVectors(UP, this.forward).normalize();
      this.basis.makeBasis(this.right, this.normal, this.forward);

      this.position
        .copy(this.normal)
        .multiplyScalar(R + unit.altitude)
        .addScaledVector(this.east, unit.offsetEast)
        .addScaledVector(this.north, unit.offsetNorth);

      const dummy = this.dummy;
      dummy.position.copy(this.position);
      dummy.quaternion.setFromRotationMatrix(this.basis);
      dummy.scale.setScalar(unit.scale);
      dummy.updateMatrix();

      const model = unit.assetId ? this.modelFor(unit.assetId) : null;

      const color = this.color.set(TONES[unit.tone] ?? TONES.player).clone();
      if (model) {
        // Airframe skin keeps its real PBR greys; ownership reads only as a
        // faint tint so the model never looks like a painted toy.
        color.lerp(this.modelTint.set(TONES[unit.tone] ?? TONES.player), 0.16);
      }
      if (unit.health < 0.999) {
        this.tint.set('#7d1d18');
        color.lerp(this.tint, (1 - Math.max(0, unit.health)) * (model ? 0.32 : 0.6));
      }
      if (unit.selected) color.offsetHSL(0, 0, model ? 0.06 : 0.22);

      const record: TokenRecord = {
        unit,
        matrix: dummy.matrix.clone(),
        position: this.position.clone(),
        color,
        footprint: archetypeFootprint[unit.archetype] * 3.2 * unit.scale,
        model,
        lod: -1,
      };
      record.lod = this.lodFor(record);
      this.records.push(record);
    }

    this.layout();
  }

  /**
   * Re-evaluates the level of detail against the live camera. Called from the
   * render loop; the instance data is rewritten only when a token actually
   * changes detail tier, so steady flight costs a handful of distance checks.
   */
  updateCamera(position: Vector3): void {
    this.camera.copy(position);
    if (this.records.length === 0) return;
    let changed = false;
    for (const record of this.records) {
      const lod = this.lodFor(record);
      if (lod !== record.lod) {
        record.lod = lod;
        changed = true;
      }
    }
    if (changed) this.layout();
  }

  private modelFor(assetId: string): ModelSet | null {
    const existing = this.modelSets.get(assetId);
    if (existing) return existing;
    const model = aircraftModel(assetId);
    if (!model) {
      this.modelSets.set(assetId, null as unknown as ModelSet);
      return null;
    }
    const lods: ModelLodMesh[] = model.lods.map((lod) => {
      const mesh = new InstancedMesh(lod.geometry, lod.materials, CAPACITY);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.renderOrder = 5;
      mesh.visible = false;
      this.object.add(mesh);
      return { mesh, ids: [] };
    });
    const set: ModelSet = { model, lods };
    this.modelSets.set(assetId, set);
    return set;
  }

  private lodFor(record: TokenRecord): number {
    if (!record.model) return -1;
    const { hero, mid } = record.model.model.asset.lodDistance;
    const scale = Math.max(0.2, record.unit.scale);
    const distance = this.camera.distanceTo(record.position) / scale;
    if (distance <= hero) return 0;
    if (distance <= mid) return 1;
    return 2;
  }

  /** Distributes the cached records across the archetype and model meshes. */
  private layout(): void {
    for (const entry of this.meshes.values()) {
      entry.mesh.count = 0;
      entry.ids = [];
    }
    for (const set of this.modelSets.values()) {
      if (!set) continue;
      for (const lod of set.lods) {
        lod.mesh.count = 0;
        lod.ids = [];
      }
    }

    let selected = 0;
    for (const record of this.records) {
      const { unit } = record;
      const target = record.model && record.lod >= 0
        ? record.model.lods[record.lod]
        : this.meshes.get(unit.archetype);
      if (!target || target.mesh.count >= CAPACITY) continue;

      const index = target.mesh.count;
      target.mesh.setMatrixAt(index, record.matrix);
      target.mesh.setColorAt(index, record.color);
      target.ids[index] = unit.id;
      target.mesh.count = index + 1;
      target.mesh.visible = true;

      if (unit.selected && selected < 64) {
        this.dummy.position.copy(record.position);
        this.rotation.extractRotation(record.matrix);
        this.dummy.quaternion.setFromRotationMatrix(this.rotation);
        this.dummy.scale.setScalar(record.footprint);
        this.dummy.updateMatrix();
        this.selection.setMatrixAt(selected, this.dummy.matrix);
        selected += 1;
      }
    }

    this.selection.count = selected;
    this.selection.visible = selected > 0;

    for (const entry of this.meshes.values()) {
      entry.mesh.instanceMatrix.needsUpdate = true;
      if (entry.mesh.instanceColor) entry.mesh.instanceColor.needsUpdate = true;
      entry.mesh.visible = entry.mesh.count > 0;
    }
    for (const set of this.modelSets.values()) {
      if (!set) continue;
      for (const lod of set.lods) {
        lod.mesh.instanceMatrix.needsUpdate = true;
        if (lod.mesh.instanceColor) lod.mesh.instanceColor.needsUpdate = true;
        lod.mesh.visible = lod.mesh.count > 0;
      }
    }
    this.selection.instanceMatrix.needsUpdate = true;
  }

  private frame(lon: number, lat: number): void {
    const phi = (lat * Math.PI) / 180;
    const lambda = (lon * Math.PI) / 180;
    const cosPhi = Math.cos(phi);
    this.normal.set(cosPhi * Math.sin(lambda), Math.sin(phi), cosPhi * Math.cos(lambda)).normalize();
    this.east.set(this.normal.z, 0, -this.normal.x);
    if (this.east.lengthSq() < 1e-6) this.east.set(1, 0, 0);
    this.east.normalize();
    this.north.crossVectors(this.normal, this.east).normalize();
  }

  /** Returns the id of the unit under the ray, if any. */
  pick(raycaster: Raycaster): string | null {
    for (const entry of this.meshes.values()) {
      if (entry.mesh.count === 0) continue;
      const hits = raycaster.intersectObject(entry.mesh, false);
      if (hits.length === 0) continue;
      const instanceId = hits[0].instanceId;
      if (instanceId === undefined) continue;
      const id = entry.ids[instanceId];
      if (id) return id;
    }
    for (const set of this.modelSets.values()) {
      if (!set) continue;
      for (const lod of set.lods) {
        if (lod.mesh.count === 0) continue;
        const hits = raycaster.intersectObject(lod.mesh, false);
        if (hits.length === 0) continue;
        const instanceId = hits[0].instanceId;
        if (instanceId === undefined) continue;
        const id = lod.ids[instanceId];
        if (id) return id;
      }
    }
    return null;
  }

  dispose(): void {
    this.material.dispose();
    this.selectionMaterial.dispose();
    this.selection.geometry.dispose();
    this.selection.dispose();
    for (const entry of this.meshes.values()) entry.mesh.dispose();
    this.meshes.clear();
    for (const set of this.modelSets.values()) {
      if (!set) continue;
      for (const lod of set.lods) lod.mesh.dispose();
    }
    this.modelSets.clear();
  }
}
