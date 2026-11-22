import { Fqn } from '@leyyo/core';
import { Get } from '@leyyo/common-http';
import { Public } from '@leyyo/security';
import { Controller } from '@leyyo/server';
import { FQN } from './namespace.ts';

/** Answers `GET /hello`, open to everyone (`@Public`). */
@Controller()
@Fqn(FQN.of('HelloController'))
export class HelloController {
  /** A greeting. */
  @Get('/hello')
  @Public()
  hello(): string {
    return 'Hello from Leyyo!';
  }
}
