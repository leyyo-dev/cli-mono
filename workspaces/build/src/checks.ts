import fs from 'node:fs';
import path from 'node:path';
import type { Manifest, ManifestEntry } from './manifest.ts';

/** A rule the sources of a package break, found in its manifest. */
export interface ManifestProblem {
  /** The rule: `txt.1.5`, `g:fil.1.1`, `env.3.1`. */
  readonly rule: string;
  /** The file, relative to the package. */
  readonly file: string;
  readonly message: string;
  /** A recommendation (`sty.3`): reported, never failing the command. */
  readonly isWarning?: true;
}

/** The dotted suffix of the file of each stereotype that has one (`service` → `*.service.ts`). */
const SUFFIXES: Readonly<Record<string, string>> = {
  service: 'service',
  dto: 'dto',
  config: 'config',
  settings: 'settings',
  error: 'error',
  asl: 'ctx',
  controller: 'controller',
  remote: 'remote',
  contract: 'api',
  resolver: 'resolver',
  listener: 'listener',
  producer: 'producer',
  subscriber: 'subscriber',
  publisher: 'publisher',
  'mqtt-subscriber': 'subscriber',
  'mqtt-publisher': 'publisher',
  worker: 'worker',
  dispatcher: 'dispatcher',
  scheduler: 'scheduler',
  'ws-controller': 'socket',
  'grpc-controller': 'grpc',
};

/** The stereotypes given to classes; the others (`asl`) are definitions. */
const CLASS_KINDS = new Set([
  'resolver',
  'listener',
  'producer',
  'subscriber',
  'publisher',
  'mqtt-subscriber',
  'mqtt-publisher',
  'worker',
  'dispatcher',
  'scheduler',
  'ws-controller',
  'grpc-controller',
  'service',
  'dto',
  'entity',
  'config',
  'settings',
  'error',
  'controller',
  'remote',
  'contract',
]);

type Texts = Record<string, Record<string, string> | undefined>;

function textsOf(dir: string): Texts | undefined {
  const file = path.join(dir, 'src', 'assets', 'i18n', 'en.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Texts;
  } catch {
    return undefined;
  }
}

/** The root key of the error texts of an FQN (`leyyo.bulk.X` → `leyyo.bulk.error`). */
function errorRootOf(fqn: string): string {
  return `${fqn.split('.').slice(0, -1).join('.')}.error`;
}

/** Every exported error, validator, literal and enum has its English texts (`txt.1.5`). */
function checkTexts(dir: string, manifest: Manifest): ManifestProblem[] {
  const texts = textsOf(dir);
  const file = 'src/assets/i18n/en.json';
  const problems: ManifestProblem[] = [];
  for (const e of manifest.entries) {
    if (!e.isExported || e.fqn === undefined) {
      continue;
    }
    // Developer errors have no texts (txt.1.5).
    const isDeveloper = e.parent === 'DeveloperError' || e.parent === 'LateSetupError';
    if ((e.kind === 'error' && !isDeveloper) || e.kind === 'validator') {
      const root = errorRootOf(e.fqn);
      if (texts?.[root]?.[e.name] === undefined) {
        problems.push({
          rule: 'txt.1.5',
          file,
          message: `no text for ${e.kind} ${e.name} under "${root}"`,
        });
      }
    } else if ((e.kind === 'literal' || e.kind === 'enum') && e.values !== undefined) {
      const missing = e.values.filter((v) => texts?.[e.fqn ?? '']?.[v] === undefined);
      if (missing.length > 0) {
        problems.push({
          rule: 'txt.1.5',
          file,
          message: `no text for ${e.name} values ${missing.join(', ')} under "${e.fqn}"`,
        });
      }
    }
  }
  return problems;
}

/**
 * A file whose one class has a stereotype with a suffix is named `<name>.<suffix>.ts`
 * (`g:fil.1.1`); a class next to the main class of its file stays (`g:fil.1.4`), and a file of
 * several classes of one kind (`errors.ts`) is left alone. A config section lives in `src/config`
 * (`env.3.1`) in any case.
 */
function checkFiles(manifest: Manifest): ManifestProblem[] {
  const byFile = new Map<string, ManifestEntry[]>();
  for (const e of manifest.entries) {
    byFile.set(e.file, [...(byFile.get(e.file) ?? []), e]);
  }
  const problems: ManifestProblem[] = [];
  for (const [file, entries] of byFile) {
    // Test helpers shipped with a package (`src/testing`) keep the names of their suites.
    if (file.startsWith('src/testing/')) {
      continue;
    }
    const kinds = new Set(entries.map((e) => e.kind));
    for (const kind of kinds) {
      const suffix = SUFFIXES[kind];
      const ofKind = entries.filter((e) => e.kind === kind);
      const main = ofKind[0];
      if (suffix === undefined || main === undefined || ofKind.length > 1 || kinds.size > 1) {
        continue;
      }
      // A class of a role next to the main class of its file stays there (fil.1.4): only a file
      // whose one class is this one (or, for a definition, a file without classes) is named by it.
      const classes = manifest.classes[file] ?? 0;
      const isAlone = CLASS_KINDS.has(kind) ? classes === 1 : classes === 0;
      if (isAlone && !file.endsWith(`.${suffix}.ts`)) {
        problems.push({
          rule: 'g:fil.1.1',
          file,
          message: `the ${kind} ${main.name} lives in a file named *.${suffix}.ts`,
        });
      }
      if (kind === 'config' && !file.startsWith('src/config/')) {
        problems.push({
          rule: 'env.3.1',
          file,
          message: `the config section ${main.name} lives in src/config/`,
        });
      }
    }
  }
  return problems;
}

/** An `import()` a lifecycle hook starts without waiting for it (STATUS "Build-time checks"). */
function checkHookImports(manifest: Manifest): ManifestProblem[] {
  return (manifest.hookImports ?? []).map((h) => ({
    rule: 'lifecycle.defer',
    file: h.file,
    message: `import() in the hook ${h.class}.${h.member} (line ${String(h.line)}) is neither awaited nor in lifecycle.defer(...); the start does not see it fail`,
  }));
}

/** A topic (`g:nam.9.1`): `<domain>.<event-name>`, kebab-case segments; `.dlq` only the library makes. */
const TOPIC = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*)+$/;

/** A pub/sub channel a subscriber listens to: a topic whose segments may be `*` (one segment). */
const CHANNEL_PATTERN =
  /^(?:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|\*)(?:\.(?:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|\*))+$/;

/** Whether a handler's topic or channel breaks `nam.9`; other handlers name no topic. */
function isBadTopic(kind: string, name: string): boolean {
  switch (kind) {
    case 'event':
    case 'publish':
      return !TOPIC.test(name) || name.endsWith('.dlq');
    case 'emit':
    case 'job':
    case 'enqueue':
      return !TOPIC.test(name);
    case 'channel':
      return !CHANNEL_PATTERN.test(name);
    default:
      return false;
  }
}

/** The first segment of an MQTT topic or filter, its domain (`nam.2.1`): kebab-case. */
const MQTT_DOMAIN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** A segment after it: it may hold ids, so only what MQTT forbids is refused. */
// eslint-disable-next-line no-control-regex -- MQTT forbids NUL in topics
const MQTT_SEGMENT = /^[^\s/+#\u0000]+$/;

/**
 * Whether an MQTT filter (`isFilter`: `+` for a segment, `#` last) or a topic to publish to breaks
 * `nam.2.1`: at least two segments separated by `/`, the first one a kebab-case domain.
 */
function isBadMqttTopic(name: string, isFilter: boolean): boolean {
  const [domain, ...rest] = name.split('/');
  if (domain === undefined || !MQTT_DOMAIN.test(domain) || rest.length === 0) {
    return true;
  }
  return !rest.every(
    (segment, index) =>
      (isFilter && segment === '+') ||
      (isFilter && segment === '#' && index === rest.length - 1) ||
      MQTT_SEGMENT.test(segment),
  );
}

/** MQTT topics follow `nam.2.1` of the leyyo rules, an exception to `nam.9.1`. */
function checkMqttTopics(manifest: Manifest): ManifestProblem[] {
  return manifest.entries.flatMap((e) =>
    (e.handlers ?? [])
      .filter(
        (h) =>
          (h.kind === 'topic' && isBadMqttTopic(h.name, true)) ||
          (h.kind === 'publish-topic' && isBadMqttTopic(h.name, false)),
      )
      .map((h) => ({
        rule: 'nam.2.1',
        file: e.file,
        message:
          h.kind === 'topic'
            ? `the filter '${h.name}' of ${e.name}.${h.member} is not <domain>/<segment>/... with a kebab-case domain (+ for a segment, # last)`
            : `the topic '${h.name}' of ${e.name}.${h.member} is not <domain>/<segment>/... with a kebab-case domain, without + or #`,
      })),
  );
}

/** The topics of listeners and producers, the channels of pub/sub and the queues follow `nam.9`. */
function checkTopics(manifest: Manifest): ManifestProblem[] {
  return manifest.entries.flatMap((e) =>
    (e.handlers ?? [])
      .filter((h) => isBadTopic(h.kind, h.name))
      .map((h) => ({
        rule: 'g:nam.9.1',
        file: e.file,
        message:
          h.kind === 'job' || h.kind === 'enqueue'
            ? `the queue '${h.name}' of ${e.name}.${h.member} is not <domain>.<command> in kebab-case`
            : h.kind === 'channel' || h.kind === 'emit'
              ? `the channel '${h.name}' of ${e.name}.${h.member} is not <domain>.<event-name> in kebab-case`
              : `the topic '${h.name}' of ${e.name}.${h.member} is not <domain>.<event-name> in kebab-case (and never .dlq)`,
      })),
  );
}

/** The most endpoints of a class that holds them (`sty.3.1`). */
const MAX_ENDPOINTS = 10;
/** The most public methods of a service (`sty.3.2`). */
const MAX_METHODS = 10;
/** The scopes of a `claude-ignore` marker that cover the size rules. */
const SIZE_SCOPES = new Set(['style', 'sty', 'sty.3', 'sty.3.1', 'sty.3.2']);

/** Whether the scope list of a marker (`naming, sty.3 -- reason`) covers the size rules. */
function coversSize(rest: string): boolean {
  const scopes = (rest.split('--')[0] ?? '').split(/[,\s]+/).filter((s) => s !== '');
  return scopes.length === 0 || scopes.some((s) => SIZE_SCOPES.has(s));
}

/**
 * Whether a `claude-ignore` marker covers the class at `line` (1-based): one above the class or
 * its decorators with no blank line between, a region around it, or the whole file.
 */
function isSizeIgnored(lines: readonly string[], line: number): boolean {
  const index = line - 1;
  let isInRegion = false;
  for (const [at, text] of lines.entries()) {
    const marker = /claude-ignore(-file|-start|-end)?\b(.*)/.exec(text);
    if (marker === null) {
      continue;
    }
    const [, form, rest = ''] = marker;
    if (form === '-end') {
      if (at < index) {
        isInRegion = false;
      }
      continue;
    }
    if (!coversSize(rest)) {
      continue;
    }
    if (form === '-file') {
      return true;
    }
    if (form === '-start' && at < index) {
      isInRegion = true;
    }
    if (
      form === undefined &&
      at < index &&
      lines.slice(at + 1, index).every((l) => l.trim() !== '')
    ) {
      return true;
    }
  }
  return isInRegion;
}

/** The line of `class Name` in the lines of its file, 1-based; the entry's line without one. */
function classLineOf(lines: readonly string[], entry: ManifestEntry): number {
  const declaration = new RegExp(`\\bclass\\s+${entry.name}\\b`);
  const index = lines.findIndex((l) => declaration.test(l));
  return index < 0 ? entry.line : index + 1;
}

/**
 * Classes too large (`sty.3`), as warnings: more than 10 endpoints in a class that holds them,
 * more than 10 public methods in a service. A class with `// claude-ignore sty.3 -- reason`
 * above it is left out; the startup of `@leyyo/core` warns the same way.
 */
function checkSizes(dir: string, manifest: Manifest): ManifestProblem[] {
  const problems: ManifestProblem[] = [];
  for (const entry of manifest.entries) {
    const endpoints = new Set(
      [...(entry.routes ?? []), ...(entry.handlers ?? []), ...(entry.operations ?? [])].map(
        (e) => e.member,
      ),
    ).size;
    const methods = entry.kind === 'service' ? (entry.methods ?? []).length : 0;
    const isWide = endpoints > MAX_ENDPOINTS;
    if (!isWide && methods <= MAX_METHODS) {
      continue;
    }
    let lines: string[] = [];
    try {
      lines = fs.readFileSync(path.join(dir, entry.file), 'utf8').split('\n');
    } catch {
      // Without the file nothing can excuse it.
    }
    const line = classLineOf(lines, entry);
    if (isSizeIgnored(lines, line)) {
      continue;
    }
    problems.push({
      rule: isWide ? 'sty.3.1' : 'sty.3.2',
      file: `${entry.file}:${String(line)}`,
      message: isWide
        ? `${entry.name} has ${String(endpoints)} endpoints, more than ${String(MAX_ENDPOINTS)}; move some into a child class`
        : `${entry.name} has ${String(methods)} public methods, more than ${String(MAX_METHODS)}; split it into smaller classes`,
      isWarning: true,
    });
  }
  return problems;
}

/**
 * The problems a manifest shows: missing texts, file names that do not fit the stereotype,
 * imports of hooks nothing waits for, and classes too large (warnings).
 */
export function manifestProblems(dir: string, manifest: Manifest): ManifestProblem[] {
  return [
    ...checkTexts(dir, manifest),
    ...checkFiles(manifest),
    ...checkHookImports(manifest),
    ...checkTopics(manifest),
    ...checkMqttTopics(manifest),
    ...checkSizes(dir, manifest),
  ];
}
