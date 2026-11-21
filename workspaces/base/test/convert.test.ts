import fs from 'node:fs';
import path from 'node:path';
import { describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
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
  app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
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
  providers: [RentalsService, BranchClock, { provide: 'MAX_RENTAL_DAYS', useValue: 14 }],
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
    return context.switchToHttp().getRequest() !== undefined;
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

  run(): void {
    // Nothing runs.
  }
}

/** A shell outside a git repository: every git call fails, as `git rev-parse` there. */
const noGit: Shell = {
  capture: () => {
    throw new Error('not a git repository');
  },
  run: () => undefined,
};

describe('[18.1] convert nest', () => {
  test('[18.1.1] a dry run reports every item and touches no file', () => {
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
    assert.ok(itemsOf(report.items, 'manual').length >= 9);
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

  test('[18.1.2] a controller: its path, routes, one input DTO per route, accessors, regions', () => {
    const dir = makeNest();
    convertNest(dir, { isWrite: true, shell: noGit });
    const out = read(dir, 'src/rentals/rentals.controller.ts');
    assert.match(
      out,
      /^\/\/ leyyo-convert#\d+:replaced > 18 changes: 8 routes, 5 decorators, 4 imports, 1 injection\n/,
    );
    // Only what the regions keep stays of NestJS.
    assert.ok(
      out.includes("import { Body, Query, Req, Session, UseGuards } from '@nestjs/common';\n"),
    );
    assert.ok(!out.includes("'@nestjs/swagger'"));
    assert.ok(out.includes("import { Controller } from '@leyyo/server';"));
    assert.ok(
      out.includes(
        "import { Delete, Get, Header, Patch, Path, Post, Status } from '@leyyo/common-http';",
      ),
    );
    assert.ok(
      out.includes(
        "@Fqn('velo.rentals.RentalsController')\n@Tag('rentals')\n@Controller({ path: '/rentals' })\nexport class RentalsController {",
      ),
    );
    assert.ok(out.includes('@Inject(RentalsService) private accessor rentals!: RentalsService;'));
    // A generated input DTO is a `new` note; the dropped ParseUUIDPipe a `redundant` one.
    assert.match(
      out,
      /\/\/ leyyo-convert#\d+:new input-dto > derived: the parameters of RentalsController\.one\n@Fqn\('velo\.rentals\.RentalsOneInput'\)\nclass RentalsOneInput \{\n {2}@Path\(\) @Field\('leyyo\.core\.PlainText'\) @IsUuid\(\) id!: string;\n\}/,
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
    // @Req() stays in the signature; the method is wrapped.
    assert.match(
      out,
      /\/\/ leyyo-convert#(\d+):start manual raw-request\n[^]*change\(input: RentalsChangeInput, @Req\(\) req: unknown\): string \{\n {4}const \{ id, \.\.\.dto \} = input;[^]*\n {2}\/\/ leyyo-convert#\1:end/,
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

  test('[18.1.3] DTOs: @Field from the type, the rules, a registered enum, a review of a message', () => {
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
      /\}\n\/\/ leyyo-convert#\d+:new enum-registration > why: @IsEnum named it; Leyyo casts and checks BikeCategory by its registration\ndefineEnum\(BikeCategory, 'velo\.rentals\.BikeCategory'\);/,
    );
    assert.match(
      out,
      / {2}\/\/ leyyo-convert#(\d+):start review validation-message\n {2}\/\/ > why: .*\n {2}\/\/ > was: @MinLength\(3, \{ message: 'too short' \}\)\n {2}@Field\('leyyo\.core\.PlainText'\)\n {2}@MinLength\(3\)\n {2}note!: string;\n {2}\/\/ leyyo-convert#\1:end/,
    );
    assert.ok(
      out.includes(
        "@Fqn('velo.rentals.UpdateRentalDto')\nexport class UpdateRentalDto extends PartialType(CreateRentalDto) {}",
      ),
    );
  });

  test('[18.1.4] providers: scopes, accessors, lazy references, hooks; tokens and config stay', () => {
    const dir = makeNest();
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    const out = read(dir, 'src/rentals/rentals.service.ts');
    assert.ok(out.includes("@Injectable({ scope: 'call' })\nexport class RentalsService {"));
    assert.ok(
      out.includes('@Inject(lazyRef(() => BranchClock)) private accessor clock!: BranchClock;'),
    );
    assert.ok(out.includes('constructor() {\n    this.openedAt = this.started.now();\n  }'));
    assert.ok(out.includes('@OnBootstrap()\n  onModuleInit(): void {'));
    assert.ok(out.includes('@OnShutdown()\n  onApplicationShutdown(): void {'));
    const clock = read(dir, 'src/rentals/branch-clock.ts');
    // The constructor stays live, in one region per place, nested.
    assert.ok(clock.includes("import { Inject } from '@nestjs/common';"));
    assert.ok(clock.includes("import { Injectable } from '@leyyo/core';"));
    const token = itemOf(report.items, 'manual', 'string-token');
    const config = itemOf(report.items, 'manual', 'config-service');
    assert.ok(
      clock.includes(
        `  // leyyo-convert#${String(token.id)}:start manual string-token\n  // > problem: @Inject('TIME_ZONE') zone: a string or symbol key\n`,
      ),
    );
    assert.ok(
      clock.includes(
        `  constructor(@Inject('TIME_ZONE') private readonly zone: string, private readonly config: ConfigService) {}\n  // leyyo-convert#${String(config.id)}:end\n  // leyyo-convert#${String(token.id)}:end`,
      ),
    );
    const env = itemOf(report.items, 'config', 'env-keys');
    assert.equal(env.file, '.env.example');
    assert.ok(
      read(dir, '.env.example').startsWith(
        `# leyyo-convert#${String(env.id)}:config env-keys > deploy: `,
      ),
    );
  });

  test('[18.1.5] exceptions become the errors of @leyyo/core; an own exception is renamed and moved', () => {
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
      /^\/\/ leyyo-convert#\d+:moved exception-file > was: BikeTakenException > from: src\/rentals\/bike-taken\.exception\.ts\n\/\/ leyyo-convert#\d+:replaced > 1 change: 1 error\nimport \{ ConflictError, ErrorDef \} from '@leyyo\/core';\n\n@ErrorDef\(\{ fqn: 'velo\.rentals\.BikeTakenError' \}\)\nexport class BikeTakenError extends ConflictError \{/,
    );
  });

  test('[18.1.6] modules move to the entry point; the entry point starts the lifecycle', () => {
    const dir = makeNest();
    const report = convertNest(dir, { isWrite: true, shell: noGit });
    // The module with a custom provider keeps only that, in its region.
    const provider = itemOf(report.items, 'manual', 'custom-provider');
    assert.equal(
      read(dir, 'src/rentals/rentals.module.ts'),
      `import { Module } from '@nestjs/common';\n\n@Module({\n  providers: [\n    // leyyo-convert#${String(provider.id)}:start manual custom-provider\n    // > problem: a custom provider of 'MAX_RENTAL_DAYS'\n    // > fix: container.provide(KEY, ...) of @leyyo/core at the start of the application, with a typed key: const KEY = token<T>('velo.rentals.MAX_RENTAL_DAYS')\n    { provide: 'MAX_RENTAL_DAYS', useValue: 14 },\n    // leyyo-convert#${String(provider.id)}:end\n  ],\n})\nexport class RentalsModule {}\n`,
    );
    // The module with nothing left is deleted.
    assert.ok(!fs.existsSync(path.join(dir, 'src/app.module.ts')));
    testMatch.same(report.deleted, ['src/app.module.ts']);
    const main = read(dir, 'src/main.ts');
    assert.match(
      main,
      /\/\/ leyyo-convert#\d+:redundant empty-module > why: Leyyo has no modules; .* > was: @Module AppModule > from: src\/app\.module\.ts\n\/\/ leyyo-convert#\d+:redundant config-module > why: .* > was: ConfigModule\.forRoot\(\)\n\/\/ leyyo-convert#\d+:moved module-file > was: @Module RentalsModule > from: src\/rentals\/rentals\.module\.ts\nimport '\.\/rentals\/rentals\.controller\.ts';\nimport '\.\/rentals\/rentals\.service\.ts';\nimport '\.\/rentals\/branch-clock\.ts';\nimport \{ lifecycle \} from '@leyyo\/core';\nimport \{ NodeHttpProvider \} from '@leyyo\/server-node';/,
    );
    assert.match(
      main,
      /leyyo-convert#\d+:review validation-options > why: .* > was: app\.useGlobalPipes\(new ValidationPipe\(\{ whitelist: true \}\)\);/,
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
    assert.equal(
      read(dir, 'tsconfig.json'),
      '{\n  "compilerOptions": {\n    "module": "commonjs",\n    "target": "ES2021"\n  }\n}\n',
    );
    assert.ok(report.written.includes(path.join(dir, 'tsconfig.json')));
  });

  test('[18.1.7] what has no counterpart stays live in a region; a second run marks nothing twice', () => {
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

  test('[18.1.8] a folder without package.json or without NestJS is refused', () => {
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

  test('[18.1.9] leyyo-convert.json is the source of truth: unique ids, lines of the markers, the report from it', () => {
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

  test('[18.1.10] a dry run answers the same record as the written run', () => {
    const dry = convertNest(makeNest());
    const written = convertNest(makeNest(), { isWrite: true, shell: noGit });
    const strip = (items: readonly ConvertItem[]): unknown[] => items.map((i) => ({ ...i }));
    testMatch.same(strip(dry.record.items), strip(written.record.items));
  });

  test('[18.1.11] the report of a dry run opens with what changes and counts the open work (site card convert-nest)', () => {
    const text = renderConvertReport(convertNest(makeNest()));
    const summary =
      // leyyo-sample-start: cli#5
      `leyyo convert nest (dry run, nothing written): 36 new item(s), 19 open; 13 file(s) change
FQN prefix: velo.rentals
moved: src/rentals/bike-taken.exception.ts -> src/rentals/bike-taken.error.ts
deleted: src/app.module.ts (its content moved to the entry point)
Next: grep -rn "leyyo-convert" . ; leyyo doctor checks the markers; leyyo convert clear removes the notes once the work is done.`;
    // leyyo-sample-end
    const counts =
      // leyyo-sample-start: cli#6
      `- Open: 19 (manual 10, review 3, contract 2, config 2, unsupported 1, unknown 1)
- Notes: 17 (replaced 7, new 4, moved 2, redundant 4)
- Closed: 0`;
    // leyyo-sample-end
    assert.ok(text.startsWith(`${summary}\n`));
    assert.ok(text.includes(`\n${counts}\n`));
  });
});

describe('[18.2] leyyo convert', () => {
  test('[18.2.1] convert nest --dry-run prints the report with the prefix of --fqn', async () => {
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

  test('[18.2.2] convert nest --dry-run --json prints leyyo-convert.json without writing it', async () => {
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

  test('[18.2.3] convert nest --check fails while manual items are open; convert clear keeps them', async () => {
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

describe('[18.3] check and clear', () => {
  test('[18.3.1] the check: open kinds as errors or warnings, broken markers, unknown ids', () => {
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

  test('[18.3.2] an item whose marker is gone is closed; the packages item when NestJS is gone', () => {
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
        dependencies: { '@leyyo/core': '^2.0.0' },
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

  test('[18.3.3] clear removes only the notes, and the record once nothing is open', () => {
    const dir = makeNest();
    convertNest(dir, { isWrite: true, shell: noGit });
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
        "import { Body, Query, Req, Session, UseGuards } from '@nestjs/common';",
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
      JSON.stringify({ name: '@velo/rentals', type: 'module' }),
    );
    const check = checkConvert(dir);
    testMatch.same(
      check?.findings.map((f) => f.message),
      ['the conversion is done; run leyyo convert clear'],
    );
    const done = clearConvert(dir, { isWrite: true });
    assert.equal(done.isRecordDeleted, true);
    assert.ok(!fs.existsSync(path.join(dir, CONVERT_JSON)));
    assert.ok(!fs.existsSync(path.join(dir, CONVERT_MD)));
  });

  test('[18.3.4] leyyo doctor reports the open items of a converted project', () => {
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

  test('[18.3.5] a move is a git mv in a git repository; an import outside the sources is listed', () => {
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

  test('[18.3.6] markers: the start with its > lines, the end, a one-line note, # in YAML and .env', () => {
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
});
