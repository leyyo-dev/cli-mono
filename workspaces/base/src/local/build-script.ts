/** The `build` script of a package: `leyyo build`, with steps of its own after it. */
export interface BuildScript {
  /** The script of a package that adds nothing. */
  readonly canonical: string;
  /** Whether the script builds with `leyyo build` (also `--minify`, also with steps after it). */
  isLeyyo(script: string | undefined): boolean;
  /** Whether the build writes a manifest: `leyyo build`, or the older chain of single steps. */
  writesManifest(script: string | undefined): boolean;
  /**
   * The script with the older chain (`leyyo extract`, `rimraf dist`, `tsc -p`, the copy of the
   * assets, the `leyyo-build` step of the manifest) replaced by `leyyo build`; the steps the
   * package added stay, after it. A script that does not compile with a plain
   * `tsc -p tsconfig.build.json` (a bundler, a flag of tsc) is answered as it is: where its own step
   * belongs is for a person to say.
   */
  convert(script: string): string;
}

/** The compile step `leyyo build` replaces; any other one is the package's own. */
const COMPILE = /^tsc -p tsconfig\.build\.json$/;
/** The steps `leyyo build` does itself. */
const STEPS: readonly RegExp[] = [
  /^(?:npx --no-install |npx --no )?leyyo (?:gen|extract)$/,
  /^rimraf dist$/,
  /^tsc -p tsconfig\.(?:build|esm)\.json$/,
  /^node -e .*cpSync\('src\/assets','dist\/assets'/,
  /^leyyo-build manifest$/,
];

class BuildScriptImpl implements BuildScript {
  readonly canonical = 'leyyo build';

  isLeyyo(script: string | undefined): boolean {
    return script !== undefined && this._steps(script).some((s) => /^leyyo build(?:\s|$)/.test(s));
  }

  writesManifest(script: string | undefined): boolean {
    return this.isLeyyo(script) || script?.includes('leyyo-build manifest') === true;
  }

  convert(script: string): string {
    const steps = this._steps(script);
    if (!steps.some((s) => COMPILE.test(s)) || this.isLeyyo(script)) {
      return script;
    }
    const own = steps.filter((s) => !STEPS.some((step) => step.test(s)));
    return [this.canonical, ...own].join(' && ');
  }

  private _steps(script: string): string[] {
    // `fs.existsSync(...)&&fs.cpSync(...)` inside `node -e "..."` is one step: it has no spaces.
    return script.split(' && ').map((s) => s.trim());
  }
}

/** The `build` script of a package, for `leyyo doctor`, `leyyo commit` and the converter. */
export const buildScript: BuildScript = new BuildScriptImpl();
