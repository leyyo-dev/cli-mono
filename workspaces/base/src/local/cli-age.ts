import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DeveloperError } from '@leyyo/core';
import { compareSemver, installedDir, jsonFile } from '@leyyo/cli-manifest';

const CLI_PACKAGE = '@leyyo/cli';

/**
 * How the running CLI compares with the one a project depends on. An older one, usually a global
 * `leyyo` left behind, knows older forms of the scripts and files and would write them over the
 * current ones (cli-1170).
 */
class CliAgeImpl {
  /** The version of the running CLI. */
  running(): string | undefined {
    return this._versionIn(fileURLToPath(new URL('../../package.json', import.meta.url)));
  }

  /** The version the project uses: the installed one, else the one of its package-lock.json. */
  ofProject(root: string): string | undefined {
    const installed = installedDir(root, CLI_PACKAGE);
    if (installed !== undefined) {
      return this._versionIn(path.join(installed, 'package.json'));
    }
    const lock = jsonFile.read(path.join(root, 'package-lock.json'));
    const packages = lock?.['packages'] as Record<string, { version?: unknown }> | undefined;
    const version = packages?.[`node_modules/${CLI_PACKAGE}`]?.version;
    return typeof version === 'string' ? version : undefined;
  }

  /**
   * Refuses to write into a project whose CLI is newer than the running one; a project that names
   * none is not compared.
   * @throws {DeveloperError} `leyyo.cli.older-than-project`.
   */
  checkFix(root: string, running = this.running()): void {
    const own = this.ofProject(root);
    if (running === undefined || own === undefined || compareSemver(running, own) >= 0) {
      return;
    }
    throw new DeveloperError(
      'leyyo.cli.older-than-project',
      `This leyyo runs ${CLI_PACKAGE} ${running}, the project uses ${own}; nothing was fixed`,
      {
        running,
        project: own,
        hint: 'An older CLI would write its older scripts and files over the current ones.',
        fix: 'Run the CLI of the project: npx leyyo doctor --fix (after npm install). To raise the global one: npm install -g @leyyo/cli-runner@latest',
      },
    );
  }

  private _versionIn(file: string): string | undefined {
    const version = jsonFile.read(file)?.['version'];
    return typeof version === 'string' ? version : undefined;
  }
}

/** Compares the running CLI with the one of a project. */
export const cliAge = new CliAgeImpl();
