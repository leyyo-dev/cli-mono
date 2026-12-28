import './leyyo/guard.ts';
import './literals.ts';

export { CLUSTER_FILE, Cluster, type PublishOptions, type PublishSummary } from './cluster.ts';
export { ClusterFileDto, ClusterRegistryDto, parseClusterFile } from './cluster-file.ts';
export { cli, type Cli } from './commands.ts';
export { CliCommandError } from './cli-command.error.ts';
export {
  generate,
  generateKinds,
  type GenerateOptions,
  type GenerateResult,
} from './generate/generate.ts';
export type { GeneratedFile } from './generate/draft.ts';
export {
  defaultFqnPrefix,
  newProject,
  type NewProjectOptions,
  type NewProjectResult,
} from './new/new-project.ts';
export { NewTemplateItems, type NewTemplate } from './new/new-template.ts';
export { compareVersions, Project, type GitState, type PackageInfo } from './project.ts';
export { CAPTURE_MAX_BYTES, nodeShell, NO_TIMEOUT, type Shell } from './shell.ts';
export {
  AGENTS_FILE,
  agentContext,
  type AgentContext,
  type AgentContextResult,
  type AgentDoc,
} from './local/agent-context.ts';
export { addPackage, type AddedDependency, type AddOptions, type AddResult } from './local/add.ts';
export {
  cacheTool,
  type CacheEntry,
  type CacheScanOptions,
  type CacheTool,
} from './local/cache.ts';
export { idCounter, type IdCheck, type IdCounter } from './local/ids.ts';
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
export { codemods, type Codemod, type Codemods } from './local/codemods.ts';
export {
  doctor,
  type DoctorOptions,
  type DoctorProblem,
  type DoctorResult,
} from './local/doctor.ts';
export {
  packageSearch,
  type PackageSearch,
  type SearchHit,
  type SearchOptions,
} from './local/search.ts';
export {
  leyyoMcp,
  type DocSection,
  type LeyyoMcp,
  type McpContext,
  type McpTool,
} from './local/mcp.ts';
export { changelog, CHANGELOG_FILE, type Changelog } from './local/changelog.ts';
export { packageStability, type PackageStability, type Stability } from './local/stability.ts';
export {
  readmeGuarantees,
  type ReadmeGuarantee,
  type ReadmeGuarantees,
} from './local/readme-guarantees.ts';
export { doctorLint, type DoctorLint } from './local/doctor-lint.ts';
export {
  staticProject,
  type ConfigPlace,
  type PackageUsage,
  type PresetEntry,
  type PresetScan,
  type StaticConfig,
  type StaticProject,
} from './local/static-project.ts';
export {
  transportExceptions,
  type TransportExceptionEntry,
  type TransportExceptionScan,
  type TransportExceptions,
} from './local/transport-exceptions.ts';
export {
  editorFiles,
  type EditorFiles,
  type EditorOptions,
  type EditorResult,
} from './local/editor.ts';
export { bannerOf, copyAssets, packageDirs, writeBanner, writeBanners } from './local/files.ts';
export {
  changedVersionFiles,
  cleanCheck,
  gitRoot,
  guard,
  guardProblems,
  headVersions,
  RESET_ENV,
  RESET_FILE,
  resetFileOf,
  gitDirOf,
  stagedFileOf,
  STAGED_FILE,
  takeReset,
  type GuardProblem,
  type GuardProblemKind,
} from './local/git.ts';
export { installGuard, PRE_COMMIT } from './local/hook.ts';
export { minify, type MinifiedFile } from './local/minify.ts';
export { runTask, type RunTaskOptions } from './local/run-task.ts';
export { appTask, type AppTask, type AppTaskOptions, type AppTaskSpec } from './local/app-task.ts';
export {
  CATALOG_OUT,
  CATALOG_TASK,
  catalogTask,
  type CatalogCore,
  type CatalogHostCore,
  type CatalogTask,
  type RuntimeCatalog,
  type RuntimeDecorator,
  type RuntimeStereotype,
} from './local/catalog-task.ts';
export {
  CATALOG_PARTS,
  runtimeCatalog,
  type CatalogPart,
  type RuntimeCatalogReader,
} from './local/runtime-catalog.ts';
export { explain, type ExplainOptions } from './local/explain.ts';
export {
  explainCollector,
  type ExplainCollector,
  type ExplainCore,
} from './local/explain-collector.ts';
export { explainRenderer, type ExplainRenderer } from './local/explain-renderer.ts';
export {
  EXPLAIN_OUT,
  EXPLAIN_TASK,
  explainTask,
  type ExplainHostCore,
  type ExplainTask,
} from './local/explain-task.ts';
export type {
  ClassExplanation,
  ExplainDecorator,
  ExplainDependency,
  ExplainField,
  ExplainIo,
  ExplainMiss,
  ExplainOutcome,
  ExplainRule,
  ExplainStage,
  ExplainStep,
  ExplainThrows,
  ExplainType,
  ExplainValue,
  Explanation,
  FieldExplanation,
  HandlerExplanation,
} from './local/explain-types.ts';
export { start } from './local/start.ts';
export {
  dev,
  nodeProbe,
  type DevContainerState,
  type DevOptions,
  type DevProbe,
  type DevResult,
  type DevServerResult,
} from './local/dev.ts';
export {
  devServices,
  type DevOutsideAddress,
  type DevServiceResult,
  type DevServices,
  type DevServicesOptions,
  type DevServicesResult,
} from './local/dev-services.ts';
export {
  serviceRunner,
  type ServiceChild,
  type ServiceExit,
  type ServiceRunner,
  type ServiceRunnerOptions,
  type ServiceRunResult,
  type ServiceSignals,
  type ServiceSpec,
} from './local/service-runner.ts';
export { serviceOrder, type ServiceOrder, type ServiceOrderResult } from './local/service-order.ts';
export {
  DEV_USER_FILE,
  loadDevCatalog,
  type DevCatalog,
  type DevDriver,
  type DevOverrides,
  type DevReady,
  type DevServer,
} from './local/dev-catalog.ts';
export {
  DEV_COMPOSE_FILE,
  DEV_COMPOSE_PROJECT,
  devComposeOf,
  devComposeText,
  type DevCompose,
} from './local/dev-compose.ts';
export { mergeEnv, type EnvBlock, type EnvMerge } from './local/dev-env.ts';
export { DevNotReadyError } from './dev-not-ready.error.ts';
export {
  commit,
  DEFAULT_REGISTRIES,
  publish,
  publishTargets,
  resetCommit,
  type CommitResult,
  type PublishLocalOptions,
  type PublishTarget,
  type ResetCommitResult,
} from './local/release.ts';
export {
  bump,
  changedPackages,
  compareSemver,
  isAbove,
  isVersionRange,
  leaves,
  nextVersion,
  parseSemver,
  reset,
  satisfies,
  versionFiles,
  type BumpResult,
  type BumpStep,
  type RaisedVersion,
  type ResetResult,
} from './local/version.ts';
export {
  convertNest,
  renderConvertReport,
  type ConvertMove,
  type ConvertOptions,
  type ConvertReport,
} from './convert/nest-convert.ts';
export {
  CONVERT_JSON,
  CONVERT_MD,
  CONVERT_TAG,
  convertMarkers,
  readConvertRecord,
  renderConvertRecord,
  type ConvertFields,
  type ConvertItem,
  type ConvertMarker,
  type ConvertRecord,
} from './convert/convert-record.ts';
export {
  checkConvert,
  clearConvert,
  renderConvertFinding,
  type ConvertCheck,
  type ConvertClear,
  type ConvertFinding,
} from './convert/convert-check.ts';
export { ConvertKindItems, type ConvertKind } from './convert/convert-kind.ts';
export { ConvertKeyItems, type ConvertKey } from './convert/convert-key.ts';
export { ConvertReasonItems, type ConvertReason } from './convert/convert-reason.ts';
