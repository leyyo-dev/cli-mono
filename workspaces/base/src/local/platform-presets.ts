import fs from 'node:fs';
import path from 'node:path';
import { platformCatalog, platformCheck, type PlatformEntry } from '@leyyo/platform';
import { ENTRY_FILE, entryImports } from './entry-imports.ts';
import { staticProject } from './static-project.ts';

/** The package of the platform catalog and its presets. */
export const PLATFORM_PACKAGE = '@leyyo/platform';

/**
 * The variable every preset leaves to the deployment (`@leyyo/caller-ip`): the addresses the
 * platform's proxy connects from, the only ones the header of the preset is believed from.
 */
export const TRUSTED_PROXIES = 'CALLER_IP_TRUSTED_PROXIES';

/**
 * The package that reads the header a preset names (`CALLER_IP_CLIENT_HEADER`, ...); nothing else
 * does, so a preset without it changes nothing (`leyyo.platform.preset.unread` at the start).
 */
export const HEADER_READER = '@leyyo/caller-ip';

/**
 * The module `leyyo new --platform` writes next to the entry: it adds the reader of the preset's
 * header for every call.
 */
const READER_FILE = 'src/caller-ip.ts';

/**
 * The key of `@leyyo/caller-ip` that turns its country and time zone lookup on or off; the data of
 * the lookup (geoip-lite, about 100 MB) is imported only by the first lookup.
 */
const GEO_KEY = 'CALLER_IP_GEO';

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
  /**
   * Whether the project loads the preset: a source imports it, or the code of a package of its
   * dependency tree does (`staticProject.usage`).
   */
  readonly isImported: boolean;
}

/** What the project shows of `CALLER_IP_TRUSTED_PROXIES` without running. */
interface ProxyTrust {
  /**
   * Whether something the deployment has names it: the environment of the run, a deployment file
   * of a platform seen, a file of `config/` or a `config.preset(...)`.
   */
  readonly isNamed: boolean;
  /**
   * The config sources of the project that only a run of the application shows
   * (`StaticConfig.unread`); with one, an unnamed key is "not seen statically".
   */
  readonly unread: readonly string[];
  /** Where the `.env` of the project names it (`.env:3`); `.env` is not deployed. */
  readonly envFile: string | undefined;
}

/** A file `leyyo new --platform` writes, relative to the application. */
interface PlatformFile {
  /** Its path: `src/caller-ip.ts`. */
  readonly file: string;
  /** Its text. */
  readonly text: string;
}

/**
 * The presets of `platformCatalog` of `@leyyo/platform` for the CLI (server-34): the platforms
 * `leyyo new --platform` takes, the import and the README section it writes, and the platforms
 * `leyyo doctor` sees a project deploy to. The platforms, their names, their preset modules, the
 * values of a preset, the variable that shows a platform and its deployment files (`deployFiles`
 * of `PlatformEntry`, cli-925) all come from the catalog; nothing of its table is repeated here.
 */
export interface PlatformPresets {
  /** The ids of the platforms of the catalog that have a preset: `fly`, `heroku`, ... */
  ids(): string[];
  /** The entry of a platform with a preset by its id; `undefined` for another. */
  find(id: string): PlatformEntry | undefined;
  /**
   * The platforms with a preset that the project in `dir` deploys to: one whose deployment file
   * (`deployFiles` of its entry) is in the folder, whose variable is set in `env` (`platformCheck.detect` of `@leyyo/platform`,
   * the check of the start warning `leyyo.platform.preset.missing`), or whose preset the project
   * loads: a source imports it, or a package of its dependency tree does. `sources` are the
   * texts of the project's source files.
   */
  seen(dir: string, sources: readonly string[], env: PlatformEnv): SeenPlatform[];
  /**
   * Whether the deployment names `CALLER_IP_TRUSTED_PROXIES` as far as the project shows it
   * (common-2069): set in `env`, written in a deployment file of one of `platforms` (`[env]` of
   * `fly.toml`, `envVars` of `render.yaml`), or given by a static config source of the project
   * (`staticProject.config`: a file of `config/`, a `config.preset(...)` of its sources or of a
   * leyyo package of its dependency tree). The `.env` of the project does not name it for the
   * deployment.
   */
  trust(dir: string, platforms: readonly SeenPlatform[], env: PlatformEnv): ProxyTrust;
  /**
   * Whether the project reads the header of a preset: it loads `@leyyo/caller-ip`, the only
   * reader (what the start asks of the process for `leyyo.platform.preset.unread`), in a source
   * or through another package (`staticProject.usage`). `sources` are the texts of the project's
   * source files.
   */
  isRead(dir: string, sources: readonly string[]): boolean;
  /** The values a preset gives, as text: `CALLER_IP_CLIENT_HEADER=Fly-Client-IP`. */
  valuesOf(entry: PlatformEntry): string;
  /**
   * The entry module of an application (`src/main.ts` of `leyyo new`) with the import of the
   * preset and of the module that adds its reader (`readerFile`), before the import of its setup
   * (`./leyyo/attach.ts`), else after its last import.
   */
  withImport(text: string, entry: PlatformEntry): string;
  /**
   * The module of a new application on the platform that adds `CallerIp` of `@leyyo/caller-ip`
   * for every call (`src/caller-ip.ts`): the reader of the header the preset names. It gives
   * `CALLER_IP_GEO=false` as a default (`config.preset`), so a new application loads no address
   * data; the environment of a deployment turns the lookup on.
   */
  readerFile(entry: PlatformEntry): PlatformFile;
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
      const isImported = staticProject.usage(dir, module, sources) !== undefined;
      if (by.length > 0 || isImported) {
        found.push({ entry, module, by, isImported });
      }
    }
    return found;
  }

  trust(dir: string, platforms: readonly SeenPlatform[], env: PlatformEnv): ProxyTrust {
    const isDeployed = platforms
      .flatMap((p) => this._filesOf(dir, p.entry))
      .some((file) => fs.readFileSync(path.join(dir, file), 'utf8').includes(TRUSTED_PROXIES));
    const given = staticProject.config(dir, TRUSTED_PROXIES, env);
    return {
      isNamed: isDeployed || given.places.some((p) => p.kind !== 'env-file'),
      unread: given.unread,
      envFile: given.places.find((p) => p.kind === 'env-file')?.file,
    };
  }

  isRead(dir: string, sources: readonly string[]): boolean {
    return staticProject.usage(dir, HEADER_READER, sources) !== undefined;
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
      `// The reader of that header, added for every call: without ${HEADER_READER} the preset`,
      '// changes nothing.',
      `import './${path.basename(READER_FILE)}';`,
      '',
    ].join('\n');
    const setup = /^import \{ attach \} from '\.\/leyyo\/attach\.ts';$/m.exec(text);
    if (setup !== null) {
      return `${text.slice(0, setup.index)}${lines}${text.slice(setup.index)}`;
    }
    const withPreset = entryImports.withImport(text, module) ?? text;
    return entryImports.withImport(withPreset, `./${path.basename(READER_FILE)}`) ?? withPreset;
  }

  readerFile(entry: PlatformEntry): PlatformFile {
    const text = [
      `// Reads the caller's address for every call (caller.ip of @leyyo/caller): ${HEADER_READER} is`,
      `// the only reader of the header the preset of ${entry.name} names`,
      `// (${this.valuesOf(entry)}). It believes that header only from the`,
      `// addresses of ${TRUSTED_PROXIES}, which the deployment sets (README.md).`,
      "import { config, pipeline, registry } from '@leyyo/core';",
      `import { CallerIp } from '${HEADER_READER}';`,
      '',
      `// The country and time zone of the address are not looked up: the data of that lookup takes`,
      `// about 100 MB of memory, loaded on the first call. A default under every source: ${GEO_KEY}=true`,
      '// in the deployment turns the lookup on (README.md).',
      `config.preset({ ${GEO_KEY}: 'false' });`,
      '',
      'pipeline.use(registry.get(CallerIp));',
      '',
    ].join('\n');
    return { file: READER_FILE, text };
  }

  readmeOf(entry: PlatformEntry): string {
    const module = entry.preset?.module ?? '';
    return [
      `## Deploying to ${entry.name}`,
      '',
      `\`${ENTRY_FILE}\` imports \`${module}\`, the preset of ${entry.name}: it gives \`${HEADER_READER}\`, the package that resolves the caller's address, the header the platform's proxy writes the client's address into (\`${this.valuesOf(entry)}\`, from ${entry.preset?.source ?? entry.docs}). \`${READER_FILE}\` adds \`CallerIp\` of \`${HEADER_READER}\` for every call: it is the only reader of that header, and services read \`caller.ip\` of \`@leyyo/caller\`. Without it the start warns \`leyyo.platform.preset.unread\`.`,
      '',
      `The preset trusts no proxy: ${entry.name} publishes no address range for its proxy. Set \`${TRUSTED_PROXIES}\` in the deployment to the address the proxy connects from (the peer of a request, as the deployment sees it). Until then that header is not believed, and the caller's address of every call is the proxy's: the start warns \`leyyo.platform.proxy.untrusted\`, and \`leyyo doctor\` reminds of it.`,
      '',
      `\`${HEADER_READER}\` can also look up the country and time zone of the address (\`caller.country\`, \`caller.timeZone\`). The lookup is off here: \`${READER_FILE}\` gives \`${GEO_KEY}=false\` as a default (\`config.preset\`), so the application loads no address data. To turn it on, set \`${GEO_KEY}=true\` in the deployment (the environment wins over the default) or remove that line; the data then takes about 100 MB of memory, loaded on the first call, which a small instance (256 MB) may not have.`,
      '',
    ].join('\n');
  }

  /** The platforms of the catalog that have a preset. */
  private _all(): PlatformEntry[] {
    return platformCatalog.filter((p) => p.preset !== undefined);
  }

  /** The deployment files of a platform that the folder has. */
  private _filesOf(dir: string, entry: PlatformEntry): string[] {
    return (entry.deployFiles ?? []).filter((file) => {
      const full = path.join(dir, file);
      return fs.existsSync(full) && fs.statSync(full).isFile();
    });
  }
}

/** The presets of the platform catalog, for `leyyo new --platform` and `leyyo doctor`. */
export const platformPresets: PlatformPresets = new PlatformPresetsImpl();
