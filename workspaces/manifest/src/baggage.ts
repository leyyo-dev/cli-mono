import { parseType, type RefNode, type TypeNode } from '@leyyo/core';
import type { ManifestProblem } from './checks.ts';
import type { Manifest, ManifestEntry, ManifestField } from './manifest.ts';
import { manifestRef } from './manifest-ref.ts';

/** The worst case of one propagated context field in the `baggage` header, read from manifests. */
export interface BaggageFieldCount {
  /** The package that defines the field. */
  readonly package: string;
  /** The FQN of the field: the key of its entry (`leyyo.core.Call.locale`). */
  readonly key: string;
  /** The most bytes its entry takes; `undefined` when a part of the value has no bound. */
  readonly bytes: number | undefined;
  /** The part without a bound (`$`, `$[]`, `$.street`) and why; only when `bytes` is missing. */
  readonly unbounded?: { readonly path: string; readonly reason: string };
}

/**
 * The size budget of the propagated context fields counted from the manifests (cli-727), the way
 * `baggageBudget` of `@leyyo/core` counts them at start: header bytes of percent-encoded JSON,
 * bounded by `maxLength` and `maxItems` of the field's rule and, inside a DTO, by the rules of
 * its fields, against `PROPAGATION_MAX_BYTES` (4096 by default). The manifest knows only what is
 * written: a type whose size is known only at run time (a format of another package) has no
 * bound here.
 */
export interface BaggageCount {
  /** The worst case of every propagated field of the manifests, in their order. */
  sizes(manifests: readonly Manifest[]): readonly BaggageFieldCount[];
  /**
   * The worst case of one field of a rule set; `lookup` holds the manifests its types may come
   * from (DTOs, literals, enums).
   */
  sizeOf(
    field: ManifestField,
    pkg: string,
    key: string,
    lookup: readonly Manifest[],
  ): BaggageFieldCount;
  /**
   * The warnings of `leyyo doctor` on the context fields of `manifest`: a field both `pii` and
   * `propagate`, a propagated field without a bound, and the sum of the propagated fields of the
   * package and its dependencies past `maxBytes`.
   */
  problems(manifest: Manifest, deps: readonly Manifest[], maxBytes?: number): ManifestProblem[];
}

/** `PROPAGATION_MAX_BYTES` of `@leyyo/core` when it is not set. */
export const PROPAGATION_DEFAULT_MAX_BYTES = 4096;

/** `%22` twice: the quotes of a JSON text. */
const QUOTES = 6;
/** The most bytes a UTF-16 unit of a text takes, percent-encoded (`%E2%80%A8`). */
const UNIT = 9;
/** `%5B%5D` or `%7B%7D`: the brackets of a JSON array or object. */
const BRACKETS = 6;
/** `%2C` between the items of a JSON array or object. */
const COMMA = 3;
/** `%3A` between a key and its value. */
const COLON = 3;
/** `false`. */
const BOOLEAN = 5;
/** `null`. */
const NULL = 4;
/** `-9007199254740991`, the longest safe integer. */
const INTEGER = 17;
/** `-1.7976931348623157e%2B308`, the longest finite number. */
const NUMBER = 26;

/** The bytes of a value as the header writes it. */
function encodedBytes(value: unknown): number {
  // `undefined`, a function or a symbol gives `undefined`, which the lib type leaves out.
  const json = JSON.stringify(value) as string | undefined;
  return encodeURIComponent(json ?? 'null').length;
}

/** The longest date as JSON, percent-encoded. */
const DATE = Math.max(encodedBytes(new Date(8.64e15)), encodedBytes(new Date(-8.64e15)));

const TEXTS = new Set(['string', 'text', 'PlainText', 'leyyo.core.PlainText']);
const INTEGERS = new Set(['integer', 'Integer', 'leyyo.core.Integer']);
const SHAPES = new Set(['dto', 'entity', 'settings', 'config']);
const CHOICES = new Set(['literal', 'enum']);

/** The bounds a position of a value has: of the field's rule (`isDeep`), or of a DTO's field. */
interface Bounds {
  readonly maxLength?: number | undefined;
  readonly maxItems?: number | undefined;
  readonly items?: Bounds | undefined;
  readonly keys?: Bounds | undefined;
  readonly values?: Bounds | undefined;
  readonly isDeep?: boolean;
}

/** The first part found without a bound, and the DTOs on the way down. */
interface Walk {
  unbounded: { path: string; reason: string } | undefined;
  readonly seen: Set<string>;
  readonly lookup: readonly Manifest[];
  /** The manifest that writes the type being read: a name in it is one of its package first. */
  home: Manifest | undefined;
}

/** What a type names in the manifests. */
interface NamedEntry {
  readonly entry: ManifestEntry;
  readonly manifest: Manifest;
}

const NONE: Bounds = {};

/** A type expression and the `max` of its options when the whole type has them. */
interface ReadType {
  readonly node: TypeNode;
  readonly maxLength?: number;
}

class BaggageCountImpl implements BaggageCount {
  sizes(manifests: readonly Manifest[]): readonly BaggageFieldCount[] {
    return manifests.flatMap((m) =>
      m.entries
        .filter((e) => e.kind === 'asl')
        .flatMap((e) =>
          (e.fields ?? [])
            .filter((f) => f.isPropagated === true)
            .map((f) => this.sizeOf(f, m.package.name, this._keyOf(e, f), manifests)),
        ),
    );
  }

  sizeOf(
    field: ManifestField,
    pkg: string,
    key: string,
    lookup: readonly Manifest[],
  ): BaggageFieldCount {
    const walk: Walk = {
      unbounded: undefined,
      seen: new Set(),
      lookup,
      home: lookup.find((m) => m.package.name === pkg),
    };
    const read = this._read(field.type);
    if (read === undefined) {
      walk.unbounded = { path: '$', reason: 'its type cannot be read from the manifest' };
    }
    const bounds: Bounds = {
      maxLength: this._lower(field.limits?.maxLength, read?.maxLength),
      maxItems: field.limits?.maxItems,
      isDeep: true,
    };
    const value = read === undefined ? undefined : this._size(read.node, bounds, '$', walk);
    if (value === undefined || walk.unbounded !== undefined) {
      return {
        package: pkg,
        key,
        bytes: undefined,
        unbounded: walk.unbounded ?? { path: '$', reason: 'no bound' },
      };
    }
    // The key, `=`, the value and the `,` before the next entry.
    return { package: pkg, key, bytes: key.length + 1 + value + 1 };
  }

  problems(
    manifest: Manifest,
    deps: readonly Manifest[],
    maxBytes: number = PROPAGATION_DEFAULT_MAX_BYTES,
  ): ManifestProblem[] {
    const problems: ManifestProblem[] = [];
    const lookup = [manifest, ...deps];
    let hasPropagated = false;
    for (const e of manifest.entries.filter((x) => x.kind === 'asl')) {
      for (const f of e.fields ?? []) {
        if (f.isPropagated !== true) {
          continue;
        }
        hasPropagated = true;
        const key = this._keyOf(e, f);
        if (f.isPii === true) {
          problems.push({
            rule: 'leyyo.core.asl.propagate-pii',
            file: e.file,
            message: `${key} is personal data (pii) and propagated: it would go in the baggage header to every service; OpenTelemetry advises against personal data in baggage`,
          });
        }
        const size = this.sizeOf(f, manifest.package.name, key, lookup);
        if (size.bytes === undefined) {
          problems.push({
            rule: 'leyyo.core.propagation.unbounded',
            file: e.file,
            message: `${key} is propagated without a bound at ${size.unbounded?.path ?? '$'}: ${size.unbounded?.reason ?? 'no bound'}; give it maxLength or maxItems`,
          });
        }
      }
    }
    if (!hasPropagated) {
      return problems;
    }
    const sizes = this.sizes(lookup);
    const total = sizes.reduce((sum, s) => sum + (s.bytes ?? 0), 0);
    if (total > maxBytes) {
      const file = manifest.entries.find((x) => x.kind === 'asl')?.file ?? 'src';
      problems.push({
        rule: 'leyyo.core.propagation.over-budget',
        file,
        message: `the propagated context fields of the package and its dependencies take up to ${String(total)} bytes of the baggage header, past PROPAGATION_MAX_BYTES ${String(maxBytes)}: ${sizes.map((s) => `${s.key}: ${String(s.bytes ?? 0)}`).join(', ')}`,
      });
    }
    return problems;
  }

  private _keyOf(entry: ManifestEntry, field: ManifestField): string {
    return field.propagation?.key ?? `${entry.fqn ?? entry.name}.${field.name}`;
  }

  /** The type of a field, with the `max` of options the whole type carries (`PlainText<{ max: 64 }>`). */
  private _read(type: string | undefined): ReadType | undefined {
    if (type === undefined) {
      return undefined;
    }
    // A class by its file (`billing/address#Address`) is no type expression of the core.
    const ref = manifestRef.parse(type);
    if (ref.kind === 'local' && ref.file !== undefined) {
      return { node: { kind: 'ref', name: type.trim(), args: [] } };
    }
    const options = /^([\w.]+)<\s*\{([^}]*)\}\s*>$/.exec(type.trim());
    const max = options?.[2] === undefined ? undefined : /\bmax\s*:\s*(\d+)/.exec(options[2]);
    try {
      return options?.[1] === undefined
        ? { node: parseType(type) }
        : {
            node: parseType(options[1]),
            ...(max?.[1] === undefined ? {} : { maxLength: Number(max[1]) }),
          };
    } catch {
      return undefined;
    }
  }

  private _lower(a: number | undefined, b: number | undefined): number | undefined {
    return a === undefined ? b : b === undefined ? a : Math.min(a, b);
  }

  /** Keeps the first place without a bound; the caller returns `undefined` after it. */
  private _fail(walk: Walk, path: string, reason: string): void {
    walk.unbounded ??= { path, reason };
  }

  private _child(bounds: Bounds, part: 'items' | 'keys' | 'values'): Bounds {
    return bounds[part] ?? (bounds.isDeep === true ? bounds : NONE);
  }

  /** The most bytes a value of `node` takes as percent-encoded JSON; `undefined`: no bound. */
  private _size(node: TypeNode, bounds: Bounds, path: string, walk: Walk): number | undefined {
    switch (node.kind) {
      case 'literal':
        return encodedBytes(node.value);
      case 'union': {
        const sizes = node.items.map((item) => this._size(item, bounds, path, walk));
        if (sizes.some((s) => s === undefined)) {
          this._fail(walk, path, 'no bound');
          return undefined;
        }
        return Math.max(0, ...sizes.map((s) => s ?? 0));
      }
      case 'intersection':
        this._fail(walk, path, 'an intersection, whose shape the manifest does not give');
        return undefined;
      case 'tuple': {
        const items = node.items.map((item, index) =>
          this._size(item, this._child(bounds, 'items'), `${path}[${String(index)}]`, walk),
        );
        if (items.some((i) => i === undefined)) {
          return undefined;
        }
        const sum = items.reduce<number>((total, i) => total + (i ?? 0), 0);
        return BRACKETS + sum + COMMA * Math.max(items.length - 1, 0);
      }
      case 'array':
        return this._list(node.item, bounds, path, walk);
      case 'ref':
        return this._ref(node, bounds, path, walk);
    }
  }

  private _ref(node: RefNode, bounds: Bounds, path: string, walk: Walk): number | undefined {
    switch (node.name) {
      case 'undefined':
      case 'null':
        return NULL;
      case 'boolean':
        return BOOLEAN;
      case 'number':
        return NUMBER;
      case 'date':
        return DATE;
      case 'bigint':
        this._fail(walk, path, 'a bigint, which JSON cannot write');
        return undefined;
      case 'Array':
      case 'List':
      case 'Set':
        return this._list(node.args[0], bounds, path, walk);
      case 'Map':
      case 'Record':
        return this._keyed(node.args[0], node.args[1], bounds, path, walk);
      case 'unknown':
      case 'any':
      case 'object':
      case 'symbol':
        this._fail(walk, path, `${node.name}, whose size is not known`);
        return undefined;
    }
    if (INTEGERS.has(node.name)) {
      return INTEGER;
    }
    if (TEXTS.has(node.name)) {
      if (bounds.maxLength === undefined) {
        this._fail(walk, path, 'a text without maxLength');
        return undefined;
      }
      return QUOTES + UNIT * bounds.maxLength;
    }
    const named = this._entryOf(node.name, walk);
    const entry = named?.entry;
    if (entry !== undefined && CHOICES.has(entry.kind) && entry.values !== undefined) {
      return Math.max(0, ...entry.values.map((v) => encodedBytes(v)));
    }
    if (named !== undefined && SHAPES.has(named.entry.kind) && named.entry.fields !== undefined) {
      return this._dto(node.name, named, path, walk);
    }
    this._fail(walk, path, `${node.name}, whose size the manifests do not give`);
    return undefined;
  }

  private _list(
    item: TypeNode | undefined,
    bounds: Bounds,
    path: string,
    walk: Walk,
  ): number | undefined {
    const count = bounds.maxItems;
    if (count === undefined) {
      this._fail(walk, path, 'a list without maxItems');
      return undefined;
    }
    if (count === 0) {
      return BRACKETS;
    }
    if (item === undefined) {
      this._fail(walk, `${path}[]`, 'items of no type');
      return undefined;
    }
    const each = this._size(item, this._child(bounds, 'items'), `${path}[]`, walk);
    return each === undefined ? undefined : BRACKETS + count * each + COMMA * (count - 1);
  }

  private _keyed(
    key: TypeNode | undefined,
    value: TypeNode | undefined,
    bounds: Bounds,
    path: string,
    walk: Walk,
  ): number | undefined {
    const count = bounds.maxItems;
    if (count === undefined) {
      this._fail(walk, path, 'a map without maxItems');
      return undefined;
    }
    if (count === 0) {
      return BRACKETS;
    }
    if (key === undefined || value === undefined) {
      this._fail(walk, path, 'a map of no key or value type');
      return undefined;
    }
    const keySize = this._size(key, this._child(bounds, 'keys'), `${path}{key}`, walk);
    const valueSize = this._size(value, this._child(bounds, 'values'), `${path}{}`, walk);
    if (keySize === undefined || valueSize === undefined) {
      return undefined;
    }
    // A key that is no text is written as one: in quotes.
    const isText =
      (key.kind === 'ref' && TEXTS.has(key.name)) ||
      (key.kind === 'ref' && CHOICES.has(this._entryOf(key.name, walk)?.entry.kind ?? '')) ||
      (key.kind === 'literal' && typeof key.value === 'string');
    const keyBytes = isText ? keySize : keySize + QUOTES;
    return BRACKETS + count * (keyBytes + COLON + valueSize) + COMMA * (count - 1);
  }

  /** A DTO: its fields, each bounded by its own rules; the rule of the context field stops here. */
  private _dto(
    name: string,
    { entry, manifest }: NamedEntry,
    path: string,
    walk: Walk,
  ): number | undefined {
    // The class, not its name: another class with the name may be on the way down too.
    const id = `${manifest.package.name} ${manifestRef.ofObject(manifest, entry)}`;
    if (walk.seen.has(id)) {
      this._fail(walk, path, `${name}, which holds itself`);
      return undefined;
    }
    walk.seen.add(id);
    const { home } = walk;
    walk.home = manifest;
    try {
      let total = BRACKETS;
      for (const [index, field] of (entry.fields ?? []).entries()) {
        const read = this._read(field.type);
        if (read === undefined) {
          this._fail(walk, `${path}.${field.name}`, 'its type cannot be read');
          return undefined;
        }
        const limits = field.limits ?? {};
        const bounds: Bounds = {
          ...limits,
          maxLength: this._lower(limits.maxLength, read.maxLength),
        };
        const size = this._size(read.node, bounds, `${path}.${field.name}`, walk);
        if (size === undefined) {
          return undefined;
        }
        total += (index === 0 ? 0 : COMMA) + encodedBytes(field.name) + COLON + size;
      }
      return total;
    } finally {
      walk.seen.delete(id);
      walk.home = home;
    }
  }

  /**
   * The entry a type names: by its FQN in any manifest, else by its reference in the manifest that
   * writes it, else by its name in another one. A name of several classes names none of them.
   */
  private _entryOf(name: string, { lookup, home }: Walk): NamedEntry | undefined {
    for (const manifest of lookup) {
      const entry = manifest.entries.find((e) => e.fqn === name);
      if (entry !== undefined) {
        return { entry, manifest };
      }
    }
    for (const manifest of home === undefined ? lookup : [home, ...lookup]) {
      const entry = manifest.entries.find(
        (e) => e.kind !== 'asl' && manifestRef.ofObject(manifest, e) === name,
      );
      // A reference with its file means nothing outside its own package.
      if (entry !== undefined && (manifest === home || entry.name === name)) {
        return { entry, manifest };
      }
    }
    return undefined;
  }
}

/** The size budget of the propagated context fields, counted from manifests. */
export const baggageCount: BaggageCount = new BaggageCountImpl();
