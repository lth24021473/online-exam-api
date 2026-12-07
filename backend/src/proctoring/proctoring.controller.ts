import { Controller, Get, Param, Req, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { ParseObjectIdPipe } from '../attempts/parse-object-id.pipe';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { AuthenticatedRequest } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { ExamProctorService } from './exam-proctor.service';

@ApiTags('Live Proctoring')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Thiếu hoặc sai token xác thực' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('exams')
export class ProctoringController {
  constructor(private readonly proctorService: ExamProctorService) {}

  @Get(':id/live')
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({
    summary:
      '[EXAM_MANAGER/ADMIN] Lấy snapshot trạng thái phòng thi trực tiếp theo thời gian thực',
  })
  @ApiOkResponse({
    description:
      'Danh sách thí sinh đang thi, trạng thái kết nối/heartbeat và nhật ký vi phạm gần nhất',
  })
  @ApiNotFoundResponse({ description: 'Đề thi không tồn tại' })
  @ApiForbiddenResponse({ description: 'Bạn không có quyền giám sát đề thi này' })
  getLiveSnapshot(
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.proctorService.getLiveSnapshot(
      id,
      req.user.id,
      req.user.role as Role,
    );
  }
}
