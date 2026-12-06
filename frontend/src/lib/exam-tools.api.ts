import { API_BASE_URL, ApiError } from './api';

export interface ImportedQuestionPreview {
  id: string;
  type: 'SINGLE_CHOICE' | 'MULTIPLE_CHOICE' | 'TRUE_FALSE';
  content: string;
  position: number;
  options: Array<{
    id: string;
    content: string;
    position: number;
    isCorrect: boolean;
  }>;
}

export interface ImportQuestionsResponse {
  importedCount: number;
  skippedCount: number;
  errors: Array<{ row: number; message: string }>;
  questions: ImportedQuestionPreview[];
}

async function downloadBinaryFile(
  path: string,
  token: string,
  fallbackFileName: string,
): Promise<string> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'GET',
    credentials: 'include',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    let message = response.statusText || 'Tải file thất bại';
    try {
      const payload = (await response.json()) as { message?: string | string[] };
      if (Array.isArray(payload.message)) {
        message = payload.message.join(', ');
      } else if (typeof payload.message === 'string') {
        message = payload.message;
      }
    } catch {
      // Keep fallback message
    }
    throw new ApiError(response.status, message);
  }

  const blob = await response.blob();
  const disposition = response.headers.get('Content-Disposition') || '';
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  const fileName = match ? match[1] : fallbackFileName;

  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);

  return fileName;
}

export function exportExamResultsExcel(token: string, examId: string) {
  return downloadBinaryFile(
    `/exams/${examId}/results/export`,
    token,
    `bang_diem_${examId}.xlsx`,
  );
}

export function downloadQuestionImportTemplate(token: string) {
  return downloadBinaryFile(
    '/exams/import-template',
    token,
    'mau_import_cau_hoi.xlsx',
  );
}

export async function importExamQuestionsFile(
  token: string,
  examId: string,
  file: File,
  replaceExisting = false,
): Promise<ImportQuestionsResponse> {
  const formData = new FormData();
  formData.append('file', file);

  const qs = replaceExisting ? '?replaceExisting=true' : '';
  const response = await fetch(
    `${API_BASE_URL}/exams/${examId}/questions/import${qs}`,
    {
      method: 'POST',
      credentials: 'include',
      headers: {
        Authorization: `Bearer ${token}`,
      },
      body: formData,
    },
  );

  const text = await response.text();
  let parsed: unknown = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!response.ok) {
    let message = response.statusText || 'Nhập câu hỏi thất bại';
    if (parsed && typeof parsed === 'object' && 'message' in parsed) {
      const raw = (parsed as { message?: unknown }).message;
      if (Array.isArray(raw)) message = raw.map(String).join(', ');
      else if (typeof raw === 'string') message = raw;
    }
    throw new ApiError(response.status, message, parsed);
  }

  return parsed as ImportQuestionsResponse;
}
