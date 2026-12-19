// Loaded into the application by `leyyo mcp` (`--import` of `explain-hook.ts`): it imports no
// package, only the types of the core, so it reads the registry the application filled, never a
// second copy.
import fs from 'node:fs';
import type * as Core from '@leyyo/core';
import { hostCore } from './host-core.ts';

/** The task the catalog of `leyyo mcp` runs the application with. */
export const CATALOG_TASK = 'cli.catalog';
/** The variable that names the file the task writes the catalog to. */
export const CATALOG_OUT = 'LEYYO_CATALOG_OUT';

/** The parts of `@leyyo/core` the catalog reads. */
export type CatalogCore = Pick<typeof Core, 'registry' | 'stereotypes' | 'getFqn'> & {
  /**
   * Every FQN the loaded modules gave. `@leyyo/core` does not export it yet (2.0.263); the
   * catalog has its `fqns` once the core of the application does.
   */
  readonly knownFqns?: () => Iterable<string>;
};

/** The core of the application, with what the task needs to define itself. */
export type CatalogHostCore = CatalogCore & Pick<typeof Core, 'tasks'>;

/** A decorator the running application knows, as its registry holds it. */
export interface RuntimeDecorator {
  readonly fqn: string;
  readonly category: string;
  readonly targets: readonly string[];
  readonly repeat: string;
  readonly inherit: string;
  readonly tags: readonly string[];
  /** The stereotype it gives the classes it is put on. */
  readonly stereotype?: string;
  /** The contexts a middleware decorator runs in. */
  readonly contexts?: readonly string[];
  /** The decorator it is an alias of (`leyyo.http.Get` of `leyyo.http.Route`). */
  readonly aliasOf?: string;
  /** The class decorators one of which its class must carry. */
  readonly requiresClass?: readonly string[];
  /** The decorators it cannot stand beside. */
  readonly conflicts?: readonly string[];
}

/** A stereotype of the running application and what carries it. */
export interface RuntimeStereotype {
  readonly kind: string;
  readonly description: string;
  /** The file suffix of its classes (`order.service.ts`). */
  readonly suffix?: string;
  /** The folder of its files under `src`. */
  readonly folder?: string;
  readonly subs?: readonly string[];
  /** What the application marked with it, sorted by name. */
  readonly targets: readonly {
    /** Its name as the core gives it: its FQN when it has one. */
    readonly name: string;
    /** Its FQN, when the name is not it. */
    readonly fqn?: string;
    readonly sub?: string;
  }[];
}

/**
 * What the running application defines, read from its registry after the lock: every decorator
 * (those made by a helper at run time too, which the manifests do not see), every stereotype
 * with what carries it, and every FQN the loaded modules gave. A lazy class is in it once a unit
 * loaded it.
 */
export interface RuntimeCatalog {
  /** Sorted by FQN. */
  readonly decorators: readonly RuntimeDecorator[];
  /** In the order the stereotypes were defined. */
  readonly stereotypes: readonly RuntimeStereotype[];
  /**
   * Sorted; missing when the core of the application does not give its FQNs (`knownFqns`).
   */
  readonly fqns?: readonly string[];
}

/**
 * The task `cli.catalog` in the application (cli-417): defined before its entry runs, so the
 * lifecycle runs it after the lock; it writes the catalog of the registry as JSON to the file
 * `LEYYO_CATALOG_OUT` names.
 */
export interface CatalogTask {
  /** The catalog of a core: its decorators, stereotypes and FQNs. */
  collect(core: CatalogCore): RuntimeCatalog;
  /**
   * Defines the task when this process is the application started for the catalog: `LEYYO_TASK`
   * is the task and `LEYYO_CATALOG_OUT` is set, and it is not npm itself. Answers whether it
   * defined it. `load` gives the core of the application; by default the one `cwd` resolves.
   */
  install(
    env: NodeJS.ProcessEnv,
    argv: readonly string[],
    cwd: string,
    load?: (cwd: string) => Promise<CatalogHostCore | undefined>,
  ): Promise<boolean>;
}

class CatalogTaskImpl implements CatalogTask {
  collect(core: CatalogCore): RuntimeCatalog {
    const decorators = core.registry
      .definitions()
      .map((def): RuntimeDecorator => {
        const conflicts = core.registry.conflictsOf(def);
        const aliasOf = def.parent?.fqn;
        return {
          fqn: def.fqn,
          category: def.category,
          targets: [...def.targets],
          repeat: def.repeat,
          inherit: def.inherit,
          tags: [...def.tags],
          ...(def.stereotype === undefined ? {} : { stereotype: def.stereotype }),
          ...(def.contexts === undefined ? {} : { contexts: [...def.contexts] }),
          ...(aliasOf === undefined ? {} : { aliasOf }),
          ...(def.requiresClass.length === 0
            ? {}
            : { requiresClass: def.requiresClass.map((d) => d.fqn) }),
          ...(conflicts.length === 0 ? {} : { conflicts: [...conflicts].sort() }),
        };
      })
      .sort((a, b) => a.fqn.localeCompare(b.fqn, 'en'));
    const stereotypes = core.stereotypes.kinds().map((kind): RuntimeStereotype => {
      const info = core.stereotypes.info(kind);
      const targets = core.stereotypes
        .list(kind)
        .map((entry) => {
          // After the lock and before the exit: a read recorded here stops no later `setFqn`.
          const fqn = core.getFqn(entry.target);
          return {
            name: entry.name,
            ...(fqn === undefined || fqn === entry.name ? {} : { fqn }),
            ...(entry.sub === undefined ? {} : { sub: entry.sub }),
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name, 'en'));
      return {
        kind,
        description: info.description,
        ...(info.suffix === undefined ? {} : { suffix: info.suffix }),
        ...(info.folder === undefined ? {} : { folder: info.folder }),
        ...(info.subs === undefined ? {} : { subs: [...info.subs] }),
        targets,
      };
    });
    const fqns = core.knownFqns === undefined ? undefined : [...core.knownFqns()].sort();
    return { decorators, stereotypes, ...(fqns === undefined ? {} : { fqns }) };
  }

  async install(
    env: NodeJS.ProcessEnv,
    argv: readonly string[],
    cwd: string,
    load: (cwd: string) => Promise<CatalogHostCore | undefined> = (dir) =>
      hostCore.load(dir) as Promise<CatalogHostCore | undefined>,
  ): Promise<boolean> {
    const out = env[CATALOG_OUT];
    if (
      env['LEYYO_TASK'] !== CATALOG_TASK ||
      out === undefined ||
      out === '' ||
      hostCore.isNpm(argv)
    ) {
      return false;
    }
    const core = await load(cwd);
    if (core === undefined) {
      return false;
    }
    if (core.tasks.find(CATALOG_TASK) === undefined) {
      core.tasks.define({
        name: CATALOG_TASK,
        description: 'Writes the decorators, stereotypes and FQNs of the registry (leyyo mcp)',
        run: () => {
          // Read when it runs: the file of this run, never one of an earlier install.
          fs.writeFileSync(env[CATALOG_OUT] ?? out, JSON.stringify(this.collect(core)));
          return Promise.resolve();
        },
      });
    }
    return true;
  }
}

/** The task `cli.catalog` of `leyyo mcp`. */
export const catalogTask: CatalogTask = new CatalogTaskImpl();
