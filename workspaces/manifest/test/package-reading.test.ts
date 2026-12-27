import fs from 'node:fs';
import path from 'node:path';
import { strict as assert } from 'node:assert';
import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { packageReading, readManifest } from '@leyyo/cli-manifest';

/** A package with the given sources below `src`. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const dir = testKit.tempFolder({}).path;
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@acme/app' }));
  for (const [file, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, 'src', file), text);
  }
  return dir;
}

const ERROR = (name: string, before = ''): string =>
  `@ErrorDef({ message: 'x', fqn: 'velo.${name}' })\n${before}class ${name} extends BaseError {}\n`;

describe('package reading', () => {
  test('[cli-t984] what a file exports is read from its syntax as the type checker reads it: export, export { X }, renamed, by default; an export of another file is none of its own', () => {
    const dir = makePackage({
      'a.ts': [
        ERROR('PlainError', 'export '),
        ERROR('ListedError'),
        ERROR('RenamedError'),
        ERROR('DefaultError'),
        ERROR('HiddenError'),
        ERROR('ElsewhereError'),
        'export { ListedError, RenamedError as OtherError };',
        "export { ElsewhereError } from './b.ts';",
        'export default DefaultError;',
      ].join('\n'),
      'b.ts': ERROR('ElsewhereError', 'export ').replace('velo.', 'velo.b.'),
      'c.ts': `${ERROR('AliasError')}export { AliasError as default };\n`,
      'd.ts': ERROR('DirectError', 'export default '),
    });
    const isExported = Object.fromEntries(
      readManifest(dir).entries.map((e) => [`${e.file} ${e.name}`, e.isExported]),
    );
    testMatch.same(isExported, {
      'src/a.ts PlainError': true,
      'src/a.ts ListedError': true,
      'src/a.ts RenamedError': true,
      'src/a.ts DefaultError': true,
      'src/a.ts HiddenError': false,
      'src/a.ts ElsewhereError': false,
      'src/b.ts ElsewhereError': true,
      'src/c.ts AliasError': true,
      'src/d.ts DirectError': true,
    });
    // The same answers as ts-morph gives with the type checker.
    for (const file of packageReading.project(dir).getSourceFiles()) {
      for (const cls of file.getClasses()) {
        const key = `src/${file.getBaseName()} ${cls.getName() ?? ''}`;
        assert.equal(isExported[key], cls.isExported(), key);
      }
    }
  });

  test('[cli-t985] inside a share a manifest is read once, inside keep the files are parsed once, of the kept package only; after it everything is read again', () => {
    const dir = makePackage({ 'a.ts': ERROR('FirstError', 'export ') });
    const other = makePackage({ 'a.ts': ERROR('OtherError', 'export ') });
    const names = (): string[] => readManifest(dir).entries.map((e) => e.name);
    const add = (): void => {
      fs.writeFileSync(path.join(dir, 'src/b.ts'), ERROR('SecondError', 'export '));
    };
    packageReading.share(() => {
      const first = readManifest(dir);
      add();
      assert.equal(readManifest(dir), first);
      // A share inside another shares with it.
      assert.equal(
        packageReading.share(() => readManifest(dir)),
        first,
      );
      // Without keep nothing parsed is held.
      assert.notEqual(packageReading.project(dir), packageReading.project(dir));
    });
    testMatch.same(names(), ['FirstError', 'SecondError']);
    const file = path.join(dir, 'src/a.ts');
    const kept = packageReading.keep(dir, () => {
      const project = packageReading.project(dir);
      assert.equal(packageReading.project(dir), project);
      assert.equal(packageReading.tree(file), project.getSourceFile(file)?.compilerNode);
      assert.notEqual(packageReading.project(other), packageReading.project(other));
      return project;
    });
    assert.notEqual(packageReading.project(dir), kept);
    // A question that throws ends the share too.
    assert.throws(() =>
      packageReading.keep(dir, () => {
        throw new RangeError('stop');
      }),
    );
    fs.rmSync(path.join(dir, 'src/b.ts'));
    testMatch.same(names(), ['FirstError']);
  });

  test('[cli-t1078] a lasting reading keeps the parsed files from one run to the next: an unchanged file is the same object, a changed one is read again, a new one is added and a removed one dropped; nothing of once is kept', () => {
    const dir = makePackage({ 'a.ts': 'export const a = 1;\n', 'b.ts': 'export const b = 1;\n' });
    const src = (file: string): string => path.join(dir, 'src', file);
    const lasting = packageReading.lasting(dir);
    const read = (): { project: ReturnType<typeof packageReading.project>; onceCount: number } => {
      let onceCount = 0;
      const project = lasting.run(() => {
        packageReading.once('x', () => (onceCount += 1));
        packageReading.once('x', () => (onceCount += 1));
        return packageReading.project(dir);
      });
      return { project, onceCount };
    };
    const first = read();
    assert.equal(first.onceCount, 1);
    const a = first.project.getSourceFileOrThrow(src('a.ts'));
    const b = first.project.getSourceFileOrThrow(src('b.ts'));

    fs.writeFileSync(src('b.ts'), 'export const b = 2;\n');
    fs.writeFileSync(src('c.ts'), 'export const c = 1;\n');
    const second = read();
    // The same project, one read of once per run.
    assert.equal(second.project, first.project);
    assert.equal(second.onceCount, 1);
    assert.equal(second.project.getSourceFile(src('a.ts')), a);
    assert.equal(b.getFullText(), 'export const b = 2;\n');
    assert.equal(second.project.getSourceFile(src('c.ts'))?.getFullText(), 'export const c = 1;\n');

    fs.rmSync(src('c.ts'));
    const third = read();
    assert.equal(third.project.getSourceFile(src('c.ts')), undefined);
    // Outside a run nothing is kept.
    assert.notEqual(packageReading.project(dir), third.project);
  });
});
