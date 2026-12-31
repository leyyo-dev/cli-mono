import type { PackageJsonFile } from './package-json.ts';

/** The type keywords of what is published and coded against (the leyyo rule `key`). */
const COMPONENTS: readonly string[] = [
  'x-be-component',
  'x-nj-component',
  'x-js-component',
  'x-ng-component',
];
/** The type keywords of what the Angular CLI builds: never `leyyo build`. */
const ANGULAR: readonly string[] = ['x-ng-app', 'x-ng-component'];
/** The type keywords of a service on Node.js. */
const SERVICES: readonly string[] = ['x-bare-app', 'x-nest-app'];
/** The other types: a front-end application, a monorepo, a static website. */
const OTHERS: readonly string[] = ['x-ng-app', 'x-monorepo', 'x-site'];

/** What a package is, by the type keyword of its package.json: one answer for every command. */
export interface PackageTypes {
  /** Every type keyword, in the order messages list them. */
  readonly all: readonly string[];
  /** The type keywords of a component. */
  readonly components: readonly string[];
  /** The type keywords of a service. */
  readonly services: readonly string[];
  /** Whether the package is a component. */
  isComponent(json: PackageJsonFile): boolean;
  /**
   * Whether the package is an Angular one: the Angular CLI builds it, so it has no manifest and no
   * generated files of leyyo.
   */
  isAngular(json: PackageJsonFile): boolean;
  /**
   * Whether the package is a service: its keyword says so or, in a package without a type keyword
   * (the leyyo keywords are leyyo's own, a user's project need not have one), it is no monorepo
   * and exports nothing (`exports`, `types`, `main`).
   */
  isApplication(json: PackageJsonFile): boolean;
}

class PackageTypesImpl implements PackageTypes {
  readonly all = [...COMPONENTS, ...SERVICES, ...OTHERS];
  readonly components = COMPONENTS;
  readonly services = SERVICES;

  isComponent(json: PackageJsonFile): boolean {
    return this._has(json, COMPONENTS);
  }

  isAngular(json: PackageJsonFile): boolean {
    return this._has(json, ANGULAR);
  }

  isApplication(json: PackageJsonFile): boolean {
    if (this._has(json, SERVICES)) {
      return true;
    }
    const isUntyped = !this._has(json, this.all) && json.name?.startsWith('@leyyo/') !== true;
    return (
      isUntyped &&
      json.workspaces === undefined &&
      json.exports === undefined &&
      json.types === undefined &&
      json.main === undefined
    );
  }

  private _has(json: PackageJsonFile, types: readonly string[]): boolean {
    const keywords: unknown = json.keywords;
    return Array.isArray(keywords) && keywords.some((k) => types.includes(String(k)));
  }
}

/** What a package is. */
export const packageTypes: PackageTypes = new PackageTypesImpl();
