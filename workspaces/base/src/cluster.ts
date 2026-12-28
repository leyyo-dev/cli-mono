import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError, logger } from '@leyyo/core';
import { parseClusterFile, type ClusterFileDto } from './cluster-file.ts';
import { Project } from './project.ts';
import { CliCommandError } from './cli-command.error.ts';
import {
  assertStaged,
  commit as commitProject,
  isPublished,
  publish as publishProject,
  publishTargets,
  type PublishTarget,
  releaseCheck,
  restoreFiles,
} from './local/release.ts';
import { nodeShell, type Shell } from './shell.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('Cluster'));

/** How long one question to the registry may take while finding the pending projects. */
const REGISTRY_TIMEOUT_MS = 30_000;

/** The file a cluster is defined in, found in the current folder or a parent. */
export const CLUSTER_FILE = 'cluster.yaml';

/** Options of `publish`. */
export interface PublishOptions {
  /** The registry key; the cluster's default when left out. Runs `npm run publish:<key>`. */
  readonly registry?: string;
  /** Only these projects (and what they make publish), by name; all changed ones by default. */
  readonly only?: readonly string[];
  /**
   * Only tells what would be published, in order: nothing is installed, checked, staged,
   * committed, pushed or published (03b-01: `leyyo-all publish --dry-run` once published).
   */
  readonly isDryRun?: boolean;
}

/** What `publish` did. */
export interface PublishSummary {
  /** Published, with their new version. */
  readonly published: readonly { readonly project: string; readonly version: string }[];
  /** Failed, with the error. */
  readonly failed: readonly { readonly project: string; readonly error: unknown }[];
  /** Not published because a project they use failed. */
  readonly skipped: readonly string[];
  /** Not published: they use a published project, but its new versions stay in their ranges. */
  readonly current: readonly string[];
  /** Committed and pushed, but nothing published: the registry had every version already. */
  readonly upToDate: readonly string[];
}

/**
 * The projects of `cluster.yaml`, in dependency order (a project after the ones it uses), with
 * their graph. Commands for all projects run on it.
 */
export class Cluster {
  readonly file: ClusterFileDto;
  /** The folder of `cluster.yaml`. */
  readonly dir: string;
  readonly shell: Shell;
  private _projects: Project[] = [];

  private constructor(file: ClusterFileDto, dir: string, shell: Shell) {
    this.file = file;
    this.dir = dir;
    this.shell = shell;
    this._scan();
    this._buildGraph();
  }

  /**
   * Loads the cluster of a `cluster.yaml`.
   * @throws {DeveloperError} `leyyo.cli.cluster.not-found` when there is no such file.
   */
  static load(file: string, shell: Shell = nodeShell): Cluster {
    if (!fs.existsSync(file)) {
      throw new DeveloperError('leyyo.cli.cluster.not-found', `No ${CLUSTER_FILE} at ${file}`, {
        file,
        hint: `A cluster is described by its ${CLUSTER_FILE}; the path given does not point to one.`,
        fix: `Pass the path of an existing ${CLUSTER_FILE}, or create one there (name, root, folders, registry).`,
      });
    }
    return new Cluster(parseClusterFile(fs.readFileSync(file, 'utf8')), path.dirname(file), shell);
  }

  /**
   * Loads the cluster whose `cluster.yaml` is in `start` or one of its parents.
   * @throws {DeveloperError} `leyyo.cli.cluster.not-found` when no folder up has one.
   */
  static find(start: string, shell: Shell = nodeShell): Cluster {
    for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
      const file = path.join(dir, CLUSTER_FILE);
      if (fs.existsSync(file)) {
        return Cluster.load(file, shell);
      }
      if (path.dirname(dir) === dir) {
        throw new DeveloperError(
          'leyyo.cli.cluster.not-found',
          `No ${CLUSTER_FILE} in ${start} or a parent folder`,
          {
            start,
            hint: `Cluster commands (leyyo status, stage, leyyo-all ...) need a ${CLUSTER_FILE} in the folder or a parent.`,
            fix: `Run the command below the folder of ${CLUSTER_FILE}, or create one above the projects:\nname: my-cluster\nfolders: ['.']\nregistry:\n  default: verdaccio\n  available: { verdaccio: 'http://localhost:4873' }`,
          },
        );
      }
    }
  }

  /** The projects, a project after the ones it uses. */
  get projects(): readonly Project[] {
    return this._projects;
  }

  /**
   * The project of a folder, or of the folder a path is in.
   * @throws {DeveloperError} `leyyo.cli.project.not-found` when the folder is no project of it.
   */
  projectOf(pwd: string): Project {
    const target = path.resolve(pwd);
    const found = this._projects.find(
      (p) => target === p.pwd || target.startsWith(`${p.pwd}${path.sep}`),
    );
    if (found === undefined) {
      throw new DeveloperError(
        'leyyo.cli.project.not-found',
        `${pwd} is not a project of the cluster ${this.file.name}`,
        {
          pwd,
          hint: `Only folders found under root and folders of ${CLUSTER_FILE} (minus the skipped prefixes) are projects of the cluster.`,
          fix: `Run the command inside a project folder, or add its parent folder to folders in ${CLUSTER_FILE}.`,
        },
      );
    }
    return found;
  }

  /**
   * The URL of a registry; the default one without a key.
   * @throws {DeveloperError} `leyyo.cli.cluster.unknown-registry`.
   */
  registryUrl(key?: string): string {
    const name = key ?? this.file.registry.default;
    const url = this.file.registry.available[name];
    if (url === undefined) {
      throw new DeveloperError(
        'leyyo.cli.cluster.unknown-registry',
        `No registry ${name} in ${CLUSTER_FILE}`,
        {
          registry: name,
          known: Object.keys(this.file.registry.available),
          hint: `--registry takes a key of registry.available in ${CLUSTER_FILE}, not a URL.`,
          fix: `Use one of the known keys, or add it under registry.available in ${CLUSTER_FILE}: ${name}: 'http://localhost:4873'.`,
        },
      );
    }
    return url;
  }

  /**
   * Reads what git says about every project, and which ones the changed ones affect. With the
   * URL of a registry (a publish) it also marks the pending projects, committed but not
   * published (`isPending`), which affect the projects using them the same way.
   * @throws {CliCommandError} when the registry does not answer.
   */
  readState(registryUrl?: string): void {
    for (const project of this._projects) {
      project.readGit(this.shell);
      project.isPending = false;
      project.isAffected = false;
      project.affectedBy = [];
    }
    if (registryUrl !== undefined) {
      this._readPending(registryUrl);
    }
    for (const project of this._projects.filter((p) => p.isChanged || p.isPending)) {
      this._affect(project, [project]);
    }
    if (registryUrl === undefined) {
      return;
    }
    // A publish that stopped halfway leaves projects behind a version that is out already.
    for (const project of this._projects.filter((p) => this._isReleased(p))) {
      const versions = new Map(project.packages.map((p) => [p.name, p.version]));
      for (const user of project.descendants) {
        if (this._isReleased(user) && user.leftBy(versions).length > 0) {
          user.isAffected = true;
          user.affectedBy = [project];
          this._affect(user, [project, user]);
        }
      }
    }
  }

  /** Whether every version of the project is in the registry, and this run leaves it so far. */
  private _isReleased(project: Project): boolean {
    return !project.isChanged && !project.isPending && !project.isAffected;
  }

  /** Runs a command in every project, one after another; a failure is logged and the rest go on. */
  runEach(command: string, args: readonly string[]): readonly string[] {
    const failed: string[] = [];
    for (const project of this._projects) {
      try {
        log.info('running', { project: project.name, command: [command, ...args].join(' ') });
        this.shell.run(command, args, project.pwd);
      } catch (e) {
        log.error('command failed', e, { project: project.name });
        failed.push(project.name);
      }
    }
    return failed;
  }

  /**
   * Publishes the changed projects, the pending ones (committed but not pushed or not in the
   * registry, `readState`) and the projects that use them whose ranges the new versions
   * leave (a major, a minor on 0.x), in dependency order: those ranges become `^<version>`, then `npm install`, `npm run check`,
   * the package.json files and the lock are staged (a project where they hold a change nobody
   * staged fails), and `leyyo commit` commits what is staged with the staged message (or the
   * projects that made it publish; the build number is raised) and `leyyo publish` (push, test, build, publish what the registry lacks).
   * A project behind a version an earlier publish put out is raised the same way, so a publish
   * that stopped halfway is finished by the next one. A project whose install, check or commit
   * fails gets the files this wrote back as they were, on disk and in the index.
   * A project that fails stops the projects that use it; the others go on. Only a project whose
   * publish put a package into the registry counts as published; the others are `upToDate`.
   * A range is only raised: a used project whose checkout is older than the range changes nothing.
   * @throws {DeveloperError} `leyyo.cli.publish.not-staged` when a changed project has no
   * staged message: every changed project gives its own; `leyyo.cli.publish.behind` when a project
   * to publish is behind its upstream, as the last fetch knows it.
   */
  async publish(options: PublishOptions = {}): Promise<PublishSummary> {
    const registry = options.registry ?? this.file.registry.default;
    this.readState(this.registryUrl(registry));
    const only = options.only;
    let targets = this._projects.filter((p) => p.isChanged || p.isPending || p.isAffected);
    if (only !== undefined) {
      const wanted = new Set(only);
      targets = targets.filter(
        (p) => wanted.has(p.name) || p.affectedBy.some((a) => wanted.has(a.name)),
      );
    }
    const unstaged = targets.filter((p) => p.isChanged && p.staged === undefined);
    if (unstaged.length > 0) {
      throw new DeveloperError(
        'leyyo.cli.publish.not-staged',
        'Changed projects need a staged message (leyyo stage "<message>")',
        {
          projects: unstaged.map((p) => p.name),
          hint: 'Publishing commits every changed project with its own staged message; only a project that publishes because a project it uses did gets a made one (use ...).',
          fix: 'In each listed project run leyyo stage "<message>", then publish again.',
        },
      );
    }
    const behind = targets.filter((p) => (p.git?.behind ?? 0) > 0);
    if (behind.length > 0) {
      throw new DeveloperError(
        'leyyo.cli.publish.behind',
        `Projects to publish are behind their upstream: ${behind.map((p) => p.name).join(', ')}`,
        {
          projects: behind.map((p) => p.name),
          hint: 'The upstream has commits this checkout lacks, so its versions and ranges are old ones: it would publish without those commits, and its push would be refused after the commit.',
          fix: 'In each listed project run git pull, check the result, then publish again.',
        },
      );
    }
    // The versions the ranges are held against: those the registry has already, then those of
    // this run. A project behind a version of an earlier run is raised by them too.
    const versions = new Map<string, string>();
    for (const project of this._projects.filter((p) => this._isReleased(p))) {
      for (const pkg of project.packages) {
        versions.set(pkg.name, pkg.version);
      }
    }
    const published: { project: string; version: string }[] = [];
    const failed: { project: string; error: unknown }[] = [];
    const skipped: string[] = [];
    const current: string[] = [];
    const upToDate: string[] = [];
    const broken = new Set<Project>();
    for (const project of targets) {
      if (project.ancestors.some((a) => broken.has(a))) {
        broken.add(project);
        skipped.push(project.name);
        log.warn('skipped, a project it uses failed', { project: project.name });
        continue;
      }
      try {
        if (!project.isChanged && !project.isPending && project.leftBy(versions).length === 0) {
          current.push(project.name);
          log.info('in range, not published', { project: project.name });
          continue;
        }
        if (options.isDryRun === true) {
          // The commit raises build numbers only, which stay in the ranges: the versions on disk
          // tell which projects a published one makes publish.
          for (const pkg of project.packages) {
            versions.set(pkg.name, pkg.version);
          }
          published.push({ project: project.name, version: project.version ?? '' });
          log.info('would publish', {
            project: project.name,
            message: this._messageOf(project, versions) ?? '',
            packages: project.packages.map((p) => `${p.name}@${p.version}`),
          });
          continue;
        }
        const done = await this._publishOne(project, registry, versions);
        const version = project.version ?? '';
        for (const pkg of project.packages) {
          versions.set(pkg.name, pkg.version);
        }
        if (done.length === 0) {
          upToDate.push(project.name);
          log.info('nothing published, the registry has every version', {
            project: project.name,
            version,
          });
        } else {
          published.push({ project: project.name, version });
          log.info('published', { project: project.name, packages: done.map((p) => p.label) });
        }
      } catch (e) {
        broken.add(project);
        failed.push({ project: project.name, error: e });
        log.error('publish failed', e, { project: project.name });
      }
    }
    return { published, failed, skipped, current, upToDate };
  }

  /**
   * Marks the projects that are committed but not published: commits not pushed, or a version
   * of a published package the registry lacks. One `npm ping` first, so a registry that does not
   * answer stops the publish instead of making every project pending; then at most one
   * `npm view` per package, each bounded by `REGISTRY_TIMEOUT_MS`.
   * @throws {CliCommandError} when the registry does not answer.
   */
  private _readPending(url: string): void {
    try {
      this.shell.capture(
        'npm',
        ['ping', '--registry', url, '--loglevel', 'error'],
        this.dir,
        REGISTRY_TIMEOUT_MS,
      );
    } catch (e) {
      throw CliCommandError.from(e, `The registry ${url} does not answer`, {
        command: `npm ping --registry ${url}`,
        project: this.dir,
      });
    }
    for (const project of this._projects) {
      if (project.isChanged) {
        continue;
      }
      if ((project.git?.ahead ?? 0) > 0) {
        project.isPending = true;
        log.info('committed, not pushed', { project: project.name, ahead: project.git?.ahead });
        continue;
      }
      let missing: string | undefined;
      try {
        missing = publishTargets(project.pwd)
          .filter((t) => !t.isPrivate)
          .map((t) => `${t.name}@${t.version}`)
          .find((label) => !isPublished(this.shell, project.pwd, label, url, REGISTRY_TIMEOUT_MS));
      } catch {
        // The overview goes on; publish asks again and stops on its own.
        project.isPending = true;
        log.warn('the registry did not answer', { project: project.name, registry: url });
        continue;
      }
      if (missing !== undefined) {
        project.isPending = true;
        log.info('committed, not published', { project: project.name, package: missing });
      }
    }
  }

  /** Publishes one project; answers the packages it published (none when the registry had all). */
  private async _publishOne(
    project: Project,
    registry: string,
    versions: Map<string, string>,
  ): Promise<PublishTarget[]> {
    const { shell } = this;
    const pwd = project.pwd;
    // The files the publish writes: the ranges and the lock. They are staged after writing, so
    // a change nobody staged must not be in them.
    const written = project.packages.map((p) =>
      path.relative(pwd, path.join(p.dir, 'package.json')).split(path.sep).join('/'),
    );
    const lock = path.join(pwd, 'package-lock.json');
    const hasLock = fs.existsSync(lock);
    written.push('package-lock.json');
    assertStaged(shell, pwd, written);
    const message = this._messageOf(project, versions) ?? '';
    // Checked above: none of them holds an unstaged change, so putting them back loses nothing, and
    // staging them again gives the index back too.
    const before = new Map(
      written.map((file) => {
        const full = path.join(pwd, file);
        return [file, fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : undefined];
      }),
    );
    try {
      project.useVersions(versions);
      shell.run('npm', ['install'], pwd);
      // `publishProject` asks the same, but only after the commit below.
      releaseCheck(shell, pwd, this.registryUrl(registry));
      shell.run('npm', ['run', 'check'], pwd);
      // A new lock is committed too, unless npm wrote none or git ignores it.
      const isLockStaged =
        hasLock ||
        (fs.existsSync(lock) &&
          shell.capture('git', ['status', '--porcelain', '--', 'package-lock.json'], pwd) !== '');
      shell.run(
        'git',
        ['add', '--', ...written.filter((f) => f !== 'package-lock.json' || isLockStaged)],
        pwd,
      );
      if (shell.capture('git', ['status', '--porcelain'], pwd) !== '') {
        commitProject(shell, pwd, message);
      }
    } catch (e) {
      // Left behind, they would stop the next publish as changes nobody staged or gave a message.
      restoreFiles(shell, pwd, before);
      project.reload();
      throw e;
    }
    project.stage(undefined);
    const done = await publishProject(shell, pwd, {
      registry,
      registries: this.file.registry.available,
    });
    project.reload();
    return done;
  }

  /**
   * The commit message of a project: its staged one, or the new versions that left its ranges
   * (`use @leyyo/core@5.0.0`); `undefined` when it has neither.
   */
  private _messageOf(project: Project, versions: ReadonlyMap<string, string>): string | undefined {
    const staged = project.staged?.trim();
    if (staged !== undefined && staged !== '') {
      return staged;
    }
    const left = project.leftBy(versions);
    return left.length === 0 ? undefined : `use ${left.join(', ')}`;
  }

  private _affect(source: Project, chain: Project[]): void {
    for (const user of source.descendants) {
      if (!user.isAffected && !user.isChanged && !user.isPending) {
        user.isAffected = true;
        user.affectedBy = chain;
        this._affect(user, [...chain, user]);
      }
    }
  }

  private _scan(): void {
    const root = path.resolve(this.dir, this.file.root);
    const found: Project[] = [];
    for (const folder of this.file.folders) {
      const base = path.join(root, folder);
      if (!fs.existsSync(base)) {
        log.warn('folder not found', { folder: base });
        continue;
      }
      for (const entry of fs.readdirSync(base).sort()) {
        const pwd = path.join(base, entry);
        if (
          !fs.statSync(pwd).isDirectory() ||
          entry.startsWith('.') ||
          this.file.prefixes.some((p) => entry.startsWith(p)) ||
          !Project.isProject(pwd)
        ) {
          continue;
        }
        found.push(new Project(pwd));
      }
    }
    this._projects = found;
  }

  /** Links the projects by the packages they use and orders them (users after used). */
  private _buildGraph(): void {
    const byPackage = new Map<string, Project>();
    for (const project of this._projects) {
      for (const pkg of project.packages) {
        byPackage.set(pkg.name, project);
      }
    }
    for (const project of this._projects) {
      project.ancestors = [...project.uses]
        .map((name) => byPackage.get(name))
        .filter((p): p is Project => p !== undefined && p !== project)
        .filter((p, i, all) => all.indexOf(p) === i);
    }
    for (const project of this._projects) {
      project.descendants = this._projects.filter((p) => p.ancestors.includes(project));
    }
    const sorted: Project[] = [];
    const visiting = new Set<Project>();
    const visit = (p: Project): void => {
      if (sorted.includes(p) || visiting.has(p)) {
        return;
      }
      visiting.add(p);
      p.ancestors.forEach(visit);
      visiting.delete(p);
      sorted.push(p);
    };
    this._projects.forEach(visit);
    this._projects = sorted;
  }
}
