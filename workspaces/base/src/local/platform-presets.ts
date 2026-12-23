import fs from 'node:fs';
import path from 'node:path';
import { platformCatalog, platformCheck, type PlatformEntry } from '@leyyo/platform';
import { ENTRY_FILE, entryImports } from './entry-imports.ts';

/** The package of the platform catalog and its presets. */
export const PLATFORM_PACKAGE = '@leyyo/platform';

/**
 * The variable every preset leaves to the deployment (`@leyyo/caller-ip`): the addresses the
 * platform's proxy connects from, the only ones the header of the preset is believed from.
 */
export const TRUSTED_PROXIES = 'CALLER_IP_TRUSTED_PROXIES';

/**
 * The deployment files that show a platform in a project folder, by the id of its entry in
 * `platformCatalog`. The catalog names the variable a platform sets in a running instance
 * (`variable`), which a project folder on a developer machine does not have; it names no file
 * yet, so the file names are the CLI's own (server-34). An id the catalog lacks, or one without a
 * preset there, is never looked for.
 */
const DEPLOY_FILES: Readonly<Record<string, readonly string[]>> = {
  fly: ['fly.toml'],
  heroku: ['Procfile', 'heroku.yml'],
  railway: ['railway.json', 'railway.toml'],
  render: ['render.yaml'],
};

/** The environment variables a check reads, by name. */
type PlatformEnv = Readonly<Record<string, string | undefined>>;

/** A platform with a preset that a project deploys to, and what showed it. */
interface SeenPlatform {
  /** The entry of `platformCatalog`. */
  readonly entry: PlatformEntry;
  /** The module of its preset: `@leyyo/platform/fly`. */
  readonly module: string;
  /**
   * What showed it apart from the import: its deployment files in the folder (`fly.toml`) and its
   * variable in the environment (`FLY_APP_NAME`), as the start of the application sees it.
   */
  readonly by: readonly string[];
  /** Whether a source of the project imports the preset. */
  readonly isImported: boolean;
}

/**
 * The presets of `platformCatalog` of `@leyyo/platform` for the CLI (server-34): the platforms
 * `leyyo new --platform` takes, the import and the README section it writes, and the platforms
 * `leyyo doctor` sees a project deploy to. The platforms, their names, their preset modules, the
 * values of a preset and the variable that shows a platform all come from the catalog; nothing of
 * its table is repeated here.
 */
export interface PlatformPresets {
  /** The ids of the platforms of the catalog that have a preset: `fly`, `heroku`, ... */
  ids(): string[];
  /** The entry of a platform with a preset by its id; `undefined` for another. */
  find(id: string): PlatformEntry | undefined;
  /**
   * The platforms with a preset that the project in `dir` deploys to: one whose deployment file is
   * in the folder, whose variable is set in `env` (`platformCheck.detect` of `@leyyo/platform`,
   * the check of the start warning `leyyo.platform.preset.missing`), or whose preset a source
   * imports. `sources` are the texts of the project's source files.
   */
  seen(dir: string, sources: readonly string[], env: PlatformEnv): SeenPlatform[];
  /**
   * Whether the deployment names `CALLER_IP_TRUSTED_PROXIES` as far as the project shows it: set
   * in `env`, or written in a deployment file of one of `platforms` (`[env]` of `fly.toml`,
   * `envVars` of `render.yaml`).
   */
  isTrustNamed(dir: string, platforms: readonly SeenPlatform[], env: PlatformEnv): boolean;
  /** The values a preset gives, as text: `CALLER_IP_CLIENT_HEADER=Fly-Client-IP`. */
  valuesOf(entry: PlatformEntry): string;
  /**
   * The entry module of an application (`src/main.ts` of `leyyo new`) with the import of the
   * preset, before the import of its setup (`./app-setup.service.ts`), else after its last import.
   */
  withImport(text: string, entry: PlatformEntry): string;
  /** The README section of a new application on the platform, with the note on the proxies. */
  readmeOf(entry: PlatformEntry): string;
}

class PlatformPresetsImpl implements PlatformPresets {
  ids(): string[] {
    return this._all().map((p) => p.id);
  }

  find(id: string): PlatformEntry | undefined {
    return this._all().find((p) => p.id === id);
  }

  seen(dir: string, sources: readonly string[], env: PlatformEnv): SeenPlatform[] {
    const running = new Set(platformCheck.detect(env).map((p) => p.id));
    const found: SeenPlatform[] = [];
    for (const entry of this._all()) {
      const module = entry.preset?.module ?? '';
      const by = [
        ...this._filesOf(dir, entry),
        ...(running.has(entry.id) && entry.variable !== undefined ? [entry.variable] : []),
      ];
      const isImported = sources.some((text) => entryImports.loads(text, module));
      if (by.length > 0 || isImported) {
        found.push({ entry, module, by, isImported });
      }
    }
    return found;
  }

  isTrustNamed(dir: string, platforms: readonly SeenPlatform[], env: PlatformEnv): boolean {
    if ((env[TRUSTED_PROXIES] ?? '') !== '') {
      return true;
    }
    return platforms
      .flatMap((p) => this._filesOf(dir, p.entry))
      .some((file) => fs.readFileSync(path.join(dir, file), 'utf8').includes(TRUSTED_PROXIES));
  }

  valuesOf(entry: PlatformEntry): string {
    return Object.entries(entry.preset?.values ?? {})
      .map(([key, value]) => `${key}=${value}`)
      .join(', ');
  }

  withImport(text: string, entry: PlatformEntry): string {
    const module = entry.preset?.module ?? '';
    if (entryImports.loads(text, module)) {
      return text;
    }
    const lines = [
      `// The preset of ${entry.name}: the header its proxy writes the client's address into`,
      `// (${this.valuesOf(entry)}). It trusts no proxy: the deployment sets`,
      `// ${TRUSTED_PROXIES}, see README.md.`,
      `import '${module}';`,
      '',
    ].join('\n');
    const setup = /^import '\.\/app-setup\.service\.ts';$/m.exec(text);
    return setup === null
      ? (entryImports.withImport(text, module) ?? text)
      : `${text.slice(0, setup.index)}${lines}${text.slice(setup.index)}`;
  }

  readmeOf(entry: PlatformEntry): string {
    const module = entry.preset?.module ?? '';
    return [
      `## Deploying to ${entry.name}`,
      '',
      `\`${ENTRY_FILE}\` imports \`${module}\`, the preset of ${entry.name}: it gives \`@leyyo/caller-ip\`, the package that resolves the caller's address, the header the platform's proxy writes the client's address into (\`${this.valuesOf(entry)}\`, from ${entry.preset?.source ?? entry.docs}).`,
      '',
      `The preset trusts no proxy: ${entry.name} publishes no address range for its proxy. Set \`${TRUSTED_PROXIES}\` in the deployment to the address the proxy connects from (the peer of a request, as the deployment sees it). Until then that header is not believed, and the caller's address of every call is the proxy's. \`leyyo doctor\` reminds of it.`,
      '',
    ].join('\n');
  }

  /** The platforms of the catalog that have a preset. */
  private _all(): PlatformEntry[] {
    return platformCatalog.filter((p) => p.preset !== undefined);
  }

  /** The deployment files of a platform that the folder has. */
  private _filesOf(dir: string, entry: PlatformEntry): string[] {
    return (DEPLOY_FILES[entry.id] ?? []).filter((file) => {
      const full = path.join(dir, file);
      return fs.existsSync(full) && fs.statSync(full).isFile();
    });
  }
}

/** The presets of the platform catalog, for `leyyo new --platform` and `leyyo doctor`. */
export const platformPresets: PlatformPresets = new PlatformPresetsImpl();
