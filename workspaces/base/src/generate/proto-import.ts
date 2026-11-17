import { DeveloperError } from '@leyyo/core';
import { addTest, fqnImport, needs, type KindInput } from './kind.ts';
import { camelOf, kebabOf, pascalOf, wordsOf } from './names.ts';
import { valueKinds } from './value.kinds.ts';

/**
 * A field of a message, as `buf build` writes it (JSON of `FieldDescriptorProto`).
 * @see Protocol Buffers (proto3)
 */
interface FieldJson {
  readonly name: string;
  readonly jsonName?: string;
  readonly number: number;
  readonly label?: string;
  readonly type: string;
  readonly typeName?: string;
  readonly oneofIndex?: number;
  readonly proto3Optional?: boolean;
}

/** A message, as `buf build` writes it. */
interface MessageJson {
  readonly name: string;
  readonly field?: readonly FieldJson[];
  readonly nestedType?: readonly MessageJson[];
  readonly enumType?: readonly EnumJson[];
  readonly options?: { readonly mapEntry?: boolean };
}

/** An enum, as `buf build` writes it. */
interface EnumJson {
  readonly name: string;
  readonly value?: readonly { readonly name: string; readonly number: number }[];
}

/** A method, as `buf build` writes it. */
interface MethodJson {
  readonly name: string;
  readonly inputType: string;
  readonly outputType: string;
  readonly clientStreaming?: boolean;
  readonly serverStreaming?: boolean;
}

/** A file, as `buf build` writes it. */
interface FileJson {
  readonly name: string;
  readonly package?: string;
  readonly messageType?: readonly MessageJson[];
  readonly enumType?: readonly EnumJson[];
  readonly service?: readonly { readonly name: string; readonly method?: readonly MethodJson[] }[];
}

/** The leyyo type of a field, its TypeScript type and what it needs imported. */
interface FieldType {
  readonly leyyo: string;
  readonly ts: string;
  readonly imports: readonly {
    readonly name: string;
    readonly file: string;
    readonly isType: boolean;
  }[];
}

const EMPTY = '.google.protobuf.Empty';
const TIMESTAMP = '.google.protobuf.Timestamp';
const INTEGERS = new Set([
  'TYPE_INT32',
  'TYPE_INT64',
  'TYPE_UINT32',
  'TYPE_UINT64',
  'TYPE_SINT32',
  'TYPE_SINT64',
  'TYPE_FIXED32',
  'TYPE_FIXED64',
  'TYPE_SFIXED32',
  'TYPE_SFIXED64',
]);

/**
 * Writes a Leyyo contract bound to the service of another `.proto`: a DTO per message, a literal
 * per enum, and the `@GrpcApi` class with its `@Rpc` methods, for `leyyo generate grpc-api Order
 * --from-proto proto/orders/v1/order_service.proto --service-from gen/orders/v1/order_service_pb.ts`.
 */
export interface ProtoImport {
  /** Writes the files of the contract; the `.proto` is read with `buf build`. */
  run(input: KindInput): void;
}

class ProtoImportImpl implements ProtoImport {
  run(input: KindInput): void {
    const from = input.options['from-proto'] ?? '';
    const serviceFrom = input.options['service-from'];
    if (serviceFrom === undefined) {
      throw new DeveloperError(
        'leyyo.cli.generate.no-service',
        'A contract of another .proto needs its generated service: --service-from gen/order_pb.ts',
        {
          hint: 'The contract stands for the service protobuf-es generated from the .proto (leyyo proto); --service-from is its file in src.',
          fix: `Give it: leyyo generate grpc-api ${input.name} --from-proto ${from} --service-from gen/orders/v1/order_service_pb.ts`,
        },
      );
    }
    if (input.shell === undefined) {
      throw new DeveloperError('leyyo.cli.generate.no-shell', 'buf cannot run here', {
        hint: 'The .proto is read with buf build, which needs the shell of the command line.',
        fix: 'Run it from the leyyo command line: leyyo generate grpc-api ...',
      });
    }
    const text = input.shell.capture(
      'npx',
      ['buf', 'build', '--path', from, '-o', '-#format=json'],
      input.workspace.dir,
    );
    const files = (JSON.parse(text) as { readonly file?: readonly FileJson[] }).file ?? [];
    const file = files.find((f) => from.endsWith(f.name));
    const service = file?.service?.find(
      (s) => input.options['service'] === undefined || s.name === input.options['service'],
    );
    if (file === undefined || service === undefined) {
      throw new DeveloperError('leyyo.cli.generate.no-service', `No service in ${from}`, {
        file: from,
        hint: 'The contract is made of a service of the .proto; buf found none in the file (or none of --service).',
        fix: 'Give the .proto that declares the service, and --service <Name> when it has several.',
      });
    }
    new ProtoWriter(input, files, file, serviceFrom).write(service);
  }
}

/** Writes the files of one service; one writer per run. */
class ProtoWriter {
  private readonly _input: KindInput;
  private readonly _messages = new Map<string, MessageJson>();
  private readonly _enums = new Map<string, EnumJson>();
  /** The DTO class of each message written, by full name (`.orders.v1.Order`). */
  private readonly _dtos = new Map<string, { readonly cls: string; readonly file: string }>();
  private readonly _literals = new Map<string, { readonly type: string; readonly file: string }>();
  private readonly _file: FileJson;
  private readonly _serviceFrom: string;
  private readonly _dir: string;

  constructor(input: KindInput, files: readonly FileJson[], file: FileJson, serviceFrom: string) {
    this._input = input;
    this._file = file;
    this._serviceFrom = serviceFrom;
    this._dir = input.options['dir'] ?? kebabOf(wordsOf(input.name));
    for (const f of files) {
      const prefix = f.package === undefined || f.package === '' ? '' : `.${f.package}`;
      this._index(prefix, f.messageType ?? [], f.enumType ?? []);
    }
  }

  write(service: { readonly name: string; readonly method?: readonly MethodJson[] }): void {
    const input = this._input;
    const methods = service.method ?? [];
    const cls = `${pascalOf(wordsOf(input.name))}GrpcApi`;
    const file = input.workspace.src(`${kebabOf(wordsOf(input.name))}.grpc-api.ts`);
    const imports = new Map<string, Set<string>>();
    const use = (name: string, from: string): void => {
      const set = imports.get(from) ?? new Set<string>();
      set.add(name);
      imports.set(from, set);
    };
    const members = methods.map((m) => {
      const isClientStream = m.clientStreaming === true;
      const isServerStream = m.serverStreaming === true;
      const stream =
        isClientStream && isServerStream
          ? 'bidi'
          : isServerStream
            ? 'server'
            : isClientStream
              ? 'client'
              : undefined;
      const lines = [`  @Rpc(${stream === undefined ? '' : `{ stream: '${stream}' }`})`];
      let inType = 'unknown';
      let outType = 'void';
      if (m.inputType !== EMPTY) {
        const dto = this._dto(m.inputType);
        use(dto.cls, dto.file);
        lines.push(`  @Input(${dto.cls})`);
        inType = dto.cls;
      }
      if (m.outputType !== EMPTY) {
        const dto = this._dto(m.outputType);
        use(dto.cls, dto.file);
        lines.push(`  @Output(${dto.cls})`);
        outType = dto.cls;
      }
      const member = camelOf(wordsOf(m.name));
      const input2 = isClientStream ? `AsyncIterable<${inType}>` : inType;
      const output = isServerStream ? `AsyncIterable<${outType}>` : `Promise<${outType}>`;
      lines.push(
        `  ${member}(input: ${input2}): ${output} {`,
        '    return rpcContract(input);',
        '  }',
      );
      return lines.join('\n');
    });
    const fullName = `${this._file.package ?? ''}.${service.name}`.replace(/^\./, '');
    const serviceFile = input.workspace.src(this._serviceFrom);
    if (!input.draft.exists(serviceFile)) {
      input.notes.push(`${this._serviceFrom} is not in src yet; generate it with leyyo proto`);
    }
    const hasIo = methods.some((m) => m.inputType !== EMPTY || m.outputType !== EMPTY);
    const content = [
      ...(hasIo ? [`import { Input, Output } from '@leyyo/core';`] : []),
      `import { GrpcApi, Rpc, rpcContract } from '@leyyo/grpc';`,
      `import { ${service.name} } from '${input.workspace.specifier(file, serviceFile)}';`,
      ...[...imports].map(
        ([from, names]) =>
          `import { ${[...names].sort().join(', ')} } from '${input.workspace.specifier(file, from)}';`,
      ),
      '',
      '/**',
      ` * ${fullName} of ${this._file.name}, as a Leyyo contract: its DTOs are the messages of the`,
      ' * generated service as they are. Generated by leyyo generate grpc-api --from-proto; write it',
      ' * again when the .proto changes.',
      ' */',
      `@GrpcApi('${fullName}', { service: ${service.name} })`,
      members.length === 0
        ? `export class ${cls} {}`
        : [`export class ${cls} {`, members.join('\n\n'), '}'].join('\n'),
      '',
    ];
    input.draft.create(file, content.join('\n'));
    input.workspace.addExport(input.draft, file, [cls]);
    addTest(
      input,
      file,
      cls,
      [
        `import { grpcContract } from '@leyyo/grpc';`,
        `import { ${service.name} } from '<rel:${serviceFile}>';`,
        `import { ${cls} } from '<self>';`,
      ],
      [
        [
          'stands for the generated service',
          [`assert.equal(grpcContract.viewOf(${cls}).service, ${service.name});`],
        ],
      ],
    );
    needs(input, '@leyyo/grpc');
  }

  /** Every message and enum of a file by its full name, nested ones too. */
  private _index(
    prefix: string,
    messages: readonly MessageJson[],
    enums: readonly EnumJson[],
  ): void {
    for (const e of enums) {
      this._enums.set(`${prefix}.${e.name}`, e);
    }
    for (const m of messages) {
      const name = `${prefix}.${m.name}`;
      this._messages.set(name, m);
      this._index(name, m.nestedType ?? [], m.enumType ?? []);
    }
  }

  /** The DTO of a message, written once. */
  private _dto(fullName: string): { readonly cls: string; readonly file: string } {
    const known = this._dtos.get(fullName);
    if (known !== undefined) {
      return known;
    }
    const message = this._messages.get(fullName);
    if (message === undefined) {
      throw new DeveloperError(
        'leyyo.cli.generate.unknown-type',
        `${fullName} is not in the .proto`,
        {
          type: fullName,
          hint: 'A message the service uses must be in the .proto or one of its imports, as buf builds them.',
          fix: 'Check the imports of the .proto (buf build reads them), or the --from-proto path.',
        },
      );
    }
    const words = this._wordsOf(fullName);
    const cls = `${pascalOf(words)}Dto`;
    const input = this._input;
    const file = input.workspace.src(this._dir, `${kebabOf(words)}.dto.ts`);
    const entry = { cls, file };
    this._dtos.set(fullName, entry);
    const imports = new Map<string, Set<string>>();
    const typeImports = new Map<string, Set<string>>();
    const lines: string[] = [];
    for (const field of message.field ?? []) {
      const type = this._typeOf(field, fullName);
      for (const i of type.imports) {
        const into = i.isType ? typeImports : imports;
        const set = into.get(i.file) ?? new Set<string>();
        set.add(i.name);
        into.set(i.file, set);
      }
      const isOptional = field.proto3Optional === true || field.oneofIndex !== undefined;
      const local = field.jsonName ?? camelOf(wordsOf(field.name));
      const leyyo = isOptional ? `${type.leyyo} | undefined` : type.leyyo;
      lines.push(
        isOptional
          ? `  @Field('${leyyo}') ${local}?: ${type.ts};`
          : `  @Field('${leyyo}') ${local}!: ${type.ts};`,
      );
    }
    const own = (from: string): boolean => from === file;
    const content = [
      `import { Dto, ${lines.length === 0 ? '' : 'Field, '}Fqn } from '@leyyo/core';`,
      fqnImport(input, file),
      ...[...imports]
        .filter(([from]) => !own(from))
        .map(
          ([from, names]) =>
            `import { ${[...names].sort().join(', ')} } from '${input.workspace.specifier(file, from)}';`,
        ),
      ...[...typeImports].map(
        ([from, names]) =>
          `import type { ${[...names].sort().join(', ')} } from '${input.workspace.specifier(file, from)}';`,
      ),
      '',
      `/** ${fullName.slice(1)} of the .proto. */`,
      '@Fqn(FQN)',
      '@Dto()',
      lines.length === 0
        ? `export class ${cls} {}`
        : [`export class ${cls} {`, ...lines, '}'].join('\n'),
      '',
    ];
    input.draft.create(file, content.join('\n'));
    input.workspace.addExport(input.draft, file, [cls]);
    return entry;
  }

  /** The leyyo type of a field. */
  private _typeOf(field: FieldJson, owner: string): FieldType {
    const prefix = this._input.workspace.fqnPrefix(this._input.draft);
    // A map is a list of its entry messages; the entry gets no DTO of its own.
    if (field.label === 'LABEL_REPEATED' && field.type === 'TYPE_MESSAGE') {
      const entry = this._messages.get(field.typeName ?? '');
      if (entry?.options?.mapEntry === true) {
        const [key, value] = entry.field ?? [];
        if (key?.type !== 'TYPE_STRING' || value === undefined) {
          this._input.notes.push(
            `${owner.slice(1)}.${field.name}: a map without text keys is unknown`,
          );
          return { leyyo: 'unknown', ts: 'unknown', imports: [] };
        }
        const inner = this._itemOf(value, owner, prefix);
        return {
          leyyo: `Map<leyyo.core.PlainText, ${inner.leyyo}>`,
          ts: `Record<string, ${inner.ts}>`,
          imports: inner.imports,
        };
      }
    }
    const item = this._itemOf(field, owner, prefix);
    return field.label === 'LABEL_REPEATED'
      ? { leyyo: `List<${item.leyyo}>`, ts: `${item.ts}[]`, imports: item.imports }
      : item;
  }

  /** The leyyo type of one value of a field. */
  private _itemOf(field: FieldJson, owner: string, prefix: string): FieldType {
    if (INTEGERS.has(field.type)) {
      return { leyyo: 'leyyo.core.Integer', ts: 'number', imports: [] };
    }
    switch (field.type) {
      case 'TYPE_STRING':
        return { leyyo: 'leyyo.core.PlainText', ts: 'string', imports: [] };
      case 'TYPE_BOOL':
        return { leyyo: 'boolean', ts: 'boolean', imports: [] };
      case 'TYPE_DOUBLE':
      case 'TYPE_FLOAT':
        return { leyyo: 'number', ts: 'number', imports: [] };
      case 'TYPE_ENUM': {
        const literal = this._literal(field.typeName ?? '');
        return {
          leyyo: `${prefix}.${literal.type}`,
          ts: literal.type,
          imports: [{ name: literal.type, file: literal.file, isType: true }],
        };
      }
      case 'TYPE_MESSAGE': {
        if (field.typeName === TIMESTAMP) {
          return { leyyo: 'date', ts: 'Date', imports: [] };
        }
        if (field.typeName?.startsWith('.google.protobuf.') === true) {
          this._input.notes.push(
            `${owner.slice(1)}.${field.name}: ${field.typeName.slice(1)} is unknown in the DTO`,
          );
          return { leyyo: 'unknown', ts: 'unknown', imports: [] };
        }
        const dto = this._dto(field.typeName ?? '');
        return {
          leyyo: `${prefix}.${dto.cls}`,
          ts: dto.cls,
          imports: [{ name: dto.cls, file: dto.file, isType: false }],
        };
      }
      default:
        // bytes stay bytes (a Uint8Array) in the DTO.
        return { leyyo: 'unknown', ts: 'Uint8Array', imports: [] };
    }
  }

  /** The literal of an enum, written once: its values without the enum's prefix, kebab-case. */
  private _literal(fullName: string): { readonly type: string; readonly file: string } {
    const known = this._literals.get(fullName);
    if (known !== undefined) {
      return known;
    }
    const e = this._enums.get(fullName);
    const words = this._wordsOf(fullName);
    const type = pascalOf(words);
    const prefix = `${(e?.name ?? type).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase()}_`;
    const values = (e?.value ?? [])
      .filter((v) => v.number !== 0)
      .map((v) => (v.name.startsWith(prefix) ? v.name.slice(prefix.length) : v.name))
      .map((v) => v.toLowerCase().replace(/_/g, '-'));
    valueKinds['literal']?.run({
      ...this._input,
      name: type,
      options: { values: values.join(','), dir: this._dir },
    });
    const entry = { type, file: this._input.workspace.src(this._dir, `${kebabOf(words)}.ts`) };
    this._literals.set(fullName, entry);
    return entry;
  }

  /** The words of a type's name below the package, nested names joined: `Order.Item` → order, item. */
  private _wordsOf(fullName: string): string[] {
    const pkg = this._file.package ?? '';
    const below =
      pkg !== '' && fullName.startsWith(`.${pkg}.`)
        ? fullName.slice(pkg.length + 2)
        : fullName.slice(1);
    return below.split('.').flatMap((part) => wordsOf(part));
  }
}

/** Writes a Leyyo contract bound to the service of another `.proto`. */
export const protoImport: ProtoImport = new ProtoImportImpl();
