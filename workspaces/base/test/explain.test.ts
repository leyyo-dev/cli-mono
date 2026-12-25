import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import {
  compileHandler,
  container,
  findByFqn,
  defineCheck,
  defineEndpoint,
  defineEnricher,
  defineHost,
  defineInterceptor,
  defineMethodInterceptor,
  DeveloperError,
  Duration,
  Email,
  Field,
  ForbiddenError,
  getFqn,
  Inject,
  Injectable,
  inject,
  Input,
  logger,
  Output,
  Pii,
  pipeline,
  registry,
  setFqn,
  stereotypes,
  tasks,
  typeRecords,
} from '@leyyo/core';
import { Throws } from '@leyyo/common-http';
import { testKit } from '@leyyo/test';
import {
  cli,
  CliCommandError,
  EXPLAIN_OUT,
  EXPLAIN_TASK,
  explain,
  explainCollector,
  explainRenderer,
  explainTask,
  type ClassExplanation,
  type ExplainCore,
  type ExplainHostCore,
  type ExplainOutcome,
  type FieldExplanation,
  type HandlerExplanation,
  type Shell,
} from '@leyyo/cli';

afterEach(() => {
  logger.$testReset();
});

const explainCore: ExplainCore = {
  registry,
  container,
  compileHandler,
  getFqn,
  findByFqn,
  stereotypes,
  typeRecords,
  pipeline,
};

// A small transport of the tests: a host, a route, middleware of each kind, `@Public`.
const hostDef = defineHost<{ readonly path: string }>({
  fqn: 'test.explain.Host',
  context: 'http',
});
const Host = hostDef.factory((path: string) => hostDef.decorate({ path }));
const routeDef = defineEndpoint<{ readonly method: string; readonly path: string }>({
  fqn: 'test.explain.Route',
  context: 'http',
});
const Route = routeDef.factory((method: string, path: string) =>
  routeDef.decorate({ method, path }),
);
const localeDef = defineEnricher({
  fqn: 'test.explain.Locale',
  contexts: ['http'],
  callback: () => undefined,
});
const Locale = localeDef.factory(() => localeDef.decorate());
const signedInDef = defineCheck({
  fqn: 'test.explain.SignedIn',
  contexts: ['http'],
  failure: ForbiddenError,
  tags: ['security'],
  callback: () => true,
});
const SignedIn = signedInDef.factory(() => signedInDef.decorate());
const hasRoleDef = defineCheck<string>({
  fqn: 'test.explain.HasRole',
  contexts: ['http'],
  failure: ForbiddenError,
  tags: ['security'],
  callback: () => true,
});
const HasRole = hasRoleDef.factory((role: string) => hasRoleDef.decorate(role));
const quotaDef = defineCheck({
  fqn: 'test.explain.Quota',
  contexts: ['http'],
  failure: ForbiddenError,
  stage: 'input',
  callback: () => true,
});
const Quota = quotaDef.factory(() => quotaDef.decorate());
const auditDef = defineInterceptor({
  fqn: 'test.explain.Audit',
  contexts: ['http'],
  callback: (_ctx: unknown, _options: unknown, call: () => Promise<unknown>) => call(),
});
const Audit = auditDef.factory(() => auditDef.decorate());
const publicDef = registry.define({
  fqn: 'test.explain.Public',
  targets: ['class', 'method'],
  tags: ['opens-security'],
});
const Public = publicDef.factory(() => publicDef.decorate());
const retryDef = defineMethodInterceptor<number>({
  fqn: 'test.explain.Retry',
  around: (_call, next) => next(),
});
const Retry = retryDef.factory((times: number) => retryDef.decorate(times));

class OrderLockedError extends ForbiddenError {}
setFqn(OrderLockedError, 'test.explain.OrderLockedError');

@Injectable()
class OrderRepo {
  idOf(email: string): string {
    return email;
  }
}

@Injectable({ scope: 'call' })
class CallerInfo {}

class CreateOrderDto {
  @Field('string')
  @Email()
  email!: string;

  @Field('string')
  @Pii()
  name!: string;
}

class OrderDto {
  @Field('string')
  id!: string;
}

@Host('/orders')
@SignedIn()
@Injectable()
class OrdersController {
  private readonly _repo = inject(OrderRepo);
  @Inject(CallerInfo)
  accessor caller!: CallerInfo;

  @Route('POST', '/')
  @HasRole('admin')
  @Quota()
  @Audit()
  @Locale()
  @Retry(3)
  @Duration({ warnMs: 500 })
  @Throws(OrderLockedError)
  @Input(CreateOrderDto)
  @Output(OrderDto)
  create(input: CreateOrderDto): OrderDto {
    return { id: this._repo.idOf(input.email) };
  }

  @Route('GET', '/health')
  @Public()
  @Output(OrderDto)
  health(): OrderDto {
    return { id: 'ok' };
  }

  helper(): void {
    // A method without an endpoint.
  }
}

const hostCore: ExplainHostCore = { ...explainCore, tasks };

const keyOf = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (e) {
    return e instanceof DeveloperError ? e.params['$code'] : e;
  }
  return undefined;
};

const handlerOf = (outcome: ExplainOutcome): HandlerExplanation => {
  assert.equal(outcome.kind, 'handler');
  return outcome;
};

describe('explainCollector', () => {
  test('[cli-t781] explains a handler: route, pipeline in run order, security, io, limits, throws, dependencies', () => {
    pipeline.use(localeDef);
    try {
      container.get(OrdersController);
      const e = handlerOf(explainCollector.collect(explainCore, 'OrdersController.create'));
      assert.equal(e.transport, 'http');
      testMatch.same(e.host?.options, { path: '/orders' });
      testMatch.same(
        e.endpoints.map((d) => [d.name, d.options]),
        [['Route', { method: 'POST', path: '/' }]],
      );
      testMatch.same(
        e.pipeline.map((s) => `${s.stage} ${s.scope} ${s.name}`),
        [
          'request-enricher app Locale',
          'request-enricher method Locale',
          'request-check class SignedIn',
          'request-check method HasRole',
          'input-check method Quota',
          'handler-interceptor method Audit',
        ],
      );
      assert.equal(e.security.isPublic, false);
      testMatch.same(
        e.security.checks.map((s) => [s.name, s.options]),
        [
          ['SignedIn', undefined],
          ['HasRole', 'admin'],
        ],
      );
      assert.equal(e.input?.type, 'CreateOrderDto');
      assert.equal(e.input.source, 'decorator');
      const [dto] = e.input.types;
      testMatch.same(
        dto?.fields.map((f) => [f.name, f.type, f.rules.map((r) => r.name), f.pii]),
        [
          ['email', 'string', ['Email'], undefined],
          ['name', 'string', [], true],
        ],
      );
      assert.equal(e.output?.type, 'OrderDto');
      testMatch.same(e.durationLimits, { warnMs: 500 });
      testMatch.same(
        e.interceptors.map((d) => [d.name, d.options]),
        [['Retry', 3]],
      );
      testMatch.same(e.throws, [
        { name: 'OrderLockedError', fqn: 'test.explain.OrderLockedError' },
      ]);
      testMatch.same(e.dependencies, [
        { key: 'CallerInfo', scope: 'call', via: ['accessor', 'container'] },
        { key: 'OrderRepo', scope: 'singleton', via: ['container'] },
      ]);
      testMatch.same(
        e.decorators.map((d) => d.name),
        ['Duration', 'Injectable'],
      );
      testMatch.same(e.problems, []);
    } finally {
      pipeline.$testReset();
    }
  });

  test('[cli-t782] a @Public handler drops the security of the app and the class and says so', () => {
    pipeline.use(signedInDef);
    try {
      const e = handlerOf(explainCollector.collect(explainCore, 'OrdersController.health'));
      assert.equal(e.security.isPublic, true);
      assert.equal(e.security.publicAt, 'method');
      testMatch.same(e.security.checks, []);
      testMatch.same(e.security.dropped, ['test.explain.SignedIn']);
      testMatch.same(e.pipeline, []);
      assert.equal(e.input, undefined);
      assert.equal(e.output?.type, 'OrderDto');
    } finally {
      pipeline.$testReset();
    }
  });

  test('[cli-t783] explains a class by its name or FQN: stereotype, scope, dependencies, handlers, fields', () => {
    container.get(OrdersController);
    const outcome = explainCollector.collect(explainCore, 'OrdersController');
    assert.equal(outcome.kind, 'class');
    const e: ClassExplanation = outcome;
    assert.equal(e.stereotype?.kind, stereotypes.of(OrdersController)?.kind);
    assert.equal(e.scope, 'singleton');
    testMatch.same(e.handlers, ['OrdersController.create', 'OrdersController.health']);
    testMatch.same(e.fields, ['caller']);
    testMatch.same(
      e.dependencies.map((d) => d.key),
      ['CallerInfo', 'OrderRepo'],
    );
    testMatch.same(
      e.decorators.map((d) => d.name),
      ['Injectable', 'SignedIn', 'Host'],
    );
    const dto = explainCollector.collect(explainCore, 'CreateOrderDto');
    assert.equal(dto.kind, 'class');
    testMatch.same(dto.fields, ['email', 'name']);
    assert.equal(dto.scope, undefined);
    const error = explainCollector.collect(explainCore, 'test.explain.OrderLockedError');
    assert.equal(error.kind, 'class');
    assert.equal(error.class, 'OrderLockedError');
    assert.equal(error.parents[0], 'ForbiddenError');
  });

  test('[cli-t784] explains a field: its type, rules and masks', () => {
    const email = explainCollector.collect(explainCore, 'CreateOrderDto.email');
    assert.equal(email.kind, 'field');
    const e: FieldExplanation = email;
    assert.equal(e.owner, 'CreateOrderDto');
    assert.equal(e.field.type, 'string');
    testMatch.same(
      e.field.rules.map((r) => [r.fqn, r.source]),
      [['leyyo.core.Email', 'decorator']],
    );
    const name = explainCollector.collect(explainCore, 'CreateOrderDto.name');
    assert.equal(name.kind, 'field');
    assert.equal(name.field.pii, true);
    testMatch.same(name.field.rules, []);
  });

  test('[cli-t785] an unknown target answers the close names, a method without an endpoint why', () => {
    const typo = explainCollector.collect(explainCore, 'OrdersControler.create');
    assert.equal(typo.kind, 'not-found');
    assert.ok(typo.matches.includes('OrdersController.create'), typo.matches.join(', '));
    const helper = explainCollector.collect(explainCore, 'OrdersController.helper');
    assert.equal(helper.kind, 'not-found');
    assert.equal(
      helper.reason,
      'OrdersController.helper is a method without an endpoint decorator',
    );
    testMatch.same(helper.matches, ['OrdersController.create', 'OrdersController.health']);
    const member = explainCollector.collect(explainCore, 'OrdersController.creat');
    assert.equal(member.kind, 'not-found');
    assert.equal(member.reason, 'OrdersController has no handler or field creat');
    assert.equal(member.matches[0], 'OrdersController.create');
    const nothing = explainCollector.collect(explainCore, 'Zzzzzzzzzzzz');
    assert.equal(nothing.kind, 'not-found');
    testMatch.same(nothing.matches, []);
  });
});

/** An application `api` with a start script and the source of `OrdersController`. */
function makeApp(isBuilt = true): string {
  const root = testKit.tempFolder({}).path;
  const app = path.join(root, 'workspaces', 'api');
  const write = (file: string, text: string): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  write(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'acme-mono', private: true, workspaces: ['workspaces/api'] }),
  );
  write(
    path.join(app, 'package.json'),
    JSON.stringify({
      name: '@acme/api',
      keywords: ['x-bare-app', 'x-mr-child'],
      scripts: { build: 'tsc', start: 'node dist/main.js' },
    }),
  );
  write(
    path.join(app, 'src', 'orders.controller.ts'),
    [
      "import { Host, Route, SignedIn, HasRole } from './decorators';",
      '',
      "@Host('/orders')",
      '@SignedIn()',
      'export class OrdersController {',
      "  @Route('POST', '/')",
      "  @HasRole('admin')",
      '  create(): void {}',
      '}',
      '',
    ].join('\n'),
  );
  if (isBuilt) {
    fs.mkdirSync(path.join(app, 'dist'));
  }
  return root;
}

/**
 * A shell that runs the task in this process, as the application would after its lock: it
 * installs the task with the environment `leyyo explain` gives and runs it.
 */
class TaskShell implements Shell {
  readonly envs: NodeJS.ProcessEnv[] = [];
  readonly runs: string[] = [];

  constructor(private readonly _mode: 'run' | 'silent' | 'fail' = 'run') {}

  capture(
    command: string,
    args: readonly string[],
    cwd: string,
    _timeoutMs?: number,
    env?: NodeJS.ProcessEnv,
  ): string {
    if (command !== 'npm') {
      // No git: the root is the folder with the package.json.
      throw new RangeError(`${command} is not here`);
    }
    this.runs.push(`${path.basename(cwd)}: ${[command, ...args].join(' ')}`);
    this.envs.push(env ?? {});
    if (this._mode === 'fail') {
      throw CliCommandError.from(Object.assign(new RangeError('exit 1'), { stderr: 'boom\n' }), {
        command,
        project: cwd,
      });
    }
    if (this._mode === 'run' && env !== undefined) {
      shared[EXPLAIN_OUT] = env[EXPLAIN_OUT];
      const parsed: unknown = JSON.parse(env['LEYYO_TASK_ARGS'] ?? '[]');
      void tasks.find(EXPLAIN_TASK)?.run(parsed as string[], new AbortController().signal);
    }
    return '';
  }

  run(command: string, args: readonly string[], cwd: string): void {
    this.runs.push(`${path.basename(cwd)}: ${[command, ...args].join(' ')}`);
  }
}

/** The environment the task reads its file from (`process.env` in the application). */
const shared: NodeJS.ProcessEnv = { LEYYO_TASK: EXPLAIN_TASK, [EXPLAIN_OUT]: 'unset' };

describe('explain', () => {
  test('[cli-t786] runs the start script as the task, reads its answer and the places from the sources', async () => {
    assert.equal(
      await explainTask.install(shared, ['node', 'dist/main.js'], '.', () =>
        Promise.resolve(hostCore),
      ),
      true,
    );
    const root = makeApp();
    const shell = new TaskShell();
    const e = explain(shell, root, 'OrdersController.create');
    testMatch.same(shell.runs, ['api: npm run start']);
    const [env] = shell.envs;
    assert.equal(env?.['LEYYO_TASK'], EXPLAIN_TASK);
    assert.equal(env['LEYYO_TASK_ARGS'], '["OrdersController.create"]');
    assert.match(env['NODE_OPTIONS'] ?? '', /--import=file:\/\/\S+\/explain-hook\.(ts|js)$/);
    assert.equal(e.kind, 'handler');
    assert.equal(e.host?.at, 'workspaces/api/src/orders.controller.ts:3');
    assert.equal(e.endpoints[0]?.at, 'workspaces/api/src/orders.controller.ts:6');
    testMatch.same(
      e.pipeline.map((s) => s.at),
      [
        undefined,
        'workspaces/api/src/orders.controller.ts:4',
        'workspaces/api/src/orders.controller.ts:7',
        undefined,
        undefined,
      ],
    );
    assert.equal(e.security.checks[1]?.at, 'workspaces/api/src/orders.controller.ts:7');
    // The folder of the answer is removed.
    assert.equal(fs.existsSync(path.dirname(env[EXPLAIN_OUT] ?? '')), false);
    const text = explainRenderer.text(e);
    assert.match(text, /^OrdersController\.create {2}handler of OrdersController$/m);
    assert.match(text, /^ {2}endpoint {4}@Route \{"method":"POST","path":"\/"\} {2}workspaces/m);
    assert.match(text, /^ {2}3\. request-check {7}@HasRole "admin" {2}\(method, security\)/m);
    assert.match(text, /^ {4}name: string {2}\[pii true\]$/m);
    assert.match(text, /^throws {2}OrderLockedError \(test\.explain\.OrderLockedError\)$/m);
    const written: string[] = [];
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = (chunk: string) => {
      written.push(chunk);
      return true;
    };
    try {
      await cli.one(['explain', 'OrdersController', '--json', '-w', 'api'], root, shell);
      await cli.one(['explain', 'CreateOrderDto.email'], root, shell);
    } finally {
      process.stdout.write = write;
    }
    const json = JSON.parse(written[0] ?? '') as ClassExplanation;
    assert.equal(json.kind, 'class');
    assert.equal(json.at, 'workspaces/api/src/orders.controller.ts:3');
    assert.match(
      written[1] ?? '',
      /^CreateOrderDto\.email {2}field of CreateOrderDto\n {2}email: string\n {4}rules {3}Email\n$/,
    );
    // A second class of the name: no place is better than the place of the other one.
    const two = makeApp();
    const folder = path.join(two, 'workspaces/api/src/other');
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'a.ts'), 'class OrdersController {}\n');
    const unclear = explain(new TaskShell(), two, 'OrdersController.create');
    assert.equal(unclear.kind === 'handler' ? unclear.host?.at : 'x', undefined);
  });

  test('[cli-t787] a missing target, app, script, build or answer and a failed start fail clearly', async () => {
    await explainTask.install(shared, ['node', 'dist/main.js'], '.', () =>
      Promise.resolve(hostCore),
    );
    const root = makeApp();
    assert.equal(
      keyOf(() => explain(new TaskShell(), root, ' ')),
      'leyyo.cli.explain.no-target',
    );
    assert.equal(
      keyOf(() => explain(new TaskShell(), makeApp(false), 'OrdersController')),
      'leyyo.cli.explain.not-built',
    );
    assert.equal(
      keyOf(() => explain(new TaskShell(), root, 'OrdersController', { workspace: 'web' })),
      'leyyo.cli.start.no-app',
    );
    const typo = keyOf(() => explain(new TaskShell(), root, 'OrdersControler.create'));
    assert.equal(typo, 'leyyo.cli.explain.unknown-target');
    try {
      explain(new TaskShell(), root, 'OrdersControler.create');
    } catch (e) {
      assert.ok(e instanceof DeveloperError);
      assert.match(e.message, /close: .*OrdersController\.create/);
    }
    assert.equal(
      keyOf(() => explain(new TaskShell('silent'), root, 'OrdersController')),
      'leyyo.cli.explain.no-answer',
    );
    const failed = keyOf(() => explain(new TaskShell('fail'), root, 'OrdersController'));
    assert.ok(failed instanceof CliCommandError);
    assert.equal(failed.params['output'], 'boom');
    const built = new TaskShell();
    explain(built, makeApp(false), 'OrdersController', { isBuild: true });
    testMatch.same(built.runs, ['api: npm run build', 'api: npm run start']);
  });

  test('[cli-t788] the task is defined only in the application started by leyyo explain', async () => {
    const load = (): Promise<ExplainHostCore> => Promise.resolve(hostCore);
    const env = { LEYYO_TASK: EXPLAIN_TASK, [EXPLAIN_OUT]: '/tmp/x.json' };
    assert.equal(await explainTask.install({}, ['node', 'main.js'], '.', load), false);
    assert.equal(
      await explainTask.install({ LEYYO_TASK: EXPLAIN_TASK }, ['node', 'main.js'], '.', load),
      false,
    );
    assert.equal(
      await explainTask.install(
        env,
        ['node', '/usr/lib/node_modules/npm/bin/npm-cli.js'],
        '.',
        load,
      ),
      false,
    );
    assert.equal(
      await explainTask.install(env, ['node', 'main.js'], '.', () => Promise.resolve(undefined)),
      false,
    );
    // A folder without @leyyo/core installed gives no core.
    assert.equal(
      await explainTask.install(env, ['node', 'main.js'], testKit.tempFolder({}).path),
      false,
    );
    // Twice: the task is defined once.
    assert.equal(await explainTask.install(env, ['node', 'main.js'], '.', load), true);
    assert.equal(await explainTask.install(env, ['node', 'main.js'], '.', load), true);
    assert.equal(tasks.list().filter((t) => t.name === EXPLAIN_TASK).length, 1);
  });
});
