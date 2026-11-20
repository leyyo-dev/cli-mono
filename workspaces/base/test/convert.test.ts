import fs from 'node:fs';
import path from 'node:path';
import { describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { cli, convertNest, CONVERT_TODO, renderConvertReport } from '@leyyo/cli';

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
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiOkResponse } from '@nestjs/swagger';
import { RentalsService } from './rentals.service';
import { CreateRentalDto, UpdateRentalDto } from './rental.dto';
import { BranchGuard } from '../branch.guard';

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
  }).path;
}

const read = (dir: string, file: string): string => fs.readFileSync(path.join(dir, file), 'utf8');

describe('[18.1] convert nest', () => {
  test('[18.1.1] a dry run reports what converts and what is left, and touches no file', () => {
    const dir = makeNest();
    const before = read(dir, 'src/rentals/rentals.controller.ts');
    const report = convertNest(dir);
    assert.equal(report.isWrite, false);
    assert.equal(report.prefix, 'velo.rentals');
    testMatch.same(report.written, []);
    assert.equal(read(dir, 'src/rentals/rentals.controller.ts'), before);
    assert.equal(read(dir, 'tsconfig.json'), TSCONFIG);
    assert.ok(report.converted.length > 30);
    assert.ok(report.todos.length > 5);
    assert.ok(report.percent > 70 && report.percent < 100);
    assert.ok(report.changed.includes('src/rentals/rentals.controller.ts'));
    assert.ok(!report.changed.includes('src/rentals/rentals.service.spec.ts'));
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
    assert.ok(text.startsWith('leyyo convert nest (dry run, no file touched): '));
    assert.ok(text.includes(`By hand (${String(report.todos.length)}), marked // ${CONVERT_TODO}`));
    assert.ok(text.includes('src/rentals/rentals.service.spec.ts'));
  });

  test('[18.1.2] a controller: its path, routes, one input DTO per route, accessors and imports', () => {
    const dir = makeNest();
    convertNest(dir, { isWrite: true });
    const out = read(dir, 'src/rentals/rentals.controller.ts');
    // Only what the marked route still uses stays of NestJS.
    assert.ok(out.startsWith("import { Body, Query } from '@nestjs/common';\n"));
    assert.ok(!out.includes("'@nestjs/swagger'"));
    assert.ok(out.includes("import { Controller } from '@leyyo/server';"));
    assert.ok(
      out.includes(
        "import { Delete, Get, Header, Patch, Path, Post, Status } from '@leyyo/common-http';",
      ),
    );
    assert.ok(out.includes("import { RentalsService } from './rentals.service.ts';"));
    assert.ok(
      out.includes(
        "@Fqn('velo.rentals.RentalsController')\n@Tag('rentals')\n@Controller({ path: '/rentals' })\nexport class RentalsController {",
      ),
    );
    assert.ok(out.includes('@Inject(RentalsService) private accessor rentals!: RentalsService;'));
    assert.ok(!out.includes('constructor('));
    // A path parameter with its pipe, the summary and the output; the response decorator goes.
    assert.ok(
      out.includes(
        "@Fqn('velo.rentals.RentalsOneInput')\nclass RentalsOneInput {\n  @Path() @Field('leyyo.core.PlainText') @IsUuid() id!: string;\n}",
      ),
    );
    assert.ok(
      out.includes(
        "@Get('/:id')\n  @Summary('One rental')\n  @Input(RentalsOneInput)\n  @Output(CreateRentalDto)\n  one(input: RentalsOneInput): CreateRentalDto {\n    const { id } = input;",
      ),
    );
    assert.ok(!out.includes('ApiOkResponse'));
    // A whole body with a header: the input DTO extends the body DTO.
    assert.ok(
      out.includes(
        "class RentalsBookInput extends CreateRentalDto {\n  @Header('branch-code') @Field('leyyo.core.PlainText') branch!: string;\n}",
      ),
    );
    assert.ok(out.includes('@Status(201)'));
    assert.ok(
      out.includes('book(input: RentalsBookInput): void {\n    const { branch, ...dto } = input;'),
    );
    assert.ok(out.includes(`// ${CONVERT_TODO}: @UseGuards(BranchGuard): a check`));
    // @Req() goes from the signature, with a mark.
    assert.ok(
      out.includes(
        'change(input: RentalsChangeInput): string {\n    const { id, ...dto } = input;',
      ),
    );
    assert.ok(
      out.includes(
        `// ${CONVERT_TODO}: parameter @Req() req: unknown: read it from the handler context`,
      ),
    );
    // Two whole inputs stay as they were, marked; their decorators keep their imports.
    assert.ok(
      out.includes(
        'cancel(@Body() dto: CreateRentalDto, @Query() filter: UpdateRentalDto): void {',
      ),
    );
    assert.ok(
      out.includes(
        `// ${CONVERT_TODO}: cancel: one input DTO per route; merge CreateRentalDto and UpdateRentalDto into one`,
      ),
    );
  });

  test('[18.1.3] DTOs: @Field from the type, the rules of class-validator, marks for the rest', () => {
    const dir = makeNest();
    convertNest(dir, { isWrite: true });
    const out = read(dir, 'src/rentals/rental.dto.ts');
    assert.ok(!out.includes("'class-validator'"));
    assert.ok(!out.includes("'class-transformer'"));
    assert.ok(out.includes("import { Email, Field, Fqn, PartialType } from '@leyyo/core';"));
    assert.ok(
      out.includes(
        "import { IsIsoDateTime, IsUuid, Max, MaxLength, Min, MinLength } from '@leyyo/rule-validator';",
      ),
    );
    assert.ok(out.includes("@Fqn('velo.rentals.RiderDto')\nexport class RiderDto {"));
    assert.ok(
      out.includes(
        "@Field('leyyo.core.PlainText')\n  @MinLength(2)\n  @MaxLength(60)\n  name!: string;",
      ),
    );
    assert.ok(out.includes("@Field('leyyo.core.PlainText')\n  @Email()\n  email!: string;"));
    assert.ok(
      out.includes("@Field('leyyo.core.Integer')\n  @Min(1)\n  @Max(14)\n  days!: number;"),
    );
    assert.ok(out.includes("@Field('velo.rentals.RiderDto')\n  rider!: RiderDto;"));
    assert.ok(out.includes("@Field('leyyo.core.PlainText[] | undefined')\n  tags?: string[];"));
    assert.ok(out.includes("@Field('velo.rentals.BikeCategory')\n  category!: BikeCategory;"));
    assert.ok(
      out.includes(
        `// ${CONVERT_TODO}: BikeCategory: register it with defineEnum(BikeCategory, 'velo.rentals.BikeCategory') of @leyyo/core`,
      ),
    );
    assert.ok(
      out.includes("@Field('leyyo.core.PlainText')\n  @IsIsoDateTime()\n  startsAt!: string;"),
    );
    assert.ok(
      out.includes(
        `// ${CONVERT_TODO}: @MinLength(3, { message: 'too short' }): its message goes to the language file of the rule`,
      ),
    );
    assert.ok(out.includes('@MinLength(3)\n  note!: string;'));
    assert.ok(
      out.includes(
        "@Fqn('velo.rentals.UpdateRentalDto')\nexport class UpdateRentalDto extends PartialType(CreateRentalDto) {}",
      ),
    );
  });

  test('[18.1.4] providers: scopes, accessors, lazy references, hooks; tokens and config marked', () => {
    const dir = makeNest();
    const report = convertNest(dir, { isWrite: true });
    const out = read(dir, 'src/rentals/rentals.service.ts');
    assert.ok(out.includes("@Injectable({ scope: 'call' })\nexport class RentalsService {"));
    assert.ok(
      out.includes('@Inject(lazyRef(() => BranchClock)) private accessor clock!: BranchClock;'),
    );
    assert.ok(
      out.includes(
        '@Inject(BranchClock) private accessor started!: BranchClock;\n\n  constructor() {',
      ),
    );
    assert.ok(out.includes('constructor() {\n    this.openedAt = this.started.now();\n  }'));
    assert.ok(out.includes('@OnBootstrap()\n  onModuleInit(): void {'));
    assert.ok(out.includes('@OnShutdown()\n  onApplicationShutdown(): void {'));
    const clock = read(dir, 'src/rentals/branch-clock.ts');
    // The constructor stays: its string token and its ConfigService are marked.
    assert.ok(clock.includes("import { Inject } from '@nestjs/common';"));
    assert.ok(clock.includes("import { Injectable } from '@leyyo/core';"));
    assert.ok(
      clock.includes(
        `// ${CONVERT_TODO}: @Inject('TIME_ZONE') zone: a string or symbol key becomes a typed key: const X = token<string>('velo.rentals.zone')`,
      ),
    );
    assert.ok(
      report.todos.some((t) =>
        t.what.includes('@nestjs/config: every config key becomes a field of a @Config DTO'),
      ),
    );
  });

  test('[18.1.5] exceptions become the errors of @leyyo/core, an own exception an @ErrorDef class', () => {
    const dir = makeNest();
    convertNest(dir, { isWrite: true });
    const service = read(dir, 'src/rentals/rentals.service.ts');
    assert.ok(service.includes('throw new NotFoundError(`No rental ${id}`);'));
    assert.ok(service.includes("throw new ConflictError('The bike is out');"));
    assert.ok(
      service.includes("throw new ConflictError('Too long', { cause: new Error('limit') });"),
    );
    assert.ok(
      service.includes(
        `// ${CONVERT_TODO}: ConflictException: its options (cause, description, errorCode) become params of the error`,
      ),
    );
    assert.ok(
      service.includes(
        "import { ConflictError, Inject, Injectable, lazyRef, NotFoundError, OnBootstrap, OnShutdown } from '@leyyo/core';",
      ),
    );
    assert.ok(!service.includes('@nestjs/common'));
    const error = read(dir, 'src/rentals/bike-taken.exception.ts');
    assert.equal(
      error,
      "import { ConflictError, ErrorDef } from '@leyyo/core';\n\n@ErrorDef({ fqn: 'velo.rentals.BikeTakenException' })\nexport class BikeTakenException extends ConflictError {\n  constructor() {\n    super('The bike is rented by someone else');\n  }\n}\n",
    );
  });

  test('[18.1.6] modules become imports for their side effects; the entry point starts the lifecycle', () => {
    const dir = makeNest();
    const report = convertNest(dir, { isWrite: true });
    assert.equal(
      read(dir, 'src/rentals/rentals.module.ts'),
      `import './rentals.controller.ts';\nimport './rentals.service.ts';\nimport './branch-clock.ts';\n\n// ${CONVERT_TODO}: provider { provide: 'MAX_RENTAL_DAYS', useValue: 14 }: container.provide(...) of @leyyo/core at the start of the application\n`,
    );
    const app = read(dir, 'src/app.module.ts');
    assert.ok(app.startsWith("import './rentals/rentals.module.ts';"));
    assert.ok(app.includes(`// ${CONVERT_TODO}: imports ConfigModule.forRoot(): a dynamic module`));
    const main = read(dir, 'src/main.ts');
    assert.ok(
      main.includes(
        "import './app.module.ts';\nimport { lifecycle } from '@leyyo/core';\nimport { NodeHttpProvider } from '@leyyo/server-node';",
      ),
    );
    assert.ok(main.includes(`// ${CONVERT_TODO}: app.enableCors();: by hand`));
    assert.ok(
      main.includes(
        "NodeHttpProvider.create().http({ port: 7380, contextPath: 'api' }).attach();\nawait lifecycle.start();",
      ),
    );
    assert.ok(!main.includes('NestFactory'));
    assert.equal(
      read(dir, 'tsconfig.json'),
      '{\n  "compilerOptions": {\n    "module": "commonjs",\n    "target": "ES2021"\n  }\n}\n',
    );
    assert.ok(report.written.includes(path.join(dir, 'tsconfig.json')));
  });

  test('[18.1.7] what has no counterpart is marked and listed: guards, Jest tests', () => {
    const dir = makeNest();
    const report = convertNest(dir, { isWrite: true });
    const guard = read(dir, 'src/branch.guard.ts');
    assert.ok(
      guard.startsWith(
        "import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';",
      ),
    );
    assert.ok(
      guard.includes(`// ${CONVERT_TODO}: BranchGuard: a guard becomes a check: defineCheck`),
    );
    const spec = report.todos.find((t) => t.file === 'src/rentals/rentals.service.spec.ts');
    assert.equal(spec?.line, 1);
    assert.match(spec.what, /Vitest with the test kit of @leyyo\/test/);
    assert.equal(read(dir, 'src/rentals/rentals.service.spec.ts'), SPEC);
    // Every mark in the code is in the report, and the other way round.
    let marks = 0;
    for (const file of report.changed) {
      marks += read(dir, file).split(`// ${CONVERT_TODO}:`).length - 1;
    }
    const listed = report.todos.filter(
      (t) => !t.file.endsWith('.spec.ts') && t.file !== 'package.json',
    );
    assert.equal(marks, listed.length);
    // A second run finds nothing of NestJS left to convert in what it converted.
    const again = convertNest(dir, { isWrite: true });
    assert.ok(!again.changed.includes('src/rentals/rental.dto.ts'));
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
});

describe('[18.2] leyyo convert', () => {
  test('[18.2.1] convert nest --dry-run prints the report with the prefix of --fqn', async () => {
    const dir = makeNest();
    const spy = vi.spyOn(process.stdout, 'write');
    await cli.one(['convert', 'nest', '--dry-run', '--fqn', 'velo.rental'], dir);
    const text = spy.mock.calls.map((c) => String(c[0])).join('');
    spy.mockRestore();
    assert.ok(text.includes('leyyo convert nest (dry run, no file touched)'));
    assert.ok(text.includes('FQN prefix: velo.rental'));
    assert.ok(read(dir, 'src/main.ts').includes('NestFactory'));
    const error = await testTool.rejectionOf(cli.one(['convert', 'spring'], dir));
    testMatch.like(error, { code: 'leyyo.cli.convert.unknown' });
  });
});
