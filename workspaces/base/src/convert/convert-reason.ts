// leyyo-define:literal
const ITEMS = [
  // new
  'input-dto',
  'token-file',
  'config-class',
  'graphql-schema',
  'enum-registration',
  // moved
  'module-file',
  'exception-file',
  'types-file',
  // redundant
  'empty-module',
  'config-module',
  'validation-pipe',
  'serializer-interceptor',
  'shutdown-hooks',
  'param-pipe',
  'api-property',
  // manual
  'guard',
  'guard-context',
  'interceptor',
  'pipe',
  'middleware',
  'middleware-next',
  'exception-filter',
  'graphql',
  'pubsub',
  'data-layer',
  'custom-provider',
  'dynamic-module',
  'nest-module',
  'http-exception',
  'swagger',
  'string-token',
  'optional-dependency',
  'config-service',
  'super-injection',
  'untyped-injection',
  'nest-logger',
  'several-paths',
  'controller-options',
  'injectable-options',
  'raw-request',
  'express-response',
  'param-decorator',
  'custom-pipe',
  'headers-object',
  'param-name',
  'several-inputs',
  'each-rule',
  'microservice',
  'response-decorator',
  'reflect-metadata',
  'jest-test',
  'cors-options',
  'app-setup',
  'name-clash',
  'outside-import',
  // unsupported
  'session',
  'host-routing',
  // unknown
  'unknown-module',
  'unknown-provider',
  'unknown-decorator',
  'unknown-param',
  'unknown-validator',
  'unknown-type',
  'unknown-setup',
  // review
  'validation-options',
  'pipe-options',
  'validation-message',
  'exception-options',
  'route-path',
  'serializer-options',
  'api-property-options',
  'log-message',
  'listener-topic',
  // contract
  'error-body',
  'empty-status',
  'exception-body',
  // config
  'packages',
  'env-keys',
  'pubsub-connection',
] as const;
/**
 * The reason code of an item of `leyyo convert`, written after its kind
 * (`leyyo-convert#12:start manual param-decorator`), to group the items of a report.
 */
export type ConvertReason = (typeof ITEMS)[number];
/** The reason codes of `leyyo convert`, for checks and listings. */
export const ConvertReasonItems: readonly [ConvertReason, ...ConvertReason[]] = ITEMS;
