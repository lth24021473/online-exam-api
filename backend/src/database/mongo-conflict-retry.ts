import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/** Maximum number of attempts for a transient MongoDB write conflict. */
export const WRITE_CONFLICT_MAX_ATTEMPTS = 5;
/** Upper bound of the exponential backoff window in milliseconds. */
export const WRITE_CONFLICT_MAX_DELAY_MS = 500;
const DEFAULT_BASE_DELAY_MS = 20;

/**
 * Full Jitter backoff: `rand(0, min(500, base * 2^attempt))`.
 *
 * Randomizing the whole window spreads retries from many concurrent writers
 * instead of making them collide again at the same instant.
 */
export function writeConflictDelayMs(
  attempt: number,
  baseDelayMs = DEFAULT_BASE_DELAY_MS,
  random: () => number = Math.random,
): number {
  const ceiling = Math.min(
    WRITE_CONFLICT_MAX_DELAY_MS,
    baseDelayMs * 2 ** attempt,
  );
  return Math.floor(random() * (ceiling + 1));
}

function isWriteConflict(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2034'
  );
}

export async function retryWithWriteConflict<T>(
  operation: () => Promise<T>,
  entityName = 'Entity',
  maxAttempts = WRITE_CONFLICT_MAX_ATTEMPTS,
  baseDelayMs = DEFAULT_BASE_DELAY_MS,
): Promise<T> {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (!isWriteConflict(error)) {
        throw error;
      }
      if (attempt === maxAttempts - 1) {
        break;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, writeConflictDelayMs(attempt, baseDelayMs)),
      );
    }
  }

  throw new ConflictException(
    `${entityName} changed concurrently. Please retry the operation`,
  );
}
