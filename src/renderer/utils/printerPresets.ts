/**
 * Printer build-volume presets for the Auto-scale-to-printer feature (roadmap #10).
 *
 * Philosophy — we show *build volumes*, not marketing specs. Vendors often quote
 * the largest axis with a star ("Up to 256mm!") — the star being that the print
 * becomes unreliable near the edge. Values below are the usable volumes most
 * users see after subtracting a conservative brim / first-layer margin.
 *
 * Deliberately small curated list, not every printer ever made. The long tail
 * lives behind the "Custom..." option — users with niche printers can type X/Y/Z
 * directly. If a printer here gets complaints, replace it with the model real
 * users asked for; don't let this list bloat into DIY-3D-printing-wiki territory.
 *
 * Source notes (current as of 2026-04):
 *   - Bambu X1C / P1S / A1 — 256³, per Bambu's spec page
 *   - Bambu A1 mini — 180³
 *   - Prusa MK4 / MK4S — 250 × 210 × 220 (Prusa's wiki)
 *   - Prusa Mini+ — 180³ (officially 180 × 180 × 180)
 *   - Prusa XL — 360³
 *   - Ender 3 V3 / S1 — 220 × 220 × 250 (Creality spec)
 *   - Elegoo Saturn 3 Ultra (resin) — 218.88 × 122.88 × 260
 *   - Elegoo Mars 5 Pro (resin) — 153.36 × 77.76 × 165
 *   - Anycubic Photon M5s (resin) — 218.88 × 122.88 × 200
 *   - Other Anycubic models — from store.anycubic.com spec pages (current lineup)
 *     and vendor/review spec sheets (legacy models); volumes rounded down.
 *
 * If any vendor updates a volume and nobody here catches it, PRs welcome.
 */

/** Broad category controls grouping in the UI — users who print on resin
 *  machines tend to ask "does this fit my Saturn?" and want the resin list,
 *  not a sea of FDM bed sizes. */
export type PrinterCategory = 'fdm' | 'resin';

export interface PrinterPreset {
  /** Stable identifier used in state + telemetry. kebab-case, no spaces. */
  id: string;
  /** Human-readable label for the dropdown. */
  label: string;
  /** FDM (filament) vs MSLA (resin). */
  category: PrinterCategory;
  /** Usable build volume in millimeters. X = width, Y = depth, Z = height. */
  volumeMm: { x: number; y: number; z: number };
}

export const PRINTER_PRESETS: readonly PrinterPreset[] = [
  // FDM — most common first (dropdown bias toward popular choices)
  { id: 'bambu-a1',        label: 'Bambu A1 / A1 mini (256 or 180)',      category: 'fdm',   volumeMm: { x: 256, y: 256, z: 256 } },
  { id: 'bambu-a1-mini',   label: 'Bambu A1 mini (180³)',                  category: 'fdm',   volumeMm: { x: 180, y: 180, z: 180 } },
  { id: 'bambu-x1c',       label: 'Bambu X1C / P1S (256³)',                category: 'fdm',   volumeMm: { x: 256, y: 256, z: 256 } },
  { id: 'prusa-mk4',       label: 'Prusa MK4 / MK4S (250×210×220)',        category: 'fdm',   volumeMm: { x: 250, y: 210, z: 220 } },
  { id: 'prusa-mini',      label: 'Prusa Mini+ (180³)',                    category: 'fdm',   volumeMm: { x: 180, y: 180, z: 180 } },
  { id: 'prusa-xl',        label: 'Prusa XL (360³)',                       category: 'fdm',   volumeMm: { x: 360, y: 360, z: 360 } },
  { id: 'ender-3',         label: 'Ender 3 V3 / S1 (220×220×250)',         category: 'fdm',   volumeMm: { x: 220, y: 220, z: 250 } },
  // Anycubic FDM — newest first. Models that share a build volume are merged
  // into one entry so the dropdown stays scannable.
  { id: 'anycubic-kobra-4',      label: 'Anycubic Kobra 4 / Kobra X (260³)',                category: 'fdm', volumeMm: { x: 260, y: 260, z: 260 } },
  { id: 'anycubic-kobra-s1',     label: 'Anycubic Kobra S1 (250³)',                         category: 'fdm', volumeMm: { x: 250, y: 250, z: 250 } },
  { id: 'anycubic-kobra-s1-max', label: 'Anycubic Kobra S1 Max (350³)',                     category: 'fdm', volumeMm: { x: 350, y: 350, z: 350 } },
  { id: 'anycubic-kobra-3',      label: 'Anycubic Kobra 3 / 3 V2 (250×250×260)',            category: 'fdm', volumeMm: { x: 250, y: 250, z: 260 } },
  { id: 'anycubic-kobra-3-max',  label: 'Anycubic Kobra 3 Max / Max V2 / Kobra 2 Max (420×420×500)', category: 'fdm', volumeMm: { x: 420, y: 420, z: 500 } },
  { id: 'anycubic-kobra-2-plus', label: 'Anycubic Kobra 2 Plus (320×320×400)',              category: 'fdm', volumeMm: { x: 320, y: 320, z: 400 } },
  { id: 'anycubic-kobra-2',      label: 'Anycubic Kobra / Neo / Go / 2 / 2 Neo / 2 Pro (220×220×250)', category: 'fdm', volumeMm: { x: 220, y: 220, z: 250 } },
  { id: 'anycubic-kobra-plus',   label: 'Anycubic Kobra Plus (300×300×350)',                category: 'fdm', volumeMm: { x: 300, y: 300, z: 350 } },
  { id: 'anycubic-kobra-max',    label: 'Anycubic Kobra Max / Chiron (400×400×450)',        category: 'fdm', volumeMm: { x: 400, y: 400, z: 450 } },
  { id: 'anycubic-vyper',        label: 'Anycubic Vyper (245×245×260)',                     category: 'fdm', volumeMm: { x: 245, y: 245, z: 260 } },
  { id: 'anycubic-mega-s',       label: 'Anycubic i3 Mega S (210×210×205)',                 category: 'fdm', volumeMm: { x: 210, y: 210, z: 205 } },
  // Resin
  { id: 'elegoo-saturn-3', label: 'Elegoo Saturn 3 Ultra (219×123×260)',   category: 'resin', volumeMm: { x: 218, y: 122, z: 260 } },
  { id: 'elegoo-mars-5',   label: 'Elegoo Mars 5 Pro (153×78×165)',        category: 'resin', volumeMm: { x: 153, y: 77,  z: 165 } },
  { id: 'anycubic-m5s',    label: 'Anycubic Photon Mono M5 / M5s (218×122×200)', category: 'resin', volumeMm: { x: 218, y: 122, z: 200 } },
  // Anycubic resin
  { id: 'anycubic-p1-max',    label: 'Anycubic Photon P1 Max (285×214×300)',                  category: 'resin', volumeMm: { x: 285, y: 214, z: 300 } },
  { id: 'anycubic-p1',        label: 'Anycubic Photon P1 / Mono M7 / M7 Pro (223×126×230)',   category: 'resin', volumeMm: { x: 223, y: 126, z: 230 } },
  { id: 'anycubic-m7-max',    label: 'Anycubic Photon Mono M7 Max / M3 Max (298×164×300)',    category: 'resin', volumeMm: { x: 298, y: 164, z: 300 } },
  { id: 'anycubic-mono-4',    label: 'Anycubic Photon Mono 4 / 4 Ultra (153×87×165)',         category: 'resin', volumeMm: { x: 153, y: 87,  z: 165 } },
  { id: 'anycubic-mono-2',    label: 'Anycubic Photon Mono 2 (143×89×165)',                   category: 'resin', volumeMm: { x: 143, y: 89,  z: 165 } },
  { id: 'anycubic-mono-4k',   label: 'Anycubic Photon Mono 4K (132×80×165)',                  category: 'resin', volumeMm: { x: 132, y: 80,  z: 165 } },
  { id: 'anycubic-m3-plus',   label: 'Anycubic Photon M3 Plus / Mono X 6K (197×122×245)',     category: 'resin', volumeMm: { x: 197, y: 122, z: 245 } },
  { id: 'anycubic-mono-x',    label: 'Anycubic Photon Mono X (192×120×245)',                  category: 'resin', volumeMm: { x: 192, y: 120, z: 245 } },
  { id: 'anycubic-m3',        label: 'Anycubic Photon M3 (163×102×180)',                      category: 'resin', volumeMm: { x: 163, y: 102, z: 180 } },
] as const;

/** Look up a preset by id. Returns undefined if the id no longer exists
 *  (e.g., we removed a preset between app versions and a stored selection
 *  points at the ghost id). Callers should treat undefined as "no selection." */
export function getPresetById(id: string | null | undefined): PrinterPreset | undefined {
  if (!id) return undefined;
  return PRINTER_PRESETS.find(p => p.id === id);
}
