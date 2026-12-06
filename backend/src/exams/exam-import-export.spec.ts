import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { AttemptStatus, ExamStatus, QuestionType, Role } from '@prisma/client';
import ExcelJS from 'exceljs';
import mammoth from 'mammoth';
import { PrismaService } from '../database/prisma.service';
import { ExamCacheService } from './exam-cache.service';
import { ExamImportExportService } from './exam-import-export.service';
import { ExamsController } from './exams.controller';
import { QuestionsController } from './questions/questions.controller';

const EXAM_ID = '507f1f77bcf86cd799439011';
const MANAGER_ID = '507f1f77bcf86cd799439012';

describe('Task 17 — Excel Results Export & Word/Excel Question Import', () => {
  let service: ExamImportExportService;
  let prisma: any;
  let examCache: { invalidate: jest.Mock };

  beforeEach(() => {
    prisma = {
      exam: { findUnique: jest.fn() },
      attempt: { findMany: jest.fn() },
      question: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        deleteMany: jest.fn(),
      },
      option: {
        deleteMany: jest.fn(),
      },
      $transaction: jest.fn(async (cb: (tx: any) => Promise<any>) => {
        const tx = {
          exam: {
            findUnique: jest.fn().mockResolvedValue({ updatedAt: new Date() }),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          },
          question: prisma.question,
          option: prisma.option,
        };
        return cb(tx);
      }),
    };
    examCache = {
      invalidate: jest.fn().mockResolvedValue(undefined),
    };
    service = new ExamImportExportService(
      prisma as unknown as PrismaService,
      examCache as unknown as ExamCacheService,
    );
  });

  describe('exportResultsExcel', () => {
    it('exports a valid 2-sheet .xlsx workbook with scores and statistics', async () => {
      prisma.exam.findUnique.mockResolvedValue({
        id: EXAM_ID,
        title: 'Kiểm tra Toán 12',
        status: ExamStatus.PUBLISHED,
        durationMinutes: 45,
        managerId: MANAGER_ID,
      });
      prisma.attempt.findMany.mockResolvedValue([
        {
          id: 'att-1',
          status: AttemptStatus.SUBMITTED,
          score: 9.5,
          correctCount: 19,
          incorrectCount: 1,
          totalQuestions: 20,
          violationCount: 0,
          terminatedReason: 'NORMAL_SUBMIT',
          startedAt: new Date('2026-12-01T08:00:00Z'),
          submittedAt: new Date('2026-12-01T08:30:00Z'),
          user: {
            id: 'u-1',
            fullName: 'Nguyen Van A',
            email: 'a@school.edu',
          },
        },
        {
          id: 'att-2',
          status: AttemptStatus.SUBMITTED,
          score: 4.5,
          correctCount: 9,
          incorrectCount: 11,
          totalQuestions: 20,
          violationCount: 3,
          terminatedReason: 'EXCEEDED_VIOLATIONS',
          startedAt: new Date('2026-12-01T08:00:00Z'),
          submittedAt: new Date('2026-12-01T08:15:00Z'),
          user: {
            id: 'u-2',
            fullName: 'Tran Thi B',
            email: 'b@school.edu',
          },
        },
      ]);

      const { buffer, fileName } = await service.exportResultsExcel(
        EXAM_ID,
        MANAGER_ID,
        Role.EXAM_MANAGER,
      );

      expect(fileName).toBe('bang_diem_Kiem_tra_Toan_12.xlsx');
      expect(buffer.length).toBeGreaterThan(1000);

      // Parse back with ExcelJS to verify integrity
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
      expect(workbook.worksheets).toHaveLength(2);

      const scoresSheet = workbook.getWorksheet('Bảng điểm');
      expect(scoresSheet).toBeDefined();
      expect(scoresSheet!.getRow(4).getCell(2).value).toBe('Nguyen Van A');
      expect(scoresSheet!.getRow(4).getCell(5).value).toBe(9.5);
      expect(scoresSheet!.getRow(5).getCell(2).value).toBe('Tran Thi B');

      const statsSheet = workbook.getWorksheet('Thống kê tổng quan');
      expect(statsSheet).toBeDefined();
      expect(statsSheet!.getRow(5).getCell(2).value).toBe(7); // avg (9.5+4.5)/2 = 7
    });

    it('throws NotFoundException or ForbiddenException for invalid access', async () => {
      prisma.exam.findUnique.mockResolvedValueOnce(null);
      await expect(
        service.exportResultsExcel(EXAM_ID, MANAGER_ID, Role.EXAM_MANAGER),
      ).rejects.toThrow(NotFoundException);

      prisma.exam.findUnique.mockResolvedValueOnce({
        id: EXAM_ID,
        title: 'Exam',
        status: ExamStatus.PUBLISHED,
        durationMinutes: 30,
        managerId: 'other-manager',
      });
      await expect(
        service.exportResultsExcel(EXAM_ID, MANAGER_ID, Role.EXAM_MANAGER),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('generateQuestionTemplateExcel & parseExcelQuestions', () => {
    it('round-trips the generated Excel template accurately', async () => {
      const { buffer, fileName } =
        await service.generateQuestionTemplateExcel();
      expect(fileName).toBe('mau_import_cau_hoi.xlsx');

      const parsed = await service.parseExcelQuestions(buffer);
      expect(parsed.errors).toEqual([]);
      expect(parsed.questions).toHaveLength(3);
      expect(parsed.questions[0]).toMatchObject({
        type: QuestionType.SINGLE_CHOICE,
        correctIndices: [1],
      });
      expect(parsed.questions[1]).toMatchObject({
        type: QuestionType.MULTIPLE_CHOICE,
        correctIndices: [0, 2],
      });
      expect(parsed.questions[2]).toMatchObject({
        type: QuestionType.TRUE_FALSE,
        correctIndices: [0],
      });
    });

    it('bulk-parses 50 questions from Excel quickly and cleanly', async () => {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Questions');
      ws.addRow([
        'STT',
        'Loại câu hỏi',
        'Nội dung câu hỏi',
        'Đáp án A',
        'Đáp án B',
        'Đáp án C',
        'Đáp án D',
        'Đáp án đúng',
      ]);
      for (let i = 1; i <= 50; i++) {
        ws.addRow([
          i,
          'SINGLE_CHOICE',
          `Câu hỏi số ${i}: $x + ${i} = ${i + 1}$`,
          '1',
          '2',
          '3',
          '4',
          'A',
        ]);
      }
      const buf = Buffer.from((await wb.xlsx.writeBuffer()) as ArrayBuffer);

      const parsed = await service.parseExcelQuestions(buf);
      expect(parsed.errors).toEqual([]);
      expect(parsed.questions).toHaveLength(50);
      expect(parsed.questions[49].content).toContain('Câu hỏi số 50');
    });
  });

  describe('parseWordRawText & parseWordQuestions', () => {
    it('parses Vietnamese Word text with SINGLE_CHOICE, MULTIPLE_CHOICE, asterisk marker, and TRUE_FALSE', () => {
      const sampleText = `
Câu 1: Thủ đô của Việt Nam là gì?
A. TP. Hồ Chí Minh
*B. Hà Nội
C. Đà Nẵng
D. Huế

Câu 2: [MULTIPLE_CHOICE] Chọn các số chẵn:
A. 2
B. 3
C. 4
D. 5
Đáp án: A, C

Câu 3: Mặt Trời mọc ở hướng Đông.
A. Đúng
B. Sai
Đáp án đúng: A
`;

      const parsed = service.parseWordRawText(sampleText);
      expect(parsed.errors).toEqual([]);
      expect(parsed.questions).toHaveLength(3);
      expect(parsed.questions[0]).toMatchObject({
        type: QuestionType.SINGLE_CHOICE,
        correctIndices: [1],
      });
      expect(parsed.questions[1]).toMatchObject({
        type: QuestionType.MULTIPLE_CHOICE,
        correctIndices: [0, 2],
      });
      expect(parsed.questions[2]).toMatchObject({
        type: QuestionType.TRUE_FALSE,
        correctIndices: [0],
      });
    });

    it('rejects XSS script payloads in imported questions', () => {
      const malicious = `
Câu 1: <script>alert(1)</script> Câu hỏi độc hại
A. Đáp án 1
B. Đáp án 2
Đáp án: A
`;
      const parsed = service.parseWordRawText(malicious);
      expect(parsed.questions).toHaveLength(0);
      expect(parsed.errors).toHaveLength(1);
      expect(parsed.errors[0].message).toContain('HTML/script');
    });
  });

  describe('importQuestionsFromFile', () => {
    it('imports parsed .docx questions into DRAFT exam, appends positions, and invalidates cache', async () => {
      jest.spyOn(mammoth, 'extractRawText').mockResolvedValueOnce({
        value: `
Câu 1: 2 + 2 = ?
A. 3
B. 4
Đáp án: B
`,
        messages: [],
      });

      prisma.exam.findUnique.mockResolvedValue({
        id: EXAM_ID,
        managerId: MANAGER_ID,
        status: ExamStatus.DRAFT,
      });
      prisma.question.findFirst.mockResolvedValue({ position: 5 });
      prisma.question.create.mockImplementation(async ({ data }: any) => ({
        id: 'q-new',
        ...data,
      }));

      const res = await service.importQuestionsFromFile(
        EXAM_ID,
        MANAGER_ID,
        Role.EXAM_MANAGER,
        {
          buffer: Buffer.from('fake-docx-binary'),
          originalname: 'de_thi.docx',
          mimetype:
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          size: 16,
        },
      );

      expect(res.importedCount).toBe(1);
      expect(res.skippedCount).toBe(0);
      expect(prisma.question.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ position: 6 }),
        }),
      );
      expect(examCache.invalidate).toHaveBeenCalledWith(EXAM_ID);
    });

    it('rejects unsupported file extensions and non-DRAFT exams', async () => {
      await expect(
        service.importQuestionsFromFile(EXAM_ID, MANAGER_ID, Role.EXAM_MANAGER, {
          buffer: Buffer.from('hello'),
          originalname: 'questions.pdf',
          mimetype: 'application/pdf',
          size: 5,
        }),
      ).rejects.toThrow(BadRequestException);

      prisma.exam.findUnique.mockResolvedValue({
        id: EXAM_ID,
        managerId: MANAGER_ID,
        status: ExamStatus.PUBLISHED,
      });

      await expect(
        service.importQuestionsFromFile(EXAM_ID, MANAGER_ID, Role.EXAM_MANAGER, {
          buffer: Buffer.from('hello'),
          originalname: 'questions.xlsx',
          mimetype:
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          size: 5,
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('Controllers delegation', () => {
    it('ExamsController.exportResultsExcel & downloadImportTemplate stream xlsx responses', async () => {
      const mockImportExport = {
        exportResultsExcel: jest.fn().mockResolvedValue({
          buffer: Buffer.from('xlsx-data'),
          fileName: 'bang_diem_test.xlsx',
        }),
        generateQuestionTemplateExcel: jest.fn().mockResolvedValue({
          buffer: Buffer.from('template-data'),
          fileName: 'mau_import_cau_hoi.xlsx',
        }),
      };
      const controller = new ExamsController(
        {} as any,
        mockImportExport as any,
      );
      const res = {
        setHeader: jest.fn(),
        send: jest.fn(),
      } as any;
      const req = { user: { id: MANAGER_ID, role: Role.EXAM_MANAGER } } as any;

      await controller.exportResultsExcel(EXAM_ID, req, res);
      expect(mockImportExport.exportResultsExcel).toHaveBeenCalledWith(
        EXAM_ID,
        MANAGER_ID,
        Role.EXAM_MANAGER,
      );
      expect(res.setHeader).toHaveBeenCalledWith(
        'Content-Disposition',
        'attachment; filename="bang_diem_test.xlsx"',
      );
      expect(res.send).toHaveBeenCalled();

      await controller.downloadImportTemplate(res);
      expect(mockImportExport.generateQuestionTemplateExcel).toHaveBeenCalled();
    });

    it('QuestionsController.importQuestions delegates uploaded file and replaceExisting flag', async () => {
      const mockImportExport = {
        importQuestionsFromFile: jest
          .fn()
          .mockResolvedValue({ importedCount: 5, skippedCount: 0, errors: [] }),
      };
      const controller = new QuestionsController(
        {} as any,
        mockImportExport as any,
      );
      const req = { user: { id: MANAGER_ID, role: Role.EXAM_MANAGER } } as any;
      const file = {
        buffer: Buffer.from('abc'),
        originalname: 'q.xlsx',
        mimetype:
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        size: 3,
      };

      await controller.importQuestions(EXAM_ID, req, file, 'true');
      expect(mockImportExport.importQuestionsFromFile).toHaveBeenCalledWith(
        EXAM_ID,
        MANAGER_ID,
        Role.EXAM_MANAGER,
        file,
        { replaceExisting: true },
      );
    });
  });
});
