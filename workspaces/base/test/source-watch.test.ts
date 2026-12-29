import fs from 'node:fs';
import path from 'node:path';
import { strict as assert } from 'node:assert';
import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { SourceWatch } from '../src/local/source-watch.ts';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('source watch', { timeout: 30_000 }, () => {
  test('[cli-t1173] a save, a save by renaming, a new file and a deleted one are each told, and a save the file and its folder both report is told once; the same without watching the files', async () => {
    for (const isFileWatched of [true, false]) {
      const root = fs.realpathSync(testKit.tempFolder({}).path);
      const at = (file: string): string => path.join(root, file);
      fs.mkdirSync(at('a'));
      fs.writeFileSync(at('a/x.ts'), 'one');
      fs.writeFileSync(at('y.ts'), 'one');
      // The folder reports what was written just before it was watched.
      await sleep(500);
      const told: string[] = [];
      const watch = new SourceWatch(root, (file) => told.push(file), isFileWatched);
      // Waits for the change, then as long as the folder needs to report it too.
      const toldBy = async (change: () => void): Promise<string[]> => {
        await sleep(300);
        told.length = 0;
        change();
        for (let left = 200; left > 0 && told.length === 0; left -= 1) {
          await sleep(20);
        }
        await sleep(300);
        return told.filter((f) => f.endsWith('.ts') && !f.endsWith('.new.ts'));
      };
      try {
        const saved = await toldBy(() => {
          fs.writeFileSync(at('a/x.ts'), 'three');
        });
        assert.equal(saved[0], path.join('a', 'x.ts'));
        if (isFileWatched) {
          testMatch.same(saved, [path.join('a', 'x.ts')]);
        }
        const renamed = await toldBy(() => {
          fs.writeFileSync(at('y.new.ts'), 'two two');
          fs.renameSync(at('y.new.ts'), at('y.ts'));
        });
        assert.ok(renamed.includes('y.ts'), renamed.join());
        // Still watched after its inode changed.
        assert.ok(
          (
            await toldBy(() => {
              fs.writeFileSync(at('y.ts'), 'four');
            })
          ).includes('y.ts'),
        );
        const added = await toldBy(() => {
          fs.writeFileSync(at('a/z.ts'), 'new');
        });
        assert.ok(added.includes(path.join('a', 'z.ts')), added.join());
        const gone = await toldBy(() => {
          fs.rmSync(at('a/z.ts'));
        });
        assert.ok(gone.includes(path.join('a', 'z.ts')), gone.join());
      } finally {
        watch.close();
      }
      told.length = 0;
      fs.writeFileSync(at('y.ts'), 'after the close');
      await sleep(300);
      testMatch.same(told, []);
    }
  });
});
