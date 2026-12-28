import { formatType } from '@leyyo/core';
import {
  type ClassDeclaration,
  type ClassExpression,
  type Decorator,
  type PropertyDeclaration,
  Scope as TsScope,
  type SourceFile,
} from 'ts-morph';
import { readManifest } from './extract.ts';
import {
  classesOf,
  decoratorOf,
  fillSettingsOf,
  relativeOf,
  shapeNamesOf,
  TypeWriter,
  withUndefined,
  type FillProblem,
  type Scope,
} from './fill.ts';
import type { Manifest } from './manifest.ts';
import { packageReading } from './package-reading.ts';

/** A validator decorator the type of its field already implies or covers. */
export interface RedundantRule extends FillProblem {
  /** The decorator as written (`@IsEmail()`). */
  readonly decorator: string;
}

/** What `fieldReview.find` found in a package. */
export interface FieldReviewResult {
  /**
   * The validator decorators the type of their field already implies or covers (`@IsEmail()` on
   * an `Email`), on the fields of `@Infer` classes and the `@Field`s of the others. Never a pipe:
   * pipes run in order, so removing one may move another.
   */
  readonly redundant: readonly RedundantRule[];
  /**
   * The classes that can become `@Infer`: every public field has a `@Field(...)` that says what
   * its TypeScript type says, so the record `leyyo extract` writes is the same (one per class, at the
   * class).
   */
  readonly inferable: readonly FillProblem[];
  /** The files written, absolute; empty without `isFix`. */
  readonly files: readonly string[];
}

/** Options of `fieldReview.find`. */
export interface FieldReviewOptions {
  /** Removes the redundant validators from the sources (`leyyo doctor --fix`). */
  readonly isFix?: boolean;
}

/**
 * What `leyyo doctor` says of the fields of a package: the validators their types already imply,
 * which `--fix` removes, and the classes it offers for `@Infer` (docs/type-reflection.md).
 */
export interface FieldReview {
  /**
   * Reviews the classes of the package in `dir`, with the manifests of its dependencies (`deps`).
   * Never fails; a type it cannot read is left alone (`leyyo fill` and `leyyo extract` report it).
   */
  find(dir: string, deps: readonly Manifest[], options?: FieldReviewOptions): FieldReviewResult;
}

/** The class decorators an `@Infer` class keeps or replaces: any other keeps the class as it is. */
const INFER_KEEPS: readonly string[] = ['Dto', 'Fqn', 'Strict', 'AllowExtraProperties'];

class FieldReviewImpl implements FieldReview {
  find(
    dir: string,
    deps: readonly Manifest[],
    options: FieldReviewOptions = {},
  ): FieldReviewResult {
    const project = packageReading.project(dir);
    const own = readManifest(dir);
    const writer = new TypeWriter(own, deps, project, dir);
    writer.useShapes(shapeNamesOf(project, own.fqnPrefix));
    writer.useSettings(fillSettingsOf(dir));
    const redundant: RedundantRule[] = [];
    const inferable: FillProblem[] = [];
    const removed: Decorator[] = [];
    for (const file of project.getSourceFiles()) {
      for (const cls of classesOf(file)) {
        const isInfer = decoratorOf(file, cls.getDecorators(), 'Infer') !== undefined;
        const className = cls.getName() ?? '(anonymous)';
        const params = new Set(cls.getTypeParameters().map((t) => t.getName()));
        let isOffered = !isInfer && this._mayInfer(dir, file, cls, own);
        let hasFields = false;
        for (const p of this._fieldsOf(cls)) {
          const field = decoratorOf(file, p.getDecorators(), 'Field');
          const typeNode = p.getTypeNode();
          if ((!isInfer && field === undefined) || typeNode === undefined) {
            isOffered = false;
            continue;
          }
          hasFields = true;
          const scope: Scope = {
            file,
            params,
            problems: [],
            warnings: [],
            foreign: [],
            redundant: [],
          };
          const reading = writer.convertField(typeNode, scope);
          writer.redundancies(p, reading, scope, isInfer);
          for (const decorator of scope.redundant ?? []) {
            removed.push(decorator);
            redundant.push({
              file: relativeOf(dir, file),
              line: decorator.getStartLineNumber(),
              class: className,
              member: p.getName(),
              decorator: decorator.getText(),
              message: `${decorator.getText()}: the type ${typeNode.getText()} already applies it; leyyo doctor --fix removes it`,
            });
          }
          if (isOffered) {
            const given = field === undefined ? undefined : writer.fieldArgument(field, scope);
            const type = reading.type;
            const wanted =
              type === undefined
                ? undefined
                : formatType(p.hasQuestionToken() ? withUndefined(type) : type);
            // Only a record that says the same: a tag, a format's options, a mark or a source
            // would start to apply once the class is @Infer, so the class stays as it is.
            isOffered =
              given !== undefined &&
              given === wanted &&
              scope.problems.length === 0 &&
              (scope.foreign ?? []).length === 0 &&
              scope.isIgnored !== true &&
              reading.rules.length === 0 &&
              !('options' in reading) &&
              !reading.serverSet &&
              !reading.secret &&
              reading.source === undefined &&
              reading.discriminator === undefined &&
              reading.discriminatorKeys === undefined;
          }
        }
        if (isOffered && hasFields) {
          inferable.push({
            file: relativeOf(dir, file),
            line: cls.getStartLineNumber(),
            class: className,
            member: undefined,
            message: `every @Field of ${className} says what its TypeScript type says; make it @Infer() and drop its @Field(...)s, so the type is written once`,
          });
        }
      }
    }
    const files = new Set<SourceFile>();
    if (options.isFix === true) {
      for (const decorator of removed) {
        files.add(decorator.getSourceFile());
        decorator.remove();
      }
      for (const file of files) {
        file.saveSync();
      }
    }
    return { redundant, inferable, files: [...files].map((f) => f.getFilePath()) };
  }

  /** The fields an `@Infer` record takes: the public instance fields, not `declare`d. */
  private _fieldsOf(cls: ClassDeclaration | ClassExpression): PropertyDeclaration[] {
    return cls
      .getProperties()
      .filter(
        (p) =>
          !p.isStatic() &&
          !p.hasDeclareKeyword() &&
          p.getScope() !== TsScope.Private &&
          p.getScope() !== TsScope.Protected &&
          !p.getName().startsWith('#'),
      );
  }

  /**
   * Whether a class could be `@Infer` at all: a plain DTO with an FQN, no parent, no behavior
   * (methods, accessors) and no class decorator that makes it something else (`@Config`,
   * `@Settings`, `@Entity`, ...), which stay classes.
   */
  private _mayInfer(
    dir: string,
    file: SourceFile,
    cls: ClassDeclaration | ClassExpression,
    own: Manifest,
  ): boolean {
    const name = cls.getName();
    const relative = relativeOf(dir, file);
    return (
      name !== undefined &&
      own.entries.some((e) => e.name === name && e.file === relative && e.fqn !== undefined) &&
      cls.getExtends() === undefined &&
      cls.getMethods().length === 0 &&
      cls.getGetAccessors().length === 0 &&
      cls.getSetAccessors().length === 0 &&
      cls
        .getDecorators()
        .every((d) => INFER_KEEPS.some((keep) => decoratorOf(file, [d], keep) === d))
    );
  }
}

/** What `leyyo doctor` says of the fields of a package. */
export const fieldReview: FieldReview = new FieldReviewImpl();
