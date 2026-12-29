import fs from 'node:fs';
import path from 'node:path';
import { Linter } from 'eslint';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import parser from '@typescript-eslint/parser';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import leyyo from '@leyyo/cli-eslint';

const NAMESPACE =
  "import { defineNamespace } from '@leyyo/core';\nexport const FQN = defineNamespace('velo.shop');\n";
const HEAD =
  "import { Field, Fqn } from '@leyyo/core';\nimport { FQN } from './leyyo/namespace.ts';\n";

/** A package on disk: the rules read the files the linted one names. */
class ShopPackage {
  readonly dir: string;

  constructor(files: Readonly<Record<string, string>>) {
    this.dir = fs.realpathSync(
      testKit.tempFolder({ 'src/leyyo/namespace.ts': NAMESPACE, ...files }).path,
    );
  }

  /** The messages of one rule on a file, and the text after its fixes. */
  lint(rule: string, file: string): { found: Linter.LintMessage[]; fixed: string } {
    const linter = new Linter({ cwd: this.dir });
    const config: Linter.Config = {
      files: ['**/*.ts'],
      languageOptions: { parser },
      plugins: { leyyo },
      rules: { [`leyyo/${rule}`]: 'error' },
    };
    const text = fs.readFileSync(path.join(this.dir, file), 'utf8');
    const filename = path.join(this.dir, file);
    const found = linter.verify(text, config, { filename });
    assert.ok(!found.some((m) => m.fatal === true), found[0]?.message ?? '');
    return { found, fixed: linter.verifyAndFix(text, config, { filename }).output };
  }

  messages(rule: string, file: string): string[] {
    return this.lint(rule, file).found.map((m) => m.message);
  }
}

describe('leyyo/type-name', () => {
  const extra = (name: string, fqn = 'FQN'): string =>
    `${HEAD}@Fqn(${fqn})\nexport class ${name} {\n  @Field('string')\n  name!: string;\n}\n`;
  const bike = (string: string, type: string, imports = ''): string =>
    `${HEAD}${imports}@Fqn(FQN)\nexport class Bike {\n  @Field('${string}')\n  extras!: ${type};\n}\n`;
  const from = (name: string): string => `import type { ${name} } from './extra.ts';\n`;

  test('[cli-t1175] a renamed class left behind in a type expression is reported; the fix takes the name the TypeScript type has', () => {
    const shop = new ShopPackage({
      'src/extra.ts': extra('AddOn'),
      'src/bike.ts': bike(
        'Array<velo.shop.Extra> | undefined',
        'AddOn[] | undefined',
        from('AddOn'),
      ),
    });
    const { found, fixed } = shop.lint('type-name', 'src/bike.ts');
    testMatch.same(
      found.map((m) => [m.message, m.line, m.column]),
      [
        [
          "nothing in the package defines 'velo.shop.Extra' of @Field; the TypeScript type beside it is 'velo.shop.AddOn'",
          6,
          17,
        ],
      ],
    );
    assert.ok(fixed.includes("@Field('Array<velo.shop.AddOn> | undefined')"), fixed);
  });

  test('[cli-t1176] the input and the answer of a method are read too, through a promise and a re-export', () => {
    const shop = new ShopPackage({
      'src/extra.ts': extra('AddOn', "FQN.of('parts.AddOn')"),
      'src/index.ts': "export { AddOn as Part } from './extra.ts';\n",
      'src/bike.service.ts': `import { Input, Output } from '@leyyo/core';
import type { Part } from './index.ts';
export class BikeService {
  @Input('velo.shop.Extra')
  @Output('velo.shop.Extra[]')
  async add(part: Part): Promise<readonly Part[]> {
    return [part];
  }
}
`,
    });
    const { found, fixed } = shop.lint('type-name', 'src/bike.service.ts');
    assert.equal(found.length, 2);
    assert.ok(fixed.includes("@Input('velo.shop.parts.AddOn')"), fixed);
    assert.ok(fixed.includes("@Output('velo.shop.parts.AddOn[]')"), fixed);
  });

  test('[cli-t1177] without one new name beside it there is a finding and no fix', () => {
    const shop = new ShopPackage({
      'src/extra.ts': `${extra('AddOn')}@Fqn(FQN)\nexport class Lock {}\n`,
      'src/unknown.ts': bike('velo.shop.Extra', 'unknown'),
      'src/two.ts': bike(
        'velo.shop.Extra',
        'AddOn | Lock',
        "import type { AddOn, Lock } from './extra.ts';\n",
      ),
    });
    for (const file of ['src/unknown.ts', 'src/two.ts']) {
      const { found } = shop.lint('type-name', file);
      testMatch.same(
        found.map((m) => [m.message, m.fix]),
        [
          [
            "nothing in the package defines 'velo.shop.Extra' of @Field; the start refuses the handler that reaches it. Write the name the class has now",
            undefined,
          ],
        ],
      );
    }
  });

  test('[cli-t1178] a name something may define is left alone: a class with a fixed FQN, a literal, an interface, an import, another package, a quoted value', () => {
    const shop = new ShopPackage({
      'src/extra.ts': extra('AddOn', "FQN.of('Extra')"),
      'src/state.ts': "export const StateItems = ['new'] as const;\n",
      'src/row.ts': 'export interface Row {\n  id: string;\n}\n',
      'src/a.ts': bike('velo.shop.Extra[]', 'AddOn[]', from('AddOn')),
      'src/b.ts': bike('velo.shop.State | velo.shop.Row', 'unknown'),
      'src/c.ts': bike('velo.shop.Part', 'Part', "import type { Part } from '@velo/parts';\n"),
      'src/d.ts': bike('velo.parts.Gone | leyyo.core.Integer', 'unknown'),
      'src/e.ts': bike('"velo.shop.Gone"', 'string'),
      // Another package's decorator of the same name.
      'src/f.ts':
        "import { Field } from 'other';\nclass A {\n  @Field('velo.shop.Gone')\n  a = 1;\n}\n",
      'src/bike.test.ts': bike('velo.shop.Gone', 'unknown'),
    });
    for (const file of ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts', 'bike.test.ts']) {
      testMatch.same(shop.messages('type-name', `src/${file}`), [], file);
    }
  });
});

describe('leyyo/route-param', () => {
  const input = (field: string, rest = ''): string =>
    `import { Path, Query } from '@leyyo/common-http';\nexport class FindBike${rest} {\n  @Path()\n  ${field}!: string;\n  @Query()\n  page!: string;\n}\n`;
  const controller = (route: string, options = "{ path: '/bikes' }"): string =>
    `import { Get } from '@leyyo/common-http';
import { Input } from '@leyyo/core';
import { Controller } from '@leyyo/server';
import { FindBike } from './find-bike.ts';
@Controller(${options})
export class BikesController {
  @Get(${route})
  @Input(FindBike)
  find(input: FindBike): string {
    return input.toString();
  }
}
`;
  const FILE = 'src/bikes.controller.ts';

  test('[cli-t1179] a renamed @Path field is reported at the route; the fix renames the parameter and keeps its pattern', () => {
    const shop = new ShopPackage({
      'src/find-bike.ts': input('id'),
      [FILE]: controller("'/:bikeId(\\\\d+)/parts'"),
    });
    const { found, fixed } = shop.lint('route-param', FILE);
    testMatch.same(
      found.map((m) => [m.message, m.line]),
      [
        [
          "FindBike reads the path parameter 'id' and the route has 'bikeId': the start closes the route and it answers 500",
          7,
        ],
      ],
    );
    assert.ok(fixed.includes("@Get('/:id(\\\\d+)/parts')"), fixed);
  });

  test('[cli-t1180] a parameter in the base path is reported without a fix; a lone field or parameter is named', () => {
    const files = { 'src/find-bike.ts': input('id') };
    const inBase = new ShopPackage({
      ...files,
      [FILE]: controller("'/parts'", "{ path: '/bikes/:bikeId' }"),
    }).lint('route-param', FILE).found;
    testMatch.same(
      inBase.map((m) => m.fix),
      [undefined],
    );
    testMatch.same(
      new ShopPackage({ ...files, [FILE]: controller('') }).messages('route-param', FILE),
      [
        "FindBike reads the path parameter 'id' and the route '/bikes' has none of that name: the start closes the route and it answers 500",
      ],
    );
    testMatch.same(
      new ShopPackage({ ...files, [FILE]: controller("'/:id/:partId'") }).messages(
        'route-param',
        FILE,
      ),
      [
        "no field of FindBike reads 'partId' of the route: the start closes the route and it answers 500",
      ],
    );
  });

  test('[cli-t1181] left alone: matching names, a wildcard, a field without a source, an inherited one, and what the syntax does not say', () => {
    const bare = 'export class FindBike {\n  bikeId!: string;\n}\n';
    const cases: Readonly<Record<string, readonly [string, string]>> = {
      same: [input('bikeId'), controller("'/:bikeId'")],
      wildcard: [input('rest'), controller("'/files/*rest'")],
      noSource: [bare, controller("'/:bikeId'")],
      inherited: [
        `${input('bikeId', 'Base')}export class FindBike extends FindBikeBase {}\n`,
        controller("'/:bikeId'"),
      ],
      unreadBase: [
        "import { Base } from '@velo/parts';\nexport class FindBike extends Base {}\n",
        controller("'/:bikeId'"),
      ],
      otherPackage: [
        input('id'),
        controller("'/:bikeId'").replace('./find-bike.ts', '@velo/parts'),
      ],
      variable: [input('id'), controller('ROUTE')],
      configPath: [input('id'), controller("'/:bikeId'", '{ path: () => BASE }')],
      noController: [input('id'), controller("'/:bikeId'").replace('@leyyo/server', 'other')],
    };
    for (const [name, [dto, text]] of Object.entries(cases)) {
      const shop = new ShopPackage({ 'src/find-bike.ts': dto, [FILE]: text });
      testMatch.same(shop.messages('route-param', FILE), [], name);
    }
  });
});

describe('leyyo/lazy-record', () => {
  const LAZY =
    "import { Lazy } from '@leyyo/core';\nimport { Controller } from '@leyyo/server';\n@Lazy()\n@Controller()\nexport class BikesController {}\n";
  const record = (file: string): string =>
    `export const bikesControllerEntry: LazyEntry<BikesController> = lazyRecords.register({\n  file: "${file}",\n});\n`;
  const FILE = 'src/bikes.controller.ts';

  test('[cli-t1182] a @Lazy() class without a record is an error: no module, an empty one, a record of another file', () => {
    for (const files of [
      {},
      { 'src/leyyo/gen/lazy.ts': 'export {};\n' },
      { 'src/leyyo/gen/lazy.ts': record('src/old/bikes.controller.ts') },
    ]) {
      const shop = new ShopPackage({ [FILE]: LAZY, ...files });
      testMatch.same(shop.messages('lazy-record', FILE), [
        '@Lazy() BikesController has no record in src/leyyo/gen/lazy.ts, so the start does not know it and nothing it holds runs; run leyyo extract (leyyo build runs it, tsc alone does not)',
      ]);
    }
  });

  test('[cli-t1183] a record in the module of the package or of one entry is enough; another @Lazy and a test are left alone', () => {
    for (const files of [
      { [FILE]: LAZY, 'src/leyyo/gen/lazy.ts': record(FILE) },
      { [FILE]: LAZY, 'src/leyyo/gen/lazy.main.ts': record(FILE).replaceAll('"', "'") },
      { [FILE]: LAZY.replace('@leyyo/core', 'other') },
      { [FILE]: LAZY.replace('@Lazy()\n', '') },
    ]) {
      testMatch.same(new ShopPackage(files).messages('lazy-record', FILE), []);
    }
  });
});

describe('leyyo/text-key', () => {
  const TEXTS = JSON.stringify({
    'velo.shop.StockNote': { delivery: 'Soon', 'left#one': 'One', 'left#other': 'More' },
    'velo.shop.Bike': { meta: { title: 'Bike' } },
  });
  const read = (calls: string): string =>
    `import { i18n } from '@leyyo/common-i18n';\nimport { FQN } from './leyyo/namespace.ts';\nconst ROOT = FQN.of('StockNote');\n${calls}\n`;
  const FILE = 'src/notes.ts';
  const EN = 'src/assets/i18n/en.json';

  test('[cli-t1184] a key and a root the English file lacks are reported, the near one as a suggestion', () => {
    const shop = new ShopPackage({
      [EN]: TEXTS,
      [FILE]: read(
        "i18n.show(ROOT, 'delivry');\ni18n.find('velo.shop.Bike', 'meta.color');\ni18n.entries('velo.shop.StokNote');\ni18n.show(FQN.of('StockNote'), 'delivery#hint');",
      ),
    });
    const { found, fixed } = shop.lint('text-key', FILE);
    testMatch.same(
      found.map((m) => [m.message, m.suggestions?.map((s) => s.fix.text)]),
      [
        [`${EN} has no text 'delivry' under 'velo.shop.StockNote'`, ["'delivery'"]],
        [`${EN} has no text 'meta.color' under 'velo.shop.Bike'`, undefined],
        [`${EN} has no texts under 'velo.shop.StokNote'`, ["'velo.shop.StockNote'"]],
        [`${EN} has no text 'delivery#hint' under 'velo.shop.StockNote'`, undefined],
      ],
    );
    assert.ok(fixed.includes("'delivry'"), 'a suggestion is never written by --fix');
  });

  test('[cli-t1185] left alone: known keys, plural forms, a variation asked by find, other roots, computed keys', () => {
    const shop = new ShopPackage({
      [EN]: TEXTS,
      [FILE]: read(
        "i18n.show(ROOT, 'left', { params: { count: 2 } });\ni18n.find(ROOT, 'delivery#hint');\ni18n.find('velo.shop.Bike', 'meta.title');\ni18n.entries(ROOT);\ni18n.find('velo.parts.Lock', 'gone');\ni18n.find(ROOT, key);\ni18n.find(root, 'gone');\nother.find(ROOT, 'gone');",
      ),
    });
    testMatch.same(shop.messages('text-key', FILE), []);
  });

  test('[cli-t1186] a package without the file or with a text server says nothing', () => {
    const text = read("i18n.show(ROOT, 'gone');");
    testMatch.same(new ShopPackage({ [FILE]: text }).messages('text-key', FILE), []);
    const served = new ShopPackage({
      [EN]: TEXTS,
      [FILE]: text,
      'src/texts.service.ts': 'i18n.useRemote(source);\n',
    });
    testMatch.same(served.messages('text-key', FILE), []);
  });
});
