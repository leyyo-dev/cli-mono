import { strict as assert } from 'node:assert';
import { describe, test } from 'vitest';
import { testKit } from '@leyyo/test';
import { SqliteRecordStore } from '@leyyo/record-sqlite';
import { SQL_SQLITE_CONFIG, SqlSqlite } from '@leyyo/sql-sqlite';
import { vitestKit } from '@leyyo/test/vitest';
import '../src/note.repo.ts';
import '../src/note.controller.ts';

// The entity store `main` of src/leyyo/attach.ts, without its HTTP server.
SqlSqlite.create().configure(SQL_SQLITE_CONFIG).attach();
SqliteRecordStore.create().database('main').attach();

describe('notes', () => {
  // The application, started for these tests without a server, on SQLite in memory; the start
  // makes the collection in the test environment.
  const app = vitestKit.useTestApp({ config: { SQL_SQLITE_FILE: ':memory:' } });

  test('a note is created, read, changed, listed and deleted', async () => {
    const created = await app().inject({
      method: 'POST',
      path: '/notes',
      body: { title: 'Milk', text: 'Two bottles' },
    });
    testKit.assertSuccess(created);
    const { id } = created.body as { id: string };

    const read = await app().inject({ method: 'GET', path: `/notes/${id}` });
    testKit.assertSuccess(read);
    assert.equal((read.body as { title: string }).title, 'Milk');

    const patched = await app().inject({
      method: 'PATCH',
      path: `/notes/${id}`,
      body: { text: 'Three bottles' },
    });
    testKit.assertSuccess(patched);

    const list = await app().inject({ method: 'GET', path: '/notes' });
    testKit.assertSuccess(list);
    const page = list.body as { items: { id: string; text: string }[] };
    assert.deepEqual(
      page.items.map((i) => [i.id, i.text]),
      [[id, 'Three bottles']],
    );

    testKit.assertSuccess(await app().inject({ method: 'DELETE', path: `/notes/${id}` }));
    const gone = await app().inject({ method: 'GET', path: `/notes/${id}` });
    assert.equal(gone.status, 404);
  });
});
