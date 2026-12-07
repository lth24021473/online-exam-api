import { useEffect, useState } from 'react'
import { attemptsApi } from '../api/attempts'
import type { AttemptViolation, ViolationType } from '../api/attempts'
import { getApiErrorMessage } from '../api/axios'
import type { ExamStudentResult } from '../api/manager-exams'
import { formatDate } from '../utils/date'
import './CheatTimelineModal.css'

const VIOLATION_TITLE_MAP: Record<ViolationType, string> = {
  TAB_SWITCH: 'Chuyển tab hoặc rời giao diện thi',
  FULLSCREEN_EXIT: 'Thoát chế độ toàn màn hình',
  DEVTOOLS_OPEN: 'Thao tác mở công cụ DevTools (F12)',
  CLIPBOARD_ACTION: 'Thao tác sao chép / dán phím tắt',
  MULTIPLE_FACES: 'Phát hiện nhiều khuôn mặt trước camera',
  NO_FACE_DETECTED: 'Không phát hiện khuôn mặt thí sinh',
}

interface CheatTimelineModalProps {
  isOpen: boolean
  attempt: ExamStudentResult | null
  maxViolations?: number
  onClose: () => void
}

export default function CheatTimelineModal({
  isOpen,
  attempt,
  maxViolations = 3,
  onClose,
}: CheatTimelineModalProps) {
  const [fetched, setFetched] = useState<{
    attemptId: string
    violations?: AttemptViolation[]
    error?: string
  } | null>(null)

  const attemptId = attempt?.id ?? ''
  const hasInlineViolations = Array.isArray(attempt?.violations)

  useEffect(() => {
    if (!isOpen || !attemptId || hasInlineViolations) return
    const controller = new AbortController()
    attemptsApi
      .getViolations(attemptId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setFetched({ attemptId, violations: res.violations })
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setFetched({ attemptId, error: getApiErrorMessage(error) })
        }
      })
    return () => controller.abort()
  }, [isOpen, attemptId, hasInlineViolations])

  if (!isOpen || !attempt) return null

  const loading = !hasInlineViolations && fetched?.attemptId !== attemptId
  const loadError = !hasInlineViolations && fetched?.attemptId === attemptId ? fetched.error : undefined
  const violations = hasInlineViolations
    ? (attempt.violations ?? [])
    : fetched?.attemptId === attemptId
      ? (fetched.violations ?? [])
      : []

  const count = attempt.violationCount ?? violations.length
  const isSuspended =
    attempt.terminatedReason === 'EXCEEDED_VIOLATIONS' || count >= maxViolations
  const studentName = attempt.user?.fullName || attempt.fullName || 'Thí sinh'
  const studentEmail = attempt.user?.email || attempt.email

  return (
    <div className="exam-dialog-backdrop cheat-timeline-backdrop">
      <section
        className="exam-panel exam-confirm cheat-timeline-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cheat-timeline-title"
      >
        <div className="cheat-timeline-header">
          <div>
            <h2
              id="cheat-timeline-title"
              className="proctoring-badge-warning"
              style={{ margin: '0 0 8px', display: 'inline-block' }}
            >
              NHẬT KÝ GIÁM SÁT
            </h2>
            <p className="cheat-timeline-student">
              Học sinh: <strong>{studentName}</strong>
              {studentEmail ? ` (${studentEmail})` : ''}
            </p>
          </div>
          <button type="button" className="manager-text-button" onClick={onClose}>
            Đóng
          </button>
        </div>

        <div className="cheat-timeline-summary">
          <div>
            <span>Tổng số vi phạm</span>
            <strong>
              {count} / {maxViolations}
            </strong>
          </div>
          <div>
            <span>Mức độ rủi ro</span>
            <strong
              className={
                count === 0
                  ? 'risk-text-low'
                  : count >= maxViolations || isSuspended
                    ? 'risk-text-high'
                    : 'risk-text-medium'
              }
            >
              {count === 0
                ? 'An toàn'
                : count >= maxViolations || isSuspended
                  ? 'Nguy cơ cao'
                  : 'Đáng ngờ'}
            </strong>
          </div>
          <div>
            <span>Trạng thái kết thúc</span>
            <strong>
              {attempt.terminatedReason === 'EXCEEDED_VIOLATIONS'
                ? 'Bị hệ thống đình chỉ'
                : attempt.terminatedReason === 'TIME_EXPIRED'
                  ? 'Hết giờ làm bài'
                  : attempt.status === 'IN_PROGRESS'
                    ? 'Đang làm bài'
                    : attempt.status === 'CANCELLED'
                      ? 'Đã hủy'
                      : 'Nộp bài bình thường'}
            </strong>
          </div>
        </div>

        <div className="cheat-timeline-content">
          <h3>Chi tiết từng sự kiện vi phạm ({violations.length})</h3>
          {loading ? (
            <p className="cheat-timeline-empty" role="status">
              Đang tải nhật ký vi phạm…
            </p>
          ) : loadError ? (
            <p className="form-error" role="alert">
              {loadError}
            </p>
          ) : violations.length === 0 ? (
            <p className="cheat-timeline-empty">
              Không có sự kiện vi phạm nào được ghi nhận trong lượt thi này.
            </p>
          ) : (
            <ol className="cheat-timeline-list">
              {violations.map((item, index) => (
                <li key={item.id} className="cheat-timeline-item">
                  <div className="cheat-timeline-marker">{index + 1}</div>
                  <div className="cheat-timeline-body">
                    <div className="cheat-timeline-top">
                      <strong className="cheat-timeline-type">
                        {VIOLATION_TITLE_MAP[item.type] ?? item.type}
                      </strong>
                      <time className="cheat-timeline-time">{formatDate(item.createdAt)}</time>
                    </div>
                    {item.detail && <p className="cheat-timeline-detail">{item.detail}</p>}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>

        <div className="cheat-timeline-actions">
          <button
            type="button"
            className="button button-secondary button-inline"
            onClick={onClose}
          >
            Đóng nhật ký
          </button>
        </div>
      </section>
    </div>
  )
}
