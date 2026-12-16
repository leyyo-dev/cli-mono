import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError } from '@leyyo/core';
import type { Shell } from '../shell.ts';

/**
 * The `buf.yaml` of a `{name}-contracts` package (leyyo rule `mon.2.2.7`): the module `proto`,
 * protovalidate as a dependency, buf's `STANDARD` lint with the comments of services, methods,
 * messages and enums, without the three rules that ask for a message per request and response.
 */
const BUF_YAML = `version: v2
modules:
  - path: proto
deps:
  - buf.build/bufbuild/protovalidate
lint:
  use: [STANDARD, COMMENT_SERVICE, COMMENT_RPC, COMMENT_MESSAGE, COMMENT_ENUM]
  except: [RPC_REQUEST_STANDARD_NAME, RPC_RESPONSE_STANDARD_NAME, RPC_REQUEST_RESPONSE_UNIQUE]
breaking:
  use: [FILE]
`;

/**
 * The `buf.gen.yaml` of a `{name}-contracts` package: the TypeScript of protobuf-es into
 * `src/gen` (buf.validate from `@bufbuild/protovalidate`), and the API document into
 * `docs/api.md` (leyyo rule `mon.2.2.10`).
 */
const BUF_GEN_YAML = `# leyyo proto: the TypeScript of proto/ into src/gen, and its API document into docs/api.md.
version: v2
plugins:
  - local: protoc-gen-es
    out: src/gen
    opt:
      - target=ts
      - import_extension=ts
      - rewrite_imports=./buf/validate/**/*_pb.js:@bufbuild/protovalidate/gen
  - remote: buf.build/community/pseudomuto-doc
    out: docs
    opt: [markdown, api.md]
inputs:
  - directory: proto
`;

/** The `.proto` files of a workspace: their code, their document and their checks with buf. */
export interface ProtoTool {
  /**
   * Writes `buf.yaml` and `buf.gen.yaml` where they are missing, and `proto/`; the names of the
   * files written.
   */
  init(dir: string): string[];
  /** Generates the code and the document (`buf generate`), then lints (`buf lint`). */
  generate(dir: string, shell: Shell): void;
}

class ProtoToolImpl implements ProtoTool {
  init(dir: string): string[] {
    const written: string[] = [];
    for (const [name, content] of [
      ['buf.yaml', BUF_YAML],
      ['buf.gen.yaml', BUF_GEN_YAML],
    ] as const) {
      const file = path.join(dir, name);
      if (!fs.existsSync(file)) {
        fs.writeFileSync(file, content);
        written.push(name);
      }
    }
    const proto = path.join(dir, 'proto');
    if (!fs.existsSync(proto)) {
      fs.mkdirSync(proto);
      fs.writeFileSync(path.join(proto, '.gitkeep'), '');
      written.push('proto/');
    }
    return written;
  }

  generate(dir: string, shell: Shell): void {
    if (!fs.existsSync(path.join(dir, 'buf.yaml'))) {
      throw new DeveloperError('leyyo.cli.proto.no-buf-yaml', `No buf.yaml in ${dir}`, {
        dir,
        hint: 'leyyo proto runs buf in the workspace whose proto/ folder holds the .proto files, the {name}-contracts package (leyyo rule mon.2.2.6); buf.yaml says where they are.',
        fix: 'Run it in that workspace (cd workspaces/contracts); the first time, leyyo proto init writes buf.yaml and buf.gen.yaml there.',
      });
    }
    if (
      !this._isInstalled(dir, '@bufbuild/buf') ||
      !this._isInstalled(dir, '@bufbuild/protoc-gen-es')
    ) {
      throw new DeveloperError('leyyo.cli.proto.no-buf', `buf is not installed for ${dir}`, {
        dir,
        hint: 'leyyo proto runs buf and protoc-gen-es of the project (npx), never a global copy, so every machine generates the same code.',
        fix: 'npm i -D @bufbuild/buf @bufbuild/protoc-gen-es (in the workspace, or -w <workspace> at the root of a monorepo)',
      });
    }
    if (!fs.existsSync(path.join(dir, 'buf.lock'))) {
      shell.run('npx', ['--no-install', 'buf', 'dep', 'update'], dir);
    }
    shell.run('npx', ['--no-install', 'buf', 'generate'], dir);
    shell.run('npx', ['--no-install', 'buf', 'lint'], dir);
  }

  /** Whether a package is installed for `dir`: in its node_modules or one above (a monorepo). */
  private _isInstalled(dir: string, name: string): boolean {
    for (let at = path.resolve(dir); ; at = path.dirname(at)) {
      if (fs.existsSync(path.join(at, 'node_modules', name, 'package.json'))) {
        return true;
      }
      if (path.dirname(at) === at) {
        return false;
      }
    }
  }
}

/** The `.proto` files of a workspace: `leyyo proto`, `leyyo proto init`. */
export const protoTool: ProtoTool = new ProtoToolImpl();
