import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  WRITE_CONFLICT_MAX_ATTEMPTS,
  WRITE_CONFLICT_MAX_DELAY_MS,
  retryWithWriteConflict,
  writeConflictDelayMs,
} from './mongo-conflict-retry';

const writeConflict = () =>
  new Prisma.PrismaClientKnownRequestError('Write conflict', {
    code: 'P2034',
    clientVersion: 'test',
  });

describe('writeConflictDelayMs (Full Jitter)', () => {
  it('returns rand(0, min(500, base * 2^attempt))', () => {
    expect(writeConflictDelayMs(0, 20, () => 0)).toBe(0);
    expect(writeConflictDelayMs(0, 20, () => 0.999999)).toBe(20);
    expect(writeConflictDelayMs(1, 20, () => 0.999999)).toBe(40);
    expect(writeConflictDelayMs(2, 20, () => 0.999999)).toBe(80);
    expect(writeConflictDelayMs(3, 20, () => 0.999999)).toBe(160);
    expect(writeConflictDelayMs(4, 20, () => 0.999999)).toBe(320);
    expect(writeConflictDelayMs(5, 20, () => 0.999999)).toBe(500);
    expect(writeConflictDelayMs(10, 100, () => 0.999999)).toBe(
      WRITE_CONFLICT_MAX_DELAY_MS,
    );
  });
});

describe('retryWithWriteConflict', () => {
  beforeEach(() => {
    jest.spyOn(Math, 'random').mockReturnValue(0);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('makes five attempts by default and succeeds on the last one', async () => {
    const operation = jest
      .fn()
      .mockRejectedValueOnce(writeConflict())
      .mockRejectedValueOnce(writeConflict())
      .mockRejectedValueOnce(writeConflict())
      .mockRejectedValueOnce(writeConflict())
      .mockResolvedValue('ok');

    await expect(retryWithWriteConflict(operation, 'Attempt')).resolves.toBe(
      'ok',
    );
    expect(operation).toHaveBeenCalledTimes(WRITE_CONFLICT_MAX_ATTEMPTS);
  });

  it('throws a 409 ConflictException once all five attempts conflict', async () => {
    const operation = jest.fn().mockRejectedValue(writeConflict());

    await expect(retryWithWriteConflict(operation, 'Attempt')).rejects.toMatchObject(
      {
        constructor: ConflictException,
        status: 409,
        message: 'Attempt changed concurrently. Please retry the operation',
      },
    );
    expect(operation).toHaveBeenCalledTimes(WRITE_CONFLICT_MAX_ATTEMPTS);
  });

  it('does not retry non-P2034 failures', async () => {
    const failure = new Prisma.PrismaClientKnownRequestError('Duplicate', {
      code: 'P2002',
      clientVersion: 'test',
    });
    const operation = jest.fn().mockRejectedValue(failure);

    await expect(retryWithWriteConflict(operation, 'Attempt')).rejects.toBe(
      failure,
    );
    expect(operation).toHaveBeenCalledTimes(1);
  });
});
