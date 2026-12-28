import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { LIST_WORDS, listOf, manifestProblems, readManifest } from '@leyyo/cli-manifest';

/** A package with the given files under `src`. */
function makePackage(files: Readonly<Record<string, string>>): string {
  const sources = Object.entries(files).map(([file, content]): [string, string] => [
    `src/${file}`,
    content,
  ]);
  return testKit.tempFolder({
    'package.json': JSON.stringify({ name: '@acme/sales' }),
    ...Object.fromEntries(sources),
  }).path;
}

const FILES: Readonly<Record<string, string>> = {
  'commands/import-users.command.ts': `import { Command, Dto, Field, Fqn } from '@leyyo/core';

@Fqn('velo.sales.ImportUsersOptions')
@Dto()
export class ImportUsersOptions {
  @Field('leyyo.core.PlainText')
  file!: string;
  @Field('leyyo.core.Integer')
  batchSize = 100;
  @Field('boolean | undefined')
  dryRun?: boolean;
}

@Fqn('velo.sales.ImportUsersCommand')
@Command({ name: 'import-users', description: 'Imports users from a file', options: ImportUsersOptions })
export class ImportUsersCommand {
  run(): Promise<void> { return work(); }
}
`,
  'commands/ping.command.ts': `import { Command } from '@leyyo/core';

@Command({ name: 'ping', description: 'Answers pong' })
export class PingCommand {
  run(): void {}
}
`,
};

describe('commands of the command line', () => {
  test('[cli-t851] the manifest reads @Command classes: the name, the description and the options DTO', () => {
    const dir = makePackage(FILES);
    const manifest = readManifest(dir);
    const byName = Object.fromEntries(manifest.entries.map((e) => [e.name, e]));
    testMatch.like(byName['ImportUsersCommand'], {
      kind: 'command',
      fqn: 'velo.sales.ImportUsersCommand',
      command: 'import-users',
      description: 'Imports users from a file',
      options: 'ImportUsersOptions',
      file: 'src/commands/import-users.command.ts',
    });
    testMatch.like(byName['PingCommand'], { kind: 'command', command: 'ping' });
    assert.equal(byName['PingCommand']?.options, undefined);
    assert.equal(byName['ImportUsersOptions']?.kind, 'dto');
    testMatch.same(manifestProblems(dir, manifest), []);
  });

  test('[cli-t852] list commands: one row per command, its options written as its help does', () => {
    const manifest = readManifest(makePackage(FILES));
    assert.ok(LIST_WORDS.includes('commands'));
    const listing = listOf('commands', [manifest]);
    testMatch.same(listing?.columns, [
      'package',
      'command',
      'description',
      'options',
      'handler',
      'file',
    ]);
    testMatch.same(listing?.rows, [
      [
        '@acme/sales',
        'import-users',
        'Imports users from a file',
        '--file <leyyo.core.PlainText>, [--batch-size <leyyo.core.Integer>=100], [--dry-run]',
        'ImportUsersCommand',
        'src/commands/import-users.command.ts:14',
      ],
      ['@acme/sales', 'ping', 'Answers pong', '', 'PingCommand', 'src/commands/ping.command.ts:3'],
    ]);
  });

  test('[cli-t853] a name that is not a literal is (unknown), an options DTO of another package is named as written', () => {
    const manifest = readManifest(
      makePackage({
        'sync.command.ts':
          "import { Command } from '@leyyo/core';\nimport { SyncOptions } from '@acme/shared';\n\n@Command({ name: NAME, description: 'Syncs', options: SyncOptions })\nexport class SyncCommand {\n  run(): void {}\n}\n",
      }),
    );
    testMatch.same(
      listOf('commands', [manifest])?.rows.map((r) => r.slice(1, 5)),
      [['(unknown)', 'Syncs', 'SyncOptions', 'SyncCommand']],
    );
  });

  test('[cli-t854] a CQRS message and @Command of another package are no command of the command line', () => {
    const manifest = readManifest(
      makePackage({
        'create-order.ts':
          "import { CqrsCommand } from '@leyyo/cqrs';\n\n@CqrsCommand()\nexport class CreateOrder {}\n",
        'say.ts': "import { Command } from '@acme/chat';\n\n@Command()\nexport class Say {}\n",
      }),
    );
    testMatch.same(
      manifest.entries.filter((e) => e.kind === 'command'),
      [],
    );
    testMatch.same(listOf('commands', [manifest])?.rows, []);
  });
});
