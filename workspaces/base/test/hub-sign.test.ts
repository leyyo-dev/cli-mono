import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { DeveloperError, hubSigning, logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import { cli } from '@leyyo/cli';

afterEach(() => {
  logger.$testReset();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** A shared HMAC key of 32 bytes. */
const KEY = 'k'.repeat(40);

/** Runs a command and answers what it printed to stdout. */
async function printed(args: readonly string[], pwd: string): Promise<string> {
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  await cli.one(args, pwd);
  const text = spy.mock.calls.map((c) => String(c[0])).join('');
  spy.mockRestore();
  return text;
}

describe('leyyo hub sign (cli-538)', () => {
  test('[cli-t757] signs a message with the key of a file or of HUB_SIGNING_KEY; the services open it on its channel only', async () => {
    const dir = testKit.tempFolder({}).path;
    fs.writeFileSync(path.join(dir, 'hub.key'), `${KEY}\n`);
    const line = await printed(
      ['hub', 'sign', 'leyyo.hub.levels', '{"level":"debug"}', '--key-file', 'hub.key'],
      dir,
    );
    assert.ok(line.endsWith('\n'));
    const message = JSON.parse(line) as Record<string, unknown>;
    assert.equal(message['level'], 'debug');
    assert.ok(message['$signature'] !== undefined);
    const opened = await hubSigning.open('leyyo.hub.levels', message, { current: KEY });
    assert.deepEqual(opened, { ok: true, data: { level: 'debug' }, isSigned: true });
    const other = await hubSigning.open('leyyo.hub.errors', message, { current: KEY });
    assert.deepEqual(other, { ok: false, reason: 'bad-signature' });

    vi.stubEnv('HUB_SIGNING_KEY', KEY);
    const fromEnv = JSON.parse(
      await printed(['hub', 'sign', 'leyyo.hub.levels', '{"level":"info"}'], dir),
    ) as Record<string, unknown>;
    const openedEnv = await hubSigning.open('leyyo.hub.levels', fromEnv, { current: KEY });
    assert.equal(openedEnv.ok, true);
  });

  test('[cli-t758] no key, a key file that cannot be read, a message that is no object or another action are developer errors', async () => {
    const dir = testKit.tempFolder({}).path;
    vi.stubEnv('HUB_SIGNING_KEY', '');
    const codeOf = (args: readonly string[]): Promise<string | undefined> =>
      cli.one(args, dir).then(
        () => undefined,
        (e: unknown) => (e instanceof DeveloperError ? e.code : String(e)),
      );
    assert.equal(await codeOf(['hub', 'sign', 'leyyo.hub.levels', '{}']), 'leyyo.cli.hub.no-key');
    assert.equal(
      await codeOf(['hub', 'sign', 'leyyo.hub.levels', '{}', '--key-file', 'missing.key']),
      'leyyo.cli.hub.key-file',
    );
    vi.stubEnv('HUB_SIGNING_KEY', KEY);
    assert.equal(
      await codeOf(['hub', 'sign', 'leyyo.hub.levels', '[1]']),
      'leyyo.cli.hub.bad-json',
    );
    assert.equal(
      await codeOf(['hub', 'sign', 'leyyo.hub.levels', 'nope']),
      'leyyo.cli.hub.bad-json',
    );
    assert.equal(await codeOf(['hub', 'sign', '', '{}']), 'leyyo.cli.hub.no-channel');
    assert.equal(await codeOf(['hub', 'open']), 'leyyo.cli.hub.unknown-action');
  });
});
