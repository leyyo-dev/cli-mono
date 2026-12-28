import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { sourceNames } from '@leyyo/cli-manifest/names';
import { inlineDecorators } from './fixture.ts';
import {
  checkConvert,
  clearConvert,
  cli,
  CONVERT_JSON,
  CONVERT_MD,
  convertMarkers,
  convertNest,
  doctor,
  readConvertRecord,
  renderConvertRecord,
  renderConvertReport,
  type ConvertItem,
  type Shell,
} from '@leyyo/cli';

/** The kinds of notes `leyyo convert clear` removes. */
const NOTE_KINDS_OF_CLEAR: readonly string[] = ['replaced', 'new', 'moved', 'redundant'];

/** The package.json of a NestJS service of Velo, the bicycle shop chain of the samples. */
const PACKAGE = JSON.stringify({
  name: '@velo/rentals',
  dependencies: {
    '@nestjs/common': '^11.1.0',
    '@nestjs/core': '^11.1.0',
    '@nestjs/config': '^4.0.0',
    'class-validator': '^0.14.2',
    'class-transformer': '^0.5.1',
    'reflect-metadata': '^0.2.2',
    rxjs: '^7.8.2',
  },
});

const TSCONFIG = `{
  "compilerOptions": {
    "module": "commonjs",
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true,
    "target": "ES2021"
  }
}
`;

const MAIN = `import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
  app.enableCors();
  app.enableShutdownHooks();
  app.set('trust proxy', 1);
  await app.listen(7380);
}
bootstrap();
`;

const APP_MODULE = `import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { RentalsModule } from './rentals/rentals.module';

@Module({
  imports: [ConfigModule.forRoot(), RentalsModule],
})
export class AppModule {}
`;

const RENTALS_MODULE = `import { Module } from '@nestjs/common';
import { RentalsController } from './rentals.controller';
import { RentalsService } from './rentals.service';
import { BranchClock } from './branch-clock';

@Module({
  controllers: [RentalsController],
  providers: [
    RentalsService,
    BranchClock,
    { provide: 'MAX_RENTAL_DAYS', useValue: 14 },
    { provide: 'BRANCH_NAME', useValue: 'main', durable: true },
  ],
  exports: [RentalsService],
})
export class RentalsModule {}
`;

const DTO = `import { Type } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateNested,
  IsDateString,
  MinLength,
} from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';

export enum BikeCategory {
  City = 'city',
  Mountain = 'mountain',
}

export class RiderDto {
  @IsString()
  @Length(2, 60)
  name: string;

  @IsEmail()
  email: string;
}

export class CreateRentalDto {
  @IsUUID('4')
  bikeId: string;

  @IsInt()
  @Min(1)
  @Max(14)
  days: number;

  @ValidateNested()
  @Type(() => RiderDto)
  rider: RiderDto;

  @IsOptional()
  @IsString({ each: true })
  tags?: string[];

  @IsEnum(BikeCategory)
  category: BikeCategory;

  @IsDateString()
  startsAt: string;

  @MinLength(3, { message: 'too short' })
  note: string;
}

export class UpdateRentalDto extends PartialType(CreateRentalDto) {}
`;

const SERVICE = `import {
  ConflictException,
  forwardRef,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  OnApplicationShutdown,
  OnModuleInit,
  Scope,
} from '@nestjs/common';
import { BranchClock } from './branch-clock';
import { CreateRentalDto } from './rental.dto';

@Injectable({ scope: Scope.REQUEST })
export class RentalsService implements OnModuleInit, OnApplicationShutdown {
  private readonly rentals = new Map<string, CreateRentalDto>();
  private readonly openedAt: number;

  constructor(
    @Inject(forwardRef(() => BranchClock)) private readonly clock: BranchClock,
    started: BranchClock,
  ) {
    this.openedAt = started.now();
  }

  onModuleInit(): void {
    this.rentals.clear();
  }

  onApplicationShutdown(): void {
    this.rentals.clear();
  }

  one(id: string): CreateRentalDto {
    const rental = this.rentals.get(id);
    if (rental === undefined) {
      throw new NotFoundException(\`No rental \${id}\`);
    }
    return rental;
  }

  book(dto: CreateRentalDto): void {
    if (this.rentals.has(dto.bikeId)) {
      throw new HttpException('The bike is out', HttpStatus.CONFLICT);
    }
    if (dto.days > 14) {
      throw new ConflictException('Too long', { cause: new Error('limit') });
    }
    this.rentals.set(dto.bikeId, dto);
  }
}
`;

const CLOCK = `import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class BranchClock {
  constructor(@Inject('TIME_ZONE') private readonly zone: string, private readonly config: ConfigService) {}

  now(): number {
    return Date.now();
  }

  openHour(): number {
    return this.config.get<number>('BRANCH_OPEN_HOUR', 9);
  }

  label(): string {
    return \`\${this.config.getOrThrow<string>('BRANCH_LABEL')} \${this.config.get('PORT') ?? ''}\`;
  }
}
`;

const ERROR = `import { ConflictException } from '@nestjs/common';

export class BikeTakenException extends ConflictException {
  constructor() {
    super('The bike is rented by someone else');
  }
}
`;

const CONTROLLER = `import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Session,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiOkResponse } from '@nestjs/swagger';
import { RentalsService } from './rentals.service';
import { CreateRentalDto, UpdateRentalDto } from './rental.dto';
import { BranchGuard } from '../branch.guard';
import { CurrentUser } from '../current-user.decorator';

@ApiTags('rentals')
@Controller('rentals')
export class RentalsController {
  constructor(private readonly rentals: RentalsService) {}

  @Get(':id')
  @ApiOperation({ summary: 'One rental' })
  @ApiOkResponse({ type: CreateRentalDto })
  one(@Param('id', ParseUUIDPipe) id: string): CreateRentalDto {
    return this.rentals.one(id);
  }

  @Post()
  @HttpCode(201)
  @UseGuards(BranchGuard)
  book(@Body() dto: CreateRentalDto, @Headers('branch-code') branch: string): void {
    this.rentals.book(dto);
    void branch;
  }

  @Patch(':id')
  change(@Param('id') id: string, @Body() dto: UpdateRentalDto, @Req() req: unknown): string {
    return \`\${id} \${String(dto.days)} \${String(req)}\`;
  }

  @Get('mine')
  mine(@CurrentUser() rider: string, @Session() session: unknown): string {
    return \`\${rider} \${String(session)}\`;
  }

  @Delete(':id')
  cancel(@Body() dto: CreateRentalDto, @Query() filter: UpdateRentalDto): void {
    void dto;
    void filter;
  }
}
`;

const GUARD = `import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';

@Injectable()
export class BranchGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    return context.getHandler() !== undefined;
  }
}
`;

const SPEC = `import { Test } from '@nestjs/testing';
import { RentalsService } from './rentals.service';

describe('RentalsService', () => {
  it('is defined', async () => {
    const module = await Test.createTestingModule({ providers: [RentalsService] }).compile();
    expect(module.get(RentalsService)).toBeDefined();
  });
});
`;

const USER = `import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().user);
`;

/** A NestJS project of Velo's rentals: modules, a controller, a service, DTOs, an error, a guard. */
function makeNest(): string {
  return testKit.tempFolder({
    'package.json': PACKAGE,
    'tsconfig.json': TSCONFIG,
    'src/main.ts': MAIN,
    'src/app.module.ts': APP_MODULE,
    'src/branch.guard.ts': GUARD,
    'src/rentals/rentals.module.ts': RENTALS_MODULE,
    'src/rentals/rental.dto.ts': DTO,
    'src/rentals/rentals.service.ts': SERVICE,
    'src/rentals/branch-clock.ts': CLOCK,
    'src/rentals/bike-taken.exception.ts': ERROR,
    'src/rentals/rentals.controller.ts': CONTROLLER,
    'src/rentals/rentals.service.spec.ts': SPEC,
    'src/current-user.decorator.ts': USER,
    '.env.example': 'RENTALS_MAX_DAYS=14\n',
  }).path;
}

/** The package.json of Velo's shop service, for the pipeline, the config and the tokens. */
const SHOP_PACKAGE = JSON.stringify({
  name: '@velo/shop',
  dependencies: {
    '@nestjs/common': '^11.1.0',
    '@nestjs/core': '^11.1.0',
    '@nestjs/config': '^4.0.0',
    '@nestjs/microservices': '^11.1.0',
    rxjs: '^7.8.2',
  },
});

const SHOP_MAIN = `import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { AppModule } from './app.module';
import { TimingInterceptor } from './timing.interceptor';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const logger = new Logger('Bootstrap');
  app.useGlobalInterceptors(new TimingInterceptor());
  await app.listen(3000);
  logger.log('started');
  logger.log(\`port \${3000}\`);
}
bootstrap();
`;

const SHOP_MODULE = `import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ShopController } from './shop.controller';
import { OrdersListener } from './orders.listener';
import { TenantMiddleware } from './tenant.middleware';
import { Clock } from './clock';
import { Mailer } from './mailer';
import { SHOP_NAME } from './shop.tokens';
import mailConfig from './config/mail.config';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, load: [mailConfig] })],
  controllers: [ShopController, OrdersListener],
  providers: [Clock, Mailer, { provide: SHOP_NAME, useFactory: (clock: Clock) => (clock.open() ? 'Velo' : ''), inject: [Clock] }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(TenantMiddleware).forRoutes('*');
  }
}
`;

const SHOP_CLOCK = `import { Injectable } from '@nestjs/common';

@Injectable()
export class Clock {
  open(): boolean {
    return true;
  }
}
`;

const OPEN_GUARD = `import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Clock } from './clock';

@Injectable()
export class OpenGuard implements CanActivate {
  constructor(private readonly clock: Clock) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    if (req.headers['x-key'] === undefined) {
      throw new UnauthorizedException('No key');
    }
    return this.clock.open();
  }
}
`;

const ROLE_GUARD = `import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

@Injectable()
export class RoleGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    return this.reflector.get<string[]>('roles', context.getHandler()) !== undefined;
  }
}
`;

const TIMING = `import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

@Injectable()
export class TimingInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const started = Date.now();
    return next.handle().pipe(map((data) => ({ data, ms: Date.now() - started })));
  }
}
`;

const SLUG_PIPE = `import { Injectable, PipeTransform } from '@nestjs/common';

@Injectable()
export class SlugPipe implements PipeTransform {
  transform(value: string): string {
    return value.trim().toLowerCase();
  }
}
`;

const TENANT = `import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';

@Injectable()
export class TenantMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    const tenant = req.headers['x-tenant'];
    void tenant;
    next();
  }
}
`;

const SHOP_CONTROLLER = `import { Controller, Get, Logger, Param, Req, UseGuards, UseInterceptors } from '@nestjs/common';
import { OpenGuard } from './open.guard';
import { RoleGuard } from './role.guard';
import { SlugPipe } from './slug.pipe';
import { TimingInterceptor } from './timing.interceptor';
import { ShopDto } from './shop.dto';

@Controller('shops')
@UseGuards(OpenGuard)
export class ShopController {
  private readonly logger = new Logger(ShopController.name);

  @Get(['by-slug/:slug', 'slug/:slug'])
  @UseInterceptors(TimingInterceptor)
  @UseGuards(RoleGuard)
  one(@Param('slug', SlugPipe) slug: string, @Req() req: { headers: Record<string, string> }): ShopDto {
    this.logger.log('one shop');
    this.logger.verbose(\`shop \${slug}\`);
    return { slug, tenant: req.headers['x-tenant'] ?? '' };
  }

  @Get()
  all(): Promise<ShopDto[]> {
    return Promise.resolve([]);
  }
}
`;

const SHOP_DTO = `import { IsString, MaxLength } from 'class-validator';

export class ShopDto {
  @IsString()
  @MaxLength(40, { each: true })
  slug: string;

  @IsString()
  tenant: string;
}
`;

const SHOP_ERROR = `import { HttpException, HttpStatus } from '@nestjs/common';

export class ShopClosedException extends HttpException {
  constructor() {
    super('The shop is closed', HttpStatus.CONFLICT);
  }
}
`;

const MAIL_CONFIG = `import { registerAs } from '@nestjs/config';

export default registerAs('mail', () => ({
  host: process.env.MAIL_HOST ?? 'localhost',
  port: parseInt(process.env.MAIL_PORT ?? '25', 10),
  sender: process.env.MAIL_FROM,
}));
`;

const MAILER = `import { Inject, Injectable } from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import mailConfig from './config/mail.config';
import { SHOP_NAME } from './shop.tokens';

@Injectable()
export class Mailer {
  constructor(
    @Inject(mailConfig.KEY) private readonly mail: ConfigType<typeof mailConfig>,
    @Inject(SHOP_NAME) private readonly shopName: string,
  ) {}

  sender(): string {
    return \`\${this.shopName} <\${this.mail.sender ?? this.mail.host}>\`;
  }
}
`;

const SHOP_TOKENS = `export const SHOP_NAME = 'SHOP_NAME';
`;

const ORDERS_LISTENER = `import { Controller } from '@nestjs/common';
import { EventPattern, MessagePattern, Payload } from '@nestjs/microservices';
import { ShopDto } from './shop.dto';

@Controller()
export class OrdersListener {
  @EventPattern('orders.order-created')
  created(@Payload() order: ShopDto): void {
    void order;
  }

  @EventPattern('order_paid')
  paid(@Payload() order: ShopDto): void {
    void order;
  }

  @MessagePattern('orders.count')
  count(): number {
    return 0;
  }
}
`;

/** Velo's shop: guards, an interceptor, a pipe, middleware, loggers, an HttpException subclass. */
function makeShop(): string {
  return testKit.tempFolder({
    'package.json': SHOP_PACKAGE,
    'src/main.ts': SHOP_MAIN,
    'src/app.module.ts': SHOP_MODULE,
    'src/clock.ts': SHOP_CLOCK,
    'src/open.guard.ts': OPEN_GUARD,
    'src/role.guard.ts': ROLE_GUARD,
    'src/timing.interceptor.ts': TIMING,
    'src/slug.pipe.ts': SLUG_PIPE,
    'src/tenant.middleware.ts': TENANT,
    'src/shop.controller.ts': SHOP_CONTROLLER,
    'src/shop.dto.ts': SHOP_DTO,
    'src/shop-closed.exception.ts': SHOP_ERROR,
    'src/config/mail.config.ts': MAIL_CONFIG,
    'src/mailer.ts': MAILER,
    'src/shop.tokens.ts': SHOP_TOKENS,
    'src/orders.listener.ts': ORDERS_LISTENER,
  }).path;
}

/** The package.json of Velo's catalog, a GraphQL service. */
const CATALOG_PACKAGE = JSON.stringify({
  name: '@velo/catalog',
  dependencies: {
    '@nestjs/common': '^11.1.0',
    '@nestjs/core': '^11.1.0',
    '@nestjs/graphql': '^13.1.0',
    '@nestjs/apollo': '^13.1.0',
    graphql: '^16.11.0',
  },
});

const CATALOG_MAIN = `import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  await app.listen(7390);
}
bootstrap();
`;

const CATALOG_MODULE = `import { Module } from '@nestjs/common';
import { GraphQLModule } from '@nestjs/graphql';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { BikeResolver } from './bike.resolver';

@Module({
  imports: [GraphQLModule.forRoot<ApolloDriverConfig>({ driver: ApolloDriver, autoSchemaFile: 'schema.gql' })],
  providers: [BikeResolver],
})
export class AppModule {}
`;

const BIKE = `import { Directive, Field, ID, InputType, Int, ObjectType, registerEnumType, createUnionType } from '@nestjs/graphql';

export enum BikeKind {
  CITY = 'CITY',
  Mountain = 'mountain',
}

registerEnumType(BikeKind, { name: 'BikeKind' });

@ObjectType({ description: 'A bicycle of the shop' })
@Directive('@key(fields: "id")')
export class Bike {
  @Field(() => ID)
  id: string;

  @Field({ nullable: true, description: 'The name on the frame' })
  name?: string;

  @Field(() => Int)
  gears: number;

  @Field(() => [String])
  tags: string[];

  @Field(() => BikeKind)
  kind: BikeKind;
}

@ObjectType()
export class Part {
  @Field()
  title: string;
}

export const SearchResult = createUnionType({
  name: 'SearchResult',
  types: () => [Bike, Part] as const,
});

@InputType()
export class NewBike {
  @Field()
  name: string;

  @Field(() => Int, { defaultValue: 1 })
  gears: number;
}
`;

const BIKE_RESOLVER = `import { Args, Int, Mutation, Parent, Query, ResolveField, Resolver, Subscription } from '@nestjs/graphql';
import { Bike, NewBike, SearchResult } from './bike.model';

@Resolver(() => Bike)
export class BikeResolver {
  @Query(() => Bike, { nullable: true })
  bike(@Args('id') id: string): Bike | undefined {
    return undefined;
  }

  @Query(() => [SearchResult], { name: 'search' })
  find(@Args('text') text: string, @Args('limit', { type: () => Int, nullable: true }) limit?: number): Array<Bike> {
    return [];
  }

  @Mutation(() => Bike)
  addBike(@Args('input') input: NewBike): Bike {
    return { id: '1', name: input.name, gears: input.gears, tags: [], kind: 'CITY' as never };
  }

  @ResolveField(() => Int)
  wheels(@Parent() bike: Bike): number {
    return bike.gears > 0 ? 2 : 0;
  }

  @Subscription(() => Bike)
  bikeAdded() {
    return undefined;
  }
}
`;

const SCHEMA_GQL = `type Query {
  bike(id: String!): Bike
}
`;

/** Velo's catalog: a GraphQL service of @nestjs/graphql (code first). */
function makeCatalog(): string {
  return testKit.tempFolder({
    'package.json': CATALOG_PACKAGE,
    'src/main.ts': CATALOG_MAIN,
    'src/app.module.ts': CATALOG_MODULE,
    'src/bike.model.ts': BIKE,
    'src/bike.resolver.ts': BIKE_RESOLVER,
    'schema.gql': SCHEMA_GQL,
  }).path;
}

/** The package.json of Velo's reviews, a GraphQL subgraph with subscriptions. */
const REVIEWS_PACKAGE = JSON.stringify({
  name: '@velo/reviews',
  dependencies: {
    '@nestjs/common': '^11.1.0',
    '@nestjs/core': '^11.1.0',
    '@nestjs/graphql': '^13.1.0',
    graphql: '^16.11.0',
    'graphql-subscriptions': '^3.0.0',
  },
});

const REVIEW = `import { Directive, Field, ID, Int, ObjectType } from '@nestjs/graphql';

@ObjectType()
@Directive('@key(fields: "id")')
@Directive('@key(fields: "bikeId stars")')
@Directive('@key(fields: "text", resolvable: false)')
export class Review {
  @Field(() => ID)
  id: string;

  @Field()
  bikeId: string;

  @Field(() => Int)
  stars: number;

  @Field()
  text: string;
}
`;

const REVIEW_RESOLVER = `import { Args, Int, Mutation, Resolver, ResolveReference, Subscription } from '@nestjs/graphql';
import { PubSub } from 'graphql-subscriptions';
import { Review } from './review.model';

const pubSub = new PubSub();

@Resolver(() => Review)
export class ReviewResolver {
  @Mutation(() => Review)
  async addReview(@Args('bikeId') bikeId: string, @Args('stars', { type: () => Int }) stars: number): Promise<Review> {
    const review = { id: '1', bikeId, stars, text: '' };
    await pubSub.publish('reviewAdded', { reviewAdded: review });
    return review;
  }

  @Subscription(() => Review, {
    filter: (payload, variables) => payload.reviewAdded.bikeId === variables.bikeId,
  })
  reviewAdded(@Args('bikeId') bikeId: string) {
    return pubSub.asyncIterableIterator('reviewAdded');
  }

  @Subscription(() => Int, { name: 'starsGiven', resolve: (value) => value.reviewAdded.stars })
  stars() {
    return pubSub.asyncIterator('reviewAdded');
  }

  @ResolveReference()
  resolveReference(reference: { __typename: string; id: string }): Review {
    return { id: reference.id, bikeId: '', stars: 0, text: '' };
  }
}
`;

const FEED_RESOLVER = `import { Inject } from '@nestjs/common';
import { Resolver, Subscription } from '@nestjs/graphql';
import { PubSub } from 'graphql-subscriptions';
import { Review } from './review.model';

@Resolver(() => Review)
export class FeedResolver {
  constructor(@Inject('PUB_SUB') private readonly pubSub: PubSub) {}

  @Subscription(() => Review, { filter(this: FeedResolver, payload) { return payload !== undefined; } })
  reviewFlagged() {
    return this.pubSub.asyncIterableIterator('reviewFlagged');
  }

  async flag(review: Review): Promise<void> {
    await this.pubSub.publish('reviewFlagged', { reviewFlagged: review });
  }
}
`;

/** Velo's reviews: subscriptions over a PubSub of NestJS and a reference resolver. */
function makeReviews(files: Record<string, string> = {}): string {
  return testKit.tempFolder({
    'package.json': REVIEWS_PACKAGE,
    'src/main.ts': CATALOG_MAIN,
    'src/review.model.ts': REVIEW,
    'src/review.resolver.ts': REVIEW_RESOLVER,
    'src/feed.resolver.ts': FEED_RESOLVER,
    ...files,
  }).path;
}

const read = (dir: string, file: string): string => fs.readFileSync(path.join(dir, file), 'utf8');

/** The items of a report of one kind and reason. */
const itemsOf = (items: readonly ConvertItem[], kind: string, reason?: string): ConvertItem[] =>
  items.filter((i) => i.kind === kind && (reason === undefined || i.reason === reason));

/** The one item of a kind and reason. */
function itemOf(items: readonly ConvertItem[], kind: string, reason: string): ConvertItem {
  const [item] = itemsOf(items, kind, reason);
  assert.ok(item !== undefined, `${kind} ${reason}`);
  return item;
}

/** A shell of a git repository: `git mv` renames the file, every call is recorded. */
class GitShell implements Shell {
  readonly calls: string[] = [];

  capture(command: string, args: readonly string[], cwd: string): string {
    this.calls.push([command, ...args].join(' '));
    if (args[0] === 'mv') {
      fs.renameSync(path.join(cwd, args[1] ?? ''), path.join(cwd, args[2] ?? ''));
    }
    return 'true';
  }

  run(command: string, args: readonly string[]): void {
    // Nothing runs.
    this.calls.push([command, ...args].join(' '));
  }
}

/** A shell outside a git repository: every git call fails, as `git rev-parse` there. */
const noGit: Shell = {
  capture: () => {
    throw new Error('not a git repository');
  },
  run: () => undefined,
};

describe('convert nest', () => {
  test('[cli-t88] a dry run reports every item and touches no file', () => {
    const dir = makeNest();
    const before = read(dir, 'src/rentals/rentals.controller.ts');
    const report = convertNest(dir);
    assert.equal(report.isWrite, false);
    assert.equal(report.prefix, 'velo.rentals');
    testMatch.same(report.written, []);
    assert.equal(read(dir, 'src/rentals/rentals.controller.ts'), before);
    assert.equal(read(dir, 'tsconfig.json'), TSCONFIG);
    assert.ok(!fs.existsSync(path.join(dir, CONVERT_JSON)));
    assert.ok(!fs.existsSync(path.join(dir, 'src/rentals/bike-taken.error.ts')));
    assert.ok(fs.existsSync(path.join(dir, 'src/app.module.ts')));
    assert.equal(report.items.length, report.record.items.length);
    assert.ok(itemsOf(report.items, 'manual').length >= 6);
    assert.ok(report.changed.includes('src/rentals/rentals.controller.ts'));
    assert.ok(report.changed.includes('src/rentals/bike-taken.error.ts'));
    assert.ok(report.changed.includes('src/app.module.ts'));
    testMatch.same(report.dependencies.remove, [
      '@nestjs/common',
      '@nestjs/config',
      '@nestjs/core',
      'class-transformer',
      'class-validator',
      'reflect-metadata',
      'rxjs',
    ]);
    testMatch.same(report.dependencies.add, [
      '@leyyo/common-http',
      '@leyyo/core',
      '@leyyo/doc',
      '@leyyo/rule-validator',
      '@leyyo/server',
      '@leyyo/server-node',
    ]);
    const text = renderConvertReport(report);
    assert.ok(text.startsWith('leyyo convert nest (dry run, nothing written): '));
    assert.ok(
      text.includes(
        'moved: src/rentals/bike-taken.exception.ts -> src/rentals/bike-taken.error.ts',
      ),
    );
    assert.ok(text.includes('# leyyo convert'));
  });

  test('[cli-t89] a controller: its path, routes, one input DTO per route, accessors, regions', () => {
    const dir = makeNest();
    convertNest(dir, { isWrite: true, shell: noGit });
    const out = read(dir, 'src/rentals/rentals.controller.ts');
    assert.match(
      out,
      /^\/\/ leyyo-convert#\d+:replaced > 19 changes: 9 routes, 5 decorators, 4 imports, 1 injection\n/,
    );
    // Only what the regions keep stays of NestJS.
    assert.ok(out.includes("import { Body, Query, Session, UseGuards } from '@nestjs/common';\n"));
    assert.ok(!out.includes("'@nestjs/swagger'"));
    assert.ok(out.includes("import { Controller } from '@leyyo/server';"));
    assert.ok(
      out.includes(
        "import { Delete, Get, Header, Patch, Path, Post, Status } from '@leyyo/common-http';",
      ),
    );
    assert.ok(
      out.includes(
        "@Fqn(FQN)\n@Tag('rentals')\n@Controller({ path: '/rentals' })\nexport class RentalsController {",
      ),
    );
    assert.ok(
      out.includes('@Inject(RentalsService)\n  private accessor rentals!: RentalsService;'),
    );
    // A generated input DTO is a `new` note; the dropped ParseUUIDPipe a `redundant` one.
    assert.match(
      out,
      /\/\/ leyyo-convert#\d+:new input-dto > derived: the parameters of RentalsController\.one\n@Fqn\(FQN\)\nclass RentalsOneInput \{\n {2}@Path\(\)\n {2}@Field\('leyyo\.core\.PlainText'\)\n {2}@IsUuid\(\)\n {2}id!: string;\n\}/,
    );
    assert.match(
      out,
      / {2}\/\/ leyyo-convert#\d+:redundant param-pipe > why: the field is checked with @IsUuid\(\) > was: ParseUUIDPipe on id\n {2}@Input\(RentalsOneInput\)/,
    );
    // A guard stays live in its region, between the converted decorators.
    assert.match(
      out,
      /@Status\(201\)\n {2}\/\/ leyyo-convert#(\d+):start manual guard\n {2}\/\/ > problem: @UseGuards\(BranchGuard\)\n {2}\/\/ > fix: a check .*\n {2}@UseGuards\(BranchGuard\)\n {2}\/\/ leyyo-convert#\1:end\n {2}@Input\(RentalsBookInput\)/,
    );
    // @Req() is the request of the handler context; reading all of it is left in a region.
    assert.match(
      out,
      /\/\/ leyyo-convert#(\d+):start manual raw-request\n {2}\/\/ > problem: change reads \(the whole request\) of the request; CALL_REQUEST has only the headers, the query and the ip\n[^]*change\(input: RentalsChangeInput, ctx: HandlerContext\): string \{\n {4}const \{ id, \.\.\.dto \} = input;\n {4}const req = ctx\.get\(CALL_REQUEST\);[^]*\n {2}\/\/ leyyo-convert#\1:end/,
    );
    // A custom parameter decorator and a session: two regions around one method.
    assert.match(
      out,
      /leyyo-convert#(\d+):start manual param-decorator\n[^]*leyyo-convert#(\d+):start unsupported session\n[^]*mine\(@CurrentUser\(\) rider: string, @Session\(\) session: unknown\): string \{[^]*leyyo-convert#\2:end\n {2}\/\/ leyyo-convert#\1:end/,
    );
    // Two whole inputs: the parameters stay; an empty answer is a contract.
    assert.match(
      out,
      /leyyo-convert#\d+:contract empty-status > clients: cancel answers nothing: Leyyo answers 204 No Content, NestJS answered 200; add @Status\(200\) to keep it\n {2}\/\/ leyyo-convert#(\d+):start manual several-inputs\n[^]*cancel\(@Body\(\) dto: CreateRentalDto, @Query\(\) filter: UpdateRentalDto\): void \{[^]*leyyo-convert#\1:end/,
    );
  });

  test('[cli-t677] the decorators the converter writes stand on their own lines, also over a one-line NestJS member (cli-672)', () => {
    const dir = makeNest();
    // A NestJS DTO field and a route written on one line with their decorators.
    fs.writeFileSync(
      path.join(dir, 'src/rentals/branch.dto.ts'),
      "import { IsString } from 'class-validator';\n\nexport class BranchDto {\n  @IsString() code!: string;\n}\n",
    );
    convertNest(dir, { isWrite: true, shell: noGit });
    const files = fs
      .readdirSync(path.join(dir, 'src'), { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts'));
    assert.ok(files.length > 5, String(files.length));
    for (const file of files) {
      testMatch.same(inlineDecorators(read(dir, path.join('src', file))), [], file);
    }
    assert.ok(
      read(dir, 'src/rentals/branch.dto.ts').includes(
        "  @Field('leyyo.core.PlainText')\n  code!: string;",
      ),
    );
    assert.ok(
      read(dir, 'src/rentals/branch-clock.ts').includes(
        '  @Inject(TIME_ZONE)\n  private accessor zone!: string;\n  @InjectConfig(BranchConfig)\n  private accessor branchConfig!: BranchConfig;',
      ),
    );
  });

  test('[cli-t1114] the ISO 3166-1 rules become IsCountry of @leyyo/caller-geo, with the code NestJS checked', () => {
    const dir = makeNest();
    fs.writeFileSync(
      path.join(dir, 'src/rentals/branch.dto.ts'),
      "import { IsISO31661Alpha2, IsISO31661Alpha3 } from 'class-validator';\n\nexport class BranchDto {\n  @IsISO31661Alpha2()\n  country!: string;\n  @IsISO31661Alpha3()\n  origin!: string;\n}\n",
    );
    convertNest(dir, { isWrite: true, shell: noGit });
    const out = read(dir, 'src/rentals/branch.dto.ts');
    assert.ok(out.includes("import { IsCountry } from '@leyyo/caller-geo';"), out);
    assert.match(out, /@IsCountry\(\)\n {2}country!/);
    assert.match(out, /@IsCountry\(\{ code: 'alpha-3' \}\)\n {2}origin!/);
  });

  test('[cli-t90] DTOs: @Field from the type, the rules, a registered enum, a review of a message', () => {
    const dir = makeNest();
    convertNest(dir, { isWrite: true, shell: noGit });
    const out = read(dir, 'src/rentals/rental.dto.ts');
    assert.ok(!out.includes("'class-validator'"));
    assert.ok(!out.includes("'class-transformer'"));
    assert.ok(
      out.includes("import { defineEnum, Email, Field, Fqn, PartialType } from '@leyyo/core';"),
    );
    assert.ok(
      out.includes(
        "import { IsIsoDateTime, IsUuid, Max, MaxLength, Min, MinLength } from '@leyyo/rule-validator';",
      ),
    );
    assert.ok(
      out.includes(
        "@Field('leyyo.core.PlainText')\n  @MinLength(2)\n  @MaxLength(60)\n  name!: string;",
      ),
    );
    assert.ok(
      out.includes("@Field('leyyo.core.Integer')\n  @Min(1)\n  @Max(14)\n  days!: number;"),
    );
    assert.ok(out.includes("@Field('leyyo.core.PlainText[] | undefined')\n  tags?: string[];"));
    assert.ok(out.includes("@Field('velo.rentals.BikeCategory')\n  category!: BikeCategory;"));
    assert.match(
      out,
      /\}\n\/\/ leyyo-convert#\d+:new enum-registration > why: @IsEnum named it; Leyyo casts and checks BikeCategory by its registration\ndefineEnum\(BikeCategory, FQN\.of\('BikeCategory'\)\);/,
    );
    assert.match(
      out,
      / {2}\/\/ leyyo-convert#(\d+):start review validation-message\n {2}\/\/ > why: .*\n {2}\/\/ > was: @MinLength\(3, \{ message: 'too short' \}\)\n {2}@Field\('leyyo\.core\.PlainText'\)\n {2}@MinLength\(3\)\n {2}note!: string;\n {2}\/\/ leyyo-convert#\1:end/,
    );
    assert.ok(
      out.includes(
        '@Fqn(FQN)\nexport class UpdateRentalDto extends PartialType(CreateRentalDto) {}',
      ),
    );
  });

  test('[cli-t91] providers: scopes, accessors, lazy references, hooks; string keys become tokens, config keys @Config sections', () => {
    const dir = makeNest();
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const out = read(dir, 'src/rentals/rentals.service.ts');
    assert.ok(out.includes("@Injectable({ scope: 'call' })\nexport class RentalsService {"));
    assert.ok(
      out.includes('@Inject(lazyRef(() => BranchClock))\n  private accessor clock!: BranchClock;'),
    );
    assert.ok(out.includes('constructor() {\n    this.openedAt = this.started.now();\n  }'));
    assert.ok(out.includes('@OnBootstrap()\n  onModuleInit(): void {'));
    assert.ok(out.includes('@OnShutdown()\n  onApplicationShutdown(): void {'));
    const clock = read(dir, 'src/rentals/branch-clock.ts');
    // The string key is a typed token of src/tokens.ts; ConfigService one accessor per section.
    assert.ok(!clock.includes('@nestjs/'));
    assert.ok(clock.includes("import { Inject, Injectable, InjectConfig } from '@leyyo/core';"));
    assert.ok(clock.includes("import { TIME_ZONE } from '../tokens.ts';"));
    assert.ok(
      clock.includes(
        '  @Inject(TIME_ZONE)\n  private accessor zone!: string;\n  @InjectConfig(BranchConfig)\n  private accessor branchConfig!: BranchConfig;\n  @InjectConfig(AppConfig)\n  private accessor appConfig!: AppConfig;\n',
      ),
    );
    assert.ok(clock.includes('    return this.branchConfig.openHour;\n'));
    assert.ok(
      clock.includes("    return `${this.branchConfig.label} ${this.appConfig.port ?? ''}`;\n"),
    );
    const tokens = itemOf(report.items, 'new', 'token-file');
    assert.equal(
      read(dir, 'src/tokens.ts'),
      `${convertMarkers.note(tokens.id, 'new', 'token-file', tokens)}\nimport { token } from '@leyyo/core';\nimport { FQN } from './leyyo/namespace.ts';\n\nexport const TIME_ZONE = token<string>(FQN.of('TimeZone'));\nexport const MAX_RENTAL_DAYS = token<number>(FQN.of('MaxRentalDays'));\nexport const BRANCH_NAME = token<string>(FQN.of('BranchName'));\n`,
    );
    const branch = itemsOf(report.items, 'new', 'config-class').find(
      (i) => i.file === 'src/config/branch.config.ts',
    );
    assert.ok(branch !== undefined);
    assert.ok(
      read(dir, branch.file).endsWith(
        "@Config(FQN, { prefix: 'BRANCH' })\nexport class BranchConfig {\n  /** `BRANCH_OPEN_HOUR`. */\n  @Field('number')\n  openHour = 9;\n  /** `BRANCH_LABEL`. */\n  @Field('leyyo.core.PlainText')\n  label!: string;\n}\n",
      ),
    );
    assert.ok(
      read(dir, 'src/config/app.config.ts').includes(
        "@Config(FQN, { prefix: '' })\nexport class AppConfig {\n  /** `PORT`. */\n  @Field('leyyo.core.PlainText | undefined')\n  port?: string;\n}",
      ),
    );
    const env = itemOf(report.items, 'config', 'env-keys');
    assert.equal(env.file, '.env.example');
    assert.equal(
      env.to,
      'BRANCH_OPEN_HOUR → BranchConfig.openHour, BRANCH_LABEL → BranchConfig.label, PORT → AppConfig.port',
    );
    assert.ok(
      read(dir, '.env.example').startsWith(
        `# leyyo-convert#${String(env.id)}:config env-keys > to: `,
      ),
    );
  });

  test('[cli-t92] exceptions become the errors of @leyyo/core; an own exception is renamed and moved', () => {
    const dir = makeNest();
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const service = read(dir, 'src/rentals/rentals.service.ts');
    assert.ok(service.includes('throw new NotFoundError(`No rental ${id}`);'));
    assert.ok(service.includes("throw new ConflictError('The bike is out');"));
    const review = itemOf(report.items, 'review', 'exception-options');
    assert.ok(
      service.includes(
        `      // leyyo-convert#${String(review.id)}:start review exception-options\n`,
      ),
    );
    assert.ok(
      service.includes(
        `      throw new ConflictError('Too long', { cause: new Error('limit') });\n      // leyyo-convert#${String(review.id)}:end`,
      ),
    );
    assert.ok(!service.includes('@nestjs/common'));
    assert.ok(!fs.existsSync(path.join(dir, 'src/rentals/bike-taken.exception.ts')));
    const moved = itemOf(report.items, 'moved', 'exception-file');
    testMatch.like(moved, {
      file: 'src/rentals/bike-taken.error.ts',
      line: 1,
      from: 'src/rentals/bike-taken.exception.ts',
      was: 'BikeTakenException',
    });
    testMatch.same(report.moves, [
      {
        from: 'src/rentals/bike-taken.exception.ts',
        to: 'src/rentals/bike-taken.error.ts',
        isGit: false,
      },
    ]);
    const error = read(dir, 'src/rentals/bike-taken.error.ts');
    assert.match(
      error,
      /^\/\/ leyyo-convert#\d+:moved exception-file > was: BikeTakenException > from: src\/rentals\/bike-taken\.exception\.ts\n\/\/ leyyo-convert#\d+:replaced > 1 change: 1 error\nimport \{ ConflictError, ErrorDef \} from '@leyyo\/core';\nimport \{ FQN \} from '\.\.\/leyyo\/namespace\.ts';\n\n@ErrorDef\(FQN\)\nexport class BikeTakenError extends ConflictError \{/,
    );
  });

  test('[cli-t93] modules move to the entry point; the entry point starts the lifecycle', () => {
    const dir = makeNest();
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    // A custom provider is container.provide in the entry point; one with an unknown option stays.
    const provider = itemOf(report.items, 'manual', 'custom-provider');
    assert.equal(
      read(dir, 'src/rentals/rentals.module.ts'),
      `import { Module } from '@nestjs/common';\n\n@Module({\n  providers: [\n    // leyyo-convert#${String(provider.id)}:start manual custom-provider\n    // > problem: a custom provider of 'BRANCH_NAME' with options the converter does not know\n    // > fix: container.provide(BRANCH_NAME, { useValue | useClass | useFactory, deps, scope }) of @leyyo/core in the entry point; BRANCH_NAME is in src/tokens.ts\n    { provide: 'BRANCH_NAME', useValue: 'main', durable: true },\n    // leyyo-convert#${String(provider.id)}:end\n  ],\n})\nexport class RentalsModule {}\n`,
    );
    // The module with nothing left is deleted.
    assert.ok(!fs.existsSync(path.join(dir, 'src/app.module.ts')));
    testMatch.same(report.deleted, ['src/app.module.ts']);
    const main = read(dir, 'src/main.ts');
    assert.match(
      main,
      /\/\/ leyyo-convert#\d+:redundant empty-module > why: Leyyo has no modules; .* > was: @Module AppModule > from: src\/app\.module\.ts\n\/\/ leyyo-convert#\d+:redundant config-module > why: .* > was: ConfigModule\.forRoot\(\)\n\/\/ leyyo-convert#\d+:moved module-file > was: @Module RentalsModule > from: src\/rentals\/rentals\.module\.ts\nimport '\.\/rentals\/rentals\.controller\.ts';\nimport '\.\/rentals\/rentals\.service\.ts';\nimport '\.\/rentals\/branch-clock\.ts';\nimport \{ MAX_RENTAL_DAYS \} from '\.\/tokens\.ts';\nimport \{ container, lifecycle \} from '@leyyo\/core';\nimport \{ NodeHttpProvider \} from '@leyyo\/server-node';\n\ncontainer\.provide\(MAX_RENTAL_DAYS, \{ useValue: 14 \}\);\n/,
    );
    // forbidNonWhitelisted is new code to check, in a review region.
    assert.match(
      main,
      /leyyo-convert#(\d+):start review validation-options\n\/\/ > why: forbidNonWhitelisted is INPUT_EXTRA=reject .*\n\/\/ > was: app\.useGlobalPipes\(new ValidationPipe\(\{ whitelist: true, forbidNonWhitelisted: true \}\)\);\nprocess\.env\['INPUT_EXTRA'\] \?\?= 'reject';\n\/\/ leyyo-convert#\1:end/,
    );
    assert.match(
      main,
      /leyyo-convert#\d+:redundant shutdown-hooks > why: the lifecycle always handles the signals > was: app\.enableShutdownHooks\(\);/,
    );
    assert.match(
      main,
      /leyyo-convert#(\d+):start unknown unknown-setup\n\/\/ > problem: .*\napp\.set\('trust proxy', 1\);\n\/\/ leyyo-convert#\1:end/,
    );
    assert.match(
      main,
      /leyyo-convert#\d+:contract error-body > clients: .*\nNodeHttpProvider\.create\(\)\.http\(\{ port: 7380, contextPath: 'api', cors: \{ origins: '\*' \} \}\)\.attach\(\);\nawait lifecycle\.start\(\);\n$/,
    );
    assert.ok(!main.includes('NestFactory'));
    // The tsconfig.json of leyyo new (cli-540): ES modules, the TC39 decorators transformed.
    const tsconfig = read(dir, 'tsconfig.json');
    assert.ok(tsconfig.includes('"module": "nodenext",'));
    assert.ok(tsconfig.includes('"target": "ES2025",'));
    assert.ok(!tsconfig.includes('experimentalDecorators') && !tsconfig.includes('commonjs'));
    assert.ok(report.written.includes(path.join(dir, 'tsconfig.json')));
  });

  test('[cli-t94] what has no counterpart stays live in a region; a second run marks nothing twice', () => {
    const dir = makeNest();
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const guard = read(dir, 'src/branch.guard.ts');
    const item = itemOf(report.items, 'manual', 'guard-context');
    assert.ok(
      guard.startsWith(
        `import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';\n\n// leyyo-convert#${String(item.id)}:start manual guard-context\n`,
      ),
    );
    assert.ok(guard.endsWith(`}\n// leyyo-convert#${String(item.id)}:end\n`));
    const spec = itemOf(report.items, 'manual', 'jest-test');
    assert.equal(spec.file, 'src/rentals/rentals.service.spec.ts');
    assert.equal(
      read(dir, spec.file),
      `${convertMarkers.start(spec.id, 'manual', 'jest-test', spec).join('\n')}\n${SPEC}${convertMarkers.end(spec.id)}\n`,
    );
    const decorator = itemOf(report.items, 'manual', 'param-decorator');
    assert.ok(
      decorator.file === 'src/current-user.decorator.ts' ||
        decorator.file === 'src/rentals/rentals.controller.ts',
    );
    assert.equal(itemsOf(report.items, 'manual', 'param-decorator').length, 2);
    // A second run converts nothing more, marks nothing twice and reuses no id.
    const again = convertNest(dir, { isWrite: true, shell: noGit });
    testMatch.same(again.items, []);
    testMatch.same(again.changed, []);
    const ids = convertMarkers
      .scan(dir)
      .filter((m) => m.role !== 'end')
      .map((m) => m.id);
    assert.equal(new Set(ids).size, ids.length);
  });

  test('[cli-t95] a folder without package.json or without NestJS is refused', () => {
    const empty = testKit.tempFolder({}).path;
    testMatch.like(
      testTool.errorOf(() => convertNest(empty)),
      { code: 'leyyo.cli.convert.no-project' },
    );
    const plain = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@velo/repairs' }),
    }).path;
    testMatch.like(
      testTool.errorOf(() => convertNest(plain)),
      { code: 'leyyo.cli.convert.not-nest' },
    );
  });

  test('[cli-t96] leyyo-convert.json is the source of truth: unique ids, lines of the markers, the report from it', () => {
    const dir = makeNest();
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const record = readConvertRecord(dir);
    assert.ok(record !== undefined);
    testMatch.same(record, report.record);
    assert.equal(record.version, 1);
    const ids = record.items.map((i) => i.id);
    assert.equal(new Set(ids).size, ids.length);
    testMatch.same(
      [...ids].sort((a, b) => a - b),
      ids.map((_, index) => index + 1),
    );
    const markers = convertMarkers.scan(dir);
    for (const item of record.items) {
      if (item.isMarked === false) {
        continue;
      }
      const marker = markers.find((m) => m.id === item.id && m.role !== 'end');
      assert.ok(marker !== undefined, `#${String(item.id)}`);
      assert.equal(marker.file, item.file);
      assert.equal(marker.line, item.line);
      assert.equal(marker.kind, item.kind);
      if (item.problem !== undefined) {
        assert.equal(marker.fields.problem, item.problem);
      }
    }
    // Every marker of the code is in the record.
    for (const m of markers) {
      assert.ok(ids.includes(m.id), `#${String(m.id)}`);
    }
    assert.equal(read(dir, CONVERT_MD), renderConvertRecord(record));
    const md = read(dir, CONVERT_MD);
    const order = [
      '## Open work',
      '### Manual',
      '### Review',
      '## Tell your clients (contract)',
      '## Deploy (config)',
      '## Leyyo lacks (unsupported)',
      '## Not understood (unknown)',
      '## Removed (redundant)',
      '## Notes',
    ];
    const at = order.map((h) => md.indexOf(h));
    assert.ok(
      at.every((a, index) => a !== -1 && (index === 0 || a > (at[index - 1] ?? 0))),
      at.join(','),
    );
    // package.json and tsconfig.json hold no comment: their items have no marker.
    testMatch.like(itemOf(record.items, 'config', 'packages'), {
      isMarked: false,
      file: 'package.json',
    });
  });

  test('[cli-t97] a dry run answers the same record as the written run', () => {
    const dry = convertNest(makeNest());
    const written = convertNest(makeNest(), { isWrite: true, shell: noGit });
    const strip = (items: readonly ConvertItem[]): unknown[] => items.map((i) => ({ ...i }));
    testMatch.same(strip(dry.record.items), strip(written.record.items));
  });

  test('[cli-t98] the report of a dry run opens with what changes and counts the open work (site card convert-nest)', () => {
    const text = renderConvertReport(convertNest(makeNest()));
    const summary =
      // leyyo-sample-start: cli#5
      `leyyo convert nest (dry run, nothing written): 40 new item(s), 18 open; 27 file(s) change
FQN prefix: velo.rentals
moved: src/rentals/bike-taken.exception.ts -> src/rentals/bike-taken.error.ts
deleted: src/app.module.ts (its content moved to the entry point)
Next: grep -rn "leyyo-convert" . ; leyyo doctor checks the markers; leyyo convert clear removes the notes once the work is done.`;
    // leyyo-sample-end
    const counts =
      // leyyo-sample-start: cli#6
      `- Open: 18 (manual 8, review 4, contract 2, config 2, unsupported 1, unknown 1)
- Notes: 22 (replaced 7, new 9, moved 2, redundant 4)
- Closed: 0`;
    // leyyo-sample-end
    assert.ok(text.startsWith(`${summary}\n`));
    assert.ok(text.includes(`\n${counts}\n`));
  });
});

describe('leyyo convert', () => {
  test('[cli-t99] convert nest --dry-run prints the report with the prefix of --fqn', async () => {
    const dir = makeNest();
    const spy = vi.spyOn(process.stdout, 'write');
    await cli.one(['convert', 'nest', '--dry-run', '--fqn', 'velo.rental'], dir);
    const text = spy.mock.calls.map((c) => String(c[0])).join('');
    spy.mockRestore();
    assert.ok(text.includes('leyyo convert nest (dry run, nothing written)'));
    assert.ok(text.includes('FQN prefix: velo.rental'));
    assert.ok(read(dir, 'src/main.ts').includes('NestFactory'));
    const error = await testTool.rejectionOf(cli.one(['convert', 'spring'], dir));
    testMatch.like(error, { code: 'leyyo.cli.convert.unknown' });
  });

  test('[cli-t100] convert nest --dry-run --json prints leyyo-convert.json without writing it', async () => {
    const dir = makeNest();
    const spy = vi.spyOn(process.stdout, 'write');
    await cli.one(['convert', 'nest', '--dry-run', '--json'], dir);
    const text = spy.mock.calls.map((c) => String(c[0])).join('');
    spy.mockRestore();
    const record = JSON.parse(text) as { version: number; items: ConvertItem[] };
    assert.equal(record.version, 1);
    assert.ok(record.items.length > 20);
    assert.ok(!fs.existsSync(path.join(dir, CONVERT_JSON)));
  });

  test('[cli-t101] convert nest --check fails while manual items are open; convert clear keeps them', async () => {
    const dir = makeNest();
    await cli.one(['convert', 'nest'], dir, noGit);
    const error = await testTool.rejectionOf(cli.one(['convert', 'nest', '--check'], dir));
    testMatch.like(error, { code: 'leyyo.cli.convert.open' });
    await cli.one(['convert', 'clear'], dir);
    assert.ok(fs.existsSync(path.join(dir, CONVERT_JSON)));
    assert.ok(!read(dir, 'src/main.ts').includes(':redundant'));
    assert.ok(read(dir, 'src/main.ts').includes(':start unknown unknown-setup'));
  });
});

describe('check and clear', () => {
  test('[cli-t102] the check: open kinds as errors or warnings, broken markers, unknown ids', () => {
    const dir = makeNest();
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const check = checkConvert(dir);
    assert.ok(check !== undefined);
    testMatch.same(check.closed, []);
    const of = (id: number): { isWarning: boolean } | undefined =>
      check.findings.find((f) => f.id === id);
    assert.equal(of(itemOf(report.items, 'manual', 'guard').id)?.isWarning, false);
    assert.equal(of(itemOf(report.items, 'unsupported', 'session').id)?.isWarning, false);
    assert.equal(of(itemOf(report.items, 'unknown', 'unknown-setup').id)?.isWarning, false);
    assert.equal(of(itemOf(report.items, 'review', 'validation-message').id)?.isWarning, true);
    assert.equal(of(itemOf(report.items, 'contract', 'error-body').id)?.isWarning, true);
    assert.equal(of(itemOf(report.items, 'config', 'env-keys').id)?.isWarning, true);
    // A note is never a finding.
    assert.equal(of(itemOf(report.items, 'moved', 'exception-file').id), undefined);
    // An end removed by hand, and a marker that is not in the record.
    const guard = itemOf(report.items, 'manual', 'guard-context');
    fs.writeFileSync(
      path.join(dir, 'src/branch.guard.ts'),
      read(dir, 'src/branch.guard.ts').replace(
        `// leyyo-convert#${String(guard.id)}:end\n`,
        '// leyyo-convert#999:redundant > why: by hand\n',
      ),
    );
    const broken = checkConvert(dir);
    const messages = broken?.findings.map((f) => f.message) ?? [];
    assert.ok(messages.includes(`#${String(guard.id)} has a start without its end`));
    assert.ok(messages.some((m) => m.startsWith('#999 is not in leyyo-convert.json')));
  });

  test('[cli-t103] an item whose marker is gone is closed; the packages item once the Leyyo packages are in', () => {
    const dir = makeNest();
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const guard = itemOf(report.items, 'manual', 'guard-context');
    // The developer rewrote the guard as a check: the region is gone.
    fs.writeFileSync(path.join(dir, 'src/branch.guard.ts'), "export const branchCheck = 'done';\n");
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: '@velo/rentals',
        type: 'module',
        dependencies: Object.fromEntries(report.dependencies.add.map((d) => [d, '^2.0.0'])),
      }),
    );
    const check = checkConvert(dir);
    const packages = itemOf(report.items, 'config', 'packages');
    testMatch.same(
      [...(check?.closed ?? [])].sort((a, b) => a - b),
      [guard.id, packages.id].sort((a, b) => a - b),
    );
    const record = readConvertRecord(dir);
    assert.match(
      record?.items.find((i) => i.id === guard.id)?.closedAt ?? '',
      /^\d{4}-\d{2}-\d{2}$/,
    );
    assert.ok(read(dir, CONVERT_MD).includes('## Closed'));
  });

  test('[cli-t104] clear removes only the notes, and the record once nothing is open', () => {
    const dir = makeNest();
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const dry = clearConvert(dir);
    assert.ok(dry.removed.length > 10);
    assert.ok(read(dir, 'src/main.ts').includes(':moved module-file'));
    const cleared = clearConvert(dir, { isWrite: true });
    assert.equal(cleared.isRecordDeleted, false);
    assert.ok(cleared.open > 0);
    const left = convertMarkers.scan(dir);
    assert.ok(
      left.every(
        (m) =>
          m.role !== 'note' || !['replaced', 'new', 'moved', 'redundant'].includes(m.kind ?? ''),
      ),
    );
    assert.ok(left.some((m) => m.role === 'start'));
    assert.ok(
      read(dir, 'src/rentals/rentals.controller.ts').startsWith(
        "import { Body, Query, Session, UseGuards } from '@nestjs/common';",
      ),
    );
    // The developer finishes every open place: its markers go, the record closes them.
    for (const file of convertMarkers.files(dir)) {
      const text = read(dir, file);
      if (text.includes('leyyo-convert#')) {
        fs.writeFileSync(
          path.join(dir, file),
          text
            .split('\n')
            .filter((l) => !/leyyo-convert#|^\s*(?:\/\/|#) > /.test(l))
            .join('\n'),
        );
      }
    }
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: '@velo/rentals',
        type: 'module',
        dependencies: Object.fromEntries(report.dependencies.add.map((d) => [d, '^2.0.0'])),
      }),
    );
    const check = checkConvert(dir);
    testMatch.same(
      check?.findings.map((f) => f.message),
      ['the conversion is done; run leyyo convert clear'],
    );
    // A dry run removes nothing and says so (cli-33).
    const dryClear = clearConvert(dir, { isWrite: false });
    assert.equal(dryClear.isRecordDeleted, false);
    assert.equal(dryClear.open, 0);
    assert.ok(fs.existsSync(path.join(dir, CONVERT_JSON)));
    const done = clearConvert(dir, { isWrite: true });
    assert.equal(done.isRecordDeleted, true);
    assert.ok(!fs.existsSync(path.join(dir, CONVERT_JSON)));
    assert.ok(!fs.existsSync(path.join(dir, CONVERT_MD)));
  });

  test('[cli-t105] leyyo doctor reports the open items of a converted project', () => {
    const dir = makeNest();
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const found = doctor(dir).problems.filter((p) => p.rule === 'leyyo.cli.convert');
    const guard = itemOf(report.items, 'manual', 'guard');
    const problem = found.find((p) =>
      p.message.startsWith(`#${String(guard.id)} manual guard is open`),
    );
    assert.ok(problem !== undefined);
    assert.equal(problem.file, `${guard.file}:${String(guard.line)}`);
    assert.equal(problem.isWarning, undefined);
    assert.ok(found.some((p) => p.isWarning === true && p.message.includes('contract error-body')));
  });

  test('[cli-t106] a move is a git mv in a git repository; an import outside the sources is listed', () => {
    const dir = makeNest();
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.writeFileSync(
      path.join(dir, 'scripts/seed.ts'),
      "import { BikeTakenException } from '../src/rentals/bike-taken.exception';\nvoid BikeTakenException;\n",
    );
    const shell = new GitShell();
    const report = convertNest(dir, { isWrite: true, shell });
    testMatch.same(report.moves, [
      {
        from: 'src/rentals/bike-taken.exception.ts',
        to: 'src/rentals/bike-taken.error.ts',
        isGit: true,
      },
    ]);
    assert.ok(
      shell.calls.includes(
        'git mv src/rentals/bike-taken.exception.ts src/rentals/bike-taken.error.ts',
      ),
    );
    assert.ok(
      read(dir, 'src/rentals/bike-taken.error.ts').includes(
        'export class BikeTakenError extends ConflictError',
      ),
    );
    testMatch.like(itemOf(report.items, 'manual', 'outside-import'), {
      file: 'scripts/seed.ts',
      line: 1,
      isMarked: false,
      was: 'bike-taken.exception',
    });
  });

  test('[cli-t107] markers: the start with its > lines, the end, a one-line note, # in YAML and .env', () => {
    const fields = { problem: 'a > b', fix: 'do it' };
    const text = [
      ...convertMarkers.start(7, 'manual', 'param-decorator', fields),
      'code();',
      convertMarkers.end(7),
      convertMarkers.note(8, 'redundant', 'validation-pipe', { was: 'x', why: 'y' }),
      convertMarkers.note(9, 'replaced', undefined, {}, '3 changes: 3 fields'),
    ].join('\n');
    assert.equal(
      text,
      '// leyyo-convert#7:start manual param-decorator\n// > problem: a -> b\n// > fix: do it\ncode();\n// leyyo-convert#7:end\n// leyyo-convert#8:redundant validation-pipe > why: y > was: x\n// leyyo-convert#9:replaced > 3 changes: 3 fields',
    );
    testMatch.like(convertMarkers.parse(text, 'a.ts'), [
      {
        id: 7,
        role: 'start',
        kind: 'manual',
        reason: 'param-decorator',
        fields: { problem: 'a -> b', fix: 'do it' },
        line: 1,
        lines: 3,
      },
      { id: 7, role: 'end', line: 5 },
      {
        id: 8,
        role: 'note',
        kind: 'redundant',
        reason: 'validation-pipe',
        fields: { why: 'y', was: 'x' },
        line: 6,
      },
      { id: 9, role: 'note', kind: 'replaced', summary: '3 changes: 3 fields', line: 7 },
    ]);
    assert.equal(convertMarkers.commentOf('.env.example'), '#');
    assert.equal(convertMarkers.commentOf('deploy/values.yaml'), '#');
    assert.equal(convertMarkers.commentOf('src/main.ts'), '//');
    testMatch.like(
      convertMarkers.parse('# leyyo-convert#40:config env-keys > deploy: set X', '.env'),
      [{ id: 40, role: 'note', kind: 'config', reason: 'env-keys', fields: { deploy: 'set X' } }],
    );
  });

  test('[cli-t475] a CRLF checkout: the markers stay open for check and doctor; clear keeps CRLF', () => {
    const fields = { problem: 'p', fix: 'f' };
    const crlf = [
      ...convertMarkers.start(7, 'manual', 'param-decorator', fields),
      'code();',
      convertMarkers.end(7),
      convertMarkers.note(8, 'redundant', 'validation-pipe', { was: 'x' }),
    ].join('\r\n');
    testMatch.like(convertMarkers.parse(crlf, 'a.ts'), [
      { id: 7, role: 'start', kind: 'manual', fields: { problem: 'p', fix: 'f' }, lines: 3 },
      { id: 7, role: 'end', line: 5 },
      { id: 8, role: 'note', kind: 'redundant', fields: { was: 'x' }, line: 6 },
    ]);
    const dir = makeNest();
    convertNest(dir, { isWrite: true, shell: noGit });
    const before = checkConvert(dir);
    for (const file of convertMarkers.files(dir)) {
      fs.writeFileSync(path.join(dir, file), read(dir, file).replace(/\r?\n/g, '\r\n'));
    }
    const after = checkConvert(dir);
    testMatch.same(after?.closed, []);
    testMatch.same(
      after?.findings.map((f) => f.message),
      before?.findings.map((f) => f.message),
    );
    const cleared = clearConvert(dir, { isWrite: true });
    assert.equal(cleared.isRecordDeleted, false);
    assert.ok(cleared.removed.length > 0);
    assert.ok(
      convertMarkers
        .scan(dir)
        .every((m) => m.role !== 'note' || !NOTE_KINDS_OF_CLEAR.includes(m.kind ?? '')),
    );
    for (const file of convertMarkers.files(dir)) {
      assert.doesNotMatch(read(dir, file), /[^\r]\n/, file);
    }
  });
});

describe('convert nest: the pipeline, loggers, tokens, config, listeners, packages', () => {
  test('[cli-t108] guards, interceptors, pipes and middleware become checks, interceptors, pipes and enrichers', () => {
    const dir = makeShop();
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const guard = read(dir, 'src/open.guard.ts');
    assert.ok(
      guard.includes(
        "const openGuardDef = defineCheck({\n  fqn: FQN.of('OpenGuard'),\n  contexts: ['http'],\n  tags: ['security'],\n  failure: ForbiddenError,\n  callback: (ctx: HandlerContext) => {\n    const req = ctx.get(CALL_REQUEST);\n    if (req.headers['x-key'] === undefined) {\n      throw new UnauthorizedError('No key');\n    }\n    return container.get(Clock).open();\n  },\n});\n\n/** OpenGuard, from the CanActivate of NestJS. */\nexport const OpenGuard = openGuardDef.factory(() => openGuardDef.decorate());",
      ),
    );
    assert.ok(!guard.includes('@nestjs/'));
    assert.ok(
      read(dir, 'src/timing.interceptor.ts').includes(
        '  callback: async (ctx: HandlerContext, _options: undefined, call: () => Promise<unknown>) => {\n    const started = Date.now();\n    const data = await call();\n    return { data, ms: Date.now() - started };\n  },',
      ),
    );
    assert.ok(!read(dir, 'src/timing.interceptor.ts').includes('rxjs'));
    assert.ok(
      read(dir, 'src/slug.pipe.ts').includes(
        "export const SlugPipe = definePipe({\n  fqn: FQN.of('SlugPipe'),\n  mode: 'beforeValidate',\n  transform: (value: unknown) => {\n    if (typeof value !== 'string') {\n      return value;\n    }\n    return value.trim().toLowerCase();\n  },\n});",
      ),
    );
    const tenant = read(dir, 'src/tenant.middleware.ts');
    assert.ok(
      tenant.includes(
        "  callback: (ctx: HandlerContext) => {\n    const req = ctx.get(CALL_REQUEST);\n    const tenant = req.headers['x-tenant'];\n    void tenant;\n  },",
      ),
    );
    assert.ok(!tenant.includes('next') && !tenant.includes('express'));
    // A guard that reads metadata stays; its @UseGuards too.
    testMatch.like(itemOf(report.items, 'manual', 'guard'), { file: 'src/role.guard.ts' });
    const controller = read(dir, 'src/shop.controller.ts');
    assert.ok(
      controller.includes(
        "@Controller({ path: '/shops' })\n@OpenGuard()\nexport class ShopController {",
      ),
    );
    assert.match(
      controller,
      /@TimingInterceptor\(\)\n {2}\/\/ leyyo-convert#\d+:start manual guard\n {2}\/\/ > problem: @UseGuards\(RoleGuard\)/,
    );
    assert.ok(
      controller.includes(
        "@Path()\n  @Field('leyyo.core.PlainText')\n  @SlugPipe()\n  slug!: string;",
      ),
    );
    // Global and module-wide middleware: pipeline.use in the entry point.
    const main = read(dir, 'src/main.ts');
    assert.ok(main.includes('pipeline.use(registry.get(TenantMiddleware));'));
    assert.ok(main.includes('pipeline.use(registry.get(TimingInterceptor));'));
    assert.ok(main.includes("import { TenantMiddleware } from './tenant.middleware.ts';"));
    assert.ok(!fs.existsSync(path.join(dir, 'src/app.module.ts')));
  });

  test('[cli-t109] routes: several paths, lists, the request, loggers; an HttpException subclass by its status', () => {
    const dir = makeShop();
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const controller = read(dir, 'src/shop.controller.ts');
    assert.ok(controller.includes("  @Get('/by-slug/:slug')\n  @Get('/slug/:slug')\n"));
    assert.ok(
      controller.includes(
        "  @Get()\n  @Output('velo.shop.ShopDto[]')\n  all(): Promise<ShopDto[]> {",
      ),
    );
    assert.ok(
      controller.includes(
        '  one(input: ShopOneInput, ctx: HandlerContext): ShopDto {\n    const { slug } = input;\n    const req = ctx.get(CALL_REQUEST);\n',
      ),
    );
    assert.ok(
      controller.includes("  private readonly logger = logger.named('velo.shop.ShopController');"),
    );
    assert.ok(controller.includes("    this.logger.info('one shop');"));
    const log = itemOf(report.items, 'review', 'log-message');
    assert.ok(
      controller.includes(`    // leyyo-convert#${String(log.id)}:start review log-message\n`),
    );
    assert.ok(controller.includes('    this.logger.debug(`shop ${slug}`);\n'));
    assert.ok(
      read(dir, 'src/main.ts').includes("const logger = rootLogger.named('velo.shop.Main');\n"),
    );
    assert.ok(read(dir, 'src/main.ts').includes("logger.info('started');\n"));
    assert.ok(
      read(dir, 'src/shop.dto.ts').includes(
        "@Field('leyyo.core.PlainText')\n  @MaxLength.items(40)\n  slug!: string;",
      ),
    );
    const error = read(dir, 'src/shop-closed.error.ts');
    assert.ok(
      error.includes(
        "@ErrorDef(FQN)\nexport class ShopClosedError extends ConflictError {\n  constructor() {\n    super('The shop is closed');\n  }\n}",
      ),
    );
    assert.ok(!error.includes('HttpStatus'));
  });

  test('[cli-t110] keys of constants, factory providers, registerAs sections and listeners', () => {
    const dir = makeShop();
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    assert.equal(
      read(dir, 'src/shop.tokens.ts').split('\n').slice(1).join('\n'),
      "import { token } from '@leyyo/core';\nimport { FQN } from './leyyo/namespace.ts';\n\nexport const SHOP_NAME = token<string>(FQN.of('ShopName'));\n",
    );
    assert.ok(!fs.existsSync(path.join(dir, 'src/tokens.ts')));
    assert.ok(
      read(dir, 'src/main.ts').includes(
        "container.provide(SHOP_NAME, { useFactory: (clock: Clock) => (clock.open() ? 'Velo' : ''), deps: [Clock] });",
      ),
    );
    const mail = itemOf(report.items, 'new', 'config-class');
    assert.equal(mail.file, 'src/config/mail.config.ts');
    assert.ok(
      read(dir, mail.file).endsWith(
        "@Config(FQN, { prefix: 'MAIL' })\nexport class MailConfig {\n  /** `MAIL_HOST`. */\n  @Field('leyyo.core.PlainText')\n  host = 'localhost';\n  /** `MAIL_PORT`. */\n  @Field('number')\n  port = 25;\n  /** `MAIL_FROM`. */\n  @Field('leyyo.core.PlainText | undefined')\n  @Alias('MAIL_FROM')\n  sender?: string;\n}\n",
      ),
    );
    const mailer = read(dir, 'src/mailer.ts');
    assert.ok(
      mailer.includes(
        '  @InjectConfig(MailConfig)\n  private accessor mail!: MailConfig;\n  @Inject(SHOP_NAME)\n  private accessor shopName!: string;\n',
      ),
    );
    assert.ok(mailer.includes("import { MailConfig } from './config/mail.config.ts';"));
    assert.ok(!mailer.includes('mailConfig'));
    assert.match(
      read(dir, 'src/main.ts'),
      /redundant config-module > .* > was: ConfigModule\.forRoot\(\{ isGlobal: true, load: \[mailConfig\] \}\)/,
    );
    const listener = read(dir, 'src/orders.listener.ts');
    assert.ok(
      listener.includes(
        "@Fqn(FQN)\n@Listener()\nexport class OrdersListener {\n  @OnEvent('orders.order-created')\n  @Input(ShopDto)\n  created(order: ShopDto): void {",
      ),
    );
    testMatch.like(itemOf(report.items, 'review', 'listener-topic'), {
      file: 'src/orders.listener.ts',
    });
    testMatch.like(itemOf(report.items, 'manual', 'microservice'), {
      file: 'src/orders.listener.ts',
    });
    assert.ok(read(dir, 'src/main.ts').includes("import './orders.listener.ts';"));
  });

  test('[cli-t111] package.json loses NestJS and gets "type": "module"; the Prettier of the project formats the written files', () => {
    const dir = makeShop();
    fs.mkdirSync(path.join(dir, 'node_modules/.bin'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules/.bin/prettier'), '');
    const shell = new GitShell();
    const report = convertNest(dir, { isWrite: true, shell });
    const pkg = JSON.parse(read(dir, 'package.json')) as Record<string, unknown>;
    assert.equal(pkg['name'], '@velo/shop');
    assert.equal(pkg['type'], 'module');
    assert.equal(pkg['dependencies'], undefined);
    // The toolchain of leyyo new (cli-540).
    assert.ok(
      (pkg['scripts'] as Record<string, string>)['dev']?.includes('--import tsx src/main.ts'),
    );
    testMatch.like(itemOf(report.items, 'config', 'packages'), {
      problem:
        'removed from package.json: @nestjs/common, @nestjs/config, @nestjs/core, @nestjs/microservices, rxjs; "type": "module" set',
      fix: 'leyyo add @leyyo/broker @leyyo/common-http @leyyo/core @leyyo/rule-validator @leyyo/server @leyyo/server-node; npm install',
    });
    const prettier = shell.calls.find((c) => c.startsWith('npx prettier --write'));
    assert.ok(prettier !== undefined);
    assert.ok(prettier.includes(path.join(dir, 'src/open.guard.ts')));
    assert.ok(!prettier.includes(' package.json'));
  });

  test('[cli-t112] a later run that changes a file merges its replaced note', () => {
    const dir = makeShop();
    const first = convertNest(dir, { isWrite: true, shell: noGit });
    const note = first.items.find((i) => i.kind === 'replaced' && i.file === 'src/clock.ts');
    assert.ok(note !== undefined);
    // The developer adds a route by hand, in NestJS still; the next run converts it.
    fs.writeFileSync(
      path.join(dir, 'src/clock.ts'),
      read(dir, 'src/clock.ts')
        .replace(
          "import { Injectable } from '@leyyo/core';",
          "import { Injectable } from '@leyyo/core';\nimport { NotFoundException } from '@nestjs/common';",
        )
        .replace('    return true;', "    throw new NotFoundException('closed');"),
    );
    const again = convertNest(dir, { isWrite: true, shell: noGit });
    const merged = again.items.find((i) => i.kind === 'replaced' && i.file === 'src/clock.ts');
    testMatch.like(merged, { id: note.id, summary: '2 changes: 1 class, 1 error' });
    assert.equal(merged?.changes?.length, 2);
    const text = read(dir, 'src/clock.ts');
    assert.equal(text.match(/:replaced > /g)?.length, 1);
    assert.ok(
      text.startsWith(
        `// leyyo-convert#${String(note.id)}:replaced > 2 changes: 1 class, 1 error\n`,
      ),
    );
    const record = readConvertRecord(dir);
    assert.equal(record?.items.filter((i) => i.id === note.id).length, 1);
  });

  test('[cli-t113] in a monorepo the DTOs the routes expose move to the {name}-types workspace', () => {
    const root = testKit.tempFolder({
      'package.json': JSON.stringify({ name: '@velo/shop-mono', workspaces: ['workspaces/*'] }),
      'workspaces/types/package.json': JSON.stringify({
        name: '@velo/shop-types',
        version: '1.2.0',
      }),
      'workspaces/types/src/index.ts': '',
    }).path;
    const dir = path.join(root, 'workspaces/shop');
    fs.cpSync(makeShop(), dir, { recursive: true });
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const moved = path.join(root, 'workspaces/types/src/shop.dto.ts');
    assert.ok(fs.existsSync(moved));
    assert.ok(!fs.existsSync(path.join(dir, 'src/shop.dto.ts')));
    testMatch.like(itemOf(report.items, 'moved', 'types-file'), {
      file: '../types/src/shop.dto.ts',
      from: 'src/shop.dto.ts',
    });
    // The types package has no namespace of the application: the FQN stays written out.
    assert.ok(read(root, 'workspaces/types/src/shop.dto.ts').includes("@Fqn('velo.shop.ShopDto')"));
    assert.equal(
      read(root, 'workspaces/types/src/index.ts'),
      "export { ShopDto } from './shop.dto.ts';\n",
    );
    assert.ok(
      read(dir, 'src/shop.controller.ts').includes("import { ShopDto } from '@velo/shop-types';"),
    );
    assert.ok(
      read(dir, 'src/orders.listener.ts').includes("import { ShopDto } from '@velo/shop-types';"),
    );
    assert.equal(
      (JSON.parse(read(dir, 'package.json')) as { dependencies: Record<string, string> })
        .dependencies['@velo/shop-types'],
      '^1.2.0',
    );
  });
});

/** A NestJS middleware of Velo whose `use` body is `body` (indented by four spaces). */
function middlewareOf(name: string, body: string, extra = ''): string {
  return `import { Injectable, NestMiddleware, UnauthorizedException } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
${extra}
@Injectable()
export class ${name} implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
${body}
  }
}
`;
}

/** A small NestJS project of Velo: an entry point, a module with a controller, and `files`. */
function makePipeline(files: Record<string, string>, main = ''): string {
  return testKit.tempFolder({
    'package.json': SHOP_PACKAGE,
    'src/main.ts': `import { NestFactory, Reflector } from '@nestjs/core';
import { ClassSerializerInterceptor, ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';
import { SanitizePipe } from './sanitize.pipe';
import { AuditInterceptor } from './audit.interceptor';
import { pipeOptions } from './pipe-options';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
${main}  await app.listen(3000);
}
bootstrap();
`,
    'src/app.module.ts': `import { Module } from '@nestjs/common';
import { ShopController } from './shop.controller';

@Module({ controllers: [ShopController] })
export class AppModule {}
`,
    'src/shop.controller.ts': `import { Controller, Get } from '@nestjs/common';

@Controller('shops')
export class ShopController {
  @Get()
  all(): string[] {
    return [];
  }
}
`,
    'src/sanitize.pipe.ts': 'export class SanitizePipe {}\n',
    'src/audit.interceptor.ts': 'export class AuditInterceptor {}\n',
    'src/pipe-options.ts': 'export const pipeOptions = { whitelist: true };\n',
    ...files,
  }).path;
}

describe('convert nest: what the pipeline must not lose', () => {
  test('[cli-t612] a middleware that refuses with next(error) and returns: the enricher throws the error in a manual region, leyyo doctor fails on it; a plain next() goes', () => {
    const dir = makePipeline({
      'src/api-key.middleware.ts': middlewareOf(
        'ApiKeyMiddleware',
        [
          "    if (req.headers['x-api-key'] !== 'k') {",
          '      next(new UnauthorizedException());',
          '      return;',
          '    }',
          '    next();',
        ].join('\n'),
      ),
    });
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const item = itemOf(report.items, 'manual', 'middleware-next');
    testMatch.like(item, {
      file: 'src/api-key.middleware.ts',
      was: 'next(new UnauthorizedException()); return;',
    });
    const text = read(dir, 'src/api-key.middleware.ts');
    const id = String(item.id);
    assert.ok(
      text.includes(
        `    if (req.headers['api-key'] !== 'k') {\n      // leyyo-convert#${id}:start manual middleware-next\n`,
      ),
    );
    assert.ok(
      text.includes(
        `      throw new UnauthorizedError();\n      // leyyo-convert#${id}:end\n    }\n  },\n});`,
      ),
    );
    // Outside the markers neither next nor the return that followed the refusal is left.
    const code = text.replace(/^ *\/\/.*$/gm, '');
    assert.ok(!/\bnext\b/.test(code));
    assert.ok(!code.includes('return;'));
    // leyyo doctor (the same check) fails while the item is open.
    const check = checkConvert(dir);
    assert.equal(check?.findings.find((f) => f.id === item.id)?.isWarning, false);
    assert.ok(read(dir, CONVERT_MD).includes('middleware-next'));
  });

  test('[cli-t613] try { verify(); next(); } catch (err) { next(err); }: the catch throws err in a manual region, never empty', () => {
    const dir = makePipeline({
      'src/jwt.middleware.ts': middlewareOf(
        'JwtMiddleware',
        [
          '    try {',
          "      verify(req.headers['authorization']);",
          '      next();',
          '    } catch (err) {',
          '      next(err);',
          '    }',
        ].join('\n'),
        'declare function verify(token: unknown): void;\n',
      ),
    });
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const item = itemOf(report.items, 'manual', 'middleware-next');
    testMatch.like(item, { file: 'src/jwt.middleware.ts', was: 'next(err);' });
    const id = String(item.id);
    assert.ok(
      read(dir, 'src/jwt.middleware.ts').includes(
        `    try {\n      verify(req.headers['authorization']);\n    } catch (err) {\n      // leyyo-convert#${id}:start manual middleware-next\n      // > problem: JwtMiddleware: next(...) with an error refused the request; it now throws that error\n`,
      ),
    );
    assert.ok(
      read(dir, 'src/jwt.middleware.ts').includes(
        `      // > was: next(err);\n      throw err;\n      // leyyo-convert#${id}:end\n    }`,
      ),
    );
  });

  test('[cli-t614] return next(err), and next handed to another function: the middleware stays as it is, in a manual region', () => {
    const dir = makePipeline({
      'src/return.middleware.ts': middlewareOf(
        'ReturnMiddleware',
        [
          "    if (req.headers['x-key'] === undefined) {",
          '      return next(new UnauthorizedException());',
          '    }',
          '    next();',
        ].join('\n'),
      ),
      'src/handed.middleware.ts': middlewareOf(
        'HandedMiddleware',
        "    check(req.headers['x-key'], next);",
        'declare function check(key: unknown, next: NextFunction): void;\n',
      ),
    });
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const kept = itemsOf(report.items, 'manual', 'middleware');
    testMatch.like(
      kept.find((i) => i.file === 'src/return.middleware.ts'),
      { problem: 'ReturnMiddleware: it hands next on (next(new UnauthorizedException()))' },
    );
    testMatch.like(
      kept.find((i) => i.file === 'src/handed.middleware.ts'),
      { problem: "HandedMiddleware: it hands next on (check(req.headers['x-key'], next))" },
    );
    // The region keeps the code; only the exception inside it became its Leyyo error.
    assert.ok(
      read(dir, 'src/return.middleware.ts').includes('      return next(new UnauthorizedError());'),
    );
    assert.ok(
      read(dir, 'src/handed.middleware.ts').includes("    check(req.headers['x-key'], next);"),
    );
    assert.equal(itemsOf(report.items, 'manual', 'middleware-next').length, 0);
  });

  test('[cli-t615] useGlobalPipes and useGlobalInterceptors with another pipe or interceptor next to ValidationPipe or ClassSerializerInterceptor stay in manual regions', () => {
    const pipes =
      'app.useGlobalPipes(new ValidationPipe({ whitelist: true }), new SanitizePipe());';
    const interceptors =
      'app.useGlobalInterceptors(new ClassSerializerInterceptor(app.get(Reflector)), new AuditInterceptor());';
    const dir = makePipeline({}, `  ${pipes}\n  ${interceptors}\n`);
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const main = read(dir, 'src/main.ts');
    const pipe = itemOf(report.items, 'manual', 'pipe');
    const interceptor = itemOf(report.items, 'manual', 'interceptor');
    assert.ok(main.includes(`${pipes}\n// leyyo-convert#${String(pipe.id)}:end`));
    assert.ok(main.includes(`${interceptors}\n// leyyo-convert#${String(interceptor.id)}:end`));
    assert.equal(itemsOf(report.items, 'redundant', 'validation-pipe').length, 0);
    assert.equal(itemsOf(report.items, 'review', 'serializer-options').length, 0);
  });

  test('[cli-t616] ValidationPipe with options that are no literal is a review, never redundant', () => {
    const dir = makePipeline({}, '  app.useGlobalPipes(new ValidationPipe(pipeOptions));\n');
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    testMatch.like(itemOf(report.items, 'review', 'validation-options'), {
      was: 'app.useGlobalPipes(new ValidationPipe(pipeOptions));',
    });
    assert.equal(itemsOf(report.items, 'redundant', 'validation-pipe').length, 0);
  });

  test('[cli-t617] a route parameter pipe given options is a review (pipe-options); one without options stays a redundant note', () => {
    const dir = makePipeline({
      'src/shop.controller.ts': `import { Body, Controller, Param, ParseIntPipe, ParseUUIDPipe, Post, ValidationPipe } from '@nestjs/common';

export class ShopDto {
  name!: string;
}

@Controller('shops')
export class ShopController {
  @Post(':id/:rank')
  save(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('rank', ParseIntPipe) rank: number,
    @Body(new ValidationPipe({ forbidNonWhitelisted: true })) dto: ShopDto,
  ): string {
    return id + String(rank) + dto.name;
  }
}
`,
    });
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const reviews = itemsOf(report.items, 'review', 'pipe-options');
    testMatch.like(
      reviews.find((i) => i.was?.includes('ParseUUIDPipe') === true),
      {
        was: "new ParseUUIDPipe({ version: '4' }) on id",
        why: 'the field is checked with @IsUuid(); the options of the pipe are not taken over (a rule of the field)',
      },
    );
    testMatch.like(
      reviews.find((i) => i.was?.includes('ValidationPipe') === true),
      {
        was: 'new ValidationPipe({ forbidNonWhitelisted: true }) on dto',
        why: "the input DTO is cast and validated by its @Field and rules; the options of the pipe are not taken over (forbidNonWhitelisted is @Dto({ extra: 'reject' }) of the input DTO; the others a rule of a field)",
      },
    );
    assert.equal(reviews.length, 2);
    testMatch.like(itemOf(report.items, 'redundant', 'param-pipe'), {
      was: 'ParseIntPipe on rank',
    });
    const id = String(reviews[0]?.id ?? 0);
    assert.ok(
      read(dir, 'src/shop.controller.ts').includes(`// leyyo-convert#${id}:review pipe-options`),
    );
  });
});

describe('convert nest: @nestjs/graphql', () => {
  test('[cli-t114] object, input and union types, enums and federation directives', () => {
    const dir = makeCatalog();
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const model = read(dir, 'src/bike.model.ts');
    assert.ok(!model.includes('@nestjs/graphql'));
    assert.ok(
      model.includes(
        "/** A bicycle of the shop */\n@GraphqlName('Bike')\n@Fqn(FQN)\n@GraphqlKey('id')\nexport class Bike {\n  @Field('leyyo.core.PlainText | leyyo.core.Integer')\n  id!: string;\n\n  /** The name on the frame */\n  @Field('leyyo.core.PlainText | undefined')\n  name?: string;\n\n  @Field('leyyo.core.Integer')\n  gears!: number;\n\n  @Field('leyyo.core.PlainText[]')\n  tags!: string[];\n\n  @Field('velo.catalog.BikeKind')\n  kind!: BikeKind;\n}",
      ),
    );
    assert.ok(
      model.includes(
        "export type SearchResult = Bike | Part;\ngraphqlUnions.name('SearchResult', [Bike, Part]);",
      ),
    );
    assert.ok(model.includes("  @Field('leyyo.core.Integer')\n  gears: number = 1;"));
    const enumItem = itemOf(report.items, 'contract', 'graphql-schema');
    assert.ok(
      model.includes(
        `// leyyo-convert#${String(enumItem.id)}:start contract graphql-schema\n// > was: registerEnumType(BikeKind, { name: 'BikeKind' });\n// > clients: the GraphQL names of BikeKind change, NestJS published its keys, Leyyo its values: Mountain → MOUNTAIN\ndefineEnum(BikeKind, FQN.of('BikeKind'));\n`,
      ),
    );
    assert.ok(model.includes("import { GraphqlKey } from '@leyyo/graphql-federation';"));
  });

  test('[cli-t115] resolvers: queries, mutations, field resolvers with their arguments and parent; subscriptions stay', () => {
    const dir = makeCatalog();
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const resolver = read(dir, 'src/bike.resolver.ts');
    assert.ok(resolver.includes('@Fqn(FQN)\n@GraphqlResolver(Bike)\nexport class BikeResolver {'));
    assert.ok(
      resolver.includes(
        "class BikeFindArgs {\n  @Field('leyyo.core.PlainText')\n  text!: string;\n  @Field('leyyo.core.Integer | undefined')\n  limit?: number;\n}",
      ),
    );
    assert.ok(
      resolver.includes(
        "  @GraphqlQuery('search')\n  @Input(BikeFindArgs)\n  @Output('List<velo.catalog.Bike | velo.catalog.Part>')\n  find(input: BikeFindArgs): Array<Bike> {\n    const { text, limit } = input;\n",
      ),
    );
    assert.ok(
      resolver.includes(
        "  @GraphqlQuery()\n  @Input(BikeBikeArgs)\n  @Output('velo.catalog.Bike | undefined')\n",
      ),
    );
    assert.ok(
      resolver.includes('  addBike(args: BikeAddBikeArgs): Bike {\n    const { input } = args;\n'),
    );
    assert.ok(
      resolver.includes(
        "  @GraphqlField()\n  @Output('leyyo.core.Integer')\n  wheels(_input: unknown, ctx: HandlerContext): number {\n    const bike = graphqlEngine.parentOf(ctx) as Bike;\n",
      ),
    );
    testMatch.like(itemOf(report.items, 'manual', 'graphql'), { file: 'src/bike.resolver.ts' });
    assert.ok(resolver.includes("import { Subscription } from '@nestjs/graphql';"));
    assert.ok(!resolver.includes('SearchResult'));
  });

  test('[cli-t116] a test compares the schema of the resolvers with the one NestJS wrote; without the file a review asks for it', () => {
    const dir = makeCatalog();
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const item = itemOf(report.items, 'new', 'graphql-schema');
    const test = read(dir, item.file);
    assert.equal(item.file, 'test/graphql-schema.test.ts');
    assert.ok(test.includes("import '../src/bike.resolver.ts';"));
    assert.ok(
      test.includes("const sdl = readFileSync(new URL('../schema.gql', import.meta.url), 'utf8');"),
    );
    assert.ok(test.includes("describe('the GraphQL schema', () => {"));
    assert.match(test, /\n {2}test\('keeps the schema NestJS wrote/);
    assert.ok(test.includes('graphqlSdl.breakingChanges(sdl, schema)'));
    assert.ok(test.includes('.breakingChanges(printSchema(schema), graphqlSdl.schemaOf(sdl))'));
    assert.match(
      read(dir, 'src/app.module.ts'),
      /manual dynamic-module\n.*serves the GraphQL schema of NestJS\n.*graphqlEngine of @leyyo\/graphql/,
    );
    const bare = makeCatalog();
    fs.rmSync(path.join(bare, 'schema.gql'));
    const without = convertNest(bare, { isWrite: true, shell: noGit });
    testMatch.like(itemOf(without.items, 'review', 'graphql-schema'), {
      isMarked: false,
      file: 'package.json',
    });
    assert.ok(!fs.existsSync(path.join(bare, 'test/graphql-schema.test.ts')));
  });

  test('[cli-t117] a subscription over a PubSub declared in the file iterates its channel; its publishes go to @leyyo/pubsub', () => {
    const dir = makeReviews();
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const resolver = read(dir, 'src/review.resolver.ts');
    assert.ok(!resolver.includes('graphql-subscriptions'));
    assert.ok(!resolver.includes('new PubSub()'));
    assert.ok(
      resolver.includes(
        "    await pubsubs.get().publish('reviews.review-added', { data: { reviewAdded: review } });",
      ),
    );
    assert.ok(
      resolver.includes(
        "  @GraphqlSubscription()\n  @Input(ReviewReviewAddedArgs)\n  @Output('velo.reviews.Review')\n  async *reviewAdded(input: ReviewReviewAddedArgs, ctx: HandlerContext): AsyncIterable<Review> {\n    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a payload of a PubSub of NestJS is untyped\n    const events = await pubsubs.get().iterate<any>('reviews.review-added', {\n      signal: ctx.get(GRAPHQL_SIGNAL),\n    });\n    for await (const { data } of events) {\n      if (((payload, variables) => payload.reviewAdded.bikeId === variables.bikeId)(data, input)) {\n        yield data.reviewAdded;\n      }\n    }\n  }",
      ),
    );
    assert.ok(
      resolver.includes(
        "  @GraphqlSubscription('starsGiven')\n  @Output('leyyo.core.Integer')\n  async *stars(_input: unknown, ctx: HandlerContext): AsyncIterable<number> {\n    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a payload of a PubSub of NestJS is untyped\n    const events = await pubsubs.get().iterate<any>('reviews.review-added', {\n      signal: ctx.get(GRAPHQL_SIGNAL),\n    });\n    for await (const { data } of events) {\n      yield ((value) => value.reviewAdded.stars)(data);\n    }\n  }",
      ),
    );
    assert.ok(!resolver.includes('pubsub-iterator'));
    assert.ok(resolver.includes("import { pubsubs } from '@leyyo/pubsub';"));
    assert.ok(!report.items.some((i) => i.file === 'src/pubsub-iterator.ts'));
    assert.ok(!fs.existsSync(path.join(dir, 'src/pubsub-iterator.ts')));
    testMatch.same(
      report.dependencies.add.filter((d) => d === '@leyyo/pubsub'),
      ['@leyyo/pubsub'],
    );
    testMatch.like(itemOf(report.items, 'config', 'pubsub-connection'), {
      file: 'package.json',
      isMarked: false,
    });
    assert.match(
      itemOf(report.items, 'config', 'pubsub-connection').problem ?? '',
      /reviewAdded → reviews\.review-added/,
    );
    assert.ok(report.dependencies.add.includes('@leyyo/pubsub'));
    // The feed still imports graphql-subscriptions, so the package stays.
    assert.ok(!report.dependencies.remove.includes('graphql-subscriptions'));
  });

  test('[cli-t118] an injected PubSub, a filter that reads this and a computed trigger stay in precise regions', () => {
    const dir = makeReviews();
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const feed = read(dir, 'src/feed.resolver.ts');
    const manual = itemsOf(report.items, 'manual').filter((i) => i.file === 'src/feed.resolver.ts');
    const subscription = manual.find((i) => i.reason === 'graphql');
    assert.match(
      subscription?.problem ?? '',
      /reviewFlagged: @Subscription.*it iterates this\.pubSub, no PubSub declared in this file/,
    );
    const publish = manual.find((i) => i.reason === 'pubsub');
    assert.match(publish?.problem ?? '', /a PubSub of NestJS injected into the class/);
    assert.match(
      publish?.fix ?? '',
      /pubsubs\.get\(\)\.publish\('reviews\.review-flagged', \{ data: \{ reviewFlagged: review \} \}\)/,
    );
    assert.ok(feed.includes("await this.pubSub.publish('reviewFlagged'"));
    const dynamic = makeReviews({
      'src/review.resolver.ts': REVIEW_RESOLVER.replace(
        "pubSub.publish('reviewAdded'",
        'pubSub.publish(`review.${bikeId}`',
      ).replace(
        'filter: (payload, variables) => payload.reviewAdded.bikeId === variables.bikeId,',
        'filter: function (this: ReviewResolver, payload) { return this !== undefined && payload !== undefined; },',
      ),
    });
    const second = convertNest(dynamic, { isWrite: true, shell: noGit });
    const resolver = read(dynamic, 'src/review.resolver.ts');
    const left = itemsOf(second.items, 'manual', 'pubsub').filter(
      (i) => i.file === 'src/review.resolver.ts',
    );
    assert.equal(left.length, 2);
    assert.match(left[0]?.problem ?? '', /its trigger is no string literal/);
    assert.match(left[1]?.problem ?? '', /const pubSub = new PubSub\(\).*still uses/);
    const filter = itemsOf(second.items, 'manual', 'graphql').find((i) =>
      (i.problem ?? '').includes('reviewAdded'),
    );
    assert.match(filter?.problem ?? '', /its filter reads this, the resolver of NestJS/);
    assert.ok(resolver.includes('const pubSub = new PubSub();'));
    assert.ok(resolver.includes("import { PubSub } from 'graphql-subscriptions';"));
  });

  test('[cli-t119] @ResolveReference becomes @GraphqlReference with a DTO of the key fields', () => {
    const dir = makeReviews();
    convertNest(dir, { isWrite: true, shell: noGit });
    const resolver = read(dir, 'src/review.resolver.ts');
    assert.ok(
      resolver.includes(
        "@Fqn(FQN)\nclass ReviewKey {\n  @Field('leyyo.core.PlainText | leyyo.core.Integer | undefined')\n  id?: string;\n  @Field('leyyo.core.PlainText | undefined')\n  bikeId?: string;\n  @Field('leyyo.core.Integer | undefined')\n  stars?: number;\n}",
      ),
    );
    assert.ok(
      resolver.includes(
        "  @GraphqlReference(['id', 'bikeId stars'])\n  @Input(ReviewKey)\n  @Output('velo.reviews.Review')\n  resolveReference(reference: ReviewKey): Review {",
      ),
    );
    assert.ok(resolver.includes("import { GraphqlReference } from '@leyyo/graphql-federation';"));
    assert.ok(!resolver.includes('ResolveReference'));
  });

  test('[cli-t120] a reference that reads __typename is a review; one without a resolvable key or with a nested key stays', () => {
    const typename = makeReviews({
      'src/review.resolver.ts': REVIEW_RESOLVER.replace(
        "text: '' };\n  }\n}",
        'text: reference.__typename };\n  }\n}',
      ),
    });
    const report = convertNest(typename, { isWrite: true, shell: noGit });
    const review = itemsOf(report.items, 'review', 'graphql').find(
      (i) => i.file === 'src/review.resolver.ts',
    );
    assert.match(review?.why ?? '', /reference\.__typename is no field of ReviewKey/);
    assert.ok(read(typename, 'src/review.resolver.ts').includes('@GraphqlReference('));
    const nested = makeReviews({
      'src/review.model.ts': REVIEW.replace(
        '@key(fields: "bikeId stars")',
        '@key(fields: "bikeId owner { id }")',
      ),
    });
    const second = convertNest(nested, { isWrite: true, shell: noGit });
    const kept = itemsOf(second.items, 'manual', 'graphql').find((i) =>
      (i.problem ?? '').includes('resolveReference'),
    );
    assert.match(
      kept?.problem ?? '',
      /the key "bikeId owner \{ id \}" of Review has a nested selection/,
    );
    const keyless = makeReviews({
      'src/review.model.ts': REVIEW.replace(
        /@Directive\('@key\(fields: "(id|bikeId stars)"\)'\)\n/g,
        '',
      ),
    });
    const third = convertNest(keyless, { isWrite: true, shell: noGit });
    const none = itemsOf(third.items, 'manual', 'graphql').find((i) =>
      (i.problem ?? '').includes('resolveReference'),
    );
    assert.match(none?.problem ?? '', /Review has no resolvable @key/);
  });

  test('[cli-t121] an async filter or resolve is awaited; a subscription without arguments passes them {}', () => {
    const dir = makeReviews({
      'src/review.resolver.ts': REVIEW_RESOLVER.replace(
        'filter: (payload, variables) =>',
        'filter: async (payload, variables) =>',
      ).replace(
        'resolve: (value) => value.reviewAdded.stars',
        'resolve: async (value, args) => value.reviewAdded.stars + args.bonus',
      ),
    });
    convertNest(dir, { isWrite: true, shell: noGit });
    const resolver = read(dir, 'src/review.resolver.ts');
    assert.ok(
      resolver.includes(
        '      if (await (async (payload, variables) => payload.reviewAdded.bikeId === variables.bikeId)(data, input)) {',
      ),
    );
    assert.ok(
      resolver.includes(
        '      yield await (async (value, args) => value.reviewAdded.stars + args.bonus)(data, {});',
      ),
    );
  });
});

/** The NestJS service of leyyo-site's "from NestJS" tutorial: a shop with an API key. */
const API_PACKAGE = JSON.stringify({
  name: '@velo/shop-api',
  version: '0.0.1',
  scripts: {
    build: 'nest build',
    start: 'nest start',
    'start:dev': 'nest start --watch',
    'test:e2e': 'jest --config ./test/jest-e2e.json',
    seed: 'node scripts/seed.js',
  },
  dependencies: {
    '@nestjs/common': '^11.1.0',
    '@nestjs/core': '^11.1.0',
    '@nestjs/config': '^4.0.0',
    'class-validator': '^0.14.2',
    'reflect-metadata': '^0.2.2',
    rxjs: '^7.8.2',
  },
  devDependencies: {
    typescript: '^5.8.0',
    jest: '^30.0.0',
    'ts-jest': '^29.4.0',
    supertest: '^7.1.0',
  },
  jest: { rootDir: 'src' },
});

const API_TSCONFIG = `{
  "compilerOptions": {
    "module": "commonjs",
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true,
    "target": "ES2021",
    "strictNullChecks": false,
    "noImplicitAny": false
  }
}
`;

const API_MAIN = `import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
  await app.listen(3000);
}
bootstrap();
`;

const API_MODULE = `import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ProductsController } from './products/products.controller';
import { ProductsService } from './products/products.service';
import { ApiKeyGuard } from './api-key.guard';

@Module({
  imports: [ConfigModule.forRoot()],
  controllers: [ProductsController],
  providers: [ProductsService, { provide: APP_GUARD, useClass: ApiKeyGuard }],
})
export class AppModule {}
`;

const API_GUARD = `import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    return req.headers['x-api-key'] === this.config.get<string>('SHOP_API_KEY');
  }
}
`;

const API_PRODUCT = `export interface Product {
  id: string;
  name: string;
  price: number;
}

export type ProductId = string;

export const CURRENCY = 'EUR';
`;

const API_DTO = `import { IsNumber, IsString } from 'class-validator';

export class CreateProductDto {
  @IsString()
  name: string;

  @IsNumber()
  price: number;
}
`;

const API_SERVICE = `import { Injectable, NotFoundException } from '@nestjs/common';
import { Product } from './product';
import { CreateProductDto } from './create-product.dto';

@Injectable()
export class ProductsService {
  private readonly products = new Map<string, Product>();

  list(): Product[] {
    return [...this.products.values()];
  }

  one(id: string): Product {
    const product = this.products.get(id);
    if (!product) {
      throw new NotFoundException(\`No product \${id}\`);
    }
    return product;
  }

  create(dto: CreateProductDto): Product {
    const product: Product = { id: String(this.products.size + 1), ...dto };
    this.products.set(product.id, product);
    return product;
  }
}
`;

const API_CONTROLLER = `import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { Product } from './product';
import { CreateProductDto } from './create-product.dto';
import { ProductsService } from './products.service';

@Controller('products')
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @Get()
  list(): Product[] {
    return this.products.list();
  }

  @Get(':id')
  one(@Param('id') id: string): Product {
    return this.products.one(id);
  }

  @Post()
  create(@Body() dto: CreateProductDto): Product {
    return this.products.create(dto);
  }
}
`;

/** A file of the project that is no NestJS: it imports a type and a value of one file. */
const API_PRICES = `import { Product, ProductId, CURRENCY } from './products/product';

export function label(product: Product, id: ProductId): string {
  return \`\${id}: \${String(product.price)} \${CURRENCY}\`;
}
`;

/** The shop API of the tutorial, with the files given over it. */
function makeApi(files: Record<string, string> = {}): string {
  return testKit.tempFolder({
    'package.json': API_PACKAGE,
    'tsconfig.json': API_TSCONFIG,
    '.env': 'SHOP_API_KEY=secret\n',
    'src/main.ts': API_MAIN,
    'src/app.module.ts': API_MODULE,
    'src/api-key.guard.ts': API_GUARD,
    'src/prices.ts': API_PRICES,
    'src/products/product.ts': API_PRODUCT,
    'src/products/create-product.dto.ts': API_DTO,
    'src/products/products.service.ts': API_SERVICE,
    'src/products/products.controller.ts': API_CONTROLLER,
    ...files,
  }).path;
}

describe('convert nest: what the tutorial of leyyo-site found', () => {
  test('[cli-t635] a name that is only a type is imported with import type, in every file (cli-539)', () => {
    const dir = makeApi({
      'src/products/index.ts': "export { Product, CURRENCY } from './product';\n",
    });
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    for (const file of [
      'src/products/products.controller.ts',
      'src/products/products.service.ts',
    ]) {
      assert.ok(read(dir, file).includes("import type { Product } from './product.ts';"), file);
      assert.ok(
        read(dir, file).includes("import { CreateProductDto } from './create-product.dto.ts';"),
      );
    }
    // A file without NestJS is fixed too: the types only, the value stays.
    assert.ok(
      read(dir, 'src/prices.ts').includes(
        "import { type Product, type ProductId, CURRENCY } from './products/product.ts';",
      ),
    );
    assert.ok(
      read(dir, 'src/products/index.ts').includes(
        "export { type Product, CURRENCY } from './product.ts';",
      ),
    );
    const prices = report.items.find((i) => i.kind === 'replaced' && i.file === 'src/prices.ts');
    assert.ok(prices?.changes?.some((c) => c.includes('Product, only a type, with import type')));
    // A second run finds nothing more to change.
    const again = convertNest(dir, { isWrite: true, shell: noGit });
    assert.ok(!again.changed.includes('src/prices.ts'));
  });

  test('[cli-t636] the project gets the toolchain of leyyo new; its strictness and own files stay (cli-540)', () => {
    const dir = makeApi({
      '.prettierrc': '{ "singleQuote": true }\n',
      'eslint.config.mjs': 'export default [];\n',
      'tsconfig.json': API_TSCONFIG.replace(
        '"target"',
        '"paths": { "@app/*": ["src/*"] },\n    "target"',
      ),
    });
    const dry = convertNest(dir);
    assert.ok(!fs.existsSync(path.join(dir, 'vitest.config.ts')));
    assert.ok(dry.changed.includes('vitest.config.ts'));
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    for (const file of [
      'tsconfig.build.json',
      'vitest.config.ts',
      'vitest.setup.ts',
      'eslint.config.js',
      '.nvmrc',
      '.gitignore',
      'src/assets/.gitkeep',
    ]) {
      assert.ok(fs.existsSync(path.join(dir, file)), file);
    }
    // The project's Prettier config stays; the record of the conversion is not formatted.
    assert.ok(!fs.existsSync(path.join(dir, '.prettierrc.json')));
    assert.ok(read(dir, '.prettierignore').endsWith('leyyo-convert.json\nleyyo-convert.md\n'));
    const tsconfig = read(dir, 'tsconfig.json');
    assert.ok(tsconfig.includes('"module": "nodenext",'));
    assert.ok(
      tsconfig.includes(
        '"strict": true,\n    "strictNullChecks": false,\n    "noImplicitAny": false,',
      ),
    );
    assert.ok(!tsconfig.includes('experimentalDecorators') && !tsconfig.includes('paths'));
    const pkg = JSON.parse(read(dir, 'package.json')) as {
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
      jest?: unknown;
    };
    testMatch.same(Object.keys(pkg.scripts).sort(), [
      'build',
      'check',
      'dev',
      'fix',
      'format',
      'format:fix',
      'lint',
      'lint:fix',
      'prestart',
      'seed',
      'start',
      'test',
      'test:watch',
    ]);
    assert.equal(
      pkg.scripts['dev'],
      'leyyo extract --watch --run "node --env-file-if-exists=.env --import tsx src/main.ts"',
    );
    assert.equal(pkg.scripts['test'], 'leyyo extract && vitest run --passWithNoTests');
    assert.equal(pkg.scripts['build'], 'leyyo build');
    // Every placeholder of the template is filled.
    assert.doesNotMatch(read(dir, 'package.json'), /__[A-Z_]+__/);
    // ESLint's fixes make lines longer: Prettier runs after them, so `check` passes after `fix`.
    assert.equal(pkg.scripts['fix'], 'leyyo extract && npm run lint:fix && npm run format:fix');
    assert.equal(pkg.jest, undefined);
    assert.equal(pkg.devDependencies['jest'], undefined);
    assert.equal(pkg.devDependencies['supertest'], '^7.1.0');
    assert.equal(pkg.devDependencies['typescript'], '~6.0.3');
    assert.ok(
      pkg.devDependencies['tsx'] !== undefined &&
        pkg.devDependencies['@leyyo/cli-eslint'] !== undefined,
    );
    const toolchain = itemOf(report.items, 'new', 'toolchain');
    assert.ok(
      String(toolchain.why).includes('removed: script start:dev, script test:e2e, jest, ts-jest'),
    );
    testMatch.like(itemOf(report.items, 'review', 'eslint-config'), { file: 'eslint.config.mjs' });
    testMatch.like(itemOf(report.items, 'review', 'tsconfig-paths'), { file: 'tsconfig.json' });
    const replaced = report.items.find((i) => i.kind === 'replaced' && i.file === 'tsconfig.json');
    assert.ok(
      replaced?.summary?.endsWith(
        'kept from the old one: strictNullChecks, noImplicitAny, exactOptionalPropertyTypes off (it needs strictNullChecks)',
      ),
    );
    // A second run writes the toolchain no more.
    const again = convertNest(dir, { isWrite: true, shell: noGit });
    assert.ok(!again.changed.includes('tsconfig.json') && !again.changed.includes('package.json'));
  });

  test('[cli-t637] the X- form of a header Leyyo names plainly is read by its plain name (cli-541)', () => {
    const dir = makeApi({
      'src/api-key.guard.ts': API_GUARD.replace(
        "return req.headers['x-api-key']",
        "void req.headers['x-tenant'];\n    return req.headers['X-Api-Key']",
      ),
      'src/products/products.controller.ts': API_CONTROLLER.replace(
        'import { Body, Controller, Get, Param, Post }',
        'import { Body, Controller, Get, Headers, Param, Post }',
      ).replace(
        "one(@Param('id') id: string): Product {",
        "one(@Param('id') id: string, @Headers('x-idempotency-key') key: string): Product {\n    void key;",
      ),
    });
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const guard = read(dir, 'src/api-key.guard.ts');
    assert.ok(
      guard.includes("return req.headers['api-key'] === config.get(AppConfig).shopApiKey;"),
    );
    // A header the core does not alias arrives as it came.
    assert.ok(guard.includes("void req.headers['x-tenant'];"));
    assert.ok(
      read(dir, 'src/products/products.controller.ts').includes("@Header('idempotency-key')"),
    );
    const note = report.items.find(
      (i) => i.kind === 'replaced' && i.file === 'src/api-key.guard.ts',
    );
    assert.ok(
      note?.changes?.some((c) =>
        c.endsWith(
          'the header X-Api-Key → api-key: Leyyo reads the X- form of its own headers by the plain name (RFC 6648)',
        ),
      ),
    );
  });

  test('[cli-t638] a ConfigService of a guard is read from the @Config section; one it cannot read is a manual item (cli-542)', () => {
    const dir = makeApi({
      'src/region.guard.ts': `import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class RegionGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const key = 'REGION';
    return context.switchToHttp().getRequest().headers['region'] === this.config.get(key);
  }
}
`,
    });
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const guard = read(dir, 'src/api-key.guard.ts');
    assert.ok(guard.includes('config.get(AppConfig).shopApiKey'));
    assert.ok(guard.includes("import { AppConfig } from './config/app.config.ts';"));
    assert.ok(!guard.includes('@nestjs/config') && !guard.includes('ConfigService'));
    assert.ok(
      read(dir, 'src/config/app.config.ts').includes(
        "@Field('leyyo.core.PlainText | undefined')\n  shopApiKey?: string;",
      ),
    );
    testMatch.like(itemOf(report.items, 'manual', 'config-service'), {
      file: 'src/region.guard.ts',
      problem:
        'RegionGuard: this.config.get(key) reads the ConfigService of @nestjs/config in a way the converter does not know',
      fix: 'a @Config DTO in src/config/ (leyyo generate config <Name>), read in the callback with config.get(<Name>) of @leyyo/core',
    });
  });

  test('[cli-t1032] two guards of one name in two files are judged on their own; their uses stay when they differ', () => {
    const guard = (answer: string, head = ''): string =>
      `import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';\n${head}\n@Injectable()\nexport class SeatGuard implements CanActivate {\n  canActivate(context: ExecutionContext) {\n    return ${answer};\n  }\n}\n`;
    const controller = (name: string): string =>
      `import { Controller, Get, UseGuards } from '@nestjs/common';\nimport { SeatGuard } from './seat.guard';\n\n@Controller('${name.toLowerCase()}')\n@UseGuards(SeatGuard)\nexport class ${name}Controller {\n  @Get()\n  one(): string {\n    return 'one';\n  }\n}\n`;
    const dir = makeApi({
      'src/a/seat.guard.ts': guard("context.switchToHttp().getRequest().headers['seat'] === 'a'"),
      'src/a/a.controller.ts': controller('Asia'),
      'src/b/seat.guard.ts': guard(
        "check(context.switchToHttp().getRequest().headers['seat'])",
        "import { check } from './check';\n",
      ),
      'src/b/check.ts':
        'export function check(seat: string) {\n  return { isAllowed: seat === "b" };\n}\n',
      'src/b/b.controller.ts': controller('Baltic'),
    });
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    assert.ok(read(dir, 'src/a/seat.guard.ts').includes('defineCheck('));
    const other = read(dir, 'src/b/seat.guard.ts');
    assert.ok(!other.includes('defineCheck('), other);
    assert.ok(
      report.items.some((i) => i.kind === 'manual' && i.file === 'src/b/seat.guard.ts'),
      'no manual item',
    );
    for (const file of ['src/a/a.controller.ts', 'src/b/b.controller.ts']) {
      assert.ok(read(dir, file).includes('UseGuards(SeatGuard)'), file);
      assert.ok(!read(dir, file).includes('@SeatGuard()'), file);
    }
  });

  test('[cli-t639] APP_GUARD, APP_INTERCEPTOR, APP_PIPE and APP_FILTER are pipeline.use, a redundant pipe or a manual item of their kind (cli-543)', () => {
    const dir = makeApi({
      'src/app.module.ts': API_MODULE.replace(
        "import { APP_GUARD } from '@nestjs/core';",
        "import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';\nimport { ValidationPipe } from '@nestjs/common';\nimport { TimingInterceptor } from './timing.interceptor';\nimport { AllFilter } from './all.filter';",
      ).replace(
        '{ provide: APP_GUARD, useClass: ApiKeyGuard }',
        '{ provide: APP_GUARD, useClass: ApiKeyGuard },\n    { provide: APP_INTERCEPTOR, useClass: TimingInterceptor },\n    { provide: APP_PIPE, useClass: ValidationPipe },\n    { provide: APP_FILTER, useClass: AllFilter }',
      ),
      'src/timing.interceptor.ts': TIMING,
      'src/all.filter.ts': `import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';

@Catch()
export class AllFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    void error;
    void host;
  }
}
`,
    });
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const main = read(dir, 'src/main.ts');
    assert.ok(
      main.includes(
        'pipeline.use(registry.get(ApiKeyGuard));\npipeline.use(registry.get(TimingInterceptor));\n',
      ),
    );
    assert.ok(main.includes("import { ApiKeyGuard } from './api-key.guard.ts';"));
    assert.match(
      main,
      /leyyo-convert#\d+:redundant validation-pipe > why: .* > was: \{ provide: APP_PIPE, useClass: ValidationPipe \}/,
    );
    assert.ok(!report.items.some((i) => i.reason === 'custom-provider'));
    const filter = itemOf(report.items, 'manual', 'exception-filter');
    testMatch.like(filter, {
      file: 'src/app.module.ts',
      problem:
        '{ provide: APP_FILTER, useClass: AllFilter } registers AllFilter for every route, as app.useGlobalFilters(...) does',
    });
    // The module keeps only what did not convert.
    const module = read(dir, 'src/app.module.ts');
    assert.ok(module.includes('{ provide: APP_FILTER, useClass: AllFilter },'));
    assert.ok(!module.includes('APP_GUARD') && !module.includes('APP_PIPE'));
  });

  test('[cli-t641] the error-body contract names the 422 of a failed validation (cli-545)', () => {
    const report = convertNest(makeApi(), { isWrite: true, shell: noGit });
    testMatch.like(itemOf(report.items, 'contract', 'error-body'), {
      clients:
        "an error answers Leyyo's body (the error's name and its params), not NestJS's { statusCode, message, error }; the statuses stay, except an input that fails its validation: 422 Unprocessable Content, where the ValidationPipe of NestJS answered 400 Bad Request",
    });
  });

  test('[cli-t642] FQNs come from src/leyyo/namespace.ts; a guard file is named by its role; env-keys is never skipped (cli-546)', () => {
    const dir = makeApi({
      '.env': '# leyyo-convert#90:config env-keys > to: OLD → AppConfig.old\nSHOP_API_KEY=secret\n',
    });
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const namespace = itemOf(report.items, 'new', 'namespace-file');
    assert.equal(
      read(dir, 'src/leyyo/namespace.ts'),
      `${convertMarkers.note(namespace.id, 'new', 'namespace-file', namespace)}\nimport { defineNamespace } from '@leyyo/core';\n\n/** Names the classes of this application: \`@Fqn(FQN)\` adds the class name, \`FQN.of('Other')\` gives another. */\nexport const FQN = defineNamespace('velo.shopapi');\n`,
    );
    const controller = read(dir, 'src/products/products.controller.ts');
    assert.ok(controller.includes("import { FQN } from '../leyyo/namespace.ts';"));
    assert.ok(controller.includes('@Fqn(FQN)\n@Controller({ path: '));
    assert.ok(read(dir, 'src/api-key.guard.ts').includes("fqn: FQN.of('ApiKeyGuard'),"));
    assert.ok(read(dir, 'src/config/app.config.ts').includes("@Config(FQN, { prefix: '' })"));
    for (const file of report.written.filter((f) => f.endsWith('.ts'))) {
      assert.ok(!/(?:@Fqn|@Config|fqn:)\(?\s*'velo\./.test(fs.readFileSync(file, 'utf8')), file);
    }
    // leyyo/file-name: a service named after its role word is named right.
    const content = (file: string): Parameters<typeof sourceNames.fileProblems>[0] => ({
      file,
      classes: 1,
      entries: [{ kind: 'service', name: 'ApiKeyGuard' }],
    });
    testMatch.same(sourceNames.fileProblems(content('src/api-key.guard.ts')), []);
    testMatch.like(sourceNames.fileProblems(content('src/guard.ts')), [
      { rule: 'g:fil.1.1', suffix: 'service' },
    ]);
    // A .env with an env-keys marker of before still gets its item, without a second marker.
    testMatch.like(itemOf(report.items, 'config', 'env-keys'), {
      file: '.env',
      isMarked: false,
      to: 'SHOP_API_KEY → AppConfig.shopApiKey',
    });
    assert.equal(read(dir, '.env').match(/env-keys/g)?.length, 1);
  });

  test('[cli-t1050] the review of a guard says that @Public() never drops one that secures its routes by itself', () => {
    const report = convertNest(makeApi(), { isWrite: true, shell: noGit });
    const { why } = itemOf(report.items, 'review', 'guard-security');
    assert.match(String(why), /secures-itself too; @Public\(\) never drops such a check/);
    assert.match(String(why), /put @ApiKeyGuard\(\) on the routes that need it/);
  });

  test('[cli-t1052] a guard for the whole application left by hand says that @Public() never drops one that secures its routes by itself', () => {
    // An APP_GUARD whose class does not convert (it reads metadata).
    const guard = `import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}
  canActivate(context: ExecutionContext): boolean {
    return this.reflector.get<boolean>('isPublic', context.getHandler());
  }
}
`;
    const report = convertNest(makeApi({ 'src/api-key.guard.ts': guard }), {
      isWrite: true,
      shell: noGit,
    });
    const provider = report.items.find((i) => String(i.problem).includes('provide: APP_GUARD'));
    assert.match(
      String(provider?.fix),
      /once ApiKeyGuard is a check: .*@Public\(\) never drops it: put it on the routes that need it/,
    );
  });

  test('[cli-t645] a guarded route stays secured; a controller with routes no guard ran before gets a review, never @Public', () => {
    const global = makeApi();
    const guarded = convertNest(global, { isWrite: true, shell: noGit });
    // APP_GUARD guards every route: its check is tagged security, nothing is left open.
    assert.ok(
      read(global, 'src/api-key.guard.ts').includes("contexts: ['http'],\n  tags: ['security'],"),
    );
    assert.ok(!guarded.items.some((i) => i.reason === 'unsecured-routes'));
    testMatch.like(itemOf(guarded.items, 'review', 'guard-security'), {
      file: 'src/api-key.guard.ts',
    });
    const dir = makeApi({
      'src/app.module.ts': API_MODULE.replace(
        ', { provide: APP_GUARD, useClass: ApiKeyGuard }',
        '',
      ),
      'src/products/products.controller.ts': API_CONTROLLER.replace(
        'import { Body, Controller, Get, Param, Post }',
        'import { Body, Controller, Get, Param, Post, UseGuards }',
      )
        .replace(
          "import { ProductsService } from './products.service';",
          "import { ProductsService } from './products.service';\nimport { ApiKeyGuard } from '../api-key.guard';",
        )
        .replace('  @Post()\n', '  @Post()\n  @UseGuards(ApiKeyGuard)\n'),
    });
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    testMatch.like(itemOf(report.items, 'review', 'unsecured-routes'), {
      file: 'src/products/products.controller.ts',
      problem:
        'no guard ran before list, one in NestJS; Leyyo closes a route without security outside development (leyyo.server.route.unsecured)',
      fix: '@Public() of @leyyo/security on ProductsController or on a route when it is open on purpose, else a security decorator (@Authenticate, a permission rule, an app-wide one); the converter never opens a route itself',
    });
    const controller = read(dir, 'src/products/products.controller.ts');
    assert.match(
      controller,
      /\/\/ leyyo-convert#\d+:review unsecured-routes > problem: no guard ran before list, one .*\n@Fqn\(FQN\)\n@Controller/,
    );
    assert.ok(controller.includes('@ApiKeyGuard()'));
    // Only a note names @Public(); no route is opened.
    assert.ok(!/^\s*@Public\(/m.test(controller));
  });

  test(
    '[cli-t644] the converted tutorial service type-checks with the toolchain of leyyo new',
    { timeout: 60_000 },
    () => {
      const dir = makeApi();
      convertNest(dir, { isWrite: true, shell: noGit });
      // The packages of the monorepo, and a declaration of @leyyo/server-node, which is no
      // dependency of leyyo/cli-mono (the tutorial installs it with leyyo add).
      const modules = path.resolve(import.meta.dirname, '../../../node_modules');
      const own = path.join(dir, 'node_modules');
      fs.mkdirSync(path.join(own, '@leyyo'), { recursive: true });
      for (const name of fs.readdirSync(modules)) {
        if (name !== '@leyyo' && !name.startsWith('.')) {
          fs.symlinkSync(path.join(modules, name), path.join(own, name));
        }
      }
      for (const name of fs.readdirSync(path.join(modules, '@leyyo'))) {
        fs.symlinkSync(path.join(modules, '@leyyo', name), path.join(own, '@leyyo', name));
      }
      fs.mkdirSync(path.join(own, '@leyyo/server-node'));
      fs.writeFileSync(
        path.join(own, '@leyyo/server-node/package.json'),
        JSON.stringify({ name: '@leyyo/server-node', type: 'module', types: 'index.d.ts' }),
      );
      fs.writeFileSync(
        path.join(own, '@leyyo/server-node/index.d.ts'),
        'export declare class NodeHttpProvider {\n  static create(): { http(options: { port: number }): { attach(): unknown } };\n}\n',
      );
      const tsc = path.join(modules, 'typescript/bin/tsc');
      const result = spawnSync(process.execPath, [tsc, '--noEmit', '-p', dir], {
        encoding: 'utf8',
      });
      assert.equal(`${result.stdout}${result.stderr}`, '');
      assert.equal(result.status, 0);
      // What the tutorial ran into is gone.
      assert.ok(read(dir, 'src/products/products.service.ts').includes('import type { Product }'));
      assert.ok(read(dir, 'src/api-key.guard.ts').includes("req.headers['api-key']"));
      assert.ok(read(dir, 'src/main.ts').includes('pipeline.use(registry.get(ApiKeyGuard));'));
    },
  );

  test('[cli-t1011] a guard or an interceptor that reads more of the request than CALL_REQUEST has stays, with an item', () => {
    const guardOf = (name: string, body: string): string =>
      `import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';\n\n@Injectable()\nexport class ${name} implements CanActivate {\n  canActivate(context: ExecutionContext): boolean {\n${body}\n  }\n}\n`;
    const bodies: Record<string, string> = {
      BannedGuard:
        '    const req = context.switchToHttp().getRequest();\n    return !req.user?.isBanned;',
      ChainGuard: '    return context.switchToHttp().getRequest().session !== undefined;',
      TakenGuard:
        '    const { headers, user } = context.switchToHttp().getRequest();\n    return headers.a === user.a;',
      WholeGuard:
        '    const req = context.switchToHttp().getRequest();\n    return JSON.stringify(req) !== "";',
    };
    const files = Object.fromEntries(
      Object.entries(bodies).map(([n, b]) => [`src/${n.toLowerCase()}.ts`, guardOf(n, b)]),
    );
    const dir = makeApi({
      ...files,
      'src/fine.guard.ts': guardOf(
        'FineGuard',
        "    const { headers, ip } = context.switchToHttp().getRequest();\n    return headers['a'] === ip;",
      ),
      'src/method.interceptor.ts': `import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';\n\n@Injectable()\nexport class MethodInterceptor implements NestInterceptor {\n  intercept(context: ExecutionContext, next: CallHandler) {\n    const req = context.switchToHttp().getRequest();\n    console.log(req.method);\n    return next.handle();\n  }\n}\n`,
    });
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    for (const file of Object.keys(files)) {
      const item = report.items.find((i) => i.file === file && i.kind === 'manual');
      assert.match(String(item?.problem), /of the request; CALL_REQUEST has only/, file);
      assert.ok(read(dir, file).includes('implements CanActivate'), file);
    }
    assert.ok(read(dir, 'src/method.interceptor.ts').includes('implements NestInterceptor'));
    assert.ok(read(dir, 'src/fine.guard.ts').includes('defineCheck({'));
  });

  test('[cli-t1012] a guard whose answer is not surely a boolean stays: a check lets every truthy answer pass', () => {
    const guardOf = (name: string, member: string): string =>
      `import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';\nimport { of } from 'rxjs';\nimport { Keys } from './keys';\n\n@Injectable()\nexport class ${name} implements CanActivate {\n  constructor(private readonly keys: Keys) {}\n\n  ${member}\n}\n`;
    const dir = makeApi({
      'src/keys.ts': `import { Injectable } from '@nestjs/common';\n\n@Injectable()\nexport class Keys {\n  async has(key: string) {\n    return key === 'a';\n  }\n}\n`,
      'src/token.guard.ts': guardOf(
        'TokenGuard',
        "canActivate(context: ExecutionContext) {\n    return of(context.switchToHttp().getRequest().headers['token'] === 'a');\n  }",
      ),
      'src/text.guard.ts': guardOf(
        'TextGuard',
        "async canActivate(context: ExecutionContext) {\n    return 'no';\n  }",
      ),
      'src/async.guard.ts': guardOf(
        'AsyncGuard',
        "async canActivate(context: ExecutionContext) {\n    if (context.switchToHttp().getRequest().ip === '') {\n      return false;\n    }\n    return this.keys.has('a');\n  }",
      ),
    });
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    for (const file of ['src/token.guard.ts', 'src/text.guard.ts']) {
      const item = report.items.find((i) => i.file === file && i.kind === 'manual');
      assert.match(String(item?.problem), /not surely a boolean/, file);
      assert.ok(read(dir, file).includes('implements CanActivate'), file);
    }
    assert.ok(read(dir, 'src/async.guard.ts').includes('defineCheck({'));
  });

  test('[cli-t1013] nothing of the entry point goes without a trace: options, address, statements beside the start', () => {
    const dir = makeApi({
      'src/main.ts': `import { NestFactory } from '@nestjs/core';
import { INestApplication, Logger } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { AppModule } from './app.module';

const log = new Logger('Main');
// The last word on a lost promise.
process.on('unhandledRejection', (e) => console.error(e));

function setup(app: INestApplication) {
  app.enableCors({ origin: 'https://velo.test' });
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    cors: true,
    rawBody: true,
    httpsOptions: { key: readFileSync('key.pem') },
  });
  setup(app);
  await app.listen(3000, '127.0.0.1', () => log.log('up'));
}
bootstrap().catch((e) => {
  console.error(e);
  process.exit(1);
});
`,
    });
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const main = read(dir, 'src/main.ts');
    assert.ok(
      main.includes(".http({ port: 3000, host: '127.0.0.1', cors: { origins: '*' } })"),
      main,
    );
    assert.ok(
      main.includes(
        "// The last word on a lost promise.\nprocess.on('unhandledRejection', (e) => console.error(e));",
      ),
      main,
    );
    assert.ok(main.includes("const log = rootLogger.named('"));
    assert.ok(main.includes("import { INestApplication } from '@nestjs/common';"));
    assert.match(main, /:start unknown unknown-setup\n.*\nfunction setup\(app: INestApplication\)/);
    assert.match(main, /:start unknown unknown-setup\n.*\nsetup\(app\);/);
    const problems = itemsOf(report.items, 'manual', 'app-setup').map((i) => String(i.problem));
    for (const part of ['rawBody: true', 'httpsOptions: {', "() => log.log('up')"]) {
      assert.ok(
        problems.some((p) => p.startsWith(part)),
        `${part}: ${problems.join(' | ')}`,
      );
    }
    testMatch.like(itemOf(report.items, 'review', 'app-setup'), { file: 'src/main.ts' });
    assert.ok(!main.includes('bootstrap();') && !main.includes('NestFactory.create('));
  });

  test('[cli-t1014] an application created outside a function keeps its setup; a chained create stays', () => {
    const top = makeApi({
      'src/main.ts': `import { NestFactory } from '@nestjs/core';\nimport { AppModule } from './app.module';\n\nconst app = await NestFactory.create(AppModule);\napp.set('trust proxy', 1);\nawait app.listen(7001);\n`,
    });
    convertNest(top, { isWrite: true, shell: noGit });
    assert.match(read(top, 'src/main.ts'), /unknown-setup\n.*\napp\.set\('trust proxy', 1\);/);
    assert.ok(read(top, 'src/main.ts').includes('port: 7001'));
    const chained = makeApi({
      'src/main.ts': `import { NestFactory } from '@nestjs/core';\nimport { AppModule } from './app.module';\n\nvoid (async () => {\n  await (await NestFactory.create(AppModule)).listen(7002);\n})();\n`,
    });
    const report = convertNest(chained, { isWrite: true, shell: noGit });
    testMatch.like(itemOf(report.items, 'unknown', 'unknown-setup'), { file: 'src/main.ts' });
    assert.ok(read(chained, 'src/main.ts').includes('.listen(7002)'));
  });
});
