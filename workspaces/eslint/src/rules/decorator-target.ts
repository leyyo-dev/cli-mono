import fs from 'node:fs';
import path from 'node:path';
import type { Rule } from 'eslint';
import { AST_NODE_TYPES, type TSESTree } from '@typescript-eslint/types';
import { DECORATOR_KINDS, decoratorTargets } from '@leyyo/cli-manifest/roles';
import { RULES_URL } from '../constants.ts';

/** A decorator definition of a manifest, as far as this rule reads it. */
interface ManifestDecorator {
  readonly name: string;
  readonly kind: string;
  readonly targets?: readonly string[];
}

/** The targets of the decorators of each package folder, read once per folder. */
const packageTargets = new Map<string, ReadonlyMap<string, readonly string[]>>();

/**
 * The folder of `name` (`@leyyo/common-http`, or its subpath's package) as Node.js finds it from
 * `dir`: the first `node_modules/<name>` up the folders. `undefined` when none is installed.
 */
function packageDir(dir: string, name: string): string | undefined {
  for (let at = dir; ; at = path.dirname(at)) {
    const candidate = path.join(at, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return fs.realpathSync(candidate);
    }
    if (path.dirname(at) === at) {
      return undefined;
    }
  }
}

/**
 * The decorators a package defines with their targets, from the `leyyo.manifest.json` it ships
 * (`dist/`, or its root); empty for a package without one or with one that cannot be read.
 */
function targetsIn(dir: string): ReadonlyMap<string, readonly string[]> {
  let known = packageTargets.get(dir);
  if (known === undefined) {
    const found = new Map<string, readonly string[]>();
    for (const file of ['dist/leyyo.manifest.json', 'leyyo.manifest.json']) {
      const full = path.join(dir, file);
      if (!fs.existsSync(full)) {
        continue;
      }
      try {
        const manifest = JSON.parse(fs.readFileSync(full, 'utf8')) as {
          readonly entries?: readonly ManifestDecorator[];
        };
        for (const entry of manifest.entries ?? []) {
          const targets = DECORATOR_KINDS.has(entry.kind) ? decoratorTargets(entry) : undefined;
          if (targets !== undefined) {
            found.set(entry.name, targets);
          }
        }
      } catch {
        // A manifest that cannot be read judges nothing; `leyyo doctor` reports it.
      }
      break;
    }
    known = found;
    packageTargets.set(dir, known);
  }
  return known;
}

/** The package of an import: `@leyyo/server/testing` -> `@leyyo/server`; `undefined` if relative. */
function packageOf(from: string): string | undefined {
  if (from.startsWith('.') || from.startsWith('/') || from.startsWith('node:')) {
    return undefined;
  }
  const parts = from.split('/');
  return from.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/** The target a decorator stands on, named as in the manifest; `undefined` for a parameter. */
function targetOf(node: TSESTree.Decorator): string | undefined {
  const parent = (node as { readonly parent?: TSESTree.Node }).parent;
  if (parent === undefined) {
    return undefined;
  }
  const type = parent.type;
  if (type === AST_NODE_TYPES.ClassDeclaration || type === AST_NODE_TYPES.ClassExpression) {
    return 'class';
  }
  if (
    type === AST_NODE_TYPES.MethodDefinition ||
    type === AST_NODE_TYPES.TSAbstractMethodDefinition
  ) {
    return parent.kind === 'get' ? 'getter' : parent.kind === 'set' ? 'setter' : 'method';
  }
  if (
    type === AST_NODE_TYPES.PropertyDefinition ||
    type === AST_NODE_TYPES.TSAbstractPropertyDefinition
  ) {
    return 'field';
  }
  if (
    type === AST_NODE_TYPES.AccessorProperty ||
    type === AST_NODE_TYPES.TSAbstractAccessorProperty
  ) {
    return 'accessor';
  }
  return undefined;
}

/** The name a decorator is used by: `Get` of `@Get('/x')`, `MinLength` of `@MinLength.items(1)`. */
function nameOf(node: TSESTree.Decorator): string | undefined {
  let expression: TSESTree.Node = node.expression;
  if (expression.type === AST_NODE_TYPES.CallExpression) {
    expression = expression.callee;
  }
  if (expression.type === AST_NODE_TYPES.MemberExpression) {
    expression = expression.object;
  }
  return expression.type === AST_NODE_TYPES.Identifier ? expression.name : undefined;
}

/**
 * `leyyo/decorator-target` (cli-705): a decorator of an installed package stands only on the
 * targets its definition allows, read from the `leyyo.manifest.json` the package ships: `@Get` on a
 * method, `@Field` on a field, `@Inject` on an accessor. With some TypeScript settings `@Get` on a
 * class compiles and fails only when the class is decorated at the start; `leyyo doctor` makes the
 * same check (`leyyo.core.decorator.invalid-target`) over the whole project. A decorator of a
 * package without a manifest, or of the project itself, is not judged.
 */
export const decoratorTarget: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Put a decorator of a Leyyo package only on the targets it allows',
      url: RULES_URL,
    },
    schema: [],
    messages: {
      wrongTarget: '@{{name}} of {{from}} is for: {{targets}}; here it is on the {{target}}',
    },
  },
  create(context) {
    const dir = path.dirname(context.filename);
    /** The package each imported name comes from, by its local name. */
    const imports = new Map<string, { readonly name: string; readonly from: string }>();
    return {
      ImportDeclaration(node: Rule.Node) {
        const declaration = node as unknown as TSESTree.ImportDeclaration;
        const from = packageOf(declaration.source.value);
        if (from === undefined) {
          return;
        }
        for (const specifier of declaration.specifiers) {
          if (specifier.type === AST_NODE_TYPES.ImportSpecifier) {
            const imported = specifier.imported;
            imports.set(specifier.local.name, {
              name: imported.type === AST_NODE_TYPES.Identifier ? imported.name : imported.value,
              from,
            });
          }
        }
      },
      Decorator(node: Rule.Node) {
        const decorator = node as unknown as TSESTree.Decorator;
        const local = nameOf(decorator);
        const imported = local === undefined ? undefined : imports.get(local);
        const target = targetOf(decorator);
        if (imported === undefined || target === undefined) {
          return;
        }
        const folder = packageDir(dir, imported.from);
        const targets = folder === undefined ? undefined : targetsIn(folder).get(imported.name);
        if (targets === undefined || targets.includes(target)) {
          return;
        }
        context.report({
          node,
          messageId: 'wrongTarget',
          data: { name: local ?? '', from: imported.from, targets: targets.join(', '), target },
        });
      },
    };
  },
};
