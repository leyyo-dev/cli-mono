import fs from 'node:fs';
import path from 'node:path';
import { strict as assert } from 'node:assert';
import { describe, test } from 'vitest';
import { testKit } from '@leyyo/test';
import { type ClassDeclaration, type Node, SyntaxKind } from 'ts-morph';
import { declaredNames } from '../src/declared-names.ts';
import { fileIndex } from '../src/file-index.ts';
import { packageReading } from '../src/package-reading.ts';

/** A package with the given files, by their path in it. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const dir = testKit.tempFolder({}).path;
  for (const [file, text] of Object.entries({
    'package.json': JSON.stringify({ name: '@acme/app', dependencies: { '@acme/base': '1.0.0' } }),
    'node_modules/@acme/base/package.json': JSON.stringify({
      name: '@acme/base',
      version: '1.0.0',
      types: 'dist/index.d.ts',
    }),
    ...files,
  })) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  return dir;
}

/** Where a declaration stands: `src/dto.ts OrderDto`. */
function placeOf(dir: string, node: Node): string {
  const file = path.relative(
    fs.realpathSync(dir),
    fs.realpathSync(node.getSourceFile().getFilePath()),
  );
  const name = node.getSymbol()?.getName() ?? '';
  return `${file.split(path.sep).join('/')} ${name}`;
}

/** What the type checker says `name` stands for. */
function checked(name: Node): readonly Node[] {
  const symbol = name.getSymbol();
  const target = symbol?.isAlias() === true ? symbol.getAliasedSymbol() : symbol;
  return target?.getDeclarations() ?? [];
}

const PACKAGE = {
  'node_modules/@acme/base/dist/index.d.ts': [
    "export * from './records.js';",
    "export { Hidden as Shown } from './hidden.js';",
    "import { Hidden } from './hidden.js';",
    'export { Hidden as Again };',
  ].join('\n'),
  'node_modules/@acme/base/dist/records.d.ts':
    'export declare class BaseRecord { id: number }\nexport interface Page<T = string> { items: T[] }\n',
  'node_modules/@acme/base/dist/hidden.d.ts': 'export declare class Hidden {}\n',
};

describe('declared names', () => {
  test('[cli-t1189] a name of a type is read from the files as the type checker reads it: of the file, imported, renamed, re-exported, by default, of a package through its re-exports', () => {
    const dir = makePackage({
      ...PACKAGE,
      'src/dto.ts': 'export class OrderDto {}\nexport interface Line { a: string }\n',
      'src/kind.ts': 'class Kind {}\nexport default Kind;\n',
      'src/all.ts': "export * from './dto.ts';\nexport { Line as Row } from './dto.ts';\n",
      'src/use.ts': [
        "import { OrderDto as Order, Row } from './all.ts';",
        "import Kind from './kind.ts';",
        "import { Again, BaseRecord, type Page, Shown } from '@acme/base';",
        'enum Own { A = 1 }',
        'export class Use<T> {',
        '  a!: Order; b!: Row; c!: Kind; d!: Again; e!: BaseRecord; f!: Page; g!: Shown; h!: Own; i!: T;',
        '  run(Row: Order): Page { return Row as never; }',
        '}',
      ].join('\n'),
    });
    const file = packageReading.project(dir).getSourceFileOrThrow('use.ts');
    const names = file
      .getClassOrThrow('Use')
      .getDescendantsOfKind(SyntaxKind.TypeReference)
      .map((r) => r.getTypeName());
    assert.equal(names.length, 11);
    for (const name of names) {
      const read = declaredNames.read(name);
      assert.notEqual(read, undefined, name.getText());
      assert.deepEqual(
        read?.map((n) => placeOf(dir, n)),
        checked(name).map((n) => placeOf(dir, n)),
        name.getText(),
      );
    }
  });

  test('[cli-t1190] what the files do not say is left to the type checker: a name inside a function, a parameter, an unknown global; a well-known global has no declaration, unless the file imports the name', () => {
    const dir = makePackage({
      'src/date.ts': 'export class Date {}\n',
      'src/own.ts': "import { Date } from './date.ts';\nexport let a: Date;\n",
      'src/use.ts': [
        'export class Row {}',
        'export function run(Row: number) { class Inner {} let x: Inner; return x!; }',
        'export let when: Date;',
        'export let list: AsyncIterable<string>;',
      ].join('\n'),
    });
    const project = packageReading.project(dir);
    const nameIn = (file: string, text: string): Node => {
      const found = project
        .getSourceFileOrThrow(file)
        .getDescendantsOfKind(SyntaxKind.TypeReference)
        .find((r) => r.getTypeName().getText() === text);
      assert.ok(found);
      return found.getTypeName();
    };
    assert.equal(declaredNames.read(nameIn('use.ts', 'Inner')), undefined);
    assert.equal(declaredNames.read(nameIn('use.ts', 'AsyncIterable')), undefined);
    assert.deepEqual(declaredNames.read(nameIn('use.ts', 'Date')), []);
    assert.equal(declaredNames.read(nameIn('own.ts', 'Date'))?.length, 1);
    assert.equal(declaredNames.of(nameIn('use.ts', 'Inner')).length, 1);
  });

  test('[cli-t1191] the class another one extends is found in the package, in a package and through remoteContract.of; none for a class of the language', () => {
    const dir = makePackage({
      ...PACKAGE,
      'src/api.ts': 'export class OrderApi {}\n',
      'src/use.ts': [
        "import { OrderApi } from './api.ts';",
        "import { BaseRecord } from '@acme/base';",
        'declare const remoteContract: { of<T>(api: T): T };',
        'export class A extends OrderApi {}',
        'export class B extends BaseRecord {}',
        'export class C extends remoteContract.of(OrderApi) {}',
        'export class D extends Error {}',
        'export class E {}',
      ].join('\n'),
    });
    const file = packageReading.project(dir).getSourceFileOrThrow('use.ts');
    const baseOf = (name: string): string | undefined => {
      const base: ClassDeclaration | undefined = declaredNames.baseOf(file.getClassOrThrow(name));
      return base === undefined ? undefined : placeOf(dir, base);
    };
    assert.equal(baseOf('A'), 'src/api.ts OrderApi');
    assert.equal(baseOf('B'), 'node_modules/@acme/base/dist/records.d.ts BaseRecord');
    assert.equal(baseOf('C'), 'src/api.ts OrderApi');
    assert.equal(baseOf('D'), undefined);
    assert.equal(baseOf('E'), undefined);
  });

  test('[cli-t1192] a file is walked once while its text stays, and again after a change', () => {
    const dir = makePackage({
      'src/a.ts': "import { B as C } from './b.ts';\nexport class A {}\n",
    });
    const file = packageReading.project(dir).getSourceFileOrThrow('a.ts');
    const classes = fileIndex.nodes(file, SyntaxKind.ClassDeclaration);
    assert.equal(fileIndex.nodes(file, SyntaxKind.ClassDeclaration), classes);
    assert.deepEqual(fileIndex.imports(file).get('C'), { name: 'B', from: './b.ts' });
    file.replaceWithText('export class A {}\nexport class D {}\n');
    assert.deepEqual(
      fileIndex.nodes(file, SyntaxKind.ClassDeclaration).map((c) => c.getName()),
      ['A', 'D'],
    );
    assert.equal(fileIndex.imports(file).size, 0);
  });
});
