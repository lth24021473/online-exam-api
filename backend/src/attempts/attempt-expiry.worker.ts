import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { QUEUE_ATTEMPT_EXPIRY } from '../queue/queue.constants';
import {
  AttemptExpiryJobData,
  AttemptExpiryResult,
  AttemptExpiryService,
} from './attempt-expiry.service';

export type { AttemptExpiryJobData, AttemptExpiryResult };

@Processor(QUEUE_ATTEMPT_EXPIRY)
export class AttemptExpiryWorker extends WorkerHost {
  constructor(private readonly attemptExpiry: AttemptExpiryService) {
    super();
  }

  async process(job: Job<AttemptExpiryJobData>): Promise<AttemptExpiryResult> {
    return this.attemptExpiry.handleDelayedExpiry(job.data);
  }
}
