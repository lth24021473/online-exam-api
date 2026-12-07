import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Clock3, ListChecks, LockKeyhole } from 'lucide-react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { questionTypeLabels } from '../api/attempts'
import { examStatusLabels, getManagerErrorMessage, managerExamsApi } from '../api/manager-exams'
import type {
  ExamPayload,
  ManagerExam,
  ManagerQuestion,
  QuestionPayload,
} from '../api/manager-exams'
import ManagerExamForm from '../components/ManagerExamForm'
import ManagerQuestionForm from '../components/ManagerQuestionForm'
import RichContent from '../components/RichContent'
import { useAutoDismissNotice } from '../hooks/useAutoDismissNotice'
import './ManagerExams.css'
import './ManagerExamDetailPage.css'

type Confirmation = {
  action: 'publish' | 'close' | 'reopen' | 'deleteExam' | 'deleteQuestion'
  question?: ManagerQuestion
}

const confirmLabels = {
  publish: {
    title: 'Mở đề thi?',
    button: 'Xác nhận mở đề',
    description: 'Học sinh có thể bắt đầu làm bài. Sau khi mở, nội dung đề và đáp án sẽ được khóa.',
  },
  close: {
    title: 'Đóng đề thi?',
    button: 'Xác nhận đóng đề',
    description:
      'Học sinh không thể bắt đầu lượt mới. Các bài đang làm và kết quả vẫn được giữ.',
  },
  reopen: {
    title: 'Mở lại đề thi?',
    button: 'Xác nhận mở lại đề',
    description:
      'Đề thi sẽ được chuyển lại sang trạng thái mở. Toàn bộ bài làm và kết quả trước đó của học sinh vẫn được giữ nguyên.',
  },
  deleteExam: {
    title: 'Xóa hẳn đề thi?',
    button: 'Xác nhận xóa đề',
    description:
      'Đề thi, câu hỏi, đáp án và toàn bộ bài làm, kết quả học sinh của đề này sẽ bị xóa vĩnh viễn. Thao tác này không thể hoàn tác.',
  },
  deleteQuestion: {
    title: 'Xóa câu hỏi?',
    button: 'Xác nhận xóa câu hỏi',
    description: 'Câu hỏi và các đáp án sẽ bị xóa khỏi đề bản nháp.',
  },
}

function isQuestionValidForPublish(question: ManagerQuestion): boolean {
  const type = question.type ?? 'SINGLE_CHOICE'
  const options = question.options ?? []
  if (options.some((opt) => !opt.content.trim())) return false
  const correctCount = options.filter((opt) => opt.isCorrect).length
  if (type === 'TRUE_FALSE') return options.length === 2 && correctCount === 1
  if (type === 'MULTIPLE_CHOICE') return options.length >= 2 && correctCount >= 1
  return options.length >= 2 && correctCount === 1
}

export default function ManagerExamDetailPage() {
  const { examId = '' } = useParams()
  return <ManagerExamDetailContent key={examId} examId={examId} />
}

function ManagerExamDetailContent({ examId }: { examId: string }) {
  const navigate = useNavigate()
  const location = useLocation()
  const [revision, setRevision] = useState(0)
  const [loaded, setLoaded] = useState<{ id: string; exam?: ManagerExam; error?: string } | null>(
    null,
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useAutoDismissNotice(
    typeof location.state?.notice === 'string' ? location.state.notice : '',
  )
  const [editing, setEditing] = useState<ManagerQuestion | null>(null)
  const [editingSettings, setEditingSettings] = useState(false)
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const lock = useRef(false)
  const dialog = useRef<HTMLElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const controller = new AbortController()
    managerExamsApi
      .detail(examId, controller.signal)
      .then((exam) => {
        if (!controller.signal.aborted) setLoaded({ id: examId, exam })
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) {
          setLoaded({ id: examId, error: getManagerErrorMessage(failure) })
        }
      })
    return () => controller.abort()
  }, [examId, revision])

  useEffect(() => {
    if (!confirmation) return
    const previous = document.activeElement
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    cancelButton.current?.focus()
    return () => {
      document.body.style.overflow = previousOverflow
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
    }
  }, [confirmation])

  useEffect(() => {
    if (confirmation && busy) dialog.current?.focus()
  }, [confirmation, busy])

  const current = loaded?.id === examId ? loaded : null
  const exam = current?.exam
  const questions = [...(exam?.questions ?? [])].sort(
    (left, right) => left.position - right.position,
  )
  const editable = exam?.status === 'DRAFT'
  const nextPosition = Math.max(0, ...questions.map((question) => question.position)) + 1
  const publishable = questions.length > 0 && questions.every(isQuestionValidForPublish)
  const locked = busy || Boolean(confirmation)

  function updateExam(change: Partial<ManagerExam>) {
    setLoaded((previous) =>
      previous?.exam && previous.id === examId
        ? { ...previous, exam: { ...previous.exam, ...change } }
        : previous,
    )
  }

  function clearFeedback() {
    setError('')
    setNotice('')
  }

  async function mutate(work: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    clearFeedback()
    try {
      await work()
    } catch (failure) {
      setError(getManagerErrorMessage(failure))
    } finally {
      lock.current = false
      setBusy(false)
      setConfirmation(null)
    }
  }

  async function saveMetadata(payload: ExamPayload) {
    await mutate(async () => {
      const result = await managerExamsApi.update(examId, payload)
      updateExam({ ...result, questions })
      setNotice('Đã lưu thông tin đề thi.')
    })
  }

  async function saveQuestion(payload: QuestionPayload) {
    await mutate(async () => {
      const result = editing
        ? await managerExamsApi.updateQuestion(examId, editing.id, payload)
        : await managerExamsApi.createQuestion(examId, payload)
      const updated = editing
        ? questions.map((question) => (question.id === result.id ? result : question))
        : [...questions, result]
      updateExam({ questions: updated, totalQuestions: updated.length })
      setEditing(null)
      setNotice('Đã lưu câu hỏi.')
    })
  }

  async function confirmAction() {
    if (!confirmation) return
    await mutate(async () => {
      if (confirmation.action === 'deleteExam') {
        await managerExamsApi.remove(examId)
        navigate('/manage/exams', { replace: true, state: { notice: 'Đã xóa hẳn đề thi.' } })
        return
      }
      if (confirmation.action === 'deleteQuestion' && confirmation.question) {
        await managerExamsApi.removeQuestion(examId, confirmation.question.id)
        const updated = questions.filter((question) => question.id !== confirmation.question?.id)
        updateExam({ questions: updated, totalQuestions: updated.length })
        if (editing?.id === confirmation.question.id) setEditing(null)
        setNotice('Đã xóa câu hỏi.')
        return
      }
      if (confirmation.action === 'reopen') {
        const result = await managerExamsApi.reopen(examId)
        updateExam({ ...result, questions })
        setEditing(null)
        setNotice('Đã mở lại đề thi.')
        return
      }
      const result =
        confirmation.action === 'publish'
          ? await managerExamsApi.publish(examId)
          : await managerExamsApi.close(examId)
      updateExam({ ...result, questions })
      setEditing(null)
      setNotice(confirmation.action === 'publish' ? 'Đã mở đề thi.' : 'Đã đóng đề thi.')
    })
  }

  function refresh() {
    setLoaded(null)
    clearFeedback()
    setEditing(null)
    setRevision((value) => value + 1)
  }

  return (
    <div className="exam-page manager-page manager-detail-page">
      <div className="manager-detail-content" inert={Boolean(confirmation)}>
        <Link className="exam-back-link" to="/manage/exams">
          <ArrowLeft size={16} aria-hidden="true" />
          Quản lý đề thi
        </Link>
        {notice && (
          <p className="form-success" role="status">
            {notice}
          </p>
        )}
        {!current ? (
          <p className="exam-panel" role="status">
            Đang tải đề thi…
          </p>
        ) : current.error ? (
          <section className="exam-panel">
            <p className="form-error" role="alert">
              {current.error}
            </p>
            <button className="button button-primary button-inline" onClick={refresh}>
              Thử lại
            </button>
          </section>
        ) : (
          exam && (
            <>
              <header className="exam-page-heading manager-detail-heading">
                <div className="manager-detail-title">
                  <div className="manager-detail-meta">
                    <span className="exam-badge">{examStatusLabels[exam.status]}</span>
                    {exam.accessCode && (
                      <span className="exam-badge exam-badge-info">
                        <LockKeyhole size={12} aria-hidden="true" /> Mã vào thi: {exam.accessCode}
                      </span>
                    )}
                    <span>
                      <Clock3 size={15} aria-hidden="true" />
                      {exam.durationMinutes} phút
                    </span>
                    <span>
                      <ListChecks size={15} aria-hidden="true" />
                      {questions.length} câu hỏi
                    </span>
                    <span>Tối đa {exam.maxAttempts ?? 1} lần làm</span>
                  </div>
                  <h1>{exam.title}</h1>
                  <p className="manager-detail-code">
                    Mã đề: <span className="manager-exam-code">{exam.id}</span>
                  </p>
                </div>
                <div
                  className="exam-actions manager-status-actions manager-detail-actions"
                  role="group"
                  aria-label="Thao tác đề thi"
                >
                  {editable && (
                    <button
                      className="button button-primary button-inline"
                      disabled={locked || !publishable}
                      onClick={() => setConfirmation({ action: 'publish' })}
                    >
                      Mở đề thi
                    </button>
                  )}
                  {exam.status === 'PUBLISHED' && (
                    <button
                      className="button button-primary button-inline"
                      disabled={locked}
                      onClick={() => setConfirmation({ action: 'close' })}
                    >
                      Đóng đề thi
                    </button>
                  )}
                  {exam.status === 'CLOSED' && (
                    <button
                      className="button button-primary button-inline"
                      disabled={locked}
                      onClick={() => setConfirmation({ action: 'reopen' })}
                    >
                      Mở lại đề thi
                    </button>
                  )}
                  <Link
                    className="button button-secondary button-inline"
                    to={`/manage/exams/${examId}/results`}
                  >
                    Kết quả học sinh
                  </Link>
                  <button
                    className="button button-secondary button-inline"
                    disabled={locked}
                    onClick={refresh}
                  >
                    Tải lại đề
                  </button>
                  <button
                    className="button button-danger button-inline"
                    disabled={locked}
                    onClick={() => setConfirmation({ action: 'deleteExam' })}
                  >
                    Xóa hẳn đề
                  </button>
                </div>
              </header>

              {error && (
                <p className="form-error" role="alert">
                  {error}
                </p>
              )}
              {editable && !publishable && (
                <p className="exam-muted">
                  Thêm ít nhất một câu hỏi hợp lệ theo đúng loại câu hỏi và đáp án đúng để mở đề
                  thi.
                </p>
              )}

              <section className="exam-panel manager-detail-info" aria-labelledby="manager-info-title">
                <div className="manager-info-heading">
                  <h2 id="manager-info-title">Thông tin đề thi</h2>
                  {!editable && <span className="exam-muted">Nội dung câu hỏi đã khóa chỉnh sửa.</span>}
                </div>
                {editable ? (
                  <ManagerExamForm
                    key={exam.id}
                    initial={{
                      title: exam.title,
                      description: exam.description ?? '',
                      instructions: exam.instructions ?? '',
                      durationMinutes: exam.durationMinutes,
                      opensAt: exam.opensAt,
                      closesAt: exam.closesAt,
                      maxAttempts: exam.maxAttempts,
                      accessCode: exam.accessCode ?? '',
                    }}
                    busy={locked}
                    submitLabel="Lưu thông tin đề"
                    onSubmit={saveMetadata}
                  />
                ) : editingSettings ? (
                  <div>
                    <ManagerExamForm
                      key={`${exam.id}:settings`}
                      initial={{
                        title: exam.title,
                        description: exam.description ?? '',
                        instructions: exam.instructions ?? '',
                        durationMinutes: exam.durationMinutes,
                        opensAt: exam.opensAt,
                        closesAt: exam.closesAt,
                        maxAttempts: exam.maxAttempts,
                        accessCode: exam.accessCode ?? '',
                      }}
                      busy={locked}
                      canEditDuration={false}
                      submitLabel="Lưu cài đặt"
                      onSubmit={async (payload) => {
                        await saveMetadata(payload)
                        setEditingSettings(false)
                      }}
                    />
                    <div className="exam-actions" style={{ marginTop: '12px' }}>
                      <button
                        type="button"
                        className="button button-secondary button-inline"
                        disabled={locked}
                        onClick={() => setEditingSettings(false)}
                      >
                        Hủy sửa
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <dl className="manager-metadata-summary">
                      <div>
                        <dt>Mô tả</dt>
                        <dd>{exam.description || 'Chưa có mô tả.'}</dd>
                      </div>
                      {exam.instructions && (
                        <div>
                          <dt>Hướng dẫn</dt>
                          <dd>{exam.instructions}</dd>
                        </div>
                      )}
                      <div>
                        <dt>Số lần làm tối đa</dt>
                        <dd>{exam.maxAttempts ?? 1} lần</dd>
                      </div>
                      <div>
                        <dt>Mã truy cập</dt>
                        <dd>{exam.accessCode || 'Không yêu cầu'}</dd>
                      </div>
                      {exam.opensAt && (
                        <div>
                          <dt>Thời gian mở tự động</dt>
                          <dd>{new Date(exam.opensAt).toLocaleString('vi-VN')}</dd>
                        </div>
                      )}
                      {exam.closesAt && (
                        <div>
                          <dt>Thời gian đóng tự động</dt>
                          <dd>{new Date(exam.closesAt).toLocaleString('vi-VN')}</dd>
                        </div>
                      )}
                    </dl>
                    <div className="exam-actions" style={{ marginTop: '14px' }}>
                      <button
                        type="button"
                        className="button button-secondary button-inline"
                        disabled={locked}
                        onClick={() => setEditingSettings(true)}
                      >
                        Sửa lịch thi, mã truy cập & số lần làm
                      </button>
                    </div>
                  </>
                )}
              </section>

              <section className="manager-question-list" aria-label="Danh sách câu hỏi">
                <h2>Câu hỏi ({questions.length})</h2>
                {questions.length === 0 && (
                  <p className="exam-panel">Chưa có câu hỏi. Soạn câu đầu tiên ở bên dưới.</p>
                )}
                {questions.map((question) => {
                  const qType = question.type ?? 'SINGLE_CHOICE'
                  return (
                    <article className="exam-panel manager-question-card" key={question.id}>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '10px',
                          flexWrap: 'wrap',
                          marginBottom: '8px',
                        }}
                      >
                        <h3 style={{ margin: 0 }}>Câu {question.position}</h3>
                        <span className="exam-badge exam-badge-neutral">
                          {questionTypeLabels[qType]}
                        </span>
                      </div>
                      <RichContent content={question.content} />
                      <ol>
                        {[...question.options]
                          .sort((left, right) => left.position - right.position)
                          .map((option) => (
                            <li
                              key={option.id}
                              className={option.isCorrect ? 'manager-correct-answer' : ''}
                            >
                              <RichContent content={option.content} inline />
                              {option.isCorrect && (
                                <span className="manager-correct-pill">Đáp án đúng</span>
                              )}
                            </li>
                          ))}
                      </ol>
                      {editable && (
                        <div className="exam-actions">
                          <button
                            className="button button-secondary button-inline"
                            aria-label={`Sửa câu hỏi ${question.position}`}
                            disabled={locked}
                            onClick={() => {
                              setEditing(question)
                              clearFeedback()
                            }}
                          >
                            Sửa câu hỏi
                          </button>
                          <button
                            className="button button-danger button-inline"
                            aria-label={`Xóa câu hỏi ${question.position}`}
                            disabled={locked}
                            onClick={() => setConfirmation({ action: 'deleteQuestion', question })}
                          >
                            Xóa câu hỏi
                          </button>
                        </div>
                      )}
                    </article>
                  )
                })}
              </section>

              {editable && (
                <ManagerQuestionForm
                  key={`${editing?.id ?? 'new'}:${nextPosition}`}
                  question={editing ?? undefined}
                  nextPosition={nextPosition}
                  usedPositions={questions
                    .filter((question) => question.id !== editing?.id)
                    .map((question) => question.position)}
                  busy={locked}
                  onSave={saveQuestion}
                  onCancel={() => setEditing(null)}
                />
              )}
            </>
          )
        )}
      </div>

      {confirmation && (
        <div className="exam-dialog-backdrop">
          <section
            ref={dialog}
            tabIndex={-1}
            className="exam-panel exam-confirm"
            role="dialog"
            aria-modal="true"
            aria-labelledby="manager-confirm-title"
            aria-describedby="manager-confirm-description"
            aria-busy={busy}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !busy) setConfirmation(null)
              if (event.key !== 'Tab') return
              const buttons = dialog.current?.querySelectorAll<HTMLButtonElement>(
                'button:not(:disabled)',
              )
              if (!buttons?.length) {
                event.preventDefault()
                return
              }
              const first = buttons[0]
              const last = buttons[buttons.length - 1]
              if (event.shiftKey && document.activeElement === first) {
                event.preventDefault()
                last.focus()
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault()
                first.focus()
              }
            }}
          >
            <h2 id="manager-confirm-title">{confirmLabels[confirmation.action].title}</h2>
            <p id="manager-confirm-description">
              {confirmLabels[confirmation.action].description}
            </p>
            {confirmation.action === 'deleteExam' && exam && (
              <p className="manager-delete-title">{exam.title}</p>
            )}
            {confirmation.question && (
              <p>
                Câu {confirmation.question.position}: {confirmation.question.content}
              </p>
            )}
            <div className="exam-actions">
              <button
                ref={cancelButton}
                className="button button-secondary button-inline"
                disabled={busy}
                onClick={() => setConfirmation(null)}
              >
                Hủy
              </button>
              <button
                className={`button button-inline ${
                  confirmation.action === 'deleteExam' || confirmation.action === 'deleteQuestion'
                    ? 'button-danger'
                    : 'button-primary'
                }`}
                disabled={busy}
                onClick={() => {
                  void confirmAction()
                }}
              >
                {busy ? 'Đang xử lý…' : confirmLabels[confirmation.action].button}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
