// The guard comes first: a second copy of the package fails before any of its code runs.
import './leyyo/guard.ts';

export { checkNamespace, runBuild, writeManifest } from './write.ts';
export {
  packageBuild,
  type PackageBuild,
  type PackageBuildOptions,
  type PackageBuildResult,
} from './package-build.ts';
export { packageAssets, type PackageAssets } from './package-assets.ts';
export { llmsDoc, LLMS_FILE, type LlmsDoc, type LlmsForm } from './llms.ts';
export { deprecationWarnings, type DeprecationWarnings } from './deprecation-warnings.ts';
export { limitWarnings, type LimitWarnings } from './limit-warnings.ts';
export {
  removedLedger,
  REMOVED_DIST_FILE,
  REMOVED_FILE,
  type RemovedLedger,
  type RemovedLedgerDeprecated,
  type RemovedLedgerFile,
  type RemovedLedgerRemoved,
  type RemovedLedgerResult,
} from './removed-ledger.ts';
export {
  BASELINE_SINCE,
  SINCE_FILE,
  sinceLedger,
  type SinceLedger,
  type SinceLedgerFile,
} from '@leyyo/cli-manifest';
export {
  graphqlSchema,
  SCHEMA_FILE,
  type GraphqlSchema,
  type GraphqlSchemaResult,
} from './schema.ts';
export {
  bundleAssets,
  type BundleAssets,
  type BundleAssetsResult,
  type BundleModuleResult,
} from './bundle-assets.ts';
export {
  COVERAGE_FILE,
  packageCoverage,
  type CoverageCount,
  type PackageCoverage,
  type PackageCoverageFile,
  type PackageCoverageResult,
} from './package-coverage.ts';
export {
  LISTS_END,
  LISTS_START,
  readmeLists,
  type ReadmeLists,
  type ReadmeListsResult,
} from './readme-lists.ts';
export { projectLint, type ProjectLint, type ProjectLintOptions } from './project-lint.ts';
export {
  packageSbom,
  SBOM_FILE,
  type PackageSbom,
  type PackageSbomResult,
  type SbomComponent,
  type SbomDocument,
  type SbomLicense,
  type PackageSbomDocument,
} from './sbom.ts';
