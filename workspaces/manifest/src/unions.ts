import {
  DeveloperError,
  parseType,
  variantResolver,
  type VariantDeclaration,
  type VariantField,
  type VariantMemberInfo,
  type VariantRules,
  type VariantValue,
  type TypeNode,
} from '@leyyo/core';
import { Node, SyntaxKind, type CallExpression, type Project, type SourceFile } from 'ts-morph';
import { declaredNames } from './declared-names.ts';
import { fileIndex } from './file-index.ts';
import type { FillProblem } from './fill.ts';
import type { TypeRecord } from './gen.ts';

/** Where a problem of a record is reported: no source line, the record's FQN and field. */
const RECORDS_FILE = '(types.json)';

/**
 * The rules of `variants.define` and `variants.defineKeys` of `@leyyo/core`, read from the source
 * (`docs/type-reflection.md` of leyyo/common-mono, "Unions"): the arguments are literals, so the
 * calls the core registers at runtime are seen at build time too. A member is a class or a shape
 * of the package (its FQN from `fqnOf`) or an FQN in a string. Conflicts the core refuses at
 * runtime are problems here.
 */
export function variantRulesOf(
  dir: string,
  project: Project,
  fqnOf: (name: Node) => string | undefined,
  problems: FillProblem[],
): VariantRules {
  const values = new Map<string, Map<string, Set<VariantValue>>>();
  const keys = new Map<string, Set<string>>();
  const keyOwners = new Map<string, string>();
  for (const file of project.getSourceFiles()) {
    if (!importsVariants(file)) {
      continue;
    }
    for (const call of fileIndex.nodes(file, SyntaxKind.CallExpression)) {
      const method = methodOf(call);
      if (method === undefined) {
        continue;
      }
      const place = {
        file: relativeOf(dir, file),
        line: call.getStartLineNumber(),
        class: `variants.${method}`,
        member: undefined,
      };
      const problem = (message: string): void => {
        problems.push({ ...place, message });
      };
      const args = call.getArguments();
      const mapNode = method === 'define' ? args[2] : args[0];
      const map = mapNode === undefined ? undefined : mapOf(mapNode, fqnOf);
      if (map === undefined) {
        problem(`${call.getText()}: the map must be an object literal of classes, shapes or FQNs`);
        continue;
      }
      if (method === 'defineKeys') {
        for (const [key, member] of map) {
          const owner = keyOwners.get(key);
          if (owner !== undefined && owner !== member) {
            problem(`the key ${key} is given to ${owner} and ${member}`);
            continue;
          }
          keyOwners.set(key, member);
          keys.set(member, (keys.get(member) ?? new Set()).add(key));
        }
        continue;
      }
      const fieldNode = args[0];
      const field =
        fieldNode !== undefined && Node.isStringLiteral(fieldNode)
          ? fieldNode.getLiteralValue()
          : undefined;
      if (field === undefined) {
        problem(`${call.getText()}: the field must be a string literal`);
        continue;
      }
      const list = args[1] === undefined ? undefined : valuesOf(args[1]);
      if (list !== undefined) {
        const texts = new Set(list.map(String));
        const missing = [...texts].filter((v) => !map.has(v));
        const extra = [...map.keys()].filter((k) => !texts.has(k));
        if (missing.length > 0 || extra.length > 0) {
          problem(
            `the variants of ${field} do not match their values: missing ${missing.join(', ') || 'none'}, extra ${extra.join(', ') || 'none'}`,
          );
        }
      }
      for (const [text, member] of map) {
        const value = list?.find((v) => String(v) === text) ?? text;
        const fields = values.get(member) ?? new Map<string, Set<VariantValue>>();
        const known = fields.get(field) ?? new Set<VariantValue>();
        if (known.size > 0 && !known.has(value)) {
          problem(
            `${member} has two values of ${field}: ${[...known, value].map((v) => JSON.stringify(v)).join(', ')}`,
          );
          continue;
        }
        fields.set(field, known.add(value));
        values.set(member, fields);
      }
    }
  }
  return { values, keys };
}

/**
 * The problems of the unions of object types in the records (`types`): each is resolved as the
 * core resolves it at runtime (`variantResolver`), with the records of the package and of its
 * dependencies (`available`) and the rules read from the source.
 */
export function unionProblems(
  types: Readonly<Record<string, TypeRecord>>,
  available: ReadonlyMap<string, TypeRecord>,
  rules: VariantRules,
): FillProblem[] {
  const problems: FillProblem[] = [];
  const check = (
    owner: string,
    member: string | undefined,
    type: string,
    declaration: VariantDeclaration | undefined,
  ): void => {
    let isDeclared = declaration === undefined;
    for (const union of unionsOf(parseType(type))) {
      const infos = membersOf(union, available);
      if (infos.length < 2) {
        continue;
      }
      try {
        variantResolver.resolve(union, infos, rules, isDeclared ? undefined : declaration);
      } catch (e) {
        if (!(e instanceof DeveloperError)) {
          throw e;
        }
        problems.push({ file: RECORDS_FILE, line: 1, class: owner, member, message: e.message });
      }
      // A field's declaration belongs to its first union of object types, as in the core.
      isDeclared = true;
    }
  };
  for (const [fqn, record] of Object.entries(types)) {
    if (record.alias !== undefined) {
      check(fqn, undefined, record.alias, undefined);
    }
    for (const [name, field] of Object.entries(record.fields ?? {})) {
      const declaration: VariantDeclaration | undefined =
        field.discriminator === undefined
          ? field.discriminatorKeys === undefined
            ? undefined
            : { keys: field.discriminatorKeys }
          : { field: field.discriminator.field, map: field.discriminator.map };
      check(fqn, name, field.type, declaration);
    }
  }
  return problems;
}

/** Whether the file imports `variants` of `@leyyo/core`. */
function importsVariants(file: SourceFile): boolean {
  return file
    .getImportDeclarations()
    .some(
      (d) =>
        d.getModuleSpecifierValue() === '@leyyo/core' &&
        d
          .getNamedImports()
          .some((n) => n.getName() === 'variants' && n.getAliasNode() === undefined),
    );
}

/** `define` or `defineKeys` of a call `variants.x(...)`. */
function methodOf(call: CallExpression): 'define' | 'defineKeys' | undefined {
  const expression = call.getExpression();
  if (!Node.isPropertyAccessExpression(expression)) {
    return undefined;
  }
  const name = expression.getName();
  return expression.getExpression().getText() === 'variants' &&
    (name === 'define' || name === 'defineKeys')
    ? name
    : undefined;
}

/** The map of a call, by key: the FQN of each member. */
function mapOf(
  node: Node,
  fqnOf: (name: Node) => string | undefined,
): Map<string, string> | undefined {
  if (!Node.isObjectLiteralExpression(node)) {
    return undefined;
  }
  const out = new Map<string, string>();
  for (const property of node.getProperties()) {
    if (!Node.isPropertyAssignment(property) && !Node.isShorthandPropertyAssignment(property)) {
      return undefined;
    }
    const key = property.getName().replace(/^['"]|['"]$/g, '');
    const value = Node.isPropertyAssignment(property)
      ? property.getInitializer()
      : property.getNameNode();
    const fqn =
      value === undefined
        ? undefined
        : Node.isStringLiteral(value)
          ? value.getLiteralValue()
          : fqnOf(value);
    if (fqn === undefined) {
      return undefined;
    }
    out.set(key, fqn);
  }
  return out;
}

/** The values of a list literal or an enum; `undefined` for `undefined` or anything else. */
function valuesOf(node: Node): readonly VariantValue[] | undefined {
  if (Node.isArrayLiteralExpression(node)) {
    return node.getElements().flatMap((e): VariantValue[] => {
      if (Node.isStringLiteral(e)) {
        return [e.getLiteralValue()];
      }
      return Node.isNumericLiteral(e) ? [e.getLiteralValue()] : [];
    });
  }
  if (Node.isIdentifier(node)) {
    const declaration = declaredNames.of(node)[0];
    if (declaration !== undefined && Node.isEnumDeclaration(declaration)) {
      return declaration.getMembers().flatMap((m) => {
        const value = m.getValue();
        return value === undefined ? [] : [value];
      });
    }
  }
  return undefined;
}

/** Every union of a type node, outermost first. */
function unionsOf(node: TypeNode): TypeNode[] {
  switch (node.kind) {
    case 'union':
      return [node, ...node.items.flatMap(unionsOf)];
    case 'intersection':
    case 'tuple':
      return node.items.flatMap(unionsOf);
    case 'array':
      return unionsOf(node.item);
    case 'ref':
      return node.args.flatMap(unionsOf);
    case 'literal':
      return [];
  }
}

/** The members of a union that are records with fields, with their own and their parents' fields. */
function membersOf(
  union: TypeNode,
  available: ReadonlyMap<string, TypeRecord>,
): VariantMemberInfo[] {
  if (union.kind !== 'union') {
    return [];
  }
  const out: VariantMemberInfo[] = [];
  for (const item of union.items) {
    const record = item.kind === 'ref' ? available.get(item.name) : undefined;
    if (record === undefined || record.alias !== undefined) {
      continue;
    }
    out.push({ node: item, fields: fieldsOfRecord(record, available, 0) });
  }
  return out;
}

function fieldsOfRecord(
  record: TypeRecord,
  available: ReadonlyMap<string, TypeRecord>,
  depth: number,
): Map<string, VariantField> {
  const fields = new Map<string, VariantField>();
  if (depth < 16) {
    for (const parent of record.extends ?? []) {
      // A generic parent (`com.x.Box<T>`) is found by its name; its fields keep the parameters.
      const parentRecord = available.get(parent.replace(/<[\s\S]*$/, ''));
      if (parentRecord !== undefined) {
        for (const [name, field] of fieldsOfRecord(parentRecord, available, depth + 1)) {
          fields.set(name, field);
        }
      }
    }
  }
  for (const [name, field] of Object.entries(record.fields ?? {})) {
    fields.set(name, fieldOf(parseType(field.type)));
  }
  return fields;
}

/** Whether a field type may be missing, and its literal values. */
function fieldOf(node: TypeNode): VariantField {
  const items = node.kind === 'union' ? node.items : [node];
  const isOptional = items.some((i) => i.kind === 'ref' && i.name === 'undefined');
  const present = items.filter((i) => !(i.kind === 'ref' && i.name === 'undefined'));
  const literals: VariantValue[] = [];
  for (const item of present) {
    // A boolean names a member too: `{ ok: true; body: T } | { ok: false }` is told apart by `ok`.
    if (item.kind !== 'literal' || item.value === null) {
      return { isOptional, literals: undefined };
    }
    literals.push(item.value);
  }
  return { isOptional, literals: present.length === 0 ? undefined : literals };
}

function relativeOf(dir: string, file: SourceFile): string {
  return file.getFilePath().slice(dir.length + 1);
}
