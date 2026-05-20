import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { autoDetectPlane } from './generateMold';

// autoDetectPlane is pure JS over the position buffer + draftAnalysis face
// classification — no Manifold/WASM — so it runs fine under happy-dom.
//
// These tests pin the 2026-05 change that made auto-detect undercut-aware:
// the TRUE-undercut fraction (faces pointing back toward the mold, score < 0)
// is a heavily-weighted penalty. Convex shapes have zero true undercuts on
// every axis, so they fall back to the original balance/extent heuristic.
// See autoDetectPlane's doc comment for the rationale.

/** A solid cube. Convex → zero true undercuts on any axis. */
function makeCube(size: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(size, size, size);
  g.computeBoundingBox();
  return g;
}

/**
 * A synthetic "groove" mesh that locks any Z-pull but demolds cleanly along
 * X or Y. Two horizontal quads:
 *   • a DOWN-facing quad (normal -Z) up high at z=8
 *   • an UP-facing quad (normal +Z) down low at z=2
 * Any horizontal (Z) parting plane traps at least one of them — the high
 * down-facing quad ends up in the top half (pulled +Z into its own back),
 * the low up-facing quad ends up in the bottom half (pulled -Z into its
 * back). So every Z-cut has undercuts. Both quads' normals are ±Z, which is
 * perpendicular to any X or Y pull (dot 0, never < 0), so X/Y pulls have
 * zero true undercuts. This is the cross-section of an I-beam web / C-clamp
 * throat — the canonical "can't pull it straight out" feature.
 *
 * Built as raw triangles (non-indexed) with explicit winding so the face
 * normals are exactly ±Z; undercutFraction recomputes normals from winding,
 * so the order matters.
 */
function makeZLockingGroove(): THREE.BufferGeometry {
  const half = 10;
  const zHigh = 8;
  const zLow = 2;
  // prettier-ignore
  const positions = new Float32Array([
    // Down-facing quad at z=8 (normal -Z): CW seen from above
    -half, -half, zHigh,  -half, half, zHigh,   half, half, zHigh,
    -half, -half, zHigh,   half, half, zHigh,   half, -half, zHigh,
    // Up-facing quad at z=2 (normal +Z): CCW seen from above
    -half, -half, zLow,    half, half, zLow,    -half, half, zLow,
    -half, -half, zLow,    half, -half, zLow,    half, half, zLow,
  ]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.computeBoundingBox();
  return g;
}

describe('autoDetectPlane — basic contract', () => {
  it('returns a valid axis and an in-range offset for a cube', async () => {
    const { axis, offset } = await autoDetectPlane(makeCube(20));
    expect(['x', 'y', 'z']).toContain(axis);
    expect(offset).toBeGreaterThan(0);
    expect(offset).toBeLessThan(1);
  });

  it('is deterministic — same input yields the same plane', async () => {
    const a = await autoDetectPlane(makeCube(20));
    const b = await autoDetectPlane(makeCube(20));
    expect(b.axis).toBe(a.axis);
    expect(b.offset).toBeCloseTo(a.offset, 6);
  });
});

describe('autoDetectPlane — undercut awareness', () => {
  it('avoids the axis that locks the part (the Z-groove)', async () => {
    // Every Z-cut through the groove traps a face; X and Y cuts are clean.
    // The undercut penalty must steer auto-detect away from Z.
    const { axis } = await autoDetectPlane(makeZLockingGroove());
    expect(axis).not.toBe('z');
  });
});
