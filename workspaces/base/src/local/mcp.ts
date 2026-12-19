import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { DeveloperError } from '@leyyo/core';
import {
  dependencyManifests,
  LIST_WORDS,
  listOf,
  readManifest,
  type Manifest,
} from '@leyyo/cli-manifest';
import { generate, generateKinds } from '../generate/generate.ts';
import { Workspace } from '../generate/workspace.ts';
import type { Shell } from '../shell.ts';
import { agentContext } from './agent-context.ts';
import { doctor } from './doctor.ts';
import { explain } from './explain.ts';
import { fillPackages } from './fill.ts';
import { CATALOG_PARTS, runtimeCatalog, type CatalogPart } from './runtime-catalog.ts';
import { packageSearch } from './search.ts';

/** The name the server gives itself to its clients. */
const SERVER_NAME = 'leyyo';

/** How many sections of the docs one question answers at most. */
const MAX_SECTIONS = 12;

/** How long one answered section may be: 6000 characters; a longer one is cut. */
const MAX_SECTION_CHARS = 6000;

/** The file of the developer's to-dos a local run writes (`developerTodos` of `@leyyo/core`). */
const TODO_FILE = '.TODO.md';

/** Where the tools work: the folder of the project, its root, the shell and the registries. */
export interface McpContext {
  /** The folder the server was started in. */
  readonly pwd: string;
  /** The root of the project (the git root, or the nearest folder with a package.json). */
  readonly root: string;
  readonly shell: Shell;
  /** The registries `leyyo_search` may name, by key. */
  readonly registries: Readonly<Record<string, string>>;
  /** The version of `@leyyo/cli`, given to the clients. */
  readonly version: string;
}

/** A tool of the server: its name, what it does, its JSON Schema and what it answers. */
export interface McpTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: 'object';
    readonly properties: Readonly<Record<string, unknown>>;
    readonly required?: readonly string[];
  };
  /** Whether it only reads: every tool but `leyyo_generate` without `isDryRun`. */
  readonly isReadOnly: boolean;
  /** Answers the call; a thrown error is answered as a failed call with its hint and fix. */
  call(ctx: McpContext, args: Readonly<Record<string, unknown>>): unknown;
}

/** A section of the `llms.md` of an installed package that matched the words of a question. */
export interface DocSection {
  readonly package: string;
  readonly version: string;
  /** The headings above it, from the top: `Guide > Overriding a library class`. */
  readonly heading: string;
  readonly text: string;
}

/**
 * `leyyo mcp` (cli-417, cli-438): an MCP server on stdio, so a coding agent asks the project
 * instead of guessing: the docs of the installed leyyo versions, what the packages define (FQNs,
 * decorators, routes, config keys, errors, ...), the manifests, the published packages, the
 * findings of `leyyo doctor` and `leyyo fill`, `leyyo explain`, the catalog of the running
 * application (its registry), the developer errors of the last run and the generators. It reads and answers the sources as they are now;
 * only `leyyo_generate` writes, and only what `leyyo generate` writes.
 */
export interface LeyyoMcp {
  /** The tools, in the order the clients list them. */
  readonly tools: readonly McpTool[];
  /** Answers a call of a tool as MCP does: its JSON as text, or a failed call with the reason. */
  call(ctx: McpContext, name: string, args: unknown): CallToolResult;
  /**
   * Serves the tools on `transport`; stdio when left out. On stdio, stdout carries only the
   * protocol: what the code writes to stdout (log lines) goes to stderr while it serves.
   */
  serve(ctx: McpContext, transport?: Transport): Promise<void>;
  /** The sections of the installed packages' `llms.md` that hold every word (case ignored). */
  docs(root: string, words: readonly string[]): DocSection[];
  /**
   * The `.TODO.md` files of the last local runs (`g:tdo.1.2`): in `pwd`, at the root and in the
   * workspaces of a monorepo, with their text; empty when none exists.
   */
  todos(pwd: string, root: string): { readonly file: string; readonly text: string }[];
}

class LeyyoMcpImpl implements LeyyoMcp {
  readonly tools: readonly McpTool[] = [
    {
      name: 'leyyo_docs',
      description:
        'Searches the docs (dist/llms.md) of the @leyyo packages installed in the project, the versions it really uses; answers the sections that hold every word. Ask this before writing leyyo code.',
      inputSchema: {
        type: 'object',
        properties: {
          words: { type: 'array', items: { type: 'string' }, description: 'The words to find.' },
        },
        required: ['words'],
      },
      isReadOnly: true,
      call: (ctx, args) => this.docs(ctx.root, this._words(args)),
    },
    {
      name: 'leyyo_list',
      description: `Lists what the packages of the project define, read from their sources: one of ${LIST_WORDS.join(', ')}. Each row carries the FQN, the file and the line; with deps the installed leyyo dependencies are listed too (their decorators, validators, pipes, config sections...).`,
      inputSchema: {
        type: 'object',
        properties: {
          word: { type: 'string', enum: [...LIST_WORDS] },
          workspace: {
            type: 'string',
            description: 'A workspace folder; every one when left out.',
          },
          deps: { type: 'boolean', description: 'Also the installed dependencies.' },
        },
        required: ['word'],
      },
      isReadOnly: true,
      call: (ctx, args) => {
        const word = this._string(args, 'word', true);
        const dirs = this._dirs(ctx.pwd, this._string(args, 'workspace', false));
        const manifests = this._manifests(dirs, args['deps'] === true);
        const listing = listOf(word, manifests);
        if (listing === undefined) {
          throw this._argument('word', `one of ${LIST_WORDS.join(', ')}`);
        }
        return listing.rows.map((r) =>
          Object.fromEntries(listing.columns.map((c, i) => [c, r[i] ?? ''])),
        );
      },
    },
    {
      name: 'leyyo_manifest',
      description:
        'The manifests of the packages of the project, read from their sources: every exported decorator, class, DTO, config section, error, contract and literal with its kind, FQN, file and fields.',
      inputSchema: {
        type: 'object',
        properties: {
          workspace: {
            type: 'string',
            description: 'A workspace folder; every one when left out.',
          },
        },
      },
      isReadOnly: true,
      call: (ctx, args) =>
        this._dirs(ctx.pwd, this._string(args, 'workspace', false)).map((d) => readManifest(d)),
    },
    {
      name: 'leyyo_search',
      description:
        'Finds what the published @leyyo packages define (drivers, validators, pipes, literals, errors, config sections, ...) in their manifests on the registry, with the package that installs it (leyyo add <package>) and its page on the site.',
      inputSchema: {
        type: 'object',
        properties: {
          words: { type: 'array', items: { type: 'string' } },
          kind: {
            type: 'string',
            description: 'driver, validator, pipe, literal, error, config...',
          },
          registry: { type: 'string', description: 'A registry key; npm’s own when left out.' },
        },
        required: ['words'],
      },
      isReadOnly: true,
      call: (ctx, args) => {
        const kind = this._string(args, 'kind', false);
        const key = this._string(args, 'registry', false);
        const registry = key === undefined ? undefined : ctx.registries[key];
        if (key !== undefined && registry === undefined) {
          throw new DeveloperError('leyyo.cli.unknown-registry', `No registry ${key}`, {
            registry: key,
            known: Object.keys(ctx.registries),
            hint: 'registry takes a registry key, not a URL.',
            fix: `Use one of: ${Object.keys(ctx.registries).join(', ')}.`,
          });
        }
        return packageSearch.find(ctx.shell, ctx.pwd, this._words(args), {
          ...(kind === undefined ? {} : { kind }),
          ...(registry === undefined ? {} : { registry }),
        });
      },
    },
    {
      name: 'leyyo_doctor',
      description:
        'The findings of leyyo doctor on the project, as JSON, without fixing anything: scripts, configs, rules of the sources, fields to fill and redundant validators. Run leyyo doctor --fix in a shell to fix the fixable ones.',
      inputSchema: { type: 'object', properties: {} },
      isReadOnly: true,
      call: (ctx) => doctor(ctx.root).problems,
    },
    {
      name: 'leyyo_fill',
      description:
        'What leyyo fill would write, as JSON, without writing: the empty @Field / @Input / @Output arguments it fills from the TypeScript types, the written ones that do not fit them, and the problems. Run leyyo fill in a shell to write them.',
      inputSchema: {
        type: 'object',
        properties: {
          workspace: {
            type: 'string',
            description: 'A workspace folder; every one when left out.',
          },
        },
      },
      isReadOnly: true,
      call: (ctx, args) =>
        fillPackages(this._dirs(ctx.pwd, this._string(args, 'workspace', false)), ctx.pwd, {}),
    },
    {
      name: 'leyyo_explain',
      description:
        'What applies to a handler (Class.method), a class (its name or FQN) or a field (Type.field) of the built application: its middleware, checks, pipes and options with the places they are written. Starts the application in its bootstrap stage (nothing serves); build it first, or pass build.',
      inputSchema: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description: 'OrdersController.create, OrderService, OrderDto.total',
          },
          workspace: {
            type: 'string',
            description: 'The application when the project has several.',
          },
          build: { type: 'boolean', description: 'Builds the application first.' },
        },
        required: ['target'],
      },
      isReadOnly: true,
      call: (ctx, args) => {
        const workspace = this._string(args, 'workspace', false);
        return explain(ctx.shell, ctx.root, this._string(args, 'target', true), {
          ...(workspace === undefined ? {} : { workspace }),
          isBuild: args['build'] === true,
        });
      },
    },
    {
      name: 'leyyo_catalog',
      description:
        'What the built application defines when it runs, read from its registry (not from the sources): its decorators with category, targets, repeat, inherit, tags, aliases and conflicts (those a helper makes at run time too), its stereotypes with what carries each, or every FQN of the loaded modules. Starts the application in its bootstrap stage (nothing serves); build it first, or pass build. leyyo_list reads the same from the sources without running anything.',
      inputSchema: {
        type: 'object',
        properties: {
          part: { type: 'string', enum: [...CATALOG_PARTS] },
          contains: {
            type: 'string',
            description:
              'Only what holds this text in its FQN, name, kind, category or tags (case ignored).',
          },
          workspace: {
            type: 'string',
            description: 'The application when the project has several.',
          },
          build: { type: 'boolean', description: 'Builds the application first.' },
        },
        required: ['part'],
      },
      isReadOnly: true,
      call: (ctx, args) => {
        const part = this._string(args, 'part', true);
        if (!(CATALOG_PARTS as readonly string[]).includes(part)) {
          throw new DeveloperError('leyyo.cli.catalog.unknown-part', `No catalog part ${part}`, {
            part,
            parts: [...CATALOG_PARTS],
            hint: 'The catalog of the running application has its decorators, its stereotypes and its FQNs.',
            fix: `Ask for one of them: ${CATALOG_PARTS.join(', ')}.`,
          });
        }
        const workspace = this._string(args, 'workspace', false);
        const catalog = runtimeCatalog.read(ctx.shell, ctx.root, {
          ...(workspace === undefined ? {} : { workspace }),
          isBuild: args['build'] === true,
        });
        return runtimeCatalog.part(
          catalog,
          part as CatalogPart,
          this._string(args, 'contains', false),
        );
      },
    },
    {
      name: 'leyyo_todos',
      description:
        'The developer errors of the last local run with their hint and fix: the .TODO.md the application writes where it runs (a missing type record, permission or setup). Empty when the last run found none.',
      inputSchema: { type: 'object', properties: {} },
      isReadOnly: true,
      call: (ctx) => this.todos(ctx.pwd, ctx.root),
    },
    {
      name: 'leyyo_generate',
      description: `Writes the files of a kind as leyyo generate does: the file, its export, its texts and a test; nothing is overwritten. Kinds: ${Object.entries(
        generateKinds(),
      )
        .map(([k, d]) => `${k} (${d})`)
        .join('; ')}.`,
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: Object.keys(generateKinds()) },
          name: { type: 'string', description: 'The name of the new class (PascalCase).' },
          workspace: { type: 'string', description: 'The workspace at a monorepo root.' },
          flags: {
            type: 'object',
            additionalProperties: { type: 'string' },
            description:
              'The flags of the kind, as leyyo generate takes them: { "parent": "conflict" }.',
          },
          isDryRun: { type: 'boolean', description: 'Only answer the files; write nothing.' },
        },
        required: ['kind', 'name'],
      },
      isReadOnly: false,
      call: (ctx, args) => {
        const workspace = this._string(args, 'workspace', false);
        const flags = this._flags(args);
        return generate(
          ctx.pwd,
          this._string(args, 'kind', true),
          this._string(args, 'name', true),
          {
            flags: workspace === undefined ? flags : { ...flags, workspace },
            isDryRun: args['isDryRun'] === true,
            shell: ctx.shell,
          },
        );
      },
    },
  ];

  call(ctx: McpContext, name: string, args: unknown): CallToolResult {
    const tool = this.tools.find((t) => t.name === name);
    try {
      if (tool === undefined) {
        throw new DeveloperError('leyyo.cli.mcp.unknown-tool', `There is no tool ${name}`, {
          tool: name,
          tools: this.tools.map((t) => t.name),
          hint: 'leyyo mcp serves only the tools it lists.',
          fix: 'Call one of the listed tools.',
        });
      }
      const given =
        typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {};
      return {
        content: [{ type: 'text', text: JSON.stringify(tool.call(ctx, given) ?? null, null, 2) }],
      };
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: this._reason(e) }] };
    }
  }

  async serve(ctx: McpContext, transport?: Transport): Promise<void> {
    // The tools carry JSON Schemas, not zod schemas (zod.1.2), so they go on the protocol
    // server under McpServer, as the SDK allows for tools it does not register itself.
    const { server } = new McpServer(
      { name: SERVER_NAME, version: ctx.version },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: this.tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: { ...t.inputSchema, required: [...(t.inputSchema.required ?? [])] },
        annotations: { readOnlyHint: t.isReadOnly, destructiveHint: false },
      })),
    }));
    server.setRequestHandler(CallToolRequestSchema, (request) =>
      this.call(ctx, request.params.name, request.params.arguments),
    );
    if (transport !== undefined) {
      await server.connect(transport);
      return;
    }
    // stdout is the protocol's: log lines of the tools go to stderr while the server runs.
    const write = process.stdout.write.bind(process.stdout);
    const out = new Writable({
      write: (chunk: Buffer | string, _encoding, done) => {
        write(chunk, (e) => {
          done(e ?? undefined);
        });
      },
    });
    process.stdout.write = process.stderr.write.bind(process.stderr);
    const closed = new Promise<void>((resolve) => {
      server.onclose = () => {
        resolve();
      };
    });
    // The client ends the session by closing stdin; the stdio transport does not notice it.
    process.stdin.once('end', () => {
      void server.close();
    });
    await server.connect(new StdioServerTransport(process.stdin, out));
    await closed;
    process.stdout.write = write;
  }

  docs(root: string, words: readonly string[]): DocSection[] {
    const wanted = words.map((w) => w.toLowerCase()).filter((w) => w !== '');
    const found: DocSection[] = [];
    for (const doc of agentContext.docs(root)) {
      const text = fs.readFileSync(path.join(root, doc.file), 'utf8');
      for (const section of this._sections(text)) {
        const lower = `${section.heading}\n${section.text}`.toLowerCase();
        if (wanted.length > 0 && wanted.every((w) => lower.includes(w))) {
          found.push({
            package: doc.name,
            version: doc.version,
            heading: section.heading,
            text:
              section.text.length > MAX_SECTION_CHARS
                ? `${section.text.slice(0, MAX_SECTION_CHARS)}\n…`
                : section.text,
          });
        }
      }
    }
    // The sections whose heading holds a word come first.
    const rank = (s: DocSection): number =>
      wanted.some((w) => s.heading.toLowerCase().includes(w)) ? 0 : 1;
    return found.sort((a, b) => rank(a) - rank(b)).slice(0, MAX_SECTIONS);
  }

  todos(pwd: string, root: string): { readonly file: string; readonly text: string }[] {
    let workspaces: readonly string[] = [];
    try {
      const top = Workspace.root(root);
      workspaces = top.workspaces.map((w) => path.join(top.dir, w));
    } catch {
      // A single package: only its own folder.
    }
    const dirs = [...new Set([pwd, root, ...workspaces].map((d) => path.resolve(d)))];
    return dirs
      .map((d) => path.join(d, TODO_FILE))
      .filter((f) => fs.existsSync(f))
      .map((f) => ({
        file: path.relative(root, f) || TODO_FILE,
        text: fs.readFileSync(f, 'utf8'),
      }));
  }

  /** The sections of a Markdown text by its headings (outside code blocks), with their path. */
  private _sections(text: string): { heading: string; text: string }[] {
    const sections: { heading: string; text: string }[] = [];
    const path: string[] = [];
    let lines: string[] = [];
    let isCode = false;
    const flush = (): void => {
      const body = lines.join('\n').trim();
      if (body !== '' && path.length > 0) {
        sections.push({ heading: path.filter((p) => p !== '').join(' > '), text: body });
      }
      lines = [];
    };
    for (const line of text.split('\n')) {
      if (line.startsWith('```')) {
        isCode = !isCode;
      }
      const match = isCode ? null : /^(#{1,4})\s+(.*)$/.exec(line);
      if (match === null) {
        lines.push(line);
        continue;
      }
      flush();
      const level = (match[1] ?? '#').length;
      path.length = level - 1;
      for (let at = 0; at < level - 1; at++) {
        path[at] ??= '';
      }
      path[level - 1] = (match[2] ?? '').trim();
    }
    flush();
    return sections;
  }

  /** The package folders of `workspace`, or of every workspace at a monorepo root. */
  private _dirs(pwd: string, workspace: string | undefined): string[] {
    let dirs: string[];
    try {
      dirs = [Workspace.find(pwd, workspace).dir];
    } catch (e) {
      if (workspace !== undefined) {
        throw e;
      }
      const root = Workspace.root(pwd);
      dirs = root.workspaces.map((w) => path.join(root.dir, w));
    }
    return dirs.filter((d) => fs.existsSync(path.join(d, 'src')));
  }

  private _manifests(dirs: readonly string[], shouldIncludeDeps: boolean): Manifest[] {
    const byName = new Map<string, Manifest>();
    for (const manifest of dirs.map((d) => readManifest(d))) {
      byName.set(manifest.package.name, manifest);
    }
    if (shouldIncludeDeps) {
      for (const dep of dirs.flatMap((d) => dependencyManifests(d))) {
        if (!byName.has(dep.package.name)) {
          byName.set(dep.package.name, dep);
        }
      }
    }
    return [...byName.values()];
  }

  private _string(args: Readonly<Record<string, unknown>>, key: string, isRequired: true): string;
  private _string(
    args: Readonly<Record<string, unknown>>,
    key: string,
    isRequired: false,
  ): string | undefined;
  private _string(
    args: Readonly<Record<string, unknown>>,
    key: string,
    isRequired: boolean,
  ): string | undefined {
    const value = args[key];
    if (typeof value === 'string' && value !== '') {
      return value;
    }
    if (value === undefined && !isRequired) {
      return undefined;
    }
    throw this._argument(key, 'a non-empty string');
  }

  /** The words of a question: an array of strings, or one string split at spaces. */
  private _words(args: Readonly<Record<string, unknown>>): string[] {
    const value = args['words'];
    const words =
      typeof value === 'string'
        ? value.split(/\s+/)
        : Array.isArray(value) && value.every((w) => typeof w === 'string')
          ? value
          : undefined;
    if (words === undefined || words.every((w) => w.trim() === '')) {
      throw this._argument('words', 'an array of words');
    }
    return words;
  }

  private _flags(args: Readonly<Record<string, unknown>>): Record<string, string> {
    const value = args['flags'];
    if (value === undefined) {
      return {};
    }
    if (
      typeof value !== 'object' ||
      value === null ||
      Object.values(value).some((v) => typeof v !== 'string')
    ) {
      throw this._argument('flags', 'an object of strings');
    }
    return value as Record<string, string>;
  }

  private _argument(key: string, expected: string): DeveloperError {
    return new DeveloperError('leyyo.cli.mcp.argument', `The argument ${key} must be ${expected}`, {
      argument: key,
      expected,
      hint: 'The tools of leyyo mcp take the arguments their input schema lists.',
      fix: `Call the tool again with ${key} as ${expected}.`,
    });
  }

  /** The text of a failed call: the message, with the hint and the fix of a leyyo error. */
  private _reason(e: unknown): string {
    const message = e instanceof Error ? e.message : String(e);
    const params = (e as { params?: Record<string, unknown> } | undefined)?.params ?? {};
    return [
      message,
      typeof params['hint'] === 'string' ? `hint: ${params['hint']}` : undefined,
      typeof params['fix'] === 'string' ? `fix: ${params['fix']}` : undefined,
    ]
      .filter((l) => l !== undefined)
      .join('\n');
  }
}

/** `leyyo mcp`. */
export const leyyoMcp: LeyyoMcp = new LeyyoMcpImpl();
