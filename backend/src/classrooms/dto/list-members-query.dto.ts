import { ApiPropertyOptional } from '@nestjs/swagger';
import { ClassroomMemberStatus } from '@prisma/client';
import { IsEnum, IsOptional } from 'class-validator';

export class ListMembersQueryDto {
  @ApiPropertyOptional({
    enum: ClassroomMemberStatus,
    description: 'Lọc thành viên theo trạng thái duyệt (PENDING, APPROVED, REJECTED)',
  })
  @IsEnum(ClassroomMemberStatus)
  @IsOptional()
  status?: ClassroomMemberStatus;
}
