import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { testKit } from '@leyyo/test';
import { listOf, readManifest } from '@leyyo/cli-manifest';

const FILES: Readonly<Record<string, string>> = {
  'package.json': JSON.stringify({ name: '@acme/sales' }),
  'src/voucher.api.ts': `
import { Get, HttpApi, Post } from '@leyyo/common-http';
@HttpApi('/vouchers')
export class VoucherApi {
  @Get() list(): Promise<unknown> { return x(); }
  @Post('/:id/confirm') confirm(): Promise<unknown> { return x(); }
}
`,
  'src/voucher.controller.ts': `
import { Controller } from '@leyyo/server';
import { DenyRole, Gate, HasPermission as Needs, RequireScope, Resource } from '@leyyo/security';
import { VoucherApi } from './voucher.api.ts';
import { grants } from '@acme/grants';
const ACTIONS = { confirm: 'confirm' } as const;
@Controller()
@Resource('voucher')
@Needs('read')
export class VoucherController extends VoucherApi {
  @RequireScope('vouchers') override list(): Promise<unknown> { return x(); }
  @Needs(ACTIONS.confirm, 'this:approve', grants.high) @DenyRole('trainee') @Gate('work-hours')
  override confirm(): Promise<unknown> { return x(); }
}
`,
  'src/employee.dto.ts': `
import { Dto, Field } from '@leyyo/core';
import { CanView } from '@leyyo/security';
import { HasRole } from './own.ts';
@Dto()
export class EmployeeDto {
  @Field('number') @CanView({ permission: ['salary.read'], group: ['hr'] }) salary?: number;
  @Field('number') @HasRole('mine') age?: number;
}
`,
};

describe('the checks of the caller', () => {
  test('[cli-t1194] the manifest has the checks of a class, its methods and its fields; a decorator of another package is none', () => {
    const manifest = readManifest(testKit.tempFolder(FILES).path);
    const of = (name: string) => manifest.entries.find((e) => e.name === name)?.checks;
    testMatch.same(of('VoucherController'), [
      { kind: 'permission', name: 'read', rule: 'HasPermission', resource: 'voucher' },
      { kind: 'scope', name: 'vouchers', rule: 'RequireScope', member: 'list' },
      {
        kind: 'permission',
        name: 'confirm',
        rule: 'HasPermission',
        member: 'confirm',
        resource: 'voucher',
      },
      { kind: 'permission', name: 'this:approve', rule: 'HasPermission', member: 'confirm' },
      {
        kind: 'permission',
        name: '',
        unread: 'grants.high',
        rule: 'HasPermission',
        member: 'confirm',
        resource: 'voucher',
      },
      { kind: 'role', name: 'trainee', rule: 'DenyRole', member: 'confirm' },
      { kind: 'gate', name: 'work-hours', rule: 'Gate', member: 'confirm' },
    ]);
    testMatch.same(of('EmployeeDto'), [
      { kind: 'permission', name: 'salary.read', rule: 'CanView', member: 'salary' },
      { kind: 'group', name: 'hr', rule: 'CanView', member: 'salary' },
    ]);
    assert.equal(of('VoucherApi'), undefined);
  });

  test('[cli-t1195] list permission names each check with where it stands and the route of its contract', () => {
    const manifest = readManifest(testKit.tempFolder(FILES).path);
    const listing = listOf('permission', [manifest]);
    testMatch.same(
      listing?.rows.map((r) => r.slice(1, 7)),
      [
        [
          'gate',
          'work-hours',
          '',
          '@Gate',
          'VoucherController.confirm',
          'POST /vouchers/:id/confirm',
        ],
        ['group', 'hr', '', '@CanView', 'EmployeeDto.salary', ''],
        [
          'permission',
          '(unknown) grants.high',
          'voucher',
          '@HasPermission',
          'VoucherController.confirm',
          'POST /vouchers/:id/confirm',
        ],
        [
          'permission',
          'confirm',
          'voucher',
          '@HasPermission',
          'VoucherController.confirm',
          'POST /vouchers/:id/confirm',
        ],
        ['permission', 'read', 'voucher', '@HasPermission', 'VoucherController', ''],
        ['permission', 'salary.read', '', '@CanView', 'EmployeeDto.salary', ''],
        [
          'permission',
          'this:approve',
          '',
          '@HasPermission',
          'VoucherController.confirm',
          'POST /vouchers/:id/confirm',
        ],
        [
          'role',
          'trainee',
          '',
          '@DenyRole',
          'VoucherController.confirm',
          'POST /vouchers/:id/confirm',
        ],
        ['scope', 'vouchers', '', '@RequireScope', 'VoucherController.list', 'GET /vouchers'],
      ],
    );
  });
});
