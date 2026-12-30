// The guard comes first: a second copy of the package fails before any of its code runs.
import './leyyo/guard.ts';

export {
  baggageCount,
  PROPAGATION_DEFAULT_MAX_BYTES,
  type BaggageCount,
  type BaggageFieldCount,
} from './baggage.ts';
export {
  CLI_CONTRACT,
  CLI_SHARED_OPTIONS,
  type CliCommandDeclaration,
  type CliDeclaration,
  type CliDefinition,
  type CliKindDeclaration,
  type CliOption,
  type CliPartDeclaration,
  type CliRequest,
  type CliSharedOption,
  type CliSyncDeclaration,
  type CliSyncRequest,
  type CliSyncResult,
} from './cli-contract.ts';
export { fieldDefaults, type FieldDefault, type FieldDefaults } from './field-defaults.ts';
export { manifestProblems, type ManifestProblem } from './checks.ts';
export { decoratorProblems } from './decorators.ts';
export { errorStatus, type ErrorStatus } from './error-status.ts';
export { errorTexts, type ErrorTexts, type ErrorTextsJson } from './error-texts.ts';
export { builtManifest, type BuiltManifest } from './built-manifest.ts';
export { crossProblems, dependencyManifests } from './deps.ts';
export {
  dependencyFile,
  type DependencyFile,
  type UnreadableFile,
  type UnreadableFiles,
} from './dependency-file.ts';
export { i18nDefinitions, type I18nDefinition, type I18nDefinitions } from './i18n-definitions.ts';
export { installedDir, linkedDir, MANIFEST_FILE, SUMMARY_FILE } from './installed.ts';
export { manifestDigest, type ManifestDigest } from './manifest-digest.ts';
export type {
  ManifestDependencies,
  ManifestPublication,
  ManifestPublicationResult,
  ManifestSource,
} from './manifest-publication.ts';
export {
  manifestSummaries,
  type ManifestSummaries,
  type ManifestSummary,
  type SummaryProblem,
} from './manifest-summary.ts';
export {
  manifestRef,
  type ManifestRef,
  type ParsedRef,
  type RefCall,
  type RefTarget,
  type ResolvedRef,
} from './manifest-ref.ts';
export { readManifest, scanPackage } from './extract.ts';
export {
  packageReference,
  type CapabilityNote,
  type DeveloperErrorNote,
  type PackageReference,
  type SignatureOptions,
  type UnreadDeveloperError,
} from './reference.ts';
export {
  configSections,
  type ConfigSection,
  type ConfigSectionKey,
  type ConfigSections,
} from './config-sections.ts';
export {
  projectLayout,
  type LayoutLeftover,
  type LayoutPaths,
  type ProjectLayout,
} from './project-layout.ts';
export {
  packageExtract,
  type ExtractedFile,
  type ExtractOptions,
  type ExtractResult,
  type PackageExtract,
} from './package-extract.ts';
export { packageTypes, type PackageTypes } from './package-types.ts';
export { jsonFile, type JsonFile } from './json-file.ts';
export {
  packageJson,
  type BrokenPackageJson,
  type PackageJson,
  type PackageJsonFile,
} from './package-json.ts';
export { compareSemver, parseSemver, type Semver } from './semver.ts';
export { projectWorkspaces, type ProjectWorkspaces } from './project-workspaces.ts';
export { packageNamespace, type PackageNamespace } from './package-namespace.ts';
export { packageReading, type LastingReading, type PackageReading } from './package-reading.ts';
export { moveLayout } from './layout-codemod.ts';
export { projectFiles, type ProjectFileProblem, type ProjectFiles } from './project-files.ts';
export { rewriteFormats, type CodemodChange, type CodemodResult } from './codemod.ts';
export {
  generateTypes,
  typesText,
  TYPES_FILE,
  TYPES_VERSION,
  type GenOptions,
  type DocTags,
  type GenResult,
  type HandlerRecord,
  type TypeField,
  type TypeRecord,
  type TypesFile,
} from './gen.ts';
export {
  generateLazy,
  isolatedProblems,
  type LazyGenControllerData,
  type LazyGenMethod,
  type IsolatedGenHandle,
  type LazyGenRecord,
  type LazyGenUnit,
  type LazyGenModule,
  type LazyGenResult,
  type LazyGenRoute,
  type LazyGenSecurity,
} from './lazy.ts';
export {
  generateModels,
  type ModelAlias,
  type ModelsGenOptions,
  type ModelsGenResult,
} from './models.ts';
export {
  fieldReview,
  type FieldReview,
  type FieldReviewOptions,
  type FieldReviewResult,
  type RedundantRule,
} from './field-review.ts';
export {
  fillTypes,
  narrowsType,
  unfilledFields,
  type FillChange,
  type FillOptions,
  type FillProblem,
  type FillResult,
} from './fill.ts';
export {
  emptyNoteOf,
  kindCounts,
  LIST_COVERS,
  LIST_WORDS,
  listOf,
  renderListing,
  type ListOptions,
  type Listing,
  type ListingFormat,
} from './listing.ts';
export type {
  Manifest,
  ManifestCrud,
  ManifestDeprecation,
  ManifestEntry,
  ManifestEnumField,
  ManifestField,
  ManifestLimits,
  ManifestHubArea,
  ManifestHubChannel,
  ManifestLive,
  ManifestCheck,
  ManifestLiveTopic,
  ManifestModel,
  ManifestPropagation,
  ManifestReference,
  ManifestRelation,
  ManifestRoute,
  ManifestExports,
  ManifestSameName,
  ManifestTable,
  PackageObjects,
} from './manifest.ts';
export {
  BASELINE_SINCE,
  SINCE_FILE,
  sinceLedger,
  type SinceLedger,
  type SinceLedgerFile,
} from './since-ledger.ts';
