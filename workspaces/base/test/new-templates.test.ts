import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import type { DeveloperError } from '@leyyo/core';
import { logger } from '@leyyo/core';
import { platformCatalog } from '@leyyo/platform';
import { testKit } from '@leyyo/test';
import { projectLayout } from '@leyyo/cli-manifest';
import {
  cli,
  devServices,
  doctor,
  generate,
  newProject,
  NewTemplateItems,
  type NewTemplate,
  type Shell,
} from '@leyyo/cli';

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
      'src/leyyo/attach.ts',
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
      'src/leyyo/attach.ts',
      'test/reports.test.ts',
    ],
    absent: ['src/hello.controller.ts', 'test/hello.test.ts'],
    packages: ['@leyyo/scheduler', '@leyyo/scheduler-croner'],
    droppedPackages: [],
  },
  events: {
    files: [
      'src/main.ts',
      'src/leyyo/attach.ts',
      'src/broker.check.ts',
      'src/order-placed.dto.ts',
      'src/order.producer.ts',
      'src/order.listener.ts',
      'src/orders.controller.ts',
      'src/receipt.service.ts',
      'src/receipts.dto.ts',
      'test/orders.test.ts',
    ],
    absent: ['src/hello.controller.ts', 'test/hello.test.ts'],
    packages: ['@leyyo/broker', '@leyyo/broker-nats', '@leyyo/cache', '@leyyo/util-retry'],
    droppedPackages: [],
  },
  serverless: {
    files: [
      'src/handler.ts',
      'src/leyyo/attach.ts',
      'src/hello.controller.ts',
      'test/handler.test.ts',
    ],
    absent: ['src/main.ts'],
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
      // The files of Leyyo stand in src/leyyo/ only, and the attach is applied before the start.
      testMatch.same(projectLayout.leftovers(result.dir), []);
      const entry = read(template === 'serverless' ? 'src/handler.ts' : 'src/main.ts');
      assert.ok(entry.includes("import { attach } from './leyyo/attach.ts';"), template);
      assert.ok(entry.includes('\nattach.apply();\n'), template);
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
      ['cd notes-api', 'npm run dev', 'curl http://localhost:8040/notes'],
    );
  });

  test('[cli-t870] events: a real broker in main, the memory broker only in the tests, and the container named where the start can fail (cli-420)', () => {
    const parent = testKit.tempFolder({}).path;
    const result = newProject(parent, 'shop', { shell: new RecordingShell(), template: 'events' });
    const read = (file: string): string => fs.readFileSync(path.join(result.dir, file), 'utf8');
    // The entry attaches the NATS driver and never a testing entry point.
    const sources = result.files.filter((f) => f.startsWith('src/')).map(read);
    assert.ok(sources.every((s) => !/from '[^']*\/testing'/.test(s)));
    assert.ok(read('src/main.ts').includes("import './broker.check.ts';"));
    assert.ok(
      read('src/leyyo/attach.ts').includes(
        'this.add(BrokerNats.create().configure(BROKER_NATS_CONFIG));',
      ),
    );
    // The tests run on the memory broker and import neither file of the real one.
    const tests = read('test/orders.test.ts');
    assert.ok(tests.includes("import { BrokerMemory } from '@leyyo/broker/testing';"));
    assert.doesNotMatch(tests, /'\.\.\/src\/(?:broker|main|leyyo\/attach)/);
    // The values of the container of the catalog, and the failure that names it.
    assert.ok(read('.env').includes('\nBROKER_NATS_SERVERS=127.0.0.1:44222\n'));
    const check = read('src/broker.check.ts');
    assert.ok(check.includes("'shop.broker.not-running'"));
    assert.ok(check.includes('@OnBootstrap({ before: [BrokerHost] })'));
    assert.match(check, /hint: '[^']*BROKER_NATS_SERVERS[^']*ly-nats/);
    assert.match(check, /fix: 'Start the container: docker start ly-nats /);
    // One topic, published and listened to, named by the rule of its transport.
    assert.ok(read('src/order.producer.ts').includes("@Publish('orders.order-placed')"));
    assert.ok(read('src/order.listener.ts').includes("@OnEvent('orders.order-placed')"));
    assert.ok(read('src/order.listener.ts').includes("@Listener({ purpose: 'receipts' })"));
    testMatch.same(result.next, [
      'cd shop',
      'docker start ly-nats (the NATS server of .env, BROKER_NATS_SERVERS)',
      'npm run dev',
      'curl -X POST http://localhost:8040/orders -H "Content-Type: application/json" -d \'{"product":"bike","quantity":2}\'',
      'curl http://localhost:8040/receipts',
    ]);
  });

  test('[cli-t826] an unknown template, or one with --mono, fails before anything is written; the flag reaches newProject', async () => {
    const parent = testKit.tempFolder({}).path;
    const shell = new RecordingShell();
    assert.equal(
      keyOf(() => newProject(parent, 'a', { shell, template: 'graphql' as NewTemplate })),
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

describe('new --platform (server-34)', () => {
  const presets = platformCatalog.filter((p) => p.preset !== undefined);

  test('[cli-t885] every preset of the catalog: the import before the setup, the dependency and the README note, with and without a template', () => {
    const parent = testKit.tempFolder({}).path;
    testMatch.same(presets.map((p) => p.id).sort(), ['fly', 'heroku', 'railway', 'render']);
    const cases = [
      ...presets.map((entry) => ({ entry, template: undefined })),
      ...(['crud', 'scheduler', 'events'] as const).map((template, i) => ({
        entry: presets[i % presets.length] ?? presets[0],
        template,
      })),
    ];
    for (const { entry, template } of cases) {
      if (entry === undefined) {
        continue;
      }
      const label = `${entry.id} ${template ?? 'app'}`;
      const module = entry.preset?.module ?? '';
      const { dir } = newProject(parent, `on-${entry.id}-${template ?? 'app'}`, {
        shell: new RecordingShell(),
        platform: entry.id,
        ...(template === undefined ? {} : { template }),
      });
      const read = (file: string): string => fs.readFileSync(path.join(dir, file), 'utf8');
      const main = read('src/main.ts');
      // Once, as the last line before the import of the setup.
      assert.equal(main.split(`import '${module}';`).length, 2, label);
      assert.ok(
        main.includes(`import './caller-ip.ts';\nimport { attach } from './leyyo/attach.ts';\n`),
        label,
      );
      assert.ok(
        main.indexOf(`import '${module}';`) < main.indexOf("import './caller-ip.ts';"),
        label,
      );
      assert.ok(main.includes(`// The preset of ${entry.name}:`), label);
      const json = JSON.parse(read('package.json')) as { dependencies: Record<string, string> };
      assert.equal(json.dependencies['@leyyo/platform'], '^4.1.50', label);
      assert.equal(json.dependencies['@leyyo/caller-ip'], '^4.1.50', label);
      assert.ok(json.dependencies['@leyyo/server-node'] !== undefined, label);
      testMatch.same(Object.keys(json.dependencies), Object.keys(json.dependencies).sort());
      if (template !== undefined) {
        for (const pkg of EXPECTED[template].packages) {
          assert.ok(json.dependencies[pkg] !== undefined, `${label}: ${pkg}`);
        }
      }
      const readme = read('README.md');
      assert.ok(readme.includes(`## Deploying to ${entry.name}\n`), label);
      assert.ok(readme.includes('`CALLER_IP_TRUSTED_PROXIES`'), label);
      assert.ok(readme.includes("the caller's address of every call is the proxy's"), label);
      // The header and its source come from the catalog.
      for (const [key, value] of Object.entries(entry.preset?.values ?? {})) {
        assert.ok(readme.includes(`${key}=${value}`), label);
        assert.ok(main.includes(`${key}=${value}`), label);
      }
      assert.ok(readme.includes(entry.preset?.source ?? ''), label);
      assert.ok(readme.endsWith('\n') && !readme.endsWith('\n\n'), label);
    }
    // Without a platform nothing of it is written.
    const plain = newProject(parent, 'plain', { shell: new RecordingShell() }).dir;
    const all = ['src/main.ts', 'package.json', 'README.md']
      .map((f) => fs.readFileSync(path.join(plain, f), 'utf8'))
      .join('\n');
    assert.doesNotMatch(all, /@leyyo\/platform|CALLER_IP|caller-ip/);
  });

  test('[cli-t886] an unknown platform is refused with those of the catalog, and so is one with --mono or with a template that starts no server; the flag reaches newProject', async () => {
    const parent = testKit.tempFolder({}).path;
    const shell = new RecordingShell();
    const refused = (options: Parameters<typeof newProject>[2]): DeveloperError => {
      try {
        newProject(parent, 'a', { shell, ...options });
      } catch (e) {
        return e as DeveloperError;
      }
      throw new RangeError('not refused');
    };
    // A platform of the catalog without a preset is as unknown as a name it lacks.
    for (const platform of ['vercel', 'aws-lambda', 'node', '']) {
      const error = refused({ platform });
      testMatch.like(error.params, {
        $code: 'leyyo.cli.new.invalid-option',
        option: 'platform',
        value: platform,
        platforms: presets.map((p) => p.id),
      });
      assert.match(String(error.params['fix']), /fly, heroku, railway, render/);
    }
    assert.match(String(refused({ platform: 'fly', isMono: true }).params['fix']), /--mono/);
    const serverless = refused({ platform: 'fly', template: 'serverless' });
    testMatch.like(serverless.params, {
      $code: 'leyyo.cli.new.invalid-option',
      option: 'platform',
      template: 'serverless',
    });
    assert.match(String(serverless.params['hint']), /@leyyo\/server-node/);
    assert.equal(fs.readdirSync(parent).length, 0);
    await cli.one(
      ['new', 'jobs', '--template', 'scheduler', '--platform', 'render', '--no-git'],
      parent,
      shell,
    );
    const main = fs.readFileSync(path.join(parent, 'jobs', 'src', 'main.ts'), 'utf8');
    assert.match(
      main,
      /import '@leyyo\/platform\/render';\n(\/\/[^\n]*\n)+import '\.\/caller-ip\.ts';\nimport \{ attach \} from '\.\/leyyo\/attach\.ts';/,
    );
    assert.match(main, /import '\.\/report\.scheduler\.ts';/);
    await assert.rejects(
      cli.one(['new', 'x', '--platform', 'vercel', '--no-git'], parent, shell),
      (e: DeveloperError) => e.params['$code'] === 'leyyo.cli.new.invalid-option',
    );
    assert.ok(!fs.existsSync(path.join(parent, 'x')));
  });
});

/** The local registry the templates install the `@leyyo` packages from. */
const REGISTRY = 'http://localhost:4873/';
const isRegistryUp = await fetch(`${REGISTRY}-/ping`, { signal: AbortSignal.timeout(2000) })
  .then((r) => r.ok)
  .catch(() => false);

/**
 * A folder of tarballs (`npm pack`) of the packages of this repository, installed instead of the
 * published ones: `LEYYO_CLI_PACKS=<folder>` runs the end-to-end tests on a CLI that is not
 * published yet (CONTRIBUTING.md).
 */
const PACKS = process.env['LEYYO_CLI_PACKS'];

/**
 * Whether the CLI a generated project installs is one of the templates: their scripts run
 * `leyyo build` and `leyyo extract`, which an older one does not have.
 */
function knowsScripts(): boolean {
  if (PACKS !== undefined) {
    return true;
  }
  // By the module itself, not by a version: another release may come before the one with the
  // commands. Through npm, as the registry answers its packages only with the login of `.npmrc`.
  const listed = spawnSync(
    'npm',
    ['pack', '@leyyo/cli-manifest', '--dry-run', '--json', `--@leyyo:registry=${REGISTRY}`],
    { encoding: 'utf8', timeout: 20_000 },
  );
  return listed.stdout.includes('"dist/package-extract.js"');
}
const isCliReady = isRegistryUp && knowsScripts();

/** Takes the `@leyyo` packages of the projects in `root` from the local registry, or the packs. */
function useRegistry(root: string, projects: readonly string[] = [root]): void {
  fs.writeFileSync(path.join(root, '.npmrc'), `@leyyo:registry=${REGISTRY}\n`);
  if (PACKS === undefined) {
    return;
  }
  // `leyyo-cli-manifest-2.0.121.tgz` holds `@leyyo/cli-manifest`.
  const packs = Object.fromEntries(
    fs.readdirSync(PACKS).flatMap((file) => {
      const name = /^leyyo-(.+?)-\d+\.\d+\.\d+.*\.tgz$/.exec(file)?.[1];
      return name === undefined ? [] : [[`@leyyo/${name}`, `file:${path.resolve(PACKS, file)}`]];
    }),
  );
  for (const dir of new Set([root, ...projects])) {
    const file = path.join(dir, 'package.json');
    const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<
      string,
      Record<string, string> | undefined
    >;
    for (const section of ['dependencies', 'devDependencies']) {
      const ranges = json[section] ?? {};
      for (const name of Object.keys(ranges).filter((n) => packs[n] !== undefined)) {
        ranges[name] = packs[name] ?? '';
      }
    }
    if (dir === root) {
      json['overrides'] = packs;
    }
    fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
  }
  // An install before this one (a workspace of a monorepo installs at its root) left a lock and a
  // tree with the published packages; npm keeps what a lock resolved, also under a new override.
  fs.rmSync(path.join(root, 'package-lock.json'), { force: true });
  fs.rmSync(path.join(root, 'node_modules'), { recursive: true, force: true });
}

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

/** Runs npm in a project, its output kept for the error of a failed run. */
function npm(dir: string, ...args: string[]): void {
  execFileSync('npm', args, { cwd: dir, stdio: 'pipe', timeout: 240_000 });
}

/**
 * Makes a project of the template (the plain application without one) in a temp folder and
 * installs it from the local registry.
 */
function installed(template: NewTemplate | undefined): string {
  const parent = testKit.tempFolder({}).path;
  const { dir } = newProject(parent, `e2e-${template ?? 'app'}`, {
    ...(template === undefined ? {} : { template }),
    isGitInit: false,
  });
  useRegistry(dir);
  npm(dir, 'install', '--no-audit', '--no-fund');
  return dir;
}

/**
 * Makes a project of the template in a temp folder, installs it from the local registry, builds
 * it and runs its tests (`npm run check`: the generated files, types, lint, format, tests).
 */
function made(template: NewTemplate): string {
  const dir = installed(template);
  npm(dir, 'run', 'build');
  npm(dir, 'run', 'check');
  return dir;
}

/** Whether something accepts a TCP connection at `port` of 127.0.0.1. */
async function isListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.setTimeout(1000, () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      resolve(false);
    });
  });
}

/** The NATS server the events template runs on: the container ly-nats, `.env` of the template. */
const NATS_PORT = 44222;
const isNatsUp = await isListening(NATS_PORT);

/** Runs the built application as a command line and gives its exit code and what it wrote. */
function ran(dir: string, ...args: string[]): { status: number | null; out: string; err: string } {
  const result = spawnSync(process.execPath, ['dist/main.js', ...args], {
    cwd: dir,
    env: { ...process.env, DEPLOY_ENV: 'development', LOG_LEVEL: 'error' },
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { status: result.status, out: result.stdout, err: result.stderr };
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
// only when the local registry answers and the CLI it has knows the layout of the templates.
describe.skipIf(!isCliReady)('new --template, end to end', { timeout: 300_000 }, () => {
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

  test('[cli-t887] --platform fly: installed, built and checked; on the platform the start warns of a missing preset only without the import (server-34)', async () => {
    const parent = testKit.tempFolder({}).path;
    const { dir } = newProject(parent, 'e2e-fly', { platform: 'fly', isGitInit: false });
    useRegistry(dir);
    npm(dir, 'install', '--no-audit', '--no-fund');
    npm(dir, 'run', 'build');
    npm(dir, 'run', 'check');
    // The same application without the import of the preset, as an entry of its own.
    const built = fs.readFileSync(path.join(dir, 'dist', 'main.js'), 'utf8');
    assert.ok(built.includes("import '@leyyo/platform/fly';"));
    fs.writeFileSync(
      path.join(dir, 'dist', 'bare.js'),
      built.replace("import '@leyyo/platform/fly';", ''),
    );
    /** Starts an entry as on Fly.io, answers `GET /hello` and gives what the start wrote. */
    const started = async (entry: string, more: Record<string, string> = {}): Promise<string> => {
      const port = await freePort();
      const child = spawn(process.execPath, [path.join('dist', entry)], {
        cwd: dir,
        env: {
          ...process.env,
          DEPLOY_ENV: 'development',
          PORT: String(port),
          FLY_APP_NAME: 'e2e-fly',
          ...more,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let said = '';
      child.stdout.on('data', (chunk: Buffer) => (said += chunk.toString()));
      child.stderr.on('data', (chunk: Buffer) => (said += chunk.toString()));
      try {
        for (let tries = 0; ; tries++) {
          try {
            const response = await fetch(`http://127.0.0.1:${String(port)}/hello`);
            assert.equal(response.status, 200, said);
            return said;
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
    };
    const withPreset = await started('main.js');
    assert.ok(!withPreset.includes('leyyo.platform.preset.missing'), withPreset);
    // The template adds the reader of the header (cli-925); only the deployment's part is left.
    assert.ok(!withPreset.includes('leyyo.platform.preset.unread'), withPreset);
    assert.ok(withPreset.includes('leyyo.platform.proxy.untrusted'), withPreset);
    const trusted = await started('main.js', { CALLER_IP_TRUSTED_PROXIES: '10.0.0.0/8' });
    assert.ok(!trusted.includes('leyyo.platform.'), trusted);
    // The default of src/caller-ip.ts reaches the build: the lookup of the country is off.
    assert.ok(
      fs
        .readFileSync(path.join(dir, 'dist', 'caller-ip.js'), 'utf8')
        .includes("config.preset({ CALLER_IP_GEO: 'false' });"),
    );
    const bare = await started('bare.js');
    assert.ok(bare.includes('leyyo.platform.preset.missing'), bare);
    // leyyo doctor says of the sources what the start says of the process.
    const platform = (env: Record<string, string>): string[] =>
      doctor(dir, { env })
        .problems.filter((p) => p.rule === 'leyyo.cli.platform')
        .map((p) => p.message);
    assert.equal(platform({ FLY_APP_NAME: 'e2e-fly' }).length, 1);
    assert.match(platform({})[0] ?? '', /CALLER_IP_TRUSTED_PROXIES/);
  });

  test('[cli-t906] leyyo dev of a monorepo: two generated applications run together by their real dev scripts, the caller reaches the other at the address it was given, the lines carry the service names and a stop ends both (docker faked: neither needs a server)', async () => {
    const root = path.join(testKit.tempFolder({}).path, 'e2e-mono');
    fs.mkdirSync(root);
    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ name: 'e2e-mono', private: true, workspaces: ['greeter', 'web'] }),
    );
    const greeter = newProject(root, 'greeter', { isGitInit: false }).dir;
    const web = newProject(root, 'web', { isGitInit: false }).dir;
    // greeter serves GreetingApi; web has the remote of it and its config section.
    generate(greeter, 'resource', 'Greeting', { flags: { 'no-remote': 'true', public: 'true' } });
    generate(web, 'resource', 'Greeting', { flags: { 'no-controller': 'true' } });
    // web answers /relay with what greeter says at the address of the remote's config section.
    fs.writeFileSync(
      path.join(web, 'src', 'relay.controller.ts'),
      [
        "import { config, Fqn } from '@leyyo/core';",
        "import { Get } from '@leyyo/common-http';",
        "import { Public } from '@leyyo/security';",
        "import { Controller } from '@leyyo/server';",
        "import { GreetingRemoteConfig } from './config/greeting-remote.config.ts';",
        "import { FQN } from './leyyo/namespace.ts';",
        '',
        '/** Asks the greeter service. */',
        '@Controller()',
        '@Fqn(FQN)',
        'export class RelayController {',
        '  /** The greeting of the greeter service. */',
        "  @Get('/relay')",
        '  @Public()',
        '  async relay(): Promise<string> {',
        '    const answer = await fetch(`${config.get(GreetingRemoteConfig).baseUrl}/hello`);',
        '    return `relayed: ${(await answer.json()) as string}`;',
        '  }',
        '}',
        '',
      ].join('\n'),
    );
    const main = path.join(web, 'src', 'main.ts');
    fs.writeFileSync(
      main,
      fs
        .readFileSync(main, 'utf8')
        .replace("import './hello.controller.ts';", "import './relay.controller.ts';"),
    );
    const webJson = path.join(web, 'package.json');
    const json = JSON.parse(fs.readFileSync(webJson, 'utf8')) as {
      dependencies: Record<string, string>;
    };
    json.dependencies['@leyyo/http'] = '^2.0.66';
    fs.writeFileSync(webJson, `${JSON.stringify(json, null, 2)}\n`);
    const greeterPort = await freePort();
    const webPort = await freePort();
    fs.appendFileSync(path.join(greeter, '.env'), `PORT=${String(greeterPort)}\n`);
    fs.appendFileSync(path.join(web, '.env'), `PORT=${String(webPort)}\n`);
    const webEnv = fs.readFileSync(path.join(web, '.env'), 'utf8');
    useRegistry(root, [greeter, web]);
    npm(root, 'install', '--no-audit', '--no-fund');

    /** Docker answers and has nothing to do: without the dashboard neither needs a container. */
    const shell: Shell = {
      capture: (command, args) => (command === 'docker' && args[0] === 'version' ? '29.0.0' : '5'),
      run: (command, args) => {
        assert.fail(`nothing runs through the shell: ${[command, ...args].join(' ')}`);
      },
    };
    const signals = new EventEmitter();
    const lines: string[] = [];
    const home = testKit.tempFolder({}).path;
    const run = devServices.run(shell, root, {
      home,
      isDashboard: false,
      runner: {
        signals,
        out: (text) => lines.push(text),
        err: (text) => lines.push(text),
        isColor: false,
      },
    });
    let failure: unknown;
    run.catch((e: unknown) => {
      failure = e;
    });
    try {
      let body: unknown;
      for (let tries = 0; ; tries++) {
        assert.equal(failure, undefined);
        try {
          const response = await fetch(`http://127.0.0.1:${String(webPort)}/relay`);
          assert.equal(response.status, 200, lines.join(''));
          body = await response.json();
          break;
        } catch (e) {
          if (tries >= 600 || e instanceof assert.AssertionError) {
            throw new assert.AssertionError({
              message: `web did not answer: ${String(e)}\n${lines.join('')}`,
            });
          }
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      assert.equal(body, 'relayed: Hello from Leyyo!');
    } finally {
      signals.emit('SIGINT');
    }
    const result = await run;
    assert.equal(result.stoppedBy, 'SIGINT');
    testMatch.same(result.failed, []);
    testMatch.same(
      result.services.map((s) => [s.name, s.port, s.addresses]),
      [
        ['greeter', greeterPort, {}],
        ['web', webPort, { GREETING_REMOTE_BASE_URL: `http://127.0.0.1:${String(greeterPort)}` }],
      ],
    );
    // Every line came with its service; the address went through the process, not the file.
    assert.ok(
      lines.length > 0 && lines.every((l) => /^(greeter|web {4}) \| /.test(l)),
      lines.join(''),
    );
    assert.ok(lines.some((l) => l.startsWith('greeter | ')));
    assert.ok(lines.some((l) => l.startsWith('web     | ')));
    assert.equal(fs.readFileSync(path.join(web, '.env'), 'utf8'), webEnv);
    // The stop reached the servers the dev scripts started.
    for (const port of [greeterPort, webPort]) {
      let isUp = true;
      for (let tries = 0; tries < 100 && isUp; tries++) {
        isUp = await isListening(port);
        if (isUp) {
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      assert.equal(isUp, false, `the server on ${String(port)} outlived the stop`);
    }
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
  test.skipIf(!isNatsUp)(
    '[cli-t871] events: installed, built and checked, an order placed over HTTP reaches the listener through NATS; without a server the start names the container',
    async () => {
      const dir = made('events');
      const port = await freePort();
      const child = spawn(process.execPath, ['dist/main.js'], {
        cwd: dir,
        env: {
          ...process.env,
          DEPLOY_ENV: 'development',
          PORT: String(port),
          BROKER_NATS_SERVERS: `127.0.0.1:${String(NATS_PORT)}`,
        },
        stdio: 'ignore',
      });
      const base = `http://127.0.0.1:${String(port)}`;
      // Another run of this test left its orders in the stream: this one is told apart.
      const product = `bike-${String(Date.now())}`;
      try {
        let placed: Response | undefined;
        for (let tries = 0; placed === undefined; tries++) {
          try {
            placed = await fetch(`${base}/orders`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ product, quantity: 2 }),
            });
          } catch (e) {
            if (tries >= 100) {
              throw e;
            }
            await new Promise((r) => setTimeout(r, 100));
          }
        }
        assert.equal(placed.status, 201);
        let lines: string[] = [];
        for (let tries = 0; tries < 100 && !lines.includes(`2 x ${product}`); tries++) {
          await new Promise((r) => setTimeout(r, 100));
          ({ lines } = (await (await fetch(`${base}/receipts`)).json()) as { lines: string[] });
        }
        assert.ok(lines.includes(`2 x ${product}`), lines.join('; '));
      } finally {
        child.kill();
      }
      // No server at the address: the start stops before the broker opens, with what to start.
      const closed = await freePort();
      const failed = spawnSync(process.execPath, ['dist/main.js'], {
        cwd: dir,
        env: {
          ...process.env,
          DEPLOY_ENV: 'development',
          PORT: String(port),
          BROKER_NATS_SERVERS: `127.0.0.1:${String(closed)}`,
        },
        encoding: 'utf8',
        timeout: 60_000,
      });
      assert.equal(failed.status, 1);
      const said = `${failed.stdout}${failed.stderr}`;
      assert.ok(said.includes('e2e-events.broker.not-running'), said);
      assert.ok(said.includes('docker start ly-nats'), said);
    },
  );

  test('[cli-t869] a command of leyyo generate command and two classes of one @Lazy unit: generated, checked, built and run (cli-862)', async () => {
    const dir = installed(undefined);
    await cli.one(
      [
        'g',
        'command',
        'import-users',
        '--fields',
        'file:text,batchSize:integer=100,dryRun:boolean?',
      ],
      dir,
    );
    // The generated command and its test, as they were written: checked with the project.
    const file = path.join(dir, 'src/commands/import-users.command.ts');
    const generated = fs.readFileSync(file, 'utf8');
    assert.ok(generated.includes("  @Field('leyyo.core.Integer')\n  batchSize = 100;"));
    const main = path.join(dir, 'src/main.ts');
    fs.writeFileSync(
      main,
      fs
        .readFileSync(main, 'utf8')
        .replace(
          "import './hello.controller.ts';",
          "import './hello.controller.ts';\nimport './commands/import-users.command.ts';",
        ),
    );
    for (const name of ['Pickup', 'Return']) {
      const route = name.toLowerCase();
      fs.mkdirSync(path.join(dir, 'src/rentals'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, `src/rentals/${route}.controller.ts`),
        [
          "import { Fqn, Lazy } from '@leyyo/core';",
          "import { Get } from '@leyyo/common-http';",
          "import { Public } from '@leyyo/security';",
          "import { Controller } from '@leyyo/server';",
          "import { FQN } from '../leyyo/namespace.ts';",
          '',
          `/** Answers \`GET /${route}\`; its file loads with its unit. */`,
          "@Lazy({ unit: 'RentalsUnit' })",
          '@Controller()',
          '@Fqn(FQN)',
          `export class ${name}Controller {`,
          '  /** The name of the route that answered. */',
          `  @Get('/${route}')`,
          '  @Public()',
          '  show(): string {',
          `    return '${route}';`,
          '  }',
          '}',
          '',
        ].join('\n'),
      );
    }
    // The CLI of this repository writes the generated files; the project's own check
    // (`leyyo extract --check` of the installed CLI) then agrees with them.
    await cli.one(['extract'], dir);
    const lazy = fs.readFileSync(path.join(dir, 'src/leyyo/gen/lazy.ts'), 'utf8');
    assert.ok(lazy.includes('export const rentalsUnit = defineUnit("e2eapp.RentalsUnit", {'));
    assert.equal(lazy.match(/unit: "e2eapp\.RentalsUnit",/g)?.length, 2);
    npm(dir, 'run', 'check');
    npm(dir, 'run', 'build');

    // The scaffold runs and fails as not written, by its own key, until its body is.
    const scaffold = ran(dir, 'import-users', '--file', 'x.csv');
    assert.equal(scaffold.status, 1);
    assert.ok(`${scaffold.out}${scaffold.err}`.includes('import-users-command.not-implemented'));
    fs.writeFileSync(
      file,
      generated
        .replace('import { Command, DeveloperError, Dto,', 'import { Command, Dto,')
        .replace(
          / {2}run\(\): Promise<void> \{[\s\S]*\n {2}\}\n\}\n$/,
          [
            '  run(options: ImportUsersOptions, args: readonly string[]): Promise<void> {',
            '    process.stdout.write(`${JSON.stringify({ options, args })}\\n`);',
            '    return Promise.resolve();',
            '  }',
            '}',
            '',
          ].join('\n'),
        ),
    );
    npm(dir, 'run', 'check');
    npm(dir, 'run', 'build');
    const good = ran(dir, 'import-users', '--file', 'x.csv', '--batch-size', '5');
    assert.equal(good.status, 0, good.err);
    assert.ok(good.out.includes('{"options":{"file":"x.csv","batchSize":5},"args":[]}'), good.out);
    const defaults = ran(dir, 'import-users', '--file', 'y.csv', '--dry-run', 'extra');
    assert.ok(
      defaults.out.includes(
        '{"options":{"file":"y.csv","batchSize":100,"dryRun":true},"args":["extra"]}',
      ),
      defaults.out,
    );
    const help = ran(dir, 'import-users', '--help');
    assert.equal(help.status, 0);
    assert.ok(help.out.includes('--batch-size <leyyo.core.Integer>'), help.out);
    assert.ok(help.out.includes('--file <leyyo.core.PlainText>      (required)'), help.out);
    const unknown = ran(dir, 'export-users');
    assert.equal(unknown.status, 2);
    assert.ok(`${unknown.out}${unknown.err}`.includes('Unknown command: export-users'));
    const bad = ran(dir, 'import-users', '--file', 'x.csv', '--batch-size', 'many');
    assert.equal(bad.status, 2);
    assert.ok(`${bad.out}${bad.err}`.includes('Option --batch-size'));
    assert.equal(ran(dir, 'import-users').status, 2);

    // The server mounts the routes of the unit from its records and loads the classes on a call.
    for (const route of ['pickup', 'return', 'hello']) {
      const answered = await serve(dir, {}, (port) =>
        fetch(`http://127.0.0.1:${String(port)}/${route}`),
      );
      assert.equal(answered.status, 200, route);
      assert.equal(answered.body, route === 'hello' ? 'Hello from Leyyo!' : route);
    }
  });
});
