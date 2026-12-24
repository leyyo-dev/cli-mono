import type { ManifestProblem } from './checks.ts';
import type { Manifest, ManifestEntry, ManifestUsage } from './manifest.ts';
import { manifestRef } from './manifest-ref.ts';
import { DECORATOR_KINDS, decoratorTargets } from './roles.ts';

/** The package name of an import: `@leyyo/server/testing` → `@leyyo/server`. */
function packageOf(from: string): string {
  return manifestRef.packageOf(from);
}

/** A class with decorators: its class decorators and what it extends, in its own manifest. */
interface ClassInfo {
  readonly owner: Manifest;
  readonly fqns: Set<string>;
  parent: string | undefined;
}

/** A definition found for a usage, with the manifest that defines it. */
interface Found {
  readonly entry: ManifestEntry;
  readonly manifest: Manifest;
}

/**
 * The decorator checks the runtime makes only when a class is loaded, made from the manifests:
 * a decorator on a target it does not allow (`leyyo.core.decorator.invalid-target`), one used
 * twice where it is allowed once (`repeated`), a member decorator on a class without the class
 * decorator it needs, its own or inherited (`requires-class`; skipped when a class of the chain
 * is unknown), and two decorators that conflict on one target (`conflict`).
 * Usages of decorators no manifest defines are left alone.
 */
export function decoratorProblems(
  manifest: Manifest,
  deps: readonly Manifest[],
): ManifestProblem[] {
  const manifests = new Map<string, Manifest>([
    ...deps.map((d) => [d.package.name, d] as const),
    [manifest.package.name, manifest],
  ]);
  const find = (usage: ManifestUsage): Found | undefined => {
    const owner = manifests.get(
      usage.from === undefined ? manifest.package.name : packageOf(usage.from),
    );
    const entry = owner?.entries.find(
      (e) => e.name === usage.decorator && DECORATOR_KINDS.has(e.kind),
    );
    return owner === undefined || entry === undefined ? undefined : { entry, manifest: owner };
  };
  /** The FQN a reference names in the manifest of a definition: an FQN, a variable or a factory. */
  const fqnOf = (ref: string, owner: Manifest): string | undefined => {
    if (ref.includes('.') && !ref.includes('(')) {
      return ref;
    }
    return owner.entries.find((e) => e.defVar === ref || e.name === ref)?.fqn;
  };
  const problems: ManifestProblem[] = [];
  const where = (u: ManifestUsage): string =>
    `${u.class}${u.member === undefined ? '' : `.${u.member}`}`;
  const groups = new Map<string, { usage: ManifestUsage; found: Found }[]>();
  for (const usage of manifest.usages ?? []) {
    const found = find(usage);
    if (found === undefined) {
      continue;
    }
    const key = `${usage.file}#${usage.class}#${usage.member ?? ''}#${usage.target}`;
    groups.set(key, [...(groups.get(key) ?? []), { usage, found }]);
    const targets = decoratorTargets(found.entry);
    if (targets !== undefined && !targets.includes(usage.target)) {
      problems.push({
        rule: 'leyyo.core.decorator.invalid-target',
        file: usage.file,
        message: `@${usage.decorator} on the ${usage.target} ${where(usage)} (line ${String(usage.line)}); it is for ${targets.join(', ')}`,
      });
    }
  }
  for (const group of groups.values()) {
    const counts = new Map<string, number>();
    for (const { found } of group) {
      counts.set(found.entry.name, (counts.get(found.entry.name) ?? 0) + 1);
    }
    for (const { usage, found } of group) {
      if ((found.entry.repeat ?? 'once') === 'once' && (counts.get(found.entry.name) ?? 0) > 1) {
        problems.push({
          rule: 'leyyo.core.decorator.repeated',
          file: usage.file,
          message: `@${usage.decorator} is used more than once on ${where(usage)}`,
        });
        counts.set(found.entry.name, 0);
      }
    }
    const fqns = new Set(group.map(({ found }) => found.entry.fqn).filter((f) => f !== undefined));
    for (const { usage, found } of group) {
      for (const ref of found.entry.conflicts ?? []) {
        const other = fqnOf(ref, found.manifest);
        if (other !== undefined && other !== found.entry.fqn && fqns.has(other)) {
          problems.push({
            rule: 'leyyo.core.decorator.conflict',
            file: usage.file,
            message: `@${usage.decorator} conflicts with ${other} on ${where(usage)}`,
          });
        }
      }
    }
  }
  // Classes by package and reference, over the package and its dependencies: their class decorators
  // and parent. A parent is a reference (`manifestRef`), read in the manifest that writes it.
  const classes = new Map<string, ClassInfo>();
  const all = [...manifests.values()];
  const keyOf = (pkg: string, ref: string): string => `${pkg} ${ref}`;
  /** The class of a usage: by its file too when its package has another one of the name. */
  const classOf = (owner: Manifest, usage: ManifestUsage): string =>
    keyOf(owner.package.name, manifestRef.ofObject(owner, { name: usage.class, file: usage.file }));
  for (const owner of all) {
    for (const usage of owner.usages ?? []) {
      const key = classOf(owner, usage);
      const info = classes.get(key) ?? { owner, fqns: new Set<string>(), parent: undefined };
      info.parent = usage.parent;
      if (usage.target === 'class') {
        const usageOwner = usage.from === undefined ? owner : manifests.get(packageOf(usage.from));
        const fqn = usageOwner?.entries.find(
          (e) => e.name === usage.decorator && DECORATOR_KINDS.has(e.kind),
        )?.fqn;
        if (fqn !== undefined) {
          info.fqns.add(fqn);
        }
      }
      classes.set(key, info);
    }
  }
  /**
   * The class decorators of a class and the classes it extends; `undefined` when a class of the
   * chain is unknown (a call such as `EntityApi(Product)`, a class of another library, a class
   * without a decorator).
   */
  const inherited = (key: string, depth = 0): Set<string> | undefined => {
    const info = classes.get(key);
    if (info === undefined || depth > 10) {
      return undefined;
    }
    if (info.parent === undefined) {
      return info.fqns;
    }
    const parent = manifestRef.resolve(info.parent, info.owner, all);
    const above =
      parent?.package === undefined || parent.isUnclear === true
        ? undefined
        : inherited(keyOf(parent.package, parent.ref ?? parent.name), depth + 1);
    return above === undefined ? undefined : new Set([...info.fqns, ...above]);
  };
  for (const usage of manifest.usages ?? []) {
    const found = find(usage);
    const required = found?.entry.requiresClass ?? [];
    if (found === undefined || required.length === 0) {
      continue;
    }
    const wanted = required.map((r) => fqnOf(r, found.manifest)).filter((f) => f !== undefined);
    const has = inherited(classOf(manifest, usage));
    if (has === undefined) {
      continue;
    }

    if (wanted.length > 0 && !wanted.some((w) => has.has(w))) {
      problems.push({
        rule: 'leyyo.core.decorator.requires-class',
        file: usage.file,
        message: `@${usage.decorator} on ${where(usage)} needs the class to carry ${wanted.join(' or ')}`,
      });
    }
  }
  return problems;
}
