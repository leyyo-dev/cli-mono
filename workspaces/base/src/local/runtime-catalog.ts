import { DeveloperError } from '@leyyo/core';
import type { Shell } from '../shell.ts';
import { appTask, type AppTaskOptions } from './app-task.ts';
import {
  CATALOG_OUT,
  CATALOG_TASK,
  type RuntimeCatalog,
  type RuntimeDecorator,
  type RuntimeStereotype,
} from './catalog-task.ts';

/** The parts of the catalog a question may ask for. */
export const CATALOG_PARTS = ['decorators', 'stereotypes', 'fqns'] as const;

/** A part of the catalog of the running application. */
export type CatalogPart = (typeof CATALOG_PARTS)[number];

/**
 * The catalog of the running application (cli-417): what its registry holds after the lock,
 * where the manifests only know what the sources write statically.
 */
export interface RuntimeCatalogReader {
  /**
   * The whole catalog: the application's start script runs as the task `cli.catalog` (the
   * bootstrap stage, the lock, nothing serves).
   * @throws {DeveloperError} `leyyo.cli.catalog.no-script`, `leyyo.cli.catalog.not-built`,
   * `leyyo.cli.catalog.no-answer`, and those of `pickApp`.
   * @throws {CliCommandError} when the application fails to start, with the end of its output.
   */
  read(shell: Shell, root: string, options?: AppTaskOptions): RuntimeCatalog;
  /**
   * One part of the catalog, narrowed by `contains`; a stereotype keeps its matching targets.
   * @throws {DeveloperError} `leyyo.cli.catalog.no-fqns` for the FQNs of a core that lists none.
   */
  part(
    catalog: RuntimeCatalog,
    part: CatalogPart,
    contains?: string,
  ): readonly RuntimeDecorator[] | readonly RuntimeStereotype[] | readonly string[];
}

class RuntimeCatalogReaderImpl implements RuntimeCatalogReader {
  read(shell: Shell, root: string, options: AppTaskOptions = {}): RuntimeCatalog {
    const { answer } = appTask.run(shell, root, options, {
      command: 'catalog',
      usage: 'mcp (the tool leyyo_catalog with build)',
      task: CATALOG_TASK,
      outVar: CATALOG_OUT,
      args: [],
      reads: '(the tool leyyo_catalog of leyyo mcp) reads the registry of the built application',
    });
    return answer as RuntimeCatalog;
  }

  part(
    catalog: RuntimeCatalog,
    part: CatalogPart,
    contains?: string,
  ): readonly RuntimeDecorator[] | readonly RuntimeStereotype[] | readonly string[] {
    const wanted = contains?.trim().toLowerCase() ?? '';
    const has = (...texts: readonly (string | undefined)[]): boolean =>
      wanted === '' || texts.some((t) => t?.toLowerCase().includes(wanted) === true);
    switch (part) {
      case 'decorators':
        return catalog.decorators.filter((d) =>
          has(d.fqn, d.category, d.stereotype, d.aliasOf, ...d.tags),
        );
      case 'stereotypes':
        return catalog.stereotypes.flatMap((s) => {
          if (has(s.kind, ...(s.subs ?? []))) {
            return [s];
          }
          const targets = s.targets.filter((t) => has(t.name, t.fqn, t.sub));
          return targets.length === 0 ? [] : [{ ...s, targets }];
        });
      case 'fqns':
        if (catalog.fqns === undefined) {
          throw new DeveloperError(
            'leyyo.cli.catalog.no-fqns',
            'The @leyyo/core of the application does not list its FQNs',
            {
              hint: 'The FQNs of the running application come from knownFqns of its @leyyo/core, which the installed version does not export; the decorators and the stereotypes are read without it.',
              fix: 'Ask for decorators or stereotypes, read the FQNs of the sources with leyyo_list, or update @leyyo/core once it exports knownFqns.',
            },
          );
        }
        return catalog.fqns.filter((f) => has(f));
    }
  }
}

/** The catalog of the running application, for `leyyo mcp`. */
export const runtimeCatalog: RuntimeCatalogReader = new RuntimeCatalogReaderImpl();
