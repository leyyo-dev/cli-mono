import { BaseAttach } from '@leyyo/core';
import { AwsLambdaProvider } from '@leyyo/server-aws';

/** What this application runs on: `src/handler.ts` applies it before the first call. */
class Attach extends BaseAttach {
  protected process(): void {
    // The routes are served to the events of AWS Lambda.
    this.add(AwsLambdaProvider.create());
  }
}

export const attach = new Attach();
