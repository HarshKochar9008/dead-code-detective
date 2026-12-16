export function deadFn(depth: number): number {
  return depth === 0 ? 0 : deadFn(depth - 1);
}

export type DeadType = { unused: true };

export function viaBarrel(): number {
  return 1;
}

export function deadThroughBarrel(): number {
  return 2;
}

export function throughEntry(): number {
  return 3;
}

export function onlyTested(): number {
  return 4;
}

// onlyInComment used to be called from here.
export const separator = "-";

export function onlyInProse(): number {
  return 5;
}

export function onlyInComment(): number {
  return 6;
}

export function namedInYaml(): number {
  return 7;
}

export function namedInYamlComment(): number {
  return 8;
}
