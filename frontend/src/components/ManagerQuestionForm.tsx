import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import type { QuestionType } from '../api/attempts'
import { questionTypeLabels } from '../api/attempts'
import type { ManagerQuestion, QuestionPayload } from '../api/manager-exams'
import RichContent from './RichContent'

export default function ManagerQuestionForm({
  question,
  nextPosition,
  usedPositions,
  busy,
  onSave,
  onCancel,
}: {
  question?: ManagerQuestion
  nextPosition: number
  usedPositions: number[]
  busy: boolean
  onSave: (payload: QuestionPayload) => Promise<void>
  onCancel: () => void
}) {
  const ordered = question
    ? [...question.options].sort((left, right) => left.position - right.position)
    : []
  const initialType: QuestionType = question?.type ?? 'SINGLE_CHOICE'
  const initialCorrectIndices = ordered
    .map((option, idx) => (option.isCorrect ? idx : -1))
    .filter((idx) => idx >= 0)

  const [type, setType] = useState<QuestionType>(initialType)
  const [content, setContent] = useState(question?.content ?? '')
  const [position, setPosition] = useState(String(question?.position ?? nextPosition))
  const [options, setOptions] = useState<string[]>(
    ordered.length ? ordered.map((option) => option.content) : ['', '', '', ''],
  )
  const [correctIndices, setCorrectIndices] = useState<number[]>(initialCorrectIndices)
  const [showPreview, setShowPreview] = useState(false)
  const [error, setError] = useState('')
  const contentRef = useRef<HTMLTextAreaElement>(null)

  function handleTypeChange(nextType: QuestionType) {
    setError('')
    setType(nextType)
    if (nextType === 'TRUE_FALSE') {
      setOptions((prev) => {
        if (prev.length === 2 && (prev[0].trim() || prev[1].trim())) return prev
        return ['Đúng', 'Sai']
      })
      setCorrectIndices((prev) => {
        const first = prev.find((i) => i === 0 || i === 1)
        return first !== undefined ? [first] : [0]
      })
    } else if (nextType === 'SINGLE_CHOICE') {
      setCorrectIndices((prev) => (prev.length > 0 ? [prev[0]] : []))
    }
  }

  function toggleCorrect(index: number) {
    setError('')
    if (type === 'MULTIPLE_CHOICE') {
      setCorrectIndices((prev) =>
        prev.includes(index) ? prev.filter((item) => item !== index) : [...prev, index].sort((a, b) => a - b),
      )
    } else {
      setCorrectIndices([index])
    }
  }

  function removeOption(index: number) {
    if (type === 'TRUE_FALSE' || options.length <= 2) return
    setOptions((values) => values.filter((_, current) => index !== current))
    setCorrectIndices((prev) =>
      prev
        .filter((item) => item !== index)
        .map((item) => (item > index ? item - 1 : item)),
    )
  }

  function insertSnippet(snippet: string) {
    const textarea = contentRef.current
    if (!textarea) {
      setContent((prev) => `${prev}${prev ? ' ' : ''}${snippet}`)
      return
    }
    const start = textarea.selectionStart ?? content.length
    const end = textarea.selectionEnd ?? content.length
    const nextValue = content.slice(0, start) + snippet + content.slice(end)
    setContent(nextValue)
    window.requestAnimationFrame(() => {
      textarea.focus()
      const cursor = start + snippet.length
      textarea.setSelectionRange(cursor, cursor)
    })
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    const order = Number(position)
    if (!content.trim()) {
      setError('Hãy nhập nội dung câu hỏi.')
      return
    }
    if (!Number.isSafeInteger(order) || order < 1 || usedPositions.includes(order)) {
      setError('Vị trí phải từ 1 và không trùng câu hỏi khác.')
      return
    }
    if (type === 'TRUE_FALSE' && options.length !== 2) {
      setError('Câu hỏi Đúng / Sai phải có đúng 2 đáp án.')
      return
    }
    if (options.length < 2 || options.some((option) => !option.trim())) {
      setError('Mỗi câu cần ít nhất hai đáp án có nội dung.')
      return
    }

    const validCorrect = correctIndices.filter((idx) => idx >= 0 && idx < options.length)
    if (type === 'MULTIPLE_CHOICE') {
      if (validCorrect.length < 1) {
        setError('Câu hỏi nhiều đáp án cần chọn ít nhất 1 đáp án đúng.')
        return
      }
      await onSave({
        type,
        content: content.trim(),
        position: order,
        options: options.map((option) => option.trim()),
        correctOptionIndices: validCorrect,
      })
      return
    }

    if (validCorrect.length !== 1) {
      setError('Hãy chọn đúng một đáp án đúng.')
      return
    }
    await onSave({
      type,
      content: content.trim(),
      position: order,
      options: options.map((option) => option.trim()),
      correctOptionIndex: validCorrect[0],
    })
  }

  return (
    <section className="exam-panel manager-question-editor" aria-label="Soạn câu hỏi">
      <h2>{question ? `Sửa câu hỏi ${question.position}` : 'Thêm câu hỏi'}</h2>
      <form
        className="manager-form"
        noValidate
        aria-busy={busy}
        onSubmit={(event) => {
          void submit(event)
        }}
      >
        <fieldset disabled={busy}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '14px' }}>
            <label>
              Loại câu hỏi
              <select
                value={type}
                onChange={(event) => handleTypeChange(event.target.value as QuestionType)}
              >
                {(Object.entries(questionTypeLabels) as [QuestionType, string][]).map(
                  ([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ),
                )}
              </select>
            </label>
            <label>
              Vị trí câu hỏi
              <input
                type="number"
                min={1}
                step={1}
                value={position}
                onChange={(event) => setPosition(event.target.value)}
              />
            </label>
          </div>

          <div>
            <div className="rich-toolbar">
              <button
                type="button"
                className="rich-toolbar-btn"
                onClick={() => insertSnippet('$x^2$')}
              >
                + Toán nội dòng ($...$)
              </button>
              <button
                type="button"
                className="rich-toolbar-btn"
                onClick={() => insertSnippet('\n$$\n\\frac{a}{b}\n$$\n')}
              >
                + Khối công thức ($$)
              </button>
              <button
                type="button"
                className="rich-toolbar-btn"
                onClick={() => insertSnippet('\n```ts\n// code\n```\n')}
              >
                + Khối code
              </button>
              <button
                type="button"
                className="rich-toolbar-btn"
                onClick={() => insertSnippet('**in đậm**')}
              >
                + In đậm
              </button>
              <button
                type="button"
                className={`rich-toolbar-btn${showPreview ? ' is-active' : ''}`}
                onClick={() => setShowPreview((prev) => !prev)}
                style={{ marginLeft: 'auto' }}
              >
                {showPreview ? <EyeOff size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
                {showPreview ? 'Ẩn xem trước' : 'Xem trước'}
              </button>
            </div>
            <label>
              Nội dung câu hỏi (hỗ trợ Markdown, LaTeX $...$ và code block)
              <textarea
                ref={contentRef}
                rows={4}
                value={content}
                onChange={(event) => setContent(event.target.value)}
              />
            </label>
          </div>

          {showPreview && (
            <div className="rich-preview-box" aria-label="Xem trước nội dung câu hỏi">
              <p className="exam-eyebrow" style={{ marginBottom: '8px' }}>
                Xem trước hiển thị
              </p>
              <RichContent content={content || '*Chưa có nội dung câu hỏi*'} />
              {options.some((opt) => opt.trim()) && (
                <ol style={{ margin: '12px 0 0', paddingLeft: '20px', display: 'grid', gap: '6px' }}>
                  {options.map((opt, idx) => (
                    <li key={idx}>
                      <RichContent content={opt || '*(Trống)*'} inline />
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}

          <fieldset className="manager-options">
            <legend>
              {type === 'MULTIPLE_CHOICE'
                ? 'Các đáp án — tích chọn một hoặc nhiều đáp án đúng'
                : type === 'TRUE_FALSE'
                  ? 'Hai lựa chọn Đúng / Sai — chọn một đáp án đúng'
                  : 'Các đáp án — chọn một đáp án đúng'}
            </legend>
            {options.map((option, index) => (
              <div className="manager-option-row" key={index}>
                <label className="manager-option-input">
                  Đáp án {index + 1}
                  <input
                    value={option}
                    onChange={(event) =>
                      setOptions((values) =>
                        values.map((value, current) =>
                          current === index ? event.target.value : value,
                        ),
                      )
                    }
                  />
                </label>
                <label className="manager-correct-choice">
                  <input
                    type={type === 'MULTIPLE_CHOICE' ? 'checkbox' : 'radio'}
                    name="manager-correct-option"
                    checked={correctIndices.includes(index)}
                    onChange={() => toggleCorrect(index)}
                    aria-label={`Đáp án đúng ${index + 1}`}
                  />
                  Đúng
                </label>
                <button
                  type="button"
                  className="manager-text-button"
                  disabled={type === 'TRUE_FALSE' || options.length <= 2}
                  aria-label={`Bỏ đáp án ${index + 1}`}
                  onClick={() => removeOption(index)}
                >
                  Bỏ
                </button>
              </div>
            ))}
          </fieldset>

          {type !== 'TRUE_FALSE' && (
            <button
              type="button"
              className="button button-secondary button-inline"
              disabled={options.length >= 20}
              onClick={() => setOptions((values) => [...values, ''])}
            >
              Thêm đáp án
            </button>
          )}

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}

          <div className="exam-actions">
            <button type="submit" className="button button-primary button-inline">
              {busy ? 'Đang lưu…' : 'Lưu câu hỏi'}
            </button>
            {question && (
              <button
                type="button"
                className="button button-secondary button-inline"
                onClick={onCancel}
              >
                Hủy sửa câu hỏi
              </button>
            )}
          </div>
        </fieldset>
      </form>
    </section>
  )
}
