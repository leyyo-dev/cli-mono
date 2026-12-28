import { Config, Field } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** The settings of `leyyo-build`, from the environment (`LEYYO_BUILD_*`). */
@Config(FQN, { prefix: 'LEYYO_BUILD' })
export class BuildConfig {
  /**
   * The shared to-do list (leyyo/common-mono `docs/todo.md`) that `leyyo-build manifest` reads to
   * warn of an open `hot` item naming a package that has no `limits.md` (`limitWarnings`); a path
   * relative to the folder the command runs in. Unset: the check is skipped.
   */
  @Field('string | undefined')
  todoFile?: string;
}
