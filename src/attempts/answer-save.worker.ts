import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { QUEUE_ANSWER_SAVE } from '../queue/queue.constants';
import {
  AnswerSaveJobData,
  AnswerSaveResult,
  AttemptAnswerBuffer,
  deserializeBufferedAnswer,
  serializeBufferedAnswer,
} from './attempt-answer-buffer.service';

export type { AnswerSaveJobData, AnswerSaveResult };
export { deserializeBufferedAnswer, serializeBufferedAnswer };

@Processor(QUEUE_ANSWER_SAVE)
export class AnswerSaveWorker extends WorkerHost {
  constructor(private readonly answerBuffer: AttemptAnswerBuffer) {
    super();
  }

  async process(job: Job<AnswerSaveJobData>): Promise<AnswerSaveResult> {
    return this.answerBuffer.processQueuedSave(job.data, job.id);
  }
}
