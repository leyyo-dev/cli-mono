import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';

interface PackageJson {
  scripts: { build: string };
  dependencies?: { figlet?: string };
  peerDependencies?: { figlet?: string };
  devDependencies?: { figlet?: string };
}

const PACKAGE = fileURLToPath(new URL('../package.json', import.meta.url));
const pkg = JSON.parse(fs.readFileSync(PACKAGE, 'utf8')) as PackageJson;

describe('the font module of the banner', () => {
  test('[cli-t1169] figlet is no dependency of the published package, so the build script inlines it into dist/local/banner-font.js', () => {
    assert.equal(pkg.dependencies?.figlet, undefined);
    assert.equal(pkg.peerDependencies?.figlet, undefined);
    assert.notEqual(pkg.devDependencies?.figlet, undefined);
    const steps = pkg.scripts.build.split(' && ');
    const compile = steps.findIndex((s) => s.startsWith('tsc -p tsconfig.build.json'));
    const bundle = steps.findIndex(
      (s) =>
        s.startsWith('esbuild dist/local/banner-font.js --bundle') &&
        s.endsWith('--outfile=dist/local/banner-font.js'),
    );
    assert.ok(compile >= 0, 'the build compiles');
    assert.ok(bundle > compile, 'the bundling step runs after the compile step');
  });
});
