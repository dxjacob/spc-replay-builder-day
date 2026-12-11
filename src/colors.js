// Risk colours. SPC's escalation (green, brown, yellow, red, magenta, purple,
// blue) pushed to vivid, saturated tones so they glow on the dark map.
// Tornado and wind/hail use the ramp at different percentages, as SPC does
// (wind 15% is yellow, tornado 15% is red).
const RAMP = ['#34E07A', '#E0873A', '#FFE14D', '#FF4757', '#FF4FD8', '#A55CFF', '#4DA3FF'];

export const LEVELS = {
  torn: [2, 5, 10, 15, 30, 45, 60],
  wind: [5, 15, 30, 45, 60],
  hail: [5, 15, 30, 45, 60],
  cat: [2, 3, 4, 5, 6, 8],
};

const CAT = {
  2: { label: 'TSTM', name: 'Thunderstorms', color: '#8FF0B4' },
  3: { label: 'MRGL', name: 'Marginal', color: '#1FB85E' },
  4: { label: 'SLGT', name: 'Slight', color: '#FFE14D' },
  5: { label: 'ENH', name: 'Enhanced', color: '#FF9A3D' },
  6: { label: 'MDT', name: 'Moderate', color: '#FF4757' },
  8: { label: 'HIGH', name: 'High', color: '#FF4FD8' },
};

const OFFSET = { torn: 0, wind: 1, hail: 1 };

export const HAZARDS = ['torn', 'wind', 'hail', 'cat'];
export const HAZARD_NAME = { torn: 'Tornado', wind: 'Wind', hail: 'Hail', cat: 'Overall' };
export const REPORT_COLOR = { torn: '#FF5A6E', wind: '#5AB0FF', hail: '#4CF0A0' };
export const NONE_COLOR = '#3A4152';

/** Colour for the highest level at or below `dn`. */
export function dnColor(dn, hazard) {
  if (hazard === 'cat') {
    let c = null;
    for (const l of LEVELS.cat) if (dn >= l) c = CAT[l].color;
    return c ?? NONE_COLOR;
  }
  let idx = -1;
  LEVELS[hazard].forEach((l, i) => dn >= l && (idx = i));
  return idx < 0 ? NONE_COLOR : RAMP[idx + OFFSET[hazard]];
}

/** Step of `dn` on its hazard's ladder: 0 for the lightest zone, -1 below it. */
export function dnRank(dn, hazard) {
  let idx = -1;
  LEVELS[hazard].forEach((l, i) => dn >= l && (idx = i));
  return idx;
}

/** Short label for a level: "15%" or "ENH". */
export function dnLabel(dn, hazard) {
  return hazard === 'cat' ? CAT[dn]?.label ?? String(dn) : `${dn}%`;
}

export function catName(dn) {
  return CAT[dn]?.name ?? '';
}
