/** A semver version split into its parts. */
export interface Semver {
  readonly numbers: readonly [number, number, number];
  readonly pre: readonly string[];
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/;

/**
 * The parts of a semver version; `undefined` when it is not one.
 * @see Semantic Versioning 2.0 2
 */
export function parseSemver(version: string): Semver | undefined {
  const match = SEMVER.exec(version);
  if (match === null) {
    return undefined;
  }
  return {
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] === undefined ? [] : match[4].split('.'),
  };
}

/**
 * Semver precedence: above 0 when `a` is greater. The one
 * comparison of the commit guard, `bump`, `update`, the ledgers and the floors.
 * @see Semantic Versioning 2.0 11
 */
export function compareSemver(a: string, b: string): number {
  const [x, y] = [parseSemver(a), parseSemver(b)];
  if (x === undefined || y === undefined) {
    return a.localeCompare(b, 'en');
  }
  for (let index = 0; index < 3; index++) {
    const d = (x.numbers[index] ?? 0) - (y.numbers[index] ?? 0);
    if (d !== 0) {
      return d;
    }
  }
  if (x.pre.length === 0 || y.pre.length === 0) {
    return y.pre.length - x.pre.length;
  }
  for (let index = 0; index < Math.max(x.pre.length, y.pre.length); index++) {
    const [left, right] = [x.pre[index], y.pre[index]];
    if (left === undefined || right === undefined) {
      return left === undefined ? -1 : 1;
    }
    if (left === right) {
      continue;
    }
    const [isLeftNumber, isRightNumber] = [/^\d+$/.test(left), /^\d+$/.test(right)];
    if (isLeftNumber && isRightNumber) {
      return Number(left) - Number(right);
    }
    if (isLeftNumber !== isRightNumber) {
      return isLeftNumber ? -1 : 1;
    }
    return left < right ? -1 : 1;
  }
  return 0;
}
