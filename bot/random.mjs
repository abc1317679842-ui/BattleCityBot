// Baseline bot: seeded random actions (own LCG, independent of game RNG).
let r = null;
export function init(seed) {
  let s = (seed ^ 0x9e3779b9) >>> 0;
  r = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}
export function decide() {
  if (!r) init(1);
  return { dir: Math.floor(r() * 5) - 1, fire: r() < 0.25 };
}