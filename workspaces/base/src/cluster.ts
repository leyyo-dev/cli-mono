import fs from 'node:fs';
import path from 'node:path';
import { DeveloperError, logger } from '@leyyo/core';
import { parseClusterFile, type ClusterFileDto } from './cluster-file.ts';
import { Project } from './project.ts';
import {
  assertStaged,
  commit as commitProject,
  publish as publishProject,
} from './local/release.ts';
import { nodeShell, type Shell } from './shell.ts';

const log = logger.named('leyyo.cli.Cluster');

/** The file a cluster is defined in, found in the current folder or a parent. */
export const CLUSTER_FILE = 'cluster.yaml';

/** Options of `publish`. */
export interface PublishOptions {
  /** The registry key; the cluster's default when left out. Runs `npm run publish:<key>`. */
  readonly registry?: string;
  /** Only these projects (and what they make publish), by name; all changed ones by default. */
  readonly only?: readonly string[];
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

  /** Reads what git says about every project, and which ones the changed ones affect. */
  readState(): void {
    for (const project of this._projects) {
      project.readGit(this.shell);
      project.isAffected = false;
      project.affectedBy = [];
    }
    for (const project of this._projects.filter((p) => p.isChanged)) {
      this._affect(project, [project]);
    }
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
   * Publishes the changed projects and the projects that use them whose ranges the new versions
   * leave (a major, a minor on 0.x), in dependency order: those ranges become `^<version>`, then `npm install`, `npm run check`,
   * the package.json files and the lock are staged (a project where they hold a change nobody
   * staged fails), and `leyyo commit` commits what is staged with the staged message (or the
   * projects that made it publish; the build number is raised) and `leyyo publish` (push, test, build, publish what the registry lacks).
   * A project that fails stops the projects that use it; the others go on.
   * @throws {DeveloperError} `leyyo.cli.publish.not-staged` when a changed project has no
   * staged message: every changed project gives its own.
   */
  async publish(options: PublishOptions = {}): Promise<PublishSummary> {
    const registry = options.registry ?? this.file.registry.default;
    this.registryUrl(registry);
    this.readState();
    const only = options.only;
    let targets = this._projects.filter((p) => p.isChanged || p.isAffected);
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
    const versions = new Map<string, string>();
    const published: { project: string; version: string }[] = [];
    const failed: { project: string; error: unknown }[] = [];
    const skipped: string[] = [];
    const current: string[] = [];
    const broken = new Set<Project>();
    for (const project of targets) {
      if (project.ancestors.some((a) => broken.has(a))) {
        broken.add(project);
        skipped.push(project.name);
        log.warn('skipped, a project it uses failed', { project: project.name });
        continue;
      }
      try {
        if (!project.isChanged && project.leftBy(versions).length === 0) {
          current.push(project.name);
          log.info('in range, not published', { project: project.name });
          continue;
        }
        await this._publishOne(project, registry, versions);
        const version = project.version ?? '';
        for (const pkg of project.packages) {
          versions.set(pkg.name, pkg.version);
        }
        published.push({ project: project.name, version });
        log.info('published', { project: project.name, version });
      } catch (e) {
        broken.add(project);
        failed.push({ project: project.name, error: e });
        log.error('publish failed', e, { project: project.name });
      }
    }
    return { published, failed, skipped, current };
  }

  private async _publishOne(
    project: Project,
    registry: string,
    versions: Map<string, string>,
  ): Promise<void> {
    const { shell } = this;
    const pwd = project.pwd;
    // The files the publish writes: the ranges and the lock. They are staged after writing, so
    // a change nobody staged must not be in them.
    const written = project.packages.map((p) =>
      path.relative(pwd, path.join(p.dir, 'package.json')).split(path.sep).join('/'),
    );
    if (fs.existsSync(path.join(pwd, 'package-lock.json'))) {
      written.push('package-lock.json');
    }
    assertStaged(shell, pwd, written);
    const message = this._messageOf(project, versions) ?? '';
    project.useVersions(versions);
    shell.run('npm', ['install'], pwd);
    shell.run('npm', ['run', 'check'], pwd);
    shell.run('git', ['add', '--', ...written], pwd);
    if (shell.capture('git', ['status', '--porcelain'], pwd) !== '') {
      commitProject(shell, pwd, message);
    }
    project.stage(undefined);
    await publishProject(shell, pwd, { registry, registries: this.file.registry.available });
    project.reload();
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
      if (!user.isAffected && !user.isChanged) {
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
