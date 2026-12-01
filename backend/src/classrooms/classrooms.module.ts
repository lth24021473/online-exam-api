import { Module, forwardRef } from '@nestjs/common';
import { AuthSecurityModule } from '../auth/auth-security.module';
import { PrismaModule } from '../database/prisma.module';
import { ExamsModule } from '../exams/exams.module';
import { ClassroomsController } from './classrooms.controller';
import { ClassroomsService } from './classrooms.service';

@Module({
  imports: [PrismaModule, AuthSecurityModule, forwardRef(() => ExamsModule)],
  controllers: [ClassroomsController],
  providers: [ClassroomsService],
  exports: [ClassroomsService],
})
export class ClassroomsModule {}
