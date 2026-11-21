import fs from 'node:fs';
import path from 'node:path';
import {
  Node,
  SyntaxKind,
  type ClassDeclaration,
  type ConstructorDeclaration,
  type Decorator,
  type MethodDeclaration,
  type ParameterDeclaration,
  type PropertyDeclaration,
  type SourceFile,
} from 'ts-morph';
import type { ConvertKind } from './convert-kind.ts';
import type { ConvertReason } from './convert-reason.ts';
import { convertMarkers, shortText, type ConvertFields } from './convert-record.ts';
import {
  EXCEPTIONS,
  isNestModule,
  LEYYO,
  LIFECYCLE,
  LIFECYCLE_FACES,
  MAPPED_TYPES,
  NEST,
  PARAM_PIPES,
  PARAM_SOURCES,
  PIPELINE_DECORATORS,
  PIPELINE_FACES,
  RAW_PARAMS,
  ROUTE_METHODS,
  SAME_NAMES,
  SCOPES,
  STATUS_ERRORS,
  TYPE_DECORATORS,
  VALIDATORS,
} from './nest-tables.ts';
import { TextEdits } from './text-edits.ts';

/** An item of a conversion while it is made; its line is read from the written text. */
export interface DraftItem {
  readonly id: number;
  readonly kind: ConvertKind;
  readonly reason: ConvertReason | undefined;
  /** The file of its marker, relative to the project. */
  file: string;
  readonly fields: ConvertFields;
  summary?: string;
  changes?: string[];
  /** `false` for an item of a file that holds no comment. */
  isMarked?: false;
  /** The line it is about, for an item without a marker. */
  line?: number;
}

/** The module files whose classes moved to the entry point, and the notes that go with them. */
export interface ModuleBlock {
  /** The module file, relative to the project. */
  readonly file: string;
  /** The files its classes come from (absolute), imported for their side effects. */
  readonly targets: string[];
  /** The lines (notes) written with the block in the entry point. */
  readonly notes: string[];
  /** Whether the module file is left (with the regions of what did not convert). */
  isKept: boolean;
}

/** What the converter knows of the whole project before it converts a file. */
export interface ConvertFacts {
  /** The FQN prefix of the converted classes (`velo.catalog`), when known. */
  readonly prefix: string | undefined;
  /** The DTO classes of the project: validated fields, mapped types, route inputs. */
  readonly dtos: ReadonlySet<string>;
  /** The enums of the project. */
  readonly enums: ReadonlySet<string>;
  /** The enums `@IsEnum` names; they get a `defineEnum` registration. */
  readonly usedEnums: ReadonlySet<string>;
  /** The next free id of the project. */
  readonly ids: { next(): number };
  /** The entry point (`NestFactory.create`), absolute, when there is one. */
  readonly entry: string | undefined;
  /** The files with a `@Module` class, absolute. */
  readonly moduleFiles: ReadonlySet<string>;
  /** The module files converted so far, in their order; the entry point writes them. */
  readonly moduleBlocks: ModuleBlock[];
  /** The files moved before the conversion: the new absolute path and the old relative one. */
  readonly moves: ReadonlyMap<string, { readonly from: string; readonly was?: string }>;
}

/** Where a local name of a file was imported from. */
interface Imported {
  readonly module: string;
  readonly name: string;
}

/** A place the converter leaves or flags: its kind, reason and `>` fields. */
interface Flag {
  readonly kind: ConvertKind;
  readonly reason: ConvertReason;
  readonly fields: ConvertFields;
}

/** A route parameter as the input DTO takes it. */
interface InputPart {
  /** `whole` for `@Body() dto`; else the key in the request (`id` of `@Param('id')`). */
  readonly key: string | undefined;
  readonly source: 'Path' | 'Query' | 'Body' | 'Header';
  /** The variable the method body uses. */
  readonly local: string;
  readonly type: string | undefined;
  readonly isOptional: boolean;
  readonly initializer: string | undefined;
  /** The type of `@Field` the pipe gives (`ParseIntPipe`), when there is one. */
  readonly pipeType: string | undefined;
  /** The built-in pipes it had, dropped (`ParseUUIDPipe`). */
  readonly pipes: readonly string[];
  readonly isUuid: boolean;
  /** The header name of `@Headers('x-tenant')`. */
  readonly header?: string;
}

/** What a route parameter is for the input of a route. */
type PartOf =
  | { readonly part: InputPart }
  /** Kept in the signature as it is, the method wrapped. */
  | { readonly raw: Flag }
  /** The whole parameter list kept as it is, the method wrapped. */
  | { readonly keep: Flag };

/** The header of a class as it is written again: its decorators, `extends` and `implements`. */
interface ClassHeader {
  decorators: string[];
  faces: string[];
  extendsText: string | undefined;
}

/** An identifier a TypeScript property can be written as without quotes. */
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
/** The options of `ConfigModule.forRoot` that change nothing in Leyyo. */
const PLAIN_CONFIG_OPTIONS = new Set(['isGlobal', 'cache', 'expandVariables']);

/** The words of a name in PascalCase (`findOne` → `FindOne`). */
function pascal(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** A route path as Leyyo writes it: with a leading slash (`':id'` → `'/:id'`). */
function routePath(literal: string): string {
  const trimmed = literal.replace(/^\/+|\/+$/g, '');
  return trimmed === '' ? '' : `/${trimmed}`;
}

/** The plural of a unit of the summary of a `replaced` note. */
function plural(unit: string, count: number): string {
  if (count === 1) {
    return unit;
  }
  return unit.endsWith('s') ? `${unit}es` : `${unit}s`;
}

/**
 * Converts one NestJS source file: collects its changes on the untouched text (`TextEdits`),
 * applies them, then fixes the imports. What it converts is summed up in one `replaced` note at
 * the top; what it cannot convert stays live in a `leyyo-convert#N:start` ... `end` region (so it
 * fails `tsc` once `@nestjs/*` is removed), what it converted with a doubt is wrapped the same
 * way, and every one is an item of `leyyo-convert.json`. Code inside an existing region is left
 * as it is, so a second run marks nothing twice.
 */
export class NestFile {
  /** The items this file made, with their ids. */
  readonly items: DraftItem[] = [];
  /** The Leyyo names the converted code uses, by package. */
  readonly needs = new Map<string, Set<string>>();
  /** Whether the file is left out of the project (a module file that moved to the entry point). */
  isDeleted = false;
  private readonly _sf: SourceFile;
  private readonly _rel: string;
  private readonly _facts: ConvertFacts;
  private readonly _edits: TextEdits;
  private readonly _imports = new Map<string, Imported>();
  /** NestJS names written again with the same text, now meaning the Leyyo one (`MinLength`). */
  private readonly _rebound = new Set<string>();
  /** NestJS names left in the code on purpose, in a region. */
  private readonly _kept = new Set<string>();
  /** What converted: the line of the source, what and its unit (`field`, `route`, ...). */
  private readonly _changes: { line: number; what: string; unit: string }[] = [];
  /** The ranges of the regions already in the file. */
  private readonly _regions: [number, number][] = [];
  private _isModuleFile = false;

  constructor(sf: SourceFile, rel: string, facts: ConvertFacts) {
    this._sf = sf;
    this._rel = rel;
    this._facts = facts;
    this._edits = new TextEdits(sf.getFullText());
    for (const decl of sf.getImportDeclarations()) {
      const module = decl.getModuleSpecifierValue();
      for (const named of decl.getNamedImports()) {
        const local = named.getAliasNode()?.getText() ?? named.getName();
        this._imports.set(local, { module, name: named.getName() });
      }
    }
    this._findRegions();
  }

  /** Whether the file imports anything of NestJS or its validation libraries. */
  get isNest(): boolean {
    return this._sf.getImportDeclarations().some((d) => isNestModule(d.getModuleSpecifierValue()));
  }

  /** Whether the file declares an enum that `@IsEnum` names and that has no registration yet. */
  get hasEnumToRegister(): boolean {
    const text = this._sf.getFullText();
    return this._sf
      .getEnums()
      .some(
        (e) =>
          this._facts.usedEnums.has(e.getName()) && !text.includes(`defineEnum(${e.getName()}`),
      );
  }

  /** Converts the file; the new text, or `undefined` when nothing changed. */
  run(): string | undefined {
    if (this._sf.getFullText().includes('NestFactory')) {
      return this._entry();
    }
    const isNest = this.isNest;
    if (isNest) {
      for (const cls of this._sf.getClasses()) {
        if (!this._inRegion(cls.getStart())) {
          this._class(cls);
        }
      }
      this._exceptions();
      this._statements();
    }
    this._enums();
    if (this.isDeleted) {
      return undefined;
    }
    if (this._edits.isEmpty && !isNest && !this._facts.moves.has(this._sf.getFilePath())) {
      return undefined;
    }
    return this._finish(this._edits.apply());
  }

  // ----- items and regions -----

  /** A new item of this file (or of `file`). */
  private _item(
    kind: ConvertKind,
    reason: ConvertReason | undefined,
    fields: ConvertFields,
    file = this._rel,
  ): DraftItem {
    const item: DraftItem = { id: this._facts.ids.next(), kind, reason, file, fields };
    this.items.push(item);
    return item;
  }

  /** Wraps the lines of `[start, end)` of the source in a region; the code there stays as it is. */
  private _wrap(start: number, end: number, flag: Flag): void {
    const item = this._item(flag.kind, flag.reason, flag.fields);
    this._edits.wrap(
      start,
      end,
      convertMarkers.start(item.id, item.kind, item.reason, item.fields),
      convertMarkers.end(item.id),
    );
  }

  /** `body` (lines without indentation) in a region. */
  private _region(flag: Flag, body: readonly string[]): string[] {
    const item = this._item(flag.kind, flag.reason, flag.fields);
    return [
      ...convertMarkers.start(item.id, item.kind, item.reason, item.fields),
      ...body,
      convertMarkers.end(item.id),
    ];
  }

  /** A one-line note, as a line without indentation. */
  private _noteLine(flag: Flag, file = this._rel): string {
    const item = this._item(flag.kind, flag.reason, flag.fields, file);
    return convertMarkers.note(item.id, item.kind, item.reason, item.fields);
  }

  /** A one-line note above the line of `pos`. */
  private _note(pos: number, flag: Flag): void {
    this._edits.above(pos, [this._noteLine(flag)]);
  }

  /** The regions of the source, from its markers. */
  private _findRegions(): void {
    const text = this._sf.getFullText();
    if (!text.includes('leyyo-convert#')) {
      return;
    }
    const offsets = [0];
    for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) {
      offsets.push(at + 1);
    }
    const open = new Map<number, number>();
    for (const m of convertMarkers.parse(text, this._rel)) {
      const at = offsets[m.line - 1] ?? 0;
      if (m.role === 'start') {
        open.set(m.id, at);
      } else if (m.role === 'end') {
        const start = open.get(m.id);
        if (start !== undefined) {
          this._regions.push([start, offsets[m.line] ?? text.length]);
        }
      }
    }
  }

  private _inRegion(pos: number): boolean {
    return this._regions.some(([start, end]) => start <= pos && pos < end);
  }

  // ----- classes -----

  private _class(cls: ClassDeclaration): void {
    const decorators = cls.getDecorators();
    const nestNames = decorators.map((d) => this._nest(d.getName())?.name);
    const faces = cls.getImplements().map((i) => this._nest(i.getExpression().getText())?.name);
    const name = cls.getName() ?? 'default';
    if (nestNames.includes('Module')) {
      // A module left by an earlier run holds only its regions.
      if (!this._regions.some(([start]) => cls.getStart() <= start && start < cls.getEnd())) {
        this._module(cls);
      }
      return;
    }
    const face = faces.find((f) => f !== undefined && f in PIPELINE_FACES);
    if (face !== undefined || nestNames.includes('Catch')) {
      const fix = PIPELINE_FACES[face ?? 'ExceptionFilter'];
      const reason =
        fix?.reason === 'guard' && cls.getText().includes('ExecutionContext')
          ? 'guard-context'
          : (fix?.reason ?? 'unknown-decorator');
      this._wrap(cls.getStart(), cls.getEnd(), {
        kind: 'manual',
        reason,
        fields: {
          problem: `${name} is a ${face ?? 'Catch'} of NestJS${reason === 'guard-context' ? '; it reads the ExecutionContext' : ''}`,
          fix: fix?.fix ?? '',
        },
      });
      this._keepNode(cls);
      return;
    }
    const foreign = this._foreignKind(cls);
    if (foreign !== undefined) {
      this._wrap(cls.getStart(), cls.getEnd(), foreign);
      this._keepNode(cls);
      return;
    }
    const base = cls.getExtends()?.getExpression().getText();
    const baseNest = base === undefined ? undefined : this._nest(base);
    if (
      baseNest !== undefined &&
      (baseNest.name in EXCEPTIONS || baseNest.name === 'HttpException')
    ) {
      this._errorClass(cls, baseNest.name);
      return;
    }
    if (nestNames.includes('Controller')) {
      this._controller(cls);
    } else if (nestNames.includes('Injectable')) {
      this._injectable(cls);
    } else if (this._facts.dtos.has(name)) {
      this._dto(cls);
    }
  }

  /** What a class of another NestJS area is, and where it goes; `undefined` for none. */
  private _foreignKind(cls: ClassDeclaration): Flag | undefined {
    const name = cls.getName() ?? 'default';
    for (const d of cls.getDecorators()) {
      const imported = this._imports.get(d.getName());
      if (imported?.module === NEST.graphql) {
        return {
          kind: 'manual',
          reason: 'graphql',
          fields: {
            problem: `${name} is a GraphQL resolver or type of @nestjs/graphql`,
            fix: 'the decorators of leyyo/graphql-mono; leyyo/cli-mono todo [23] converts them',
          },
        };
      }
      if (imported?.module === 'typeorm' || imported?.module === NEST.mongoose) {
        return {
          kind: 'manual',
          reason: 'data-layer',
          fields: {
            problem: `${name} is an entity of ${imported.module}; the data layer is not converted`,
            fix: 'move it to a leyyo data area (sql-mono, document-mono)',
          },
        };
      }
    }
    return undefined;
  }

  /** Keeps the NestJS names of a node that stays as it is, so their imports stay too. */
  private _keepNode(node: Node): void {
    const ids = Node.isIdentifier(node) ? [node] : node.getDescendantsOfKind(SyntaxKind.Identifier);
    for (const id of ids) {
      if (this._nest(id.getText()) !== undefined) {
        this._kept.add(id.getText());
      }
    }
  }

  /**
   * A module: its controllers and providers are imported for their side effects by the entry
   * point (a `moved` note there), `ConfigModule.forRoot()` goes (`redundant`), what does not
   * convert stays in the module, each entry in its region. The module file is deleted when
   * nothing stays.
   */
  private _module(cls: ClassDeclaration): void {
    this._isModuleFile = true;
    const name = cls.getName() ?? 'default';
    const entry = this._facts.entry;
    const where = entry === undefined ? this._rel : this._relOf(entry);
    const block: ModuleBlock = { file: this._rel, targets: [], notes: [], isKept: false };
    const left = new Map<string, string[]>();
    const meta = cls
      .getDecorators()
      .find((d) => this._nest(d.getName())?.name === 'Module')
      ?.getArguments()[0];
    const leave = (key: string, text: string, flag: Flag): void => {
      const list = left.get(key) ?? [];
      list.push(...this._region(flag, [`${text},`]));
      left.set(key, list);
    };
    if (meta !== undefined && Node.isObjectLiteralExpression(meta)) {
      for (const prop of meta.getProperties()) {
        if (!Node.isPropertyAssignment(prop)) {
          continue;
        }
        const key = prop.getName();
        const list = prop.getInitializer();
        if (key === 'exports' || list === undefined) {
          continue;
        }
        const items = Node.isArrayLiteralExpression(list) ? list.getElements() : [list];
        for (const item of items) {
          const text = item.getText();
          if (Node.isIdentifier(item)) {
            const target = this._targetOf(item.getText());
            if (target === 'local') {
              leave(key, text, {
                kind: 'unknown',
                reason: 'unknown-provider',
                fields: { problem: `${text} is declared in the module file itself` },
              });
            } else if (target?.startsWith('/') === true) {
              if (!this._facts.moduleFiles.has(`${target}.ts`)) {
                block.targets.push(target);
              }
            } else {
              const isNest = target !== undefined && isNestModule(target);
              this._keepNode(item);
              leave(key, text, {
                kind: isNest ? 'manual' : 'unknown',
                reason: isNest ? 'nest-module' : 'unknown-module',
                fields: isNest
                  ? {
                      problem: `${text} of ${target} is a module of NestJS`,
                      fix: 'the leyyo area that does the same (a provider of its area, a loader, container.provide)',
                    }
                  : {
                      problem: `${text} of ${target ?? 'an unknown place'} is a module the converter does not know`,
                    },
              });
            }
            continue;
          }
          if (Node.isCallExpression(item)) {
            const callee = item.getExpression().getText();
            const owner = callee.split('.')[0] ?? callee;
            const imported = this._imports.get(owner);
            if (imported?.module === NEST.config && callee.endsWith('.forRoot')) {
              const [options] = item.getArguments();
              const plain =
                options === undefined ||
                (Node.isObjectLiteralExpression(options) &&
                  options
                    .getProperties()
                    .every(
                      (p) => Node.isPropertyAssignment(p) && PLAIN_CONFIG_OPTIONS.has(p.getName()),
                    ));
              if (plain) {
                block.notes.push(
                  this._noteLine(
                    {
                      kind: 'redundant',
                      reason: 'config-module',
                      fields: {
                        was: text,
                        why: 'Leyyo reads .env and the environment; each key is a field of a @Config DTO in src/config/',
                      },
                    },
                    where,
                  ),
                );
                continue;
              }
              this._keepNode(item);
              leave(key, text, {
                kind: 'manual',
                reason: 'dynamic-module',
                fields: {
                  problem: `${shortText(text)} configures @nestjs/config`,
                  fix: 'its options become @Config sections in src/config/ (leyyo g config <Name>), read with config.get(<Name>)',
                },
              });
              continue;
            }
            const isNest = imported !== undefined && isNestModule(imported.module);
            this._keepNode(item);
            leave(key, text, {
              kind: isNest ? 'manual' : 'unknown',
              reason: isNest ? 'dynamic-module' : 'unknown-module',
              fields: isNest
                ? {
                    problem: `${shortText(text)} is a dynamic module of NestJS`,
                    fix: 'the provider or the config of its leyyo area (a loader, container.provide); its options become @Config sections in src/config/',
                  }
                : { problem: `${shortText(text)} is a dynamic module the converter does not know` },
            });
            continue;
          }
          if (Node.isObjectLiteralExpression(item)) {
            const provide = item.getProperty('provide');
            const token =
              provide !== undefined && Node.isPropertyAssignment(provide)
                ? (provide.getInitializer()?.getText() ?? '')
                : '';
            leave(key, text, {
              kind: 'manual',
              reason: 'custom-provider',
              fields: {
                problem: `a custom provider of ${token}`,
                fix: `container.provide(KEY, ...) of @leyyo/core at the start of the application, with a typed key: const KEY = token<T>('${this._fqn(token.replace(/^['"]|['"]$/g, ''))}')`,
              },
            });
            continue;
          }
          leave(key, text, {
            kind: 'unknown',
            reason: 'unknown-provider',
            fields: { problem: `${shortText(text)} in ${key} of @Module` },
          });
        }
      }
    }
    const start = cls.getStart(true);
    const indent = this._edits.indentOf(start);
    const out: string[] = [];
    if (entry === undefined) {
      // No entry point to move them to: the module file imports them itself (`_finish`).
      out.push(...block.notes);
      block.targets.length = 0;
      block.notes.length = 0;
    }
    if (left.size > 0) {
      block.isKept = true;
      out.push('@Module({');
      for (const [key, lines] of left) {
        out.push(`  ${key}: [`, ...lines.map((l) => `    ${l}`), '  ],');
      }
      out.push('})', `export class ${name} {}`);
    }
    this._edits.replace(start, cls.getEnd(), out.join(`\n${indent}`));
    if (entry !== undefined) {
      const fields = { from: this._rel, was: `@Module ${name}` };
      if (block.targets.length > 0) {
        block.notes.unshift(
          this._noteLine({ kind: 'moved', reason: 'module-file', fields }, where),
        );
      } else if (!block.isKept) {
        block.notes.unshift(
          this._noteLine(
            {
              kind: 'redundant',
              reason: 'empty-module',
              fields: {
                ...fields,
                why: 'Leyyo has no modules; its classes join the container on import',
              },
            },
            where,
          ),
        );
      }
      this._facts.moduleBlocks.push(block);
      this.isDeleted = !block.isKept;
    } else {
      this._done(
        start,
        `module ${name} removed: its classes are imported for their side effects`,
        'class',
      );
    }
  }

  /** The absolute file a name of the module file comes from, a package name, or `local`. */
  private _targetOf(name: string): string | undefined {
    const decl = this._sf
      .getImportDeclarations()
      .find((d) =>
        d.getNamedImports().some((n) => (n.getAliasNode()?.getText() ?? n.getName()) === name),
      );
    if (decl === undefined) {
      return this._sf.getClass(name) === undefined ? undefined : 'local';
    }
    const spec = decl.getModuleSpecifierValue();
    if (!spec.startsWith('.')) {
      return spec;
    }
    return path.resolve(path.dirname(this._sf.getFilePath()), spec).replace(/\.[cm]?[jt]s$/, '');
  }

  private _errorClass(cls: ClassDeclaration, base: string): void {
    const name = cls.getName() ?? 'default';
    const mapped = EXCEPTIONS[base];
    if (mapped === undefined) {
      this._wrap(cls.getStart(), cls.getEnd(), {
        kind: 'manual',
        reason: 'http-exception',
        fields: {
          problem: `${name} extends HttpException, whose status is a value`,
          fix: 'extend the error class of its status (NotFoundError, ConflictError, ...) of @leyyo/core with @ErrorDef',
        },
      });
      this._keepNode(cls);
      return;
    }
    const header = this._header(cls);
    header.extendsText = mapped;
    this._need(LEYYO.core, mapped, 'ErrorDef');
    header.decorators.unshift(`@ErrorDef({ fqn: '${this._fqn(name)}' })`);
    this._writeHeader(cls, header);
    this._done(cls.getStart(), `error ${name}: extends ${mapped} with @ErrorDef`, 'error');
  }

  private _injectable(cls: ClassDeclaration): void {
    const header = this._header(cls);
    this._classDecorators(cls, header);
    this._dropLifecycleFaces(header);
    this._writeHeader(cls, header);
    this._done(cls.getStart(), `injectable ${cls.getName() ?? 'default'}`, 'class');
    this._members(cls, false);
  }

  private _controller(cls: ClassDeclaration): void {
    const name = cls.getName() ?? 'default';
    const header = this._header(cls);
    if (!cls.getDecorators().some((d) => d.getName() === 'Fqn')) {
      header.decorators.unshift(`@Fqn('${this._fqn(name)}')`);
      this._need(LEYYO.core, 'Fqn');
    }
    this._classDecorators(cls, header);
    this._dropLifecycleFaces(header);
    this._writeHeader(cls, header);
    this._members(cls, true);
  }

  private _dto(cls: ClassDeclaration): void {
    const name = cls.getName() ?? 'default';
    const header = this._header(cls);
    if (!cls.getDecorators().some((d) => d.getName() === 'Fqn')) {
      header.decorators.unshift(`@Fqn('${this._fqn(name)}')`);
      this._need(LEYYO.core, 'Fqn');
    }
    this._classDecorators(cls, header);
    const base = cls.getExtends()?.getExpression();
    if (base !== undefined && Node.isCallExpression(base)) {
      const callee = this._nest(base.getExpression().getText());
      if (callee !== undefined && MAPPED_TYPES.has(callee.name)) {
        this._rebind(LEYYO.core, callee.name);
      }
    }
    this._writeHeader(cls, header);
    this._done(cls.getStart(), `DTO ${name}`, 'class');
    for (const prop of cls.getProperties()) {
      this._field(prop);
    }
  }

  // ----- class headers -----

  private _header(cls: ClassDeclaration): ClassHeader {
    return {
      decorators: [],
      faces: cls.getImplements().map((i) => i.getText()),
      extendsText: cls.getExtends()?.getText(),
    };
  }

  /** Converts the decorators of a controller or an injectable class, in their order. */
  private _classDecorators(cls: ClassDeclaration, header: ClassHeader): void {
    for (const d of cls.getDecorators()) {
      const nest = this._nest(d.getName());
      if (nest === undefined) {
        header.decorators.push(d.getText());
        continue;
      }
      const args = d.getArguments();
      switch (nest.name) {
        case 'Controller':
          header.decorators.push(...this._controllerDecorator(d));
          break;
        case 'Injectable':
          header.decorators.push(...this._injectableDecorator(d));
          break;
        case 'ApiTags':
          for (const a of args) {
            header.decorators.push(`@Tag(${a.getText()})`);
          }
          this._need(LEYYO.doc, 'Tag');
          this._done(d.getStart(), `${d.getText()} → @Tag`, 'decorator');
          break;
        default:
          this._keepNode(d);
          header.decorators.push(...this._region(this._decoratorFlag(d), [d.getText()]));
      }
    }
  }

  private _controllerDecorator(d: Decorator): string[] {
    this._need(LEYYO.server, 'Controller');
    const [arg] = d.getArguments();
    if (arg === undefined) {
      return ['@Controller()'];
    }
    if (Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg)) {
      const route = routePath(arg.getLiteralText());
      const text = route === '' ? '@Controller()' : `@Controller({ path: '${route}' })`;
      this._done(d.getStart(), `controller ${d.getText()} → ${text}`, 'decorator');
      return [text];
    }
    if (Node.isObjectLiteralExpression(arg)) {
      const others = arg
        .getProperties()
        .filter((p) => !(Node.isPropertyAssignment(p) && p.getName() === 'path'));
      if (others.length > 0) {
        const isHost = others.some((p) => Node.isPropertyAssignment(p) && p.getName() === 'host');
        return this._region(
          isHost
            ? {
                kind: 'unsupported',
                reason: 'host-routing',
                fields: {
                  problem: `${shortText(d.getText())}: routes by host`,
                  workaround:
                    'one application per host behind the gateway, or a check that refuses other hosts',
                },
              }
            : {
                kind: 'manual',
                reason: 'controller-options',
                fields: {
                  problem: `${shortText(d.getText())}: only path converts`,
                  fix: "@Controller({ path: '/...' }) of @leyyo/server; the version goes to @Version of the routes",
                },
              },
          [d.getText()],
        );
      }
      const pathProp = arg.getProperty('path');
      if (pathProp !== undefined && Node.isPropertyAssignment(pathProp)) {
        const value = pathProp.getInitializer();
        if (value !== undefined && Node.isStringLiteral(value)) {
          this._done(d.getStart(), `controller ${shortText(d.getText())}`, 'decorator');
          return [`@Controller({ path: '${routePath(value.getLiteralText())}' })`];
        }
      }
    }
    return this._region(
      {
        kind: 'review',
        reason: 'route-path',
        fields: {
          why: "the path is no literal; Leyyo takes { path: '/...' } with a leading slash",
          was: d.getText(),
        },
      },
      [`@Controller({ path: ${arg.getText()} })`],
    );
  }

  private _injectableDecorator(d: Decorator): string[] {
    this._need(LEYYO.core, 'Injectable');
    const [arg] = d.getArguments();
    if (arg === undefined) {
      return ['@Injectable()'];
    }
    const scope = Node.isObjectLiteralExpression(arg) ? arg.getProperty('scope') : undefined;
    if (
      scope !== undefined &&
      Node.isPropertyAssignment(scope) &&
      Node.isObjectLiteralExpression(arg) &&
      arg.getProperties().length === 1
    ) {
      const value = scope.getInitializer()?.getText().split('.').at(-1) ?? '';
      if (value in SCOPES) {
        const mapped = SCOPES[value];
        this._done(d.getStart(), `scope ${value} → ${mapped ?? 'singleton'}`, 'decorator');
        return [mapped === undefined ? '@Injectable()' : `@Injectable({ scope: '${mapped}' })`];
      }
    }
    return this._region(
      {
        kind: 'manual',
        reason: 'injectable-options',
        fields: {
          problem: `${shortText(d.getText())}: options of @Injectable the converter does not know`,
          fix: "@Injectable({ scope: 'call' | 'transient' }) of @leyyo/core; the rest by hand",
        },
      },
      [d.getText()],
    );
  }

  private _dropLifecycleFaces(header: ClassHeader): void {
    header.faces = header.faces.filter((f) => {
      const nest = this._nest(f);
      return nest === undefined || !LIFECYCLE_FACES.has(nest.name);
    });
  }

  /** Writes the header of a class (decorators, `extends`, `implements`) up to its `{`. */
  private _writeHeader(cls: ClassDeclaration, header: ClassHeader): void {
    const indent = this._edits.indentOf(cls.getStart());
    const modifiers = cls
      .getModifiers()
      .filter((m) => !Node.isDecorator(m))
      .map((m) => m.getText());
    const typeParams = cls.getTypeParameters().map((t) => t.getText());
    const name = cls.getName();
    const parts = [
      ...modifiers,
      'class',
      `${name ?? ''}${typeParams.length > 0 ? `<${typeParams.join(', ')}>` : ''}`,
      ...(header.extendsText === undefined ? [] : ['extends', header.extendsText]),
      ...(header.faces.length === 0 ? [] : ['implements', header.faces.join(', ')]),
    ].filter((p) => p !== '');
    const brace = cls.getFirstChildByKindOrThrow(SyntaxKind.OpenBraceToken).getStart();
    const text = [...header.decorators, `${parts.join(' ')} {`].join(`\n${indent}`);
    this._edits.replace(cls.getStart(), brace + 1, text);
  }

  // ----- members of controllers and injectables -----

  private _members(cls: ClassDeclaration, isController: boolean): void {
    const ctor = cls.getConstructors()[0];
    if (ctor !== undefined && !this._inRegion(ctor.getStart())) {
      this._constructor(cls, ctor);
    }
    for (const prop of cls.getProperties()) {
      const init = prop.getInitializer();
      if (
        !this._inRegion(prop.getStart()) &&
        init !== undefined &&
        Node.isNewExpression(init) &&
        this._nest(init.getExpression().getText())?.name === 'Logger'
      ) {
        this._wrap(prop.getStart(), prop.getEnd(), {
          kind: 'manual',
          reason: 'nest-logger',
          fields: {
            problem: 'the Logger of NestJS',
            fix: `logger.named('${this._fqn(cls.getName() ?? '')}') of @leyyo/core (log → info, verbose → debug)`,
          },
        });
        this._kept.add(init.getExpression().getText());
      }
    }
    for (const method of cls.getMethods()) {
      if (!this._inRegion(method.getStart())) {
        this._method(cls, method, isController);
      }
    }
  }

  private _constructor(cls: ClassDeclaration, ctor: ConstructorDeclaration): void {
    const params = ctor.getParameters();
    if (params.length === 0) {
      return;
    }
    const body = ctor.getBody();
    if (body === undefined || !Node.isBlock(body)) {
      return;
    }
    const indent = this._edits.indentOf(ctor.getStart());
    const fields: string[] = [];
    const flags: Flag[] = [];
    const renames = new Map<string, ParameterDeclaration>();
    for (const p of params) {
      const field = this._injected(p);
      if (typeof field === 'string') {
        fields.push(field);
      } else {
        flags.push(field);
      }
      if (!p.isParameterProperty()) {
        renames.set(p.getName(), p);
      }
    }
    const superCall = body.getStatements().find((s) => s.getText().startsWith('super('));
    if (
      flags.length === 0 &&
      superCall !== undefined &&
      [...renames.keys()].some((n) => superCall.getText().includes(n))
    ) {
      flags.push({
        kind: 'manual',
        reason: 'super-injection',
        fields: {
          problem: 'super(...) takes an injected value',
          fix: 'the base class reads it as an @Inject accessor instead',
        },
      });
    }
    if (flags.length > 0) {
      // The constructor stays as it is, in a region per place.
      for (const p of params) {
        this._keepNode(p);
      }
      for (const flag of flags) {
        this._wrap(ctor.getStart(), ctor.getEnd(), flag);
      }
      return;
    }
    const statements = body.getStatements();
    let bodyText = '';
    if (statements.length > 0) {
      const inner = this._withThis(body.getStart() + 1, body.getEnd() - 1, renames);
      bodyText = `\n\n${indent}constructor() {${inner}}`;
    }
    this._edits.replace(ctor.getStart(), ctor.getEnd(), `${fields.join(`\n${indent}`)}${bodyText}`);
    this._done(
      ctor.getStart(),
      `constructor injection of ${cls.getName() ?? 'default'} → ${String(fields.length)} @Inject accessor(s)`,
      'injection',
    );
  }

  /** The text of `[start, end)` with every use of a renamed parameter read from `this`. */
  private _withThis(
    start: number,
    end: number,
    renames: ReadonlyMap<string, ParameterDeclaration>,
  ): string {
    const edits: { start: number; end: number; text: string }[] = [];
    if (renames.size > 0) {
      for (const id of this._sf.getDescendantsOfKind(SyntaxKind.Identifier)) {
        const at = id.getStart();
        const name = id.getText();
        if (at < start || id.getEnd() > end || !renames.has(name)) {
          continue;
        }
        const parent = id.getParent();
        if (Node.isPropertyAccessExpression(parent) && parent.getNameNode() === id) {
          continue;
        }
        if (Node.isShorthandPropertyAssignment(parent)) {
          edits.push({ start: at, end: id.getEnd(), text: `${name}: this.${name}` });
        } else {
          edits.push({ start: at, end: id.getEnd(), text: `this.${name}` });
        }
      }
    }
    let text = this._edits.text.slice(start, end);
    for (const e of edits.sort((a, b) => b.start - a.start)) {
      text = text.slice(0, e.start - start) + e.text + text.slice(e.end - start);
    }
    return text;
  }

  /** The `@Inject` accessor of a constructor parameter, or why it stays. */
  private _injected(p: ParameterDeclaration): string | Flag {
    const name = p.getName();
    const type = p.getTypeNode()?.getText();
    let key = type !== undefined && IDENTIFIER.test(type) ? type : undefined;
    for (const d of p.getDecorators()) {
      const nest = this._imports.get(d.getName());
      if (nest === undefined) {
        continue;
      }
      const [arg] = d.getArguments();
      if (nest.name === 'Inject' && arg !== undefined) {
        if (
          Node.isStringLiteral(arg) ||
          (Node.isIdentifier(arg) && !/^[A-Z][a-z]/.test(arg.getText()))
        ) {
          return {
            kind: 'manual',
            reason: 'string-token',
            fields: {
              problem: `@Inject(${arg.getText()}) ${name}: a string or symbol key`,
              fix: `a typed key: const KEY = token<${type ?? 'T'}>('${this._fqn(name)}'), provided with container.provide(KEY, ...), injected with @Inject(KEY) accessor`,
            },
          };
        }
        if (Node.isCallExpression(arg) && arg.getExpression().getText() === 'forwardRef') {
          const fn = arg.getArguments()[0]?.getText() ?? '';
          key = `lazyRef(${fn})`;
          this._need(LEYYO.core, 'lazyRef');
        } else {
          key = arg.getText();
        }
      } else if (nest.name === 'Optional') {
        return {
          kind: 'manual',
          reason: 'optional-dependency',
          fields: {
            problem: `@Optional() ${name}: an optional dependency`,
            fix: 'read it with container.find(...) of @leyyo/core where it is used',
          },
        };
      } else if (nest.module === NEST.typeorm || nest.module === NEST.mongoose) {
        return {
          kind: 'manual',
          reason: 'data-layer',
          fields: {
            problem: `${shortText(d.getText())} ${name}: the data layer is not converted`,
            fix: 'a repository of a leyyo data area (sql-mono, document-mono)',
          },
        };
      }
    }
    if (type !== undefined && this._imports.get(type)?.module === NEST.config) {
      return {
        kind: 'manual',
        reason: 'config-service',
        fields: {
          problem: `${name}: ${type} of @nestjs/config`,
          fix: 'a @Config DTO in src/config/ (leyyo g config <Name>), read with config.get(<Name>)',
        },
      };
    }
    if (key === undefined) {
      return {
        kind: 'manual',
        reason: 'untyped-injection',
        fields: {
          problem: `${name}: no class to inject by`,
          fix: 'give @Inject a class or a typed key token<T>(fqn)',
        },
      };
    }
    const scope = p.getScope() ?? 'private';
    this._need(LEYYO.core, 'Inject');
    return `@Inject(${key}) ${scope} accessor ${name}!: ${type ?? 'unknown'};`;
  }

  private _method(cls: ClassDeclaration, method: MethodDeclaration, isController: boolean): void {
    const body = method.getBody();
    const name = method.getName();
    const decorators = method.getDecorators();
    const route = decorators.find((d) => {
      const nest = this._nest(d.getName());
      return (
        nest !== undefined &&
        (ROUTE_METHODS.has(nest.name) || ['All', 'Options', 'Head', 'Search'].includes(nest.name))
      );
    });
    const hook = LIFECYCLE[name];
    if (body === undefined || (route === undefined && hook === undefined)) {
      for (const d of decorators) {
        if (this._nest(d.getName()) !== undefined) {
          this._keepNode(d);
          this._wrap(d.getStart(), d.getEnd(), this._decoratorFlag(d));
        }
      }
      return;
    }
    const out: string[] = [];
    const wraps: Flag[] = [];
    if (hook !== undefined) {
      out.push(`@${hook.hook}()`);
      this._need(LEYYO.core, hook.hook);
      this._done(method.getStart(), `${name} → @${hook.hook}()`, 'hook');
    }
    for (const d of decorators) {
      out.push(...this._methodDecorator(d));
    }
    let params = method.getParameters().map((p) => p.getText());
    let prologue: string | undefined;
    if (route !== undefined && isController) {
      const input = this._input(cls, method);
      if ('keep' in input) {
        wraps.push(input.keep);
      } else {
        params = input.params;
        prologue = input.prologue;
        out.push(...input.notes, ...input.decorators);
        wraps.push(...input.raws);
      }
      const output = this._output(method);
      if (output !== undefined) {
        out.push(`@Output(${output})`);
        this._need(LEYYO.core, 'Output');
      }
      const returns = method.getReturnTypeNode()?.getText();
      const hasStatus = decorators.some((d) => this._nest(d.getName())?.name === 'HttpCode');
      if ((returns === 'void' || returns === 'Promise<void>') && !hasStatus) {
        const status = this._nest(route.getName())?.name === 'Post' ? '201' : '200';
        this._note(method.getStart(), {
          kind: 'contract',
          reason: 'empty-status',
          fields: {
            clients: `${name} answers nothing: Leyyo answers 204 No Content, NestJS answered ${status}; add @Status(${status}) to keep it`,
          },
        });
      }
    }
    this._writeMethodHead(method, out, params, prologue);
    for (const flag of wraps) {
      this._wrap(method.getStart(), method.getEnd(), flag);
    }
  }

  /** The Leyyo decorators (and regions) of a method decorator of NestJS. */
  private _methodDecorator(d: Decorator): string[] {
    const nest = this._nest(d.getName());
    if (nest === undefined) {
      return [d.getText()];
    }
    const args = d.getArguments();
    const [arg] = args;
    if (ROUTE_METHODS.has(nest.name)) {
      this._need(LEYYO.http, nest.name);
      if (arg === undefined) {
        this._done(d.getStart(), `route ${d.getText()}`, 'route');
        return [`@${nest.name}()`];
      }
      if (Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg)) {
        const route = routePath(arg.getLiteralText());
        this._done(d.getStart(), `route ${d.getText()}`, 'route');
        return [route === '' ? `@${nest.name}()` : `@${nest.name}('${route}')`];
      }
      if (Node.isArrayLiteralExpression(arg)) {
        return this._region(
          {
            kind: 'manual',
            reason: 'several-paths',
            fields: {
              problem: `${shortText(d.getText())}: one route with several paths`,
              fix: 'one method per path, or one path with a parameter',
            },
          },
          [d.getText()],
        );
      }
      return this._region(
        {
          kind: 'review',
          reason: 'route-path',
          fields: { why: "the path is no literal; Leyyo paths start with '/'", was: d.getText() },
        },
        [d.getText()],
      );
    }
    switch (nest.name) {
      case 'HttpCode':
        this._need(LEYYO.http, 'Status');
        this._done(d.getStart(), `${d.getText()} → @Status`, 'decorator');
        return [`@Status(${arg?.getText() ?? ''})`];
      case 'Version': {
        this._need(LEYYO.http, 'Version');
        const text = arg?.getText() ?? '';
        const version = /^['"](\d+)['"]$/.exec(text)?.[1] ?? text;
        this._done(d.getStart(), `${d.getText()} → @Version`, 'decorator');
        return [`@Version(${version})`];
      }
      case 'ApiOperation': {
        const summary =
          arg !== undefined && Node.isObjectLiteralExpression(arg)
            ? arg.getProperty('summary')
            : undefined;
        if (summary !== undefined && Node.isPropertyAssignment(summary)) {
          this._need(LEYYO.doc, 'Summary');
          this._done(d.getStart(), `${shortText(d.getText())} → @Summary`, 'decorator');
          return [`@Summary(${summary.getInitializer()?.getText() ?? "''"})`];
        }
        this._done(d.getStart(), `${shortText(d.getText())} dropped`, 'decorator');
        return [];
      }
      case 'ApiTags':
        this._need(LEYYO.doc, 'Tag');
        this._done(d.getStart(), `${d.getText()} → @Tag`, 'decorator');
        return args.map((a) => `@Tag(${a.getText()})`);
      default:
        if (nest.module === NEST.swagger && /^Api\w*Response$/.test(nest.name)) {
          this._done(
            d.getStart(),
            `${shortText(d.getText())} dropped: the answers come from @Output and @Throws`,
            'decorator',
          );
          return [];
        }
        this._keepNode(d);
        return this._region(this._decoratorFlag(d), [d.getText()]);
    }
  }

  /** The item of a decorator of NestJS the converter leaves where it is. */
  private _decoratorFlag(d: Decorator): Flag {
    const nest = this._nest(d.getName());
    const text = shortText(d.getText());
    const fix = PIPELINE_DECORATORS[nest?.name ?? ''];
    if (fix !== undefined) {
      return { kind: 'manual', reason: fix.reason, fields: { problem: text, fix: fix.fix } };
    }
    if (nest?.module === NEST.swagger) {
      return {
        kind: 'manual',
        reason: 'swagger',
        fields: {
          problem: `${text} of @nestjs/swagger`,
          fix: 'the API document comes from the routes (@leyyo/doc, leyyo openapi); add what it misses with @Summary, @Tag and the JSDoc',
        },
      };
    }
    return {
      kind: 'unknown',
      reason: 'unknown-decorator',
      fields: { problem: `${text} of ${nest?.module ?? 'an unknown package'}` },
    };
  }

  /**
   * The input of a route: its `@Input` decorator, the new parameter list, the statement that
   * gives the method body its old variables and the notes of dropped pipes. A generated input
   * DTO is written before the controller. `keep` when the parameters stay as they are.
   */
  private _input(
    cls: ClassDeclaration,
    method: MethodDeclaration,
  ):
    | {
        decorators: string[];
        params: string[];
        prologue: string | undefined;
        notes: string[];
        raws: Flag[];
      }
    | { keep: Flag } {
    const parts: InputPart[] = [];
    const wholes: InputPart[] = [];
    const raws: Flag[] = [];
    const rawParams: string[] = [];
    for (const p of method.getParameters()) {
      const of = this._inputPart(p);
      if ('keep' in of) {
        for (const q of method.getParameters()) {
          this._keepNode(q);
        }
        return { keep: of.keep };
      }
      if ('raw' in of) {
        raws.push(of.raw);
        rawParams.push(p.getText());
        this._keepNode(p);
        continue;
      }
      (of.part.key === undefined ? wholes : parts).push(of.part);
    }
    if (wholes.length > 1) {
      for (const q of method.getParameters()) {
        this._keepNode(q);
      }
      return {
        keep: {
          kind: 'manual',
          reason: 'several-inputs',
          fields: {
            problem: `${method.getName()} takes ${wholes.map((w) => w.type ?? w.local).join(' and ')} whole`,
            fix: 'one input DTO per route: merge them into one class (extends one, the fields of the other)',
          },
        },
      };
    }
    const notes = [...parts, ...wholes].flatMap((p) =>
      p.pipes.map((pipe) =>
        this._noteLine({
          kind: 'redundant',
          reason: 'param-pipe',
          fields: {
            was: `${pipe} on ${p.local}`,
            why:
              pipe === 'ParseUUIDPipe'
                ? 'the field is checked with @IsUuid()'
                : `@Field('${p.pipeType ?? ''}') casts and checks it`,
          },
        }),
      ),
    );
    const whole = wholes[0];
    if (parts.length === 0) {
      if (whole === undefined) {
        return { decorators: [], params: rawParams, prologue: undefined, notes, raws };
      }
      this._need(LEYYO.core, 'Input');
      this._done(
        method.getStart(),
        `route ${method.getName()}: @Input(${whole.type ?? ''})`,
        'route',
      );
      return {
        decorators: [`@Input(${whole.type ?? ''})`],
        params: [`${whole.local}: ${whole.type ?? 'unknown'}`, ...rawParams],
        prologue: undefined,
        notes,
        raws,
      };
    }
    const owner = (cls.getName() ?? '').replace(/Controller$/, '');
    const inputName = `${owner}${pascal(method.getName())}Input`;
    this._inputClass(cls, method, inputName, parts, whole);
    const local = [...parts, ...(whole === undefined ? [] : [whole])].some(
      (p) => p.local === 'input',
    )
      ? 'callInput'
      : 'input';
    const names = parts.map((p) => {
      const key = p.key ?? p.local;
      const rename = key === p.local ? key : `${key}: ${p.local}`;
      return p.initializer === undefined ? rename : `${rename} = ${p.initializer}`;
    });
    if (whole !== undefined) {
      names.push(`...${whole.local}`);
    }
    this._need(LEYYO.core, 'Input');
    this._done(
      method.getStart(),
      `route ${method.getName()}: parameters → input DTO ${inputName}`,
      'route',
    );
    return {
      decorators: [`@Input(${inputName})`],
      params: [`${local}: ${inputName}`, ...rawParams],
      prologue: `const { ${names.join(', ')} } = ${local};`,
      notes,
      raws,
    };
  }

  /** A route parameter as an input part, a parameter kept in the signature, or a whole stop. */
  private _inputPart(p: ParameterDeclaration): PartOf {
    const [d, ...more] = p.getDecorators();
    const text = shortText(p.getText());
    if (d === undefined || more.length > 0) {
      return {
        raw: {
          kind: 'unknown',
          reason: 'unknown-param',
          fields: { problem: `parameter ${text}: no source the converter knows` },
        },
      };
    }
    const nest = this._nest(d.getName());
    if (nest === undefined) {
      return {
        raw: {
          kind: 'manual',
          reason: 'param-decorator',
          fields: {
            problem: `${shortText(d.getText())} is a custom parameter decorator; TC39 decorators have none`,
            fix: 'an enricher (defineEnricher) that sets a field of the input DTO, or read the caller in the handler with callScope().find(...)',
          },
        },
      };
    }
    if (nest.name === 'Session') {
      return {
        raw: {
          kind: 'unsupported',
          reason: 'session',
          fields: {
            problem: `${text}: server sessions`,
            workaround:
              'keep the state in a store (a cache or a database of a leyyo area) by a token the client sends',
          },
        },
      };
    }
    if (RAW_PARAMS.has(nest.name)) {
      const isResponse = nest.name === 'Res' || nest.name === 'Response';
      const isUpload = nest.name.startsWith('Uploaded');
      return {
        raw: {
          kind: 'manual',
          reason: isResponse ? 'express-response' : 'raw-request',
          fields: {
            problem: `${text}: the ${isResponse ? 'response' : 'request'} of the HTTP framework`,
            fix: isUpload
              ? 'an @Upload field of the input DTO'
              : isResponse
                ? 'return the answer; set its status and headers through the handler context (the second argument)'
                : 'read it from the handler context (the second argument, HandlerContext; CALL_REQUEST of @leyyo/core)',
          },
        },
      };
    }
    const source = PARAM_SOURCES[nest.name];
    if (source === undefined) {
      return {
        raw: {
          kind: 'unknown',
          reason: 'unknown-param',
          fields: { problem: `parameter ${text}: ${nest.name} of ${nest.module}` },
        },
      };
    }
    const [keyArg, ...pipes] = d.getArguments();
    let key: string | undefined;
    if (keyArg !== undefined) {
      if (Node.isStringLiteral(keyArg)) {
        key = keyArg.getLiteralText();
      } else {
        pipes.unshift(keyArg);
      }
    }
    let pipeType: string | undefined;
    let isUuid = false;
    const dropped: string[] = [];
    for (const pipe of pipes) {
      const pipeName = (Node.isNewExpression(pipe) ? pipe.getExpression() : pipe).getText();
      const known = this._nest(pipeName)?.name ?? pipeName;
      if (known === 'ValidationPipe') {
        dropped.push(known);
        continue;
      }
      if (known in PARAM_PIPES) {
        pipeType = PARAM_PIPES[known];
        isUuid ||= known === 'ParseUUIDPipe';
        dropped.push(known);
      } else {
        return {
          keep: {
            kind: 'manual',
            reason: 'custom-pipe',
            fields: {
              problem: `parameter ${text}: the pipe ${shortText(pipe.getText())}`,
              fix: 'a field pipe (definePipe, leyyo g pipe <Name>) on the field of the input DTO',
            },
          },
        };
      }
    }
    if (key === undefined && source === 'Header') {
      return {
        raw: {
          kind: 'manual',
          reason: 'headers-object',
          fields: {
            problem: `${text}: all the headers as one object`,
            fix: "one field per header in the input DTO (@Header('<name>'))",
          },
        },
      };
    }
    if (key !== undefined && source !== 'Header' && !IDENTIFIER.test(key)) {
      return {
        keep: {
          kind: 'manual',
          reason: 'param-name',
          fields: {
            problem: `parameter ${text}: '${key}' is no field name`,
            fix: 'rename it in the route and in the request',
          },
        },
      };
    }
    return {
      part: {
        key: source === 'Header' ? p.getName() : key,
        source,
        local: p.getName(),
        type: p.getTypeNode()?.getText(),
        isOptional: p.hasQuestionToken() || p.getInitializer() !== undefined,
        initializer: p.getInitializer()?.getText(),
        pipeType,
        pipes: dropped,
        isUuid,
        ...(source === 'Header' && key !== undefined ? { header: key } : {}),
      },
    };
  }

  /** Writes the input DTO of a route before its controller, with a `new` note. */
  private _inputClass(
    cls: ClassDeclaration,
    method: MethodDeclaration,
    name: string,
    parts: readonly InputPart[],
    whole: InputPart | undefined,
  ): void {
    const start = cls.getStart(true);
    const indent = this._edits.indentOf(start);
    const lines = [
      this._noteLine({
        kind: 'new',
        reason: 'input-dto',
        fields: { derived: `the parameters of ${cls.getName() ?? ''}.${method.getName()}` },
      }),
      `@Fqn('${this._fqn(name)}')`,
      `class ${name}${whole === undefined ? '' : ` extends ${whole.type ?? ''}`} {`,
    ];
    this._need(LEYYO.core, 'Fqn', 'Field');
    for (const part of parts) {
      const header = part.header;
      const source = header === undefined ? `@${part.source}()` : `@Header('${header}')`;
      this._need(LEYYO.http, part.source);
      const type = part.pipeType ?? this._typeOf(part.type ?? 'string') ?? 'leyyo.core.PlainText';
      const decorators = [source, `@Field('${type}${part.isOptional ? ' | undefined' : ''}')`];
      if (part.isUuid) {
        decorators.push('@IsUuid()');
        this._need(LEYYO.validator, 'IsUuid');
      }
      const tsType =
        part.pipeType === undefined
          ? (part.type ?? 'string')
          : part.pipeType === 'boolean'
            ? 'boolean'
            : part.pipeType === 'leyyo.core.PlainText'
              ? 'string'
              : 'number';
      lines.push(
        `  ${decorators.join(' ')} ${part.key ?? part.local}${part.isOptional ? '?' : '!'}: ${tsType};`,
      );
    }
    lines.push('}', '', '');
    this._edits.insert(
      this._edits.lineStartOf(start),
      lines.map((l) => (l === '' ? l : `${indent}${l}`)).join('\n'),
    );
  }

  /** The class of `@Output` of a route: its return type when it is a DTO of the project. */
  private _output(method: MethodDeclaration): string | undefined {
    const text = method.getReturnTypeNode()?.getText();
    if (text === undefined) {
      return undefined;
    }
    const inner = /^(?:Promise|Observable)<(.+)>$/.exec(text)?.[1] ?? text;
    return this._facts.dtos.has(inner) ? inner : undefined;
  }

  private _writeMethodHead(
    method: MethodDeclaration,
    decorators: readonly string[],
    params: readonly string[],
    prologue: string | undefined,
  ): void {
    const body = method.getBodyOrThrow();
    const indent = this._edits.indentOf(method.getStart());
    const modifiers = method
      .getModifiers()
      .filter((m) => !Node.isDecorator(m))
      .map((m) => m.getText());
    const typeParams = method.getTypeParameters().map((t) => t.getText());
    const ret = method.getReturnTypeNode()?.getText();
    const signature = [
      ...modifiers,
      `${method.isGenerator() ? '*' : ''}${method.getName()}${typeParams.length > 0 ? `<${typeParams.join(', ')}>` : ''}(${params.join(', ')})${ret === undefined ? '' : `: ${ret}`} {`,
    ].join(' ');
    const firstStatement = Node.isBlock(body) ? body.getStatements()[0] : undefined;
    const bodyIndent =
      firstStatement === undefined
        ? `${indent}  `
        : this._edits.indentOf(firstStatement.getStart());
    const text =
      [...decorators, signature].join(`\n${indent}`) +
      (prologue === undefined ? '' : `\n${bodyIndent}${prologue}`);
    this._edits.replace(method.getStart(), body.getStart() + 1, text);
  }

  // ----- DTO fields -----

  private _field(prop: PropertyDeclaration): void {
    if (this._inRegion(prop.getStart())) {
      return;
    }
    const name = prop.getName();
    const typeText = prop.getTypeNode()?.getText();
    let hint: string | undefined;
    let isOptional = prop.hasQuestionToken();
    let isInt = false;
    const rules: string[] = [];
    const kept: string[] = [];
    const notes: string[] = [];
    const wraps: Flag[] = [];
    for (const d of prop.getDecorators()) {
      const nest = this._nest(d.getName());
      if (nest === undefined) {
        kept.push(d.getText());
        continue;
      }
      const args = d.getArguments();
      const options = args.at(-1);
      const optionsObject =
        options !== undefined && Node.isObjectLiteralExpression(options) ? options : undefined;
      if (optionsObject?.getProperty('each') !== undefined && !(nest.name in TYPE_DECORATORS)) {
        this._keepNode(d);
        kept.push(
          ...this._region(
            {
              kind: 'manual',
              reason: 'each-rule',
              fields: {
                problem: `${shortText(d.getText())}: a rule of each item`,
                fix: `the rule on the items: @${VALIDATORS[nest.name]?.name ?? nest.name}(...).items(...) or a format of the item type`,
              },
            },
            [d.getText()],
          ),
        );
        continue;
      }
      if (optionsObject?.getProperty('message') !== undefined) {
        wraps.push({
          kind: 'review',
          reason: 'validation-message',
          fields: {
            why: 'the message of the rule goes to the language file of the rule (src/assets/i18n), not to the decorator',
            was: d.getText(),
          },
        });
      }
      if (nest.name in TYPE_DECORATORS) {
        hint ??= TYPE_DECORATORS[nest.name];
        isInt ||= nest.name === 'IsInt';
        isOptional ||= nest.name === 'IsOptional';
      }
      const rule = VALIDATORS[nest.name];
      if (rule !== undefined) {
        const kept2 = rule.keepsArgs
          ? args.filter((a) => a !== optionsObject).map((a) => a.getText())
          : [];
        rules.push(`@${rule.name}(${kept2.join(', ')})`);
        this._need(rule.module, rule.name);
        if (rule.name === nest.name) {
          this._rebound.add(d.getName());
        }
        continue;
      }
      if (nest.name in TYPE_DECORATORS) {
        continue;
      }
      if (nest.name === 'Length') {
        const [min, max] = args;
        rules.push(`@MinLength(${min?.getText() ?? '0'})`);
        if (max !== undefined && max !== optionsObject) {
          rules.push(`@MaxLength(${max.getText()})`);
        }
        this._need(LEYYO.validator, 'MinLength', 'MaxLength');
        continue;
      }
      if (nest.name === 'IsEnum') {
        const enumName = args[0]?.getText() ?? 'Enum';
        hint = this._fqn(enumName);
        continue;
      }
      if (SAME_NAMES.has(nest.name) && nest.module === NEST.transformer) {
        kept.push(`@${nest.name}(${args.map((a) => a.getText()).join(', ')})`);
        this._rebind(LEYYO.core, nest.name);
        continue;
      }
      if (nest.name === 'ApiProperty' || nest.name === 'ApiPropertyOptional') {
        isOptional ||= nest.name === 'ApiPropertyOptional';
        const extra = optionsObject
          ?.getProperties()
          .filter(
            (p) =>
              !(
                Node.isPropertyAssignment(p) &&
                ['type', 'required', 'isArray', 'enum'].includes(p.getName())
              ),
          );
        if (extra !== undefined && extra.length > 0) {
          wraps.push({
            kind: 'review',
            reason: 'api-property-options',
            fields: {
              why: '@leyyo/doc writes the schema from @Field and the JSDoc of the field; put the description and the example there',
              was: d.getText(),
            },
          });
        } else {
          notes.push(
            this._noteLine({
              kind: 'redundant',
              reason: 'api-property',
              fields: { was: d.getText(), why: '@Field gives the API document its type' },
            }),
          );
        }
        continue;
      }
      this._keepNode(d);
      kept.push(
        ...this._region(
          {
            kind: 'unknown',
            reason: 'unknown-validator',
            fields: { problem: `${shortText(d.getText())}: no rule of Leyyo the converter knows` },
          },
          [d.getText()],
        ),
      );
    }
    let type = this._typeOf(typeText ?? '') ?? hint;
    if (type === 'number' && isInt) {
      type = 'leyyo.core.Integer';
    } else if (type === 'number[]' && isInt) {
      type = 'leyyo.core.Integer[]';
    }
    if (typeText !== undefined && /\|\s*undefined/.test(typeText)) {
      isOptional = true;
    }
    if (type === undefined) {
      wraps.push({
        kind: 'unknown',
        reason: 'unknown-type',
        fields: {
          problem: `${name}: the type ${typeText ?? '(none)'} has no @Field the converter knows`,
        },
      });
    }
    const decorators = [
      ...notes,
      ...(type === undefined ? [] : [`@Field('${type}${isOptional ? ' | undefined' : ''}')`]),
      ...rules,
      ...kept,
    ];
    if (type !== undefined) {
      this._need(LEYYO.core, 'Field');
    }
    const modifiers = prop
      .getModifiers()
      .filter((m) => !Node.isDecorator(m))
      .map((m) => `${m.getText()} `)
      .join('');
    const init = prop.getInitializer()?.getText();
    const mark = isOptional ? '?' : init === undefined ? '!' : '';
    const indent = this._edits.indentOf(prop.getStart());
    const declaration = `${modifiers}${name}${mark}${typeText === undefined ? '' : `: ${typeText}`}${init === undefined ? '' : ` = ${init}`};`;
    let lines = [...decorators, declaration];
    for (const flag of wraps) {
      lines = this._region(flag, lines);
    }
    this._edits.replace(prop.getStart(), prop.getEnd(), lines.join(`\n${indent}`));
    this._done(prop.getStart(), `field ${name}`, 'field');
  }

  /** The type of `@Field` of a TypeScript type; `undefined` for one the converter cannot name. */
  private _typeOf(typeText: string): string | undefined {
    const parts = typeText
      .split('|')
      .map((p) => p.trim())
      .filter((p) => p !== 'undefined' && p !== '');
    if (parts.length !== 1) {
      return undefined;
    }
    const [one = ''] = parts;
    const array = /^(.+)\[\]$/.exec(one)?.[1] ?? /^Array<(.+)>$/.exec(one)?.[1];
    if (array !== undefined) {
      const item = this._typeOf(array);
      return item === undefined ? undefined : `${item}[]`;
    }
    switch (one) {
      case 'string':
        return 'leyyo.core.PlainText';
      case 'number':
        return 'number';
      case 'boolean':
        return 'boolean';
      case 'Date':
        return 'date';
      default:
        return this._facts.dtos.has(one) || this._facts.enums.has(one) ? this._fqn(one) : undefined;
    }
  }

  // ----- top-level statements -----

  /**
   * Wraps the top-level statements that call NestJS (`createParamDecorator`, `applyDecorators`,
   * `SetMetadata`, ...): they stay as they are, so nothing of NestJS is left without a marker.
   */
  private _statements(): void {
    for (const s of this._sf.getStatements()) {
      if (
        Node.isImportDeclaration(s) ||
        Node.isClassDeclaration(s) ||
        Node.isExportDeclaration(s) ||
        this._inRegion(s.getStart())
      ) {
        continue;
      }
      const ids = s
        .getDescendantsOfKind(SyntaxKind.Identifier)
        .filter((id) => this._nest(id.getText()) !== undefined);
      const first = ids[0];
      if (first === undefined) {
        continue;
      }
      const name = this._nest(first.getText())?.name ?? '';
      const fix = PIPELINE_DECORATORS[name];
      this._wrap(
        s.getStart(),
        s.getEnd(),
        name === 'createParamDecorator'
          ? {
              kind: 'manual',
              reason: 'param-decorator',
              fields: {
                problem: `${shortText(s.getText())}: a custom parameter decorator; TC39 decorators have none`,
                fix: 'an enricher (defineEnricher, leyyo g middleware <Name> --kind enricher) that sets a field of the input DTO',
              },
            }
          : fix !== undefined
            ? {
                kind: 'manual',
                reason: fix.reason,
                fields: { problem: shortText(s.getText()), fix: fix.fix },
              }
            : {
                kind: 'unknown',
                reason: 'unknown-decorator',
                fields: { problem: `${shortText(s.getText())} uses ${name} of NestJS` },
              },
      );
      this._keepNode(s);
    }
  }

  // ----- enums -----

  /** Registers the enums of the file that `@IsEnum` names with `defineEnum` (a `new` note). */
  private _enums(): void {
    const text = this._sf.getFullText();
    for (const e of this._sf.getEnums()) {
      const name = e.getName();
      if (
        !this._facts.usedEnums.has(name) ||
        text.includes(`defineEnum(${name}`) ||
        this._inRegion(e.getStart())
      ) {
        continue;
      }
      const note = this._noteLine({
        kind: 'new',
        reason: 'enum-registration',
        fields: { why: `@IsEnum named it; Leyyo casts and checks ${name} by its registration` },
      });
      this._edits.insert(e.getEnd(), `\n${note}\ndefineEnum(${name}, '${this._fqn(name)}');`);
      this._need(LEYYO.core, 'defineEnum');
    }
  }

  // ----- exceptions -----

  /** Renames the exceptions of NestJS to the errors of `@leyyo/core`, wherever they are used. */
  private _exceptions(): void {
    for (const id of this._sf.getDescendantsOfKind(SyntaxKind.Identifier)) {
      const nest = this._nest(id.getText());
      if (
        nest === undefined ||
        id.getFirstAncestorByKind(SyntaxKind.ImportDeclaration) !== undefined ||
        this._inRegion(id.getStart())
      ) {
        continue;
      }
      const parent = id.getParent();
      const isNew = Node.isNewExpression(parent) && parent.getExpression() === id;
      if (nest.name === 'HttpException') {
        if (isNew) {
          this._httpException(parent);
        }
        continue;
      }
      const mapped = EXCEPTIONS[nest.name];
      if (mapped === undefined) {
        continue;
      }
      if (!this._edits.replace(id.getStart(), id.getEnd(), mapped)) {
        continue;
      }
      this._need(LEYYO.core, mapped);
      if (isNew) {
        const args = parent.getArguments();
        const statement = id.getFirstAncestor((a) => Node.isStatement(a)) ?? id;
        if (args.length > 1) {
          this._wrap(statement.getStart(), statement.getEnd(), {
            kind: 'review',
            reason: 'exception-options',
            fields: {
              why: `the second argument of ${mapped} is the params of the error; cause, description and errorCode of NestJS are no params`,
              was: parent.getText(),
            },
          });
        } else if (args[0] !== undefined && Node.isObjectLiteralExpression(args[0])) {
          this._wrap(statement.getStart(), statement.getEnd(), {
            kind: 'contract',
            reason: 'exception-body',
            fields: {
              clients: `the answer body was this object; Leyyo answers the error's name and its params`,
              was: parent.getText(),
            },
          });
        }
      }
      this._done(id.getStart(), `${nest.name} → ${mapped}`, 'error');
    }
  }

  private _httpException(node: Node): void {
    if (!Node.isNewExpression(node)) {
      return;
    }
    const [message, status] = node.getArguments();
    const statement = node.getFirstAncestor((a) => Node.isStatement(a)) ?? node;
    const key = status?.getText().split('.').at(-1) ?? '';
    const mapped = STATUS_ERRORS[key];
    if (mapped === undefined || message === undefined) {
      this._wrap(statement.getStart(), statement.getEnd(), {
        kind: 'manual',
        reason: 'http-exception',
        fields: {
          problem: `${shortText(node.getText())}: a status the converter cannot read`,
          fix: 'the error class of its status (NotFoundError, ...) of @leyyo/core, or an own one (leyyo g error <Name>)',
        },
      });
      this._kept.add('HttpException');
      this._kept.add('HttpStatus');
      return;
    }
    if (
      this._edits.replace(node.getStart(), node.getEnd(), `new ${mapped}(${message.getText()})`)
    ) {
      this._need(LEYYO.core, mapped);
      this._done(node.getStart(), `HttpException(${key}) → ${mapped}`, 'error');
    }
  }

  // ----- the entry point -----

  /** The item of a statement of the entry point the converter does not convert. */
  private _entryFlag(method: string | undefined, text: string): Flag {
    const problem = `${shortText(text)} sets up the NestJS application, which is gone`;
    const manual = (reason: ConvertReason, fix: string): Flag => ({
      kind: 'manual',
      reason,
      fields: { problem, fix },
    });
    if (/\b(?:SwaggerModule|DocumentBuilder)\b/.test(text)) {
      return manual(
        'swagger',
        '@leyyo/doc writes the API document from the routes (leyyo openapi)',
      );
    }
    switch (method ?? '') {
      case 'useGlobalGuards':
        return manual('guard', PIPELINE_FACES['CanActivate']?.fix ?? '');
      case 'useGlobalFilters':
        return manual('exception-filter', PIPELINE_FACES['ExceptionFilter']?.fix ?? '');
      case 'useGlobalInterceptors':
        return manual('interceptor', PIPELINE_FACES['NestInterceptor']?.fix ?? '');
      case 'useGlobalPipes':
        return manual('pipe', PIPELINE_FACES['PipeTransform']?.fix ?? '');
      case 'use':
        return manual('middleware', PIPELINE_FACES['NestMiddleware']?.fix ?? '');
      case 'enableCors':
        return manual(
          'cors-options',
          'the cors option of the HTTP server: .http({ cors: { origins: [...] } })',
        );
      case 'enableVersioning':
        return manual('app-setup', '@Version of @leyyo/common-http on the routes');
      case 'connectMicroservice':
      case 'startAllMicroservices':
        return manual('microservice', 'a broker host of leyyo/broker-mono, attached at the start');
      case 'setGlobalPrefix':
        return manual(
          'app-setup',
          "the contextPath of the HTTP server: .http({ contextPath: '...' })",
        );
      default:
        return {
          kind: 'unknown',
          reason: 'unknown-setup',
          fields: {
            problem: `${shortText(text)}: a statement of the start the converter does not know`,
          },
        };
    }
  }

  /** Writes the entry point (`main.ts`) of the application anew: the side effects and the start. */
  private _entry(): string {
    const create = this._sf
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((c) => c.getExpression().getText() === 'NestFactory.create');
    const moduleName = create?.getArguments()[0]?.getText();
    const moduleImport = this._sf
      .getImportDeclarations()
      .find((d) => d.getNamedImports().some((n) => n.getName() === moduleName));
    const body: string[] = [];
    let port = '3000';
    let contextPath: string | undefined;
    let cors: string | undefined;
    const app = create?.getFirstAncestorByKind(SyntaxKind.VariableDeclaration)?.getName() ?? 'app';
    const bootstrap = create?.getFirstAncestor(
      (a) =>
        Node.isFunctionDeclaration(a) || Node.isArrowFunction(a) || Node.isFunctionExpression(a),
    );
    const statements =
      bootstrap !== undefined &&
      (Node.isFunctionDeclaration(bootstrap) ||
        Node.isFunctionExpression(bootstrap) ||
        Node.isArrowFunction(bootstrap))
        ? (bootstrap.getBody()?.getChildrenOfKind(SyntaxKind.SyntaxList)[0]?.getChildren() ?? [])
        : [];
    const keep = (flag: Flag, text: string): void => {
      body.push(...this._region(flag, [text]));
    };
    for (const s of statements) {
      const text = s.getText();
      if (create !== undefined && s.getDescendants().includes(create)) {
        continue;
      }
      const call = new RegExp(`^(?:await\\s+)?${app}\\.(\\w+)\\(([\\s\\S]*)\\);?$`).exec(text);
      const method = call?.[1];
      const arg = call?.[2]?.trim() ?? '';
      if (method === 'listen') {
        port = /^\d+$/.test(arg) ? arg : `Number(${arg.split(',')[0] ?? arg})`;
        this._done(s.getStart(), `${shortText(text)} → .http({ port })`, 'statement');
      } else if (method === 'setGlobalPrefix' && /^['"][^'"]*['"]$/.test(arg)) {
        contextPath = arg.slice(1, -1).replace(/^\/+/, '');
        this._done(s.getStart(), `${shortText(text)} → contextPath`, 'statement');
      } else if (method === 'enableCors' && arg === '') {
        cors = "{ origins: '*' }";
        this._done(s.getStart(), `${shortText(text)} → cors: { origins: '*' }`, 'statement');
      } else if (method === 'useGlobalPipes' && /^new\s+ValidationPipe\(/.test(arg)) {
        const isPlain = /^new\s+ValidationPipe\(\s*\)$/.test(arg);
        body.push(
          this._noteLine(
            isPlain
              ? {
                  kind: 'redundant',
                  reason: 'validation-pipe',
                  fields: {
                    was: text,
                    why: 'every @Input is cast and validated by its @Field and rules',
                  },
                }
              : {
                  kind: 'review',
                  reason: 'validation-options',
                  fields: {
                    why: 'every @Input is cast and validated by its @Field and rules; the options of the pipe (whitelist, forbidNonWhitelisted, transform) have no switch: check how unknown fields are treated (@Dto({ extra }))',
                    was: text,
                  },
                },
          ),
        );
      } else if (
        method === 'useGlobalInterceptors' &&
        /^new\s+ClassSerializerInterceptor\(/.test(arg)
      ) {
        const isPlain = /^new\s+ClassSerializerInterceptor\([^,]*\)$/.test(arg);
        body.push(
          this._noteLine(
            isPlain
              ? {
                  kind: 'redundant',
                  reason: 'serializer-interceptor',
                  fields: {
                    was: text,
                    why: '@Output writes the fields of the output DTO; @Exclude and @Expose of @leyyo/core',
                  },
                }
              : {
                  kind: 'review',
                  reason: 'serializer-options',
                  fields: {
                    why: '@Output writes the fields of the output DTO; groups and the other options of the serializer have no switch',
                    was: text,
                  },
                },
          ),
        );
      } else if (method === 'enableShutdownHooks') {
        body.push(
          this._noteLine({
            kind: 'redundant',
            reason: 'shutdown-hooks',
            fields: { was: text, why: 'the lifecycle always handles the signals' },
          }),
        );
      } else if (method !== undefined || /\bLogger\b|\bapp\b/.test(text)) {
        if (/\bLogger\b/.test(text) && method === undefined) {
          keep(
            {
              kind: 'manual',
              reason: 'nest-logger',
              fields: {
                problem: 'the Logger of NestJS',
                fix: 'logger.named(fqn) of @leyyo/core (log → info, verbose → debug)',
              },
            },
            text,
          );
        } else {
          keep(this._entryFlag(method, text), text);
        }
        this._keepNode(s);
      } else {
        // A statement of the application's own (`const port = ...`) stays.
        body.push(text);
      }
    }
    if (create === undefined) {
      body.push(
        ...this._region(
          {
            kind: 'unknown',
            reason: 'unknown-setup',
            fields: { problem: 'NestFactory without create(...)' },
          },
          [],
        ),
      );
    }
    const imports = this._sf
      .getImportDeclarations()
      .filter((d) => d !== moduleImport && !isNestModule(d.getModuleSpecifierValue()))
      .map((d) => d.getText());
    const blocks = this._facts.moduleBlocks.flatMap((b) => [
      ...b.notes,
      ...b.targets.map((t) => `import '${this._specOf(t)}';`),
    ]);
    const options = [
      `port: ${port}`,
      ...(contextPath === undefined ? [] : [`contextPath: '${contextPath}'`]),
      ...(cors === undefined ? [] : [`cors: ${cors}`]),
    ];
    const lines = [
      '// The entry point: imports the application for its side effects (its controllers and services',
      '// join the container on import), attaches the HTTP server and starts the lifecycle.',
      ...imports,
      ...(this._facts.moduleBlocks.length === 0 && moduleImport !== undefined
        ? [`import '${moduleImport.getModuleSpecifierValue()}';`]
        : blocks),
      "import { lifecycle } from '@leyyo/core';",
      "import { NodeHttpProvider } from '@leyyo/server-node';",
      '',
      ...body,
      this._noteLine({
        kind: 'contract',
        reason: 'error-body',
        fields: {
          clients:
            "an error answers Leyyo's body (the error's name and its params), not NestJS's { statusCode, message, error }; the statuses stay",
        },
      }),
      `NodeHttpProvider.create().http({ ${options.join(', ')} }).attach();`,
      'await lifecycle.start();',
      '',
    ];
    this._done(
      create?.getStart() ?? 0,
      'entry point → lifecycle.start() with the NodeHttpProvider',
      'statement',
    );
    this._need(LEYYO.core, 'lifecycle');
    this._need(LEYYO.serverNode, 'NodeHttpProvider');
    return this._finish(lines.join('\n'));
  }

  /** The import specifier of an absolute file (without extension) from this file. */
  private _specOf(target: string): string {
    let spec = path
      .relative(path.dirname(this._sf.getFilePath()), target)
      .split(path.sep)
      .join('/');
    if (!spec.startsWith('.')) {
      spec = `./${spec}`;
    }
    const project = this._sf.getProject();
    if (project.getSourceFile(`${target}.ts`) !== undefined || fs.existsSync(`${target}.ts`)) {
      return `${spec}.ts`;
    }
    return spec;
  }

  /** A path relative to the project, from the folder of `this._rel`. */
  private _relOf(file: string): string {
    const root = this._sf.getFilePath().slice(0, -this._rel.length);
    return path.relative(root, file).split(path.sep).join('/');
  }

  // ----- imports -----

  /** Fixes the imports of the converted text: drops what NestJS left, adds what Leyyo needs. */
  private _finish(text: string): string {
    this._sf.replaceWithText(text);
    const used = new Set<string>();
    for (const id of this._sf.getDescendantsOfKind(SyntaxKind.Identifier)) {
      if (id.getFirstAncestorByKind(SyntaxKind.ImportDeclaration) === undefined) {
        used.add(id.getText());
      }
    }
    // A Leyyo name written with the text of a NestJS one (`@Get()`, `@MinLength(3)`) takes its place.
    for (const names of this.needs.values()) {
      for (const n of names) {
        if (this._nest(n) !== undefined) {
          this._rebound.add(n);
        }
      }
    }
    const clashes: string[] = [];
    for (const name of this._rebound) {
      if (this._kept.has(name) && used.has(name)) {
        clashes.push(name);
      }
    }
    for (const decl of [...this._sf.getImportDeclarations()]) {
      const spec = decl.getModuleSpecifierValue();
      if (spec === 'reflect-metadata') {
        decl.remove();
        continue;
      }
      if (isNestModule(spec)) {
        for (const named of decl.getNamedImports()) {
          const local = named.getAliasNode()?.getText() ?? named.getName();
          if (!used.has(local) || (this._rebound.has(local) && !this._kept.has(local))) {
            named.remove();
          }
        }
        const left = decl.getNamedImports();
        if (
          left.length === 0 &&
          decl.getDefaultImport() === undefined &&
          decl.getNamespaceImport() === undefined
        ) {
          decl.remove();
        } else if (left.length > 0 && decl.getDefaultImport() === undefined) {
          // What is left for the regions, on one line.
          const names = left.map((n) => n.getText()).join(', ');
          decl.replaceWithText(
            `import ${decl.isTypeOnly() ? 'type ' : ''}{ ${names} } from '${spec}';`,
          );
        }
        continue;
      }
      const named = decl.getNamedImports();
      if (
        this._isModuleFile &&
        this._facts.entry === undefined &&
        spec.startsWith('.') &&
        named.length > 0 &&
        decl.getDefaultImport() === undefined &&
        named.every((n) => !used.has(n.getAliasNode()?.getText() ?? n.getName()))
      ) {
        decl.replaceWithText(`import '${spec}';`);
      } else if (
        this._isModuleFile &&
        named.length > 0 &&
        decl.getDefaultImport() === undefined &&
        named.every((n) => !used.has(n.getAliasNode()?.getText() ?? n.getName()))
      ) {
        // Its classes moved to the entry point.
        decl.remove();
      }
    }
    for (const [module, names] of this.needs) {
      const wanted = [...names].filter((n) => used.has(n)).sort((a, b) => a.localeCompare(b));
      if (wanted.length === 0) {
        continue;
      }
      const existing = this._sf
        .getImportDeclarations()
        .find((d) => d.getModuleSpecifierValue() === module && !d.isTypeOnly());
      if (existing === undefined) {
        this._sf.addImportDeclaration({ moduleSpecifier: module, namedImports: wanted });
      } else {
        const have = new Set(existing.getNamedImports().map((n) => n.getName()));
        existing.addNamedImports(wanted.filter((n) => !have.has(n)));
      }
    }
    this._extensions();
    // Removed classes leave blank lines behind; at most one in a row, one newline at the end.
    let out = `${this._sf
      .getFullText()
      .replace(/\n{3,}/g, '\n\n')
      .trimEnd()}\n`;
    const top: string[] = [];
    const moved = this._facts.moves.get(this._sf.getFilePath());
    if (moved !== undefined && !out.includes(`> from: ${moved.from}`)) {
      top.push(
        this._noteLine({
          kind: 'moved',
          reason: 'exception-file',
          fields: { from: moved.from, ...(moved.was === undefined ? {} : { was: moved.was }) },
        }),
      );
    }
    if (this._changes.length > 0) {
      const item = this._item('replaced', undefined, {});
      const units = new Map<string, number>();
      for (const c of this._changes) {
        units.set(c.unit, (units.get(c.unit) ?? 0) + 1);
      }
      item.summary = `${String(this._changes.length)} ${plural('change', this._changes.length)}: ${[
        ...units,
      ]
        .sort(([, a], [, b]) => b - a)
        .map(([u, n]) => `${String(n)} ${plural(u, n)}`)
        .join(', ')}`;
      item.changes = this._changes.map((c) => `${String(c.line)}: ${c.what}`);
      top.push(convertMarkers.note(item.id, 'replaced', undefined, {}, item.summary));
    }
    for (const name of clashes) {
      top.push(
        ...this._region(
          {
            kind: 'manual',
            reason: 'name-clash',
            fields: {
              problem: `${name} is used both as the NestJS and as the Leyyo name in this file`,
              fix: 'finish the regions that keep the NestJS one first, then import the Leyyo one',
            },
          },
          [],
        ),
      );
    }
    if (top.length > 0) {
      out = `${top.join('\n')}\n${out}`;
    }
    return out;
  }

  /** Writes the `.ts` extension of every relative import, as Node.js resolves ES modules. */
  private _extensions(): void {
    const dir = path.dirname(this._sf.getFilePath());
    const project = this._sf.getProject();
    const exists = (file: string): boolean =>
      project.getSourceFile(file) !== undefined || fs.existsSync(file);
    let count = 0;
    for (const decl of [...this._sf.getImportDeclarations(), ...this._sf.getExportDeclarations()]) {
      const spec = decl.getModuleSpecifierValue();
      if (spec === undefined || !spec.startsWith('.') || /\.(?:[cm]?[jt]s|json)$/.test(spec)) {
        continue;
      }
      const target = path.resolve(dir, spec);
      const fixed = exists(`${target}.ts`)
        ? `${spec}.ts`
        : exists(path.join(target, 'index.ts'))
          ? `${spec}/index.ts`
          : undefined;
      if (fixed !== undefined) {
        decl.setModuleSpecifier(fixed);
        count++;
      }
    }
    for (let index = 0; index < count; index++) {
      this._changes.push({
        line: 1,
        what: 'a relative import with the .ts extension',
        unit: 'import',
      });
    }
  }

  // ----- helpers -----

  /** Where a local name came from, when it is one of NestJS or its validation libraries. */
  private _nest(local: string): Imported | undefined {
    const imported = this._imports.get(local);
    return imported !== undefined && isNestModule(imported.module) ? imported : undefined;
  }

  private _fqn(name: string): string {
    return this._facts.prefix === undefined ? name : `${this._facts.prefix}.${name}`;
  }

  private _need(module: string, ...names: string[]): void {
    let set = this.needs.get(module);
    if (set === undefined) {
      set = new Set();
      this.needs.set(module, set);
    }
    for (const n of names) {
      set.add(n);
    }
  }

  private _rebind(module: string, name: string): void {
    this._rebound.add(name);
    this._need(module, name);
  }

  private _done(pos: number, what: string, unit: string): void {
    this._changes.push({ line: this._edits.lineOf(pos), what, unit });
  }
}
