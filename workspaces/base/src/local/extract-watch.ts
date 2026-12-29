import path from 'node:path';
import { logger } from '@leyyo/core';
import { packageExtract, packageReading, projectLayout } from '@leyyo/cli-manifest';
import { FQN } from '../leyyo/namespace.ts';
import { devCheck } from './dev-check.ts';
import { SourceWatch } from './source-watch.ts';
import { WatchedCommand } from './watched-command.ts';

const log = logger.named(FQN.of('Extract'));

/** How long it waits after a change for the next one: the files of one "save all" are one change. */
const SETTLE_MS = 100;

/**
 * `leyyo extract --watch`: writes `types.json` of each package now and again after every change of its
 * `src` (the asset folder excluded), a tenth of a second after the last change; until stopped.
 * With `run` (`--run "node --import tsx src/main.ts"`, the `dev` script of `leyyo new`) the watch
 * also runs the command, in the shell and with the terminal: it starts once the files are
 * written and starts again after every change, only after `types.json` was written, so a handler
 * added while the server runs is typed before the server sees it (a watcher of its own, such as
 * `tsx watch`, would restart first). A save that changed only the inside of methods and functions
 * restarts at once and the files are written after it, since they hardly ever change by it; when
 * they do, the command starts once more (nvl-1057). A command that fails waits for the next change; one that
 * ends with 0 ends the watch.
 *
 * With `run`, a change that leaves a syntax error in a saved file restarts nothing: the error is
 * logged and the command of before keeps answering, so the port is never left empty. And the
 * package is type-checked after the command starts and after every restart (an incremental
 * TypeScript program, nothing emitted; the loop says when, so no second watcher of its own lags
 * behind on a busy machine): its type errors are logged as warnings while the code is served;
 * `--no-type-check` turns it off (nvl-1057).
 */
export function watchExtract(
  dirs: readonly string[],
  pwd: string,
  run?: string,
  options: { readonly isTypeCheck?: boolean } = {},
): Promise<void> {
  const command = run === undefined || run.trim() === '' ? undefined : new WatchedCommand(run, pwd);
  const watchers: SourceWatch[] = [];
  const timers: ReturnType<typeof setTimeout>[] = [];
  for (const dir of dirs) {
    const workspace = path.relative(pwd, dir) || '.';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = new Set<string>();
    const checker =
      command !== undefined && options.isTypeCheck !== false
        ? devCheck.typeChecker(dir)
        : undefined;
    let hadErrors = false;
    // After the command started, so its start never waits for the check.
    const typeCheck = (): void => {
      if (checker === undefined) {
        return;
      }
      let problems;
      try {
        problems = checker.check();
      } catch (e) {
        log.error('the type check failed', e, { workspace });
        return;
      }
      for (const p of problems) {
        log.warn('type error, served as it is', {
          workspace,
          file: p.file,
          ts: p.ts,
          message: p.message,
        });
      }
      if (problems.length === 0 && hadErrors) {
        log.info('no type errors', { workspace });
      }
      hadErrors = problems.length > 0;
    };
    let bodies: ReturnType<typeof devCheck.bodies> | undefined;
    timers.push(
      setTimeout(() => {
        bodies = command === undefined ? undefined : devCheck.bodies(dir);
        typeCheck();
      }, 0),
    );
    // The parsed files stay from one save to the next; only what changed is parsed again.
    const reading = packageReading.lasting(dir);
    // Whether it changed a file of the package.
    const write = (): boolean => {
      const result = reading.run(() => packageExtract.run(dir, { isWrite: true }));
      for (const p of result.problems) {
        log.warn(p.message, {
          workspace,
          file: `${p.file}:${String(p.line)}`,
          member: p.member === undefined ? p.class : `${p.class}.${p.member}`,
        });
      }
      const isWritten = result.files.some((f) => f.state === 'written' || f.state === 'removed');
      log.info(isWritten ? 'written' : 'up to date', {
        workspace,
        problems: result.problems.length,
      });
      return isWritten;
    };
    write();
    // Later writes run in a timer: a file saved half-way (a package.json, a source being edited)
    // fails that write only; the next change tries again.
    const tryWrite = (): boolean => {
      try {
        return write();
      } catch (e) {
        log.error('types could not be written', e, { workspace });
        return false;
      }
    };
    const rewrite = async (): Promise<void> => {
      const files = [...changed];
      changed.clear();
      if (command === undefined) {
        tryWrite();
        return;
      }
      const isRestartFirst = bodies?.isOnlyBodies(files) === true;
      if (!isRestartFirst) {
        tryWrite();
      }
      const syntax = devCheck.syntaxErrors(dir, files);
      if (syntax.length > 0) {
        for (const p of syntax) {
          log.error('syntax error, the running command is kept', undefined, {
            workspace,
            file: p.file,
            ts: p.ts,
            message: p.message,
          });
        }
        return;
      }
      await command.restart();
      if (isRestartFirst && tryWrite()) {
        await command.restart();
      }
      typeCheck();
    };
    const watcher = new SourceWatch(path.join(dir, 'src'), (file) => {
      // The files it writes itself never start it again.
      if (
        file.startsWith('assets') ||
        projectLayout.isGenerated(`src/${file.split(path.sep).join('/')}`)
      ) {
        return;
      }
      changed.add(path.join(dir, 'src', file));
      clearTimeout(timer);
      timer = setTimeout(() => void rewrite(), SETTLE_MS);
    });
    watcher.onError((e) => {
      // `src` removed or renamed, too many open files: the watch of this package ends.
      log.error('the watch failed', e, { workspace });
    });
    watchers.push(watcher);
  }
  if (command === undefined) {
    return new Promise<void>(() => undefined);
  }
  return command.start().then(() => {
    for (const watcher of watchers) {
      watcher.close();
    }
    for (const t of timers) {
      clearTimeout(t);
    }
  });
}
