import './guard.ts';

export { CLUSTER_FILE, Cluster, type PublishOptions, type PublishSummary } from './cluster.ts';
export { ClusterFileDto, ClusterRegistryDto, parseClusterFile } from './cluster-file.ts';
export { cli, type Cli } from './commands.ts';
export { manifestProblems, type ManifestProblem } from './manifest/checks.ts';
export { decoratorProblems } from './manifest/decorators.ts';
export { crossProblems, dependencyManifests, MANIFEST_FILE } from './manifest/deps.ts';
export { readManifest } from './manifest/extract.ts';
export {
  fillTypes,
  narrowsType,
  unfilledFields,
  type FillChange,
  type FillOptions,
  type FillProblem,
  type FillResult,
} from './manifest/fill.ts';
export {
  emptyNoteOf,
  LIST_COVERS,
  LIST_WORDS,
  listOf,
  renderListing,
  type Listing,
  type ListingFormat,
} from './manifest/listing.ts';
export type {
  Manifest,
  ManifestCrud,
  ManifestEntry,
  ManifestEnumField,
  ManifestField,
  ManifestModel,
  ManifestRelation,
  ManifestRoute,
} from './manifest/manifest.ts';
export { CliCommandError } from './cli-command.error.ts';
export {
  generate,
  generateKinds,
  type GenerateOptions,
  type GenerateResult,
} from './generate/generate.ts';
export type { GeneratedFile } from './generate/draft.ts';
export { newProject, type NewProjectOptions, type NewProjectResult } from './new/new-project.ts';
export { compareVersions, Project, type GitState, type PackageInfo } from './project.ts';
export { nodeShell, type Shell } from './shell.ts';
export { addPackage, type AddedDependency, type AddOptions, type AddResult } from './local/add.ts';
export {
  dependencyInfo,
  updateDependencies,
  type DependencyChange,
  type DependencyCopy,
  type DependencyInfo,
  type DependencyOptions,
  type DependencyUse,
  type UpdateOptions,
} from './local/deps.ts';
export { doctor, type DoctorProblem, type DoctorResult } from './local/doctor.ts';
export { bannerOf, copyAssets, packageDirs, writeBanner, writeBanners } from './local/files.ts';
export { cleanCheck, gitRoot, guard, guardProblems, type GuardProblem } from './local/git.ts';
export { installGuard, PRE_COMMIT } from './local/hook.ts';
export { minify, type MinifiedFile } from './local/minify.ts';
export { runTask, type RunTaskOptions } from './local/run-task.ts';
export { start } from './local/start.ts';
export {
  commit,
  DEFAULT_REGISTRIES,
  publish,
  publishTargets,
  type CommitOptions,
  type CommitResult,
  type PublishLocalOptions,
  type PublishTarget,
} from './local/release.ts';
export {
  bump,
  compareSemver,
  nextVersion,
  parseSemver,
  versionFiles,
  type BumpResult,
  type BumpStep,
} from './local/version.ts';
