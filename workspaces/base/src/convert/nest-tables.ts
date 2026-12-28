// The mapping tables of `leyyo convert nest`: what a NestJS name becomes in Leyyo, and the package
// it comes from. Kept apart from the converter, so a fix done by hand in a converted project
// becomes a row here (cli-mono todo [3]).

import type { ConvertReason } from './convert-reason.ts';

/** The Leyyo packages the converted code imports from. */
export const LEYYO = {
  core: '@leyyo/core',
  http: '@leyyo/common-http',
  server: '@leyyo/server',
  serverNode: '@leyyo/server-node',
  validator: '@leyyo/rule-validator',
  format: '@leyyo/rule-format',
  doc: '@leyyo/doc',
  broker: '@leyyo/broker',
  graphql: '@leyyo/graphql',
  federation: '@leyyo/graphql-federation',
  pubsub: '@leyyo/pubsub',
  geo: '@leyyo/caller-geo',
} as const;

/** A topic of a broker (`nam.9.1`): `<domain>.<event-name>`, kebab-case segments. */
export const TOPIC = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*)+$/;

/** The NestJS packages (and the class-validator family) the converter reads and removes. */
export const NEST = {
  common: '@nestjs/common',
  core: '@nestjs/core',
  swagger: '@nestjs/swagger',
  mapped: '@nestjs/mapped-types',
  config: '@nestjs/config',
  microservices: '@nestjs/microservices',
  graphql: '@nestjs/graphql',
  typeorm: '@nestjs/typeorm',
  mongoose: '@nestjs/mongoose',
  validator: 'class-validator',
  transformer: 'class-transformer',
} as const;

/** Whether an import of `module` is one of NestJS or of its validation libraries. */
export function isNestModule(module: string): boolean {
  return (
    module.startsWith('@nestjs/') ||
    module === NEST.validator ||
    module === NEST.transformer ||
    module === 'reflect-metadata'
  );
}

/** The route decorators of a controller method; the same names in `@leyyo/common-http`. */
export const ROUTE_METHODS: ReadonlySet<string> = new Set([
  'Get',
  'Post',
  'Put',
  'Patch',
  'Delete',
]);

/** The parameter decorators of a route and the source decorator of a Leyyo input field. */
export const PARAM_SOURCES: Readonly<Record<string, 'Path' | 'Query' | 'Body' | 'Header'>> = {
  Param: 'Path',
  Query: 'Query',
  Body: 'Body',
  Headers: 'Header',
};

/** The parameter decorators that read the raw request; the handler context replaces them. */
export const RAW_PARAMS: ReadonlySet<string> = new Set([
  'Req',
  'Request',
  'Res',
  'Response',
  'Next',
  'Ip',
  'Session',
  'HostParam',
  'UploadedFile',
  'UploadedFiles',
]);

/**
 * The parameter decorators read from the handler context instead: the request of the call
 * (`CALL_REQUEST` of `@leyyo/core`) and what follows it.
 */
export const CONTEXT_PARAMS: Readonly<Record<string, string>> = {
  Req: '',
  Request: '',
  Ip: '.ip',
  Headers: '.headers',
};

/** The built-in pipes of a route parameter and the Leyyo type of the field they give. */
export const PARAM_PIPES: Readonly<Record<string, string>> = {
  ParseIntPipe: 'leyyo.core.Integer',
  ParseFloatPipe: 'number',
  ParseBoolPipe: 'boolean',
  ParseUUIDPipe: 'leyyo.core.PlainText',
};

/** The lifecycle hooks of NestJS and the hook decorator of `@leyyo/core` for each. */
export const LIFECYCLE: Readonly<Record<string, { readonly hook: string; readonly face: string }>> =
  {
    onModuleInit: { hook: 'OnBootstrap', face: 'OnModuleInit' },
    onApplicationBootstrap: { hook: 'OnReady', face: 'OnApplicationBootstrap' },
    beforeApplicationShutdown: { hook: 'OnDrain', face: 'BeforeApplicationShutdown' },
    onModuleDestroy: { hook: 'OnShutdown', face: 'OnModuleDestroy' },
    onApplicationShutdown: { hook: 'OnShutdown', face: 'OnApplicationShutdown' },
  };

/** The interfaces of the lifecycle hooks, dropped from `implements`. */
export const LIFECYCLE_FACES: ReadonlySet<string> = new Set(
  Object.values(LIFECYCLE).map((l) => l.face),
);

/** The methods of the Logger of NestJS and the method of a Leyyo logger for each. */
export const LOG_METHODS: Readonly<Record<string, string>> = {
  log: 'info',
  verbose: 'debug',
  debug: 'debug',
  warn: 'warn',
  error: 'error',
  fatal: 'fatal',
};

/** The Nest scopes of `@Injectable({ scope })` and the Leyyo scope of each; `DEFAULT` is none. */
export const SCOPES: Readonly<Record<string, string | undefined>> = {
  DEFAULT: undefined,
  REQUEST: 'call',
  TRANSIENT: 'transient',
};

/** The exceptions of `@nestjs/common` and the error class of `@leyyo/core` for each. */
export const EXCEPTIONS: Readonly<Record<string, string>> = {
  BadRequestException: 'BadRequestError',
  UnauthorizedException: 'UnauthorizedError',
  ForbiddenException: 'ForbiddenError',
  NotFoundException: 'NotFoundError',
  MethodNotAllowedException: 'MethodNotAllowedError',
  NotAcceptableException: 'NotAcceptableError',
  RequestTimeoutException: 'RequestTimeoutError',
  ConflictException: 'ConflictError',
  GoneException: 'GoneError',
  PreconditionFailedException: 'PreconditionFailedError',
  PayloadTooLargeException: 'ContentTooLargeError',
  UnsupportedMediaTypeException: 'UnsupportedMediaTypeError',
  MisdirectedException: 'MisdirectedRequestError',
  UnprocessableEntityException: 'UnprocessableContentError',
  InternalServerErrorException: 'InternalServerError',
  NotImplementedException: 'NotImplementedError',
  BadGatewayException: 'BadGatewayError',
  ServiceUnavailableException: 'ServiceUnavailableError',
  GatewayTimeoutException: 'GatewayTimeoutError',
  HttpVersionNotSupportedException: 'HttpVersionNotSupportedError',
};

/** The statuses of `HttpStatus` (by name and by number) and the error class of each. */
export const STATUS_ERRORS: Readonly<Record<string, string>> = {
  BAD_REQUEST: 'BadRequestError',
  '400': 'BadRequestError',
  UNAUTHORIZED: 'UnauthorizedError',
  '401': 'UnauthorizedError',
  PAYMENT_REQUIRED: 'PaymentRequiredError',
  '402': 'PaymentRequiredError',
  FORBIDDEN: 'ForbiddenError',
  '403': 'ForbiddenError',
  NOT_FOUND: 'NotFoundError',
  '404': 'NotFoundError',
  CONFLICT: 'ConflictError',
  '409': 'ConflictError',
  GONE: 'GoneError',
  '410': 'GoneError',
  UNPROCESSABLE_ENTITY: 'UnprocessableContentError',
  '422': 'UnprocessableContentError',
  TOO_MANY_REQUESTS: 'TooManyRequestsError',
  '429': 'TooManyRequestsError',
  INTERNAL_SERVER_ERROR: 'InternalServerError',
  '500': 'InternalServerError',
  NOT_IMPLEMENTED: 'NotImplementedError',
  '501': 'NotImplementedError',
  BAD_GATEWAY: 'BadGatewayError',
  '502': 'BadGatewayError',
  SERVICE_UNAVAILABLE: 'ServiceUnavailableError',
  '503': 'ServiceUnavailableError',
  GATEWAY_TIMEOUT: 'GatewayTimeoutError',
  '504': 'GatewayTimeoutError',
};

/** A field rule of Leyyo: its decorator name and package. */
export interface LeyyoRule {
  readonly name: string;
  readonly module: string;
  /** Whether the class-validator arguments are kept (the options object always goes). */
  readonly keepsArgs: boolean;
  /** What the rule is given instead, as source: `{ code: 'alpha-3' }`. */
  readonly args?: string;
}

const rule = (name: string, module: string, keepsArgs = true, args?: string): LeyyoRule => ({
  name,
  module,
  keepsArgs,
  ...(args === undefined ? {} : { args }),
});

/** The validators of class-validator and the field rule of Leyyo for each. */
export const VALIDATORS: Readonly<Record<string, LeyyoRule>> = {
  IsEmail: rule('Email', LEYYO.core, false),
  IsUrl: rule('Url', LEYYO.core, false),
  IsUUID: rule('IsUuid', LEYYO.validator, false),
  MinLength: rule('MinLength', LEYYO.validator),
  MaxLength: rule('MaxLength', LEYYO.validator),
  Min: rule('Min', LEYYO.validator),
  Max: rule('Max', LEYYO.validator),
  Matches: rule('Matches', LEYYO.validator),
  IsIn: rule('IsIn', LEYYO.validator),
  IsNotIn: rule('NotIn', LEYYO.validator),
  Equals: rule('Equals', LEYYO.validator),
  NotEquals: rule('NotEqual', LEYYO.validator),
  Contains: rule('Contains', LEYYO.validator),
  NotContains: rule('NotContain', LEYYO.validator),
  IsPositive: rule('IsPositive', LEYYO.validator),
  IsNegative: rule('IsNegative', LEYYO.validator),
  IsDivisibleBy: rule('IsDivisibleBy', LEYYO.validator),
  IsNotEmpty: rule('NotEmpty', LEYYO.validator, false),
  IsEmpty: rule('IsEmpty', LEYYO.validator, false),
  ArrayMinSize: rule('MinItems', LEYYO.validator),
  ArrayMaxSize: rule('MaxItems', LEYYO.validator),
  ArrayUnique: rule('NotDuplicated', LEYYO.validator, false),
  IsPhoneNumber: rule('IsPhoneNumber', LEYYO.validator, false),
  IsIBAN: rule('IsIban', LEYYO.validator, false),
  IsCreditCard: rule('IsCardNumber', LEYYO.validator, false),
  IsIP: rule('IsIp', LEYYO.validator, false),
  IsISO8601: rule('IsIsoDateTime', LEYYO.validator, false),
  IsDateString: rule('IsIsoDateTime', LEYYO.validator, false),
  IsISO31661Alpha2: rule('IsCountry', LEYYO.geo, false),
  IsISO31661Alpha3: rule('IsCountry', LEYYO.geo, false, "{ code: 'alpha-3' }"),
  IsCurrency: rule('IsCurrency', LEYYO.geo, false),
  IsLocale: rule('IsLocale', LEYYO.format, false),
  IsHexColor: rule('IsHexColor', LEYYO.format, false),
  IsLatitude: rule('IsLatitude', LEYYO.format, false),
  IsLongitude: rule('IsLongitude', LEYYO.format, false),
  IsMongoId: rule('IsMongoId', LEYYO.format, false),
  IsBIC: rule('IsBic', LEYYO.format, false),
  IsSemVer: rule('IsSemVer', LEYYO.format, false),
  IsMimeType: rule('IsMimeType', LEYYO.format, false),
};

/**
 * The decorators of class-validator and class-transformer that only say the type or the
 * presence of a field: `@Field` says both, so they go.
 */
export const TYPE_DECORATORS: Readonly<Record<string, string | undefined>> = {
  IsString: 'leyyo.core.PlainText',
  IsNumber: 'number',
  IsInt: 'leyyo.core.Integer',
  IsBoolean: 'boolean',
  IsDate: 'date',
  IsDateString: 'leyyo.core.PlainText',
  IsISO8601: 'leyyo.core.PlainText',
  IsArray: undefined,
  IsObject: undefined,
  IsOptional: undefined,
  IsDefined: undefined,
  ValidateNested: undefined,
  Type: undefined,
};

/** The decorators of class-transformer that keep their name in `@leyyo/core`. */
export const SAME_NAMES: ReadonlySet<string> = new Set(['Exclude', 'Expose']);

/** The mapped types of `@nestjs/mapped-types` and `@nestjs/swagger`; the same in `@leyyo/core`. */
export const MAPPED_TYPES: ReadonlySet<string> = new Set([
  'PartialType',
  'PickType',
  'OmitType',
  'IntersectionType',
]);

/** A place the converter leaves to the developer: its reason code and the fix. */
export interface ManualFix {
  readonly reason: ConvertReason;
  readonly fix: string;
}

/** The classes of the request pipeline (by the interface they implement) and what each becomes. */
export const PIPELINE_FACES: Readonly<Record<string, ManualFix>> = {
  CanActivate: {
    reason: 'guard',
    fix: 'a check: defineCheck (leyyo generate middleware <Name> --kind check), put on the class or method that used @UseGuards',
  },
  NestInterceptor: {
    reason: 'interceptor',
    fix: 'defineInterceptor (leyyo generate middleware <Name> --kind interceptor), or defineMethodInterceptor for a service method',
  },
  PipeTransform: {
    reason: 'pipe',
    fix: 'a field pipe (definePipe, leyyo generate pipe <Name>) on the fields of the input DTO',
  },
  NestMiddleware: {
    reason: 'middleware',
    fix: 'an enricher or a check (leyyo generate middleware <Name> --kind enricher|check), added with pipeline.use',
  },
  ExceptionFilter: {
    reason: 'exception-filter',
    fix: 'an error class per case (leyyo generate error <Name>), or @ErrorFilter of @leyyo/server to change an answer',
  },
};

/** What a guard for the whole application has to know: its open routes may not stay open. */
export const APP_GUARD_OPEN =
  'When it checks the caller by itself (an API key, a signature: the tag secures-itself), @Public() never drops it: put it on the routes that need it instead of the whole application';

/** The decorators of NestJS on a class or a method that the converter leaves, and their fix. */
export const PIPELINE_DECORATORS: Readonly<Record<string, ManualFix>> = {
  UseGuards: {
    reason: 'guard',
    fix: 'a check (defineCheck, leyyo generate middleware <Name> --kind check) on the class or the method',
  },
  UseInterceptors: {
    reason: 'interceptor',
    fix: 'an interceptor (defineInterceptor, leyyo generate middleware <Name> --kind interceptor)',
  },
  UsePipes: {
    reason: 'pipe',
    fix: 'the fields of the input DTO cast and validate; a field pipe (definePipe) for the rest',
  },
  UseFilters: {
    reason: 'exception-filter',
    fix: 'an error class per case, or @ErrorFilter of @leyyo/server',
  },
  SetMetadata: {
    reason: 'reflect-metadata',
    fix: 'an own decorator (leyyo generate decorator <Name>) read by the check',
  },
  MessagePattern: {
    reason: 'microservice',
    fix: 'a listener of a broker host (leyyo generate listener <Name>, leyyo/broker-mono)',
  },
  EventPattern: {
    reason: 'microservice',
    fix: 'a listener of a broker host (leyyo generate listener <Name>, leyyo/broker-mono)',
  },
  Header: {
    reason: 'response-decorator',
    fix: 'set the header on the answer in the handler (the handler context)',
  },
  Redirect: {
    reason: 'response-decorator',
    fix: 'answer a redirect of @leyyo/server from the handler',
  },
  Render: {
    reason: 'response-decorator',
    fix: 'render with @leyyo/server-render and answer the text',
  },
  Sse: { reason: 'response-decorator', fix: '@EventStream of @leyyo/common-http' },
};
