import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testKit } from '@leyyo/test';
import { COVERAGE_FILE, packageCoverage, runBuild } from '@leyyo/build';

const count = (total: number, covered: number): Record<string, number> => ({
  total,
  covered,
  skipped: 0,
  pct: total === 0 ? 100 : (100 * covered) / total,
});

const entry = (
  lines: [number, number],
  functions: [number, number],
  branches: [number, number],
): Record<string, Record<string, number>> => ({
  lines: count(...lines),
  statements: count(...lines),
  functions: count(...functions),
  branches: count(...branches),
});

/** A monorepo whose coverage ran at its root, with the files of two workspaces. */
function makeRepo(): { readonly root: string; readonly build: string } {
  const root = fs.realpathSync(
    testKit.tempFolder({
      'workspaces/build/package.json': JSON.stringify({ name: '@acme/build', version: '2.0.41' }),
      'workspaces/build-extra/package.json': JSON.stringify({ name: '@acme/x', version: '1.0.0' }),
    }).path,
  );
  const build = path.join(root, 'workspaces/build');
  const summary = {
    total: entry([1000, 1], [10, 1], [10, 1]),
    [path.join(build, 'src/a.ts')]: entry([3, 2], [1, 1], [0, 0]),
    [path.join(build, 'src/b.ts')]: entry([6, 6], [2, 1], [0, 0]),
    [path.join(root, 'workspaces/build-extra/src/c.ts')]: entry([100, 0], [5, 0], [4, 0]),
  };
  fs.mkdirSync(path.join(root, 'coverage'));
  fs.writeFileSync(path.join(root, 'coverage/coverage-summary.json'), JSON.stringify(summary));
  return { root, build };
}

const sink = (): { out: Writable; text: () => string } => {
  let text = '';
  const out = new Writable({
    write(chunk: Buffer, _encoding, done) {
      text += chunk.toString();
      done();
    },
  });
  return { out, text: () => text };
};

describe('the coverage a package ships (site-32)', () => {
  test('[cli-t536] leyyo-build coverage counts the files of the package from the nearest summary', () => {
    const { build } = makeRepo();
    const { out, text } = sink();
    assert.equal(runBuild(['coverage'], build, out), 0);
    assert.equal(
      text(),
      `coverage written: ${COVERAGE_FILE} (from ${path.join('..', '..', 'coverage', 'coverage-summary.json')})\n`,
    );
    const written = fs.readFileSync(path.join(build, COVERAGE_FILE), 'utf8');
    assert.deepEqual(JSON.parse(written), {
      version: '2.0.41',
      total: {
        lines: { total: 9, covered: 8, skipped: 0, pct: 88.88 },
        statements: { total: 9, covered: 8, skipped: 0, pct: 88.88 },
        functions: { total: 3, covered: 2, skipped: 0, pct: 66.66 },
        branches: { total: 0, covered: 0, skipped: 0, pct: 100 },
      },
    });
    assert.ok(written.endsWith('\n'));
    assert.equal(runBuild(['coverage', build], '/', sink().out), 0);
    assert.equal(fs.readFileSync(path.join(build, COVERAGE_FILE), 'utf8'), written);
  });

  test('[cli-t537] nothing is written without a summary that has files of the package', () => {
    const { root, build } = makeRepo();
    const alone = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@acme/alone', version: '1.0.0' }),
    }).path;
    const missing = packageCoverage.write(alone);
    assert.equal(missing.isWritten, false);
    assert.match(
      missing.reason,
      /^no coverage\/coverage-summary\.json \(run vitest run --coverage/,
    );
    const other = path.join(root, 'other.json');
    fs.writeFileSync(other, JSON.stringify({ total: entry([1, 1], [1, 1], [1, 1]) }));
    const { out, text } = sink();
    assert.equal(runBuild(['coverage', '--summary', other], build, out), 1);
    assert.equal(text(), `coverage not written: ${other} has no file of ${build}\n`);
    fs.writeFileSync(other, '{ not json');
    const broken = packageCoverage.write(build, other);
    assert.deepEqual(broken, { isWritten: false, reason: `${other} is not JSON` });
    const unversioned = testKit.tempFolder({ 'package.json': '{"name":"x"}' }).path;
    assert.equal(packageCoverage.write(unversioned, other).isWritten, false);
    assert.equal(fs.existsSync(path.join(build, COVERAGE_FILE)), false);
    assert.equal(fs.existsSync(path.join(alone, COVERAGE_FILE)), false);
  });
});
