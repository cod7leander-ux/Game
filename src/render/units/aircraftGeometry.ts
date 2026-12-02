import {
  BufferGeometry,
  CanvasTexture,
  DoubleSide,
  Float32BufferAttribute,
  Material,
  Matrix4,
  MeshStandardMaterial,
  RepeatWrapping,
  SRGBColorSpace,
  Texture,
} from 'three';
import { resolveAircraftAsset, type AircraftAsset } from '../assets/aircraftAssets';

/**
 * Procedural aircraft models.
 *
 * Geometry is authored in metres in a canonical frame — +Z forward, +Y up, and
 * the origin under the belly — and scaled to the scene-unit length declared by
 * the asset registry. Each airframe is built once at three detail levels and
 * cached; every instance of it is drawn by the same InstancedMesh, so a
 * hundred F-35s still cost a handful of draw calls.
 *
 * The whole module is presentation only. Nothing here is imported by gameplay,
 * and when a GLB is authored the renderer can use `asset.modelUrl` instead of
 * `buildMesh` without touching flight, radar, damage or saves.
 */

type V3 = [number, number, number];

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: V3): V3 => {
  const length = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
};
const centroid = (points: V3[]): V3 => {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const point of points) {
    x += point[0];
    y += point[1];
    z += point[2];
  }
  return [x / points.length, y / points.length, z / points.length];
};

/**
 * Accumulates triangles into one geometry per material slot. Triangles are
 * emitted flat-shaded (non indexed), which is exactly the faceted language of a
 * stealth airframe, and each face is wound outward before it is stored.
 */
class Surface {
  private readonly buckets: Array<{ positions: number[]; uvs: number[] }>;

  constructor(materialCount: number) {
    this.buckets = Array.from({ length: materialCount }, () => ({ positions: [], uvs: [] }));
  }

  tri(a: V3, b: V3, c: V3, outward: V3, uv: [number, number][], material: number): void {
    const bucket = this.buckets[material];
    const facing = cross(sub(b, a), sub(c, a));
    const flip = dot(facing, outward) < 0;
    // Reversing the winding means swapping the two leading corners, never
    // repeating the anchor — `a, a, b` would collapse the face.
    const second = flip ? c : b;
    const third = flip ? b : c;
    const uvFirst = flip ? uv[2] : uv[0];
    const uvSecond = flip ? uv[1] : uv[1];
    const uvThird = flip ? uv[0] : uv[2];
    bucket.positions.push(
      a[0], a[1], a[2],
      second[0], second[1], second[2],
      third[0], third[1], third[2],
    );
    bucket.uvs.push(uvFirst[0], uvFirst[1], uvSecond[0], uvSecond[1], uvThird[0], uvThird[1]);
  }

  /** Quad with per-corner texture coordinates, wound against `outward`. */
  quad(
    a: V3,
    b: V3,
    c: V3,
    d: V3,
    outward: V3,
    uvs: [number, number][],
    material: number,
  ): void {
    this.tri(a, b, c, outward, [uvs[0], uvs[1], uvs[2]], material);
    this.tri(a, c, d, outward, [uvs[0], uvs[2], uvs[3]], material);
  }

  /**
   * Lofts a closed ring path (points ordered around the section) along the
   * sequence of rings. Faces are wound away from each ring's centroid.
   */
  loft(rings: V3[][], material: number, options: { capStart?: boolean; capEnd?: boolean; vScale?: number } = {}): void {
    const vScale = options.vScale ?? 0.35;
    for (let index = 0; index < rings.length - 1; index += 1) {
      const ring = rings[index];
      const next = rings[index + 1];
      const axis = centroid(ring);
      const count = ring.length;
      for (let point = 0; point < count; point += 1) {
        const p0 = ring[point];
        const p1 = ring[(point + 1) % count];
        const q1 = next[(point + 1) % count];
        const q0 = next[point];
        const outward = norm([
          p0[0] + p1[0] - axis[0] - axis[0],
          p0[1] + p1[1] - axis[1] - axis[1],
          p0[2] + p1[2] - axis[2] - axis[2],
        ]);
        const u0 = point / count;
        const u1 = (point + 1) / count;
        const v0 = index * vScale;
        const v1 = (index + 1) * vScale;
        this.quad(
          p0,
          p1,
          q1,
          q0,
          outward,
          [
            [u0 * 3, v0],
            [u1 * 3, v0],
            [u1 * 3, v1],
            [u0 * 3, v1],
          ],
          material,
        );
      }
    }
    if (options.capStart) this.cap(rings[0], rings[1], material);
    if (options.capEnd) this.cap(rings[rings.length - 1], rings[rings.length - 2], material);
  }

  private cap(ring: V3[], neighbour: V3[], material: number): void {
    const centre = centroid(ring);
    const other = centroid(neighbour);
    const outward = norm(sub(centre, other));
    for (let point = 0; point < ring.length; point += 1) {
      const a = ring[point];
      const b = ring[(point + 1) % ring.length];
      this.tri(centre, a, b, outward, [[0.5, 0.5], [0.4, 0.4], [0.6, 0.4]], material);
    }
  }

  /** Flat quad in the XZ plane, used for door lines and bay outlines. */
  decal(
    centre: V3,
    width: number,
    depth: number,
    normal: V3,
    material: number,
    rotate = 0,
  ): void {
    const cos = Math.cos(rotate);
    const sin = Math.sin(rotate);
    const offset = 0.0015;
    const base: V3 = [centre[0] + normal[0] * offset, centre[1] + normal[1] * offset, centre[2] + normal[2] * offset];
    const corners: V3[] = [
      [-width / 2, -depth / 2],
      [width / 2, -depth / 2],
      [width / 2, depth / 2],
      [-width / 2, depth / 2],
    ].map(([x, z]) => [
      base[0] + x * cos - z * sin,
      base[1],
      base[2] + x * sin + z * cos,
    ] as V3);
    this.quad(corners[0], corners[1], corners[2], corners[3], normal, [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ], material);
  }

  build(): BufferGeometry {
    const positions: number[] = [];
    const uvs: number[] = [];
    const geometry = new BufferGeometry();
    let start = 0;
    this.buckets.forEach((bucket, material) => {
      if (bucket.positions.length === 0) return;
      positions.push(...bucket.positions);
      uvs.push(...bucket.uvs);
      geometry.addGroup(start, bucket.positions.length / 3, material);
      start += bucket.positions.length / 3;
    });
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return geometry;
  }
}

/** Material slots shared by every airframe. */
const MAT = { body: 0, panel: 1, glass: 2, metal: 3, cavity: 4, accent: 5 } as const;

interface FuselageSection {
  z: number;
  width: number;
  belly: number;
  chine: number;
  top: number;
}

const F35_SECTIONS: FuselageSection[] = [
  { z: 7.85, width: 0.04, belly: 0.02, chine: 0.05, top: 0.1 },
  { z: 7.4, width: 0.24, belly: -0.02, chine: 0.07, top: 0.26 },
  { z: 6.9, width: 0.45, belly: -0.12, chine: 0.1, top: 0.42 },
  { z: 6.35, width: 0.64, belly: -0.22, chine: 0.14, top: 0.56 },
  { z: 5.85, width: 0.8, belly: -0.3, chine: 0.18, top: 0.66 },
  { z: 5.3, width: 0.94, belly: -0.36, chine: 0.22, top: 0.74 },
  { z: 4.6, width: 1.04, belly: -0.4, chine: 0.26, top: 0.79 },
  { z: 3.8, width: 1.12, belly: -0.44, chine: 0.28, top: 0.81 },
  { z: 3.0, width: 1.22, belly: -0.48, chine: 0.3, top: 0.8 },
  { z: 2.2, width: 1.28, belly: -0.5, chine: 0.28, top: 0.76 },
  { z: 1.4, width: 1.26, belly: -0.5, chine: 0.24, top: 0.72 },
  { z: 0.4, width: 1.18, belly: -0.47, chine: 0.18, top: 0.67 },
  { z: -0.8, width: 1.1, belly: -0.43, chine: 0.12, top: 0.61 },
  { z: -2.0, width: 1.02, belly: -0.37, chine: 0.07, top: 0.55 },
  { z: -3.2, width: 0.93, belly: -0.31, chine: 0.04, top: 0.49 },
  { z: -4.4, width: 0.83, belly: -0.25, chine: 0.01, top: 0.43 },
  { z: -5.6, width: 0.72, belly: -0.19, chine: 0.0, top: 0.37 },
  { z: -6.6, width: 0.6, belly: -0.14, chine: 0.0, top: 0.31 },
  { z: -7.3, width: 0.53, belly: -0.1, chine: 0.0, top: 0.27 },
];

/** Eight-point faceted cross-section: flat belly, hard chine, faceted spine. */
const sectionRing = (section: FuselageSection): V3[] => {
  const { z, width: w, belly, chine, top } = section;
  return [
    [0, belly, z],
    [w * 0.64, belly, z],
    [w, chine, z],
    [w * 0.62, top, z],
    [0, top, z],
    [-w * 0.62, top, z],
    [-w, chine, z],
    [-w * 0.64, belly, z],
  ];
};

const lerpSections = (sections: FuselageSection[], stride: number): FuselageSection[] => {
  if (stride <= 1) return sections;
  const out: FuselageSection[] = [];
  for (let index = 0; index < sections.length; index += stride) out.push(sections[index]);
  if (out[out.length - 1] !== sections[sections.length - 1]) out.push(sections[sections.length - 1]);
  return out;
};

interface PanelStation {
  /** Spanwise position (x for wings, height for fins). */
  span: number;
  /** Vertical offset of the mid-chord line. */
  lift: number;
  /** Leading and trailing edge positions along the aircraft axis. */
  le: number;
  te: number;
  thickness: number;
}

/**
 * Thin diamond-section lifting surface: leading edge, upper skin, trailing
 * edge, lower skin. `transform` re-seats the panel (fins are canted plates).
 */
const addPanel = (
  surface: Surface,
  stations: PanelStation[],
  material: number,
  transform: (point: V3, station: PanelStation) => V3,
): void => {
  for (let index = 0; index < stations.length - 1; index += 1) {
    const a = stations[index];
    const b = stations[index + 1];
    const midA = a.le + (a.te - a.le) * 0.42;
    const midB = b.le + (b.te - b.le) * 0.42;
    const ringA: V3[] = [
      transform([a.span, a.lift, a.le], a),
      transform([a.span, a.lift + a.thickness / 2, midA], a),
      transform([a.span, a.lift, a.te], a),
      transform([a.span, a.lift - a.thickness / 2, midA], a),
    ];
    const ringB: V3[] = [
      transform([b.span, b.lift, b.le], b),
      transform([b.span, b.lift + b.thickness / 2, midB], b),
      transform([b.span, b.lift, b.te], b),
      transform([b.span, b.lift - b.thickness / 2, midB], b),
    ];
    const axis = centroid([...ringA, ...ringB]);
    for (let point = 0; point < 4; point += 1) {
      const p0 = ringA[point];
      const p1 = ringA[(point + 1) % 4];
      const q1 = ringB[(point + 1) % 4];
      const q0 = ringB[point];
      const outward = norm([
        p0[0] + p1[0] - axis[0] * 2,
        p0[1] + p1[1] - axis[1] * 2,
        p0[2] + p1[2] - axis[2] * 2,
      ]);
      const u0 = point / 4;
      const u1 = (point + 1) / 4;
      surface.quad(p0, p1, q1, q0, outward, [
        [u0 * 2, index * 0.5],
        [u1 * 2, index * 0.5],
        [u1 * 2, (index + 1) * 0.5],
        [u0 * 2, (index + 1) * 0.5],
      ], material);
    }
  }
};

const buildF35 = (detail: 0 | 1 | 2): BufferGeometry => {
  const surface = new Surface(6);
  const hero = detail === 0;
  const mid = detail === 1;
  const stride = hero ? 1 : mid ? 3 : 5;

  /* --- fuselage ------------------------------------------------------- */
  const sections = lerpSections(F35_SECTIONS, stride);
  const rings = sections.map(sectionRing);
  surface.loft(rings, MAT.body, { capStart: true, vScale: 0.22 });

  if (hero) {
    // Panel break strips across the spine: real seams, not texture.
    for (const z of [2.6, 0.2, -1.8, -3.4]) {
      const section = F35_SECTIONS.reduce((best, item) =>
        Math.abs(item.z - z) < Math.abs(best.z - z) ? item : best,
      );
      const width = section.width * 1.02;
      surface.decal([0, section.top + 0.002, z], width * 2, 0.035, [0, 1, 0], MAT.panel);
      surface.decal([0, section.belly - 0.002, z - 0.4], width * 1.5, 0.05, [0, -1, 0], MAT.panel);
    }
    // Weapon bay door outlines on the belly.
    for (const side of [-1, 1]) {
      surface.decal([side * 0.62, -0.47, 0.2], 0.78, 2.6, [0, -1, 0], MAT.panel, Math.PI / 2);
      surface.decal([side * 0.62, -0.455, 0.2], 0.66, 2.35, [0, -1, 0], MAT.body, Math.PI / 2);
    }
    // Refuel receptacle, gun port and DAS apertures.
    surface.decal([0, 0.68, 2.35], 0.34, 0.5, [0, 1, 0], MAT.panel);
    surface.decal([0.72, 0.34, 3.4], 0.2, 0.34, [1, 0.2, 0], MAT.cavity);
    surface.decal([-0.72, 0.34, 3.4], 0.2, 0.34, [-1, 0.2, 0], MAT.cavity);
    surface.decal([0, -0.28, 6.2], 0.34, 0.42, [0, 0.4, 1], MAT.cavity);
    surface.decal([0, 0.42, 5.15], 0.3, 0.26, [0, 0.9, 0.4], MAT.cavity);
  }

  /* --- wings ---------------------------------------------------------- */
  const wingStations = (): PanelStation[] => {
    const all: PanelStation[] = [
      { span: 0.55, lift: 0.0, le: 2.05, te: -3.15, thickness: 0.46 },
      { span: 1.4, lift: 0.04, le: 1.4, te: -3.05, thickness: 0.32 },
      { span: 2.6, lift: 0.08, le: 0.6, te: -2.9, thickness: 0.22 },
      { span: 4.0, lift: 0.11, le: -0.3, te: -2.72, thickness: 0.14 },
      { span: 5.35, lift: 0.13, le: -1.25, te: -2.55, thickness: 0.07 },
    ];
    const kept = hero ? all : mid ? [all[0], all[2], all[4]] : [all[0], all[4]];
    // Keep the stations on the +X side: the mirror transform below places the
    // port wing, so pre-mirroring the span would fold it back onto starboard.
    return kept;
  };

  for (const side of [-1, 1]) {
    const stations = wingStations();
    if (side === 1) {
      addPanel(surface, stations, MAT.body, (point) => point);
    } else {
      addPanel(surface, stations, MAT.body, (point) => [-point[0], point[1], point[2]]);
    }
  }

  /* --- horizontal stabilators ---------------------------------------- */
  for (const side of [-1, 1]) {
    const all: PanelStation[] = [
      { span: 0.85, lift: 0.12, le: -5.15, te: -7.7, thickness: 0.3 },
      { span: 1.8, lift: 0.1, le: -5.95, te: -7.72, thickness: 0.17 },
      { span: 2.85, lift: 0.06, le: -6.6, te: -7.72, thickness: 0.07 },
    ];
    const kept = hero ? all : mid ? [all[0], all[2]] : [all[0], all[2]];
    addPanel(
      surface,
      kept.map((station) => ({ ...station, span: station.span * side })),
      MAT.panel,
      (point) => point,
    );
  }

  /* --- twin canted vertical tails ------------------------------------ */
  if (hero || mid) {
    for (const side of [-1, 1]) {
      const stations: PanelStation[] = [
        { span: 0, lift: 0, le: -2.9, te: -5.75, thickness: 0.28 },
        { span: 1.5, lift: 0, le: -3.85, te: -6.0, thickness: 0.16 },
        { span: 3.0, lift: 0, le: -4.75, te: -6.05, thickness: 0.07 },
      ];
      const kept = hero ? stations : [stations[0], stations[2]];
      // Build in the YZ plane at x = 0, then cant outward and seat on the spine.
      const cant = (25 * Math.PI) / 180;
      // The fin is authored spanwise along local X; here that axis becomes the
      // vertical one, canted outward about the fuselage reference line.
      addPanel(surface, kept, MAT.body, (point) => {
        const height = point[0];
        const thickness = point[1];
        const lateral = thickness * Math.cos(cant) + height * Math.sin(cant);
        const vertical = thickness * Math.sin(cant) + height * Math.cos(cant);
        return [side * (0.86 + lateral), 0.5 + vertical, point[2]];
      });
    }
  }

  /* --- canopy --------------------------------------------------------- */
  const canopyStations: Array<{ z: number; width: number; top: number }> = hero
    ? [
        { z: 5.75, width: 0.24, top: 0.76 },
        { z: 5.4, width: 0.34, top: 0.9 },
        { z: 4.95, width: 0.4, top: 1.0 },
        { z: 4.45, width: 0.41, top: 1.03 },
        { z: 3.95, width: 0.38, top: 0.99 },
        { z: 3.55, width: 0.3, top: 0.9 },
        { z: 3.3, width: 0.2, top: 0.82 },
      ]
    : [
        { z: 5.75, width: 0.24, top: 0.76 },
        { z: 4.45, width: 0.41, top: 1.03 },
        { z: 3.3, width: 0.2, top: 0.82 },
      ];
  surface.loft(
    canopyStations.map((station) => {
      const ring: V3[] = [
        [0, station.top * 0.55 + 0.12, station.z],
        [station.width, station.top * 0.5 + 0.12, station.z],
        [station.width * 0.55, station.top, station.z],
        [0, station.top * 1.04, station.z],
        [-station.width * 0.55, station.top, station.z],
        [-station.width, station.top * 0.5 + 0.12, station.z],
      ];
      return ring;
    }),
    MAT.glass,
    { vScale: 0.9 },
  );
  if (hero) {
    // Canopy sill and the windshield bow.
    for (const side of [-1, 1]) {
      surface.quad(
        [side * 0.54, 0.72, 6.0],
        [side * 0.54, 0.72, 3.05],
        [side * 0.6, 0.78, 3.05],
        [side * 0.6, 0.78, 6.0],
        [side, 0.2, 0],
        [[0, 0], [0, 1], [1, 1], [1, 0]],
        MAT.accent,
      );
    }
    surface.quad(
      [0, 0.62, 6.0],
      [-0.34, 0.62, 6.0],
      [-0.28, 0.94, 5.66],
      [0.28, 0.94, 5.66],
      [0, 0.4, 1],
      [[0, 0], [1, 0], [1, 1], [0, 1]],
      MAT.accent,
    );
  }

  /* --- caret inlets --------------------------------------------------- */
  if (hero || mid) {
    for (const side of [-1, 1]) {
      const ring = (z: number, outer: number, inner: number, top: number, bottom: number): V3[] => [
        [side * inner, top, z],
        [side * outer, top * 0.72, z - 0.1],
        [side * outer, bottom, z - 0.18],
        [side * inner, bottom, z - 0.06],
      ];
      const rings = [
        ring(2.5, 1.33, 0.98, 0.12, -0.34),
        ring(1.5, 1.32, 0.99, 0.2, -0.38),
        ring(0.4, 1.3, 1.0, 0.24, -0.38),
        ring(-0.5, 1.24, 0.99, 0.22, -0.34),
      ];
      surface.loft(rings, MAT.body, { capStart: true, vScale: 0.5 });
    }
  }

  /* --- engine nozzle --------------------------------------------------- */
  if (hero || mid) {
    const nozzle: V3[][] = [];
    const steps = hero ? 4 : 2;
    for (let index = 0; index <= steps; index += 1) {
      const t = index / steps;
      const z = -7.35 - t * 0.85;
      const radius = 0.5 + t * 0.07;
      const ring: V3[] = [];
      for (let point = 0; point < 16; point += 1) {
        const angle = (point / 16) * Math.PI * 2;
        ring.push([Math.cos(angle) * radius, 0.06 + Math.sin(angle) * radius, z]);
      }
      nozzle.push(ring);
    }
    surface.loft(nozzle, MAT.metal, { capEnd: true, vScale: 0.6 });
    // Petal highlights: thin plates along the nozzle exterior.
    if (hero) {
      for (let point = 0; point < 16; point += 1) {
        const angle = ((point + 0.5) / 16) * Math.PI * 2;
        const radius = 0.52;
        const x = Math.cos(angle) * radius;
        const y = 0.06 + Math.sin(angle) * radius;
        surface.quad(
          [x * 0.98, 0.06 + (y - 0.06) * 0.98, -7.3],
          [x * 1.02, 0.06 + (y - 0.06) * 1.02, -7.3],
          [x * 1.06, 0.06 + (y - 0.06) * 1.06, -8.1],
          [x * 1.0, 0.06 + (y - 0.06) * 1.0, -8.1],
          norm([x, y - 0.06, 0]),
          [[0, 0], [1, 0], [1, 1], [0, 1]],
          MAT.metal,
        );
      }
    }
  } else {
    const ring: V3[] = [];
    for (let point = 0; point < 8; point += 1) {
      const angle = (point / 8) * Math.PI * 2;
      ring.push([Math.cos(angle) * 0.5, 0.06 + Math.sin(angle) * 0.5, -7.2]);
    }
    const tip: V3[] = [];
    for (let point = 0; point < 8; point += 1) {
      const angle = (point / 8) * Math.PI * 2;
      tip.push([Math.cos(angle) * 0.54, 0.06 + Math.sin(angle) * 0.54, -8.1]);
    }
    surface.loft([ring, tip], MAT.metal, { capEnd: true });
  }

  /* --- electro-optical targeting set under the nose ------------------- */
  if (hero || mid) {
    const z0 = 6.3;
    const z1 = 5.5;
    const ring = (z: number, width: number): V3[] => [
      [0, -0.2, z],
      [width, -0.26, z],
      [width, -0.44, z],
      [0, -0.5, z - 0.02],
      [-width, -0.44, z],
      [-width, -0.26, z],
    ].map((point) => [point[0], point[1], point[2]] as V3);
    surface.loft([ring(z0, 0.26), ring(z1, 0.3)], MAT.glass, { capStart: true });
  }

  /* --- nose probe and AoA vanes --------------------------------------- */
  if (hero) {
    const probe: V3[][] = [
      [[0, 0.03, 7.9], [0.02, 0.03, 7.9], [0.02, 0.06, 7.9], [0, 0.06, 7.9]],
      [[0, 0.035, 8.55], [0.012, 0.035, 8.55], [0.012, 0.055, 8.55], [0, 0.055, 8.55]],
    ].map((ring) => ring as V3[]);
    surface.loft(probe, MAT.metal);
    for (const side of [-1, 1]) {
      surface.quad(
        [side * 0.6, -0.18, 6.9],
        [side * 0.66, -0.18, 6.86],
        [side * 0.66, -0.16, 6.7],
        [side * 0.6, -0.16, 6.74],
        [side * 0.4, 0, 0.6],
        [[0, 0], [1, 0], [1, 1], [0, 1]],
        MAT.metal,
      );
    }
  }

  return surface.build();
};

const F22_SECTIONS: FuselageSection[] = [
  { z: 9.45, width: 0.1, belly: 0.1, chine: 0.16, top: 0.22 },
  { z: 9.05, width: 0.28, belly: 0.02, chine: 0.12, top: 0.3 },
  { z: 8.5, width: 0.5, belly: -0.1, chine: 0.06, top: 0.42 },
  { z: 7.85, width: 0.72, belly: -0.24, chine: 0.0, top: 0.56 },
  { z: 7.1, width: 0.92, belly: -0.4, chine: -0.04, top: 0.72 },
  { z: 6.2, width: 1.1, belly: -0.55, chine: -0.04, top: 0.9 },
  { z: 5.15, width: 1.26, belly: -0.7, chine: 0.0, top: 1.06 },
  { z: 4.0, width: 1.42, belly: -0.82, chine: 0.05, top: 1.18 },
  { z: 2.8, width: 1.55, belly: -0.9, chine: 0.1, top: 1.26 },
  { z: 1.5, width: 1.64, belly: -0.94, chine: 0.12, top: 1.3 },
  { z: 0.2, width: 1.68, belly: -0.94, chine: 0.1, top: 1.3 },
  { z: -1.2, width: 1.68, belly: -0.92, chine: 0.06, top: 1.28 },
  { z: -2.6, width: 1.62, belly: -0.86, chine: 0.03, top: 1.24 },
  { z: -4.0, width: 1.5, belly: -0.78, chine: 0.0, top: 1.18 },
  { z: -5.3, width: 1.4, belly: -0.7, chine: 0.0, top: 1.12 },
  { z: -6.5, width: 1.3, belly: -0.6, chine: 0.0, top: 1.05 },
  { z: -7.5, width: 1.16, belly: -0.5, chine: 0.0, top: 0.98 },
  { z: -8.4, width: 1.02, belly: -0.42, chine: 0.0, top: 0.92 },
];

/**
 * F-22A Raptor. Long diamond-section forebody with a knife chine, broad blended
 * wing, large canted tails well aft of the wing, all-moving stabilators, twin
 * caret inlets and two rectangular nozzles.
 */
const buildF22 = (detail: 0 | 1 | 2): BufferGeometry => {
  const surface = new Surface(6);
  const hero = detail === 0;
  const mid = detail === 1;
  const stride = hero ? 1 : mid ? 3 : 5;

  /* --- fuselage ------------------------------------------------------- */
  const sections = lerpSections(F22_SECTIONS, stride);
  surface.loft(sections.map(sectionRing), MAT.body, { capStart: true, vScale: 0.2 });

  if (hero) {
    // Ram seams across the spine and the flat belly.
    for (const z of [3.4, 1.1, -1.6, -3.9]) {
      const section = F22_SECTIONS.reduce((best, item) =>
        Math.abs(item.z - z) < Math.abs(best.z - z) ? item : best,
      );
      surface.decal([0, section.top + 0.002, z], section.width * 1.9, 0.035, [0, 1, 0], MAT.panel);
      surface.decal([0, section.belly - 0.002, z - 0.5], section.width * 1.4, 0.05, [0, -1, 0], MAT.panel);
    }
    // Main weapon bay doors: two long rectangles either side of the centreline.
    for (const side of [-1, 1]) {
      surface.decal([side * 0.62, -0.92, 1.5], 0.9, 3.0, [0, -1, 0], MAT.panel, Math.PI / 2);
      surface.decal([side * 0.62, -0.905, 1.5], 0.76, 2.7, [0, -1, 0], MAT.body, Math.PI / 2);
      // Side missile bay, just aft of the inlet.
      surface.decal([side * 1.18, -0.1, 0.2], 0.3, 2.0, [side, 0.1, 0], MAT.panel);
    }
    // Refuel receptacle, gun port and DAS apertures.
    surface.decal([0, 1.13, 2.5], 0.32, 0.46, [0, 1, 0], MAT.panel);
    surface.decal([0.8, 0.72, 2.9], 0.22, 0.3, [0.3, 1, 0], MAT.panel);
    for (const side of [-1, 1]) {
      surface.decal([side * 0.66, 0.62, 3.9], 0.16, 0.24, [side, 0.3, 0.4], MAT.cavity);
      surface.decal([side * 0.5, -0.46, 5.6], 0.14, 0.2, [side * 0.4, 0.2, 1], MAT.cavity);
    }
  }

  /* --- broad blended wing --------------------------------------------- */
  const wingStations = (): PanelStation[] => {
    const all: PanelStation[] = [
      { span: 1.4, lift: 0.16, le: 2.15, te: -5.0, thickness: 0.52 },
      { span: 2.9, lift: 0.2, le: 0.5, te: -5.1, thickness: 0.32 },
      { span: 4.5, lift: 0.24, le: -1.15, te: -5.28, thickness: 0.2 },
      { span: 5.85, lift: 0.28, le: -2.5, te: -5.42, thickness: 0.12 },
      { span: 6.75, lift: 0.3, le: -3.55, te: -5.52, thickness: 0.07 },
    ];
    return hero ? all : mid ? [all[0], all[2], all[4]] : [all[0], all[4]];
  };
  for (const side of [-1, 1]) {
    const stations = wingStations();
    addPanel(
      surface,
      stations,
      MAT.body,
      side === 1 ? (point) => point : (point) => [-point[0], point[1], point[2]],
    );
  }

  /* --- all-moving stabilators, slightly anhedral ---------------------- */
  for (const side of [-1, 1]) {
    const all: PanelStation[] = [
      { span: 0.8, lift: -0.16, le: -5.55, te: -8.0, thickness: 0.32 },
      { span: 2.9, lift: -0.2, le: -6.45, te: -8.15, thickness: 0.2 },
      { span: 4.5, lift: -0.26, le: -7.15, te: -8.1, thickness: 0.1 },
    ];
    const kept = hero ? all : [all[0], all[2]];
    addPanel(
      surface,
      kept.map((station) => ({ ...station, span: station.span * side })),
      MAT.panel,
      (point) => point,
    );
  }

  /* --- twin tails, canted 28 degrees outward --------------------------- */
  {
    // The tails carry the silhouette, so every LOD keeps them.
    const cant = (28 * Math.PI) / 180;
    for (const side of [-1, 1]) {
      const stations: PanelStation[] = [
        { span: 0, lift: 0, le: -4.05, te: -7.5, thickness: 0.28 },
        { span: 1.3, lift: 0, le: -4.95, te: -7.65, thickness: 0.17 },
        { span: 2.6, lift: 0, le: -5.85, te: -7.6, thickness: 0.08 },
      ];
      const kept = hero ? stations : [stations[0], stations[2]];
      addPanel(surface, kept, MAT.body, (point) => {
        const height = point[0];
        const thickness = point[1];
        const lateral = thickness * Math.cos(cant) + height * Math.sin(cant);
        const vertical = thickness * Math.sin(cant) + height * Math.cos(cant);
        return [side * (0.95 + lateral), 0.95 + vertical, point[2]];
      });
    }
  }

  /* --- canopy ---------------------------------------------------------- */
  const canopyStations: Array<{ z: number; width: number; top: number }> = hero
    ? [
        { z: 5.65, width: 0.26, top: 1.44 },
        { z: 5.2, width: 0.44, top: 1.78 },
        { z: 4.7, width: 0.54, top: 1.96 },
        { z: 4.15, width: 0.56, top: 2.02 },
        { z: 3.6, width: 0.53, top: 2.0 },
        { z: 3.0, width: 0.45, top: 1.9 },
        { z: 2.4, width: 0.31, top: 1.78 },
      ]
    : [
        { z: 5.65, width: 0.26, top: 1.44 },
        { z: 4.15, width: 0.56, top: 2.02 },
        { z: 2.4, width: 0.31, top: 1.78 },
      ];
  surface.loft(
    canopyStations.map((station) => {
      const base = 0.98;
      const ring: V3[] = [
        [0, base, station.z],
        [station.width, base + 0.18, station.z],
        [station.width * 0.56, station.top, station.z],
        [0, station.top * 1.02, station.z],
        [-station.width * 0.56, station.top, station.z],
        [-station.width, base + 0.18, station.z],
      ];
      return ring;
    }),
    MAT.glass,
    { vScale: 0.9 },
  );
  if (hero) {
    // Canopy sill rail, tucked against the bubble so it reads as a frame.
    for (const side of [-1, 1]) {
      surface.quad(
        [side * 0.5, 0.99, 5.55],
        [side * 0.5, 0.99, 2.55],
        [side * 0.55, 1.06, 2.55],
        [side * 0.55, 1.06, 5.55],
        [side, 0.1, 0],
        [[0, 0], [0, 1], [1, 1], [1, 0]],
        MAT.panel,
      );
    }
    // Windscreen frame: a thin band across the front of the bubble.
    surface.quad(
      [-0.3, 1.32, 5.42],
      [0.3, 1.32, 5.42],
      [0.26, 1.72, 5.2],
      [-0.26, 1.72, 5.2],
      [0, 0.6, 1],
      [[0, 0], [1, 0], [1, 1], [0, 1]],
      MAT.panel,
    );
  }

  /* --- twin caret inlets ---------------------------------------------- */
  if (hero || mid) {
    for (const side of [-1, 1]) {
      const ring = (z: number, outer: number, inner: number, top: number, bottom: number): V3[] => [
        [side * inner, top, z],
        [side * outer, top * 0.72, z - 0.18],
        [side * outer, bottom, z - 0.24],
        [side * inner, bottom, z - 0.08],
      ];
      surface.loft(
        [
          ring(3.15, 1.72, 1.18, 0.4, -0.3),
          ring(1.9, 1.7, 1.16, 0.44, -0.32),
          ring(0.6, 1.66, 1.14, 0.46, -0.32),
          ring(-0.6, 1.58, 1.12, 0.42, -0.28),
        ],
        MAT.body,
        { vScale: 0.5, capEnd: true },
      );
      // Dark inlet throat behind the lip.
      surface.quad(
        [side * 1.22, 0.34, 3.0],
        [side * 1.66, 0.34, 3.0],
        [side * 1.66, -0.24, 3.0],
        [side * 1.22, -0.24, 3.0],
        [0, 0, 1],
        [[0, 0], [1, 0], [1, 1], [0, 1]],
        MAT.cavity,
      );
    }
  }

  /* --- twin engines ---------------------------------------------------- */
  for (const side of [-1, 1] as const) {
    const centreX = side * 0.58;
    const centreY = 0.06;
    const points = hero ? 12 : 8;
    const ring = (z: number, halfWidth: number, halfHeight: number, plate: number): V3[] => {
      const ringPoints: V3[] = [];
      for (let index = 0; index < points; index += 1) {
        const angle = (index / points) * Math.PI * 2;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        // Squared-off ellipse: the Raptor's nozzles are two-dimensional.
        const x = Math.sign(cos) * Math.pow(Math.abs(cos), 0.55) * halfWidth;
        const y = Math.sign(sin) * Math.pow(Math.abs(sin), 0.55) * halfHeight;
        ringPoints.push([centreX + x * plate + side * (1 - plate) * 0.15, centreY + y, z]);
      }
      return ringPoints;
    };
    const rings = [
      ring(-8.15, 0.48, 0.44, 0.86),
      ring(-8.6, 0.5, 0.46, 1),
      ring(-9.1, 0.51, 0.47, 1),
      ring(-9.5, 0.49, 0.45, 0.98),
    ];
    const kept = hero ? rings : [rings[0], rings[3]];
    surface.loft(kept, MAT.metal, { capEnd: true, vScale: 0.6 });
    if (hero) {
      // Petal divisions along the nozzle shroud.
      for (let index = 0; index < 12; index += 1) {
        const angle = ((index + 0.5) / 12) * Math.PI * 2;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const x = Math.sign(cos) * Math.pow(Math.abs(cos), 0.55);
        const y = Math.sign(sin) * Math.pow(Math.abs(sin), 0.55);
        surface.quad(
          [centreX + x * 0.49, centreY + y * 0.45, -8.3],
          [centreX + x * 0.52, centreY + y * 0.48, -8.3],
          [centreX + x * 0.52, centreY + y * 0.48, -9.25],
          [centreX + x * 0.49, centreY + y * 0.45, -9.25],
          norm([x, y, 0]),
          [[0, 0], [1, 0], [1, 1], [0, 1]],
          MAT.panel,
        );
      }
    }
  }

  /* --- centre fairing between the nozzles ------------------------------ */
  if (hero || mid) {
    surface.loft(
      [
        [[-0.16, 0.42, -8.3], [0.16, 0.42, -8.3], [0.16, -0.28, -8.3], [-0.16, -0.28, -8.3]],
        [[-0.12, 0.3, -9.3], [0.12, 0.3, -9.3], [0.12, -0.2, -9.3], [-0.12, -0.2, -9.3]],
      ],
      MAT.metal,
      { capEnd: true },
    );
  }

  /* --- AoA probes on the forebody -------------------------------------- */
  if (hero) {
    for (const side of [-1, 1]) {
      surface.quad(
        [side * 0.5, -0.24, 7.2],
        [side * 0.56, -0.24, 7.15],
        [side * 0.56, -0.2, 7.0],
        [side * 0.5, -0.2, 7.05],
        [side * 0.4, 0, 0.6],
        [[0, 0], [1, 0], [1, 1], [0, 1]],
        MAT.metal,
      );
    }
  }

  return surface.build();
};

const F16_SECTIONS: FuselageSection[] = [
  { z: 7.55, width: 0.08, belly: 0.02, chine: 0.0, top: 0.06 },
  { z: 7.2, width: 0.19, belly: -0.09, chine: -0.03, top: 0.13 },
  { z: 6.7, width: 0.3, belly: -0.2, chine: -0.03, top: 0.26 },
  { z: 6.05, width: 0.37, belly: -0.28, chine: 0.0, top: 0.35 },
  { z: 5.3, width: 0.41, belly: -0.32, chine: 0.02, top: 0.41 },
  { z: 4.6, width: 0.42, belly: -0.35, chine: 0.03, top: 0.45 },
  { z: 3.9, width: 0.46, belly: -0.39, chine: 0.04, top: 0.49 },
  { z: 3.2, width: 0.5, belly: -0.42, chine: 0.05, top: 0.53 },
  { z: 2.4, width: 0.55, belly: -0.46, chine: 0.06, top: 0.57 },
  { z: 1.6, width: 0.58, belly: -0.49, chine: 0.06, top: 0.6 },
  { z: 0.7, width: 0.59, belly: -0.5, chine: 0.05, top: 0.61 },
  { z: -0.4, width: 0.59, belly: -0.49, chine: 0.03, top: 0.6 },
  { z: -1.6, width: 0.57, belly: -0.46, chine: 0.01, top: 0.58 },
  { z: -2.8, width: 0.55, belly: -0.42, chine: 0.0, top: 0.55 },
  { z: -4.0, width: 0.52, belly: -0.37, chine: 0.0, top: 0.51 },
  { z: -5.2, width: 0.49, belly: -0.31, chine: 0.0, top: 0.47 },
  { z: -6.2, width: 0.46, belly: -0.27, chine: 0.0, top: 0.43 },
  { z: -6.9, width: 0.43, belly: -0.24, chine: 0.0, top: 0.4 },
];

/**
 * Rounded superellipse section used by the conventionally finished fighters.
 * The F-16 passes the default exponents for its round fuselage; the F-15 passes
 * squarer ones, because the Eagle's fuselage is a broad box with flat sides.
 */
const ovalRing = (
  section: FuselageSection,
  points: number,
  powerX = 0.8,
  powerY = 0.72,
): V3[] => {
  const mid = (section.top + section.belly) / 2;
  const half = (section.top - section.belly) / 2;
  const ring: V3[] = [];
  for (let index = 0; index < points; index += 1) {
    const angle = (index / points) * Math.PI * 2;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    ring.push([
      Math.sign(cos) * Math.pow(Math.abs(cos), powerX) * section.width,
      mid + Math.sign(sin) * Math.pow(Math.abs(sin), powerY) * half,
      section.z,
    ]);
  }
  return ring;
};

/** Rounded-rectangle ring for the ventral intake and the exhaust nozzle. */
const ductRing = (
  z: number,
  halfWidth: number,
  top: number,
  bottom: number,
  points: number,
  power = 0.62,
): V3[] => {
  const mid = (top + bottom) / 2;
  const half = (top - bottom) / 2;
  const ring: V3[] = [];
  for (let index = 0; index < points; index += 1) {
    const angle = (index / points) * Math.PI * 2;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    ring.push([
      Math.sign(cos) * Math.pow(Math.abs(cos), power) * halfWidth,
      mid + Math.sign(sin) * Math.pow(Math.abs(sin), power) * half,
      z,
    ]);
  }
  return ring;
};

/**
 * Half-oval scoop section: an open shell from one belly shoulder down under the
 * aircraft and back up to the other, used for the F-16's chin intake.
 */
const scoopRing = (z: number, halfWidth: number, belly: number, depth: number): V3[] => {
  const steps = 8;
  const ring: V3[] = [];
  for (let index = 0; index <= steps; index += 1) {
    const angle = (index / steps) * Math.PI;
    ring.push([
      Math.cos(angle) * halfWidth,
      belly - Math.sin(angle) * depth,
      z,
    ]);
  }
  return ring;
};

/** Open bubble arc: the closing chord along the canopy sill is left implicit. */
const bubbleRing = (z: number, width: number, base: number, top: number): V3[] => {
  const steps = 7;
  const ring: V3[] = [];
  for (let index = 0; index <= steps; index += 1) {
    const angle = (index / steps) * Math.PI;
    ring.push([
      Math.cos(angle) * width,
      base + Math.sin(angle) * Math.max(0.001, top - base),
      z,
    ]);
  }
  return ring;
};

/**
 * F-16C Fighting Falcon. Slender pointed forebody with a single ventral intake,
 * bubble canopy, cropped-delta wing, swept stabilators and one swept vertical
 * tail — the classic Viper silhouette.
 */
const buildF16 = (detail: 0 | 1 | 2): BufferGeometry => {
  const surface = new Surface(6);
  const hero = detail === 0;
  const mid = detail === 1;
  const stride = hero ? 1 : mid ? 3 : 5;
  const radial = hero ? 14 : mid ? 10 : 8;
  const sectionAt = (z: number): FuselageSection =>
    F16_SECTIONS.reduce((best, item) =>
      Math.abs(item.z - z) < Math.abs(best.z - z) ? item : best,
    );

  /* --- fuselage ------------------------------------------------------- */
  const sections = lerpSections(F16_SECTIONS, stride);
  surface.loft(sections.map((section) => ovalRing(section, radial)), MAT.body, {
    capStart: true,
    vScale: 0.2,
  });

  if (hero) {
    // Radome separation, longitudinal panel breaks on spine and belly.
    const nose = sectionAt(6.25);
    surface.decal([0, (nose.top + nose.belly) / 2 + (nose.top - nose.belly) * 0.36, 6.25], 0.62, 0.03, [0, 1, 0], MAT.panel);
    for (const z of [3.05, 0.35, -2.5]) {
      const section = sectionAt(z);
      surface.decal([0, section.top - 0.004, z], section.width * 1.5, 0.03, [0, 1, 0], MAT.panel);
      surface.decal([0, section.belly + 0.004, z - 0.3], section.width * 1.4, 0.04, [0, -1, 0], MAT.panel);
    }
    // Refuelling receptacle door on the spine, behind the canopy fairing.
    surface.decal([0, 0.6, 1.3], 0.26, 0.34, [0, 1, 0], MAT.panel);
    // Formation light strips along the spine.
    for (const side of [-1, 1]) {
      surface.decal([side * 0.3, sectionAt(0.6).top - 0.002, 0.7], 0.05, 0.5, [0, 1, 0], MAT.accent);
    }
  }

  /* --- cropped-delta wing --------------------------------------------- */
  const wingStations = (): PanelStation[] => {
    const all: PanelStation[] = [
      { span: 0.55, lift: 0.11, le: 2.15, te: -3.15, thickness: 0.24 },
      { span: 1.5, lift: 0.1, le: 1.35, te: -3.24, thickness: 0.19 },
      { span: 2.7, lift: 0.08, le: 0.3, te: -3.32, thickness: 0.14 },
      { span: 3.9, lift: 0.05, le: -0.75, te: -3.4, thickness: 0.1 },
      { span: 4.82, lift: 0.02, le: -1.85, te: -3.47, thickness: 0.06 },
      // Rounded wingtip fairing, the mounting shoulder the tip rail sits on.
      { span: 5.06, lift: 0.02, le: -2.05, te: -3.42, thickness: 0.045 },
      { span: 5.14, lift: 0.02, le: -2.28, te: -3.2, thickness: 0.02 },
    ];
    return hero
      ? all
      : mid
        ? [all[0], all[2], all[4], all[6]]
        : [all[0], all[4], all[6]];
  };
  for (const side of [-1, 1]) {
    const stations = wingStations();
    addPanel(
      surface,
      stations,
      MAT.body,
      side === 1 ? (point) => point : (point) => [-point[0], point[1], point[2]],
    );
  }
  /* --- stabilators ----------------------------------------------------- */
  for (const side of [-1, 1]) {
    const all: PanelStation[] = [
      { span: 0.45, lift: 0.02, le: -4.9, te: -7.0, thickness: 0.14 },
      { span: 1.6, lift: 0.0, le: -5.55, te: -7.15, thickness: 0.11 },
      { span: 2.75, lift: -0.04, le: -6.4, te: -7.25, thickness: 0.05 },
    ];
    const kept = hero ? all : [all[0], all[2]];
    addPanel(
      surface,
      kept.map((station) => ({ ...station, span: station.span * side })),
      MAT.panel,
      (point) => point,
    );
  }

  /* --- single vertical tail -------------------------------------------- */
  {
    const stations: PanelStation[] = [
      { span: 0, lift: 0, le: -4.35, te: -7.2, thickness: 0.24 },
      { span: 1.7, lift: 0, le: -5.25, te: -7.3, thickness: 0.15 },
      { span: 3.3, lift: 0, le: -6.3, te: -7.35, thickness: 0.06 },
    ];
    const kept = hero ? stations : [stations[0], stations[2]];
    // Authored spanwise along local X, then stood upright: lateral thickness
    // becomes X, height becomes Y, seated on the aft spine.
    addPanel(surface, kept, MAT.body, (point) => [point[1], 0.52 + point[0], point[2]]);
    if (hero) {
      // Rudder hinge line and a fin-cap panel break.
      surface.quad(
        [-0.03, 3.1, -6.75],
        [0.03, 3.1, -6.75],
        [0.03, 3.1, -7.32],
        [-0.03, 3.1, -7.32],
        [0, 1, 0],
        [[0, 0], [1, 0], [1, 1], [0, 1]],
        MAT.panel,
      );
    }
  }

  /* --- ventral strakes -------------------------------------------------- */
  for (const side of [-1, 1]) {
    const stations: PanelStation[] = [
      { span: 0, lift: 0, le: -6.15, te: -7.3, thickness: 0.2 },
      { span: 0.42, lift: 0.02, le: -6.6, te: -7.35, thickness: 0.1 },
    ];
    const kept = hero || mid ? stations : [stations[0], stations[1]];
    addPanel(surface, kept, MAT.panel, (point) => [
      side * (0.4 + point[1]),
      -0.28 - point[0],
      point[2],
    ]);
  }

  /* --- bubble canopy ---------------------------------------------------- */
  const canopyStations: Array<{ z: number; width: number; base: number; top: number }> = hero
    ? [
        { z: 5.45, width: 0.09, base: 0.49, top: 0.56 },
        { z: 5.15, width: 0.19, base: 0.5, top: 0.76 },
        { z: 4.75, width: 0.34, base: 0.52, top: 1.02 },
        { z: 4.25, width: 0.45, base: 0.54, top: 1.17 },
        { z: 3.7, width: 0.49, base: 0.56, top: 1.23 },
        { z: 3.15, width: 0.47, base: 0.58, top: 1.15 },
        { z: 2.65, width: 0.38, base: 0.58, top: 0.98 },
        { z: 2.3, width: 0.24, base: 0.58, top: 0.81 },
      ]
    : [
        { z: 5.45, width: 0.09, base: 0.49, top: 0.56 },
        { z: 4.75, width: 0.34, base: 0.52, top: 1.02 },
        { z: 3.7, width: 0.49, base: 0.56, top: 1.23 },
        { z: 2.3, width: 0.24, base: 0.58, top: 0.81 },
      ];
  surface.loft(
    canopyStations.map((station) => bubbleRing(station.z, station.width, station.base, station.top)),
    MAT.glass,
    { vScale: 0.9 },
  );
  // Canopy fairing: the spine blends from the rear of the bubble to the spine.
  surface.loft(
    [
      bubbleRing(2.3, 0.24, 0.58, 0.81),
      bubbleRing(1.7, 0.17, 0.58, 0.7),
      bubbleRing(1.0, 0.11, 0.58, 0.63),
      bubbleRing(0.4, 0.06, 0.58, 0.6),
    ],
    MAT.body,
    { vScale: 0.5 },
  );
  if (hero) {
    // Windscreen bow across the front of the bubble.
    surface.quad(
      [-0.22, 0.55, 5.02],
      [0.22, 0.55, 5.02],
      [0.17, 0.77, 4.82],
      [-0.17, 0.77, 4.82],
      [0, 0.5, 1],
      [[0, 0], [1, 0], [1, 1], [0, 1]],
      MAT.panel,
    );
  }

  /* --- single ventral intake -------------------------------------------- */
  {
    // A scoop shell that grows out of the belly, bulges at the lip and fades
    // back into the fuselage over the wing root.
    const rings = hero
      ? [
          scoopRing(4.05, 0.24, -0.36, 0.14),
          scoopRing(3.72, 0.38, -0.4, 0.5),
          scoopRing(3.5, 0.43, -0.42, 0.64),
          scoopRing(3.1, 0.45, -0.44, 0.66),
          scoopRing(2.3, 0.46, -0.46, 0.58),
          scoopRing(1.4, 0.44, -0.48, 0.44),
          scoopRing(0.5, 0.4, -0.5, 0.28),
          scoopRing(-0.3, 0.34, -0.5, 0.12),
        ]
      : [
          scoopRing(4.05, 0.24, -0.36, 0.14),
          scoopRing(3.5, 0.43, -0.42, 0.64),
          scoopRing(2.3, 0.46, -0.46, 0.58),
          scoopRing(0.5, 0.4, -0.5, 0.28),
          scoopRing(-0.3, 0.34, -0.5, 0.12),
        ];
    surface.loft(rings, MAT.body, { vScale: 0.5 });
    // Dark inlet throat, recessed behind the lip and capped at the mouth.
    surface.loft(
      [scoopRing(3.46, 0.39, -0.43, 0.57), scoopRing(3.1, 0.36, -0.45, 0.5)],
      MAT.cavity,
      { capStart: true },
    );
  }

  /* --- single engine nozzle --------------------------------------------- */
  {
    const points = hero ? 14 : 10;
    const rings = hero
      ? [
          ductRing(-6.85, 0.44, 0.47, -0.41, points, 1),
          ductRing(-7.25, 0.47, 0.5, -0.44, points, 1),
          ductRing(-7.55, 0.45, 0.48, -0.42, points, 1),
        ]
      : [
          ductRing(-6.85, 0.44, 0.47, -0.41, points, 1),
          ductRing(-7.55, 0.45, 0.48, -0.42, points, 1),
        ];
    surface.loft(rings, MAT.metal, { vScale: 0.6 });
    // Dark exhaust interior recessed into the nozzle exit.
    surface.loft(
      [
        ductRing(-7.55, 0.36, 0.39, -0.35, points, 1),
        ductRing(-7.45, 0.27, 0.3, -0.26, points, 1),
      ],
      MAT.cavity,
      { capStart: true, capEnd: true },
    );
    if (hero) {
      // Exhaust petal divisions around the nozzle shroud.
      for (let index = 0; index < 14; index += 1) {
        const angle = ((index + 0.5) / 14) * Math.PI * 2;
        const x = Math.cos(angle);
        const y = Math.sin(angle);
        const outer = (radiusX: number, radiusY: number, z: number): V3 => [
          x * radiusX,
          0.03 + y * radiusY,
          z,
        ];
        surface.quad(
          outer(0.435, 0.435, -6.9),
          outer(0.465, 0.465, -6.9),
          outer(0.465, 0.465, -7.55),
          outer(0.435, 0.435, -7.55),
          norm([x, y, 0]),
          [[0, 0], [1, 0], [1, 1], [0, 1]],
          MAT.panel,
        );
      }
    }
  }

  /* --- pitot probe and AoA vanes ---------------------------------------- */
  if (hero) {
    const nose = sectionAt(7.35);
    surface.loft(
      [
        [
          [0, -0.05, nose.z],
          [0.012, -0.05, nose.z],
          [0.012, -0.038, nose.z],
          [0, -0.038, nose.z],
        ],
        [
          [0, -0.05, nose.z + 0.6],
          [0.004, -0.05, nose.z + 0.6],
          [0.004, -0.044, nose.z + 0.6],
          [0, -0.044, nose.z + 0.6],
        ],
      ],
      MAT.metal,
    );
    for (const side of [-1, 1]) {
      surface.quad(
        [side * 0.26, -0.12, 6.35],
        [side * 0.31, -0.12, 6.31],
        [side * 0.31, -0.1, 6.16],
        [side * 0.26, -0.1, 6.2],
        [side * 0.4, 0, 0.6],
        [[0, 0], [1, 0], [1, 1], [0, 1]],
        MAT.metal,
      );
    }
  }

  return surface.build();
};

const F15_SECTIONS: FuselageSection[] = [
  { z: 10.3, width: 0.05, belly: 0.14, chine: 0.2, top: 0.3 },
  { z: 9.8, width: 0.2, belly: 0.05, chine: 0.14, top: 0.32 },
  { z: 9.1, width: 0.4, belly: -0.08, chine: 0.08, top: 0.4 },
  { z: 8.3, width: 0.55, belly: -0.2, chine: 0.05, top: 0.5 },
  { z: 7.4, width: 0.68, belly: -0.3, chine: 0.02, top: 0.6 },
  { z: 6.4, width: 0.78, belly: -0.38, chine: 0.0, top: 0.68 },
  { z: 5.3, width: 0.9, belly: -0.45, chine: 0.0, top: 0.74 },
  { z: 4.2, width: 1.02, belly: -0.5, chine: 0.0, top: 0.78 },
  { z: 3.0, width: 1.1, belly: -0.55, chine: 0.0, top: 0.8 },
  { z: 1.6, width: 1.14, belly: -0.56, chine: 0.0, top: 0.8 },
  { z: 0.2, width: 1.14, belly: -0.56, chine: 0.0, top: 0.78 },
  { z: -1.4, width: 1.1, belly: -0.54, chine: 0.0, top: 0.75 },
  { z: -2.8, width: 1.04, belly: -0.5, chine: 0.0, top: 0.72 },
  { z: -4.2, width: 1.0, belly: -0.46, chine: 0.0, top: 0.7 },
  { z: -5.4, width: 1.08, belly: -0.42, chine: 0.0, top: 0.7 },
  { z: -6.4, width: 1.18, belly: -0.4, chine: 0.0, top: 0.72 },
  { z: -7.3, width: 1.2, belly: -0.38, chine: 0.0, top: 0.72 },
  { z: -8.0, width: 1.1, belly: -0.34, chine: 0.0, top: 0.68 },
];

/**
 * F-15C Eagle. Long pointed nose ahead of a single-seat canopy, big rectangular
 * shoulder intake trunks, large swept wing, wide twin-engine rear fuselage with
 * two exhausts, all-moving stabilators on boom mounts, and the two tall, almost
 * upright tails the Eagle is recognised by.
 */
const buildF15 = (detail: 0 | 1 | 2): BufferGeometry => {
  const surface = new Surface(6);
  const hero = detail === 0;
  const mid = detail === 1;
  const stride = hero ? 1 : mid ? 3 : 5;
  const radial = hero ? 16 : mid ? 12 : 10;
  const sectionAt = (z: number): FuselageSection =>
    F15_SECTIONS.reduce((best, item) =>
      Math.abs(item.z - z) < Math.abs(best.z - z) ? item : best,
    );
  // Squarer exponents than the Viper: flat sides, flat belly, flat spine.
  const boxy = (section: FuselageSection, points: number): V3[] =>
    ovalRing(section, points, 0.62, 0.6);

  /* --- fuselage ------------------------------------------------------- */
  const sections = lerpSections(F15_SECTIONS, stride);
  surface.loft(sections.map((section) => boxy(section, radial)), MAT.body, {
    capStart: true,
    vScale: 0.2,
  });

  if (hero) {
    // Radome separation ring and longitudinal panel breaks along spine and belly.
    const nose = sectionAt(8.9);
    surface.decal([0, nose.top - 0.004, 8.9], nose.width * 1.6, 0.035, [0, 1, 0], MAT.panel);
    for (const z of [5.0, 2.0, -1.0, -4.6]) {
      const section = sectionAt(z);
      surface.decal([0, section.top - 0.004, z], section.width * 1.7, 0.02, [0, 1, 0], MAT.panel);
      surface.decal([0, section.belly + 0.004, z - 0.3], section.width * 1.5, 0.03, [0, -1, 0], MAT.panel);
    }
    // Speed brake on the spine between the tails, and the refuelling receptacle.
    surface.decal([0, 0.73, -2.6], 0.66, 1.5, [0, 1, 0], MAT.panel);
    surface.decal([-0.34, 0.75, 3.1], 0.3, 0.44, [0, 1, 0], MAT.panel);
    // Gun bay fairing at the starboard wing root, with the muzzle port.
    surface.decal([0.98, 0.06, 2.1], 0.34, 1.1, [0, 1, 0], MAT.panel);
    surface.decal([1.02, 0.12, 2.72], 0.12, 0.2, [0.3, 1, 0], MAT.cavity);
    // Formation light strips along the intake shoulders.
    for (const side of [-1, 1]) {
      surface.decal([side * 1.02, 0.5, 3.4], 0.05, 0.44, [0, 1, 0], MAT.accent);
    }
  }

  /* --- large swept wing ------------------------------------------------ */
  const wingStations = (): PanelStation[] => {
    const all: PanelStation[] = [
      { span: 0.62, lift: 0.02, le: 3.0, te: -3.4, thickness: 0.5 },
      { span: 2.0, lift: 0.0, le: 1.5, te: -3.6, thickness: 0.32 },
      { span: 3.6, lift: -0.02, le: -0.2, te: -3.9, thickness: 0.2 },
      { span: 5.2, lift: -0.05, le: -1.9, te: -4.2, thickness: 0.11 },
      { span: 6.3, lift: -0.08, le: -3.2, te: -4.4, thickness: 0.055 },
      { span: 6.52, lift: -0.08, le: -3.42, te: -4.34, thickness: 0.02 },
    ];
    return hero ? all : mid ? [all[0], all[2], all[4], all[5]] : [all[0], all[4], all[5]];
  };
  for (const side of [-1, 1]) {
    const stations = wingStations();
    addPanel(
      surface,
      stations,
      MAT.body,
      side === 1 ? (point) => point : (point) => [-point[0], point[1], point[2]],
    );
  }

  /* --- all-moving stabilators on the boom mounts ----------------------- */
  for (const side of [-1, 1]) {
    const all: PanelStation[] = [
      { span: 0.5, lift: -0.04, le: -5.7, te: -8.9, thickness: 0.18 },
      { span: 2.2, lift: -0.05, le: -6.5, te: -9.0, thickness: 0.12 },
      { span: 4.2, lift: -0.06, le: -7.7, te: -9.0, thickness: 0.06 },
    ];
    const kept = hero ? all : [all[0], all[2]];
    addPanel(
      surface,
      kept.map((station) => ({ ...station, span: station.span * side })),
      MAT.panel,
      (point) => point,
    );
  }

  /* --- twin vertical tails --------------------------------------------- */
  {
    // The two tall, nearly upright fins carry the Eagle's silhouette, so every
    // LOD keeps them.
    const cant = (12 * Math.PI) / 180;
    for (const side of [-1, 1]) {
      const stations: PanelStation[] = [
        { span: 0, lift: 0, le: -4.0, te: -8.55, thickness: 0.26 },
        { span: 1.7, lift: 0, le: -4.9, te: -8.65, thickness: 0.16 },
        { span: 3.3, lift: 0, le: -6.4, te: -8.5, thickness: 0.06 },
      ];
      const kept = hero ? stations : [stations[0], stations[2]];
      addPanel(surface, kept, MAT.body, (point) => {
        const height = point[0];
        const thickness = point[1];
        const lateral = thickness * Math.cos(cant) + height * Math.sin(cant);
        const vertical = thickness * Math.sin(cant) + height * Math.cos(cant);
        return [side * (0.92 + lateral), 0.64 + vertical, point[2]];
      });
    }
  }

  /* --- single-seat canopy ---------------------------------------------- */
  const canopyStations: Array<{ z: number; width: number; base: number; top: number }> = hero
    ? [
        { z: 6.85, width: 0.12, base: 0.68, top: 0.8 },
        { z: 6.5, width: 0.28, base: 0.7, top: 1.16 },
        { z: 6.05, width: 0.42, base: 0.72, top: 1.44 },
        { z: 5.5, width: 0.49, base: 0.74, top: 1.58 },
        { z: 4.9, width: 0.5, base: 0.75, top: 1.6 },
        { z: 4.3, width: 0.44, base: 0.76, top: 1.48 },
        { z: 3.8, width: 0.3, base: 0.76, top: 1.2 },
      ]
    : [
        { z: 6.85, width: 0.12, base: 0.68, top: 0.8 },
        { z: 6.05, width: 0.42, base: 0.72, top: 1.44 },
        { z: 4.9, width: 0.5, base: 0.75, top: 1.6 },
        { z: 3.8, width: 0.3, base: 0.76, top: 1.2 },
      ];
  surface.loft(
    canopyStations.map((station) =>
      bubbleRing(station.z, station.width, station.base, station.top),
    ),
    MAT.glass,
    { vScale: 0.9 },
  );
  // Dorsal fairing: the spine blends out of the rear of the canopy.
  surface.loft(
    [
      bubbleRing(3.8, 0.3, 0.76, 1.2),
      bubbleRing(3.2, 0.22, 0.75, 0.98),
      bubbleRing(2.4, 0.14, 0.74, 0.86),
      bubbleRing(1.4, 0.07, 0.73, 0.8),
    ],
    MAT.body,
    { vScale: 0.5 },
  );
  if (hero) {
    // Canopy sill rails and the windscreen bow.
    for (const side of [-1, 1]) {
      surface.quad(
        [side * 0.5, 0.77, 6.6],
        [side * 0.5, 0.78, 3.95],
        [side * 0.54, 0.84, 3.95],
        [side * 0.54, 0.83, 6.6],
        [side, 0.2, 0],
        [[0, 0], [0, 1], [1, 1], [1, 0]],
        MAT.panel,
      );
    }
    surface.quad(
      [-0.24, 0.72, 6.62],
      [0.24, 0.72, 6.62],
      [0.18, 1.1, 6.36],
      [-0.18, 1.1, 6.36],
      [0, 0.6, 1],
      [[0, 0], [1, 0], [1, 1], [0, 1]],
      MAT.panel,
    );
  }

  /* --- shoulder intake trunks ------------------------------------------ */
  {
    const ring = (
      side: number,
      z: number,
      inner: number,
      outer: number,
      top: number,
      bottom: number,
    ): V3[] => [
      [side * inner, top, z],
      [side * outer, top, z - 0.1],
      [side * outer, bottom, z - 0.1],
      [side * inner, bottom, z],
    ];
    for (const side of [-1, 1] as const) {
      const rings = hero
        ? [
            ring(side, 5.9, 0.7, 1.1, 0.62, -0.4),
            ring(side, 5.2, 0.72, 1.34, 0.7, -0.47),
            ring(side, 3.4, 0.78, 1.4, 0.7, -0.5),
            ring(side, 1.4, 0.86, 1.3, 0.6, -0.48),
            ring(side, -0.2, 0.94, 1.12, 0.44, -0.43),
          ]
        : mid
          ? [
              ring(side, 5.9, 0.7, 1.1, 0.62, -0.4),
              ring(side, 5.2, 0.72, 1.34, 0.7, -0.47),
              ring(side, 2.4, 0.82, 1.36, 0.66, -0.49),
              ring(side, -0.2, 0.94, 1.12, 0.44, -0.43),
            ]
          : [
              ring(side, 5.9, 0.7, 1.1, 0.62, -0.4),
              ring(side, 1.4, 0.86, 1.3, 0.6, -0.48),
            ];
      surface.loft(rings, MAT.body, { capEnd: true, vScale: 0.5 });
      // Dark intake throat, recessed just behind the lip.
      surface.quad(
        [side * 0.71, 0.61, 5.87],
        [side * 1.09, 0.61, 5.87],
        [side * 1.09, -0.39, 5.87],
        [side * 0.71, -0.39, 5.87],
        [0, 0, 1],
        [[0, 0], [1, 0], [1, 1], [0, 1]],
        MAT.cavity,
      );
      if (hero) {
        // Splitter-plate slot between the trunk and the fuselage side.
        surface.decal([side * 0.7, 0.1, 2.6], 0.04, 2.6, [side, 0, 0], MAT.panel);
      }
    }
  }

  /* --- twin engine exhausts -------------------------------------------- */
  for (const side of [-1, 1] as const) {
    const centreX = side * 0.6;
    const centreY = 0.06;
    const points = hero ? 16 : 10;
    const ring = (z: number, radius: number): V3[] => {
      const ringPoints: V3[] = [];
      for (let index = 0; index < points; index += 1) {
        const angle = (index / points) * Math.PI * 2;
        ringPoints.push([
          centreX + Math.cos(angle) * radius,
          centreY + Math.sin(angle) * radius,
          z,
        ]);
      }
      return ringPoints;
    };
    const rings = hero
      ? [ring(-7.85, 0.44), ring(-8.3, 0.5), ring(-8.75, 0.5), ring(-9.0, 0.46)]
      : [ring(-7.85, 0.44), ring(-9.0, 0.46)];
    surface.loft(rings, MAT.metal, { vScale: 0.6 });
    // Receding exhaust interior, darker than the nozzle shroud.
    surface.loft([ring(-9.0, 0.4), ring(-8.5, 0.24)], MAT.cavity, {
      capStart: true,
      capEnd: true,
    });
    if (hero) {
      // Exhaust petal divisions around each nozzle.
      for (let index = 0; index < 16; index += 1) {
        const angle = ((index + 0.5) / 16) * Math.PI * 2;
        const x = Math.cos(angle);
        const y = Math.sin(angle);
        surface.quad(
          [centreX + x * 0.445, centreY + y * 0.445, -7.9],
          [centreX + x * 0.475, centreY + y * 0.475, -7.9],
          [centreX + x * 0.475, centreY + y * 0.475, -8.98],
          [centreX + x * 0.445, centreY + y * 0.445, -8.98],
          norm([x, y, 0]),
          [[0, 0], [1, 0], [1, 1], [0, 1]],
          MAT.panel,
        );
      }
    }
  }

  /* --- pitot probe and AoA vanes ---------------------------------------- */
  if (hero) {
    surface.loft(
      [
        [[0, 0.2, 10.3], [0.014, 0.2, 10.3], [0.014, 0.214, 10.3], [0, 0.214, 10.3]],
        [[0, 0.205, 10.85], [0.005, 0.205, 10.85], [0.005, 0.21, 10.85], [0, 0.21, 10.85]],
      ],
      MAT.metal,
    );
    for (const side of [-1, 1]) {
      surface.quad(
        [side * 0.4, -0.02, 8.55],
        [side * 0.45, -0.02, 8.5],
        [side * 0.45, 0.0, 8.36],
        [side * 0.4, 0.0, 8.4],
        [side * 0.4, 0, 0.6],
        [[0, 0], [1, 0], [1, 1], [0, 1]],
        MAT.metal,
      );
    }
  }

  return surface.build();
};

const SU35_SECTIONS: FuselageSection[] = [
  { z: 10.6, width: 0.05, belly: 0.0, chine: 0.03, top: 0.09 },
  { z: 10.1, width: 0.2, belly: -0.06, chine: 0.0, top: 0.16 },
  { z: 9.5, width: 0.36, belly: -0.14, chine: 0.0, top: 0.26 },
  { z: 8.8, width: 0.5, belly: -0.24, chine: -0.02, top: 0.38 },
  { z: 8.0, width: 0.64, belly: -0.32, chine: -0.02, top: 0.48 },
  { z: 7.1, width: 0.78, belly: -0.4, chine: 0.0, top: 0.56 },
  { z: 6.2, width: 0.9, belly: -0.47, chine: 0.02, top: 0.62 },
  { z: 5.2, width: 1.04, belly: -0.53, chine: 0.04, top: 0.67 },
  { z: 4.0, width: 1.14, belly: -0.58, chine: 0.05, top: 0.71 },
  { z: 2.6, width: 1.22, belly: -0.6, chine: 0.05, top: 0.73 },
  { z: 1.2, width: 1.26, belly: -0.61, chine: 0.04, top: 0.72 },
  { z: -0.4, width: 1.24, belly: -0.59, chine: 0.03, top: 0.7 },
  { z: -2.0, width: 1.2, belly: -0.55, chine: 0.02, top: 0.68 },
  { z: -3.6, width: 1.14, belly: -0.51, chine: 0.0, top: 0.66 },
  { z: -5.2, width: 1.16, belly: -0.47, chine: 0.0, top: 0.66 },
  { z: -6.8, width: 1.22, belly: -0.44, chine: 0.0, top: 0.67 },
  { z: -8.2, width: 1.24, belly: -0.4, chine: 0.0, top: 0.66 },
  { z: -9.4, width: 1.16, belly: -0.36, chine: 0.0, top: 0.62 },
  { z: -10.0, width: 1.02, belly: -0.32, chine: 0.0, top: 0.56 },
];

/**
 * Su-35S Flanker-E. Long pointed nose with the offset IRST ball, single-seat
 * canopy well forward, big leading-edge root extensions blending a broad swept
 * wing into the fuselage, boxy side intake tunnels under the wing roots, twin
 * widely separated engine nacelles with two round nozzles, a tail boom between
 * them, large all-moving stabilators and the two canted Flanker tails.
 */
const buildSu35 = (detail: 0 | 1 | 2): BufferGeometry => {
  const surface = new Surface(6);
  const hero = detail === 0;
  const mid = detail === 1;
  const stride = hero ? 1 : mid ? 3 : 5;
  const radial = hero ? 20 : mid ? 14 : 10;
  const sectionAt = (z: number): FuselageSection =>
    SU35_SECTIONS.reduce((best, item) =>
      Math.abs(item.z - z) < Math.abs(best.z - z) ? item : best,
    );
  // The Flanker centre body is rounder and more blended than the Eagle's box,
  // with a broad, slightly flattened belly between the intake tunnels.
  const rounded = (section: FuselageSection, points: number): V3[] =>
    ovalRing(section, points, 0.74, 0.66);

  /* --- fuselage ------------------------------------------------------- */
  const sections = lerpSections(SU35_SECTIONS, stride);
  surface.loft(sections.map((section) => rounded(section, radial)), MAT.body, {
    capStart: true,
    vScale: 0.2,
  });

  if (hero) {
    // Radome joint ring, then the spine and belly seams along the airframe.
    const nose = sectionAt(9.6);
    surface.decal([0, nose.top - 0.004, 9.6], nose.width * 1.5, 0.04, [0, 1, 0], MAT.panel);
    for (const z of [6.6, 3.6, 0.6, -3.0, -6.2]) {
      const section = sectionAt(z);
      surface.decal([0, section.top - 0.004, z], section.width * 1.5, 0.025, [0, 1, 0], MAT.panel);
      surface.decal([0, section.belly + 0.004, z - 0.4], section.width * 1.3, 0.035, [0, -1, 0], MAT.panel);
    }
    // Dorsal speed brake between the canopy fairing and the fins.
    surface.decal([0, 0.7, -1.9], 0.9, 2.2, [0, 1, 0], MAT.panel);
    // Gun bay fairing at the starboard wing root with its muzzle port.
    surface.decal([1.02, 0.1, 1.5], 0.3, 1.2, [0, 1, 0], MAT.panel);
    // Flush refuelling probe along the port forward fuselage.
    surface.loft(
      [
        [[-0.44, 0.32, 8.1], [-0.4, 0.32, 8.1], [-0.4, 0.38, 8.1], [-0.44, 0.38, 8.1]],
        [[-0.52, 0.34, 9.1], [-0.48, 0.34, 9.1], [-0.48, 0.4, 9.1], [-0.52, 0.4, 9.1]],
        [[-0.53, 0.35, 9.45], [-0.5, 0.35, 9.45], [-0.5, 0.39, 9.45], [-0.53, 0.39, 9.45]],
      ],
      MAT.metal,
    );
    // IRST ball ahead of the windscreen, offset to starboard as on the Flanker.
    const ball = (z: number, radius: number): V3[] => {
      const ring: V3[] = [];
      for (let index = 0; index < 10; index += 1) {
        const angle = (index / 10) * Math.PI * 2;
        ring.push([0.2 + Math.cos(angle) * radius, 0.42 + Math.sin(angle) * radius, z]);
      }
      return ring;
    };
    surface.loft(
      [ball(8.62, 0.05), ball(8.46, 0.14), ball(8.28, 0.13), ball(8.14, 0.05)],
      MAT.glass,
      { capStart: true, capEnd: true },
    );
    // Formation light strips on the intake shoulders.
    for (const side of [-1, 1]) {
      surface.decal([side * 1.02, 0.31, 3.4], 0.05, 0.44, [0, 1, 0], MAT.accent);
    }
  }

  /* --- broad blended wing with leading-edge root extensions ------------ */
  const wingStations = (): PanelStation[] => {
    const all: PanelStation[] = [
      { span: 0.4, lift: 0.0, le: 6.4, te: -1.4, thickness: 0.72 },
      { span: 1.2, lift: 0.02, le: 5.0, te: -2.6, thickness: 0.52 },
      { span: 2.0, lift: 0.03, le: 3.4, te: -3.3, thickness: 0.4 },
      { span: 4.2, lift: 0.02, le: 1.4, te: -3.9, thickness: 0.2 },
      { span: 5.7, lift: 0.0, le: 0.0, te: -4.2, thickness: 0.12 },
      { span: 6.9, lift: -0.03, le: -1.3, te: -4.4, thickness: 0.07 },
      { span: 7.55, lift: -0.05, le: -2.0, te: -4.45, thickness: 0.03 },
    ];
    return hero ? all : mid ? [all[0], all[2], all[4], all[6]] : [all[0], all[4], all[6]];
  };
  for (const side of [-1, 1]) {
    const stations = wingStations();
    addPanel(
      surface,
      stations,
      MAT.body,
      side === 1 ? (point) => point : (point) => [-point[0], point[1], point[2]],
    );
  }

  /* --- small forward strakes on the intake shoulders ------------------- */
  for (const side of [-1, 1]) {
    const stations: PanelStation[] = [
      { span: 0.95, lift: 0.16, le: 6.0, te: 5.3, thickness: 0.12 },
      { span: 1.45, lift: 0.18, le: 5.6, te: 4.9, thickness: 0.06 },
    ];
    addPanel(
      surface,
      stations,
      MAT.panel,
      side === 1 ? (point) => point : (point) => [-point[0], point[1], point[2]],
    );
  }

  /* --- large all-moving stabilators ------------------------------------ */
  for (const side of [-1, 1]) {
    const all: PanelStation[] = [
      { span: 0.55, lift: 0.03, le: -7.2, te: -10.3, thickness: 0.22 },
      { span: 2.1, lift: 0.0, le: -8.0, te: -10.45, thickness: 0.14 },
      { span: 3.4, lift: -0.03, le: -9.1, te: -10.4, thickness: 0.06 },
    ];
    const kept = hero ? all : [all[0], all[2]];
    addPanel(
      surface,
      kept.map((station) => ({ ...station, span: station.span * side })),
      MAT.panel,
      (point) => point,
    );
  }

  /* --- twin canted vertical tails -------------------------------------- */
  {
    // The two big canted fins, well separated on the aft fuselage, carry the
    // Flanker silhouette, so every LOD keeps them.
    const cant = (12 * Math.PI) / 180;
    for (const side of [-1, 1]) {
      const stations: PanelStation[] = [
        { span: 0, lift: 0, le: -4.6, te: -10.1, thickness: 0.26 },
        { span: 1.6, lift: 0, le: -5.5, te: -10.15, thickness: 0.16 },
        { span: 3.8, lift: 0, le: -7.6, te: -10.0, thickness: 0.07 },
      ];
      const kept = hero ? stations : [stations[0], stations[2]];
      addPanel(surface, kept, MAT.body, (point) => {
        const height = point[0];
        const thickness = point[1];
        const lateral = thickness * Math.cos(cant) + height * Math.sin(cant);
        const vertical = thickness * Math.sin(cant) + height * Math.cos(cant);
        return [side * (1.06 + lateral), 0.62 + vertical, point[2]];
      });
    }
  }

  /* --- forward canopy --------------------------------------------------- */
  const canopyStations: Array<{ z: number; width: number; base: number; top: number }> = hero
    ? [
        { z: 8.06, width: 0.08, base: 0.5, top: 0.6 },
        { z: 7.8, width: 0.24, base: 0.5, top: 0.96 },
        { z: 7.4, width: 0.4, base: 0.52, top: 1.24 },
        { z: 6.9, width: 0.48, base: 0.55, top: 1.4 },
        { z: 6.4, width: 0.46, base: 0.58, top: 1.38 },
        { z: 6.0, width: 0.33, base: 0.6, top: 1.14 },
      ]
    : [
        { z: 8.06, width: 0.08, base: 0.5, top: 0.6 },
        { z: 7.4, width: 0.4, base: 0.52, top: 1.24 },
        { z: 6.4, width: 0.46, base: 0.58, top: 1.38 },
        { z: 6.0, width: 0.33, base: 0.6, top: 1.14 },
      ];
  surface.loft(
    canopyStations.map((station) =>
      bubbleRing(station.z, station.width, station.base, station.top),
    ),
    MAT.glass,
    { vScale: 0.9 },
  );
  // Dorsal fairing blending the rear of the canopy into the spine.
  surface.loft(
    [
      bubbleRing(6.0, 0.33, 0.6, 1.14),
      bubbleRing(5.4, 0.24, 0.6, 0.96),
      bubbleRing(4.6, 0.15, 0.6, 0.84),
      bubbleRing(3.6, 0.07, 0.6, 0.77),
    ],
    MAT.body,
    { vScale: 0.5 },
  );
  if (hero) {
    // Canopy sill rails and the windscreen bow.
    for (const side of [-1, 1]) {
      surface.quad(
        [side * 0.47, 0.56, 7.9],
        [side * 0.47, 0.58, 6.1],
        [side * 0.5, 0.63, 6.1],
        [side * 0.5, 0.61, 7.9],
        [side, 0.2, 0],
        [[0, 0], [0, 1], [1, 1], [1, 0]],
        MAT.panel,
      );
    }
    surface.quad(
      [-0.21, 0.58, 7.95],
      [0.21, 0.58, 7.95],
      [0.16, 0.9, 7.76],
      [-0.16, 0.9, 7.76],
      [0, 0.5, 1],
      [[0, 0], [1, 0], [1, 1], [0, 1]],
      MAT.panel,
    );
  }

  /* --- side intake tunnels under the wing roots ------------------------ */
  {
    // Closed boxy trunk: inner face against the fuselage, chined outer lip, with
    // the dark inlet throat recessed just behind the mouth.
    const ring = (
      side: number,
      z: number,
      inner: number,
      outer: number,
      top: number,
      bottom: number,
    ): V3[] => [
      [side * inner, top, z],
      [side * (outer - 0.18), top, z - 0.06],
      [side * outer, top - (top - bottom) * 0.3, z - 0.16],
      [side * outer, bottom, z - 0.16],
      [side * inner, bottom, z - 0.05],
    ];
    for (const side of [-1, 1] as const) {
      const rings = hero
        ? [
            ring(side, 6.6, 0.72, 1.3, 0.14, -0.58),
            ring(side, 5.9, 0.74, 1.46, 0.18, -0.7),
            ring(side, 4.2, 0.78, 1.54, 0.16, -0.76),
            ring(side, 2.2, 0.84, 1.54, 0.1, -0.74),
            ring(side, 0.2, 0.9, 1.44, 0.05, -0.68),
            ring(side, -1.6, 0.96, 1.3, 0.02, -0.6),
          ]
        : mid
          ? [
              ring(side, 6.6, 0.72, 1.3, 0.14, -0.58),
              ring(side, 5.9, 0.74, 1.46, 0.18, -0.7),
              ring(side, 3.2, 0.8, 1.54, 0.14, -0.75),
              ring(side, -1.6, 0.96, 1.3, 0.02, -0.6),
            ]
          : [
              ring(side, 6.6, 0.72, 1.3, 0.14, -0.58),
              ring(side, 3.2, 0.8, 1.54, 0.14, -0.75),
              ring(side, -1.6, 0.96, 1.3, 0.02, -0.6),
            ];
      surface.loft(rings, MAT.body, { capEnd: true, vScale: 0.5 });
      // Dark inlet throat, recessed just behind the lip.
      surface.quad(
        [side * 0.74, 0.13, 6.58],
        [side * 1.28, 0.13, 6.58],
        [side * 1.28, -0.56, 6.58],
        [side * 0.74, -0.56, 6.58],
        [0, 0, 1],
        [[0, 0], [1, 0], [1, 1], [0, 1]],
        MAT.cavity,
      );
      if (hero) {
        // Splitter-plate slot between the trunk and the fuselage side.
        surface.decal([side * 0.7, -0.2, 2.6], 0.04, 2.8, [side, 0, 0], MAT.panel);
        // Leading-edge seam on the wing root, following the LERX sweep.
        surface.decal([side * 2.6, 0.16, 2.8], 0.04, 2.2, [0, 1, 0], MAT.panel, side * 0.62);
      }
    }
  }

  /* --- twin widely separated exhausts ---------------------------------- */
  for (const side of [-1, 1] as const) {
    const centreX = side * 0.82;
    const centreY = -0.02;
    const points = hero ? 16 : 10;
    const ring = (z: number, radius: number): V3[] => {
      const ringPoints: V3[] = [];
      for (let index = 0; index < points; index += 1) {
        const angle = (index / points) * Math.PI * 2;
        ringPoints.push([
          centreX + Math.cos(angle) * radius,
          centreY + Math.sin(angle) * radius,
          z,
        ]);
      }
      return ringPoints;
    };
    const rings = hero
      ? [ring(-9.5, 0.44), ring(-10.1, 0.52), ring(-10.6, 0.54), ring(-10.95, 0.5)]
      : [ring(-9.5, 0.44), ring(-10.95, 0.5)];
    surface.loft(rings, MAT.metal, { vScale: 0.6 });
    // Receding exhaust interior, darker than the nozzle shroud.
    surface.loft([ring(-10.95, 0.44), ring(-10.3, 0.24)], MAT.cavity, {
      capStart: true,
      capEnd: true,
    });
    if (hero) {
      // Exhaust petal divisions around each nozzle.
      for (let index = 0; index < 16; index += 1) {
        const angle = ((index + 0.5) / 16) * Math.PI * 2;
        const x = Math.cos(angle);
        const y = Math.sin(angle);
        surface.quad(
          [centreX + x * 0.445, centreY + y * 0.445, -9.55],
          [centreX + x * 0.475, centreY + y * 0.475, -9.55],
          [centreX + x * 0.475, centreY + y * 0.475, -10.9],
          [centreX + x * 0.445, centreY + y * 0.445, -10.9],
          norm([x, y, 0]),
          [[0, 0], [1, 0], [1, 1], [0, 1]],
          MAT.panel,
        );
      }
    }
  }

  /* --- tail boom between the nozzles ----------------------------------- */
  surface.loft(
    [
      [[-0.2, 0.32, -8.4], [0.2, 0.32, -8.4], [0.2, -0.32, -8.4], [-0.2, -0.32, -8.4]],
      [[-0.16, 0.16, -10.2], [0.16, 0.16, -10.2], [0.16, -0.24, -10.2], [-0.16, -0.24, -10.2]],
      [[-0.08, 0.02, -11.0], [0.08, 0.02, -11.0], [0.08, -0.12, -11.0], [-0.08, -0.12, -11.0]],
    ],
    MAT.body,
    { capEnd: true },
  );

  /* --- wingtip missile rails -------------------------------------------- */
  if (hero || mid) {
    for (const side of [-1, 1] as const) {
      const rail = (z: number, radius: number): V3[] => [
        [side * 7.42 - radius, -0.09 - radius, z],
        [side * 7.42 + radius, -0.09 - radius, z],
        [side * 7.42 + radius, -0.09 + radius, z],
        [side * 7.42 - radius, -0.09 + radius, z],
      ];
      const rings = hero
        ? [rail(-2.4, 0.04), rail(-2.7, 0.09), rail(-4.2, 0.09), rail(-4.5, 0.04)]
        : [rail(-2.4, 0.04), rail(-4.5, 0.04)];
      surface.loft(rings, MAT.panel, { capStart: true, capEnd: true });
    }
  }

  /* --- pitot probe and AoA vanes ---------------------------------------- */
  if (hero) {
    surface.loft(
      [
        [[0, 0.13, 10.55], [0.018, 0.13, 10.55], [0.018, 0.166, 10.55], [0, 0.166, 10.55]],
        [[0, 0.142, 11.15], [0.005, 0.142, 11.15], [0.005, 0.154, 11.15], [0, 0.154, 11.15]],
      ],
      MAT.metal,
    );
    for (const side of [-1, 1]) {
      surface.quad(
        [side * 0.34, -0.08, 9.4],
        [side * 0.39, -0.08, 9.34],
        [side * 0.39, -0.06, 9.2],
        [side * 0.34, -0.06, 9.26],
        [side * 0.4, 0, 0.6],
        [[0, 0], [1, 0], [1, 1], [0, 1]],
        MAT.metal,
      );
    }
  }

  return surface.build();
};

/* -------------------------------------------------------------------------
 * Materials
 * ---------------------------------------------------------------------- */

const mulberry = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/**
 * Panel texture: an off-white base (the material colour supplies the grey) with
 * fine panel breaks, RAM patch edges and access doors. Generated once per
 * airframe; browsers only — the Node test environment falls back to flat
 * materials, which is fine because it never renders.
 */
const J20_SECTIONS: FuselageSection[] = [
  { z: 10.2, width: 0.035, belly: 0.0, chine: 0.03, top: 0.07 },
  { z: 9.8, width: 0.13, belly: -0.03, chine: 0.0, top: 0.13 },
  { z: 9.3, width: 0.26, belly: -0.09, chine: 0.0, top: 0.21 },
  { z: 8.7, width: 0.42, belly: -0.16, chine: 0.0, top: 0.3 },
  { z: 8.1, width: 0.58, belly: -0.24, chine: 0.0, top: 0.38 },
  { z: 7.5, width: 0.74, belly: -0.32, chine: 0.0, top: 0.46 },
  { z: 6.9, width: 0.9, belly: -0.39, chine: 0.0, top: 0.53 },
  { z: 6.3, width: 1.05, belly: -0.46, chine: 0.01, top: 0.6 },
  { z: 5.6, width: 1.2, belly: -0.53, chine: 0.02, top: 0.67 },
  { z: 4.8, width: 1.34, belly: -0.59, chine: 0.03, top: 0.73 },
  { z: 4.0, width: 1.45, belly: -0.64, chine: 0.04, top: 0.78 },
  { z: 3.2, width: 1.53, belly: -0.68, chine: 0.05, top: 0.82 },
  { z: 2.4, width: 1.58, belly: -0.7, chine: 0.05, top: 0.85 },
  { z: 1.5, width: 1.6, belly: -0.71, chine: 0.05, top: 0.87 },
  { z: 0.6, width: 1.6, belly: -0.72, chine: 0.04, top: 0.88 },
  { z: -0.4, width: 1.6, belly: -0.72, chine: 0.03, top: 0.88 },
  { z: -1.4, width: 1.59, belly: -0.71, chine: 0.02, top: 0.88 },
  { z: -2.4, width: 1.58, belly: -0.7, chine: 0.01, top: 0.87 },
  { z: -3.4, width: 1.56, belly: -0.68, chine: 0.0, top: 0.86 },
  { z: -4.4, width: 1.54, belly: -0.65, chine: 0.0, top: 0.84 },
  { z: -5.4, width: 1.52, belly: -0.61, chine: 0.0, top: 0.82 },
  { z: -6.6, width: 1.5, belly: -0.56, chine: 0.0, top: 0.78 },
  { z: -7.8, width: 1.46, belly: -0.5, chine: 0.0, top: 0.73 },
  { z: -9.0, width: 1.38, belly: -0.44, chine: 0.0, top: 0.67 },
  { z: -9.8, width: 1.28, belly: -0.4, chine: 0.0, top: 0.61 },
];

/**
 * Chengdu J-20 Mighty Dragon. Long pointed radome ahead of a faceted, heavily
 * chined forebody, the canopy set well forward, large canards on the intake
 * shoulders, a broad delta wing blending into the chines, twin caret side
 * intakes with dark throats, twin engine nacelles under the rear fuselage with
 * two nozzles, small ventral strakes and the two outward-canted all-moving
 * fins that, with the canards, make the aircraft unmistakable.
 */
const buildJ20 = (detail: 0 | 1 | 2): BufferGeometry => {
  const surface = new Surface(6);
  const hero = detail === 0;
  const mid = detail === 1;
  const stride = hero ? 1 : mid ? 3 : 5;
  const sectionAt = (z: number): FuselageSection =>
    J20_SECTIONS.reduce((best, item) =>
      Math.abs(item.z - z) < Math.abs(best.z - z) ? item : best,
    );

  /* --- fuselage: flat belly, hard chines, faceted spine ---------------- */
  const sections = lerpSections(J20_SECTIONS, stride);
  surface.loft(sections.map(sectionRing), MAT.body, { capStart: true, vScale: 0.22 });

  if (hero) {
    // Radome joint, then the spine and belly structural seams.
    const nose = sectionAt(9.55);
    surface.decal([0, nose.top - 0.004, 9.55], nose.width * 1.4, 0.03, [0, 1, 0], MAT.panel);
    for (const z of [8.2, 6.2, 3.9, 1.4, -1.4, -4.2, -6.8]) {
      const section = sectionAt(z);
      surface.decal([0, section.top - 0.004, z], section.width * 1.4, 0.025, [0, 1, 0], MAT.panel);
      surface.decal([0, section.belly + 0.004, z - 0.3], section.width * 1.2, 0.03, [0, -1, 0], MAT.panel);
    }
    // Weapon-bay door outlines on the flat belly: one long main bay and the two
    // side bays either side of it.
    surface.decal([0, -0.712, 1.1], 1.3, 2.8, [0, -1, 0], MAT.panel);
    for (const side of [-1, 1]) {
      surface.decal([side * 0.82, -0.7, 2.0], 0.34, 1.9, [0, -1, 0], MAT.panel);
    }
    // Chine seam along the full length of the forebody.
    for (const side of [-1, 1]) {
      for (const z of [8.4, 6.6, 5.4]) {
        const section = sectionAt(z);
        surface.decal([side * (section.width + 0.002), section.chine, z], 0.02, 1.3, [side, 0, 0], MAT.panel);
      }
    }
    // Flush refuelling socket on the port shoulder.
    surface.decal([-0.72, 0.44, 7.3], 0.09, 0.22, [0, 1, 0], MAT.metal);
  }

  /* --- forward canards -------------------------------------------------- */
  for (const side of [-1, 1]) {
    const all: PanelStation[] = [
      { span: 0.6, lift: 0.06, le: 7.85, te: 6.35, thickness: 0.12 },
      { span: 1.9, lift: 0.12, le: 7.3, te: 6.18, thickness: 0.07 },
      { span: 3.2, lift: 0.16, le: 6.4, te: 5.98, thickness: 0.03 },
    ];
    const kept = hero ? all : [all[0], all[2]];
    addPanel(
      surface,
      kept.map((station) => ({ ...station, span: station.span * side })),
      MAT.panel,
      (point) => point,
    );
    if (hero) {
      // Canard pivot fairing and hinge line at the root.
      surface.decal([side * 0.88, 0.215, 7.0], 0.18, 0.56, [0, 1, 0], MAT.metal);
    }
  }

  /* --- large delta wing blending into the chines ------------------------ */
  for (const side of [-1, 1]) {
    const all: PanelStation[] = [
      { span: 0.5, lift: 0.0, le: 5.05, te: -5.15, thickness: 0.62 },
      { span: 1.5, lift: 0.01, le: 4.2, te: -5.1, thickness: 0.48 },
      { span: 2.6, lift: 0.0, le: 3.15, te: -5.0, thickness: 0.32 },
      { span: 4.2, lift: -0.02, le: 1.15, te: -4.8, thickness: 0.17 },
      { span: 5.6, lift: -0.04, le: -0.85, te: -4.55, thickness: 0.09 },
      { span: 6.55, lift: -0.06, le: -2.3, te: -4.25, thickness: 0.05 },
      { span: 6.75, lift: -0.07, le: -2.6, te: -4.1, thickness: 0.02 },
    ];
    const kept = hero ? all : mid ? [all[0], all[2], all[4], all[6]] : [all[0], all[4], all[6]];
    addPanel(
      surface,
      kept.map((station) => ({ ...station, span: station.span * side })),
      MAT.body,
      (point) => point,
    );
    if (hero) {
      // Flap and aileron hinge lines on the wing upper surface.
      surface.decal([side * 3.3, 0.14, -3.9], 0.035, 1.5, [0, 1, 0], MAT.panel, side * 0.62);
      surface.decal([side * 5.15, 0.02, -4.1], 0.03, 1.1, [0, 1, 0], MAT.panel, side * 0.66);
      // Wing-root leading-edge seam following the chine blend.
      surface.decal([side * 2.2, 0.2, 1.6], 0.03, 2.4, [0, 1, 0], MAT.panel, side * 1.05);
    }
  }

  /* --- all-moving horizontal stabilators between the fins ---------------- */
  for (const side of [-1, 1]) {
    const stations: PanelStation[] = [
      { span: 0.7, lift: 0.0, le: -7.0, te: -9.5, thickness: 0.17 },
      { span: 1.7, lift: 0.02, le: -7.8, te: -9.55, thickness: 0.1 },
      { span: 2.7, lift: 0.04, le: -8.65, te: -9.5, thickness: 0.04 },
    ];
    addPanel(
      surface,
      stations.map((station) => ({ ...station, span: station.span * side })),
      MAT.body,
      (point) => point,
    );
    if (hero) {
      surface.decal([side * 1.7, 0.1, -8.6], 0.03, 1.3, [0, 1, 0], MAT.panel, side * 1.05);
    }
  }

  /* --- twin outward-canted all-moving fins ------------------------------ */
  {
    const cant = (24 * Math.PI) / 180;
    for (const side of [-1, 1]) {
      const stations: PanelStation[] = [
        { span: 0, lift: 0, le: -5.1, te: -10.0, thickness: 0.22 },
        { span: 1.3, lift: 0, le: -6.2, te: -10.05, thickness: 0.13 },
        { span: 2.7, lift: 0, le: -7.9, te: -9.9, thickness: 0.06 },
      ];
      const kept = hero ? stations : [stations[0], stations[2]];
      addPanel(surface, kept, MAT.body, (point) => {
        const height = point[0];
        const thickness = point[1];
        const lateral = thickness * Math.cos(cant) + height * Math.sin(cant);
        const vertical = thickness * Math.sin(cant) + height * Math.cos(cant);
        return [side * (0.98 + lateral), 0.56 + vertical, point[2]];
      });
    }
    if (hero) {
      // Fin root fairings where the fins meet the engine nacelles.
      for (const side of [-1, 1]) {
        surface.decal([side * 1.16, 0.68, -7.4], 0.16, 2.8, [1, 0, 0], MAT.panel);
      }
    }
  }

  /* --- forward-set canopy ------------------------------------------------ */
  const canopyStations: Array<{ z: number; width: number; base: number; top: number }> = hero
    ? [
        { z: 8.18, width: 0.06, base: 0.42, top: 0.5 },
        { z: 7.92, width: 0.22, base: 0.44, top: 0.86 },
        { z: 7.55, width: 0.38, base: 0.5, top: 1.12 },
        { z: 7.05, width: 0.47, base: 0.53, top: 1.24 },
        { z: 6.55, width: 0.5, base: 0.56, top: 1.27 },
        { z: 6.15, width: 0.44, base: 0.58, top: 1.16 },
        { z: 5.75, width: 0.3, base: 0.6, top: 0.98 },
      ]
    : [
        { z: 8.18, width: 0.06, base: 0.42, top: 0.5 },
        { z: 7.55, width: 0.38, base: 0.5, top: 1.12 },
        { z: 6.55, width: 0.5, base: 0.56, top: 1.27 },
        { z: 5.75, width: 0.3, base: 0.6, top: 0.98 },
      ];
  surface.loft(
    canopyStations.map((station) =>
      bubbleRing(station.z, station.width, station.base, station.top),
    ),
    MAT.glass,
    { vScale: 0.9 },
  );
  // Dorsal fairing blending the canopy spine into the wingroot deck.
  surface.loft(
    [
      bubbleRing(5.75, 0.3, 0.6, 0.98),
      bubbleRing(5.15, 0.23, 0.6, 0.9),
      bubbleRing(4.35, 0.14, 0.6, 0.83),
      bubbleRing(3.45, 0.06, 0.6, 0.79),
    ],
    MAT.body,
    { vScale: 0.5 },
  );
  if (hero) {
    // Canopy sill rails, windscreen bow and the canopy frame arch.
    for (const side of [-1, 1]) {
      surface.quad(
        [side * 0.5, 0.56, 8.0],
        [side * 0.5, 0.58, 5.85],
        [side * 0.53, 0.63, 5.85],
        [side * 0.53, 0.61, 8.0],
        [side, 0.2, 0],
        [[0, 0], [0, 1], [1, 1], [1, 0]],
        MAT.panel,
      );
    }
    surface.quad(
      [-0.2, 0.58, 8.06],
      [0.2, 0.58, 8.06],
      [0.15, 0.88, 7.88],
      [-0.15, 0.88, 7.88],
      [0, 0.5, 1],
      [[0, 0], [1, 0], [1, 1], [0, 1]],
      MAT.panel,
    );
    surface.quad(
      [-0.44, 0.98, 6.72],
      [0.44, 0.98, 6.72],
      [0.44, 0.93, 6.6],
      [-0.44, 0.93, 6.6],
      [0, 1, 0.2],
      [[0, 0], [1, 0], [1, 1], [0, 1]],
      MAT.panel,
    );
  }

  /* --- caret side intakes with dark throats ----------------------------- */
  {
    const ring = (
      side: number,
      z: number,
      inner: number,
      outer: number,
      top: number,
      bottom: number,
    ): V3[] => [
      [side * inner, top, z],
      [side * (outer - 0.2), top, z - 0.05],
      [side * outer, top - (top - bottom) * 0.35, z - 0.16],
      [side * outer, bottom, z - 0.16],
      [side * inner, bottom, z - 0.04],
    ];
    for (const side of [-1, 1] as const) {
      const rings = hero
        ? [
            ring(side, 5.75, 0.8, 1.5, 0.12, -0.66),
            ring(side, 5.1, 0.84, 1.7, 0.16, -0.78),
            ring(side, 3.6, 0.9, 1.78, 0.12, -0.82),
            ring(side, 1.6, 0.94, 1.72, 0.08, -0.8),
            ring(side, -0.6, 0.98, 1.5, 0.04, -0.72),
            ring(side, -2.2, 1.0, 1.24, 0.0, -0.64),
          ]
        : mid
          ? [
              ring(side, 5.75, 0.8, 1.5, 0.12, -0.66),
              ring(side, 5.1, 0.84, 1.7, 0.16, -0.78),
              ring(side, 1.6, 0.94, 1.72, 0.08, -0.8),
              ring(side, -2.2, 1.0, 1.24, 0.0, -0.64),
            ]
          : [
              ring(side, 5.75, 0.8, 1.5, 0.12, -0.66),
              ring(side, 1.6, 0.94, 1.72, 0.08, -0.8),
              ring(side, -2.2, 1.0, 1.24, 0.0, -0.64),
            ];
      surface.loft(rings, MAT.body, { capEnd: true, vScale: 0.5 });
      // Recessed inlet throat and the diverter slot ahead of the lip.
      surface.quad(
        [side * 0.82, 0.1, 5.72],
        [side * 1.44, 0.1, 5.72],
        [side * 1.44, -0.64, 5.72],
        [side * 0.82, -0.64, 5.72],
        [0, 0, 1],
        [[0, 0], [1, 0], [1, 1], [0, 1]],
        MAT.cavity,
      );
      if (hero) {
        surface.decal([side * 1.5, -0.2, 4.4], 0.03, 1.6, [side, 0, 0], MAT.panel);
        surface.decal([side * 0.96, -0.3, 3.2], 0.035, 2.6, [side, 0, 0], MAT.panel);
      }
    }
  }

  /* --- twin engine nacelles and nozzles --------------------------------- */
  for (const side of [-1, 1] as const) {
    const centreX = side * 0.86;
    const centreY = -0.04;
    const points = hero ? 16 : 10;
    const ring = (z: number, radius: number): V3[] => {
      const ringPoints: V3[] = [];
      for (let index = 0; index < points; index += 1) {
        const angle = (index / points) * Math.PI * 2;
        ringPoints.push([
          centreX + Math.cos(angle) * radius,
          centreY + Math.sin(angle) * radius,
          z,
        ]);
      }
      return ringPoints;
    };
    const rings = hero
      ? [ring(-2.6, 0.42), ring(-5.2, 0.5), ring(-8.2, 0.52), ring(-9.85, 0.5)]
      : [ring(-2.6, 0.44), ring(-9.85, 0.5)];
    surface.loft(rings, MAT.body, { vScale: 0.5 });
    // Nozzle shroud and the receding exhaust interior.
    surface.loft([ring(-9.85, 0.5), ring(-10.08, 0.45), ring(-10.2, 0.41)], MAT.metal, {
      vScale: 0.5,
    });
    surface.loft([ring(-10.2, 0.39), ring(-9.72, 0.22)], MAT.cavity, {
      capStart: true,
      capEnd: true,
    });
    if (hero) {
      // Nozzle petal divisions around each exhaust.
      for (let index = 0; index < 12; index += 1) {
        const angle = ((index + 0.5) / 12) * Math.PI * 2;
        const x = Math.cos(angle);
        const y = Math.sin(angle);
        surface.quad(
          [centreX + x * 0.4, centreY + y * 0.4, -9.9],
          [centreX + x * 0.44, centreY + y * 0.44, -9.9],
          [centreX + x * 0.42, centreY + y * 0.42, -10.16],
          [centreX + x * 0.38, centreY + y * 0.38, -10.16],
          norm([x, y, 0]),
          [[0, 0], [1, 0], [1, 1], [0, 1]],
          MAT.panel,
        );
      }
    }
  }

  /* --- small ventral strakes -------------------------------------------- */
  for (const side of [-1, 1]) {
    const stations: PanelStation[] = [
      { span: 0.62, lift: -0.52, le: -5.2, te: -8.4, thickness: 0.1 },
      { span: 0.96, lift: -0.86, le: -6.4, te: -8.5, thickness: 0.04 },
    ];
    addPanel(
      surface,
      stations.map((station) => ({ ...station, span: station.span * side })),
      MAT.panel,
      (point) => point,
    );
  }

  /* --- wingtip missile rails -------------------------------------------- */
  if (hero || mid) {
    for (const side of [-1, 1] as const) {
      const rail = (z: number, radius: number): V3[] => [
        [side * 6.7 - radius, -0.13 - radius, z],
        [side * 6.7 + radius, -0.13 - radius, z],
        [side * 6.7 + radius, -0.13 + radius, z],
        [side * 6.7 - radius, -0.13 + radius, z],
      ];
      const rings = hero
        ? [rail(-2.6, 0.035), rail(-2.9, 0.06), rail(-4.6, 0.06), rail(-4.9, 0.03)]
        : [rail(-2.6, 0.035), rail(-4.9, 0.03)];
      surface.loft(rings, MAT.panel, { capStart: true, capEnd: true });
    }
  }

  /* --- nose probe and AoA vanes ----------------------------------------- */
  if (hero) {
    surface.loft(
      [
        [[0, 0.06, 10.15], [0.016, 0.06, 10.15], [0.016, 0.09, 10.15], [0, 0.09, 10.15]],
        [[0, 0.068, 10.62], [0.005, 0.068, 10.62], [0.005, 0.078, 10.62], [0, 0.078, 10.62]],
      ],
      MAT.metal,
    );
    for (const side of [-1, 1]) {
      surface.quad(
        [side * 0.3, -0.09, 8.9],
        [side * 0.35, -0.09, 8.85],
        [side * 0.35, -0.07, 8.72],
        [side * 0.3, -0.07, 8.77],
        [side * 0.4, 0, 0.6],
        [[0, 0], [1, 0], [1, 1], [0, 1]],
        MAT.metal,
      );
    }
  }

  return surface.build();
};

const buildPanelTexture = (seed: number, fine = false): Texture | null => {
  if (typeof document === 'undefined') return null;
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) return null;
  const random = mulberry(seed);
  // A conventionally finished airframe gets the same construction lines at a
  // much lower contrast, and no faceted RAM patchwork.
  const ink = fine ? 0.3 : 1;

  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, size, size);

  // Broad RAM patches with a faint tonal shift.
  for (let index = 0; index < (fine ? 22 : 34); index += 1) {
    const w = 40 + random() * 150;
    const h = 26 + random() * 110;
    const x = random() * size;
    const y = random() * size;
    context.fillStyle = `rgba(0,0,0,${(0.005 + random() * 0.009) * ink})`;
    context.fillRect(x, y, w, h);
    context.strokeStyle = `rgba(0,0,0,${0.07 * ink})`;
    context.lineWidth = 1;
    context.strokeRect(x + 0.5, y + 0.5, w, h);
  }

  // Long structural seams.
  context.strokeStyle = `rgba(0,0,0,${0.08 * ink})`;
  for (let index = 0; index < (fine ? 26 : 20); index += 1) {
    context.beginPath();
    if (random() > 0.5) {
      const y = random() * size;
      context.moveTo(0, y);
      context.lineTo(size, y + (random() - 0.5) * 40);
    } else {
      const x = random() * size;
      context.moveTo(x, 0);
      context.lineTo(x + (random() - 0.5) * 40, size);
    }
    context.stroke();
  }

  // Sawtooth RAM edges (the signature zig-zag of stealth panel breaks).
  context.strokeStyle = `rgba(0,0,0,${0.1 * ink})`;
  for (let line = 0; line < (fine ? 0 : 5); line += 1) {
    const y = 60 + random() * (size - 120);
    context.beginPath();
    context.moveTo(40, y);
    for (let x = 40; x < size - 40; x += 12) {
      context.lineTo(x + 6, y + (x % 24 === 4 ? 4 : -4));
    }
    context.stroke();
  }

  const texture = new CanvasTexture(canvas);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.repeat.set(2, 2);
  texture.colorSpace = SRGBColorSpace;
  return texture;
};

const buildRoughnessTexture = (seed: number, fine = false): Texture | null => {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) return null;
  const random = mulberry(seed + 91);
  // Brighter values mean a rougher, more matte finish. Painted aluminium is
  // matte, so the conventional airframe keeps its roughness high.
  context.fillStyle = fine ? '#d2d2d2' : '#9a9a9a';
  context.fillRect(0, 0, size, size);
  for (let index = 0; index < (fine ? 44 : 70); index += 1) {
    const value = Math.round(fine ? 198 + random() * 30 : 150 + random() * 60);
    context.fillStyle = `rgb(${value},${value},${value})`;
    context.fillRect(random() * size, random() * size, 20 + random() * 90, 14 + random() * 70);
  }
  const texture = new CanvasTexture(canvas);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.repeat.set(2, 2);
  return texture;
};

export interface AircraftLodModel {
  geometry: BufferGeometry;
  materials: Material[];
  triangles: number;
}

export interface AircraftModel {
  asset: AircraftAsset;
  /** Index 0 = hero, 1 = mid, 2 = far silhouette. */
  lods: AircraftLodModel[];
}

const models = new Map<string, AircraftModel | null>();
const disposables: Array<{ dispose: () => void }> = [];

/** Stable per-airframe seed so every asset gets its own panel layout. */
const seedFor = (asset: AircraftAsset): number => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < asset.assetId.length; index += 1) {
    hash = Math.imul(hash ^ asset.assetId.charCodeAt(index), 0x01000193) >>> 0;
  }
  return hash;
};

const buildMaterials = (asset: AircraftAsset): Material[] => {
  const seed = seedFor(asset);
  const fine = asset.surface === 'smooth';
  const panelMap = buildPanelTexture(seed, fine);
  const roughnessMap = buildRoughnessTexture(seed, fine);
  if (panelMap) disposables.push(panelMap);
  if (roughnessMap) disposables.push(roughnessMap);
  const { palette } = asset;

  // Painted aluminium is a poor mirror: the conventional finish is matte with
  // almost no metalness, the stealth finish is glossier and slightly metallic.
  const body = new MeshStandardMaterial({
    color: palette.body,
    map: panelMap ?? undefined,
    roughnessMap: roughnessMap ?? undefined,
    metalness: fine ? 0.1 : 0.3,
    roughness: fine ? 0.74 : 0.58,
    envMapIntensity: 0.9,
  });
  const panel = new MeshStandardMaterial({
    color: palette.panel,
    map: panelMap ?? undefined,
    roughnessMap: roughnessMap ?? undefined,
    metalness: fine ? 0.12 : 0.32,
    roughness: fine ? 0.7 : 0.58,
  });
  const glass = new MeshStandardMaterial({
    color: palette.glass,
    metalness: 0.6,
    roughness: 0.14,
    emissive: '#2a2f33',
    emissiveIntensity: 0.5,
  });
  const metal = new MeshStandardMaterial({
    color: palette.metal,
    metalness: 0.85,
    roughness: 0.38,
  });
  const cavity = new MeshStandardMaterial({
    color: palette.cavity,
    metalness: 0.2,
    roughness: 0.9,
  });
  const accent = new MeshStandardMaterial({
    color: palette.accent,
    metalness: 0.45,
    roughness: 0.45,
  });

  const materials = [body, panel, glass, metal, cavity, accent];
  // The airframe is a shell of thin panels: double-sided rendering keeps every
  // facet visible and lets three flip the normal for back faces, so a seam that
  // ends up wound the other way still shades correctly.
  for (const material of materials) material.side = DoubleSide;
  for (const material of materials) disposables.push(material);
  return materials;
};

/** Builds (once) and returns the model for an asset id, or null when unknown. */
export const aircraftModel = (assetId: string): AircraftModel | null => {
  const cached = models.get(assetId);
  if (cached !== undefined) return cached;
  const asset = resolveAircraftAsset(assetId);
  if (!asset) {
    models.set(assetId, null);
    return null;
  }

  const materials = buildMaterials(asset);
  const scale = asset.length / asset.real.length;
  const lift = 0.58; // belly clearance in metres, so the origin sits under it
  const transform = new Matrix4().makeScale(scale, scale, scale);
  transform.multiply(new Matrix4().makeTranslation(0, lift, 0));

  const build =
    asset.shape === 'f22'
      ? buildF22
      : asset.shape === 'f16'
        ? buildF16
        : asset.shape === 'f15'
          ? buildF15
          : asset.shape === 'su35'
            ? buildSu35
            : asset.shape === 'j20'
              ? buildJ20
              : buildF35;
  const lods: AircraftLodModel[] = ([0, 1, 2] as const).map((detail) => {
    const geometry = build(detail);
    geometry.applyMatrix4(transform);
    geometry.computeBoundingSphere();
    return {
      geometry,
      materials,
      triangles: geometry.getAttribute('position').count / 3,
    };
  });

  const model: AircraftModel = { asset, lods };
  models.set(assetId, model);
  return model;
};

/** Frees every generated geometry, texture and material. */
export const disposeAircraftModels = (): void => {
  for (const model of models.values()) {
    if (!model) continue;
    for (const lod of model.lods) lod.geometry.dispose();
  }
  for (const item of disposables) item.dispose();
  disposables.length = 0;
  models.clear();
};
