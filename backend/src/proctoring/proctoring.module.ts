import { Module, forwardRef } from '@nestjs/common';
import { AttemptsModule } from '../attempts/attempts.module';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../database/prisma.module';
import { ExamProctorGateway } from './exam-proctor.gateway';
import { ExamProctorService } from './exam-proctor.service';
import { ProctoringController } from './proctoring.controller';

@Module({
  imports: [PrismaModule, AuthModule, forwardRef(() => AttemptsModule)],
  controllers: [ProctoringController],
  providers: [ExamProctorService, ExamProctorGateway],
  exports: [ExamProctorService, ExamProctorGateway],
})
export class ProctoringModule { }
