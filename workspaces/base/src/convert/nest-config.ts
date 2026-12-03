// The keys `@nestjs/config` reads (`configService.get('DATABASE_URL')`, `registerAs('mail', ...)`)
// and the `@Config` sections of `@leyyo/core` that replace them: grouped by the prefix of the
// keys, `registerAs` by its namespace, the rest in `AppConfig` (decided by the user on
// 2026-11-22).

import { Node, SyntaxKind, type SourceFile } from 'ts-morph';

/** A field of a converted config section. */
interface ConfigFieldFact {
  /** The field name (`url` of `DATABASE_URL`). */
  readonly name: string;
  /** The environment key it is read from. */
  readonly key: string;
  /** The type of `@Field` (`leyyo.core.PlainText`, `number`, ...). */
  type: string;
  /** Its TypeScript type. */
  tsType: string;
  /** The default, as code, when a reader gave one. */
  init: string | undefined;
  /** Whether a missing key stops the start (`getOrThrow`). */
  isRequired: boolean;
  /** Whether the key is not `<PREFIX>_<FIELD>`, so `@Alias` names it. */
  readonly isAlias: boolean;
}

/** A converted config section. */
export interface ConfigClassFact {
  readonly name: string;
  readonly prefix: string;
  /** Its file, relative to the project (`src/config/database.config.ts`). */
  readonly file: string;
  readonly fields: ConfigFieldFact[];
  /** The `registerAs` namespace it replaces, when it came from one. */
  readonly namespace?: string;
  /** The file of the `registerAs` call (relative), when it came from one. */
  readonly from?: string;
  /** The local name of the `registerAs` result (`databaseConfig`), when it was a constant. */
  readonly local?: string;
}

/** The config sections of a project and how its keys reach them. */
export interface ConfigFacts {
  /** The sections, by class name. */
  readonly classes: Map<string, ConfigClassFact>;
  /** The section and field of every key a reader names (`DATABASE_URL`, `database.host`). */
  readonly keys: Map<string, { readonly cls: string; readonly field: string }>;
  /** The `registerAs` results by local name, and the section each became. */
  readonly registered: Map<string, string>;
}

const RESERVED = new Set(['NODE', 'NPM', 'YARN', 'PNPM']);
const ENV_KEY = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

/** `database_pool_size` / `DATABASE_POOL_SIZE` → `databasePoolSize`. */
function camelOf(words: readonly string[]): string {
  return words
    .map((w, index) =>
      index === 0 ? w.toLowerCase() : `${w.charAt(0).toUpperCase()}${w.slice(1).toLowerCase()}`,
    )
    .join('');
}

function pascalOf(word: string): string {
  return word
    .split(/[^A-Za-z0-9]+/)
    .filter((w) => w !== '')
    .map((w) => `${w.charAt(0).toUpperCase()}${w.slice(1)}`)
    .join('');
}

function kebabOf(word: string): string {
  return word
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .split(/[^A-Za-z0-9]+/)
    .filter((w) => w !== '')
    .join('-')
    .toLowerCase();
}

/** The type of `@Field` and of TypeScript of a generic (`get<number>`) or a default. */
function typesOf(generic: string | undefined, init: string | undefined): [string, string] {
  const named = generic ?? (init === undefined ? undefined : literalKind(init));
  if (named === 'number') {
    return ['number', 'number'];
  }
  return named === 'boolean' ? ['boolean', 'boolean'] : ['leyyo.core.PlainText', 'string'];
}

function literalKind(text: string): string | undefined {
  if (/^-?\d[\d_]*(?:\.\d+)?$/.test(text)) {
    return 'number';
  }
  if (text === 'true' || text === 'false') {
    return 'boolean';
  }
  return /^(['"`]).*\1$/s.test(text) ? 'string' : undefined;
}

/** A call that reads a key: `<x>.get<T>('KEY', default)` / `<x>.getOrThrow<T>('KEY')`. */
export interface ConfigRead {
  readonly key: string;
  readonly generic: string | undefined;
  readonly init: string | undefined;
  readonly isRequired: boolean;
}

/** The read of a call, when it names a literal key; `undefined` for others. */
export function configReadOf(call: Node): ConfigRead | undefined {
  if (!Node.isCallExpression(call)) {
    return undefined;
  }
  const callee = call.getExpression();
  if (
    !Node.isPropertyAccessExpression(callee) ||
    !['get', 'getOrThrow'].includes(callee.getName())
  ) {
    return undefined;
  }
  const [key, init, ...more] = call.getArguments();
  if (key === undefined || !Node.isStringLiteral(key) || more.length > 0) {
    return undefined;
  }
  if (init !== undefined && literalKind(init.getText()) === undefined) {
    return undefined;
  }
  return {
    key: key.getLiteralText(),
    generic: call.getTypeArguments()[0]?.getText(),
    init: init?.getText(),
    isRequired: callee.getName() === 'getOrThrow',
  };
}

/** A property of a `registerAs` factory: `host: process.env.DATABASE_HOST ?? 'localhost'`. */
function registeredField(
  value: Node,
): { key: string; type: string; tsType: string; init: string | undefined } | undefined {
  let node = value;
  let init: string | undefined;
  let kind: string | undefined;
  for (;;) {
    if (Node.isParenthesizedExpression(node)) {
      node = node.getExpression();
      continue;
    }
    if (Node.isBinaryExpression(node)) {
      const op = node.getOperatorToken().getText();
      if ((op === '??' || op === '||') && literalKind(node.getRight().getText()) !== undefined) {
        init = node.getRight().getText();
        node = node.getLeft();
        continue;
      }
      if (op === '===' && /^['"]true['"]$/.test(node.getRight().getText())) {
        kind = 'boolean';
        node = node.getLeft();
        continue;
      }
      return undefined;
    }
    if (Node.isCallExpression(node)) {
      const fn = node.getExpression().getText();
      const [arg] = node.getArguments();
      if (arg === undefined || !['parseInt', 'Number', 'parseFloat'].includes(fn)) {
        return undefined;
      }
      kind = 'number';
      node = arg;
      continue;
    }
    break;
  }
  const key =
    /^process\.env\.([A-Z][A-Z0-9_]*)$/.exec(node.getText())?.[1] ??
    /^process\.env\[['"]([A-Z][A-Z0-9_]*)['"]\]$/.exec(node.getText())?.[1];
  if (key === undefined) {
    return undefined;
  }
  if (init !== undefined && kind === 'number' && /^['"]\d+['"]$/.test(init)) {
    init = init.slice(1, -1);
  }
  const [type, tsType] = typesOf(kind, init);
  return { key, type, tsType, init };
}

/**
 * The config sections of the project: one per `registerAs` namespace, one per prefix shared by
 * two or more keys that `get` reads, `AppConfig` for the rest. `prefix` is the FQN prefix.
 */
export function collectConfig(files: readonly SourceFile[]): ConfigFacts {
  const classes = new Map<string, ConfigClassFact>();
  const keys = new Map<string, { cls: string; field: string }>();
  const registered = new Map<string, string>();
  const reads: ConfigRead[] = [];
  for (const sf of files) {
    const config = sf
      .getImportDeclarations()
      .find((d) => d.getModuleSpecifierValue() === '@nestjs/config');
    if (config === undefined) {
      continue;
    }
    const local = (name: string): string | undefined =>
      config
        .getNamedImports()
        .find((n) => n.getName() === name)
        ?.getAliasNode()
        ?.getText() ??
      (config.getNamedImports().some((n) => n.getName() === name) ? name : undefined);
    const registerAs = local('registerAs');
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      if (registerAs !== undefined && call.getExpression().getText() === registerAs) {
        const fact = registeredClass(call, sf);
        if (fact !== undefined) {
          classes.set(fact.name, fact);
          for (const f of fact.fields) {
            keys.set(`${fact.namespace ?? ''}.${f.name}`, { cls: fact.name, field: f.name });
          }
          if (fact.local !== undefined) {
            registered.set(fact.local, fact.name);
          }
        }
        continue;
      }
      const read = configReadOf(call);
      if (read !== undefined && ENV_KEY.test(read.key)) {
        reads.push(read);
      }
    }
  }
  // A `registerAs` exported as default is known by the local names of its importers.
  for (const sf of files) {
    for (const decl of sf.getImportDeclarations()) {
      const local = decl.getDefaultImport()?.getText();
      const target =
        decl.getModuleSpecifierSourceFile()?.getFilePath() ??
        resolved(sf, decl.getModuleSpecifierValue());
      const cls = [...classes.values()].find(
        (c) => c.from !== undefined && target?.endsWith(`/${c.from}`) === true,
      );
      if (local !== undefined && cls !== undefined) {
        registered.set(local, cls.name);
      }
    }
  }
  // Group the plain keys by their first word, when two or more share it.
  const counts = new Map<string, Set<string>>();
  for (const r of reads) {
    const [first, ...rest] = r.key.split('_');
    if (first !== undefined && rest.length > 0 && !RESERVED.has(first)) {
      counts.set(first, (counts.get(first) ?? new Set()).add(r.key));
    }
  }
  for (const r of reads) {
    const [first = '', ...rest] = r.key.split('_');
    const isGroup = rest.length > 0 && (counts.get(first)?.size ?? 0) >= 2;
    const name = isGroup ? `${pascalOf(first.toLowerCase())}Config` : 'AppConfig';
    const prefix = isGroup ? first : '';
    const fieldName = camelOf(isGroup ? rest : r.key.split('_'));
    let cls = classes.get(name);
    if (cls === undefined) {
      cls = {
        name,
        prefix,
        file: `src/config/${kebabOf(name.replace(/Config$/, ''))}.config.ts`,
        fields: [],
      };
      classes.set(name, cls);
    }
    const [type, tsType] = typesOf(r.generic, r.init);
    const field = cls.fields.find((f) => f.name === fieldName);
    if (field === undefined) {
      cls.fields.push({
        name: fieldName,
        key: r.key,
        type,
        tsType,
        init: r.init,
        isRequired: r.isRequired,
        isAlias: false,
      });
    } else {
      field.isRequired ||= r.isRequired;
      field.init ??= r.init;
      if (field.type === 'leyyo.core.PlainText' && type !== field.type) {
        field.type = type;
        field.tsType = tsType;
      }
    }
    keys.set(r.key, { cls: name, field: fieldName });
  }
  return { classes, keys, registered };
}

/** The section of a `registerAs('ns', () => ({ ... }))` call; `undefined` when it cannot be read. */
function registeredClass(call: Node, sf: SourceFile): ConfigClassFact | undefined {
  if (!Node.isCallExpression(call)) {
    return undefined;
  }
  const [ns, factory] = call.getArguments();
  if (
    ns === undefined ||
    !Node.isStringLiteral(ns) ||
    factory === undefined ||
    !Node.isArrowFunction(factory)
  ) {
    return undefined;
  }
  let body: Node = factory.getBody();
  while (Node.isParenthesizedExpression(body)) {
    body = body.getExpression();
  }
  if (Node.isBlock(body)) {
    const ret = body.getStatements();
    const only = ret.length === 1 ? ret[0] : undefined;
    const expr =
      only !== undefined && Node.isReturnStatement(only) ? only.getExpression() : undefined;
    if (expr === undefined) {
      return undefined;
    }
    body = expr;
  }
  if (!Node.isObjectLiteralExpression(body)) {
    return undefined;
  }
  const namespace = ns.getLiteralText();
  const name = `${pascalOf(namespace)}Config`;
  const prefix = kebabOf(namespace).replace(/-/g, '_').toUpperCase();
  const fields: ConfigFieldFact[] = [];
  for (const p of body.getProperties()) {
    if (!Node.isPropertyAssignment(p)) {
      return undefined;
    }
    const value = p.getInitializer();
    const field = value === undefined ? undefined : registeredField(value);
    if (field === undefined) {
      return undefined;
    }
    const own = `${prefix}_${camelToSnake(p.getName())}`;
    fields.push({
      name: p.getName(),
      key: field.key,
      type: field.type,
      tsType: field.tsType,
      init: field.init,
      isRequired: false,
      isAlias: field.key !== own,
    });
  }
  const decl = call.getFirstAncestorByKind(SyntaxKind.VariableDeclaration);
  const rel = sf.getFilePath();
  const dir = rel.lastIndexOf('/src/');
  const inConfig = /\/src\/config\/[^/]+\.ts$/.test(rel);
  return {
    name,
    prefix,
    file:
      inConfig && dir !== -1 ? rel.slice(dir + 1) : `src/config/${kebabOf(namespace)}.config.ts`,
    fields,
    namespace,
    ...(dir === -1 ? {} : { from: rel.slice(dir + 1) }),
    ...(decl === undefined ? {} : { local: decl.getName() }),
  };
}

/** The file of a relative import (`./config/mail.config` → `.../config/mail.config.ts`). */
function resolved(sf: SourceFile, spec: string): string | undefined {
  if (!spec.startsWith('.')) {
    return undefined;
  }
  const dir = sf.getDirectoryPath();
  const base = `${dir}/${spec}`.split('/').reduce<string[]>((parts, p) => {
    if (p === '..') {
      parts.pop();
    } else if (p !== '.') {
      parts.push(p);
    }
    return parts;
  }, []);
  const file = base.join('/').replace(/\.[cm]?[jt]s$/, '');
  return `${file}.ts`;
}

function camelToSnake(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
}

/**
 * The text of a config section file (`note` first, when given). With `namespace`, the import
 * specifier of `src/namespace.ts` from the file, `@Config(FQN, ...)` names the class from the
 * namespace; without it the class name alone is its FQN.
 */
export function configClassText(
  cls: ConfigClassFact,
  namespace: string | undefined,
  note: string,
): string {
  const names = new Set(['Config', 'Field']);
  if (cls.fields.some((f) => f.isAlias)) {
    names.add('Alias');
  }
  const lines = [
    note,
    `import { ${[...names].sort((a, b) => a.localeCompare(b, 'en')).join(', ')} } from '@leyyo/core';`,
    ...(namespace === undefined ? [] : [`import { FQN } from '${namespace}';`]),
    '',
    `/** The keys ${cls.namespace === undefined ? '' : `of registerAs('${cls.namespace}') `}read by @nestjs/config before the conversion. */`,
    `@Config(${namespace === undefined ? `'${cls.name}'` : 'FQN'}, { prefix: '${cls.prefix}' })`,
    `export class ${cls.name} {`,
  ];
  for (const f of cls.fields) {
    const optional = !f.isRequired && f.init === undefined;
    lines.push(
      `  /** \`${f.key}\`. */`,
      `  @Field('${f.type}${optional ? ' | undefined' : ''}')`,
      ...(f.isAlias ? [`  @Alias('${f.key}')`] : []),
      `  ${f.name}${f.init !== undefined ? ` = ${f.init}` : optional ? '?' : '!'}${
        f.init === undefined ? `: ${f.tsType}` : ''
      };`,
    );
  }
  lines.push('}', '');
  return lines.join('\n');
}
