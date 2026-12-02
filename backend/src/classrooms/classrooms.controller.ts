import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ClassroomMemberStatus, Role } from '@prisma/client';
import { ParseObjectIdPipe } from '../attempts/parse-object-id.pipe';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { AuthenticatedRequest } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { ExamsService } from '../exams/exams.service';
import { ClassroomsService } from './classrooms.service';
import { CreateClassroomDto } from './dto/create-classroom.dto';
import { JoinClassroomDto } from './dto/join-classroom.dto';
import { ListMembersQueryDto } from './dto/list-members-query.dto';
import { UpdateClassroomDto } from './dto/update-classroom.dto';

@ApiTags('Classrooms')
@ApiBearerAuth()
// Gatekeeper tier: classroom operations are limited to 10 per minute per IP.
@Throttle({ default: { limit: 10, ttl: 60_000 } })
@ApiUnauthorizedResponse({ description: 'Thiếu hoặc sai token xác thực' })
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('classrooms')
export class ClassroomsController {
  constructor(
    private readonly classroomsService: ClassroomsService,
    private readonly examsService: ExamsService,
  ) {}

  @Post()
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: '[EXAM_MANAGER/ADMIN] Tạo lớp học mới' })
  @ApiCreatedResponse({ description: 'Lớp học đã được tạo thành công' })
  @ApiForbiddenResponse({ description: 'Không đủ quyền hạn' })
  create(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateClassroomDto,
  ) {
    return this.classroomsService.create(req.user.id, dto);
  }

  @Get('managed')
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({
    summary: '[EXAM_MANAGER/ADMIN] Danh sách lớp học do giáo viên quản lý',
  })
  @ApiOkResponse({ description: 'Danh sách các lớp học quản lý' })
  @ApiForbiddenResponse({ description: 'Không đủ quyền hạn' })
  findManaged(@Req() req: AuthenticatedRequest) {
    return this.classroomsService.findManaged(req.user.id);
  }

  @Get('joined')
  @Roles(Role.STUDENT, Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({ summary: 'Danh sách lớp học đã tham gia hoặc đang chờ duyệt' })
  @ApiOkResponse({ description: 'Danh sách các lớp học người dùng đã tham gia' })
  findJoined(@Req() req: AuthenticatedRequest) {
    return this.classroomsService.findJoined(req.user.id);
  }

  @Post('join')
  @Roles(Role.STUDENT, Role.EXAM_MANAGER, Role.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Tham gia lớp học bằng mã code 6 ký tự và mật khẩu' })
  @ApiOkResponse({
    description:
      'Tham gia lớp học thành công hoặc đã gửi yêu cầu chờ giáo viên duyệt',
  })
  @ApiNotFoundResponse({ description: 'Mã lớp không tồn tại' })
  @ApiBadRequestResponse({ description: 'Mật khẩu lớp không chính xác' })
  @ApiConflictResponse({
    description: 'Đã tham gia lớp học hoặc đang chờ duyệt từ trước',
  })
  join(@Req() req: AuthenticatedRequest, @Body() dto: JoinClassroomDto) {
    return this.classroomsService.join(req.user.id, dto);
  }

  @Get(':id')
  @Roles(Role.STUDENT, Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({ summary: 'Xem chi tiết lớp học' })
  @ApiOkResponse({ description: 'Thông tin chi tiết lớp học' })
  @ApiNotFoundResponse({ description: 'Lớp học không tồn tại' })
  @ApiForbiddenResponse({
    description: 'Chỉ giáo viên quản lý hoặc thành viên đã duyệt mới có quyền xem',
  })
  findOne(
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.classroomsService.assertAccess(
      id,
      req.user.id,
      req.user.role as Role,
    );
  }

  @Patch(':id')
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({
    summary:
      '[EXAM_MANAGER/ADMIN] Cập nhật thông tin, mật khẩu hoặc chế độ duyệt thành viên của lớp học',
  })
  @ApiOkResponse({ description: 'Cập nhật lớp học thành công' })
  @ApiBadRequestResponse({ description: 'Không có thông tin nào cần cập nhật' })
  @ApiNotFoundResponse({ description: 'Lớp học không tồn tại' })
  @ApiForbiddenResponse({ description: 'Bạn không quản lý lớp học này' })
  updateClassroom(
    @Param('id', ParseObjectIdPipe) id: string,
    @Body() dto: UpdateClassroomDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.classroomsService.updateClassroom(
      id,
      dto,
      req.user.id,
      req.user.role as Role,
    );
  }

  @Post(':id/regenerate-code')
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: '[EXAM_MANAGER/ADMIN] Tạo lại mã lớp 6 ký tự mới',
  })
  @ApiOkResponse({ description: 'Đã tạo mã lớp mới thành công' })
  @ApiNotFoundResponse({ description: 'Lớp học không tồn tại' })
  @ApiForbiddenResponse({ description: 'Bạn không quản lý lớp học này' })
  regenerateCode(
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.classroomsService.regenerateCode(
      id,
      req.user.id,
      req.user.role as Role,
    );
  }

  @Get(':id/members')
  @Roles(Role.STUDENT, Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({ summary: 'Danh sách thành viên của lớp học' })
  @ApiOkResponse({ description: 'Danh sách thành viên lớp học' })
  @ApiNotFoundResponse({ description: 'Lớp học không tồn tại' })
  @ApiForbiddenResponse({ description: 'Không có quyền truy cập' })
  async findMembers(
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req: AuthenticatedRequest,
    @Query() query?: ListMembersQueryDto,
  ) {
    const classroom = await this.classroomsService.assertAccess(
      id,
      req.user.id,
      req.user.role as Role,
    );
    const canManage =
      req.user.role === Role.ADMIN || classroom.managerId === req.user.id;
    const statusFilter = canManage
      ? query?.status
      : ClassroomMemberStatus.APPROVED;
    return this.classroomsService.findMembers(id, statusFilter);
  }

  @Patch(':id/members/:userId/approve')
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({
    summary: '[EXAM_MANAGER/ADMIN] Duyệt yêu cầu tham gia lớp học của học sinh',
  })
  @ApiOkResponse({ description: 'Đã duyệt thành viên vào lớp' })
  @ApiNotFoundResponse({
    description: 'Lớp học hoặc yêu cầu tham gia không tồn tại',
  })
  @ApiForbiddenResponse({ description: 'Bạn không quản lý lớp học này' })
  approveMember(
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('userId', ParseObjectIdPipe) memberUserId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.classroomsService.approveMember(
      id,
      memberUserId,
      req.user.id,
      req.user.role as Role,
    );
  }

  @Patch(':id/members/:userId/reject')
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({
    summary:
      '[EXAM_MANAGER/ADMIN] Từ chối yêu cầu tham gia lớp học của học sinh',
  })
  @ApiOkResponse({ description: 'Đã từ chối yêu cầu tham gia lớp' })
  @ApiNotFoundResponse({
    description: 'Lớp học hoặc yêu cầu tham gia không tồn tại',
  })
  @ApiConflictResponse({ description: 'Thành viên đã được duyệt trước đó' })
  @ApiForbiddenResponse({ description: 'Bạn không quản lý lớp học này' })
  rejectMember(
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('userId', ParseObjectIdPipe) memberUserId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.classroomsService.rejectMember(
      id,
      memberUserId,
      req.user.id,
      req.user.role as Role,
    );
  }

  @Delete(':id/leave')
  @Roles(Role.STUDENT, Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({
    summary: 'Rời khỏi lớp học hoặc hủy yêu cầu tham gia đang chờ duyệt',
  })
  @ApiOkResponse({ description: 'Đã rời khỏi lớp học' })
  @ApiNotFoundResponse({
    description: 'Lớp học không tồn tại hoặc bạn chưa tham gia lớp này',
  })
  leaveClassroom(
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.classroomsService.leaveClassroom(id, req.user.id);
  }

  @Delete(':id/members/:userId')
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({
    summary: '[EXAM_MANAGER/ADMIN] Xóa học sinh ra khỏi lớp học',
  })
  @ApiOkResponse({ description: 'Đã xóa học sinh khỏi lớp học' })
  @ApiNotFoundResponse({ description: 'Lớp học không tồn tại' })
  @ApiForbiddenResponse({ description: 'Bạn không quản lý lớp học này' })
  removeMember(
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('userId', ParseObjectIdPipe) memberUserId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.classroomsService.removeMember(
      id,
      memberUserId,
      req.user.id,
      req.user.role as Role,
    );
  }

  @Delete(':id')
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({ summary: '[EXAM_MANAGER/ADMIN] Xóa lớp học' })
  @ApiOkResponse({ description: 'Xóa lớp học thành công' })
  @ApiNotFoundResponse({ description: 'Lớp học không tồn tại' })
  @ApiForbiddenResponse({ description: 'Bạn không quản lý lớp học này' })
  @ApiConflictResponse({
    description: 'Không thể xóa lớp đã có đề thi hoặc bài làm',
  })
  deleteClassroom(
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.classroomsService.deleteClassroom(
      id,
      req.user.id,
      req.user.role as Role,
    );
  }

  @Get(':id/exams')
  @Roles(Role.STUDENT, Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({ summary: 'Danh sách đề thi của lớp học' })
  @ApiOkResponse({ description: 'Danh sách đề thi của lớp học' })
  @ApiNotFoundResponse({ description: 'Lớp học không tồn tại' })
  @ApiForbiddenResponse({ description: 'Không có quyền truy cập' })
  async findExams(
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    await this.classroomsService.assertAccess(
      id,
      req.user.id,
      req.user.role as Role,
    );
    return this.examsService.findByClassroom(
      id,
      req.user.role as Role,
      req.user.id,
    );
  }

  @Patch(':id/exams/:examId/assign')
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({
    summary: '[EXAM_MANAGER/ADMIN] Giao một đề thi có sẵn vào lớp học',
  })
  @ApiOkResponse({ description: 'Đã giao đề thi vào lớp học' })
  @ApiNotFoundResponse({ description: 'Lớp học hoặc đề thi không tồn tại' })
  @ApiForbiddenResponse({
    description: 'Bạn không sở hữu đề thi hoặc không quản lý lớp học này',
  })
  assignExam(
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('examId', ParseObjectIdPipe) examId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.examsService.assignToClassroom(
      examId,
      id,
      req.user.id,
      req.user.role as Role,
    );
  }

  @Delete(':id/exams/:examId/assign')
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({
    summary: '[EXAM_MANAGER/ADMIN] Gỡ đề thi khỏi lớp học (chuyển về đề công khai)',
  })
  @ApiOkResponse({ description: 'Đã gỡ đề thi khỏi lớp học' })
  @ApiNotFoundResponse({ description: 'Lớp học hoặc đề thi không tồn tại' })
  @ApiForbiddenResponse({
    description: 'Bạn không sở hữu đề thi hoặc không quản lý lớp học này',
  })
  async unassignExam(
    @Param('id', ParseObjectIdPipe) id: string,
    @Param('examId', ParseObjectIdPipe) examId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    await this.classroomsService.assertAccess(
      id,
      req.user.id,
      req.user.role as Role,
    );
    return this.examsService.assignToClassroom(
      examId,
      null,
      req.user.id,
      req.user.role as Role,
    );
  }
}
