import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { capOpenBoundaries } from './capOpenBoundaries';

// Pure-JS geometry — no WASM — runs under happy-dom.

/** Build a non-indexed geometry from a flat positions array. */
function geo(positions: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  return g;
}

/** A quad a→b→c→d (CCW) as two triangles. */
function quad(
  a: number[], b: number[], c: number[], d: number[],
): number[] {
  return [...a, ...b, ...c, ...a, ...c, ...d];
}

/**
 * Count boundary edges (undirected edges used by exactly one triangle) after
 * welding coincident vertices. 0 → watertight. This is an independent
 * re-implementation of the watertightness check so the test doesn't just
 * trust the module under test.
 */
function countBoundaryEdges(g: THREE.BufferGeometry): number {
  const pos = g.attributes.position.array as Float32Array;
  const tri = pos.length / 9;
  const key = (x: number, y: number, z: number) =>
    `${Math.round(x / 1e-5)},${Math.round(y / 1e-5)},${Math.round(z / 1e-5)}`;
  const idOf = new Map<string, number>();
  const weld = (i: number) => {
    const k = key(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    let id = idOf.get(k);
    if (id === undefined) { id = idOf.size; idOf.set(k, id); }
    return id;
  };
  const edge = new Map<string, number>();
  const uk = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  for (let t = 0; t < tri; t++) {
    const v = [weld(t * 3), weld(t * 3 + 1), weld(t * 3 + 2)];
    if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) continue;
    for (const [a, b] of [[v[0], v[1]], [v[1], v[2]], [v[2], v[0]]]) {
      const k = uk(a, b);
      edge.set(k, (edge.get(k) ?? 0) + 1);
    }
  }
  let boundary = 0;
  for (const c of edge.values()) if (c === 1) boundary++;
  return boundary;
}

/** Closed tetrahedron — 4 triangles, already watertight. */
function tetrahedron(): number[] {
  const A = [0, 0, 0], B = [1, 0, 0], C = [0, 1, 0], D = [0, 0, 1];
  return [
    ...A, ...C, ...B,
    ...A, ...B, ...D,
    ...A, ...D, ...C,
    ...B, ...C, ...D,
  ];
}

/** A square tube along Z (4 side walls, open at top z=1 and bottom z=0). */
function openTube(): number[] {
  const p000 = [0, 0, 0], p100 = [1, 0, 0], p110 = [1, 1, 0], p010 = [0, 1, 0];
  const p001 = [0, 0, 1], p101 = [1, 0, 1], p111 = [1, 1, 1], p011 = [0, 1, 1];
  return [
    ...quad(p000, p100, p101, p001), // front  (y=0)
    ...quad(p100, p110, p111, p101), // right  (x=1)
    ...quad(p110, p010, p011, p111), // back   (y=1)
    ...quad(p010, p000, p001, p011), // left   (x=0)
  ];
}

/** A cube missing its top face (5 faces: bottom + 4 sides). One open loop. */
function cubeMissingTop(): number[] {
  const p000 = [0, 0, 0], p100 = [1, 0, 0], p110 = [1, 1, 0], p010 = [0, 1, 0];
  const p001 = [0, 0, 1], p101 = [1, 0, 1], p111 = [1, 1, 1], p011 = [0, 1, 1];
  return [
    ...quad(p000, p010, p110, p100), // bottom (z=0), wound downward
    ...quad(p000, p100, p101, p001), // front
    ...quad(p100, p110, p111, p101), // right
    ...quad(p110, p010, p011, p111), // back
    ...quad(p010, p000, p001, p011), // left
    // top (z=1) intentionally omitted → one open rim
  ];
}

describe('capOpenBoundaries — already watertight', () => {
  it('reports 0 holes for a closed tetrahedron', () => {
    const { holesClosed } = capOpenBoundaries(geo(tetrahedron()));
    expect(holesClosed).toBe(0);
  });

  it('leaves a watertight mesh watertight (still 0 boundary edges)', () => {
    const { geometry } = capOpenBoundaries(geo(tetrahedron()));
    expect(countBoundaryEdges(geometry)).toBe(0);
  });

  it('does not mutate the input geometry', () => {
    const input = geo(tetrahedron());
    const before = Array.from(input.attributes.position.array);
    capOpenBoundaries(input);
    expect(Array.from(input.attributes.position.array)).toEqual(before);
  });
});

describe('capOpenBoundaries — open meshes', () => {
  it('caps the single open rim of a cube missing its top', () => {
    const input = geo(cubeMissingTop());
    expect(countBoundaryEdges(input)).toBeGreaterThan(0); // open before
    const { geometry, holesClosed } = capOpenBoundaries(input);
    expect(holesClosed).toBe(1);
    expect(countBoundaryEdges(geometry)).toBe(0); // watertight after
  });

  it('caps both rims of an open tube (two boundary loops)', () => {
    const input = geo(openTube());
    expect(countBoundaryEdges(input)).toBeGreaterThan(0);
    const { geometry, holesClosed } = capOpenBoundaries(input);
    expect(holesClosed).toBe(2);
    expect(countBoundaryEdges(geometry)).toBe(0);
  });

  it('adds cap triangles to the output (geometry grows)', () => {
    const input = geo(cubeMissingTop());
    const before = input.attributes.position.count;
    const { geometry } = capOpenBoundaries(input);
    expect(geometry.attributes.position.count).toBeGreaterThan(before);
  });
});

describe('capOpenBoundaries — robustness', () => {
  it('handles indexed input by converting to non-indexed first', () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
      0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1,
    ]), 3));
    g.setIndex([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]); // tetrahedron, indexed
    const { holesClosed } = capOpenBoundaries(g);
    expect(holesClosed).toBe(0);
  });

  it('returns a fresh geometry, never the same reference', () => {
    const input = geo(tetrahedron());
    const { geometry } = capOpenBoundaries(input);
    expect(geometry).not.toBe(input);
  });
});
