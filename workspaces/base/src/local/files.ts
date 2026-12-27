import fs from 'node:fs';
import path from 'node:path';
import { bannerFiglet } from './banner-font.ts';
import { readPackage, type PackageFile } from './version.ts';

const GITKEEP = '.gitkeep';

/**
 * The folders of a project that build on their own: every workspace of a monorepo (the projects
 * of an Angular workspace in it), or the root.
 */
export function packageDirs(root: string): string[] {
  const rootPackage = readPackage(path.join(root, 'package.json'));
  if (rootPackage?.workspaces === undefined) {
    return [root];
  }
  return rootPackage.workspaces.map((w) => path.join(root, w));
}

function addGitkeepIfEmpty(dir: string): void {
  if (fs.readdirSync(dir).length === 0) {
    fs.writeFileSync(path.join(dir, GITKEEP), '');
  }
}

/**
 * Copies `src/assets` to `dist/assets` in every package folder (leyyo rule `ast`): creates
 * `src/assets` with a `.gitkeep` when missing, replaces `dist/assets` with a fresh copy (an empty
 * one gets a `.gitkeep`). Folders without `src` are skipped. Answers the folders it copied.
 */
export function copyAssets(root: string): string[] {
  const copied: string[] = [];
  for (const dir of packageDirs(root)) {
    if (!fs.existsSync(path.join(dir, 'src'))) {
      continue;
    }
    const source = path.join(dir, 'src', 'assets');
    const target = path.join(dir, 'dist', 'assets');
    fs.mkdirSync(source, { recursive: true });
    addGitkeepIfEmpty(source);
    fs.rmSync(target, { recursive: true, force: true });
    fs.cpSync(source, target, { recursive: true });
    addGitkeepIfEmpty(target);
    copied.push(dir);
  }
  return copied;
}

const START = '<!-- banner:start -->';
const END = '<!-- banner:end -->';
const MAX_WIDTH = 80;
/** The font of the banner by npm scope; every other package gets the default one. */
const BANNER_FONTS: ReadonlyMap<string, string> = new Map([
  ['@zebu-day', 'ANSI Shadow'],
  ['@kudu-fly', 'Banner3'],
]);
const DEFAULT_BANNER_FONT = 'Colossal';

function render(value: string, font: string): string {
  return bannerFiglet
    .textSync(value, {
      font,
      horizontalLayout: 'controlled smushing',
      verticalLayout: 'universal smushing',
      width: 10000,
      whitespaceBreak: false,
    })
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/^\n+|\n+$/g, '');
}

function measure(value: string, font: string): number {
  return Math.max(
    ...render(value, font)
      .split('\n')
      .map((line) => line.length),
  );
}

/**
 * The banner block of a package name (rule `ban`): in the font of its npm scope, split at dashes
 * over 80 columns.
 */
export function bannerOf(pkg: PackageFile): string {
  const text =
    pkg.readmeBanner?.text ?? (pkg.name ?? '').replace(/^@[^/]+\//, '').replace(/_+/g, ' ');
  const scope = (pkg.name ?? '').split('/')[0] ?? '';
  const font = BANNER_FONTS.get(scope) ?? DEFAULT_BANNER_FONT;
  const lines: string[] = [];
  for (const part of text.split('-')) {
    const last = lines.length - 1;
    if (last >= 0 && measure(`${lines[last] ?? ''}-${part}`, font) <= MAX_WIDTH) {
      lines[last] = `${lines[last] ?? ''}-${part}`;
    } else {
      lines.push(part);
    }
  }
  const art = lines.map((line) => render(line, font)).join('\n\n');
  return `${START}\n\`\`\`text\n${art}\n\`\`\`\n${END}`;
}

/**
 * Writes the banner at the top of README.md of a folder: added (wrapped in prettier-ignore) when
 * missing, replaced when it changed, untouched otherwise. Answers whether the file changed.
 */
export function writeBanner(dir: string): boolean {
  const pkg = readPackage(path.join(dir, 'package.json'));
  if (pkg?.name === undefined) {
    return false;
  }
  const file = path.join(dir, 'README.md');
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : `# ${pkg.name}\n`;
  const block = bannerOf(pkg);
  const start = current.indexOf(START);
  const end = current.indexOf(END);
  const next =
    start !== -1 && end > start
      ? current.slice(0, start) + block + current.slice(end + END.length)
      : `<!-- prettier-ignore-start -->\n${block}\n<!-- prettier-ignore-end -->\n\n${current}`;
  if (next === current) {
    return false;
  }
  fs.writeFileSync(file, next);
  return true;
}

/**
 * The banners of a project: the root README and the README of every package folder (and of the
 * libraries of an Angular workspace). Answers the files it changed.
 */
export function writeBanners(root: string): string[] {
  const dirs = new Set([root, ...packageDirs(root)]);
  for (const dir of [...dirs]) {
    const projects = path.join(dir, 'projects');
    if (fs.existsSync(projects)) {
      for (const name of fs.readdirSync(projects)) {
        dirs.add(path.join(projects, name));
      }
    }
  }
  return [...dirs].filter((dir) => writeBanner(dir)).map((dir) => path.join(dir, 'README.md'));
}
