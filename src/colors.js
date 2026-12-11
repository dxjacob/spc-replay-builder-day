// SPC probabilistic outlook colours. The palette is shared, but tornado and
// wind/hail use it at different percentages (wind 15% is yellow, tornado 15% red).
const PALETTE = ['#66A366', '#9D4E15', '#FFE066', '#E06666', '#EE99EE', '#912CEE', '#104E8B'];

export const LEVELS = {
  torn: [2, 5, 10, 15, 30, 45, 60],
  wind: [5, 15, 30, 45, 60],
  hail: [5, 15, 30, 45, 60],
};

const OFFSET = { torn: 0, wind: 1, hail: 1 };

export const REPORT_COLOR = { torn: '#E5383B', wind: '#2F6FED', hail: '#1E9E5A' };

export const HAZARD_NAME = { torn: 'Tornado', wind: 'Wind', hail: 'Hail' };

export const NONE_COLOR = '#C7C7CC';

export function dnColor(dn, hazard) {
  const levels = LEVELS[hazard];
  let idx = -1;
  levels.forEach((l, i) => dn >= l && (idx = i));
  return idx < 0 ? NONE_COLOR : PALETTE[idx + OFFSET[hazard]];
}
