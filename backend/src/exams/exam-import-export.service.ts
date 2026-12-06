import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { AttemptStatus, ExamStatus, QuestionType, Role } from '@prisma/client';
import ExcelJS from 'exceljs';
import mammoth from 'mammoth';
import { PrismaService } from '../database/prisma.service';
import { ExamCacheService } from './exam-cache.service';
import { lockExamStatus, retryExamWrite } from './exam-write-conflict';
import { resolveValidCorrectIndices } from './question-validity';
import {
  isSafeRichContent,
  normalizeRichContent,
  OPTION_CONTENT_MAX_LENGTH,
  QUESTION_CONTENT_MAX_LENGTH,
} from './questions/rich-content.util';

export interface UploadedImportFile {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
}

export interface ParsedImportQuestion {
  type: QuestionType;
  content: string;
  options: string[];
  correctIndices: number[];
}

export interface ParseQuestionsResult {
  questions: ParsedImportQuestion[];
  errors: Array<{ row: number; message: string }>;
}

const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024; // 5MB
const MAX_IMPORT_QUESTIONS = 200;

@Injectable()
export class ExamImportExportService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    private readonly examCache?: ExamCacheService,
  ) {}

  private assertOwner(
    exam: { managerId: string },
    userId: string,
    role: Role,
  ): void {
    if (role !== Role.ADMIN && exam.managerId !== userId) {
      throw new ForbiddenException('You do not own this exam');
    }
  }

  private sanitizeFileName(raw: string): string {
    const ascii = raw
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60);
    return ascii || 'exam';
  }

  private extractCellText(cell: ExcelJS.Cell): string {
    const val = cell.value;
    if (val === null || val === undefined) return '';
    if (typeof val === 'string') return val.trim();
    if (typeof val === 'number' || typeof val === 'boolean') {
      return String(val).trim();
    }
    if (val instanceof Date) return val.toISOString();
    if (typeof val === 'object') {
      if ('richText' in val && Array.isArray(val.richText)) {
        return val.richText
          .map((part) => part.text ?? '')
          .join('')
          .trim();
      }
      if ('text' in val && typeof val.text === 'string') {
        return val.text.trim();
      }
      if ('result' in val && val.result !== undefined && val.result !== null) {
        return String(val.result).trim();
      }
    }
    return '';
  }

  private parseQuestionType(raw: string): QuestionType | null {
    const normalized = raw.trim().toUpperCase().replace(/[\s-]+/g, '_');
    if (!normalized) return null;
    if (
      normalized === 'SINGLE_CHOICE' ||
      normalized === 'SINGLE' ||
      normalized === 'ONE' ||
      normalized === '1_DAP_AN'
    ) {
      return QuestionType.SINGLE_CHOICE;
    }
    if (
      normalized === 'MULTIPLE_CHOICE' ||
      normalized === 'MULTIPLE' ||
      normalized === 'MULTI' ||
      normalized === 'NHIEU_DAP_AN'
    ) {
      return QuestionType.MULTIPLE_CHOICE;
    }
    if (
      normalized === 'TRUE_FALSE' ||
      normalized === 'TF' ||
      normalized === 'DUNG_SAI'
    ) {
      return QuestionType.TRUE_FALSE;
    }
    return null;
  }

  private parseCorrectAnswerTokens(
    raw: string,
    optionCount: number,
  ): number[] {
    const trimmed = raw.trim();
    if (!trimmed) return [];

    const upper = trimmed.toUpperCase();
    if (optionCount === 2) {
      if (upper === 'TRUE' || upper === 'ĐÚNG' || upper === 'DUNG' || upper === 'T') {
        return [0];
      }
      if (upper === 'FALSE' || upper === 'SAI' || upper === 'F') {
        return [1];
      }
    }

    const tokens = upper
      .split(/[,;/|\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);

    const indices = new Set<number>();
    for (const token of tokens) {
      if (/^[A-Z]$/.test(token)) {
        const idx = token.charCodeAt(0) - 65;
        if (idx >= 0 && idx < optionCount) {
          indices.add(idx);
        }
      } else if (/^\d+$/.test(token)) {
        const idx = Number.parseInt(token, 10) - 1;
        if (idx >= 0 && idx < optionCount) {
          indices.add(idx);
        }
      }
    }

    return Array.from(indices).sort((a, b) => a - b);
  }

  private validateAndBuildQuestion(
    rawContent: string,
    rawOptions: string[],
    rawCorrectIndices: number[],
    explicitType: QuestionType | null,
  ): ParsedImportQuestion {
    const content = String(normalizeRichContent(rawContent) ?? '');
    if (!content) {
      throw new Error('Nội dung câu hỏi không được để trống');
    }
    if (content.length > QUESTION_CONTENT_MAX_LENGTH) {
      throw new Error('Nội dung câu hỏi vượt quá độ dài tối đa');
    }
    if (!isSafeRichContent(content)) {
      throw new Error('Nội dung câu hỏi chứa mã HTML/script không hợp lệ');
    }

    const options = rawOptions
      .map((opt) => String(normalizeRichContent(opt) ?? ''))
      .filter((opt) => opt.length > 0);

    if (options.length < 2) {
      throw new Error('Mỗi câu hỏi cần ít nhất 2 đáp án');
    }
    for (const opt of options) {
      if (opt.length > OPTION_CONTENT_MAX_LENGTH) {
        throw new Error('Nội dung đáp án vượt quá độ dài tối đa');
      }
      if (!isSafeRichContent(opt)) {
        throw new Error('Nội dung đáp án chứa mã HTML/script không hợp lệ');
      }
    }

    const uniqueCorrect = Array.from(new Set(rawCorrectIndices)).sort(
      (a, b) => a - b,
    );
    if (uniqueCorrect.length === 0) {
      throw new Error('Thiếu đáp án đúng hợp lệ');
    }

    let type = explicitType;
    if (!type) {
      if (uniqueCorrect.length > 1) {
        type = QuestionType.MULTIPLE_CHOICE;
      } else if (
        options.length === 2 &&
        /^(đúng|dung|true)$/i.test(options[0]) &&
        /^(sai|false)$/i.test(options[1])
      ) {
        type = QuestionType.TRUE_FALSE;
      } else {
        type = QuestionType.SINGLE_CHOICE;
      }
    }

    const validCorrect = resolveValidCorrectIndices(
      type,
      options.length,
      uniqueCorrect.length === 1 ? uniqueCorrect[0] : undefined,
      uniqueCorrect,
    );

    return {
      type,
      content,
      options,
      correctIndices: validCorrect,
    };
  }

  async exportResultsExcel(
    examId: string,
    userId: string,
    role: Role,
  ): Promise<{ buffer: Buffer; fileName: string }> {
    const exam = await this.prisma.exam.findUnique({
      where: { id: examId },
      select: {
        id: true,
        title: true,
        status: true,
        durationMinutes: true,
        managerId: true,
      },
    });
    if (!exam) {
      throw new NotFoundException('Exam not found');
    }
    this.assertOwner(exam, userId, role);

    const attempts = await this.prisma.attempt.findMany({
      where: { examId },
      orderBy: [{ score: 'desc' }, { submittedAt: 'asc' }, { startedAt: 'asc' }],
      include: {
        user: {
          select: {
            id: true,
            fullName: true,
            email: true,
          },
        },
      },
    });

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Online Exam System';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet('Bảng điểm');

    sheet.mergeCells('A1:M1');
    const titleCell = sheet.getCell('A1');
    titleCell.value = `BẢNG ĐIỂM ĐỀ THI: ${exam.title}`;
    titleCell.font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
    titleCell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1E3A8A' },
    };
    titleCell.alignment = { vertical: 'middle', horizontal: 'center' };
    sheet.getRow(1).height = 28;

    sheet.mergeCells('A2:M2');
    const metaCell = sheet.getCell('A2');
    metaCell.value = `Thời lượng: ${exam.durationMinutes} phút | Trạng thái đề: ${exam.status} | Xuất lúc: ${new Date().toLocaleString('vi-VN')}`;
    metaCell.font = { italic: true, size: 10, color: { argb: 'FF475569' } };
    metaCell.alignment = { vertical: 'middle', horizontal: 'center' };

    const headers = [
      'STT',
      'Họ và tên',
      'Email',
      'Trạng thái',
      'Điểm số',
      'Số câu đúng',
      'Số câu sai',
      'Tổng câu',
      'Số vi phạm',
      'Lý do kết thúc',
      'Bắt đầu',
      'Nộp bài',
      'Thời gian làm (giây)',
    ];
    const headerRow = sheet.addRow(headers);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF2563EB' },
    };
    headerRow.alignment = { vertical: 'middle', horizontal: 'center' };
    headerRow.height = 22;

    const submittedScores: number[] = [];
    attempts.forEach((attempt, idx) => {
      const durationSec =
        attempt.submittedAt && attempt.startedAt
          ? Math.max(
              0,
              Math.round(
                (attempt.submittedAt.getTime() - attempt.startedAt.getTime()) /
                  1000,
              ),
            )
          : null;

      if (
        attempt.status === AttemptStatus.SUBMITTED &&
        typeof attempt.score === 'number'
      ) {
        submittedScores.push(attempt.score);
      }

      const row = sheet.addRow([
        idx + 1,
        attempt.user?.fullName ?? '',
        attempt.user?.email ?? '',
        attempt.status,
        typeof attempt.score === 'number' ? Number(attempt.score.toFixed(2)) : '',
        attempt.correctCount ?? '',
        attempt.incorrectCount ?? '',
        attempt.totalQuestions,
        attempt.violationCount ?? 0,
        attempt.terminatedReason ?? '',
        attempt.startedAt.toISOString(),
        attempt.submittedAt ? attempt.submittedAt.toISOString() : '',
        durationSec ?? '',
      ]);

      if (idx % 2 === 1) {
        row.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFF8FAFC' },
        };
      }
    });

    const colWidths = [6, 24, 28, 14, 12, 13, 12, 10, 12, 22, 24, 24, 20];
    colWidths.forEach((width, index) => {
      sheet.getColumn(index + 1).width = width;
    });

    // Sheet 2: Summary statistics
    const statsSheet = workbook.addWorksheet('Thống kê tổng quan');
    statsSheet.addRow(['Chỉ số', 'Giá trị']).font = { bold: true };
    const submittedCount = submittedScores.length;
    const avgScore =
      submittedCount > 0
        ? Number(
            (
              submittedScores.reduce((sum, s) => sum + s, 0) / submittedCount
            ).toFixed(2),
          )
        : 0;
    const maxScore = submittedCount > 0 ? Math.max(...submittedScores) : 0;
    const minScore = submittedCount > 0 ? Math.min(...submittedScores) : 0;
    const passCount = submittedScores.filter((s) => s >= 5).length;
    const passRate =
      submittedCount > 0
        ? `${Number(((passCount / submittedCount) * 100).toFixed(1))}%`
        : '0%';

    statsSheet.addRow(['Tên đề thi', exam.title]);
    statsSheet.addRow(['Tổng số lượt thi', attempts.length]);
    statsSheet.addRow(['Số bài đã nộp', submittedCount]);
    statsSheet.addRow(['Điểm trung bình', avgScore]);
    statsSheet.addRow(['Điểm cao nhất', maxScore]);
    statsSheet.addRow(['Điểm thấp nhất', minScore]);
    statsSheet.addRow(['Số bài đạt (>= 5.0)', passCount]);
    statsSheet.addRow(['Tỷ lệ đạt', passRate]);
    statsSheet.addRow(['Phổ điểm 0.0 - 4.9', submittedScores.filter((s) => s < 5).length]);
    statsSheet.addRow(['Phổ điểm 5.0 - 6.4', submittedScores.filter((s) => s >= 5 && s < 6.5).length]);
    statsSheet.addRow(['Phổ điểm 6.5 - 7.9', submittedScores.filter((s) => s >= 6.5 && s < 8).length]);
    statsSheet.addRow(['Phổ điểm 8.0 - 10.0', submittedScores.filter((s) => s >= 8).length]);
    statsSheet.getColumn(1).width = 26;
    statsSheet.getColumn(2).width = 32;

    const rawBuffer = await workbook.xlsx.writeBuffer();
    const buffer = Buffer.from(rawBuffer as ArrayBuffer);
    const fileName = `bang_diem_${this.sanitizeFileName(exam.title)}.xlsx`;

    return { buffer, fileName };
  }

  async generateQuestionTemplateExcel(): Promise<{
    buffer: Buffer;
    fileName: string;
  }> {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Danh sách câu hỏi');

    const headerRow = sheet.addRow([
      'STT',
      'Loại câu hỏi',
      'Nội dung câu hỏi',
      'Đáp án A',
      'Đáp án B',
      'Đáp án C',
      'Đáp án D',
      'Đáp án đúng',
    ]);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1D4ED8' },
    };

    sheet.addRow([
      1,
      'SINGLE_CHOICE',
      'Giá trị của $\\sqrt{16}$ là bao nhiêu?',
      '2',
      '4',
      '8',
      '16',
      'B',
    ]);
    sheet.addRow([
      2,
      'MULTIPLE_CHOICE',
      'Những số nào sau đây là số nguyên tố?',
      '2',
      '4',
      '5',
      '9',
      'A, C',
    ]);
    sheet.addRow([
      3,
      'TRUE_FALSE',
      'TypeScript là ngôn ngữ biên dịch sang JavaScript.',
      'Đúng',
      'Sai',
      '',
      '',
      'A',
    ]);

    [6, 18, 46, 22, 22, 22, 22, 16].forEach((w, idx) => {
      sheet.getColumn(idx + 1).width = w;
    });

    const rawBuffer = await workbook.xlsx.writeBuffer();
    return {
      buffer: Buffer.from(rawBuffer as ArrayBuffer),
      fileName: 'mau_import_cau_hoi.xlsx',
    };
  }

  async parseExcelQuestions(buffer: Buffer): Promise<ParseQuestionsResult> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);

    const sheet = workbook.worksheets[0];
    if (!sheet) {
      throw new BadRequestException('File Excel không có trang tính nào');
    }

    let headerRowIndex = 1;
    let typeCol = -1;
    let contentCol = -1;
    let correctCol = -1;
    const optionCols: number[] = [];

    const maxScanRows = Math.min(sheet.rowCount, 10);
    for (let r = 1; r <= maxScanRows; r++) {
      const row = sheet.getRow(r);
      const foundOpts: number[] = [];
      let foundContent = -1;
      let foundCorrect = -1;
      let foundType = -1;

      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const text = this.extractCellText(cell)
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '');

        if (
          text.includes('noi dung') ||
          text.includes('cau hoi') ||
          text === 'question' ||
          text === 'content'
        ) {
          foundContent = colNumber;
        } else if (
          text.includes('loai') ||
          text === 'type' ||
          text === 'question_type'
        ) {
          foundType = colNumber;
        } else if (
          text.includes('dap an dung') ||
          text.includes('ket qua') ||
          text === 'answer' ||
          text === 'correct'
        ) {
          foundCorrect = colNumber;
        } else if (
          /^(dap an|option|lua chon)\s*[a-f1-6]$/i.test(text) ||
          /^[a-f]$/i.test(text)
        ) {
          foundOpts.push(colNumber);
        }
      });

      if (foundContent !== -1 && foundCorrect !== -1 && foundOpts.length >= 2) {
        headerRowIndex = r;
        contentCol = foundContent;
        correctCol = foundCorrect;
        typeCol = foundType;
        optionCols.push(...foundOpts.sort((a, b) => a - b));
        break;
      }
    }

    // Fallback positional layout matching our template:
    // Col 2: Type, Col 3: Content, Col 4..7: Options A..D, Col 8: Correct
    if (contentCol === -1 || correctCol === -1 || optionCols.length < 2) {
      headerRowIndex = 1;
      typeCol = 2;
      contentCol = 3;
      optionCols.length = 0;
      optionCols.push(4, 5, 6, 7);
      correctCol = 8;
    }

    const questions: ParsedImportQuestion[] = [];
    const errors: Array<{ row: number; message: string }> = [];

    for (let r = headerRowIndex + 1; r <= sheet.rowCount; r++) {
      const row = sheet.getRow(r);
      const rawContent = this.extractCellText(row.getCell(contentCol));
      const rawOptions = optionCols.map((col) =>
        this.extractCellText(row.getCell(col)),
      );
      const rawCorrect = this.extractCellText(row.getCell(correctCol));
      const rawType =
        typeCol !== -1 ? this.extractCellText(row.getCell(typeCol)) : '';

      // Skip completely empty rows
      if (
        !rawContent &&
        rawOptions.every((o) => !o) &&
        !rawCorrect &&
        !rawType
      ) {
        continue;
      }

      if (questions.length >= MAX_IMPORT_QUESTIONS) {
        errors.push({
          row: r,
          message: `Vượt quá giới hạn tối đa ${MAX_IMPORT_QUESTIONS} câu hỏi mỗi lần nhập`,
        });
        break;
      }

      try {
        const nonEmptyOptions = rawOptions.filter((o) => o.length > 0);
        const explicitType = this.parseQuestionType(rawType);
        const correctIndices = this.parseCorrectAnswerTokens(
          rawCorrect,
          nonEmptyOptions.length,
        );
        const parsed = this.validateAndBuildQuestion(
          rawContent,
          nonEmptyOptions,
          correctIndices,
          explicitType,
        );
        questions.push(parsed);
      } catch (err) {
        errors.push({
          row: r,
          message:
            err instanceof Error ? err.message : 'Dòng câu hỏi không hợp lệ',
        });
      }
    }

    return { questions, errors };
  }

  parseWordRawText(rawText: string): ParseQuestionsResult {
    const lines = rawText
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    const questions: ParsedImportQuestion[] = [];
    const errors: Array<{ row: number; message: string }> = [];

    interface DraftBlock {
      startIndex: number;
      explicitType: QuestionType | null;
      contentLines: string[];
      options: string[];
      asteriskCorrectIndices: number[];
      explicitAnswerRaw: string | null;
    }

    const blocks: DraftBlock[] = [];
    let current: DraftBlock | null = null;

    const QUESTION_START_RE =
      /^(?:câu|cau|question|bài|bai)\s*\d+\s*[:.)-]\s*(.*)$/i;
    const NUMBERED_START_RE = /^(\d{1,3})\s*[.)]\s+(.+)$/;
    const TYPE_TAG_RE = /^\[(SINGLE_CHOICE|MULTIPLE_CHOICE|TRUE_FALSE)\]\s*/i;
    const OPTION_RE = /^(\*)?\s*([A-F])\s*[.)]\s*(.+)$/;
    const ANSWER_RE =
      /^(?:đáp\s*án(?:\s*đúng)?|dap\s*an(?:\s*dung)?|answer|correct(?:\s*answer)?|kq)\s*[:=-]\s*(.+)$/i;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      const answerMatch = ANSWER_RE.exec(line);
      if (answerMatch && current) {
        current.explicitAnswerRaw = answerMatch[1].trim();
        continue;
      }

      const optionMatch = OPTION_RE.exec(line);
      if (optionMatch && current) {
        const isStarred = Boolean(optionMatch[1]);
        const optionText = optionMatch[3].trim();
        const optionIdx = current.options.length;
        current.options.push(optionText);
        if (isStarred) {
          current.asteriskCorrectIndices.push(optionIdx);
        }
        continue;
      }

      const qMatch = QUESTION_START_RE.exec(line);
      const numMatch: RegExpExecArray | null =
        !qMatch && (!current || current.options.length > 0)
          ? NUMBERED_START_RE.exec(line)
          : null;

      if (qMatch || numMatch) {
        let body: string = (qMatch ? qMatch[1] : numMatch![2]).trim();
        let explicitType: QuestionType | null = null;
        const tagMatch = TYPE_TAG_RE.exec(body);
        if (tagMatch) {
          explicitType = this.parseQuestionType(tagMatch[1]);
          body = body.slice(tagMatch[0].length).trim();
        }
        current = {
          startIndex: blocks.length + 1,
          explicitType,
          contentLines: body ? [body] : [],
          options: [],
          asteriskCorrectIndices: [],
          explicitAnswerRaw: null,
        };
        blocks.push(current);
        continue;
      }

      if (current) {
        if (current.options.length === 0) {
          current.contentLines.push(line);
        } else {
          current.options[current.options.length - 1] += `\n${line}`;
        }
      }
    }

    for (const block of blocks) {
      if (questions.length >= MAX_IMPORT_QUESTIONS) {
        errors.push({
          row: block.startIndex,
          message: `Vượt quá giới hạn tối đa ${MAX_IMPORT_QUESTIONS} câu hỏi mỗi lần nhập`,
        });
        break;
      }

      try {
        const content = block.contentLines.join('\n').trim();
        const correctIndices = block.explicitAnswerRaw
          ? this.parseCorrectAnswerTokens(
              block.explicitAnswerRaw,
              block.options.length,
            )
          : block.asteriskCorrectIndices;

        const parsed = this.validateAndBuildQuestion(
          content,
          block.options,
          correctIndices,
          block.explicitType,
        );
        questions.push(parsed);
      } catch (err) {
        errors.push({
          row: block.startIndex,
          message:
            err instanceof Error ? err.message : 'Câu hỏi không hợp lệ',
        });
      }
    }

    return { questions, errors };
  }

  async parseWordQuestions(buffer: Buffer): Promise<ParseQuestionsResult> {
    const extracted = await mammoth.extractRawText({ buffer });
    return this.parseWordRawText(extracted.value || '');
  }

  async importQuestionsFromFile(
    examId: string,
    userId: string,
    role: Role,
    file: UploadedImportFile | undefined,
    options?: { replaceExisting?: boolean },
  ) {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('Vui lòng tải lên file .xlsx hoặc .docx');
    }
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      throw new BadRequestException('Dung lượng file tối đa là 5MB');
    }

    const lowerName = (file.originalname || '').toLowerCase();
    const isExcel =
      lowerName.endsWith('.xlsx') ||
      file.mimetype ===
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const isWord =
      lowerName.endsWith('.docx') ||
      file.mimetype ===
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

    if (!isExcel && !isWord) {
      throw new BadRequestException(
        'Chỉ hỗ trợ định dạng file Excel (.xlsx) hoặc Word (.docx)',
      );
    }

    const exam = await this.prisma.exam.findUnique({
      where: { id: examId },
      select: { id: true, managerId: true, status: true },
    });
    if (!exam) {
      throw new NotFoundException('Exam not found');
    }
    this.assertOwner(exam, userId, role);

    if (exam.status !== ExamStatus.DRAFT) {
      throw new BadRequestException('Only DRAFT exams can be modified');
    }

    const parsed = isExcel
      ? await this.parseExcelQuestions(file.buffer)
      : await this.parseWordQuestions(file.buffer);

    if (parsed.questions.length === 0) {
      throw new BadRequestException({
        message: 'Không tìm thấy câu hỏi hợp lệ nào trong file tải lên',
        errors: parsed.errors,
      });
    }

    const replaceExisting = Boolean(options?.replaceExisting);

    const createdQuestions = await retryExamWrite(() =>
      this.prisma.$transaction(async (tx) => {
        await lockExamStatus(tx, examId, ExamStatus.DRAFT);

        let startPosition = 1;
        if (replaceExisting) {
          const existing = await tx.question.findMany({
            where: { examId },
            select: { id: true },
          });
          const existingIds = existing.map((q) => q.id);
          if (existingIds.length > 0) {
            await tx.option.deleteMany({
              where: { questionId: { in: existingIds } },
            });
            await tx.question.deleteMany({ where: { examId } });
          }
        } else {
          const lastQuestion = await tx.question.findFirst({
            where: { examId },
            orderBy: { position: 'desc' },
            select: { position: true },
          });
          startPosition = (lastQuestion?.position ?? 0) + 1;
        }

        const inserted = [];
        for (let i = 0; i < parsed.questions.length; i++) {
          const item = parsed.questions[i];
          const correctSet = new Set(item.correctIndices);
          const created = await tx.question.create({
            data: {
              exam: { connect: { id: examId } },
              type: item.type,
              content: item.content,
              position: startPosition + i,
              options: {
                create: item.options.map((content, idx) => ({
                  content,
                  position: idx,
                  isCorrect: correctSet.has(idx),
                })),
              },
            },
            include: {
              options: { orderBy: { position: 'asc' } },
            },
          });
          inserted.push(created);
        }

        return inserted;
      }),
    );

    await this.examCache?.invalidate?.(examId);

    return {
      importedCount: createdQuestions.length,
      skippedCount: parsed.errors.length,
      errors: parsed.errors,
      questions: createdQuestions,
    };
  }
}
