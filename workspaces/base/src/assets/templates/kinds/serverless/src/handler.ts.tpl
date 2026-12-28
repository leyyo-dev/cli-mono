// The function: AWS Lambda calls `handler` (the handler `dist/handler.handler`) with each event of
// API Gateway (REST and HTTP APIs), a function URL or a load balancer. The first call starts the
// application (the cold start); later calls reuse it.
import { fileURLToPath } from 'node:url';
import { packageAssets } from '@leyyo/core';
// The records of the @Lazy() classes, written by `leyyo extract`: imported first, never their files.
import './leyyo/gen/lazy.ts';
import { AwsLambdaProvider } from '@leyyo/server-aws';
import { attach } from './leyyo/attach.ts';
import './hello.controller.ts';

// The assets of the application (the types `leyyo extract` wrote) are next to this module: the
// process Lambda runs is its own runtime, so the folder of the main script is not the default.
packageAssets.useAppDir(fileURLToPath(new URL('assets', import.meta.url)));
attach.apply();

/** The handler Lambda calls. */
export const handler = AwsLambdaProvider.handler();
