import fs from 'node:fs';
import path from 'node:path';

/** The assets of a package: the files of `src/assets`, shipped as they are (the leyyo rule `ast`). */
export interface PackageAssets {
  /** Replaces `dist/assets` with a fresh copy of `src/assets`; whether the package has assets. */
  copy(dir: string): boolean;
}

class PackageAssetsImpl implements PackageAssets {
  copy(dir: string): boolean {
    const source = path.join(dir, 'src', 'assets');
    const target = path.join(dir, 'dist', 'assets');
    fs.rmSync(target, { recursive: true, force: true });
    if (!fs.existsSync(source)) {
      return false;
    }
    fs.cpSync(source, target, { recursive: true });
    return true;
  }
}

/** The assets of a package. */
export const packageAssets: PackageAssets = new PackageAssetsImpl();
