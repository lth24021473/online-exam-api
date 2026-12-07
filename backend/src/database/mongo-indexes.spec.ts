import {
  ATTEMPT_IN_PROGRESS_INDEX_NAME,
  RunCommandRawClient,
  normalizePublicExamClassroomId,
  setupAttemptInProgressIndex,
} from './mongo-indexes';

const listResult = (indexes: unknown[]) => ({
  cursor: { firstBatch: indexes },
});

describe('setupAttemptInProgressIndex', () => {
  it('creates the partial unique index on { userId, examId } for IN_PROGRESS attempts', async () => {
    const client: RunCommandRawClient = {
      $runCommandRaw: jest
        .fn()
        .mockResolvedValueOnce(listResult([]))
        .mockResolvedValueOnce({ ok: 1 }),
    };

    await expect(setupAttemptInProgressIndex(client)).resolves.toBe('created');

    expect(client.$runCommandRaw).toHaveBeenLastCalledWith({
      createIndexes: 'Attempt',
      indexes: [
        {
          key: { userId: 1, examId: 1 },
          name: ATTEMPT_IN_PROGRESS_INDEX_NAME,
          unique: true,
          partialFilterExpression: { status: 'IN_PROGRESS' },
        },
      ],
    });
  });

  it('is idempotent when the index already exists', async () => {
    const client: RunCommandRawClient = {
      $runCommandRaw: jest.fn().mockResolvedValueOnce(
        listResult([
          {
            name: ATTEMPT_IN_PROGRESS_INDEX_NAME,
            key: { userId: 1, examId: 1 },
            unique: true,
          },
        ]),
      ),
    };

    await expect(setupAttemptInProgressIndex(client)).resolves.toBe('exists');
    expect(client.$runCommandRaw).toHaveBeenCalledTimes(1);
  });

  it('still attempts creation when the collection does not exist yet', async () => {
    const notFound = Object.assign(new Error('ns does not exist'), {
      code: 26,
    });
    const client: RunCommandRawClient = {
      $runCommandRaw: jest
        .fn()
        .mockRejectedValueOnce(notFound)
        .mockResolvedValueOnce({ ok: 1 }),
    };

    await expect(setupAttemptInProgressIndex(client)).resolves.toBe('created');
  });

  it('warns and skips enforcement when legacy duplicate attempts exist', async () => {
    const duplicateKey = Object.assign(
      new Error('E11000 duplicate key error collection: Attempt'),
      { code: 11000 },
    );
    const warn = jest.fn();
    const client: RunCommandRawClient = {
      $runCommandRaw: jest
        .fn()
        .mockResolvedValueOnce(listResult([]))
        .mockRejectedValueOnce(duplicateKey),
    };

    await expect(setupAttemptInProgressIndex(client, warn)).resolves.toBe(
      'skipped-duplicates',
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('duplicate attempts already exist'),
    );
  });

  it('propagates unexpected index errors', async () => {
    const failure = Object.assign(new Error('permission denied'), { code: 13 });
    const client: RunCommandRawClient = {
      $runCommandRaw: jest.fn().mockRejectedValue(failure),
    };

    await expect(setupAttemptInProgressIndex(client)).rejects.toBe(failure);
  });

  it('normalizes legacy public exams without classroomId to null', async () => {
    const client: RunCommandRawClient = {
      $runCommandRaw: jest.fn().mockResolvedValue({ ok: 1, nModified: 3 }),
    };

    await expect(normalizePublicExamClassroomId(client)).resolves.toBe(3);
    expect(client.$runCommandRaw).toHaveBeenCalledWith({
      update: 'Exam',
      updates: [
        {
          q: { classroomId: { $exists: false } },
          u: { $set: { classroomId: null } },
          multi: true,
        },
      ],
    });
  });
});
