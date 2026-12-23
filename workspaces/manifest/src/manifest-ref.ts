import type { Manifest, ManifestEntry } from './manifest.ts';

/**
 * A reference of a manifest, read by its form: `Name` an object of the same package,
 * `ns.Name` an object of another namespace by its FQN, `@package/Name` an object of another
 * package that has no FQN; a `parent` may give it type arguments (`@acme/kit/Base<Client>`), which
 * are no part of the reference. Anything else (a call, a type written as a string) is no
 * reference: an expression kept as it is written.
 */
export type ParsedRef =
  | {
      /** An object of the package the manifest describes: `OrderDto`. */
      readonly kind: 'local';
      readonly name: string;
      /** The type arguments a `parent` gives it, as written: `Client` of `Base<Client>`. */
      readonly typeArguments?: string;
    }
  | {
      /** An object of another namespace: `leyyo.core.BadRequestError`. */
      readonly kind: 'fqn';
      readonly fqn: string;
      /** The last part of the FQN, which is the name of the object: `BadRequestError`. */
      readonly name: string;
      readonly typeArguments?: string;
    }
  | {
      /** An object of another package without an FQN: `@leyyo/core/testing/TestStage`. */
      readonly kind: 'package';
      /** The npm name of the package: `@leyyo/core`. */
      readonly package: string;
      /** The module it is imported from, the subpath kept: `@leyyo/core/testing`. */
      readonly module: string;
      /** What follows the last `/`: the exported name, `default` for a default export. */
      readonly name: string;
      readonly typeArguments?: string;
    }
  | {
      /** No reference: `PartialType(OrderDto)`, `'unknown'`, `HttpList.type(OrderDto)`. */
      readonly kind: 'expression';
      readonly text: string;
    };

/** What a reference names, found over the manifests at hand. */
export interface ResolvedRef {
  /** The name of the object in its package. */
  readonly name: string;
  /** The package that defines it; missing for an FQN no manifest at hand defines. */
  readonly package?: string;
  /** Its FQN: of the reference, else of the entry found. */
  readonly fqn?: string;
  /** The manifest of its package, when it is at hand. */
  readonly manifest?: Manifest;
  /** Its entry there; missing for a class that is no entry (a base class without a role). */
  readonly entry?: ManifestEntry;
}

/** A call written as a parent: `EntityApi(Product)`. */
export interface RefCall {
  /** What is called: `EntityApi`, `remoteContract.of`. */
  readonly callee: string;
  /** The arguments as written, trimmed. */
  readonly args: readonly string[];
}

/** An object a reference is compared with. */
export interface RefTarget {
  /** The package that defines it. */
  readonly package: string;
  /** Its name there. */
  readonly name: string;
  /** Its FQN, when it has or may get one. */
  readonly fqn?: string;
}

/**
 * The one reader of the references of a manifest: `parent` of an entry and of a usage,
 * `input` / `output` / `throws` of a route, `input` / `output` of a GraphQL operation, `contract`,
 * `input` of a handler and `target` of an entity relation. `fields[].type` is a type expression
 * with its own reader (`leyyo fill`).
 */
export interface ManifestRef {
  /**
   * Reads a value by its form: with a `/` a package reference, else with a `.` an FQN, else a
   * local name; a value that is none of them is an expression. Type arguments after it
   * (`<...>` to the end) are answered apart.
   */
  parse(value: string): ParsedRef;
  /**
   * The name of the object a value names, for a listing: `BadRequestError` of
   * `leyyo.core.BadRequestError`, `Kafka` of `kafkajs/Kafka`; an expression as it is written.
   */
  nameOf(value: string): string;
  /** The package of a module: `@leyyo/server/testing` → `@leyyo/server`, `kafkajs/x` → `kafkajs`. */
  packageOf(module: string): string;
  /** Whether a module specifier names a file of the package itself (`./a`, `#lib/a`, `@/a`). */
  isOwnModule(module: string): boolean;
  /** The reference of `name` exported by `module`, for a target without an FQN. */
  ofPackage(module: string, name: string): string;
  /**
   * What `value`, written in the manifest `home`, names: a local name in `home`, an FQN in the
   * manifest that defines it (`home` and `others`), a package reference in the manifest of that
   * package. `undefined` for an expression and a missing value.
   */
  resolve(
    value: string | undefined,
    home: Manifest,
    others?: readonly Manifest[],
  ): ResolvedRef | undefined;
  /** Whether two resolved references name the same object: the same FQN, or package and name. */
  isSame(a: ResolvedRef | undefined, b: ResolvedRef | undefined): boolean;
  /** Whether `value`, written in the manifest `home`, names `target`. */
  names(value: string | undefined, home: Manifest, target: RefTarget): boolean;
  /** The call a value is written as, `undefined` for anything else. */
  callOf(value: string | undefined): RefCall | undefined;
}

const NAME = String.raw`[A-Za-z_$][\w$]*`;
const LOCAL = new RegExp(`^${NAME}$`);
const FQN = new RegExp(String.raw`^[A-Za-z_$][\w$-]*(?:\.[A-Za-z_$][\w$-]*)+$`);
/** A module (`@scope/name`, `name`, `node:fs`, each with a subpath), `/`, and the exported name. */
const PACKAGE = new RegExp(String.raw`^(@[\w.-]+\/)?[\w.:-]+(?:\/[\w.-]+)*\/(${NAME})$`);
const CALL = /^([\w$.]+)\s*\(([\s\S]*)\)$/;
/** The starts of a module specifier that stays inside the package. */
const OWN_STARTS: readonly string[] = ['.', '/', '#', '~', '@/'];

class ManifestRefImpl implements ManifestRef {
  parse(value: string): ParsedRef {
    const whole = value.trim();
    const open = whole.indexOf('<');
    if (open > 0 && whole.endsWith('>')) {
      // A reference has no `<`: the first one starts the type arguments of a parent.
      const parsed = this._parse(whole.slice(0, open).trimEnd(), value);
      return parsed.kind === 'expression'
        ? parsed
        : { ...parsed, typeArguments: whole.slice(open + 1, -1).trim() };
    }
    return this._parse(whole, value);
  }

  /** Reads `text`, a value without type arguments; `value` is what an expression keeps. */
  private _parse(text: string, value: string): ParsedRef {
    if (text.includes('/')) {
      const found = PACKAGE.exec(text);
      const name = found?.[2];
      if (name === undefined) {
        return { kind: 'expression', text: value };
      }
      const module = text.slice(0, text.length - name.length - 1);
      return { kind: 'package', package: this.packageOf(module), module, name };
    }
    if (LOCAL.test(text)) {
      return { kind: 'local', name: text };
    }
    if (FQN.test(text)) {
      return { kind: 'fqn', fqn: text, name: text.slice(text.lastIndexOf('.') + 1) };
    }
    return { kind: 'expression', text: value };
  }

  nameOf(value: string): string {
    const parsed = this.parse(value);
    return parsed.kind === 'expression' ? parsed.text : parsed.name;
  }

  packageOf(module: string): string {
    const parts = module.split('/');
    return module.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? module);
  }

  isOwnModule(module: string): boolean {
    return OWN_STARTS.some((s) => module.startsWith(s));
  }

  ofPackage(module: string, name: string): string {
    return `${module}/${name}`;
  }

  resolve(
    value: string | undefined,
    home: Manifest,
    others: readonly Manifest[] = [],
  ): ResolvedRef | undefined {
    if (value === undefined) {
      return undefined;
    }
    const parsed = this.parse(value);
    switch (parsed.kind) {
      case 'expression':
        return undefined;
      case 'local':
        return this._inManifest(home, parsed.name);
      case 'fqn': {
        for (const manifest of [home, ...others]) {
          const entry = manifest.entries.find((e) => e.fqn === parsed.fqn);
          if (entry !== undefined) {
            return {
              name: entry.name,
              package: manifest.package.name,
              fqn: parsed.fqn,
              manifest,
              entry,
            };
          }
        }
        return { name: parsed.name, fqn: parsed.fqn };
      }
      case 'package': {
        const manifest = [home, ...others].find((m) => m.package.name === parsed.package);
        return manifest === undefined
          ? { name: parsed.name, package: parsed.package }
          : this._inManifest(manifest, parsed.name);
      }
    }
  }

  isSame(a: ResolvedRef | undefined, b: ResolvedRef | undefined): boolean {
    if (a === undefined || b === undefined) {
      return false;
    }
    if (a.fqn !== undefined && b.fqn !== undefined) {
      return a.fqn === b.fqn;
    }
    return a.package !== undefined && a.package === b.package && a.name === b.name;
  }

  names(value: string | undefined, home: Manifest, target: RefTarget): boolean {
    return this.isSame(this.resolve(value, home), target);
  }

  callOf(value: string | undefined): RefCall | undefined {
    const found = value === undefined ? null : CALL.exec(value.trim());
    const callee = found?.[1];
    if (callee === undefined) {
      return undefined;
    }
    const args: string[] = [];
    let depth = 0;
    let current = '';
    for (const char of found?.[2] ?? '') {
      if (char === ',' && depth === 0) {
        args.push(current.trim());
        current = '';
        continue;
      }
      depth += '([{<'.includes(char) ? 1 : ')]}>'.includes(char) ? -1 : 0;
      current += char;
    }
    if (current.trim() !== '') {
      args.push(current.trim());
    }
    return { callee, args };
  }

  /** The object `name` of a manifest: its entry when it has one, with its FQN. */
  private _inManifest(manifest: Manifest, name: string): ResolvedRef {
    const named = manifest.entries.filter((e) => e.name === name);
    const entry = named.find((e) => e.fqn !== undefined) ?? named[0];
    return {
      name,
      package: manifest.package.name,
      ...(entry?.fqn === undefined ? {} : { fqn: entry.fqn }),
      manifest,
      ...(entry === undefined ? {} : { entry }),
    };
  }
}

/** Reads the references of a manifest. */
export const manifestRef: ManifestRef = new ManifestRefImpl();
