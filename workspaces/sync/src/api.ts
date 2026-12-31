import { Field, Fqn, Input, Output } from '@leyyo/core';
import { Body, BodyLimit, contract, Get, HttpApi, Path, Put } from '@leyyo/common-http';
import { FQN } from './leyyo/namespace.ts';
import type {
  ManifestDependencies,
  ManifestPublication,
  ManifestPublicationResult,
  ManifestSource,
} from './manifest-publication.ts';
import type { SyncDefinition, SyncHeldDefinition, SyncState } from './sync-state.ts';

/** The largest body of a write, 16 MiB: the schemas or the manifest of a large package. */
const BODY_LIMIT_BYTES = 16 * 1024 * 1024;

/** A definition as it was sent; a server keeps `definition` as it came. */
@Fqn(FQN)
class SyncDefinitionDto implements SyncDefinition {
  @Field('string')
  name!: string;
  @Field('Record<string, unknown>')
  definition!: Record<string, unknown>;
}

/** A definition the server holds (`SyncHeldDefinition`). */
@Fqn(FQN)
export class SyncHeldDefinitionDto extends SyncDefinitionDto implements SyncHeldDefinition {
  @Field('boolean')
  isUnused!: boolean;
}

/** What the server holds of a package (`SyncState`). */
class SyncStateDto implements SyncState {
  @Field('string | null')
  version!: string | null;
  @Field('leyyo.cli.sync.SyncHeldDefinitionDto[]')
  definitions!: SyncHeldDefinition[];
}

/** The definitions of a kind in a package. */
export class SyncPath {
  /** A word of `leyyo list`: `i18n`, `config`, `error`. */
  @Path()
  @Field('leyyo.core.PlainText')
  kind!: string;
  /** The package name: `@acme/orders`. */
  @Path()
  @Field('leyyo.core.PlainText')
  package!: string;
}

/** Every definition of one version of a package. */
export class SyncInput extends SyncPath {
  /** The format of the body. */
  @Body()
  @Field('1')
  format!: 1;
  /** The version of the package. */
  @Body()
  @Field('leyyo.core.PlainText')
  version!: string;
  @Body()
  @Field('leyyo.cli.sync.SyncDefinitionDto[]')
  definitions!: SyncDefinition[];
}

/**
 * What packages define, on a server (`leyyo sync <kind>`): once per release, all definitions of a
 * version. An application of any namespace serves it:
 * `@Fqn('velo.texts.SyncController') @Controller() class SyncController extends SyncApi`.
 * Whoever reaches it can register definitions, so the controller carries the application's own
 * authentication; the contract has none.
 */
@Fqn(FQN)
@HttpApi('/leyyo/sync')
export class SyncApi {
  /**
   * What the server holds of the package; changes nothing. A package it has never seen is
   * `{ version: null, definitions: [] }`.
   * @throws {UnknownSyncKindError} for a kind the server does not keep.
   */
  @Get('/:kind/:package')
  @Input(SyncPath)
  @Output(SyncStateDto)
  get(input: SyncPath): Promise<SyncState> {
    return contract(input);
  }

  /**
   * Registers the definitions as a whole or not at all, and answers the state after it. A definition
   * that the same or a higher version no longer has is marked `isUnused`, never deleted; an older
   * version only adds what is missing. The same call twice gives the same state.
   * @throws {UnknownSyncKindError} for a kind the server does not keep.
   */
  @Put('/:kind/:package')
  @BodyLimit(BODY_LIMIT_BYTES)
  @Input(SyncInput)
  @Output(SyncStateDto)
  put(input: SyncInput): Promise<SyncState> {
    return contract(input);
  }
}

/** Where a manifest was built from (`ManifestSource`). */
class ManifestSourceDto implements ManifestSource {
  @Field('string | undefined')
  repository?: string;
  @Field('string | undefined')
  directory?: string;
  @Field('string')
  commit!: string;
}

/** The reader of the manifest. */
class ManifestGeneratorDto {
  @Field('string')
  name!: string;
  @Field('string')
  version!: string;
}

/** The dependencies as they were resolved (`ManifestDependencies`). */
@Fqn(FQN)
export class ManifestDependenciesDto implements ManifestDependencies {
  @Field('string')
  digest!: string;
  @Field("'production'")
  scope!: 'production';
  @Field("'package-lock.json' | 'node_modules'")
  source!: ManifestDependencies['source'];
  @Field('Record<string, unknown>')
  sbom!: Record<string, unknown>;
}

/**
 * The manifest of a version (`ManifestPublication`). The package and the version are those of the
 * path; the body names them too, with the same values.
 */
export class ManifestInput implements ManifestPublication {
  @Path()
  @Field('leyyo.core.PlainText')
  package!: string;
  @Path()
  @Field('leyyo.core.PlainText')
  version!: string;
  /** The format of the body. */
  @Body()
  @Field('1')
  format!: 1;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  project?: string;
  @Body()
  @Field('leyyo.core.PlainText')
  digest!: string;
  @Body()
  @Field(ManifestSourceDto)
  source!: ManifestSource;
  @Body()
  @Field(ManifestGeneratorDto)
  generator!: ManifestPublication['generator'];
  @Body()
  @Field('Record<string, unknown>')
  manifest!: Record<string, unknown>;
  @Body()
  @Field('leyyo.cli.sync.ManifestDependenciesDto | undefined')
  dependencies?: ManifestDependencies;
}

/** What became of a publication (`ManifestPublicationResult`). */
class ManifestPublicationResultDto implements ManifestPublicationResult {
  @Field("'created' | 'same'")
  outcome!: 'created' | 'same';
  @Field('string')
  package!: string;
  @Field('string')
  version!: string;
  @Field('string')
  digest!: string;
  @Field("'created' | 'same' | undefined")
  dependencies?: 'created' | 'same';
}

/**
 * The manifests of packages, each version once and for good (`leyyo sync manifest`). Served like
 * `SyncApi`, with the application's own authentication.
 */
@Fqn(FQN)
@HttpApi('/leyyo/manifest')
export class ManifestApi {
  /**
   * Keeps the manifest and answers once it is stored: `created` with 201
   * (`ctx.find(HTTP_RESPONSE)?.setStatus(201)`), `same` with 200. The server computes the digests
   * itself (`manifestDigest`) and compares them with those sent.
   * @throws {ManifestConflictError} for a version kept with another digest; the first one stays.
   * @throws {InvalidPublicationError} for a digest that is not of the content.
   */
  @Put('/:package/:version')
  @BodyLimit(BODY_LIMIT_BYTES)
  @Input(ManifestInput)
  @Output(ManifestPublicationResultDto)
  put(input: ManifestInput): Promise<ManifestPublicationResult> {
    return contract(input);
  }
}
