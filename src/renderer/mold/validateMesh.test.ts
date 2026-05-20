import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import {
  validateMesh,
  hasRepairs,
  summarizeRepairs,
  type MeshRepairLog,
} from './validateMesh';

// Pure-JS module — runs under happy-dom without any WASM.

/** Build a non-indexed BufferGeometry from a flat positions array. */
function makeGeo(positions: number[]): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  return geo;
}

/** A clean unit triangle in the XY plane (area = 0.5, well above any threshold). */
const cleanTri = [
  0, 0, 0,
  1, 0, 0,
  0, 1, 0,
];

describe('validateMesh — happy path', () => {
  it('passes a clean triangle through unchanged', () => {
    const { geometry, repairs } = validateMesh(makeGeo(cleanTri));
    expect(geometry.attributes.position.count).toBe(3);
    expect(repairs.inputTriangles).toBe(1);
    expect(repairs.outputTriangles).toBe(1);
    expect(hasRepairs(repairs)).toBe(false);
    expect(summarizeRepairs(repairs)).toBeNull();
  });

  it('returns a fresh geometry — does not mutate the input', () => {
    const input = makeGeo(cleanTri);
    const inputBuffer = input.attributes.position.array;
    const { geometry } = validateMesh(input);
    expect(geometry).not.toBe(input);
    expect(geometry.attributes.position.array).not.toBe(inputBuffer);
    // Original is still intact.
    expect(input.attributes.position.count).toBe(3);
  });

  it('handles indexed input by converting to non-indexed first', () => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(
      new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), 3,
    ));
    geo.setIndex([0, 1, 2, 1, 3, 2]);
    const { geometry, repairs } = validateMesh(geo);
    expect(repairs.inputTriangles).toBe(2);
    expect(repairs.outputTriangles).toBe(2);
    // Output is non-indexed: 2 triangles × 3 verts = 6 positions.
    expect(geometry.attributes.position.count).toBe(6);
    expect(geometry.index).toBeNull();
  });
});

describe('validateMesh — bad input repair', () => {
  it('drops triangles containing NaN', () => {
    const positions = [
      ...cleanTri,
      // Bad triangle — one vertex has NaN
      0, 0, 0,
      NaN, 0, 0,
      0, 1, 0,
    ];
    const { geometry, repairs } = validateMesh(makeGeo(positions));
    expect(repairs.nonFiniteTriangles).toBe(1);
    expect(repairs.outputTriangles).toBe(1);
    expect(geometry.attributes.position.count).toBe(3);
  });

  it('drops triangles containing Infinity', () => {
    const positions = [
      ...cleanTri,
      0, 0, 0, 1, 0, 0, Infinity, 1, 0,
    ];
    const { repairs } = validateMesh(makeGeo(positions));
    expect(repairs.nonFiniteTriangles).toBe(1);
  });

  it('drops triangles containing -Infinity', () => {
    const positions = [
      ...cleanTri,
      0, 0, 0, 1, 0, 0, 0, -Infinity, 0,
    ];
    const { repairs } = validateMesh(makeGeo(positions));
    expect(repairs.nonFiniteTriangles).toBe(1);
  });

  it('drops triangles with two coincident vertices (zero-edge sliver)', () => {
    const positions = [
      ...cleanTri,
      // Two equal vertices = zero edge
      1, 2, 3,
      1, 2, 3,
      4, 5, 6,
    ];
    const { repairs } = validateMesh(makeGeo(positions));
    expect(repairs.collapsedTriangles).toBe(1);
    expect(repairs.outputTriangles).toBe(1);
  });

  it('drops triangles with all three vertices identical', () => {
    const positions = [
      ...cleanTri,
      1, 1, 1, 1, 1, 1, 1, 1, 1,
    ];
    const { repairs } = validateMesh(makeGeo(positions));
    expect(repairs.collapsedTriangles).toBe(1);
  });

  it('drops near-zero-area triangles (colinear points)', () => {
    const positions = [
      ...cleanTri,
      // Three colinear points — area is exactly zero, not just small
      0, 0, 0,
      1, 0, 0,
      2, 0, 0,
    ];
    const { repairs } = validateMesh(makeGeo(positions));
    expect(repairs.degenerateTriangles).toBe(1);
    expect(repairs.outputTriangles).toBe(1);
  });

  it('keeps small-but-legitimate triangles (sub-mm details should NOT be dropped)', () => {
    // 0.01mm × 0.01mm triangle = area 5e-5, well above the 1e-12 threshold.
    // We must NOT drop these or detailed STLs will lose surface detail.
    const positions = [
      0, 0, 0,
      0.01, 0, 0,
      0, 0.01, 0,
    ];
    const { repairs } = validateMesh(makeGeo(positions));
    expect(repairs.degenerateTriangles).toBe(0);
    expect(repairs.outputTriangles).toBe(1);
  });

  it('drops multiple bad triangles of mixed kinds in one pass', () => {
    const positions = [
      ...cleanTri,                                   // 1 good
      NaN, 0, 0, 0, 0, 0, 1, 0, 0,                  // non-finite
      1, 1, 1, 1, 1, 1, 2, 2, 2,                    // collapsed
      0, 0, 0, 1, 0, 0, 2, 0, 0,                    // colinear (degenerate)
      ...cleanTri,                                   // 1 good
    ];
    const { repairs } = validateMesh(makeGeo(positions));
    expect(repairs.inputTriangles).toBe(5);
    expect(repairs.nonFiniteTriangles).toBe(1);
    expect(repairs.collapsedTriangles).toBe(1);
    expect(repairs.degenerateTriangles).toBe(1);
    expect(repairs.outputTriangles).toBe(2);
  });
});

describe('validateMesh — edge cases', () => {
  it('handles empty input (no triangles)', () => {
    const { geometry, repairs } = validateMesh(makeGeo([]));
    expect(repairs.inputTriangles).toBe(0);
    expect(repairs.outputTriangles).toBe(0);
    expect(geometry.attributes.position.count).toBe(0);
  });

  it('returns an empty geometry when ALL triangles are bad', () => {
    const positions = [
      NaN, 0, 0, 0, 0, 0, 1, 0, 0,
      1, 1, 1, 1, 1, 1, 2, 2, 2,
    ];
    const { geometry, repairs } = validateMesh(makeGeo(positions));
    expect(repairs.outputTriangles).toBe(0);
    expect(geometry.attributes.position.count).toBe(0);
  });

  it('output buffer is right-sized when triangles are dropped (no aliasing)', () => {
    const positions = [
      ...cleanTri,
      NaN, 0, 0, 0, 0, 0, 1, 0, 0,
    ];
    const { geometry } = validateMesh(makeGeo(positions));
    // 1 triangle × 3 verts × 3 coords = 9 floats
    expect(geometry.attributes.position.array.length).toBe(9);
  });
});

describe('summarizeRepairs', () => {
  const empty: MeshRepairLog = {
    nonFiniteTriangles: 0,
    collapsedTriangles: 0,
    degenerateTriangles: 0,
    closedHoles: 0,
    inputTriangles: 100,
    outputTriangles: 100,
  };

  it('returns null when nothing was repaired', () => {
    expect(summarizeRepairs(empty)).toBeNull();
  });

  it('mentions closed holes when hollow capping ran', () => {
    const one = summarizeRepairs({ ...empty, closedHoles: 1 });
    expect(one).toMatch(/closed 1 open hole\b/);
    expect(one).toMatch(/watertight/);
    const many = summarizeRepairs({ ...empty, closedHoles: 3 });
    expect(many).toMatch(/closed 3 open holes/);
  });

  it('combines dropped triangles AND closed holes in one message', () => {
    const msg = summarizeRepairs({
      ...empty,
      degenerateTriangles: 2,
      closedHoles: 1,
      outputTriangles: 98,
    });
    expect(msg).toMatch(/dropped 2 bad triangles/);
    expect(msg).toMatch(/closed 1 open hole/);
  });

  it('mentions NaN/Infinity in the summary when those were dropped', () => {
    const msg = summarizeRepairs({ ...empty, nonFiniteTriangles: 3, outputTriangles: 97 });
    expect(msg).toMatch(/NaN/i);
    expect(msg).toMatch(/3/);
  });

  it('uses singular "triangle" for one repair, plural for many', () => {
    const one = summarizeRepairs({ ...empty, collapsedTriangles: 1, outputTriangles: 99 });
    expect(one).toMatch(/1 bad triangle\b/);
    expect(one).not.toMatch(/triangles/);
    const many = summarizeRepairs({ ...empty, collapsedTriangles: 5, outputTriangles: 95 });
    expect(many).toMatch(/5 bad triangles/);
  });

  it('combines categories into one message when multiple kinds were repaired', () => {
    const msg = summarizeRepairs({
      ...empty,
      nonFiniteTriangles: 2,
      collapsedTriangles: 3,
      degenerateTriangles: 1,
      outputTriangles: 94,
    });
    expect(msg).toMatch(/NaN/);
    expect(msg).toMatch(/collapsed/);
    expect(msg).toMatch(/degenerate/);
    // Total = 6
    expect(msg).toMatch(/6 bad triangles/);
  });
});
