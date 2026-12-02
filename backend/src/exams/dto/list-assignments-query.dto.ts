import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsMongoId, IsOptional } from 'class-validator';

export const ASSIGNMENT_TASK_STATUSES = [
  'TODO',
  'IN_PROGRESS',
  'COMPLETED',
  'OVERDUE',
  'UPCOMING',
] as const;

export type AssignmentTaskStatus = (typeof ASSIGNMENT_TASK_STATUSES)[number];

export class ListAssignmentsQueryDto {
  @ApiPropertyOptional({
    example: '507f1f77bcf86cd799439011',
    description: 'Lọc nhiệm vụ theo ID lớp học',
  })
  @IsOptional()
  @IsMongoId()
  classroomId?: string;

  @ApiPropertyOptional({
    enum: ASSIGNMENT_TASK_STATUSES,
    description: 'Lọc nhiệm vụ theo trạng thái hoàn thành',
  })
  @IsOptional()
  @IsIn(ASSIGNMENT_TASK_STATUSES)
  taskStatus?: AssignmentTaskStatus;
}
