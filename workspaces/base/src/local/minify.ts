import fs from 'node:fs';
import path from 'node:path';
import { minify as terser } from 'terser';
import { packageDirs } from './files.ts';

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

/**
 * Minifies the built JavaScript of every package folder (`dist/**\/*.js`, never `dist/assets`)
 * with terser, writing a source map next to each file. Class and function names are kept: FQNs,
 * error names and DI keys rely on them. Answers the sizes before and after.
 */
export async function minify(root: string): Promise<MinifiedFile[]> {
  const out: MinifiedFile[] = [];
  for (const dir of packageDirs(root)) {
    for (const file of jsFiles(path.join(dir, 'dist'))) {
      const code = fs.readFileSync(file, 'utf8');
      const name = path.basename(file);
      const result = await terser(code, {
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
  }
  return out;
}
