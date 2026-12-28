import fs from 'node:fs';
import path from 'node:path';
import { minify as terser } from 'terser';
import { ts } from 'ts-morph';
import { projectWorkspaces } from '@leyyo/cli-manifest';

/** What `minify` did to one file. */
export interface MinifiedFile {
  readonly file: string;
  readonly before: number;
  readonly after: number;
}

function jsFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'assets' ? [] : jsFiles(full);
    }
    return entry.isFile() && entry.name.endsWith('.js') ? [full] : [];
  });
}

function isStatic(member: ts.ClassElement): boolean {
  return (
    ts.canHaveModifiers(member) &&
    (ts.getModifiers(member) ?? []).some((m) => m.kind === ts.SyntaxKind.StaticKeyword)
  );
}

/**
 * The code with the name of every anonymous class of a variable written into it. TypeScript compiles
 * a decorated class to `var Order = class { ... }`: its name comes from the variable, which terser
 * renames or drops, so `keep_classnames` alone left `@Fqn` with a class without a name. A named
 * class expression is no way out, as the compiled code assigns the variable again inside the class.
 * Nothing moves to another line, so the source map still fits.
 */
function withClassNames(name: string, code: string): string {
  const source = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const inserts: { readonly at: number; readonly text: string }[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      ts.isClassExpression(node.initializer) &&
      node.initializer.name === undefined &&
      // A static member of its own called `name` is what the class wants there.
      !node.initializer.members.some(
        (m) =>
          m.name !== undefined && ts.isIdentifier(m.name) && m.name.text === 'name' && isStatic(m),
      )
    ) {
      const value = JSON.stringify(node.name.text);
      inserts.push({
        at: node.initializer.members.pos,
        text: ` static { Object.defineProperty(this, "name", { value: ${value}, configurable: true }); }`,
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return inserts
    .toSorted((a, b) => b.at - a.at)
    .reduce((text, i) => `${text.slice(0, i.at)}${i.text}${text.slice(i.at)}`, code);
}

/**
 * Minifies the built JavaScript of every package folder (`dist/**\/*.js`, never `dist/assets`)
 * with terser, writing a source map next to each file. Class and function names are kept: FQNs,
 * error names and DI keys rely on them. Answers the sizes before and after.
 */
export async function minify(root: string): Promise<MinifiedFile[]> {
  const out: MinifiedFile[] = [];
  for (const dir of projectWorkspaces.dirsOf(root)) {
    out.push(...(await minifyPackage(dir)));
  }
  return out;
}

/** `minify` of one package: the JavaScript of its `dist`, without its assets. */
export async function minifyPackage(dir: string): Promise<MinifiedFile[]> {
  const out: MinifiedFile[] = [];
  for (const file of jsFiles(path.join(dir, 'dist'))) {
    const code = fs.readFileSync(file, 'utf8');
    const name = path.basename(file);
    const result = await terser(withClassNames(name, code), {
      module: true,
      keep_classnames: true,
      keep_fnames: true,
      sourceMap: { filename: name, url: `${name}.map` },
    });
    const minified = result.code ?? code;
    fs.writeFileSync(file, `${minified}\n`);
    if (typeof result.map === 'string') {
      fs.writeFileSync(`${file}.map`, result.map);
    }
    out.push({ file, before: code.length, after: minified.length });
  }
  return out;
}
