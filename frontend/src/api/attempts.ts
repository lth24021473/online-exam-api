import axios from 'axios'
import api, { getApiErrorMessage } from './axios'

export type AttemptStatus = 'IN_PROGRESS' | 'SUBMITTED' | 'CANCELLED'
export type QuestionType = 'SINGLE_CHOICE' | 'MULTIPLE_CHOICE' | 'TRUE_FALSE'

export const questionTypeLabels: Record<QuestionType, string> = {
  SINGLE_CHOICE: 'Chọn một đáp án',
  MULTIPLE_CHOICE: 'Chọn nhiều đáp án',
  TRUE_FALSE: 'Đúng / Sai',
}

export type ViolationType =
  | 'TAB_SWITCH'
  | 'FULLSCREEN_EXIT'
  | 'DEVTOOLS_OPEN'
  | 'CLIPBOARD_ACTION'
  | 'MULTIPLE_FACES'
  | 'NO_FACE_DETECTED'

export interface AttemptViolation {
  id: string
  attemptId: string
  type: ViolationType
  detail: string | null
  createdAt: string
}

export interface RecordViolationResponse {
  violation: AttemptViolation
  violationCount: number
  maxViolations: number
  terminated: boolean
  submitted: boolean
  result: AttemptResult | null
}

export interface AttemptQuestion {
  id: string
  type?: QuestionType
  content: string
  position: number
  options: string[]
}

export interface AttemptAnswerSelection {
  questionId: string
  selectedOptionIndex: number
  selectedOptionIndices?: number[]
}

export interface AttemptSession {
  resumed: boolean
  attempt: {
    id: string
    examId: string
    status: AttemptStatus
    startedAt: string
    deadlineAt: string
    totalQuestions: number
    violationCount?: number
    terminatedReason?: string | null
  }
  exam: {
    id: string
    title: string
    instructions: string | null
    durationMinutes: number
    enableProctoring?: boolean
    maxViolations?: number
  }
  questions: AttemptQuestion[]
  answers: AttemptAnswerSelection[]
}

export interface AttemptResult {
  attempt: {
    id: string
    examId: string
    examTitle: string
    status: AttemptStatus
    startedAt: string
    deadlineAt: string
    submittedAt: string
  }
  summary: {
    score: number
    maxScore: number
    totalQuestions: number
    correctCount: number
    incorrectCount: number
    unansweredCount: number
    violationCount?: number
    terminatedReason?: string | null
  }
  questions: (AttemptQuestion & {
    selectedOptionIndex: number | null
    selectedOptionIndices?: number[]
    correctOptionIndex: number | null
    correctOptionIndices?: number[]
    earnedCredit?: number
    isCorrect: boolean
  })[]
}

export interface AttemptHistoryItem {
  id: string
  status: AttemptStatus
  startedAt: string
  deadlineAt: string
  submittedAt: string | null
  cancelledAt: string | null
  score: number | null
  totalQuestions: number
  correctCount: number | null
  incorrectCount: number | null
  exam: { id: string; title: string }
  maxScore: number
  expired: boolean
}

export interface AttemptHistoryResponse {
  items: AttemptHistoryItem[]
  meta: { page: number; limit: number; total: number; totalPages: number }
}

export const attemptsApi = {
  async start(examId: string, accessCode?: string): Promise<AttemptSession> {
    const trimmed = accessCode?.trim()
    return (
      await api.post<AttemptSession>(
        `/exams/${examId}/attempts`,
        trimmed ? { accessCode: trimmed } : {},
      )
    ).data
  },

  async saveAnswer(
    attemptId: string,
    questionId: string,
    selection: number | number[],
  ) {
    const body = Array.isArray(selection)
      ? { selectedOptionIndices: selection }
      : { selectedOptionIndex: selection }
    return (
      await api.put<{
        questionId: string
        selectedOptionIndex: number
        selectedOptionIndices?: number[]
        savedAt: string
      }>(`/attempts/${attemptId}/answers/${questionId}`, body)
    ).data
  },

  async submit(id: string): Promise<AttemptResult> {
    return (await api.post<AttemptResult>(`/attempts/${id}/submit`)).data
  },

  async result(id: string, signal?: AbortSignal): Promise<AttemptResult> {
    return (await api.get<AttemptResult>(`/attempts/${id}/result`, { signal })).data
  },

  async cancel(id: string): Promise<void> {
    await api.delete(`/attempts/${id}`)
  },

  async history(
    params: { page?: number; limit?: number; examId?: string; status?: AttemptStatus } = {},
    signal?: AbortSignal,
  ): Promise<AttemptHistoryResponse> {
    return (await api.get<AttemptHistoryResponse>('/attempts', { params, signal })).data
  },

  async recordViolation(
    attemptId: string,
    type: ViolationType,
    detail?: string,
  ): Promise<RecordViolationResponse> {
    return (
      await api.post<RecordViolationResponse>(`/attempts/${attemptId}/violations`, {
        type,
        detail,
      })
    ).data
  },

  async getViolations(
    attemptId: string,
    signal?: AbortSignal,
  ): Promise<{ attemptId: string; violations: AttemptViolation[] }> {
    return (
      await api.get<{ attemptId: string; violations: AttemptViolation[] }>(
        `/attempts/${attemptId}/violations`,
        { signal },
      )
    ).data
  },
}

export function isAccessCodeError(error: unknown): boolean {
  if (!axios.isAxiosError<{ message?: string | string[] }>(error)) return false
  const rawMessage = error.response?.data?.message
  const message = Array.isArray(rawMessage) ? rawMessage.join(' ') : rawMessage ?? ''
  return /access code/i.test(message)
}

export function getAttemptErrorMessage(error: unknown): string {
  if (axios.isAxiosError<{ message?: string | string[] }>(error)) {
    const rawMessage = error.response?.data?.message
    const message = Array.isArray(rawMessage) ? rawMessage.join(' ') : rawMessage
    const messages: Record<string, string> = {
      'Exam not found': 'Không tìm thấy đề thi này.',
      'Exam is closed': 'Đề thi đã đóng.',
      'Exam is not open yet': 'Đề thi chưa đến thời gian mở.',
      'Exam has no questions': 'Đề thi chưa có câu hỏi.',
      'Invalid or missing exam access code': 'Mã truy cập đề thi không đúng hoặc bị thiếu.',
      'Access code is required': 'Vui lòng nhập mã truy cập đề thi.',
      'Invalid access code': 'Mã truy cập đề thi không chính xác.',
      'Attempt not found': 'Không tìm thấy bài làm của bạn.',
      'Question not found in this exam': 'Câu hỏi không thuộc đề thi này.',
      'Attempt is not in progress': 'Bài làm đã kết thúc. Hãy kiểm tra lịch sử.',
      'Attempt has already been submitted': 'Bài làm đã được nộp.',
      'Attempt has not been submitted yet': 'Bài làm chưa được nộp.',
      'Attempt was cancelled': 'Bài làm đã được hủy.',
      'Cancelled attempts have no graded result': 'Bài làm đã được hủy nên không có điểm.',
      'Cancelled attempts cannot be submitted': 'Bài làm đã được hủy và không thể nộp.',
      'Attempt is no longer in progress': 'Bài làm đã kết thúc. Hãy kiểm tra lịch sử.',
      'Attempt is no longer active': 'Lượt thi này đã kết thúc hoặc đã hết giờ.',
      'Time is over for this attempt': 'Thời gian làm bài đã hết.',
      'Only in-progress attempts can be cancelled': 'Chỉ có thể hủy bài đang làm.',
      'Attempt was already submitted or cancelled': 'Bài làm đã được nộp hoặc hủy.',
      'Question not found in exam': 'Câu hỏi không thuộc đề thi này.',
      'Selected option does not exist': 'Đáp án không hợp lệ. Hãy tải lại bài.',
      'Single-choice question accepts only one selected option':
        'Câu hỏi một đáp án chỉ cho phép chọn đúng một phương án.',
      'Time is over': 'Thời gian làm bài đã hết.',
      'Attempt changed concurrently. Please retry the operation':
        'Bài đang được cập nhật ở một yêu cầu khác. Bạn hãy thử lại.',
    }
    if (message && messages[message]) return messages[message]
    if (typeof message === 'string' && /^Maximum attempts reached/i.test(message)) {
      return `Bạn đã sử dụng hết số lần làm bài cho phép cho đề thi này.`
    }
    if (typeof message === 'string' && /[à-ỹÀ-Ỹ]/.test(message)) return message
    if (error.response?.status === 404) return 'Không tìm thấy đề thi hoặc bài làm của bạn.'
    if (error.response?.status === 409) {
      return 'Bài làm đã thay đổi hoặc đã hết lượt/hết thời gian. Hãy kiểm tra lại lịch sử.'
    }
  }
  return getApiErrorMessage(error)
}
