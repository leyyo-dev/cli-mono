import { describe, expect, it } from 'vitest';
import { create as scoped } from '@leyyo/create';
import { create } from 'create-leyyo';

describe('[1.1] npm create leyyo', () => {
  it('[1.1.1] runs create of @leyyo/create', () => {
    expect(create).toBe(scoped);
  });
});
