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
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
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
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import type { AuthenticatedRequest } from '../../auth/jwt-auth.guard';
import { RolesGuard } from '../../auth/roles.guard';
import { Roles } from '../../auth/roles.decorator';
import {
  ExamImportExportService,
  type UploadedImportFile,
} from '../exam-import-export.service';
import { QuestionsService } from './questions.service';
import { CreateQuestionDto } from './dto/create-question.dto';
import { UpdateQuestionDto } from './dto/update-question.dto';
import { ParseObjectIdPipe } from '../../attempts/parse-object-id.pipe';

@ApiTags('Questions')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.EXAM_MANAGER, Role.ADMIN)
@Controller('exams/:examId/questions')
export class QuestionsController {
  constructor(
    private readonly questionsService: QuestionsService,
    @Optional()
    private readonly importExportService?: ExamImportExportService,
  ) {}

  @Post('import')
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
      },
      required: ['file'],
    },
  })
  @ApiOperation({
    summary:
      '[EXAM_MANAGER/ADMIN] Nhập hàng loạt câu hỏi trắc nghiệm từ file Excel (.xlsx) hoặc Word (.docx)',
  })
  @ApiCreatedResponse({ description: 'Danh sách câu hỏi đã được nhập thành công' })
  @ApiForbiddenResponse({ description: 'Not the owner or exam is not DRAFT' })
  @ApiNotFoundResponse({ description: 'Exam not found' })
  importQuestions(
    @Param('examId', ParseObjectIdPipe) examId: string,
    @Req() req: AuthenticatedRequest,
    @UploadedFile() file: UploadedImportFile,
    @Query('replaceExisting') replaceExisting?: string,
  ) {
    return this.importExportService!.importQuestionsFromFile(
      examId,
      req.user.id,
      req.user.role as Role,
      file,
      {
        replaceExisting:
          replaceExisting === 'true' || replaceExisting === '1',
      },
    );
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: '[EXAM_MANAGER] Add a question to an exam' })
  @ApiCreatedResponse({ description: 'Question created' })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid token' })
  @ApiForbiddenResponse({ description: 'Not the owner or exam is closed' })
  @ApiNotFoundResponse({ description: 'Exam not found' })
  create(
    @Param('examId', ParseObjectIdPipe) examId: string,
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateQuestionDto,
  ) {
    return this.questionsService.create(
      examId,
      req.user.id,
      dto,
      req.user.role,
    );
  }

  @Get()
  @ApiOperation({ summary: '[EXAM_MANAGER] List all questions in an exam' })
  @ApiOkResponse({ description: 'Questions ordered by position' })
  @ApiNotFoundResponse({ description: 'Exam not found' })
  findAll(
    @Param('examId', ParseObjectIdPipe) examId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.questionsService.findAll(examId, req.user.id, req.user.role);
  }

  @Get(':id')
  @ApiOperation({ summary: '[EXAM_MANAGER] Get a single question' })
  @ApiOkResponse({ description: 'Question detail' })
  @ApiNotFoundResponse({ description: 'Exam or question not found' })
  findOne(
    @Param('examId', ParseObjectIdPipe) examId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.questionsService.findOne(
      examId,
      id,
      req.user.id,
      req.user.role,
    );
  }

  @Patch(':id')
  @ApiOperation({ summary: '[EXAM_MANAGER] Update a question' })
  @ApiOkResponse({ description: 'Question updated' })
  @ApiNotFoundResponse({ description: 'Exam or question not found' })
  @ApiForbiddenResponse({ description: 'Not the owner or exam is closed' })
  update(
    @Param('examId', ParseObjectIdPipe) examId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req: AuthenticatedRequest,
    @Body() dto: UpdateQuestionDto,
  ) {
    return this.questionsService.update(
      examId,
      id,
      req.user.id,
      dto,
      req.user.role,
    );
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: '[EXAM_MANAGER] Delete a question' })
  @ApiNoContentResponse({ description: 'Question deleted' })
  @ApiNotFoundResponse({ description: 'Exam or question not found' })
  @ApiForbiddenResponse({ description: 'Not the owner or exam is closed' })
  async remove(
    @Param('examId', ParseObjectIdPipe) examId: string,
    @Param('id', ParseObjectIdPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    await this.questionsService.remove(examId, id, req.user.id, req.user.role);
  }
}
