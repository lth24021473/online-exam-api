import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { FormEvent } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Clock3,
  CloudUpload,
  LoaderCircle,
  LockKeyhole,
  WifiOff,
} from 'lucide-react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { questionTypeLabels } from '../api/attempts'
import { useAuth } from '../auth/useAuth'
import { useExamAttempt } from '../attempts/useExamAttempt'
import type { AttemptController } from '../attempts/useExamAttempt'
import { useExamProctoring } from '../attempts/useExamProctoring'
import ProctoringWarningModal from '../components/ProctoringWarningModal'
import RichContent from '../components/RichContent'

function formatRemaining(milliseconds: number) {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

const ExamCountdownTimer = memo(function ExamCountdownTimer({
  controller,
  deadlineAt,
}: {
  controller: AttemptController
  deadlineAt: string
}) {
  const now = useSyncExternalStore(controller.subscribeClock, controller.getNowSnapshot)
  const remaining = Date.parse(deadlineAt) - now
  return (
    <div
      className={`exam-summary-stat exam-sidebar-timer${remaining <= 60_000 ? ' exam-timer-urgent' : ''}`}
    >
      <span>Thời gian còn lại</span>
      <time
        aria-label="Thời gian còn lại"
        dateTime={`PT${Math.max(0, Math.ceil(remaining / 1000))}S`}
      >
        {formatRemaining(remaining)}
      </time>
    </div>
  )
})

function readReviewMarks(key: string | null): string[] {
  if (!key) return []
  try {
    const marks: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]')
    return Array.isArray(marks) ? marks.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

function exitFullscreenHelper() {
  try {
    const doc = document as unknown as {
      fullscreenElement?: Element
      webkitFullscreenElement?: Element
      mozFullScreenElement?: Element
      msFullscreenElement?: Element
      exitFullscreen?: () => Promise<void>
      webkitExitFullscreen?: () => Promise<void>
      mozCancelFullScreen?: () => Promise<void>
      msExitFullscreen?: () => Promise<void>
    }
    if (
      doc.fullscreenElement ||
      doc.webkitFullscreenElement ||
      doc.mozFullScreenElement ||
      doc.msFullscreenElement
    ) {
      if (doc.exitFullscreen) void doc.exitFullscreen().catch(() => {})
      else if (doc.webkitExitFullscreen) void doc.webkitExitFullscreen().catch(() => {})
      else if (doc.mozCancelFullScreen) void doc.mozCancelFullScreen().catch(() => {})
      else if (doc.msExitFullscreen) void doc.msExitFullscreen().catch(() => {})
    }
  } catch {
    // Ignore if not in fullscreen
  }
}

function AttemptWorkspace({
  userId,
  examId,
  initialAccessCode,
}: {
  userId: string
  examId: string
  initialAccessCode?: string
}) {
  const { state, controller } = useExamAttempt(userId, examId, initialAccessCode)
  const navigate = useNavigate()
  const [questionIndex, setQuestionIndex] = useState(0)
  const [reviewOverrides, setReviewOverrides] = useState<Record<string, string[]>>({})
  const [codeInput, setCodeInput] = useState(initialAccessCode ?? '')
  const dialogRef = useRef<HTMLElement>(null)
  const dialogTriggerRef = useRef<HTMLElement | null>(null)

  const session = state.session
  const expired = state.expired
  const isTakingActive = state.phase === 'ready' && !expired && !state.submissionPending

  const questions = useMemo(
    () => (session ? [...session.questions].sort((a, b) => a.position - b.position) : []),
    [session],
  )
  const reviewStorageKey = session ? `online-exam.review:${userId}:${session.attempt.id}` : null
  const storedReviewMarks = useMemo(() => readReviewMarks(reviewStorageKey), [reviewStorageKey])
  const reviewMarks = useMemo(
    () => (reviewStorageKey ? reviewOverrides[reviewStorageKey] ?? storedReviewMarks : []),
    [reviewStorageKey, reviewOverrides, storedReviewMarks],
  )
  const reviewMarkSet = useMemo(() => new Set(reviewMarks), [reviewMarks])
  const answeredCount = useMemo(
    () => questions.filter((question) => (state.selections[question.id]?.length ?? 0) > 0).length,
    [questions, state.selections],
  )

  const proctoring = useExamProctoring({
    attemptId: session?.attempt.id,
    enabled: session?.exam.enableProctoring ?? true,
    maxViolations: session?.exam.maxViolations ?? 3,
    initialViolationCount: session?.attempt.violationCount ?? 0,
    isActive: isTakingActive,
    onTerminate: () => {
      exitFullscreenHelper()
      document.body.classList.remove('exam-taking-fullscreen')
      void controller.forceSubmit()
    },
  })

  const toggleReview = (questionId: string) => {
    if (!reviewStorageKey) return
    const next = reviewMarks.includes(questionId)
      ? reviewMarks.filter((id) => id !== questionId)
      : [...reviewMarks, questionId]
    setReviewOverrides((marks) => ({ ...marks, [reviewStorageKey]: next }))
    try {
      sessionStorage.setItem(reviewStorageKey, JSON.stringify(next))
    } catch {
      // ignore storage errors
    }
  }

  useEffect(() => {
    if (state.completedId) {
      exitFullscreenHelper()
      document.body.classList.remove('exam-taking-fullscreen')
      navigate(`/attempts/${state.completedId}/result`, { replace: true })
    } else if (state.phase === 'cancelled') {
      exitFullscreenHelper()
      document.body.classList.remove('exam-taking-fullscreen')
      navigate('/history', { replace: true, state: { cancelled: true } })
    }
  }, [state.completedId, state.phase, navigate])

  useEffect(() => {
    if (state.phase === 'completed' || state.phase === 'cancelled') {
      exitFullscreenHelper()
      document.body.classList.remove('exam-taking-fullscreen')
    }
  }, [state.phase])

  useEffect(() => {
    return () => {
      exitFullscreenHelper()
      document.body.classList.remove('exam-taking-fullscreen')
    }
  }, [])

  const { isFullscreen, isWarningOpen, enterFullscreen } = proctoring

  useEffect(() => {
    if (isFullscreen || isWarningOpen) {
      document.body.classList.add('exam-taking-fullscreen')
    } else {
      document.body.classList.remove('exam-taking-fullscreen')
    }
    return () => {
      document.body.classList.remove('exam-taking-fullscreen')
    }
  }, [isFullscreen, isWarningOpen])

  useEffect(() => {
    if (isTakingActive && !isFullscreen) {
      void enterFullscreen()
    }
  }, [isTakingActive, isFullscreen, enterFullscreen])

  useEffect(() => {
    if (!isTakingActive || isFullscreen) return
    const tryFullscreenOnGesture = () => {
      if (!document.fullscreenElement) {
        void enterFullscreen()
      }
    }
    window.addEventListener('click', tryFullscreenOnGesture)
    window.addEventListener('keydown', tryFullscreenOnGesture)
    return () => {
      window.removeEventListener('click', tryFullscreenOnGesture)
      window.removeEventListener('keydown', tryFullscreenOnGesture)
    }
  }, [isTakingActive, isFullscreen, enterFullscreen])

  useEffect(() => {
    if (!state.dialog) return
    const previousFocus = dialogTriggerRef.current ?? document.activeElement
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') controller.closeDialog()
      if (event.key !== 'Tab') return
      const buttons = dialogRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
      if (!buttons?.length) return
      const first = buttons[0]
      const last = buttons[buttons.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus()
    }
  }, [state.dialog, controller])

  if (state.phase === 'loading') {
    return (
      <section className="exam-panel exam-loading" role="status">
        <LoaderCircle className="exam-spin" size={26} aria-hidden="true" />
        <p>Đang mở bài thi…</p>
      </section>
    )
  }

  if (state.phase === 'error' && state.accessCodeRequired) {
    function submitAccessCode(event: FormEvent<HTMLFormElement>) {
      event.preventDefault()
      if (!codeInput.trim()) return
      controller.retryWithAccessCode(codeInput)
    }

    return (
      <section className="exam-panel" style={{ maxWidth: '480px', marginInline: 'auto' }}>
        <span className="exam-badge exam-badge-info" style={{ marginBottom: '12px' }}>
          <LockKeyhole size={12} aria-hidden="true" /> Yêu cầu mã truy cập
        </span>
        <h1>Nhập mã để vào thi</h1>
        {state.error && (
          <p className="form-error" role="alert" style={{ marginBottom: '14px' }}>
            {state.error}
          </p>
        )}
        <form onSubmit={submitAccessCode} style={{ display: 'grid', gap: '12px' }}>
          <input
            type="text"
            maxLength={50}
            placeholder="Nhập mã truy cập đề thi..."
            value={codeInput}
            onChange={(event) => setCodeInput(event.target.value)}
            required
            style={{
              height: '44px',
              padding: '0 14px',
              border: '2px solid var(--border)',
              borderRadius: '2px',
              background: 'var(--surface)',
              color: 'var(--text-primary)',
            }}
          />
          <div className="exam-actions" style={{ marginTop: '4px' }}>
            <button type="submit" className="button button-primary button-inline">
              Vào làm bài
            </button>
            <Link className="button button-inline exam-button-secondary" to={`/exams/${examId}`}>
              Quay lại
            </Link>
          </div>
        </form>
      </section>
    )
  }

  if (state.phase === 'error') {
    return (
      <section className="exam-panel exam-empty">
        <AlertCircle size={30} aria-hidden="true" />
        <h1>Chưa thể mở bài thi</h1>
        <p role="alert">{state.error}</p>
        <div className="exam-actions">
          {state.allowRetry && (
            <button className="button button-primary button-inline" onClick={controller.retryLoad}>
              Thử lại
            </button>
          )}
          <Link className="button button-inline exam-button-secondary" to="/exams">
            Về danh sách đề
          </Link>
        </div>
      </section>
    )
  }

  if (!session || state.phase === 'completed' || state.phase === 'cancelled') {
    return (
      <section className="exam-panel exam-loading" role="status">
        Đang chuyển trang…
      </section>
    )
  }

  const current = questions[Math.min(questionIndex, Math.max(questions.length - 1, 0))]
  const locked = Boolean(state.busy || state.submissionPending || expired)
  const saving = Object.values(state.saveStatuses).some((status) => status === 'saving')
  const saveErrors = Object.values(state.saveStatuses).some((status) => status === 'error')
  const saveText = saving
    ? 'Đang lưu đáp án…'
    : state.pendingCount
      ? 'Có đáp án chưa lưu'
      : 'Đã lưu tất cả đáp án'

  const currentType = current?.type ?? 'SINGLE_CHOICE'
  const currentSelected = current ? (state.selections[current.id] ?? []) : []

  return (
    <div className="exam-page exam-taking">
      {!proctoring.isFullscreen && (
        <Link className="exam-back" to={`/exams/${examId}`}>
          <ArrowLeft size={16} aria-hidden="true" /> Chi tiết đề thi
        </Link>
      )}
      <section className="exam-panel exam-taking-header">
        <div className="exam-heading">
          <span className="exam-eyebrow">
            {session.resumed ? 'Tiếp tục lượt thi' : 'Bài thi của bạn'}
          </span>
          <h1>{session.exam.title}</h1>
          <p className="exam-muted">
            {session.exam.durationMinutes} phút · {session.attempt.totalQuestions} câu hỏi
          </p>
        </div>
        {(session.exam.enableProctoring ?? true) && proctoring.violationCount > 0 && (
          <div className="exam-proctoring-indicator">
            <span className="exam-proctoring-violations-tag">
              Vi phạm: {proctoring.violationCount}/{session.exam.maxViolations ?? 3}
            </span>
          </div>
        )}
      </section>

      {!state.online && (
        <div className="exam-alert exam-alert-warning" role="status">
          <WifiOff size={18} aria-hidden="true" />
          <span>
            {expired || state.submissionPending
              ? 'Mất kết nối. Bài sẽ được kiểm tra và nộp khi kết nối trở lại.'
              : 'Mất kết nối. Bạn vẫn có thể chọn đáp án; bài sẽ tự lưu khi kết nối trở lại.'}
          </span>
        </div>
      )}
      {!state.cacheAvailable && state.pendingCount > 0 && (
        <div className="exam-alert exam-alert-warning" role="status">
          Thiết bị không cho phép lưu tạm đáp án. Hãy giữ trang này mở cho đến khi đáp án được lưu.
        </div>
      )}
      {expired && (
        <div className="exam-alert exam-alert-warning" role="status">
          <Clock3 size={18} aria-hidden="true" />
          <span>
            Đã hết thời gian.{' '}
            {state.busy === 'submit'
              ? 'Đang nộp bài…'
              : 'Bài sẽ được nộp ngay khi kết nối ổn định.'}
            {state.pendingCount > 0 && ' Đáp án chưa gửi kịp sẽ không được tính.'}
          </span>
        </div>
      )}
      {state.actionError && (
        <div className="exam-alert exam-alert-error" role="alert">
          <AlertCircle size={18} aria-hidden="true" />
          <span>{state.actionError}</span>
        </div>
      )}
      {session.exam.instructions && (
        <details className="exam-panel exam-instructions">
          <summary>Hướng dẫn làm bài</summary>
          <p>{session.exam.instructions}</p>
        </details>
      )}

      <div className="exam-workspace">
        <section className="exam-panel exam-question" aria-labelledby="current-question-title">
          {current ? (
            <>
              <div className="exam-question-top">
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span className="exam-eyebrow">
                    Câu {Math.min(questionIndex + 1, questions.length)} / {questions.length}
                  </span>
                  <span className="exam-badge exam-badge-neutral">
                    {questionTypeLabels[currentType]}
                  </span>
                </div>
                <div className="exam-question-tools">
                  <span
                    className={`exam-question-save exam-save-${state.saveStatuses[current.id] ?? 'saved'}`}
                    role="status"
                  >
                    {currentSelected.length === 0
                      ? 'Chưa chọn đáp án'
                      : state.saveStatuses[current.id] === 'saved'
                        ? 'Đã lưu'
                        : state.saveStatuses[current.id] === 'saving'
                          ? 'Đang lưu…'
                          : state.saveStatuses[current.id] === 'error'
                            ? 'Lưu lỗi'
                            : 'Chờ lưu'}
                  </span>
                  <button
                    type="button"
                    className={`exam-review-toggle${reviewMarkSet.has(current.id) ? ' is-marked' : ''}`}
                    aria-pressed={reviewMarkSet.has(current.id)}
                    disabled={locked}
                    onClick={() => toggleReview(current.id)}
                  >
                    Đánh dấu xem lại
                  </button>
                </div>
              </div>

              <fieldset className="exam-options" disabled={locked}>
                <legend id="current-question-title">
                  <div style={{ marginBottom: '6px' }}>
                    Câu {Math.min(questionIndex + 1, questions.length)}.
                  </div>
                  <RichContent content={current.content} />
                </legend>
                {current.options.map((option, index) => {
                  const isChecked = currentSelected.includes(index)
                  return (
                    <label
                      key={`${current.id}:${index}`}
                      className={`exam-option${isChecked ? ' exam-option-selected' : ''}`}
                    >
                      <input
                        type={currentType === 'MULTIPLE_CHOICE' ? 'checkbox' : 'radio'}
                        name={`question-${current.id}`}
                        value={index}
                        checked={isChecked}
                        onChange={() => controller.select(current.id, index)}
                      />
                      <span className="exam-option-letter" aria-hidden="true">
                        {String.fromCharCode(65 + index)}
                      </span>
                      <span className="exam-option-body">
                        <span className="sr-only">{String.fromCharCode(65 + index)}. </span>
                        <RichContent content={option} inline />
                      </span>
                    </label>
                  )
                })}
              </fieldset>

              <div className="exam-question-pagination">
                <button
                  className="button button-inline exam-button-secondary"
                  disabled={questionIndex <= 0}
                  onClick={() => setQuestionIndex((index) => Math.max(0, index - 1))}
                >
                  Câu trước
                </button>
                <button
                  className="button button-primary button-inline"
                  disabled={questionIndex >= questions.length - 1}
                  onClick={() =>
                    setQuestionIndex((index) => Math.min(questions.length - 1, index + 1))
                  }
                >
                  Câu tiếp theo
                </button>
              </div>
            </>
          ) : (
            <p>Đề thi chưa có câu hỏi.</p>
          )}
        </section>

        <aside className="exam-panel exam-attempt-sidebar" aria-label="Tiến độ làm bài">
          <h2 className="sr-only">Tiến độ làm bài</h2>
          <div className="exam-attempt-summary">
            <div className="exam-summary-stat">
              <span>Số câu đã làm</span>
              <strong aria-label={`Đã chọn ${answeredCount}/${questions.length} câu`}>
                {answeredCount}
                <span>/{questions.length}</span>
              </strong>
            </div>
            <ExamCountdownTimer controller={controller} deadlineAt={session.attempt.deadlineAt} />
          </div>
          <progress
            className="sr-only"
            value={answeredCount}
            max={Math.max(1, questions.length)}
            aria-label="Số câu đã chọn"
          />
          <div className="exam-question-nav-scroll">
            <nav className="exam-question-nav" aria-label="Chọn câu hỏi">
              {questions.map((question, index) => {
                const isAnswered = (state.selections[question.id]?.length ?? 0) > 0
                const isMarkedForReview = reviewMarkSet.has(question.id)
                return (
                  <button
                    key={question.id}
                    className={[
                      index === questionIndex ? 'is-current' : '',
                      isAnswered ? 'is-answered' : '',
                      isMarkedForReview ? 'is-review' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    aria-label={`Câu ${index + 1}${isAnswered ? ', đã chọn' : ', chưa chọn'}${isMarkedForReview ? ', cần kiểm tra lại' : ''}`}
                    aria-current={index === questionIndex ? 'step' : undefined}
                    onClick={() => setQuestionIndex(index)}
                  >
                    {index + 1}
                  </button>
                )
              })}
            </nav>
          </div>
          <div className="exam-sidebar-submit">
            {state.submissionPending || expired ? (
              <button
                className="button button-primary button-inline"
                onClick={controller.retrySubmit}
                disabled={Boolean(state.busy)}
              >
                {state.busy === 'submit' ? 'Đang nộp bài…' : 'Kiểm tra và nộp lại'}
              </button>
            ) : (
              <button
                className="button button-primary button-inline"
                onClick={(event) => {
                  dialogTriggerRef.current = event.currentTarget
                  controller.openSubmit()
                }}
                disabled={Boolean(state.busy)}
              >
                Nộp bài
              </button>
            )}
          </div>
          <ul className="exam-question-legend" aria-label="Trạng thái câu hỏi">
            <li>
              <span className="exam-legend-dot is-answered" aria-hidden="true" />
              Câu đã làm
            </li>
            <li>
              <span className="exam-legend-dot" aria-hidden="true" />
              Câu chưa làm
            </li>
            <li>
              <span className="exam-legend-dot is-review" aria-hidden="true" />
              Câu cần kiểm tra lại
            </li>
          </ul>
          <div className="exam-sidebar-footer">
            <p className="exam-save-summary" role="status">
              {saving ? (
                <CloudUpload size={16} aria-hidden="true" />
              ) : state.pendingCount ? (
                <AlertCircle size={16} aria-hidden="true" />
              ) : (
                <CheckCircle2 size={16} aria-hidden="true" />
              )}
              {saveText}
            </p>
            {(saveErrors || (state.pendingCount > 0 && !saving)) &&
              !expired &&
              !state.submissionPending && (
                <button
                  className="exam-text-button"
                  onClick={controller.retrySave}
                  disabled={Boolean(state.busy)}
                >
                  Thử lưu lại
                </button>
              )}
            {state.pendingCount > 0 && (
              <p className="exam-muted exam-small">
                Đáp án chưa lưu được giữ tạm trên thiết bị này. Khi hết giờ, bài được chấm theo đáp
                án máy chủ đã nhận.
              </p>
            )}
            <button
              className="exam-cancel-action"
              onClick={(event) => {
                dialogTriggerRef.current = event.currentTarget
                controller.openCancel()
              }}
              disabled={locked}
            >
              Hủy bài
            </button>
          </div>
        </aside>
      </div>

      {state.dialog && (
        <div className="exam-dialog-backdrop">
          <section
            ref={dialogRef}
            className="exam-panel exam-confirm"
            role="dialog"
            aria-modal="true"
            aria-labelledby="attempt-confirm-title"
          >
            <h2 id="attempt-confirm-title">
              {state.dialog === 'submit' ? 'Nộp bài thi?' : 'Hủy lượt thi?'}
            </h2>
            <p>
              {state.dialog === 'submit'
                ? `Bạn đã chọn ${answeredCount}/${questions.length} câu. Sau khi nộp, bạn không thể đổi đáp án.`
                : 'Lượt thi này sẽ kết thúc và không được chấm điểm. Bạn có thể bắt đầu lượt mới sau đó.'}
            </p>
            {state.dialog === 'submit' && state.pendingCount > 0 && (
              <p className="exam-muted">
                Hệ thống sẽ lưu {state.pendingCount} đáp án đang chờ trước khi nộp.
              </p>
            )}
            <div className="exam-actions">
              <button
                autoFocus
                className="button button-inline exam-button-secondary"
                onClick={controller.closeDialog}
                disabled={Boolean(state.busy)}
              >
                Tiếp tục làm bài
              </button>
              <button
                className="button button-primary button-inline"
                onClick={async () => {
                  exitFullscreenHelper()
                  document.body.classList.remove('exam-taking-fullscreen')
                  if (state.dialog === 'submit') await controller.confirmSubmit()
                  else await controller.confirmCancel()
                }}
                disabled={Boolean(state.busy)}
              >
                {state.busy === 'cancel'
                  ? 'Đang hủy bài…'
                  : state.dialog === 'submit'
                    ? 'Xác nhận nộp bài'
                    : 'Xác nhận hủy bài'}
              </button>
            </div>
          </section>
        </div>
      )}

      <ProctoringWarningModal
        isOpen={proctoring.isWarningOpen}
        isTerminated={proctoring.isTerminated}
        violation={proctoring.latestViolation}
        maxViolations={session.exam.maxViolations ?? 3}
        onDismiss={async () => {
          if (proctoring.isTerminated) {
            exitFullscreenHelper()
            document.body.classList.remove('exam-taking-fullscreen')
            void controller.forceSubmit()
          } else {
            await proctoring.enterFullscreen()
            proctoring.dismissWarning()
          }
        }}
      />
    </div>
  )
}

export default function TakeExamPage() {
  const { examId } = useParams()
  const { user } = useAuth()
  const location = useLocation()
  const state = location.state as { accessCode?: string } | null
  if (!user || !examId) return null
  return (
    <AttemptWorkspace
      key={`${user.id}:${examId}`}
      userId={user.id}
      examId={examId}
      initialAccessCode={state?.accessCode}
    />
  )
}
