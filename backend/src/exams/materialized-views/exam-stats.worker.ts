import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { QUEUE_EXAM_STATS } from '../../queue/queue.constants';
import { ExamLeaderboardService } from './exam-leaderboard.service';

export interface ExamStatsJobData {
  examId: string;
}

@Processor(QUEUE_EXAM_STATS)
export class ExamStatsWorker extends WorkerHost {
  constructor(private readonly leaderboardService: ExamLeaderboardService) {
    super();
  }

  async process(job: Job<ExamStatsJobData>) {
    if (!job.data?.examId) {
      return null;
    }
    return this.leaderboardService.recalculateSummaryStats(job.data.examId);
  }
}
