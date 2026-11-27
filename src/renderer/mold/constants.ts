// ─────────────────────────────────────────────────────────────────────────────
// Tunables for mold generation
// ─────────────────────────────────────────────────────────────────────────────
//
// Every dimensionless ratio used during mold generation lives here so they can
// be tuned without hunting through geometry code. Values are expressed as a
// fraction of some reference dimension — usually the model's bounding-box extent
// or the wall thickness. They are NOT absolute millimetre values.
//

/** Wall thickness as a fraction of max bbox extent. Kept ratio-based because
 *  it's the scaffold that pin radius, pin inset, sprue margin, vent margin,
 *  and a handful of other tunables are derived from. Switching it to absolute
 *  mm would cascade through a dozen dependents; that's a separate refactor.
 */
export const WALL_THICKNESS_RATIO = 0.08;

/** Default clearance between mating surfaces, in mm. Changed from ratio-of-
 *  wall-thickness (roadmap #13) because casters think in absolute mm and reuse
 *  known-good values across models — scaling clearance with model size was a
 *  programmer's abstraction, not a user's mental model. 0.15 mm is the common
 *  FDM tight-fit clearance (loose enough to demold, tight enough to register).
 *  Users can dial to 0.05 mm for resin prints or 1.0 mm for rough clearance. */
export const CLEARANCE_MM = 0.15;

/** Default sprue diameter (top / pour end), in mm. Same rationale as
 *  CLEARANCE_MM — absolute mm matches how casters think. The sprue tapers
 *  narrower toward the cavity via SPRUE_TOP_MULTIPLIER (top is 2× gate).
 *  16 mm (was 10) because this fork targets candle wax: wax shrinks as it
 *  cools, so the sprue doubles as the reservoir you top off, and a wick has
 *  to pass through it. */
export const SPRUE_DIAMETER_MM = 16;

/** Wick tube bore, in mm. Fits typical flat/cored candle wicks. */
export const WICK_HOLE_DIAMETER_MM = 2.5;
/** Wall thickness of the wick tube around its bore, in mm. */
export const WICK_HUB_WALL_MM = 1.25;
/** Width of the beams joining the wick tube to the sprue wall, in mm. */
export const WICK_BEAM_WIDTH_MM = 1.5;
/** Width of the flat on top of each (roof-shaped) beam, in mm. Not a knife
 *  edge, so it still prints. */
export const WICK_BEAM_RIDGE_MM = 0.4;
/** Extra radius at the top of the wick tube beyond the bore, in mm. The tube
 *  tapers from full wall thickness at the bottom to this at the top. */
export const WICK_HUB_TOP_WALL_MM = 0.6;

/** Registration pin radius as a fraction of wall thickness. */
export const PIN_RADIUS_RATIO = 0.3;
/** Registration pin height as a fraction of wall thickness. */
export const PIN_HEIGHT_RATIO = 0.6;
/** Inset of registration pins from the bbox corners, as fraction of wall thickness. */
export const PIN_INSET_RATIO = 0.7;
/** Sprue top (pour end) radius multiplier vs. gate radius. The gate end is
 *  narrower than the top so material flows from wide to narrow (helps demolding
 *  and reduces cavity-side stress). 2:1 is a compromise between pour ergonomics
 *  (wider is better) and material waste (narrower is better). */
export const SPRUE_TOP_MULTIPLIER = 2.0;
/** Vent radius as fraction of sprue gate radius. */
export const VENT_RADIUS_RATIO = 0.35;
/** Vent taper: top/bottom radius ratio for demolding. */
export const VENT_TAPER_RATIO = 1.2;

/** Default vent diameter, in mm, when vents are switched on from the UI.
 *  Hairline on purpose: wax poured into the mold also runs up an open vent and
 *  sets as a stub on the casting, so vents are off by default and, when on,
 *  as thin as the printer can make them. Fixed-diameter vents are straight
 *  (no funnel taper). */
export const VENT_DIAMETER_MM = 0.6;

/** Default vent depth, in mm: how far a vent reaches into the cavity below the
 *  part's surface. Just enough to open into the cavity reliably. */
export const VENT_DEPTH_MM = 1;
/** Minimum spacing between vents, as fraction of lateral bbox extent. */
export const VENT_MIN_SPACING_RATIO = 0.3;
/** Max candidate vertices to sample when searching for vent positions. */
export const VENT_CANDIDATE_SAMPLE_CAP = 2000;
/** Max number of vents to place. */
export const MAX_VENTS = 4;
/** Minimum number of vents (corners are added if clustering yields fewer). */
export const MIN_VENTS = 2;
/** Vertex-merge tolerance for STL→Manifold bridge. */
export const MERGE_TOLERANCE = 1e-5;
/** Exploded-view separation as fraction of max bbox extent (used in App.tsx). */
export const EXPLODE_OFFSET_RATIO = 0.3;

// ─────────────────────────────────────────────────────────────────────────────
// Feature flags
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Oblique parting planes — roadmap #5.
 *
 * When false:
 *   • `cutAngle` is accepted everywhere in the API for forward compat, but
 *     the CSG, channel placement, draft analysis, and UI all behave exactly
 *     as before (axis-aligned cuts only). Any non-zero value is silently
 *     clamped to 0 at the edges of the pipeline. `cutAngle=0` is the only
 *     value a user can actually produce because the slider is hidden.
 *   • Lets us land the plumbing in small commits, ship to main, and exercise
 *     the data-model changes via tests without exposing a half-built feature
 *     to end users.
 *
 * When true:
 *   • The Cut Angle slider is visible in the Control Panel.
 *   • Non-zero cutAngle actually tilts the parting plane in CSG, pin
 *     placement, sprue/vent classification, and the heatmap.
 *
 * Flip once all downstream code paths are implemented and verified.
 * Search for this constant to find every gated code path.
 */
export const ENABLE_OBLIQUE_PLANES = true;

/** Dev-only logger — gated so production builds don't spam the console. */
const DEBUG = typeof import.meta !== 'undefined' && (import.meta as any).env?.DEV === true;
export const dbg = (...args: unknown[]) => { if (DEBUG) console.log(...args); };
