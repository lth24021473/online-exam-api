import { getQueueToken } from '@nestjs/bullmq';
import { ConflictException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Attempt, AttemptStatus, ExamStatus, Role } from '@prisma/client';
import { Job } from 'bullmq';
import {
  JOB_EXPIRE_ATTEMPT,
  QUEUE_ATTEMPT_EXPIRY,
} from '../queue/queue.constants';
import { RedisService } from '../redis/redis.service';
import {
  AttemptExpiryService,
  EXPIRY_SWEEP_BATCH_SIZE,
} from './attempt-expiry.service';
import { AttemptExpiryWorker } from './attempt-expiry.worker';
import { AttemptsRepository } from './attempts.repository';
import { AttemptsService } from './attempts.service';

describe('AttemptExpiryService & AttemptExpiryWorker', () => {
  let expiryService: AttemptExpiryService;
  let worker: AttemptExpiryWorker;
  let attemptsRepository: {
    findById: jest.Mock;
    findExpired: jest.Mock;
    findExamForStart: jest.Mock;
    findInProgress: jest.Mock;
    countSubmitted: jest.Mock;
    createOrResume: jest.Mock;
    listQuestions: jest.Mock;
    listAnswers: jest.Mock;
    cancelInProgress: jest.Mock;
  };
  let attemptsService: {
    finalizeExpiredAttempt: jest.Mock;
  };
  let mockQueue: {
    add: jest.Mock;
    getJob: jest.Mock;
  };
  let mockJobRemove: jest.Mock;

  const makeAttempt = (
    id: string,
    overrides: Partial<Attempt> = {},
  ): Attempt => ({
    id,
    userId: 'user-1',
    examId: 'exam-1',
    status: AttemptStatus.IN_PROGRESS,
    startedAt: new Date(Date.now() - 3600_000),
    deadlineAt: new Date(Date.now() - 60_000),
    submittedAt: null,
    cancelledAt: null,
    totalQuestions: 10,
    correctCount: null,
    incorrectCount: null,
    score: null,
    answerVersion: 0,
    violationCount: 0,
    terminatedReason: null,
    shuffledMapping: null,
    ...overrides,
  });

  beforeEach(async () => {
    mockJobRemove = jest.fn().mockResolvedValue(undefined);
    mockQueue = {
      add: jest.fn().mockResolvedValue({ id: 'job-1' }),
      getJob: jest.fn().mockResolvedValue({ remove: mockJobRemove }),
    };

    attemptsRepository = {
      findById: jest.fn(),
      findExpired: jest.fn().mockResolvedValue([]),
      findExamForStart: jest.fn(),
      findInProgress: jest.fn(),
      countSubmitted: jest.fn(),
      createOrResume: jest.fn(),
      listQuestions: jest.fn().mockResolvedValue([]),
      listAnswers: jest.fn().mockResolvedValue([]),
      cancelInProgress: jest.fn().mockResolvedValue(1),
    };

    attemptsService = {
      finalizeExpiredAttempt: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AttemptExpiryService,
        AttemptExpiryWorker,
        { provide: AttemptsRepository, useValue: attemptsRepository },
        { provide: AttemptsService, useValue: attemptsService },
        { provide: getQueueToken(QUEUE_ATTEMPT_EXPIRY), useValue: mockQueue },
      ],
    }).compile();

    expiryService = module.get(AttemptExpiryService);
    worker = module.get(AttemptExpiryWorker);
  });

  describe('scheduleExpiry & cancelExpiry', () => {
    it('schedules delayed job with expire-${attemptId} jobId and removes it on cancel', async () => {
      const deadlineAt = new Date(Date.now() + 30 * 60_000);
      await expiryService.scheduleExpiry('att-1', 'exam-1', deadlineAt);

      expect(mockQueue.add).toHaveBeenCalledWith(
        JOB_EXPIRE_ATTEMPT,
        { attemptId: 'att-1', examId: 'exam-1' },
        expect.objectContaining({
          jobId: 'expire-att-1',
          delay: expect.any(Number),
        }),
      );

      await expiryService.cancelExpiry('att-1');
      expect(mockQueue.getJob).toHaveBeenCalledWith('expire-att-1');
      expect(mockJobRemove).toHaveBeenCalledTimes(1);
    });

    it('skips queue calls when RedisService reports Redis is not configured', async () => {
      const disabledRedis = {
        isConfigured: jest.fn().mockReturnValue(false),
      } as unknown as RedisService;
      const guardedService = new AttemptExpiryService(
        attemptsRepository as unknown as AttemptsRepository,
        attemptsService as unknown as AttemptsService,
        mockQueue as unknown as never,
        disabledRedis,
      );

      await guardedService.scheduleExpiry(
        'att-2',
        'exam-1',
        new Date(Date.now() + 60_000),
      );
      await guardedService.cancelExpiry('att-2');

      expect(mockQueue.add).not.toHaveBeenCalled();
      expect(mockQueue.getJob).not.toHaveBeenCalled();
    });

    it('AttemptsService.start schedules expiry on new attempt and cancel removes delayed job', async () => {
      const service = new AttemptsService(
        attemptsRepository as unknown as AttemptsRepository,
        undefined,
        expiryService,
      );

      const deadlineAt = new Date(Date.now() + 30 * 60_000);
      attemptsRepository.findExamForStart.mockResolvedValue({
        id: 'exam-1',
        title: 'Math',
        instructions: null,
        durationMinutes: 30,
        status: ExamStatus.PUBLISHED,
        _count: { questions: 5 },
        maxAttempts: 1,
      });
      attemptsRepository.findInProgress.mockResolvedValue(null);
      attemptsRepository.countSubmitted.mockResolvedValue(0);
      attemptsRepository.createOrResume.mockResolvedValue({
        attempt: makeAttempt('att-new', { deadlineAt }),
        resumed: false,
      });

      await service.start('user-1', 'exam-1', Role.STUDENT);
      expect(mockQueue.add).toHaveBeenCalledWith(
        JOB_EXPIRE_ATTEMPT,
        { attemptId: 'att-new', examId: 'exam-1' },
        expect.objectContaining({ jobId: 'expire-att-new' }),
      );

      attemptsRepository.findById.mockResolvedValue(
        makeAttempt('att-new', { deadlineAt }),
      );
      await service.cancel('user-1', 'att-new');
      expect(mockQueue.getJob).toHaveBeenCalledWith('expire-att-new');
      expect(mockJobRemove).toHaveBeenCalled();
    });
  });

  describe('handleDelayedExpiry & AttemptExpiryWorker', () => {
    const job = (data: any) => ({ id: 'job-1', data }) as unknown as Job;

    it('handles missing attemptId, missing DB record, and already-resolved statuses', async () => {
      expect(await worker.process(job({}))).toEqual({
        attemptId: '',
        status: 'IGNORED_INVALID_DATA',
      });

      attemptsRepository.findById.mockResolvedValueOnce(null);
      expect(await worker.process(job({ attemptId: 'missing' }))).toEqual({
        attemptId: 'missing',
        status: 'NOT_FOUND',
      });

      attemptsRepository.findById.mockResolvedValueOnce(
        makeAttempt('att-sub', {
          status: AttemptStatus.SUBMITTED,
          score: 8,
          terminatedReason: 'NORMAL_SUBMIT',
        }),
      );
      expect(await worker.process(job({ attemptId: 'att-sub' }))).toEqual({
        attemptId: 'att-sub',
        status: AttemptStatus.SUBMITTED,
        score: 8,
        terminatedReason: 'NORMAL_SUBMIT',
      });
      expect(attemptsService.finalizeExpiredAttempt).not.toHaveBeenCalled();
    });

    it('finalizes IN_PROGRESS attempt and recovers gracefully on concurrent resolution race', async () => {
      const running = makeAttempt('att-1');
      const submitted = makeAttempt('att-1', {
        status: AttemptStatus.SUBMITTED,
        score: 9,
        terminatedReason: 'TIME_EXPIRED',
      });
      attemptsRepository.findById.mockResolvedValue(running);
      attemptsService.finalizeExpiredAttempt.mockResolvedValueOnce(submitted);

      expect(await worker.process(job({ attemptId: 'att-1' }))).toEqual({
        attemptId: 'att-1',
        status: AttemptStatus.SUBMITTED,
        score: 9,
        terminatedReason: 'TIME_EXPIRED',
      });

      attemptsService.finalizeExpiredAttempt.mockRejectedValueOnce(
        new ConflictException('Already finalized'),
      );
      attemptsRepository.findById
        .mockResolvedValueOnce(running)
        .mockResolvedValueOnce(submitted);

      expect(await worker.process(job({ attemptId: 'att-1' }))).toEqual({
        attemptId: 'att-1',
        status: AttemptStatus.SUBMITTED,
        score: 9,
        terminatedReason: 'TIME_EXPIRED',
      });
    });

    it('rethrows unexpected DB errors for BullMQ retry', async () => {
      const running = makeAttempt('att-err');
      attemptsRepository.findById.mockResolvedValue(running);
      attemptsService.finalizeExpiredAttempt.mockRejectedValueOnce(
        new Error('Database connection lost'),
      );

      await expect(
        worker.process(job({ attemptId: 'att-err' })),
      ).rejects.toThrow('Database connection lost');
    });
  });

  describe('rescueExpiredAttemptsWithReport (Cron sweep)', () => {
    it('rescues expired attempts in batches, cancels delayed jobs, and skips concurrent races', async () => {
      const a1 = makeAttempt('a1');
      const a2 = makeAttempt('a2');
      const a3 = makeAttempt('a3');
      attemptsRepository.findExpired.mockResolvedValue([a1, a2, a3]);
      attemptsService.finalizeExpiredAttempt
        .mockResolvedValueOnce(makeAttempt('a1', { status: AttemptStatus.SUBMITTED }))
        .mockRejectedValueOnce(new ConflictException('Already submitted'))
        .mockRejectedValueOnce(new Error('Write conflict'));
      attemptsRepository.findById.mockResolvedValueOnce(
        makeAttempt('a2', { status: AttemptStatus.SUBMITTED }),
      );

      const report = await expiryService.rescueExpiredAttemptsWithReport();

      expect(attemptsRepository.findExpired).toHaveBeenCalledWith(
        EXPIRY_SWEEP_BATCH_SIZE,
        [],
      );
      expect(report).toEqual({
        scannedCount: 3,
        rescuedCount: 1,
        failedCount: 1,
        failedIds: ['a3'],
      });
      expect(mockQueue.getJob).toHaveBeenCalledWith('expire-a1');
      expect(mockJobRemove).toHaveBeenCalledTimes(1);
    });

    it('prevents overlapping runs via re-entrancy guard', async () => {
      let release!: () => void;
      const blocker = new Promise<Attempt[]>((resolve) => {
        release = () => resolve([]);
      });
      attemptsRepository.findExpired.mockReturnValue(blocker);

      const first = expiryService.rescueExpiredAttemptsWithReport();
      expect(expiryService.running).toBe(true);
      const overlap = await expiryService.rescueExpiredAttemptsWithReport();
      expect(overlap).toEqual({
        scannedCount: 0,
        rescuedCount: 0,
        failedCount: 0,
        failedIds: [],
      });

      release();
      await first;
      expect(expiryService.running).toBe(false);
    });
  });
});
