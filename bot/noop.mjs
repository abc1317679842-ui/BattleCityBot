// Baseline bot: do nothing. Contract: decide(state) → {dir:-1|0|1|2|3, fire:bool}
export function decide() { return { dir: -1, fire: false }; }