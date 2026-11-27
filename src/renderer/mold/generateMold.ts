import * as THREE from 'three';
import type { Axis, MoldBoxShape } from '../types';
import {
  WALL_THICKNESS_RATIO,
  CLEARANCE_MM,
  SPRUE_DIAMETER_MM,
  PIN_RADIUS_RATIO,
  PIN_HEIGHT_RATIO,
  SPRUE_TOP_MULTIPLIER,
  VENT_RADIUS_RATIO,
  VENT_TAPER_RATIO,
  ENABLE_OBLIQUE_PLANES,
  WICK_HOLE_DIAMETER_MM,
  WICK_HUB_WALL_MM,
  WICK_BEAM_WIDTH_MM,
  WICK_BEAM_RIDGE_MM,
  WICK_HUB_TOP_WALL_MM,
} from './constants';
import { clampCutAngle, getPlaneEquation } from './planeGeometry';
import {
  getManifold,
  geometryToManifold,
  manifoldToGeometry,
} from './manifoldBridge';
import { validateMesh, type MeshRepairLog } from './validateMesh';
import { undercutFraction } from './draftAnalysis';
import { capOpenBoundaries } from './capOpenBoundaries';
import {
  getRegistrationPinPositionsForEnvelope,
  getRotationForAxis,
  computeChannelPositionsForEnvelope,
  topHitAlongRay,
  rotationForDirection,
  clampToMoldInterior,
} from './channelPlacement';
import { computeMoldEnvelope, createMoldBoxManifold } from './moldBox';

/**
 * Optional overrides for tunables that are otherwise read from ./constants.
 * Any field left undefined falls back to the module-level constant — so
 * existing call sites keep working without churn.
 */
export interface GenerateMoldOptions {
  /** Wall thickness as a fraction of max bbox extent. Defaults to WALL_THICKNESS_RATIO. */
  wallThicknessRatio?: number;
  /** Clearance between mating surfaces in absolute mm. Defaults to CLEARANCE_MM.
   *  Roadmap #13 swapped this from a ratio-of-wall-thickness to absolute mm so
   *  casters can dial known-good values (e.g. 0.15 mm FDM tight-fit, 0.05 mm
   *  resin tight-fit) without having them silently rescale with model size. */
  clearanceMm?: number;
  /** Sprue top-diameter in absolute mm. Defaults to SPRUE_DIAMETER_MM. The
   *  cavity end (gate) radius is derived via SPRUE_TOP_MULTIPLIER (2:1 taper),
   *  so the user sees one number — the pour-opening diameter — and the
   *  narrower gate end scales with it. */
  sprueDiameterMm?: number;
  /** Outer shell shape. Defaults to 'rect' for backwards compatibility. */
  moldBoxShape?: MoldBoxShape;
  /**
   * Tilt of the parting plane around its hinge axis, in degrees.
   * 0 = axis-aligned (legacy behaviour). Range: [-30, 30]; anything
   * outside is clamped. Defaults to 0. Ignored while
   * ENABLE_OBLIQUE_PLANES is false — silently treated as 0.
   */
  cutAngle?: number;
  /**
   * Optional user-specified lateral sprue position. When provided, the
   * automatic centroid-and-snap placement is skipped and the sprue is
   * planted at these lateral coords (primary-axis coord is still lifted
   * onto the parting plane). Cavity verification is NOT performed — the
   * user's choice wins. See `computeChannelPositions` for full semantics.
   */
  sprueOverride?: { a: number; b: number };
  /**
   * Additional parting planes applied AFTER the primary plane. Each
   * additional plane cuts every existing piece into two — so 1 primary +
   * 2 additional planes can yield up to 8 pieces (2 × 2 × 2). Planes that
   * miss a piece entirely (the piece lies fully on one side) leave that
   * piece intact rather than producing an empty manifold.
   *
   * The PRIMARY plane (axis/offset/cutAngle args) is the one the sprue,
   * vents, and registration pins attach to — it represents the main
   * "top vs bottom" parting surface. Additional planes are pure cuts:
   * no sprue, no pins. This matches users' mental model — they think of
   * the first cut as the main split and any additional cuts as further
   * subdivision of the resulting pieces.
   *
   * Empty array (default) reproduces the legacy 2-piece behavior exactly.
   */
  additionalPlanes?: Array<{
    axis: Axis;
    /** 0..1 normalized along the chosen axis. */
    offset: number;
    /** Tilt around hinge axis in degrees, default 0. */
    cutAngle?: number;
  }>;
  /**
   * Hollow-vessel mode (plant pots, jars, cups). When true, open boundary
   * loops in the input mesh are capped before CSG so a non-watertight rim
   * doesn't hard-fail geometryToManifold.
   *
   * Phase 1 scope: this ONLY makes the mesh watertight (so the tool stops
   * crashing on open vessels). It does NOT yet generate a core to form the
   * interior cavity — that's Phase 2. With Phase 1 alone, a hollow vessel
   * produces a mold that casts a SOLID version of its exterior. The number
   * of holes closed is reported back via the repair log.
   */
  isHollow?: boolean;
  /**
   * Candle wick holder. Adds a small wick tube in the centre of the pour
   * opening, held to the sprue wall by two crossed rectangular beams. Thread
   * the wick through the tube and clip it above. Only centres on the candle
   * when the parting axis runs along the candle's height. Needs a sprue of
   * about 8 mm diameter or more (smaller → holder is skipped). Defaults to false.
   */
  wickHolder?: boolean;
  /**
   * Direction the sprue is drilled along, when different from the parting
   * axis (e.g. cut through the X plane, sprue along Y). Only used together
   * with `sprueOverride`; ignored (legacy behaviour) when omitted or equal to
   * the parting axis. The sprue then lies ON the parting plane, so each half
   * gets a half-channel, at the free lateral coordinate taken from
   * `sprueOverride` (the override coordinate that lies along the sprue axis
   * is ignored). It starts at the part's surface along that line and runs
   * out to the mold's +axis face. With a tilted cut the sprue is angled to
   * lie in the tilted seam. Vents are placed along the sprue direction at
   * the cavity's high points, as in the normal mode.
   */
  sprueAxis?: Axis;
  /**
   * Vent diameter in mm. Open vents fill with wax and leave stubs on the
   * casting, so callers pouring liquid can turn them off or make them hairline.
   * undefined → legacy ratio-based funnel vents (unchanged default);
   * 0 → no vents; > 0 → straight vents of exactly this diameter.
   */
  ventDiameterMm?: number;
  /**
   * Vent depth in mm: how far each vent reaches down into the cavity, below
   * the part's surface at that spot. When set, vents are seated on the cavity
   * (nudged over the part, started just under its surface) instead of running
   * from the parting plane, which cut ribs down the outside of the part.
   * Shallow = shorter stubs; deep = surer opening. Undefined = legacy
   * full-height vents from the parting plane.
   */
  ventDepthMm?: number;
}

/**
 * Candle wick holder: a small tube centred in the pour opening, just below the
 * top face, joined to the sprue wall by two crossed roof-shaped beams. The
 * tube tapers and the beams peak in a narrow ridge so poured wax runs off
 * instead of pooling. Built in the sprue's own frame (axis = +Z, top = +Z),
 * then rotated/translated like the sprue. Returns null if the opening is too
 * small to hold it (needs roughly an 8 mm sprue).
 */
/**
 * Drop crumbs. Channels that run along the parting plane (cross-axis sprue and
 * vents, which straddle the seam) can leave degenerate slivers or specks —
 * zero or near-zero volume — that would show up as stray "components" in an
 * exported piece. Anything under 0.01 % of the main body goes.
 */
function dropSlivers(Manifold: any, m: any): any {
  const parts = m.decompose();
  if (parts.length <= 1) return m;
  const vols = parts.map((p: any) => p.volume());
  const threshold = Math.max(1e-3, Math.max(...vols) * 1e-4);
  const keep = parts.filter((_: any, i: number) => vols[i] > threshold);
  return keep.length === parts.length ? m : Manifold.compose(keep);
}

/**
 * Clip the wick holder to the mold's real outer shell, so curved shells
 * (cylinder / rounded) can't have beam tips poking out. If most of the holder
 * falls outside the shell — e.g. a steeply tilted sprue leaves the mold
 * sideways before reaching the face — there is nowhere to put it: null.
 */
function clipHolderToShell(holder: any, shell: any): any | null {
  const clipped = holder.intersect(shell);
  return clipped.volume() >= 0.85 * holder.volume() ? clipped : null;
}

/**
 * Seat a vent on the cavity instead of on the parting plane. Vents are picked
 * at the part's silhouette extremities and, started from the plane, would cut
 * a long groove down the OUTSIDE of the part — a rib on the casting. So:
 *   1. nudge the vent a little inward (towards `towards`, the sprue/centroid)
 *      so it sits over the part rather than on its rim;
 *   2. find where the part's surface is along the vent direction;
 *   3. start the vent `depth` mm below that surface (just enough to open into
 *      the cavity) and run it out to the outer face.
 * Returns null when no part lies under the vent (it would vent nothing).
 */
function seatVent(
  geometry: THREE.BufferGeometry,
  ventPos: [number, number, number],
  dirIdx: number,
  towards: [number, number, number],
  radius: number,
  depth: number,
  faceValue: number,
): { pos: [number, number, number]; length: number } | null {
  const pos: [number, number, number] = [...ventPos];
  const lateral = [0, 1, 2].filter(i => i !== dirIdx);
  const dist = Math.hypot(...lateral.map(i => towards[i] - pos[i]));
  if (dist > 1e-9) {
    const k = Math.min(dist, radius + 0.3) / dist;
    for (const i of lateral) pos[i] += (towards[i] - pos[i]) * k;
  }
  const dir: [number, number, number] = [0, 0, 0];
  dir[dirIdx] = 1;
  const t = topHitAlongRay(geometry, pos, dir);
  if (t === null) return null;
  pos[dirIdx] = pos[dirIdx] + t - depth;
  const length = faceValue - pos[dirIdx];
  return length >= 0.5 ? { pos, length } : null;
}

/** How far below the outer face the holder sits, in mm. A holder merely
 *  "nearly flush" with the face leaves zero-thickness slivers after the CSG
 *  union, so it is kept clear of it. Invisible: the beam ends are inside solid. */
const HOLDER_RECESS_MM = 0.2;

/**
 * Candle wick holder: a small tube centred in the pour opening, just below the
 * outer face, joined to the sprue wall by two crossed roof-shaped beams. The
 * tube tapers and the beams peak in a narrow ridge so poured wax runs off
 * instead of pooling. Built in the face's own frame (face normal = +Z), then
 * rotated/translated into place. The holder is never tilted, even when the
 * sprue is. Returns null if the opening or the wall is too small to hold it
 * (needs roughly an 8 mm sprue and a wall of about 1 mm or more).
 */
function buildWickHolder(
  Manifold: any,
  o: {
    /** Sprue radius at the opening, measured in the face plane (the long
     *  semi-axis, if a tilted sprue makes the opening elliptical). */
    topRadius: number;
    /** Sprue length available along the face normal; caps the holder thickness. */
    maxThickness: number;
    wallThickness: number;
    /** Holder centre for a holder of thickness h sitting just under the face. */
    centerFor: (h: number) => [number, number, number];
    /** Euler angles taking +Z onto the face normal. */
    rotation: [number, number, number];
  },
): any | null {
  const wickRadius = WICK_HOLE_DIAMETER_MM / 2;
  const hubRadius = wickRadius + WICK_HUB_WALL_MM;
  if (o.topRadius < hubRadius + 1.5) return null;

  // Never thicker than the wall: beam ends must stay inside solid mold
  // material, not poke into the cavity below.
  const h = Math.min(3, o.maxThickness * 0.5, o.wallThickness - HOLDER_RECESS_MM);
  if (h < 0.8) return null;

  // Beams reach past the sprue wall so they fuse into solid mold material.
  const len = 2 * (o.topRadius + Math.min(2, o.wallThickness * 0.25));
  const w = WICK_BEAM_WIDTH_MM / 2;
  const r = WICK_BEAM_RIDGE_MM / 2;
  const l = len / 2;
  const z = h / 2;

  const hub = Manifold.cylinder(h, hubRadius, wickRadius + WICK_HUB_TOP_WALL_MM, 24, true);
  // Roof-shaped beam: wide flat bottom, narrow flat ridge on top.
  const beamA = Manifold.hull([
    [-l, -w, -z], [l, -w, -z], [-l, w, -z], [l, w, -z],
    [-l, -r, z], [l, -r, z], [-l, r, z], [l, r, z],
  ]);
  const beamB = beamA.rotate([0, 0, 90]);
  const bore = Manifold.cylinder(h + 2, wickRadius, wickRadius, 16, true);
  const holder = hub.add(beamA).add(beamB).subtract(bore);

  return holder.rotate(o.rotation).translate(o.centerFor(h));
}

/**
 * Pure CSG pipeline: given a part geometry and a split plane, produce the
 * two mold halves. No React, no DOM — exists as a standalone function so it
 * can run inside a Web Worker (P1) or be called directly from the main thread.
 *
 * Notes:
 *   • Manifold WASM is a singleton inside whatever context loads it (main
 *     thread or worker). It's NOT safe to run multiple generateMold calls
 *     concurrently in the same context.
 *   • Throws if Manifold can't form a valid manifold from the input mesh
 *     (usually means non-watertight geometry).
 */
export interface GenerateMoldResult {
  /**
   * The mold pieces, in a stable order:
   *   [0] = "top half" of the primary parting plane (carries the sprue
   *         and vent holes)
   *   [1] = "bottom half" of the primary parting plane (carries the
   *         registration-pin sockets)
   *   [2..] = subdivisions produced by additional planes, in the order
   *           those planes were applied. Each additional plane cuts every
   *           existing piece into two; pieces a plane misses are left intact.
   *
   * For the legacy 1-plane case (no additionalPlanes) this is always a
   * 2-element array: [top, bottom].
   */
  pieces: THREE.BufferGeometry[];
  /** Mesh validation log — populated even on success. Callers can read this
   *  to surface a "we auto-repaired your mesh" toast, or ignore it entirely
   *  if the input was clean. See validateMesh.ts for what gets reported. */
  repairs: MeshRepairLog;
}

export async function generateMold(
  geometry: THREE.BufferGeometry,
  boundingBox: THREE.Box3,
  axis: Axis,
  offset: number, // 0-1 normalized
  options: GenerateMoldOptions = {},
): Promise<GenerateMoldResult> {
  const wasm = await getManifold();
  const { Manifold } = wasm;

  // Resolve option overrides against module defaults. `??` (not `||`) so that
  // an explicit 0 isn't silently replaced with the default — a 0 ratio is
  // nonsensical for wall thickness but we let downstream CSG fail loudly
  // rather than hide the bad input here.
  const wallThicknessRatio = options.wallThicknessRatio ?? WALL_THICKNESS_RATIO;
  const clearanceMm = options.clearanceMm ?? CLEARANCE_MM;
  const sprueDiameterMm = options.sprueDiameterMm ?? SPRUE_DIAMETER_MM;
  const moldBoxShape: MoldBoxShape = options.moldBoxShape ?? 'rect';

  // cutAngle: accepted in the API for forward compat but force-zeroed until
  // the feature flag flips. Once ENABLE_OBLIQUE_PLANES is true this feeds
  // into the plane-equation helper used by the CSG / channel / heatmap paths.
  // Clamp defensively — user-facing UI clamps too, but the worker protocol
  // allows arbitrary values and we'd rather fail soft than CSG-fail hard.
  const cutAngle = ENABLE_OBLIQUE_PLANES ? clampCutAngle(options.cutAngle ?? 0) : 0;

  // Compute actual split position
  const bboxSize = new THREE.Vector3();
  const bboxMin = boundingBox.min.clone();
  const bboxMax = boundingBox.max.clone();
  boundingBox.getSize(bboxSize);

  // Defensive: a zero-extent bbox along any axis means the input is flat or
  // malformed. Downstream code (offsetFromSplitPos, wall-thickness math) would
  // silently treat this as "0 along that axis" and produce nonsense. Fail loud
  // with a message the UI error path can surface verbatim rather than hiding
  // behind a generic CSG failure later.
  if (bboxSize.x <= 0 || bboxSize.y <= 0 || bboxSize.z <= 0) {
    throw new Error(
      `Cannot generate mold: input bounding box is degenerate ` +
      `(size = [${bboxSize.x}, ${bboxSize.y}, ${bboxSize.z}]). ` +
      `The model may be flat or malformed.`,
    );
  }

  const axisIdx = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
  const splitPos = bboxMin.getComponent(axisIdx) +
    (bboxMax.getComponent(axisIdx) - bboxMin.getComponent(axisIdx)) * offset;

  // Wall thickness is scale-relative (still a ratio — see constants.ts for
  // why it stays ratio-based). Clearance is ABSOLUTE mm (roadmap #13).
  const maxExtent = Math.max(bboxSize.x, bboxSize.y, bboxSize.z);
  const wallThickness = maxExtent * wallThicknessRatio;
  const clearance = clearanceMm;

  // Mold outer envelope — shape-aware. AABB fields are still used by the
  // channel placement below (it reasons about the bounding region, not the
  // shell silhouette). For non-rect shapes, the envelope's AABB is the
  // circumscribing box of the actual shell.
  const envelope = computeMoldEnvelope(boundingBox, moldBoxShape, axis, wallThickness);

  // Pre-flight mesh validation. Drops NaN/Infinity vertices, zero-edge
  // slivers, and degenerate (near-zero-area) triangles that would otherwise
  // cause Manifold to throw cryptic WASM errors like "table index is out of
  // bounds." `repairs` is returned to the caller so the UI can show a
  // "fixed N triangles" toast — silent repair would deny users the chance
  // to clean up their source files upstream.
  const validated = validateMesh(geometry);
  const repairs = validated.repairs;
  let cleanGeometry = validated.geometry;

  // Hollow-vessel mode (Phase 1): cap open boundary loops so a non-watertight
  // rim (the defining feature of an open pot/jar) doesn't hard-fail Manifold.
  // Runs AFTER validateMesh so capping operates on already-cleaned geometry
  // (no NaN/degenerate triangles to corrupt the boundary-edge counts). The
  // count of holes closed is folded into the same repair log the UI toasts.
  if (options.isHollow) {
    const capped = capOpenBoundaries(cleanGeometry);
    repairs.closedHoles = capped.holesClosed;
    cleanGeometry = capped.geometry;
  }

  // Convert the model to a Manifold. Errors here are classified so users get
  // an actionable message instead of a generic "may not be watertight" line.
  // Common Manifold-time failure modes:
  //   • "table index out of bounds" — corrupted indices or non-manifold edges
  //     surviving the merge step. Often caused by self-intersecting surfaces.
  //   • "not manifold" / "manifold check failed" — the input has 3+ faces
  //     sharing an edge, or holes the merge couldn't close.
  // We can't repair these (would change the user's geometry meaningfully) so
  // we surface them as targeted hints. Anything else falls back to the
  // historical "may not be watertight" message.
  let modelManifold;
  try {
    modelManifold = geometryToManifold(wasm, cleanGeometry);
  } catch (e) {
    console.error('Failed to create manifold from geometry:', e);
    const msg = e instanceof Error ? e.message : String(e);
    if (/table index/i.test(msg) || /out of bounds/i.test(msg)) {
      throw new Error(
        'Mesh has corrupted topology (likely self-intersecting faces or ' +
        'non-manifold edges). Try repairing the model in Blender or ' +
        'Meshmixer before importing.',
      );
    }
    if (/manifold/i.test(msg)) {
      throw new Error(
        'Mesh has non-manifold edges (an edge shared by 3 or more faces, ' +
        'or holes the auto-merge could not close). Repair the model in ' +
        'Blender (Mesh > Clean Up) before importing.',
      );
    }
    throw new Error('Could not convert geometry to manifold. The model may not be watertight.');
  }

  // Create the full mold box (rect / cylinder / roundedRect)
  const fullBox = createMoldBoxManifold(wasm, envelope);

  // Subtract the model from the box to get the mold cavity
  const moldCavity = fullBox.subtract(modelManifold);

  // Split the cavity into top and bottom halves along the parting plane.
  //
  // Prior implementation: construct two giant AABB "cutter boxes" (one for
  // each side) with a tiny planeEpsilon overlap to avoid zero-size boxes at
  // offset=0 or 1, then intersect. That approach is impossible to extend to
  // oblique planes without rotating the cutters — fiddly and error-prone.
  //
  // Current implementation: Manifold.splitByPlane(normal, originOffset)
  // returns [above, below] directly, for any unit normal. For cutAngle=0 the
  // plane normal is the axis unit vector and originOffset is the old splitPos,
  // so the result is equivalent to the legacy cutter-box intersect. The
  // "above" half is the side the normal points toward (our top half).
  const plane = getPlaneEquation(
    [bboxMin.x, bboxMin.y, bboxMin.z],
    [bboxMax.x, bboxMax.y, bboxMax.z],
    axis, offset, cutAngle,
  );
  const [topHalf, bottomHalf] = moldCavity.splitByPlane(
    plane.normal as [number, number, number],
    plane.originOffset,
  );

  // Add registration pins/keys to help alignment
  const pinRadius = wallThickness * PIN_RADIUS_RATIO;
  const pinHeight = wallThickness * PIN_HEIGHT_RATIO;
  const pinPositions = getRegistrationPinPositionsForEnvelope(envelope, boundingBox, splitPos, cutAngle);

  let topResult = topHalf;
  let bottomResult = bottomHalf;

  for (const pinPos of pinPositions) {
    // Registration pins MUST span the parting plane: half inside the top
    // mold's solid body (the `add` is a no-op there — there's already
    // material) and half protruding into the bottom mold's region (where
    // `add` extends the top mold by a small cylindrical nub). The bottom
    // mold then subtracts a slightly larger clearance cylinder at the same
    // centered position, creating a matching socket.
    //
    // Pre-2026-04 the cylinders were built non-centered, so pins extended
    // entirely in the +parting-axis direction from splitPos. Both the `add`
    // and the `subtract` were no-ops for axis='z' and axis='x' (everything
    // happened inside the top mold's own body). Axis='y' accidentally worked
    // because a separate rotation-direction bug flipped its cylinders into
    // the bottom mold — fixing that bug exposed the fact that pins weren't
    // doing anything on any axis. The `true` center flag below is the fix.
    const pin = Manifold.cylinder(pinHeight, pinRadius, pinRadius, 16, true)
      .rotate(getRotationForAxis(axis)) // NOTE: manifold-3d's .rotate() takes DEGREES
      .translate(pinPos);

    topResult = topResult.add(pin);
    bottomResult = bottomResult.subtract(
      Manifold.cylinder(
        pinHeight + clearance * 2,
        pinRadius + clearance,
        pinRadius + clearance,
        16,
        true, // centered — must match the pin it clears for
      )
        .rotate(getRotationForAxis(axis))
        .translate(pinPos),
    );
  }

  // ── Pour sprue, runner, gate, and vent system ──
  //
  // Engineering principles (from injection molding & casting best practices):
  //
  // SPRUE: Tapered funnel from outer surface into the mold. Gate diameter
  //   should be ~1.5x the thickest wall section. Conservative taper since
  //   these are cast, not injected.
  //
  // GATE: Where sprue meets cavity. Placed at the thickest section so
  //   material flows thick→thin (reduces shrinkage voids). For gravity
  //   casting, placed high so material flows down.
  //
  // VENTS: Placed at highest points and extremities of the cavity —
  //   wherever air would get trapped last as material fills. For a two-part
  //   mold, vents go at points farthest from the gate AND at local high points.
  //
  // SIZING: Sprue gate ~1.5x estimated wall thickness. Vents much smaller
  //   (enough for air, not material leakage). Sprue tapers wider at top.

  // Sprue sizing — roadmap #13 switched from wall-thickness-derived to an
  // absolute user-configurable top diameter. SPRUE_TOP_MULTIPLIER still
  // governs the gate-to-top taper (narrower at the cavity to reduce material
  // waste and aid mold release). The tiny safety minimum protects against a
  // user dragging the slider to 0 and producing a zero-radius cylinder.
  const sprueTopRadius = Math.max(sprueDiameterMm / 2, 1.0);
  const sprueGateRadius = sprueTopRadius / SPRUE_TOP_MULTIPLIER;
  // Vent sizing. `ventDiameterMm`: undefined → legacy ratio-based funnel vents;
  // 0 → no vents; > 0 → straight hairline vents of exactly that diameter.
  const ventsOff = options.ventDiameterMm === 0;
  const ventRadius = options.ventDiameterMm
    ? options.ventDiameterMm / 2
    : sprueGateRadius * VENT_RADIUS_RATIO;
  const ventTopRadius = options.ventDiameterMm ? ventRadius : ventRadius * VENT_TAPER_RATIO;

  // Clearance margins: how much material must remain between each channel's
  // outer radius and the shell's outer wall. Without these, the sprue and
  // vents can CSG-subtract through the side of the mold — producing visible
  // "pour hole drilled through the side" artifacts on cylinder molds, and
  // sometimes a degenerate empty manifold after the subtract.
  //
  // Biased asymmetric: the sprue gets a bigger safety wall (0.5× wall) than
  // vents (0.3× wall) because the sprue is the larger hole and the visible
  // one — a small vent punching a tiny scar near an extremity is more
  // forgivable than the pour spout doing the same. These ratios are
  // empirical: large enough to avoid visible wall breakouts on curved
  // cylinders at the default WALL_THICKNESS_RATIO, small enough that
  // channels still land near the part's actual thickest section and
  // extremities on typical geometry.
  const sprueMargin = sprueTopRadius + wallThickness * 0.5;
  const ventMargin = ventRadius + wallThickness * 0.3;

  const crossSprue = !!options.sprueOverride && !!options.sprueAxis && options.sprueAxis !== axis;

  // Cross-axis mode skips the legacy channel computation (and its vents).
  const channels = crossSprue ? undefined : computeChannelPositionsForEnvelope(
    envelope, boundingBox, splitPos, geometry,
    { sprueMargin, ventMargin },
    cutAngle,
    options.sprueOverride ? { sprueOverride: options.sprueOverride } : {},
  );

  // Guard against degenerate sprue heights. If the parting plane is pushed
  // all the way to the top of the bbox (offset ≈ 1), sprueHeight shrinks to
  // just wallThickness — and if it ever drops below a quarter of that, the
  // tapered cylinder becomes numerically unstable and the subtract can
  // collapse the top half to an empty manifold. Skip channels in that case
  // rather than produce a useless mold. Users get a clear "move the parting
  // plane" hint via the EmptyManifoldError surfaced from manifoldToGeometry
  // if the split is even more extreme than that.
  const MIN_CHANNEL_HEIGHT = wallThickness * 0.25;
  const channelsViable = !!channels && channels.sprueHeight >= MIN_CHANNEL_HEIGHT;

  if (channels && channelsViable) {
    // Sprue: tapered cylinder — wider at pour end, narrower at cavity
    const sprue = Manifold.cylinder(
      channels.sprueHeight,
      sprueGateRadius,
      sprueTopRadius,
      24,
    ).rotate(channels.rotation).translate(channels.spruePos);

    topResult = topResult.subtract(sprue);

    // Vent holes at extremities and high points
    for (const ventPos of ventsOff ? [] : channels.ventPositions) {
      // With a vent depth set, seat the vent on the cavity (see seatVent);
      // otherwise the legacy full-height vent from the parting plane.
      const seat = options.ventDepthMm === undefined
        ? { pos: ventPos, length: channels.sprueHeight }
        : seatVent(
            cleanGeometry, ventPos, axisIdx, channels.spruePos, ventRadius,
            options.ventDepthMm, channels.spruePos[axisIdx] + channels.sprueHeight,
          );
      if (!seat) continue;
      const vent = Manifold.cylinder(
        seat.length,
        ventRadius,
        ventTopRadius,
        12,
      ).rotate(channels.rotation).translate(seat.pos);

      topResult = topResult.subtract(vent);
    }

    if (options.wickHolder) {
      const holder = buildWickHolder(Manifold, {
        topRadius: sprueTopRadius,
        maxThickness: channels.sprueHeight,
        wallThickness,
        centerFor: (h) => {
          const c: [number, number, number] = [...channels.spruePos];
          c[axisIdx] += channels.sprueHeight - HOLDER_RECESS_MM - h / 2;
          return c;
        },
        rotation: channels.rotation,
      });
      // Added AFTER the sprue is subtracted so it isn't cut away.
      const clipped = holder && clipHolderToShell(holder, fullBox);
      if (clipped) topResult = topResult.add(clipped);
    }
  }

  // ── Sprue along a different axis than the cut (on the parting plane) ──
  if (crossSprue) {
    const sprueAxis = options.sprueAxis!;
    const sIdx = sprueAxis === 'x' ? 0 : sprueAxis === 'y' ? 1 : 2;
    const lA = (axisIdx + 1) % 3;
    const lB = (axisIdx + 2) % 3;
    // Of the override's two lateral coords, the one along the sprue axis is
    // meaningless here; the other is the free coordinate.
    const fIdx = lA === sIdx ? lB : lA;
    const fRaw = lA === fIdx ? options.sprueOverride!.a : options.sprueOverride!.b;
    const fLo = envelope.moldMin.getComponent(fIdx) + sprueMargin;
    const fHi = envelope.moldMin.getComponent(fIdx) + envelope.moldSize.getComponent(fIdx) - sprueMargin;
    const fVal = Math.min(Math.max(fRaw, fLo), Math.max(fLo, fHi));

    // Sprue direction: the sprue axis projected onto the seam, so the channel
    // lies IN the plane even when the cut is tilted (axis-aligned otherwise).
    const n = plane.normal as [number, number, number];
    const dir: [number, number, number] = [0, 0, 0];
    dir[sIdx] = 1;
    if (cutAngle !== 0) {
      const dot = n[sIdx];
      for (let i = 0; i < 3; i++) dir[i] -= dot * n[i];
      const len = Math.hypot(dir[0], dir[1], dir[2]);
      for (let i = 0; i < 3; i++) dir[i] /= len;
    }

    // A point on the seam at the free coordinate (any s works; use the middle).
    const midS = (boundingBox.min.getComponent(sIdx) + boundingBox.max.getComponent(sIdx)) / 2;
    const p0: [number, number, number] = [0, 0, 0];
    p0[sIdx] = midS;
    p0[fIdx] = fVal;
    p0[axisIdx] = (plane.originOffset - n[sIdx] * midS - n[fIdx] * fVal) / n[axisIdx];

    const tHit = topHitAlongRay(cleanGeometry, p0, dir);
    if (tHit === null) {
      throw new Error(
        `The sprue line along ${sprueAxis.toUpperCase()} does not touch the part at the ` +
        `custom position. Move the sprue position over the model, or change the cut position.`,
      );
    }

    const outerFace = envelope.moldMin.getComponent(sIdx) + envelope.moldSize.getComponent(sIdx);
    // Start a little inside the surface so the channel opens into the cavity.
    const tStart = Math.max(
      tHit - sprueGateRadius,
      (envelope.moldMin.getComponent(sIdx) - p0[sIdx]) / dir[sIdx],
    );
    const start: [number, number, number] = [
      p0[0] + dir[0] * tStart, p0[1] + dir[1] * tStart, p0[2] + dir[2] * tStart,
    ];
    const height = (outerFace - start[sIdx]) / dir[sIdx];
    const rotation = cutAngle === 0 ? getRotationForAxis(sprueAxis) : rotationForDirection(dir);

    // A sprue angled off the face normal has a slanted end cap; extend it so the
    // cap clears the outer face everywhere (else a thin wedge of wall is left
    // behind, which can come loose). Same taper, just longer.
    const extra = cutAngle === 0
      ? 0
      : sprueTopRadius * Math.sqrt(1 - dir[sIdx] ** 2) / dir[sIdx] + 0.5;
    const topR = sprueTopRadius + ((sprueTopRadius - sprueGateRadius) / height) * extra;
    const sprue = Manifold.cylinder(height + extra, sprueGateRadius, topR, 24)
      .rotate(rotation).translate(start);
    topResult = topResult.subtract(sprue);
    bottomResult = bottomResult.subtract(sprue);

    // Vents: reuse the normal placement logic in a frame whose "up" is the
    // sprue direction. Seed the cut at mid-height of the part along that axis.
    const sprueLat: [number, number, number] = [...start];
    const ventPlan = computeChannelPositionsForEnvelope(
      { ...envelope, axis: sprueAxis }, boundingBox, midS, geometry,
      { sprueMargin, ventMargin }, 0,
      { sprueOverride: { a: sprueLat[(sIdx + 1) % 3], b: sprueLat[(sIdx + 2) % 3] } },
    );
    if (!ventsOff && ventPlan.sprueHeight >= MIN_CHANNEL_HEIGHT) {
      for (const ventPos of ventPlan.ventPositions) {
        // Drop vents that would land outside the real (parting-axis) shell,
        // e.g. outside a cylindrical mold's circle.
        const [cA, cB] = clampToMoldInterior(ventPos[lA], ventPos[lB], envelope, ventMargin);
        if (Math.abs(cA - ventPos[lA]) > 1e-6 || Math.abs(cB - ventPos[lB]) > 1e-6) continue;
        const seat = options.ventDepthMm === undefined
          ? { pos: ventPos, length: ventPlan.sprueHeight }
          : seatVent(
              cleanGeometry, ventPos, sIdx, start, ventRadius, options.ventDepthMm,
              ventPlan.spruePos[sIdx] + ventPlan.sprueHeight,
            );
        if (!seat) continue;
        // Vents here can straddle the seam; turn the 12-gon half a step so no
        // vertex edge lies exactly in the parting plane.
        const vent = Manifold.cylinder(
          // +0.5 mm so the vent's end cap clears the outer face (no coplanar sliver).
          seat.length + 0.5, ventRadius, ventTopRadius, 12,
        ).rotate([0, 0, 15]).rotate(ventPlan.rotation).translate(seat.pos);
        topResult = topResult.subtract(vent);
        bottomResult = bottomResult.subtract(vent);
      }
    }

    if (options.wickHolder) {
      const holder = buildWickHolder(Manifold, {
        // A tilted sprue's opening in the face plane is an ellipse, stretched by 1/cos.
        topRadius: sprueTopRadius / dir[sIdx],
        maxThickness: outerFace - start[sIdx],
        wallThickness,
        centerFor: (h) => {
          // Point on the (possibly tilted) sprue centreline, just under the face.
          const t = (outerFace - HOLDER_RECESS_MM - h / 2 - start[sIdx]) / dir[sIdx];
          return [start[0] + dir[0] * t, start[1] + dir[1] * t, start[2] + dir[2] * t];
        },
        rotation: getRotationForAxis(sprueAxis),
      });
      const clipped = holder && clipHolderToShell(holder, fullBox);
      if (clipped) {
        // The seam runs through the holder; each half keeps its own side.
        const [above, below] = clipped.splitByPlane(n, plane.originOffset);
        topResult = topResult.add(above);
        bottomResult = bottomResult.add(below);
      }
    }
    topResult = dropSlivers(Manifold, topResult);
    bottomResult = dropSlivers(Manifold, bottomResult);
  }

  // ── Additional sequential cuts ──
  //
  // After the primary plane has been applied (and sprue/pins/vents added),
  // each additional plane cuts every existing piece into two. Pieces that
  // lie fully on one side of a plane are returned intact rather than
  // producing an empty manifold — splitByPlane returns [whole, empty] or
  // [empty, whole] in those cases, and we filter empties out.
  //
  // Why this happens AFTER sprue/pin work, not before: the sprue and pins
  // are physically anchored to the primary parting surface. Splitting first
  // would leave additional pieces with no clear "top" to attach features
  // to, and would change the meaning of "top half" mid-pipeline. By doing
  // primary-plus-features first, the sequential cuts become a pure topology
  // operation on already-finished mold geometry.
  let pieces: any[] = [topResult, bottomResult];

  if (options.additionalPlanes && options.additionalPlanes.length > 0) {
    for (const plane of options.additionalPlanes) {
      const planeAngle = ENABLE_OBLIQUE_PLANES ? clampCutAngle(plane.cutAngle ?? 0) : 0;
      const planeEq = getPlaneEquation(
        [bboxMin.x, bboxMin.y, bboxMin.z],
        [bboxMax.x, bboxMax.y, bboxMax.z],
        plane.axis, plane.offset, planeAngle,
      );

      const next: any[] = [];
      for (const piece of pieces) {
        const [above, below] = piece.splitByPlane(
          planeEq.normal as [number, number, number],
          planeEq.originOffset,
        );
        // splitByPlane always returns two manifolds. When the plane misses
        // the piece entirely, one of them is empty (zero triangles). We
        // skip empties — they'd serialize as zero-vertex BufferGeometries
        // and render as nothing, which is a far worse UX than just keeping
        // the original piece intact when the plane doesn't bisect it.
        const aboveMesh = above.getMesh();
        const belowMesh = below.getMesh();
        if (aboveMesh.triVerts.length > 0) next.push(above);
        if (belowMesh.triVerts.length > 0) next.push(below);

        // Defensive: if BOTH sides came back empty (shouldn't happen for a
        // non-empty input but Manifold can produce surprises on degenerate
        // inputs), keep the original piece so we don't silently drop it.
        if (aboveMesh.triVerts.length === 0 && belowMesh.triVerts.length === 0) {
          next.push(piece);
        }
      }
      pieces = next;
    }
  }

  // Convert all pieces to BufferGeometries. manifoldToGeometry throws an
  // EmptyManifoldError for zero-tri inputs — but we filtered those above,
  // so any throw here is a real failure (e.g. CSG collapsed the primary
  // halves) that should propagate.
  const pieceGeos = pieces.map(p => manifoldToGeometry(p));

  return { pieces: pieceGeos, repairs };
}

/**
 * Auto-detect the best parting plane by analyzing the geometry.
 *
 * Scoring philosophy (changed 2026-05: undercut-aware).
 * Experienced mold-makers choose a parting plane primarily to AVOID
 * undercuts — geometry that locks the part into the mold so you physically
 * can't pull it out without destroying the part or the mold. A perfectly
 * balanced 50/50 split through a shape with lock-in is worse than a lopsided
 * split that demolds cleanly. So the TRUE-undercut fraction is a heavily-
 * weighted PENALTY; balance, centeredness, axis preference, and extent only
 * decide between planes of similar demoldability.
 *
 * "True undercut" here means draftAnalysis.undercutFraction — faces pointing
 * back toward the mold (score < 0), NOT the vertical silhouette walls that
 * every convex shape has. That distinction matters: using the heatmap's red
 * bucket (which includes silhouette walls) would penalize convex shapes for
 * their unavoidable parting-line edges and pick bizarre thin-axis splits.
 * For a convex part undercutFraction is 0 on every axis, so scoring cleanly
 * falls back to the original balance/extent heuristic.
 *
 * Cost: O(candidates × triangles). 57 candidates (3 axes × 19 offsets) each
 * do one full face-classification pass. This runs on a button click, not a
 * slider drag, so a few hundred ms on a large mesh is acceptable.
 *
 * Pure function — no CSG, no WASM. Fast enough to stay on the main thread.
 */
export async function autoDetectPlane(
  geometry: THREE.BufferGeometry,
): Promise<{ axis: Axis; offset: number }> {
  geometry.computeBoundingBox();
  const bbox = geometry.boundingBox!;
  const bboxSize = new THREE.Vector3();
  bbox.getSize(bboxSize);

  const positions = geometry.attributes.position.array;
  const vertCount = positions.length / 3;

  let bestAxis: Axis = 'z';
  let bestOffset = 0.5;
  let bestScore = -Infinity;

  const axes: Axis[] = ['x', 'y', 'z'];
  const steps = 20;

  for (const axis of axes) {
    const axisIdx = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
    const min = bbox.min.getComponent(axisIdx);
    const max = bbox.max.getComponent(axisIdx);
    const range = max - min;

    for (let s = 1; s < steps; s++) {
      const offset = s / steps;
      const splitVal = min + range * offset;

      // Count vertices above and below
      let above = 0;
      let below = 0;
      for (let i = 0; i < vertCount; i++) {
        const v = positions[i * 3 + axisIdx];
        if (v >= splitVal) above++;
        else below++;
      }

      // ── True-undercut analysis (the dominant signal) ──
      // Fraction of faces that genuinely lock the part into this mold half
      // (score < 0 — pointing back toward the mold). Excludes vertical
      // silhouette walls. 0 for any convex shape, so convex parts fall back
      // to the balance/extent heuristic below. cutAngle=0 here: auto-detect
      // only proposes axis-aligned planes; the user tilts afterward with the
      // Cut Angle slider.
      const undercut = undercutFraction(geometry, axis, offset, bbox, 0);

      // Balance (50/50 split is ideal) — a tie-breaker, not the driver.
      const total = above + below;
      const balance = 1 - Math.abs(above - below) / total;

      // Penalize extreme positions
      const centeredness = 1 - Math.abs(offset - 0.5) * 2;

      // Slight preference for Z axis (conventional mold orientation)
      const axisPref = axis === 'z' ? 0.05 : 0;

      // Prefer the axis with the largest extent (more room for the mold)
      const extentNorm = range / Math.max(bboxSize.x, bboxSize.y, bboxSize.z);

      // The undercut PENALTY dominates at weight 3.0: even a few percent of
      // locking faces (0.03 × 3 = 0.09) outweighs the whole base heuristic
      // (balance + centeredness + axisPref + extent sum to <1.0 and are
      // typically near-equal across axes for a given shape). This makes
      // lock-in avoidance the deciding factor whenever it's present, while
      // leaving convex shapes (undercut=0) to the original balance logic.
      const base =
        balance * 0.6 +
        centeredness * 0.2 +
        axisPref +
        extentNorm * 0.15;
      const score = base - undercut * 3.0;

      if (score > bestScore) {
        bestScore = score;
        bestAxis = axis;
        bestOffset = offset;
      }
    }
  }

  return { axis: bestAxis, offset: bestOffset };
}
