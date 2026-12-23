import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { logger } from '@leyyo/core';
import { platformCatalog } from '@leyyo/platform';
import type * as Platform from '@leyyo/platform';
import { testKit } from '@leyyo/test';
import { doctor, newProject, type DoctorProblem, type Shell } from '@leyyo/cli';

// A catalog whose deployment files are not the ones the CLI once kept itself: Fly.io by another
// file, Render by none. Everything else of the package stays as it is.
vi.mock('@leyyo/platform', async (importOriginal) => {
  const real = await importOriginal<typeof Platform>();
  return {
    ...real,
    platformCatalog: real.platformCatalog.map((p) => {
      if (p.id === 'fly') {
        return { ...p, deployFiles: ['fly.staging.toml'] };
      }
      if (p.id === 'render') {
        return { ...p, deployFiles: undefined };
      }
      return p;
    }),
  };
});

afterEach(() => {
  logger.$testReset();
});

/** Runs nothing; every question fails, as outside a git repository. */
const quiet: Shell = {
  capture: () => {
    throw new RangeError('not a git repository');
  },
  run: () => undefined,
};

/** The findings of the platform check of a new application with the files given. */
function found(files: readonly string[]): DoctorProblem[] {
  const parent = testKit.tempFolder({}).path;
  const root = newProject(parent, 'shop', { shell: quiet, isGitInit: false }).dir;
  for (const file of files) {
    fs.writeFileSync(path.join(root, file), '');
  }
  return doctor(root, { env: {} }).problems.filter((p) => p.rule === 'leyyo.cli.platform');
}

describe(
  'doctor reads the deployment files from the catalog (cli-925)',
  { timeout: 30_000 },
  () => {
    test("[cli-t926] a platform is seen by the deployFiles of its entry in platformCatalog, and by no file of the CLI's own", () => {
      testMatch.same(platformCatalog.find((p) => p.id === 'fly')?.deployFiles, [
        'fly.staging.toml',
      ]);
      // The file the catalog names shows Fly.io.
      const [missing, reminder, ...rest] = found(['fly.staging.toml']);
      testMatch.same(rest, []);
      assert.match(missing?.message ?? '', /^Fly\.io is seen \(fly\.staging\.toml\)/);
      testMatch.like(reminder, { file: 'fly.staging.toml' });
      // The files the catalog does not name show nothing: no table is left in the CLI.
      testMatch.same(found(['fly.toml', 'render.yaml']), []);
      // An entry the catalog left as it was.
      assert.match(found(['heroku.yml'])[0]?.message ?? '', /^Heroku is seen \(heroku\.yml\)/);
    });
  },
);
