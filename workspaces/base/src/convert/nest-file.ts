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

/** A place of the report: the file (relative to the project), its line and what happens there. */
export interface ConvertPlace {
  readonly file: string;
  /** The line in the NestJS source. */
  readonly line: number;
  readonly what: string;
}

/** What the converter knows of the whole project before it converts a file. */
export interface ConvertFacts {
  /** The FQN prefix of the converted classes (`velo.catalog`), when known. */
  readonly prefix: string | undefined;
  /** The DTO classes of the project: validated fields, mapped types, route inputs. */
  readonly dtos: ReadonlySet<string>;
  /** The enums of the project. */
  readonly enums: ReadonlySet<string>;
}

/** Where a local name of a file was imported from. */
interface Imported {
  readonly module: string;
  readonly name: string;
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
  readonly isUuid: boolean;
  /** The header name of `@Headers('x-tenant')`. */
  readonly header?: string;
}

/** The header of a class as it is written again: its decorators, `extends` and `implements`. */
interface ClassHeader {
  decorators: string[];
  faces: string[];
  extendsText: string | undefined;
}

/** An identifier a TypeScript property can be written as without quotes. */
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** The words of a name in PascalCase (`findOne` → `FindOne`). */
function pascal(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** A route path as Leyyo writes it: with a leading slash (`':id'` → `'/:id'`). */
function routePath(literal: string): string {
  const trimmed = literal.replace(/^\/+|\/+$/g, '');
  return trimmed === '' ? '' : `/${trimmed}`;
}

/** A text on one line, cut to 100 characters, for a mark and the report. */
function short(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 100 ? `${line.slice(0, 97)}...` : line;
}

/**
 * Converts one NestJS source file: collects its changes on the untouched text (`TextEdits`),
 * applies them, then fixes the imports. What it cannot convert it marks with
 * `// TODO(leyyo-convert): ...` and lists in `todos`.
 */
export class NestFile {
  readonly converted: ConvertPlace[] = [];
  readonly todos: ConvertPlace[] = [];
  /** The Leyyo names the converted code uses, by package. */
  readonly needs = new Map<string, Set<string>>();
  private readonly _sf: SourceFile;
  private readonly _rel: string;
  private readonly _facts: ConvertFacts;
  private readonly _edits: TextEdits;
  private readonly _imports = new Map<string, Imported>();
  /** NestJS names written again with the same text, now meaning the Leyyo one (`MinLength`). */
  private readonly _rebound = new Set<string>();
  /** NestJS names left in the code on purpose, at a mark. */
  private readonly _kept = new Set<string>();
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
  }

  /** Whether the file imports anything of NestJS or its validation libraries. */
  get isNest(): boolean {
    return this._sf.getImportDeclarations().some((d) => isNestModule(d.getModuleSpecifierValue()));
  }

  /** Converts the file; the new text, or `undefined` when nothing changed. */
  run(): string | undefined {
    if (this._sf.getFullText().includes('NestFactory')) {
      return this._entry();
    }
    for (const cls of this._sf.getClasses()) {
      this._class(cls);
    }
    this._exceptions();
    if (this._edits.isEmpty && !this.isNest) {
      return undefined;
    }
    return this._finish(this._edits.apply());
  }

  // ----- classes -----

  private _class(cls: ClassDeclaration): void {
    const decorators = cls.getDecorators();
    const nestNames = decorators.map((d) => this._nest(d.getName())?.name);
    const faces = cls.getImplements().map((i) => this._nest(i.getExpression().getText())?.name);
    const name = cls.getName() ?? 'default';
    if (nestNames.includes('Module')) {
      this._module(cls);
      return;
    }
    const face = faces.find((f) => f !== undefined && f in PIPELINE_FACES);
    if (face !== undefined || nestNames.includes('Catch')) {
      this._mark(cls.getStart(), `${name}: ${PIPELINE_FACES[face ?? 'ExceptionFilter'] ?? ''}`);
      this._keepAll(cls);
      return;
    }
    const foreign = this._foreignKind(cls);
    if (foreign !== undefined) {
      this._mark(cls.getStart(), `${name}: ${foreign}`);
      this._keepAll(cls);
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
  private _foreignKind(cls: ClassDeclaration): string | undefined {
    for (const d of cls.getDecorators()) {
      const imported = this._imports.get(d.getName());
      if (imported?.module === NEST.graphql) {
        return 'a GraphQL resolver or type of @nestjs/graphql; its conversion is cli-mono todo [23] (leyyo/graphql-mono)';
      }
      if (imported?.module === 'typeorm' || imported?.module === NEST.mongoose) {
        return `an entity of ${imported.module}: the data layer is not converted; move it to a leyyo data area (sql-mono, document-mono) by hand`;
      }
    }
    return undefined;
  }

  /** Keeps the NestJS names of a class that stays as it is, so their imports stay too. */
  private _keepAll(cls: ClassDeclaration): void {
    for (const id of cls.getDescendantsOfKind(SyntaxKind.Identifier)) {
      if (this._nest(id.getText()) !== undefined) {
        this._kept.add(id.getText());
      }
    }
  }

  private _module(cls: ClassDeclaration): void {
    this._isModuleFile = true;
    const name = cls.getName() ?? 'default';
    const lines: string[] = [];
    const meta = cls
      .getDecorators()
      .find((d) => this._nest(d.getName())?.name === 'Module')
      ?.getArguments()[0];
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
          if (Node.isIdentifier(item)) {
            continue;
          }
          const message =
            key === 'providers'
              ? `provider ${short(item.getText())}: container.provide(...) of @leyyo/core at the start of the application`
              : `${key} ${short(item.getText())}: a dynamic module becomes the provider or the config of its leyyo area (a loader, container.provide)`;
          lines.push(message);
        }
      }
    }
    const start = cls.getStart(true);
    const indent = this._edits.indentOf(start);
    const text = lines.map((l) => `// TODO(leyyo-convert): ${l}`).join(`\n${indent}`);
    this._edits.replace(start, cls.getEnd(), text);
    for (const l of lines) {
      this._todo(start, l, false);
    }
    this._done(
      start,
      `module ${name} removed: its controllers, providers and modules are imported for their side effects`,
    );
  }

  private _errorClass(cls: ClassDeclaration, base: string): void {
    const name = cls.getName() ?? 'default';
    const mapped = EXCEPTIONS[base];
    if (mapped === undefined) {
      this._mark(
        cls.getStart(),
        `${name} extends HttpException: extend the error class of its status (NotFoundError, ConflictError, ...) of @leyyo/core`,
      );
      this._kept.add(base);
      return;
    }
    const header = this._header(cls);
    header.extendsText = mapped;
    this._need(LEYYO.core, mapped, 'ErrorDef');
    header.decorators.unshift(`@ErrorDef({ fqn: '${this._fqn(name)}' })`);
    this._writeHeader(cls, header);
    this._done(cls.getStart(), `error ${name}: extends ${mapped} with @ErrorDef`);
  }

  private _injectable(cls: ClassDeclaration): void {
    const header = this._header(cls);
    this._classDecorators(cls, header);
    this._dropLifecycleFaces(header);
    this._writeHeader(cls, header);
    this._done(cls.getStart(), `injectable ${cls.getName() ?? 'default'}`);
    this._members(cls, false);
  }

  private _controller(cls: ClassDeclaration): void {
    const name = cls.getName() ?? 'default';
    const header = this._header(cls);
    header.decorators.unshift(`@Fqn('${this._fqn(name)}')`);
    this._need(LEYYO.core, 'Fqn');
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
    this._done(cls.getStart(), `DTO ${name}`);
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
          header.decorators.push(this._controllerDecorator(d));
          break;
        case 'Injectable':
          header.decorators.push(this._injectableDecorator(d));
          break;
        case 'ApiTags':
          for (const a of args) {
            header.decorators.push(`@Tag(${a.getText()})`);
          }
          this._need(LEYYO.doc, 'Tag');
          this._done(d.getStart(), `${d.getText()} → @Tag`);
          break;
        default:
          if (nest.module === NEST.swagger && nest.name.startsWith('Api')) {
            this._mark(
              cls.getStart(),
              `${d.getText()}: the API document comes from the routes (@leyyo/doc); add what it misses by hand`,
            );
          } else {
            this._mark(cls.getStart(), this._pipelineMessage(d));
          }
      }
    }
  }

  private _controllerDecorator(d: Decorator): string {
    this._need(LEYYO.server, 'Controller');
    const [arg] = d.getArguments();
    if (arg === undefined) {
      return '@Controller()';
    }
    if (Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg)) {
      const route = routePath(arg.getLiteralText());
      this._done(
        d.getStart(),
        `controller ${d.getText()} → @Controller(${route === '' ? '' : `{ path: '${route}' }`})`,
      );
      return route === '' ? '@Controller()' : `@Controller({ path: '${route}' })`;
    }
    if (Node.isObjectLiteralExpression(arg)) {
      const pathProp = arg.getProperty('path');
      const others = arg.getProperties().filter((p) => p !== pathProp);
      if (others.length > 0) {
        this._mark(
          d.getStart(),
          `${short(d.getText())}: only path is converted (host and version by hand)`,
        );
      }
      if (pathProp !== undefined && Node.isPropertyAssignment(pathProp)) {
        const value = pathProp.getInitializer();
        if (value !== undefined && Node.isStringLiteral(value)) {
          return `@Controller({ path: '${routePath(value.getLiteralText())}' })`;
        }
      }
      return '@Controller()';
    }
    this._mark(d.getStart(), `${short(d.getText())}: the path of the controller by hand`);
    return '@Controller()';
  }

  private _injectableDecorator(d: Decorator): string {
    this._need(LEYYO.core, 'Injectable');
    const [arg] = d.getArguments();
    if (arg === undefined) {
      return '@Injectable()';
    }
    const scope = Node.isObjectLiteralExpression(arg) ? arg.getProperty('scope') : undefined;
    if (scope !== undefined && Node.isPropertyAssignment(scope)) {
      const value = scope.getInitializer()?.getText().split('.').at(-1) ?? '';
      if (value in SCOPES) {
        const mapped = SCOPES[value];
        this._done(d.getStart(), `scope ${value} → ${mapped ?? 'singleton'}`);
        return mapped === undefined ? '@Injectable()' : `@Injectable({ scope: '${mapped}' })`;
      }
    }
    this._mark(d.getStart(), `${short(d.getText())}: the options of @Injectable by hand`);
    return '@Injectable()';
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
    if (ctor !== undefined) {
      this._constructor(cls, ctor);
    }
    for (const prop of cls.getProperties()) {
      const init = prop.getInitializer();
      if (
        init !== undefined &&
        Node.isNewExpression(init) &&
        this._nest(init.getExpression().getText())?.name === 'Logger'
      ) {
        this._mark(
          prop.getStart(),
          `the Logger of NestJS: logger.named('${this._fqn(cls.getName() ?? '')}') of @leyyo/core (log → info, verbose → debug)`,
        );
        this._kept.add(init.getExpression().getText());
      }
    }
    for (const method of cls.getMethods()) {
      this._method(cls, method, isController);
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
    const renames = new Map<string, ParameterDeclaration>();
    for (const p of params) {
      const field = this._injected(p);
      if (field === undefined) {
        // Marked; the constructor stays as it is.
        this._keepDecorators(ctor);
        return;
      }
      fields.push(field);
      if (!p.isParameterProperty()) {
        renames.set(p.getName(), p);
      }
    }
    const superCall = body.getStatements().find((s) => s.getText().startsWith('super('));
    if (
      superCall !== undefined &&
      [...renames.keys()].some((n) => superCall.getText().includes(n))
    ) {
      this._mark(
        ctor.getStart(),
        'super(...) takes an injected value: the base class reads it as an accessor instead',
      );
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

  /** The `@Inject` accessor of a constructor parameter; `undefined` when it is marked instead. */
  private _injected(p: ParameterDeclaration): string | undefined {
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
          this._mark(
            p.getStart(),
            `@Inject(${arg.getText()}) ${name}: a string or symbol key becomes a typed key: const X = token<${type ?? 'T'}>('${this._fqn(name)}'); provide it with container.provide`,
          );
          return undefined;
        }
        if (Node.isCallExpression(arg) && arg.getExpression().getText() === 'forwardRef') {
          const fn = arg.getArguments()[0]?.getText() ?? '';
          key = `lazyRef(${fn})`;
          this._need(LEYYO.core, 'lazyRef');
        } else {
          key = arg.getText();
        }
      } else if (nest.name === 'Optional') {
        this._mark(
          p.getStart(),
          `@Optional() ${name}: an optional dependency reads container.find(...) by hand`,
        );
        return undefined;
      } else if (nest.module === NEST.typeorm || nest.module === NEST.mongoose) {
        this._mark(
          p.getStart(),
          `${short(d.getText())} ${name}: the data layer is not converted; a repository of a leyyo data area by hand`,
        );
        return undefined;
      }
    }
    if (type !== undefined && this._imports.get(type)?.module === NEST.config) {
      this._mark(
        p.getStart(),
        `${name}: ${type} of @nestjs/config becomes a @Config DTO (leyyo g config <Name>) read with config.get(<Name>)`,
      );
      return undefined;
    }
    if (key === undefined) {
      this._mark(
        p.getStart(),
        `${name}: no class to inject by; give @Inject a class or a token<T>(fqn)`,
      );
      return undefined;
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
        const nest = this._nest(d.getName());
        if (nest !== undefined) {
          this._mark(method.getStart(), this._pipelineMessage(d));
          this._kept.add(d.getName());
        }
      }
      return;
    }
    const out: string[] = [];
    if (hook !== undefined) {
      out.push(`@${hook.hook}()`);
      this._need(LEYYO.core, hook.hook);
      this._done(method.getStart(), `${name} → @${hook.hook}()`);
    }
    for (const d of decorators) {
      const converted = this._methodDecorator(method, d);
      if (converted !== undefined) {
        out.push(...converted);
      }
    }
    let params = method.getParameters().map((p) => p.getText());
    let prologue: string | undefined;
    if (route !== undefined && isController) {
      const input = this._input(cls, method);
      if (input !== undefined) {
        params = input.params;
        prologue = input.prologue;
        out.push(...input.decorators);
      }
      const output = this._output(method);
      if (output !== undefined) {
        out.push(`@Output(${output})`);
        this._need(LEYYO.core, 'Output');
      }
    }
    this._writeMethodHead(method, out, params, prologue);
  }

  /** The Leyyo decorators of a method decorator of NestJS; `undefined` when it is kept as it is. */
  private _methodDecorator(method: MethodDeclaration, d: Decorator): string[] | undefined {
    const nest = this._nest(d.getName());
    if (nest === undefined) {
      return [d.getText()];
    }
    const args = d.getArguments();
    const [arg] = args;
    if (ROUTE_METHODS.has(nest.name)) {
      this._need(LEYYO.http, nest.name);
      if (arg === undefined) {
        this._done(d.getStart(), `route ${d.getText()}`);
        return [`@${nest.name}()`];
      }
      if (Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg)) {
        const route = routePath(arg.getLiteralText());
        this._done(d.getStart(), `route ${d.getText()}`);
        return [route === '' ? `@${nest.name}()` : `@${nest.name}('${route}')`];
      }
      this._mark(
        method.getStart(),
        `${short(d.getText())}: one path per route; a method with several routes by hand`,
      );
      return [`@${nest.name}()`];
    }
    switch (nest.name) {
      case 'HttpCode':
        this._need(LEYYO.http, 'Status');
        this._done(d.getStart(), `${d.getText()} → @Status`);
        return [`@Status(${arg?.getText() ?? ''})`];
      case 'Version': {
        this._need(LEYYO.http, 'Version');
        const text = arg?.getText() ?? '';
        const version = /^['"](\d+)['"]$/.exec(text)?.[1] ?? text;
        return [`@Version(${version})`];
      }
      case 'ApiOperation': {
        const summary =
          arg !== undefined && Node.isObjectLiteralExpression(arg)
            ? arg.getProperty('summary')
            : undefined;
        if (summary !== undefined && Node.isPropertyAssignment(summary)) {
          this._need(LEYYO.doc, 'Summary');
          this._done(d.getStart(), `${short(d.getText())} → @Summary`);
          return [`@Summary(${summary.getInitializer()?.getText() ?? "''"})`];
        }
        return [];
      }
      case 'ApiTags':
        this._need(LEYYO.doc, 'Tag');
        this._done(d.getStart(), `${d.getText()} → @Tag`);
        return args.map((a) => `@Tag(${a.getText()})`);
      default:
        if (nest.module === NEST.swagger && /^Api\w*Response$/.test(nest.name)) {
          this._done(
            d.getStart(),
            `${short(d.getText())} dropped: the answers come from @Output and @Throws`,
          );
          return [];
        }
        this._mark(method.getStart(), this._pipelineMessage(d));
        return [];
    }
  }

  /** The mark of a decorator of the request pipeline or of another NestJS feature. */
  private _pipelineMessage(d: Decorator): string {
    const text = short(d.getText());
    switch (this._nest(d.getName())?.name ?? '') {
      case 'UseGuards':
        return `${text}: a check (defineCheck, leyyo g middleware <Name> --kind check) on the class or the method`;
      case 'UseInterceptors':
        return `${text}: an interceptor (defineInterceptor, leyyo g middleware <Name> --kind interceptor)`;
      case 'UsePipes':
        return `${text}: the fields of the input DTO cast and validate; a field pipe (definePipe) for the rest`;
      case 'UseFilters':
        return `${text}: an error class per case, or @ErrorFilter of @leyyo/server`;
      case 'SetMetadata':
        return `${text}: an own decorator (leyyo g decorator <Name>) read by the check`;
      case 'MessagePattern':
      case 'EventPattern':
        return `${text}: a listener of a broker host (leyyo g listener <Name>, leyyo/broker-mono)`;
      case 'Header':
      case 'Redirect':
      case 'Render':
      case 'Sse':
        return `${text}: set it on the answer by hand (the handler context, @EventStream for server-sent events)`;
      default:
        return `${text}: no conversion yet; by hand`;
    }
  }

  /**
   * The input of a route: its `@Input` decorator, the new parameter list and the statement that
   * gives the method body its old variables. A generated input DTO is written before the
   * controller. `undefined` when the parameters stay as they are (marked).
   */
  private _input(
    cls: ClassDeclaration,
    method: MethodDeclaration,
  ): { decorators: string[]; params: string[]; prologue: string | undefined } | undefined {
    const parts: InputPart[] = [];
    const wholes: InputPart[] = [];
    for (const p of method.getParameters()) {
      const part = this._inputPart(p);
      if (part === 'raw') {
        continue;
      }
      if (part === undefined) {
        this._keepDecorators(method);
        return undefined;
      }
      (part.key === undefined ? wholes : parts).push(part);
    }
    if (wholes.length > 1) {
      this._mark(
        method.getStart(),
        `${method.getName()}: one input DTO per route; merge ${wholes.map((w) => w.type ?? w.local).join(' and ')} into one`,
      );
      this._keepDecorators(method);
      return undefined;
    }
    const whole = wholes[0];
    if (parts.length === 0) {
      if (whole === undefined) {
        return { decorators: [], params: [], prologue: undefined };
      }
      this._need(LEYYO.core, 'Input');
      this._done(method.getStart(), `route ${method.getName()}: @Input(${whole.type ?? ''})`);
      return {
        decorators: [`@Input(${whole.type ?? ''})`],
        params: [`${whole.local}: ${whole.type ?? 'unknown'}`],
        prologue: undefined,
      };
    }
    const owner = (cls.getName() ?? '').replace(/Controller$/, '');
    const inputName = `${owner}${pascal(method.getName())}Input`;
    this._inputClass(cls, inputName, parts, whole);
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
    this._done(method.getStart(), `route ${method.getName()}: parameters → input DTO ${inputName}`);
    return {
      decorators: [`@Input(${inputName})`],
      params: [`${local}: ${inputName}`],
      prologue: `const { ${names.join(', ')} } = ${local};`,
    };
  }

  /** A route parameter as an input part; `'raw'` for one that is dropped (marked). */
  private _inputPart(p: ParameterDeclaration): InputPart | 'raw' | undefined {
    const [d, ...more] = p.getDecorators();
    const nest = d === undefined ? undefined : this._nest(d.getName());
    if (d === undefined || nest === undefined || more.length > 0) {
      this._mark(
        p.getStart(),
        `parameter ${short(p.getText())}: no source the converter knows; a field of the input DTO by hand`,
      );
      return 'raw';
    }
    if (RAW_PARAMS.has(nest.name)) {
      this._mark(
        p.getStart(),
        `parameter ${short(p.getText())}: read it from the handler context (the second argument, HandlerContext; CALL_REQUEST of @leyyo/core) or an @Upload field`,
      );
      return 'raw';
    }
    const source = PARAM_SOURCES[nest.name];
    if (source === undefined) {
      this._mark(
        p.getStart(),
        `parameter ${short(p.getText())}: a custom parameter decorator becomes an enricher (defineEnricher) and a field`,
      );
      return 'raw';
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
    for (const pipe of pipes) {
      const pipeName = (Node.isNewExpression(pipe) ? pipe.getExpression() : pipe).getText();
      const known = this._nest(pipeName)?.name ?? pipeName;
      if (known === 'ValidationPipe') {
        continue;
      }
      if (known in PARAM_PIPES) {
        pipeType = PARAM_PIPES[known];
        isUuid ||= known === 'ParseUUIDPipe';
      } else {
        this._mark(
          p.getStart(),
          `parameter ${short(p.getText())}: the pipe ${short(pipe.getText())} becomes a field pipe (definePipe) by hand`,
        );
      }
    }
    if (key === undefined && source === 'Header') {
      this._mark(
        p.getStart(),
        `parameter ${short(p.getText())}: one field per header (@Header('<name>'))`,
      );
      return 'raw';
    }
    if (key !== undefined && source !== 'Header' && !IDENTIFIER.test(key)) {
      this._mark(
        p.getStart(),
        `parameter ${short(p.getText())}: '${key}' is no field name; rename it`,
      );
      return undefined;
    }
    return {
      key: source === 'Header' ? p.getName() : key,
      source,
      local: p.getName(),
      type: p.getTypeNode()?.getText(),
      isOptional: p.hasQuestionToken() || p.getInitializer() !== undefined,
      initializer: p.getInitializer()?.getText(),
      pipeType,
      isUuid,
      ...(source === 'Header' && key !== undefined ? { header: key } : {}),
    };
  }

  /** Writes the input DTO of a route before its controller. */
  private _inputClass(
    cls: ClassDeclaration,
    name: string,
    parts: readonly InputPart[],
    whole: InputPart | undefined,
  ): void {
    const start = cls.getStart(true);
    const indent = this._edits.indentOf(start);
    const lines = [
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
    const name = prop.getName();
    const typeText = prop.getTypeNode()?.getText();
    let hint: string | undefined;
    let isOptional = prop.hasQuestionToken();
    let isInt = false;
    const rules: string[] = [];
    const kept: string[] = [];
    const marks: string[] = [];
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
        marks.push(`${short(d.getText())}: a rule of each item (.items(...)) by hand`);
        continue;
      }
      if (optionsObject?.getProperty('message') !== undefined) {
        marks.push(`${short(d.getText())}: its message goes to the language file of the rule`);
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
        marks.push(
          `${enumName}: register it with defineEnum(${enumName}, '${this._fqn(enumName)}') of @leyyo/core`,
        );
        continue;
      }
      if (SAME_NAMES.has(nest.name) && nest.module === NEST.transformer) {
        kept.push(`@${nest.name}(${args.map((a) => a.getText()).join(', ')})`);
        this._rebind(LEYYO.core, nest.name);
        continue;
      }
      if (nest.name === 'ApiProperty' || nest.name === 'ApiPropertyOptional') {
        isOptional ||= nest.name === 'ApiPropertyOptional';
        continue;
      }
      marks.push(
        `${short(d.getText())}: no rule of Leyyo the converter knows; a validator (defineValidator) or a pipe by hand`,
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
      marks.push(
        `${name}: the type ${typeText ?? '(none)'} has no @Field the converter knows; name its FQN in @Field('...')`,
      );
    }
    const decorators = [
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
    this._edits.replace(
      prop.getStart(),
      prop.getEnd(),
      [...decorators, declaration].join(`\n${indent}`),
    );
    for (const m of marks) {
      this._mark(prop.getStart(), m);
    }
    this._done(prop.getStart(), `field ${name}: ${decorators.join(' ') || '(no decorator)'}`);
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

  // ----- exceptions -----

  /** Renames the exceptions of NestJS to the errors of `@leyyo/core`, wherever they are used. */
  private _exceptions(): void {
    for (const id of this._sf.getDescendantsOfKind(SyntaxKind.Identifier)) {
      const nest = this._nest(id.getText());
      if (
        nest === undefined ||
        id.getFirstAncestorByKind(SyntaxKind.ImportDeclaration) !== undefined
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
      const line = id.getStart();
      if (isNew) {
        const args = parent.getArguments();
        const statement = id.getFirstAncestor((a) => Node.isStatement(a)) ?? id;
        if (args.length > 1) {
          this._mark(
            statement.getStart(),
            `${nest.name}: its options (cause, description, errorCode) become params of the error, or an error class of its own (leyyo g error <Name>)`,
          );
        } else if (args[0] !== undefined && Node.isObjectLiteralExpression(args[0])) {
          this._mark(
            statement.getStart(),
            `${nest.name}: the answer body becomes the params of the error; check the keys`,
          );
        }
      }
      this._done(line, `${nest.name} → ${mapped}`);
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
      this._mark(
        statement.getStart(),
        `${short(node.getText())}: the error class of its status (NotFoundError, ...) of @leyyo/core`,
      );
      this._kept.add('HttpException');
      this._kept.add('HttpStatus');
      return;
    }
    if (
      this._edits.replace(node.getStart(), node.getEnd(), `new ${mapped}(${message.getText()})`)
    ) {
      this._need(LEYYO.core, mapped);
      this._done(node.getStart(), `HttpException(${key}) → ${mapped}`);
    }
  }

  // ----- the entry point -----

  /** Writes the entry point (`main.ts`) of the application anew: the side effects and the start. */
  private _entry(): string {
    const create = this._sf
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((c) => c.getExpression().getText() === 'NestFactory.create');
    const moduleName = create?.getArguments()[0]?.getText();
    const moduleImport = this._sf
      .getImportDeclarations()
      .find((d) => d.getNamedImports().some((n) => n.getName() === moduleName));
    const marks: string[] = [];
    let port = '3000';
    let contextPath: string | undefined;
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
        this._done(s.getStart(), `${short(text)} → NodeHttpProvider .http({ port })`);
      } else if (method === 'setGlobalPrefix' && /^['"][^'"]*['"]$/.test(arg)) {
        contextPath = arg.slice(1, -1).replace(/^\/+/, '');
        this._done(s.getStart(), `${short(text)} → contextPath`);
      } else if (method === 'useGlobalPipes' && arg.includes('ValidationPipe')) {
        this._done(s.getStart(), `${short(text)} dropped: every input is cast and validated`);
      } else if (method === 'enableShutdownHooks') {
        this._done(
          s.getStart(),
          `${short(text)} dropped: the lifecycle always handles the signals`,
        );
      } else {
        marks.push(
          `${short(text)}: by hand (the providers of the areas, the server options, @leyyo/doc for Swagger)`,
        );
        this._todo(s.getStart(), marks.at(-1) ?? '', false);
      }
    }
    if (create === undefined) {
      marks.push(
        'NestFactory without create(...): write the start by hand (lifecycle.start() of @leyyo/core)',
      );
      this._todo(0, marks.at(-1) ?? '', false);
    }
    const imports = this._sf
      .getImportDeclarations()
      .filter((d) => d !== moduleImport && !isNestModule(d.getModuleSpecifierValue()))
      .map((d) => d.getText());
    const http =
      contextPath === undefined
        ? `{ port: ${port} }`
        : `{ port: ${port}, contextPath: '${contextPath}' }`;
    const lines = [
      '// The entry point: imports the application for its side effects (its controllers and services',
      '// join the container on import), attaches the HTTP server and starts the lifecycle.',
      ...imports,
      ...(moduleImport === undefined
        ? []
        : [`import '${moduleImport.getModuleSpecifierValue()}';`]),
      "import { lifecycle } from '@leyyo/core';",
      "import { NodeHttpProvider } from '@leyyo/server-node';",
      '',
      ...marks.map((m) => `// TODO(leyyo-convert): ${m}`),
      `NodeHttpProvider.create().http(${http}).attach();`,
      'await lifecycle.start();',
      '',
    ];
    this._done(
      create?.getStart() ?? 0,
      'entry point → lifecycle.start() with the NodeHttpProvider',
    );
    this._need(LEYYO.core, 'lifecycle');
    this._need(LEYYO.serverNode, 'NodeHttpProvider');
    return this._finish(lines.join('\n'));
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
    for (const name of this._rebound) {
      if (this._kept.has(name) && used.has(name)) {
        this._todo(
          0,
          `${name} is used both as the NestJS and as the Leyyo name in this file; finish the marked places first`,
          false,
        );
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
          // What is left for the marked places, on one line.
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
        spec.startsWith('.') &&
        named.length > 0 &&
        decl.getDefaultImport() === undefined &&
        named.every((n) => !used.has(n.getAliasNode()?.getText() ?? n.getName()))
      ) {
        decl.replaceWithText(`import '${spec}';`);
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
    return `${this._sf
      .getFullText()
      .replace(/\n{3,}/g, '\n\n')
      .trimEnd()}\n`;
  }

  /** Writes the `.ts` extension of every relative import, as Node.js resolves ES modules. */
  private _extensions(): void {
    const dir = path.dirname(this._sf.getFilePath());
    let count = 0;
    for (const decl of [...this._sf.getImportDeclarations(), ...this._sf.getExportDeclarations()]) {
      const spec = decl.getModuleSpecifierValue();
      if (spec === undefined || !spec.startsWith('.') || /\.(?:[cm]?[jt]s|json)$/.test(spec)) {
        continue;
      }
      const target = path.resolve(dir, spec);
      const fixed = fs.existsSync(`${target}.ts`)
        ? `${spec}.ts`
        : fs.existsSync(path.join(target, 'index.ts'))
          ? `${spec}/index.ts`
          : undefined;
      if (fixed !== undefined) {
        decl.setModuleSpecifier(fixed);
        count++;
      }
    }
    if (count > 0) {
      this.converted.push({
        file: this._rel,
        line: 1,
        what: `${String(count)} relative import(s) with the .ts extension`,
      });
    }
  }

  // ----- helpers -----

  /** Keeps the NestJS parameter decorators of a method or constructor that stays as it is. */
  private _keepDecorators(fn: MethodDeclaration | ConstructorDeclaration): void {
    for (const p of fn.getParameters()) {
      for (const d of p.getDecorators()) {
        this._kept.add(d.getName());
      }
    }
  }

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

  private _done(pos: number, what: string): void {
    this.converted.push({ file: this._rel, line: this._edits.lineOf(pos), what });
  }

  /** Marks the line of `pos` in the code and lists it in the report. */
  private _mark(pos: number, message: string): void {
    this._todo(pos, message, true);
  }

  private _todo(pos: number, message: string, isWritten: boolean): void {
    if (isWritten) {
      this._edits.todo(pos, message);
    }
    this.todos.push({ file: this._rel, line: this._edits.lineOf(pos), what: message });
  }
}
