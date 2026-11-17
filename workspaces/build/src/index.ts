// The guard comes first: a second copy of the package fails before any of its code runs.
import './guard.ts';

export { runBuild, writeManifest } from './write.ts';
export { bundleAssets, type BundleAssets, type BundleAssetsResult } from './bundle-assets.ts';
