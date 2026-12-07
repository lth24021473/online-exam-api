import { useEffect, useState } from 'react'
import { ArrowLeft, Award, BookOpen, Clock3, LockKeyhole, ShieldCheck } from 'lucide-react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import axios from 'axios'
import { examsApi } from '../api/exams'
import type { ExamInfo } from '../api/exams'
import { attemptsApi } from '../api/attempts'
import { getApiErrorMessage } from '../api/axios'
import { useAuth } from '../auth/useAuth'

export default function ExamDetailPage() {
  const { examId = '' } = useParams()
  const navigate = useNavigate()
  const { user } = useAuth()
  const [data, setData] = useState<{ exam: ExamInfo | null; error: string } | null>(null)
  const [attemptInfo, setAttemptInfo] = useState<{ count: number; hasActive: boolean } | null>(null)
  const [accessCode, setAccessCode] = useState('')
  const [accessCodeError, setAccessCodeError] = useState('')
  const [revision, setRevision] = useState(0)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const controller = new AbortController()
    examsApi
      .detail(examId, controller.signal)
      .then((exam) => {
        if (controller.signal.aborted) return
        setNow(Date.now())
        setData({ exam, error: '' })

        if (
          user?.role === 'STUDENT' &&
          exam &&
          (exam.attemptsUsed === undefined || exam.hasActiveAttempt === undefined)
        ) {
          attemptsApi
            .history({ examId }, controller.signal)
            .then((res) => {
              if (!controller.signal.aborted) {
                const activeOrSubmitted = res.items.filter((item) => item.status !== 'CANCELLED')
                setAttemptInfo({
                  count: activeOrSubmitted.length,
                  hasActive: res.items.some((item) => item.status === 'IN_PROGRESS'),
                })
              }
            })
            .catch(() => {
              // Silently tolerate fallback history lookup failure on detail page
            })
        }
      })
      .catch((err: unknown) => {
        if (!axios.isCancel(err) && !controller.signal.aborted) {
          setData({ exam: null, error: getApiErrorMessage(err) })
        }
      })

    return () => controller.abort()
  }, [examId, revision, user?.role])

  const start = user?.role === 'STUDENT'
  const exam = data?.exam ?? null
  const notYetOpen = Boolean(exam?.opensAt && new Date(exam.opensAt).getTime() > now)
  const isClosed =
    exam?.status !== 'PUBLISHED' ||
    Boolean(exam?.closesAt && new Date(exam.closesAt).getTime() <= now)
  const maxAttempts = exam?.maxAttempts ?? 1
  const attemptsUsed = exam?.attemptsUsed ?? attemptInfo?.count ?? 0
  const hasActiveAttempt = exam?.hasActiveAttempt ?? attemptInfo?.hasActive ?? false
  const remainingAttempts = exam?.remainingAttempts ?? Math.max(0, maxAttempts - attemptsUsed)
  const quotaReached = !hasActiveAttempt && remainingAttempts <= 0
  const needsAccessCode = Boolean(exam?.requiresAccessCode && !hasActiveAttempt)

  async function handleStartExam() {
    if (needsAccessCode && !accessCode.trim()) {
      setAccessCodeError('Vui lòng nhập mã truy cập đề thi để bắt đầu.')
      return
    }
    setAccessCodeError('')

    try {
      const doc = document as unknown as {
        fullscreenElement?: Element
        webkitFullscreenElement?: Element
        mozFullScreenElement?: Element
        msFullscreenElement?: Element
      }
      if (
        !doc.fullscreenElement &&
        !doc.webkitFullscreenElement &&
        !doc.mozFullScreenElement &&
        !doc.msFullscreenElement
      ) {
        const el = document.documentElement as HTMLElement & {
          webkitRequestFullscreen?: () => Promise<void>
          mozRequestFullScreen?: () => Promise<void>
          msRequestFullscreen?: () => Promise<void>
        }
        if (el.requestFullscreen) await el.requestFullscreen()
        else if (el.webkitRequestFullscreen) await el.webkitRequestFullscreen()
        else if (el.mozRequestFullScreen) await el.mozRequestFullScreen()
        else if (el.msRequestFullscreen) await el.msRequestFullscreen()
      }
    } catch {
      // Ignore fullscreen rejection if blocked
    }

    navigate(`/exams/${examId}/take`, {
      state: accessCode.trim() ? { accessCode: accessCode.trim() } : undefined,
    })
  }

  return (
    <div className="exam-page exam-detail">
      <Link className="exam-back" to="/exams">
        <ArrowLeft size={16} aria-hidden="true" /> Danh sách đề thi
      </Link>
      {!data ? (
        <p role="status" className="exam-panel">
          Đang tải thông tin đề thi…
        </p>
      ) : data.error ? (
        <div className="exam-panel">
          <p className="form-error" role="alert">
            {data.error}
          </p>
          <button
            className="button button-inline exam-button-secondary"
            onClick={() => {
              setData(null)
              setRevision((value) => value + 1)
            }}
          >
            Thử lại
          </button>
        </div>
      ) : (
        <section className="exam-panel">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
            {exam?.requiresAccessCode && (
              <span className="exam-badge exam-badge-info">
                <LockKeyhole size={12} aria-hidden="true" /> Yêu cầu mã truy cập
              </span>
            )}
            {exam?.enableProctoring === false ? (
              <span className="exam-badge exam-badge-neutral">Không giám sát</span>
            ) : (
              <span className="exam-badge">
                <ShieldCheck size={12} aria-hidden="true" /> Có giám sát thi
              </span>
            )}
          </div>
          <h1>{exam?.title || 'Đề thi theo mã'}</h1>
          {exam?.description && <p className="exam-muted">{exam.description}</p>}
          <div className="exam-facts">
            {exam && (
              <>
                <div>
                  <Clock3 size={20} aria-hidden="true" />
                  <strong>{exam.durationMinutes} phút</strong>
                  <span>Thời gian làm bài</span>
                </div>
                <div>
                  <BookOpen size={20} aria-hidden="true" />
                  <strong>{exam.totalQuestions ?? '—'} câu</strong>
                  <span>Số câu hỏi</span>
                </div>
                <div>
                  <Award size={20} aria-hidden="true" />
                  <strong>{maxAttempts} lượt</strong>
                  <span>Số lần làm tối đa</span>
                </div>
              </>
            )}
            <div>
              <ShieldCheck size={20} aria-hidden="true" />
              <strong>Tự động lưu</strong>
              <span>Tiếp tục bài khi quay lại</span>
            </div>
          </div>

          <div className="exam-instructions">
            <h2>Hướng dẫn làm bài</h2>
            <p>{exam?.instructions || 'Đọc kỹ câu hỏi và chọn đáp án phù hợp nhất.'}</p>
            <ul>
              <li>Đáp án được lưu sau mỗi lần chọn hoặc thay đổi.</li>
              <li>Thời gian tính từ khi bắt đầu bài và tiếp tục chạy khi bạn rời trang.</li>
              <li>Bài làm tự nộp khi hết giờ. Kiểm tra trạng thái lưu trước khi nộp.</li>
              {exam?.opensAt && (
                <li>Thời gian mở đề: {new Date(exam.opensAt).toLocaleString('vi-VN')}</li>
              )}
              {exam?.closesAt && (
                <li>Thời gian đóng đề: {new Date(exam.closesAt).toLocaleString('vi-VN')}</li>
              )}
              {start && (
                <li>
                  Lượt làm bài của bạn: {attemptsUsed}/{maxAttempts} (còn {remainingAttempts} lượt)
                </li>
              )}
            </ul>
          </div>

          {start && !notYetOpen && !isClosed && !quotaReached && needsAccessCode && (
            <div className="exam-access-gate">
              <label htmlFor="exam-access-code-input">
                Mã truy cập đề thi
                <input
                  id="exam-access-code-input"
                  type="text"
                  maxLength={50}
                  placeholder="Nhập mã do giáo viên cung cấp..."
                  value={accessCode}
                  onChange={(event) => {
                    setAccessCode(event.target.value)
                    setAccessCodeError('')
                  }}
                />
              </label>
              {accessCodeError && (
                <p className="form-error" role="alert">
                  {accessCodeError}
                </p>
              )}
            </div>
          )}

          <div className="exam-actions">
            {start ? (
              notYetOpen ? (
                <p className="form-error" role="alert">
                  Chưa đến giờ làm bài (Đề thi sẽ mở vào lúc{' '}
                  {new Date(exam!.opensAt!).toLocaleString('vi-VN')}).
                </p>
              ) : isClosed ? (
                <div>
                  <p className="form-error" role="alert">
                    Đề thi hiện chưa mở hoặc đã kết thúc thời gian thi.
                  </p>
                  <Link className="button button-secondary button-inline" to="/history">
                    Xem kết quả bài đã làm
                  </Link>
                </div>
              ) : quotaReached ? (
                <div>
                  <p className="form-error" role="alert">
                    Bạn đã sử dụng hết số lượt làm bài cho đề thi này ({attemptsUsed}/{maxAttempts}{' '}
                    lượt).
                  </p>
                  <Link className="button button-primary button-inline" to="/history">
                    Xem kết quả & đáp án
                  </Link>
                </div>
              ) : (
                <button
                  type="button"
                  className="button button-primary button-inline"
                  onClick={() => {
                    void handleStartExam()
                  }}
                >
                  {hasActiveAttempt ? 'Tiếp tục bài đang làm' : 'Bắt đầu làm bài'}
                </button>
              )
            ) : (
              <Link className="button button-primary button-inline" to={`/manage/exams/${examId}`}>
                Quản lý đề thi
              </Link>
            )}
            {start && (
              <Link className="exam-back" to="/history">
                Xem lịch sử làm bài
              </Link>
            )}
          </div>
        </section>
      )}
    </div>
  )
}
