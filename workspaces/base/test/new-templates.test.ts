import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import type { DeveloperError } from '@leyyo/core';
import { logger } from '@leyyo/core';
import { testKit } from '@leyyo/test';
import { cli, newProject, NewTemplateItems, type NewTemplate, type Shell } from '@leyyo/cli';

afterEach(() => {
  logger.$testReset();
});

/** A shell that answers `npm view` and `git config` and records the rest. */
class RecordingShell implements Shell {
  readonly runs: string[] = [];

  capture(command: string, args: readonly string[]): string {
    // The versions asked at once: `node -e <script> <package>...`.
    if (command === process.execPath) {
      return JSON.stringify(Object.fromEntries(args.slice(2).map((p) => [p, '4.1.50'])));
    }
    return args[0] === 'config' ? 'Ada Lovelace' : '';
  }

  run(command: string, args: readonly string[]): void {
    this.runs.push([command, ...args].join(' '));
  }
}

const keyOf = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (e) {
    return (e as DeveloperError).params['$code'];
  }
  return undefined;
};

/** What each template must write and leave out, and the packages it depends on. */
const EXPECTED: Readonly<
  Record<
    NewTemplate,
    { files: string[]; absent: string[]; packages: string[]; droppedPackages: string[] }
  >
> = {
  crud: {
    files: [
      'src/main.ts',
      'src/note.ts',
      'src/note.repo.ts',
      'src/note.api.ts',
      'src/note.controller.ts',
      'src/store.ts',
      'test/notes.test.ts',
    ],
    absent: ['src/hello.controller.ts', 'test/hello.test.ts'],
    packages: ['@leyyo/entity', '@leyyo/entity-http', '@leyyo/record-sqlite', '@leyyo/sql-sqlite'],
    droppedPackages: [],
  },
  scheduler: {
    files: [
      'src/main.ts',
      'src/report.scheduler.ts',
      'src/reports.controller.ts',
      'src/timing.ts',
      'test/reports.test.ts',
    ],
    absent: ['src/hello.controller.ts', 'test/hello.test.ts'],
    packages: ['@leyyo/scheduler', '@leyyo/scheduler-croner'],
    droppedPackages: [],
  },
  serverless: {
    files: ['src/handler.ts', 'src/hello.controller.ts', 'test/handler.test.ts'],
    absent: ['src/main.ts', 'src/app-setup.service.ts'],
    packages: ['@leyyo/server-aws'],
    droppedPackages: ['@leyyo/server-node', '@leyyo/app-web'],
  },
};

describe('new --template', () => {
  test('[cli-t825] each template writes its use case over the application, with its packages and nothing left unfilled', () => {
    const parent = testKit.tempFolder({}).path;
    for (const template of NewTemplateItems) {
      const result = newProject(parent, `my-${template}`, {
        shell: new RecordingShell(),
        template,
      });
      const expected = EXPECTED[template];
      testMatch.same(
        result.files,
        testMatch.someOf(['AGENTS.md', 'package.json', ...expected.files]),
      );
      for (const file of expected.absent) {
        assert.ok(!result.files.includes(file), `${template}: ${file}`);
        assert.ok(!fs.existsSync(path.join(result.dir, file)), `${template}: ${file}`);
      }
      for (const file of result.files) {
        const content = fs.readFileSync(path.join(result.dir, file), 'utf8');
        assert.doesNotMatch(content, /__[A-Z_]+__/, `${template}: ${file}`);
      }
      const read = (file: string): string => fs.readFileSync(path.join(result.dir, file), 'utf8');
      const json = JSON.parse(read('package.json')) as {
        dependencies: Record<string, string>;
        scripts: Record<string, string>;
      };
      for (const pkg of expected.packages) {
        assert.equal(json.dependencies[pkg], '^4.1.50', `${template}: ${pkg}`);
      }
      for (const pkg of expected.droppedPackages) {
        assert.equal(json.dependencies[pkg], undefined, `${template}: ${pkg}`);
      }
      // The dependencies stay sorted, as npm writes them.
      const names = Object.keys(json.dependencies);
      testMatch.same(names, [...names].sort());
      assert.equal(json.scripts['dev'] === undefined, template === 'serverless', template);
      assert.ok(read('README.md').includes('## Production'), template);
      assert.ok(
        read('AGENTS.md').includes(
          `Import every controller from \`src/${template === 'serverless' ? 'handler' : 'main'}.ts\``,
        ),
        template,
      );
    }
    assert.ok(
      fs.readFileSync(path.join(parent, 'my-crud', '.gitignore'), 'utf8').includes('\n*.db\n'),
    );
    assert.ok(
      fs
        .readFileSync(path.join(parent, 'my-crud', '.env'), 'utf8')
        .includes('SQL_SQLITE_FILE=./local.db'),
    );
    testMatch.same(
      newProject(parent, 'notes-api', { shell: new RecordingShell(), template: 'crud' }).next,
      ['cd notes-api', 'npm install', 'npm run dev', 'curl http://localhost:8040/notes'],
    );
  });

  test('[cli-t826] an unknown template, or one with --mono, fails before anything is written; the flag reaches newProject', async () => {
    const parent = testKit.tempFolder({}).path;
    const shell = new RecordingShell();
    assert.equal(
      keyOf(() => newProject(parent, 'a', { shell, template: 'events' as NewTemplate })),
      'leyyo.cli.new.invalid-option',
    );
    assert.equal(
      keyOf(() => newProject(parent, 'b', { shell, template: 'crud', isMono: true })),
      'leyyo.cli.new.invalid-option',
    );
    assert.equal(fs.readdirSync(parent).length, 0);
    await cli.one(['new', 'jobs', '--template', 'scheduler', '--no-git'], parent, shell);
    assert.ok(fs.existsSync(path.join(parent, 'jobs', 'src', 'report.scheduler.ts')));
  });
});

/** The local registry the templates install the `@leyyo` packages from. */
const REGISTRY = 'http://localhost:4873/';
const isRegistryUp = await fetch(`${REGISTRY}-/ping`, { signal: AbortSignal.timeout(2000) })
  .then((r) => r.ok)
  .catch(() => false);

/** A free port of 127.0.0.1. */
async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as net.AddressInfo;
      server.close(() => {
        resolve(address.port);
      });
    });
  });
}

/**
 * Makes a project of the template in a temp folder, installs it from the local registry, builds
 * it and runs its tests (`npm run check`: the generated files, types, lint, format, tests).
 */
function made(template: NewTemplate): string {
  const parent = testKit.tempFolder({}).path;
  const { dir } = newProject(parent, `e2e-${template}`, { template, isGitInit: false });
  fs.writeFileSync(path.join(dir, '.npmrc'), `@leyyo:registry=${REGISTRY}\n`);
  const npm = (...args: string[]): void => {
    execFileSync('npm', args, { cwd: dir, stdio: 'pipe', timeout: 240_000 });
  };
  npm('install', '--no-audit', '--no-fund');
  npm('run', 'build');
  npm('run', 'check');
  return dir;
}

/** Starts the built application and answers one request, then stops it. */
async function serve(
  dir: string,
  env: Readonly<Record<string, string>>,
  request: (port: number) => Promise<Response>,
): Promise<{ status: number; body: unknown }> {
  const port = await freePort();
  const child = spawn(process.execPath, ['dist/main.js'], {
    cwd: dir,
    // The start makes the collections in development, as `npm run dev` does.
    env: { ...process.env, ...env, DEPLOY_ENV: 'development', PORT: String(port) },
    stdio: 'ignore',
  });
  try {
    for (let tries = 0; ; tries++) {
      try {
        const response = await request(port);
        return { status: response.status, body: await response.json() };
      } catch (e) {
        if (tries >= 100) {
          throw e;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  } finally {
    child.kill();
  }
}

// Slow: each installs a project from the registry (about 10 s each with npm's cache); they run
// only when the local registry answers.
describe.skipIf(!isRegistryUp)('new --template, end to end', { timeout: 300_000 }, () => {
  test('[cli-t827] crud: installed, built and checked, the server adds a note to SQLite and lists it', async () => {
    const dir = made('crud');
    const env = { SQL_SQLITE_FILE: path.join(dir, 'e2e.db') };
    const created = await serve(dir, env, (port) =>
      fetch(`http://127.0.0.1:${String(port)}/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Milk', text: 'Two bottles' }),
      }),
    );
    assert.equal(created.status, 201);
    testMatch.like(created.body, { title: 'Milk', text: 'Two bottles' });
    // The note is in the file: a second start lists it.
    const listed = await serve(dir, env, (port) => fetch(`http://127.0.0.1:${String(port)}/notes`));
    assert.equal(listed.status, 200);
    testMatch.like(listed.body, { items: [{ title: 'Milk' }], pagination: { total: 1 } });
  });

  test('[cli-t828] scheduler: installed, built and checked, the server runs the report on a request', async () => {
    const dir = made('scheduler');
    const ran = await serve(dir, {}, (port) =>
      fetch(`http://127.0.0.1:${String(port)}/reports/run`, { method: 'POST' }),
    );
    assert.equal(ran.status, 201);
    testMatch.like(ran.body, { status: 'success', lines: new Date().getUTCHours() + 1 });
  });

  test('[cli-t829] serverless: installed, built and checked, the built handler answers an event of API Gateway', () => {
    const dir = made('serverless');
    // Another process, as Lambda's runtime: its main script is not the function's.
    const script = [
      `const { handler } = await import(${JSON.stringify(pathToFileURL(path.join(dir, 'dist', 'handler.js')).href)});`,
      "const event = { version: '2.0', rawPath: '/hello', rawQueryString: '', headers: {},",
      "  requestContext: { requestId: 'r-1', http: { method: 'GET', sourceIp: '10.0.0.1' } } };",
      "const result = await handler(event, { awsRequestId: 'a-1' });",
      'process.stdout.write(JSON.stringify(result));',
    ].join('\n');
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: path.dirname(dir),
      env: { ...process.env, LOG_LEVEL: 'error' },
      encoding: 'utf8',
      timeout: 60_000,
    });
    const result = JSON.parse(out.slice(out.lastIndexOf('{"statusCode"'))) as {
      statusCode: number;
      body: string;
    };
    assert.equal(result.statusCode, 200);
    assert.equal(JSON.parse(result.body), 'Hello from Leyyo!');
  });
});
