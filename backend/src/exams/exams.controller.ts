import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { AuthenticatedRequest } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { ExamsService } from './exams.service';
import { ExamImportExportService } from './exam-import-export.service';
import { CreateExamDto } from './dto/create-exam.dto';
import { UpdateExamDto } from './dto/update-exam.dto';
import { ReopenExamDto } from './dto/reopen-exam.dto';
import { ExamResultsQueryDto } from './dto/exam-results-query.dto';
import { ListAssignmentsQueryDto } from './dto/list-assignments-query.dto';
import { ParseObjectIdPipe } from '../attempts/parse-object-id.pipe';

@ApiTags('Exams')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('exams')
export class ExamsController {
  constructor(
    private readonly examsService: ExamsService,
    @Optional()
    private readonly importExportService?: ExamImportExportService,
  ) {}

  @Post()
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: '[EXAM_MANAGER] Create a new exam (DRAFT)' })
  @ApiCreatedResponse({ description: 'Exam created in DRAFT status' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid token' })
  @ApiForbiddenResponse({ description: 'Insufficient role' })
  create(@Req() req: AuthenticatedRequest, @Body() dto: CreateExamDto) {
    return this.examsService.create(req.user.id, dto, req.user.role as Role);
  }

  @Get()
  @Roles(Role.EXAM_MANAGER, Role.STUDENT, Role.ADMIN)
  @ApiOperation({
    summary: 'List exams — admin: all; manager: own; student: published',
  })
  @ApiOkResponse({ description: 'List of exams' })
  findAll(@Req() req: AuthenticatedRequest) {
    return this.examsService.findAll(req.user.id, req.user.role as Role);
  }

  @Get('assignments')
  @Roles(Role.STUDENT, Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({
    summary:
      'Danh sách nhiệm vụ / đề thi được giao từ các lớp học đã duyệt của người dùng',
  })
  @ApiOkResponse({
    description:
      'Tổng hợp trạng thái (TODO, IN_PROGRESS, COMPLETED, OVERDUE, UPCOMING) và danh sách đề thi lớp học',
  })
  listAssignments(
    @Req() req: AuthenticatedRequest,
    @Query() query?: ListAssignmentsQueryDto,
  ) {
    return this.examsService.listStudentAssignments(req.user.id, query);
  }

  @Get('import-template')
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({
    summary: '[EXAM_MANAGER/ADMIN] Tải file Excel mẫu để nhập nhanh câu hỏi',
  })
  @ApiOkResponse({ description: 'File Excel mẫu (.xlsx)' })
  async downloadImportTemplate(@Res() res: Response) {
    const { buffer, fileName } =
      await this.importExportService!.generateQuestionTemplateExcel();
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  }

  @Get(':id/results/export')
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({
    summary: '[EXAM_MANAGER/ADMIN] Xuất bảng điểm và thống kê đề thi ra file Excel (.xlsx)',
  })
  @ApiOkResponse({ description: 'File Excel bảng điểm (.xlsx)' })
  @ApiForbiddenResponse({
    description: 'Not the exam owner or insufficient role',
  })
  @ApiNotFoundResponse({ description: 'Exam not found' })
  async exportResultsExcel(
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ) {
    const { buffer, fileName } =
      await this.importExportService!.exportResultsExcel(
        id,
        req.user.id,
        req.user.role as Role,
      );
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  }

  @Get(':id/results')
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({
    summary:
      '[EXAM_MANAGER/ADMIN] Paginated exam attempts and overall score statistics',
  })
  @ApiOkResponse({
    description:
      'Safe student identities, backend grades, pagination and exam-wide statistics',
  })
  @ApiForbiddenResponse({
    description: 'Not the exam owner or insufficient role',
  })
  @ApiNotFoundResponse({ description: 'Exam not found' })
  results(
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req: AuthenticatedRequest,
    @Query() query: ExamResultsQueryDto,
  ) {
    return this.examsService.results(id, req.user.id, req.user.role, query);
  }

  @Get(':id')
  @Roles(Role.EXAM_MANAGER, Role.STUDENT, Role.ADMIN)
  @ApiOperation({
    summary:
      'Get exam detail — admin: any; manager: own; student: published only',
  })
  @ApiOkResponse({ description: 'Exam detail with questions' })
  @ApiNotFoundResponse({ description: 'Exam not found' })
  @ApiForbiddenResponse({
    description: 'Not published (student) or not owner (manager)',
  })
  findOne(
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.examsService.findOne(id, req.user.id, req.user.role as Role);
  }

  @Patch(':id')
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({ summary: '[EXAM_MANAGER/ADMIN] Update exam metadata' })
  @ApiOkResponse({ description: 'Exam updated' })
  @ApiNotFoundResponse({ description: 'Exam not found' })
  @ApiForbiddenResponse({ description: 'Not the owner or insufficient role' })
  update(
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req: AuthenticatedRequest,
    @Body() dto: UpdateExamDto,
  ) {
    return this.examsService.update(
      id,
      req.user.id,
      dto,
      req.user.role as Role,
    );
  }

  @Delete(':id')
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: '[EXAM_MANAGER/ADMIN] Permanently delete an exam' })
  @ApiNoContentResponse({
    description: 'Exam, questions, options, attempts and answers deleted',
  })
  @ApiNotFoundResponse({ description: 'Exam not found' })
  @ApiForbiddenResponse({ description: 'Not the owner or insufficient role' })
  async remove(
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    await this.examsService.remove(id, req.user.id, req.user.role as Role);
  }

  @Put(':id/publish')
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({ summary: '[EXAM_MANAGER/ADMIN] Publish a DRAFT exam' })
  @ApiOkResponse({ description: 'Exam is now PUBLISHED' })
  @ApiNotFoundResponse({ description: 'Exam not found' })
  @ApiForbiddenResponse({
    description: 'Not the owner, not DRAFT, or no questions',
  })
  publish(
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.examsService.publish(id, req.user.id, req.user.role as Role);
  }

  @Put(':id/close')
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({ summary: '[EXAM_MANAGER/ADMIN] Close a PUBLISHED exam' })
  @ApiOkResponse({ description: 'Exam is now CLOSED' })
  @ApiNotFoundResponse({ description: 'Exam not found' })
  @ApiForbiddenResponse({ description: 'Not the owner or not PUBLISHED' })
  close(
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.examsService.close(id, req.user.id, req.user.role as Role);
  }

  @Put(':id/reopen')
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({ summary: '[EXAM_MANAGER/ADMIN] Reopen a CLOSED exam' })
  @ApiOkResponse({ description: 'Exam is now PUBLISHED again' })
  @ApiNotFoundResponse({ description: 'Exam not found' })
  @ApiForbiddenResponse({ description: 'Not the owner or not CLOSED' })
  reopen(
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req: AuthenticatedRequest,
    @Body() dto?: ReopenExamDto,
  ) {
    return this.examsService.reopen(id, req.user.id, req.user.role as Role, dto);
  }

  @Post(':id/reopen')
  @Roles(Role.EXAM_MANAGER, Role.ADMIN)
  @ApiOperation({ summary: '[EXAM_MANAGER/ADMIN] Reopen a CLOSED exam (POST alias)' })
  @ApiOkResponse({ description: 'Exam is now PUBLISHED again' })
  @ApiNotFoundResponse({ description: 'Exam not found' })
  @ApiForbiddenResponse({ description: 'Not the owner or not CLOSED' })
  reopenPost(
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req: AuthenticatedRequest,
    @Body() dto?: ReopenExamDto,
  ) {
    return this.examsService.reopen(id, req.user.id, req.user.role as Role, dto);
  }
}
