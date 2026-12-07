/**
 * MongoDB index maintenance that cannot be expressed in the Prisma schema.
 *
 * Prisma's MongoDB connector has no syntax for partial indexes, so the
 * "one IN_PROGRESS attempt per (user, exam)" rule is created once at startup
 * through `$runCommandRaw`. It is what replaces the previous coarse
 * read-then-write lock in AttemptsRepository.createOrResume.
 */

import type { Prisma } from '@prisma/client';

export const ATTEMPT_IN_PROGRESS_INDEX_NAME =
  'uniq_attempt_user_exam_in_progress';

export type RunCommandRawClient = {
  $runCommandRaw: (command: Prisma.InputJsonObject) => Promise<unknown>;
};

type MongoIndexInfo = {
  name?: string;
  key?: Record<string, number>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
};

export type AttemptIndexSetupResult =
  | 'created'
  | 'exists'
  | 'skipped-duplicates';

async function listIndexes(
  client: RunCommandRawClient,
  collection: string,
): Promise<MongoIndexInfo[]> {
  try {
    const result = (await client.$runCommandRaw({
      listIndexes: collection,
    })) as { cursor?: { firstBatch?: MongoIndexInfo[] } };
    return result?.cursor?.firstBatch ?? [];
  } catch (error) {
    const code = (error as { code?: number } | null)?.code;
    if (code === 26) {
      // Namespace does not exist yet: the create below will build it.
      return [];
    }
    throw error;
  }
}

/**
 * Creates a unique partial index on Attempt({ userId, examId }) limited to
 * documents whose status is IN_PROGRESS. MongoDB guarantees a single active
 * attempt per user and exam without serialising every start through a
 * transaction-wide write lock.
 */
export async function setupAttemptInProgressIndex(
  client: RunCommandRawClient,
  warn: (message: string) => void = console.warn,
): Promise<AttemptIndexSetupResult> {
  const indexes = await listIndexes(client, 'Attempt');
  if (indexes.some((index) => index.name === ATTEMPT_IN_PROGRESS_INDEX_NAME)) {
    return 'exists';
  }

  try {
    await client.$runCommandRaw({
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
    return 'created';
  } catch (error) {
    const code = (error as { code?: number } | null)?.code;
    if (code === 11000) {
      // Legacy data already contains duplicate IN_PROGRESS attempts for the
      // same user/exam. Keep the API bootable; the service-level pre-check
      // still resumes the newest attempt until the data is cleaned up.
      warn(
        'Partial unique index on Attempt IN_PROGRESS could not be created because duplicate attempts already exist. Resolve duplicates and restart to enable enforcement.',
      );
      return 'skipped-duplicates';
    }
    throw error;
  }
}

/**
 * Normalizes legacy public Exam documents where `classroomId` was omitted so
 * queries filtering `{ status: 'PUBLISHED', classroomId: null }` can use the
 * composite index without an `$exists: false` OR clause.
 */
export async function normalizePublicExamClassroomId(
  client: RunCommandRawClient,
): Promise<number> {
  try {
    const result = (await client.$runCommandRaw({
      update: 'Exam',
      updates: [
        {
          q: { classroomId: { $exists: false } },
          u: { $set: { classroomId: null } },
          multi: true,
        },
      ],
    })) as { nModified?: number } | null;
    return typeof result?.nModified === 'number' ? result.nModified : 0;
  } catch (error) {
    const code = (error as { code?: number } | null)?.code;
    if (code === 26) {
      return 0;
    }
    throw error;
  }
}
