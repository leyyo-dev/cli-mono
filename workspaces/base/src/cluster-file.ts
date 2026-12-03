import { DeveloperError, Field, parseInput } from '@leyyo/core';
import yaml from 'js-yaml';

/** The registries of a cluster: `npm view` reads the default one, `publish:<key>` publishes. */
export class ClusterRegistryDto {
  /** The key used when a command names none, e.g. `verdaccio`. */
  @Field('leyyo.core.PlainText')
  default = 'verdaccio';
  /** URL of every registry by key: `{ verdaccio: 'http://localhost:4873' }`. */
  @Field('Record<leyyo.core.PlainText, leyyo.core.PlainText>')
  available: Record<string, string> = {
    verdaccio: 'http://localhost:4873',
  };
}

/** `cluster.yaml`: where the projects of a cluster are and how they are published. */
export class ClusterFileDto {
  /** Shown in the output. */
  @Field('leyyo.core.PlainText')
  name = 'cluster';
  /** The folder that holds the project folders; relative to `cluster.yaml`. */
  @Field('leyyo.core.PlainText')
  root = '.';
  /** Sub-folders of `root` to scan, e.g. `['leyyo']`. */
  @Field('List<leyyo.core.PlainText>')
  folders: string[] = ['.'];
  /** Project folders starting with one of these are skipped, e.g. `['zz-']`. */
  @Field('List<leyyo.core.PlainText>')
  prefixes: string[] = [];
  @Field(ClusterRegistryDto)
  registry: ClusterRegistryDto = new ClusterRegistryDto();
}

/**
 * Reads the text of a `cluster.yaml`.
 * @throws {ValidationError} for a value that does not fit.
 * @throws {DeveloperError} `leyyo.cli.cluster.unknown-registry` when the default registry is not
 * among the available ones.
 */
export function parseClusterFile(text: string): ClusterFileDto {
  const file = parseInput<ClusterFileDto>(yaml.load(text) ?? {}, ClusterFileDto);
  if (!Object.hasOwn(file.registry.available, file.registry.default)) {
    throw new DeveloperError(
      'leyyo.cli.cluster.unknown-registry',
      `The default registry ${file.registry.default} is not in registry.available`,
      {
        registry: file.registry.default,
        known: Object.keys(file.registry.available),
        hint: 'registry.default names the registry used when a command gives no --registry; it must be a key of registry.available.',
        fix: "Set registry.default to one of the keys of registry.available, or add it there: available: { verdaccio: 'http://localhost:4873' }.",
      },
    );
  }
  return file;
}
