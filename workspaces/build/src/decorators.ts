import type { ManifestProblem } from './checks.ts';
import type { Manifest, ManifestEntry, ManifestUsage } from './manifest.ts';

/** The kinds of entries that are decorators. */
const DECORATOR_KINDS = new Set([
  'decorator',
  'validator',
  'pipe',
  'enricher',
  'check',
  'interceptor',
]);

/** The targets of a definition, with the defaults of its definer. */
function targetsOf(entry: ManifestEntry): readonly string[] | undefined {
  if (entry.targets !== undefined) {
    return entry.targets;
  }
  if (entry.kind === 'validator' || entry.kind === 'pipe') {
    return ['field'];
  }
  return ['enricher', 'check', 'interceptor'].includes(entry.kind)
    ? ['class', 'method']
    : undefined;
}

/** The package name of an import: `@leyyo/server/testing` → `@leyyo/server`. */
function packageOf(from: string): string {
  const parts = from.split('/');
  return from.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? from);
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
 * decorator it needs (`requires-class`; skipped for classes that extend another one, whose
 * decorators are inherited), and two decorators that conflict on one target (`conflict`).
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
    const targets = targetsOf(found.entry);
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
  const classDecorators = new Map<string, Set<string>>();
  for (const usage of manifest.usages ?? []) {
    if (usage.target === 'class') {
      const fqn = find(usage)?.entry.fqn;
      const key = `${usage.file}#${usage.class}`;
      classDecorators.set(
        key,
        new Set([...(classDecorators.get(key) ?? []), ...(fqn === undefined ? [] : [fqn])]),
      );
    }
  }
  for (const usage of manifest.usages ?? []) {
    const found = find(usage);
    const required = found?.entry.requiresClass ?? [];
    if (found === undefined || required.length === 0 || usage.parent !== undefined) {
      continue;
    }
    const wanted = required.map((r) => fqnOf(r, found.manifest)).filter((f) => f !== undefined);
    const has = classDecorators.get(`${usage.file}#${usage.class}`) ?? new Set<string>();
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
