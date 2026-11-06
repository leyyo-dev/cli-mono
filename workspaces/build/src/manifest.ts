/** A field of a DTO, a config section or settings. */
export interface ManifestField {
  readonly name: string;
  /** The type expression of `@Field` (`text`, `integer | undefined`, a class name...). */
  readonly type: string | undefined;
  /** The initializer as written, e.g. `3000`, `'tr'`. */
  readonly initial: string | undefined;
  readonly isOptional: boolean;
  /** Marked `@Secret()`. */
  readonly isSecret: boolean;
  /** The environment key of a config field: `<PREFIX>_<FIELD>` (`env.3.3`). */
  readonly env?: string;
}

/** A route of an HTTP contract. */
export interface ManifestRoute {
  /** The method of the contract class. */
  readonly member: string;
  /** `GET`, `POST`... */
  readonly verb: string;
  /** The full path: the contract's path and the route's. */
  readonly path: string;
  readonly input: string | undefined;
  readonly output: string | undefined;
  /** The error classes of `@Throws`. */
  readonly throws: readonly string[];
}

/** One thing the package defines: a class with a role, or a definition (`defineX`). */
export interface ManifestEntry {
  /** The stereotype: `error`, `dto`, `config`, `literal`, `contract`, `provider`... */
  readonly kind: string;
  /** The name in the code: the class or the exported constant. */
  readonly name: string;
  /** Its FQN when it has one. */
  readonly fqn: string | undefined;
  /** The file, relative to the package (`src/errors/order-locked.error.ts`). */
  readonly file: string;
  readonly line: number;
  readonly isExported: boolean;
  /** The class it extends, as written (`ConflictError`, `PartialType(OrderDto)`). */
  readonly parent?: string;
  /** An error's or a validator's default message. */
  readonly message?: string;
  /** The params of the message (`{{orderId}}` → `orderId`). */
  readonly params?: readonly string[];
  /** The values of a literal or an enum, the keys of a view or a group. */
  readonly values?: readonly string[];
  /** The prefix of a config section. */
  readonly prefix?: string;
  readonly fields?: readonly ManifestField[];
  /** The path of a contract or of a controller without one. */
  readonly path?: string;
  readonly routes?: readonly ManifestRoute[];
  /** The contract a controller serves or a remote calls. */
  readonly contract?: string;
  /** The targets, `repeat` and `inherit` of a decorator definition. */
  readonly targets?: readonly string[];
  readonly repeat?: string;
  /** The contexts of middleware. */
  readonly contexts?: readonly string[];
  /** The mode of a pipe. */
  readonly mode?: string;
  /** The area of a provider. */
  readonly area?: string;
  /** The lifecycle hooks of a service. */
  readonly hooks?: readonly string[];
}

/** The static manifest of a package: what its sources define, read without running them. */
export interface Manifest {
  /** The format of the manifest; raised when it changes. */
  readonly version: 1;
  readonly package: { readonly name: string; readonly version: string | undefined };
  /** The FQN prefix of `src/fqn.ts`. */
  readonly fqnPrefix: string | undefined;
  readonly entries: readonly ManifestEntry[];
  /** The number of classes of each source file, relative to the package (`fil.1.4`). */
  readonly classes: Readonly<Record<string, number>>;
}
