import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import type { QuestionType } from '../api/attempts'
import { questionTypeLabels } from '../api/attempts'
import type { ExamPayload, QuestionPayload } from '../api/manager-exams'
import RichContent from './RichContent'
import './ManagerCreateExamForm.css'

export interface ManagerCreateExamPayload {
  exam: ExamPayload
  questions: QuestionPayload[]
}

interface DraftOption {
  id: number
  content: string
}

interface DraftQuestion {
  id: number
  type: QuestionType
  content: string
  options: DraftOption[]
  correctOptionIds: number[]
  preview: boolean
}

interface ValidationError {
  fieldId: string
  message: string
}

export default function ManagerCreateExamForm({
  busy,
  error,
  creationBlocked = false,
  classroomId,
  onCreate,
}: {
  busy: boolean
  error: string
  creationBlocked?: boolean
  classroomId?: string
  onCreate: (payload: ManagerCreateExamPayload) => Promise<void>
}) {
  const formId = useId()
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [minutes, setMinutes] = useState('15')
  const [opensAt, setOpensAt] = useState('')
  const [closesAt, setClosesAt] = useState('')
  const [maxAttempts, setMaxAttempts] = useState('1')
  const [accessCode, setAccessCode] = useState('')
  const [enableProctoring, setEnableProctoring] = useState(true)
  const [maxViolations, setMaxViolations] = useState('3')
  const [questions, setQuestions] = useState<DraftQuestion[]>([
    {
      id: 1,
      type: 'SINGLE_CHOICE',
      content: '',
      correctOptionIds: [],
      preview: false,
      options: [2, 3, 4, 5].map((id) => ({ id, content: '' })),
    },
  ])
  const [validation, setValidation] = useState<ValidationError | null>(null)
  const [submissionError, setSubmissionError] = useState('')
  const [confirmation, setConfirmation] = useState<ManagerCreateExamPayload | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const nextId = useRef(6)
  const submitLock = useRef(false)
  const dialog = useRef<HTMLElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const createButton = useRef<HTMLButtonElement>(null)
  const locked = busy || submitting
  const validationId = `${formId}-validation`
  const titleId = `${formId}-title`
  const durationId = `${formId}-duration`

  useEffect(() => {
    if (!confirmation) return
    const trigger = createButton.current
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    cancelButton.current?.focus()
    return () => {
      document.body.style.overflow = previousOverflow
      if (trigger?.isConnected) trigger.focus()
    }
  }, [confirmation])

  function editQuestion(id: number, change: (question: DraftQuestion) => DraftQuestion) {
    setQuestions((current) =>
      current.map((question) => (question.id === id ? change(question) : question)),
    )
    setValidation(null)
    setSubmissionError('')
  }

  function changeQuestionType(questionId: number, nextType: QuestionType) {
    editQuestion(questionId, (q) => {
      if (nextType === 'TRUE_FALSE') {
        const twoOpts =
          q.options.length === 2 && (q.options[0].content.trim() || q.options[1].content.trim())
            ? q.options
            : [
                { id: nextId.current++, content: 'Đúng' },
                { id: nextId.current++, content: 'Sai' },
              ]
        const kept = q.correctOptionIds.find((id) => twoOpts.some((o) => o.id === id))
        return {
          ...q,
          type: nextType,
          options: twoOpts,
          correctOptionIds: kept !== undefined ? [kept] : [twoOpts[0].id],
        }
      }
      if (nextType === 'SINGLE_CHOICE') {
        return {
          ...q,
          type: nextType,
          correctOptionIds: q.correctOptionIds.length > 0 ? [q.correctOptionIds[0]] : [],
        }
      }
      return { ...q, type: nextType }
    })
  }

  function toggleCorrectOption(questionId: number, optionId: number) {
    editQuestion(questionId, (q) => {
      if (q.type === 'MULTIPLE_CHOICE') {
        const exists = q.correctOptionIds.includes(optionId)
        return {
          ...q,
          correctOptionIds: exists
            ? q.correctOptionIds.filter((id) => id !== optionId)
            : [...q.correctOptionIds, optionId],
        }
      }
      return { ...q, correctOptionIds: [optionId] }
    })
  }

  function insertSnippet(questionId: number, snippet: string) {
    const el = document.getElementById(`${formId}-question-${questionId}`) as HTMLTextAreaElement | null
    editQuestion(questionId, (q) => {
      if (!el) {
        return { ...q, content: `${q.content}${q.content ? ' ' : ''}${snippet}` }
      }
      const start = el.selectionStart ?? q.content.length
      const end = el.selectionEnd ?? q.content.length
      const updated = q.content.slice(0, start) + snippet + q.content.slice(end)
      window.requestAnimationFrame(() => {
        el.focus()
        const cursor = start + snippet.length
        el.setSelectionRange(cursor, cursor)
      })
      return { ...q, content: updated }
    })
  }

  function addQuestion() {
    const id = nextId.current++
    const options = Array.from({ length: 4 }, () => ({ id: nextId.current++, content: '' }))
    setQuestions((current) => [
      ...current,
      { id, type: 'SINGLE_CHOICE', content: '', options, correctOptionIds: [], preview: false },
    ])
    setValidation(null)
    window.requestAnimationFrame(() =>
      document.getElementById(`${formId}-question-${id}`)?.focus(),
    )
  }

  function removeOption(questionId: number, optionId: number) {
    editQuestion(questionId, (question) =>
      question.type === 'TRUE_FALSE' || question.options.length <= 2
        ? question
        : {
            ...question,
            options: question.options.filter((option) => option.id !== optionId),
            correctOptionIds: question.correctOptionIds.filter((id) => id !== optionId),
          },
    )
  }

  function fail(fieldId: string, message: string) {
    setValidation({ fieldId, message })
    document.getElementById(fieldId)?.focus()
  }

  function requestConfirmation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (locked || creationBlocked || submitLock.current || confirmation) return
    setValidation(null)
    setSubmissionError('')
    if (!title.trim() || title.trim().length > 200) {
      fail(titleId, 'Tên đề thi cần từ 1 đến 200 ký tự.')
      return
    }
    const durationMinutes = Number(minutes)
    if (!Number.isSafeInteger(durationMinutes) || durationMinutes < 1) {
      fail(durationId, 'Thời gian làm bài phải là số nguyên từ 1 phút.')
      return
    }
    const attempts = Number(maxAttempts)
    if (!Number.isSafeInteger(attempts) || attempts < 1) {
      fail(`${formId}-max-attempts`, 'Số lần làm tối đa phải là số nguyên từ 1.')
      return
    }
    if (accessCode.trim().length > 50) {
      fail(`${formId}-access-code`, 'Mã truy cập đề thi tối đa 50 ký tự.')
      return
    }
    const violationsNum = Number(maxViolations)
    if (enableProctoring && (!Number.isSafeInteger(violationsNum) || violationsNum < 1)) {
      fail(`${formId}-max-violations`, 'Số lần vi phạm tối đa phải là số nguyên từ 1.')
      return
    }
    if (opensAt && closesAt && new Date(opensAt).getTime() >= new Date(closesAt).getTime()) {
      fail(`${formId}-opens-at`, 'Thời gian mở đề phải trước thời gian đóng đề.')
      return
    }
    if (questions.length === 0) {
      fail(`${formId}-add-question`, 'Hãy thêm ít nhất một câu hỏi.')
      return
    }

    const payload: QuestionPayload[] = []
    for (const [index, question] of questions.entries()) {
      if (!question.content.trim()) {
        fail(`${formId}-question-${question.id}`, `Câu hỏi ${index + 1}: Hãy nhập nội dung câu hỏi.`)
        return
      }
      if (question.type === 'TRUE_FALSE' && question.options.length !== 2) {
        fail(`${formId}-question-${question.id}`, `Câu hỏi ${index + 1}: Đúng / Sai cần đúng 2 đáp án.`)
        return
      }
      if (question.options.length < 2 || question.options.length > 20) {
        fail(`${formId}-question-${question.id}`, `Câu hỏi ${index + 1}: Cần từ 2 đến 20 đáp án.`)
        return
      }
      const emptyOption = question.options.find((option) => !option.content.trim())
      if (emptyOption) {
        fail(
          `${formId}-option-${emptyOption.id}`,
          `Câu hỏi ${index + 1}: Hãy nhập nội dung cho tất cả đáp án.`,
        )
        return
      }

      const correctIndices = question.options
        .map((option, optIndex) => (question.correctOptionIds.includes(option.id) ? optIndex : -1))
        .filter((optIndex) => optIndex >= 0)

      if (question.type === 'MULTIPLE_CHOICE') {
        if (correctIndices.length < 1) {
          fail(
            `${formId}-correct-${question.options[0].id}`,
            `Câu hỏi ${index + 1}: Hãy chọn ít nhất một đáp án đúng.`,
          )
          return
        }
        payload.push({
          type: question.type,
          content: question.content.trim(),
          position: index + 1,
          options: question.options.map((option) => option.content.trim()),
          correctOptionIndices: correctIndices,
        })
      } else {
        if (correctIndices.length !== 1) {
          fail(
            `${formId}-correct-${question.options[0].id}`,
            `Câu hỏi ${index + 1}: Hãy chọn một đáp án đúng.`,
          )
          return
        }
        payload.push({
          type: question.type,
          content: question.content.trim(),
          position: index + 1,
          options: question.options.map((option) => option.content.trim()),
          correctOptionIndex: correctIndices[0],
        })
      }
    }

    const examData: ExamPayload = {
      title: title.trim(),
      description: description.trim(),
      instructions: '',
      durationMinutes,
      ...(classroomId ? { classroomId } : {}),
      ...(opensAt ? { opensAt: new Date(opensAt).toISOString() } : {}),
      ...(closesAt ? { closesAt: new Date(closesAt).toISOString() } : {}),
      ...(attempts > 1 ? { maxAttempts: attempts } : {}),
      ...(accessCode.trim() ? { accessCode: accessCode.trim() } : {}),
      ...(enableProctoring
        ? violationsNum && violationsNum !== 3
          ? { enableProctoring: true, maxViolations: violationsNum }
          : {}
        : { enableProctoring: false }),
    }
    setConfirmation({ exam: examData, questions: payload })
  }

  async function confirmCreate() {
    if (!confirmation || locked || creationBlocked || submitLock.current) return
    submitLock.current = true
    setSubmitting(true)
    try {
      await onCreate(confirmation)
    } catch {
      setSubmissionError('Không thể tạo đề thi. Vui lòng thử lại.')
    } finally {
      submitLock.current = false
      setSubmitting(false)
      setConfirmation(null)
    }
  }

  function handleDialogKey(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      if (!locked) setConfirmation(null)
      return
    }
    if (event.key !== 'Tab') return
    const buttons = dialog.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
    if (!buttons?.length) {
      event.preventDefault()
      dialog.current?.focus()
      return
    }
    const first = buttons[0]
    const last = buttons[buttons.length - 1]
    if (
      event.shiftKey &&
      (document.activeElement === first || !dialog.current?.contains(document.activeElement))
    ) {
      event.preventDefault()
      last.focus()
    } else if (
      !event.shiftKey &&
      (document.activeElement === last || !dialog.current?.contains(document.activeElement))
    ) {
      event.preventDefault()
      first.focus()
    }
  }

  function fieldError(fieldId: string) {
    return {
      'aria-invalid': validation?.fieldId === fieldId || undefined,
      'aria-describedby': validation?.fieldId === fieldId ? validationId : undefined,
    }
  }

  return (
    <>
      <form
        className="manager-form manager-create-form"
        aria-label="Tạo đề thi"
        aria-busy={locked}
        noValidate
        onSubmit={requestConfirmation}
        inert={Boolean(confirmation)}
      >
        <fieldset disabled={locked || Boolean(confirmation)}>
          <section className="exam-panel manager-create-metadata" aria-labelledby={`${formId}-metadata-title`}>
            <h2 id={`${formId}-metadata-title`}>Thông tin đề thi</h2>
            {classroomId && (
              <p className="exam-badge" style={{ display: 'inline-block', marginBottom: '12px' }}>
                Đề thi được tạo cho lớp học này.
              </p>
            )}
            <div className="manager-create-fields">
              <div className="manager-create-field">
                <label htmlFor={titleId}>Tên đề thi</label>
                <input
                  id={titleId}
                  required
                  maxLength={200}
                  value={title}
                  {...fieldError(titleId)}
                  onChange={(event) => {
                    setTitle(event.target.value)
                    setValidation(null)
                  }}
                />
              </div>
              <div className="manager-create-field">
                <label htmlFor={`${formId}-description`}>Mô tả</label>
                <textarea
                  id={`${formId}-description`}
                  rows={3}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                  gap: '14px',
                }}
              >
                <div className="manager-create-field">
                  <label htmlFor={durationId}>Thời gian làm bài (phút)</label>
                  <input
                    id={durationId}
                    type="number"
                    min={1}
                    step={1}
                    required
                    value={minutes}
                    {...fieldError(durationId)}
                    onChange={(event) => {
                      setMinutes(event.target.value)
                      setValidation(null)
                    }}
                  />
                </div>
                <div className="manager-create-field">
                  <label htmlFor={`${formId}-max-attempts`}>Số lần làm tối đa</label>
                  <input
                    id={`${formId}-max-attempts`}
                    type="number"
                    min={1}
                    step={1}
                    required
                    value={maxAttempts}
                    {...fieldError(`${formId}-max-attempts`)}
                    onChange={(event) => {
                      setMaxAttempts(event.target.value)
                      setValidation(null)
                    }}
                  />
                </div>
                <div className="manager-create-field">
                  <label htmlFor={`${formId}-access-code`}>Mã truy cập (tùy chọn)</label>
                  <input
                    id={`${formId}-access-code`}
                    maxLength={50}
                    placeholder="Ví dụ: MATH-2026"
                    value={accessCode}
                    {...fieldError(`${formId}-access-code`)}
                    onChange={(event) => {
                      setAccessCode(event.target.value)
                      setValidation(null)
                    }}
                  />
                </div>
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                  gap: '14px',
                }}
              >
                <div className="manager-create-field">
                  <label htmlFor={`${formId}-opens-at`}>Thời gian mở đề tự động (tùy chọn)</label>
                  <input
                    id={`${formId}-opens-at`}
                    type="datetime-local"
                    value={opensAt}
                    {...fieldError(`${formId}-opens-at`)}
                    onChange={(event) => {
                      setOpensAt(event.target.value)
                      setValidation(null)
                    }}
                  />
                </div>
                <div className="manager-create-field">
                  <label htmlFor={`${formId}-closes-at`}>Thời gian đóng đề tự động (tùy chọn)</label>
                  <input
                    id={`${formId}-closes-at`}
                    type="datetime-local"
                    value={closesAt}
                    {...fieldError(`${formId}-closes-at`)}
                    onChange={(event) => {
                      setClosesAt(event.target.value)
                      setValidation(null)
                    }}
                  />
                </div>
              </div>
            </div>

            <div className="manager-create-proctoring-card">
              <div className="manager-create-proctoring-header">
                <h3>Giám sát thi & Chống gian lận</h3>
                <span className="manager-create-proctoring-badge">Heuristic</span>
              </div>

              <div className="manager-create-checkbox-field">
                <label htmlFor={`${formId}-enable-proctoring`} className="manager-create-checkbox-label">
                  <input
                    id={`${formId}-enable-proctoring`}
                    type="checkbox"
                    checked={enableProctoring}
                    onChange={(e) => setEnableProctoring(e.target.checked)}
                  />
                  <span>Bật giám sát thi thông minh (Heuristic Proctoring)</span>
                </label>
                <p className="manager-create-checkbox-hint">
                  Tự động phát hiện học sinh chuyển tab, thoát toàn màn hình, mở phím tắt DevTools
                  (F12) và thao tác sao chép/dán.
                </p>
              </div>

              {enableProctoring && (
                <div className="manager-create-proctoring-options">
                  <div className="manager-create-field">
                    <label htmlFor={`${formId}-max-violations`}>
                      Số lần vi phạm tối đa trước khi thu bài
                    </label>
                    <input
                      id={`${formId}-max-violations`}
                      className="manager-create-max-violations-input"
                      type="number"
                      min={1}
                      max={10}
                      step={1}
                      required
                      value={maxViolations}
                      {...fieldError(`${formId}-max-violations`)}
                      onChange={(event) => {
                        setMaxViolations(event.target.value)
                        setValidation(null)
                      }}
                    />
                    <p className="exam-muted" style={{ margin: '4px 0 0', fontSize: '13px' }}>
                      Khi học sinh vi phạm quá số lần này, hệ thống sẽ tự động khóa bài thi và thu
                      bài ngay lập tức.
                    </p>
                  </div>
                </div>
              )}
            </div>
          </section>

          <section
            className="manager-create-questions"
            aria-labelledby={`${formId}-questions-title`}
          >
            <div className="manager-create-section-heading">
              <h2 id={`${formId}-questions-title`}>Câu hỏi ({questions.length})</h2>
              <p>
                Hỗ trợ chọn 1 đáp án, nhiều đáp án, Đúng/Sai cùng Markdown, công thức KaTeX và khối
                code.
              </p>
            </div>
            {questions.map((question, index) => (
              <section
                className="exam-panel manager-create-question"
                key={question.id}
                role="group"
                aria-labelledby={`${formId}-question-heading-${question.id}`}
              >
                <div className="manager-create-question-heading">
                  <h3 id={`${formId}-question-heading-${question.id}`}>Câu hỏi {index + 1}</h3>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                    <select
                      aria-label={`Loại câu hỏi ${index + 1}`}
                      value={question.type}
                      onChange={(event) =>
                        changeQuestionType(question.id, event.target.value as QuestionType)
                      }
                      style={{ width: 'auto', padding: '7px 10px', fontSize: '13px' }}
                    >
                      {(Object.entries(questionTypeLabels) as [QuestionType, string][]).map(
                        ([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ),
                      )}
                    </select>
                    <button
                      type="button"
                      className="manager-text-button manager-create-remove"
                      disabled={questions.length <= 1}
                      aria-label={`Xóa câu hỏi ${index + 1}`}
                      onClick={() => {
                        setQuestions((current) => current.filter((item) => item.id !== question.id))
                        setValidation(null)
                      }}
                    >
                      Xóa câu hỏi
                    </button>
                  </div>
                </div>

                <div>
                  <div className="rich-toolbar">
                    <button
                      type="button"
                      className="rich-toolbar-btn"
                      onClick={() => insertSnippet(question.id, '$x^2$')}
                    >
                      + Toán ($...$)
                    </button>
                    <button
                      type="button"
                      className="rich-toolbar-btn"
                      onClick={() => insertSnippet(question.id, '\n$$\n\\frac{a}{b}\n$$\n')}
                    >
                      + Công thức ($$)
                    </button>
                    <button
                      type="button"
                      className="rich-toolbar-btn"
                      onClick={() => insertSnippet(question.id, '\n```ts\n// code\n```\n')}
                    >
                      + Code block
                    </button>
                    <button
                      type="button"
                      className={`rich-toolbar-btn${question.preview ? ' is-active' : ''}`}
                      style={{ marginLeft: 'auto' }}
                      onClick={() =>
                        editQuestion(question.id, (item) => ({ ...item, preview: !item.preview }))
                      }
                    >
                      {question.preview ? (
                        <EyeOff size={13} aria-hidden="true" />
                      ) : (
                        <Eye size={13} aria-hidden="true" />
                      )}
                      {question.preview ? 'Ẩn xem trước' : 'Xem trước'}
                    </button>
                  </div>
                  <div className="manager-create-field">
                    <label htmlFor={`${formId}-question-${question.id}`}>Nội dung câu hỏi</label>
                    <textarea
                      id={`${formId}-question-${question.id}`}
                      required
                      rows={3}
                      value={question.content}
                      {...fieldError(`${formId}-question-${question.id}`)}
                      onChange={(event) =>
                        editQuestion(question.id, (item) => ({
                          ...item,
                          content: event.target.value,
                        }))
                      }
                    />
                  </div>
                </div>

                {question.preview && (
                  <div className="rich-preview-box">
                    <RichContent content={question.content || '*Chưa có nội dung câu hỏi*'} />
                  </div>
                )}

                <fieldset className="manager-options">
                  <legend>
                    {question.type === 'MULTIPLE_CHOICE'
                      ? 'Các đáp án — tích chọn một hoặc nhiều đáp án đúng'
                      : question.type === 'TRUE_FALSE'
                        ? 'Hai lựa chọn Đúng / Sai — chọn một đáp án đúng'
                        : 'Các đáp án — chọn một đáp án đúng'}
                  </legend>
                  {question.options.map((option, optionIndex) => {
                    const isCorrect = question.correctOptionIds.includes(option.id)
                    return (
                      <div
                        className={`manager-option-row${isCorrect ? ' manager-create-option-correct' : ''}`}
                        key={option.id}
                      >
                        <div className="manager-option-input manager-create-field">
                          <label htmlFor={`${formId}-option-${option.id}`}>
                            Đáp án {optionIndex + 1}
                          </label>
                          <input
                            id={`${formId}-option-${option.id}`}
                            required
                            value={option.content}
                            {...fieldError(`${formId}-option-${option.id}`)}
                            onChange={(event) =>
                              editQuestion(question.id, (item) => ({
                                ...item,
                                options: item.options.map((answer) =>
                                  answer.id === option.id
                                    ? { ...answer, content: event.target.value }
                                    : answer,
                                ),
                              }))
                            }
                          />
                        </div>
                        <label className="manager-correct-choice">
                          <input
                            id={`${formId}-correct-${option.id}`}
                            type={question.type === 'MULTIPLE_CHOICE' ? 'checkbox' : 'radio'}
                            name={`${formId}-correct-question-${question.id}`}
                            checked={isCorrect}
                            aria-label={`Đáp án đúng ${optionIndex + 1}`}
                            {...fieldError(`${formId}-correct-${option.id}`)}
                            onChange={() => toggleCorrectOption(question.id, option.id)}
                          />
                          Đúng
                        </label>
                        <button
                          type="button"
                          className="manager-text-button"
                          disabled={question.type === 'TRUE_FALSE' || question.options.length <= 2}
                          aria-label={`Bỏ đáp án ${optionIndex + 1}`}
                          onClick={() => removeOption(question.id, option.id)}
                        >
                          Bỏ
                        </button>
                      </div>
                    )
                  })}
                </fieldset>

                {question.type !== 'TRUE_FALSE' && (
                  <button
                    type="button"
                    className="button button-secondary button-inline manager-create-add-option"
                    disabled={question.options.length >= 20}
                    onClick={() => {
                      const id = nextId.current++
                      editQuestion(question.id, (item) =>
                        item.options.length >= 20
                          ? item
                          : { ...item, options: [...item.options, { id, content: '' }] },
                      )
                    }}
                  >
                    Thêm đáp án
                  </button>
                )}
              </section>
            ))}

            <button
              id={`${formId}-add-question`}
              type="button"
              className="button button-secondary button-inline manager-create-add-question"
              onClick={addQuestion}
            >
              Thêm câu hỏi
            </button>
          </section>

          <div className="manager-create-footer">
            {validation && (
              <p id={validationId} className="form-error" role="alert">
                {validation.message}
              </p>
            )}
            {(error || submissionError) && (
              <p className="form-error" role="alert">
                {error || submissionError}
              </p>
            )}
            <button
              ref={createButton}
              type="submit"
              className="button button-primary button-inline"
              disabled={creationBlocked}
            >
              {locked ? 'Đang tạo đề thi…' : 'Tạo đề thi'}
            </button>
          </div>
        </fieldset>
      </form>
      {confirmation && (
        <div className="exam-dialog-backdrop manager-create-dialog-backdrop">
          <section
            ref={dialog}
            className="exam-panel exam-confirm manager-create-confirm"
            role="dialog"
            aria-modal="true"
            aria-labelledby={`${formId}-confirm-title`}
            aria-busy={locked}
            tabIndex={-1}
            onKeyDown={handleDialogKey}
          >
            <h2 id={`${formId}-confirm-title`}>Bạn chắc chắn muốn tạo đề thi?</h2>
            <div className="exam-actions">
              <button
                ref={cancelButton}
                type="button"
                className="button button-secondary button-inline"
                disabled={locked}
                onClick={() => setConfirmation(null)}
              >
                Hủy
              </button>
              <button
                type="button"
                className="button button-primary button-inline"
                disabled={locked}
                onClick={() => {
                  void confirmCreate()
                }}
              >
                {locked ? 'Đang tạo…' : 'Xác nhận'}
              </button>
            </div>
          </section>
        </div>
      )}
    </>
  )
}
