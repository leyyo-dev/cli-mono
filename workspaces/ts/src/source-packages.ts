import fs from 'node:fs';
import path from 'node:path';
import type ts from 'typescript';
import { projectLayout, sourceNames } from '@leyyo/cli-manifest/names';
import type { EditorPackage } from './types.ts';

/** A package.json read once per change of the file. */
interface CachedJson {
  readonly mtimeMs: number;
  readonly json: Readonly<Record<string, unknown>> | undefined;
}

/**
 * The package of a source file, as the manifest reader and `@leyyo/cli-eslint` see it: the folder
 * above the last `src/` of its path, with a package.json. The FQN prefix comes from the program's
 * own namespace file, `src/leyyo/namespace.ts` or `src/namespace.ts` (what the editor holds, saved
 * or not), else from the file on disk.
 */
export interface SourcePackages {
  /** The package of `fileName`; `undefined` outside a `src` folder of a package. */
  of(fileName: string, program: ts.Program | undefined): EditorPackage | undefined;
  /**
   * The namespace file of the package in `dir`, relative to it, in the program or on disk; where it
   * is to be written when there is none (`projectLayout.namespaceIn`).
   */
  namespaceOf(dir: string, program: ts.Program | undefined): string;
  /** Whether `fileName` is a test (`*.test.ts`, `*.spec.ts`) or a declaration file. */
  isSkipped(fileName: string): boolean;
}

class SourcePackagesImpl implements SourcePackages {
  private readonly _jsons = new Map<string, CachedJson>();

  of(fileName: string, program: ts.Program | undefined): EditorPackage | undefined {
    const file = fileName.split(path.sep).join('/');
    const at = file.lastIndexOf('/src/');
    if (at === -1) {
      return undefined;
    }
    const dir = file.slice(0, at);
    const json = this._json(path.join(dir, 'package.json'));
    if (json === undefined) {
      return undefined;
    }
    const fqnFile = `${dir}/${this.namespaceOf(dir, program)}`;
    const text =
      program?.getSourceFile(fqnFile)?.text ??
      (fs.existsSync(fqnFile) ? fs.readFileSync(fqnFile, 'utf8') : undefined);
    const name = typeof json['name'] === 'string' ? json['name'] : path.basename(dir);
    return {
      dir,
      name,
      fqnPrefix: text === undefined ? undefined : sourceNames.fqnPrefixOf(text, name),
      json,
    };
  }

  namespaceOf(dir: string, program: ts.Program | undefined): string {
    return projectLayout.namespaceIn(
      dir,
      (file) =>
        program?.getSourceFile(file.split(path.sep).join('/')) !== undefined || fs.existsSync(file),
    );
  }

  isSkipped(fileName: string): boolean {
    return /\.(test|spec)\.[cm]?[jt]sx?$/.test(fileName) || /\.d\.[cm]?ts$/.test(fileName);
  }

  private _json(file: string): Readonly<Record<string, unknown>> | undefined {
    const mtimeMs = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
    if (mtimeMs === undefined) {
      return undefined;
    }
    const cached = this._jsons.get(file);
    if (cached?.mtimeMs === mtimeMs) {
      return cached.json;
    }
    let json: Readonly<Record<string, unknown>> | undefined;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      json =
        typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : undefined;
    } catch {
      // A package.json being typed is no package for now.
      json = undefined;
    }
    this._jsons.set(file, { mtimeMs, json });
    return json;
  }
}

/** The package of a source file. */
export const sourcePackages: SourcePackages = new SourcePackagesImpl();
