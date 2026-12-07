import { useEffect, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Link, useParams } from 'react-router-dom'
import type { AttemptStatus } from '../api/attempts'
import { attemptStatusLabels, getManagerErrorMessage, managerExamsApi } from '../api/manager-exams'
import type { ExamStudentResult, ManagerResults } from '../api/manager-exams'
import CheatTimelineModal from '../components/CheatTimelineModal'
import { formatDate } from '../utils/date'
import './ManagerExams.css'

const scoreFormat = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 })

const formatScore = (value: number | null | undefined) =>
  typeof value === 'number' ? scoreFormat.format(value) : '—'

function formatDuration(seconds?: number): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '—'
  const mins = Math.floor(seconds / 60)
  const secs = seconds % 60
  return `${mins}p ${secs}s`
}

export default function ManagerExamResultsPage() {
  const { examId = '' } = useParams()
  const [status, setStatus] = useState<AttemptStatus | ''>('')
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [selectedAttempt, setSelectedAttempt] = useState<ExamStudentResult | null>(null)
  const [loaded, setLoaded] = useState<{
    key: string
    data?: ManagerResults
    error?: string
  } | null>(null)
  const key = `${examId}:${status}:${page}:${revision}`
  const current = loaded?.key === key ? loaded : null
  const data = current?.data

  useEffect(() => {
    const controller = new AbortController()
    managerExamsApi
      .results(examId, { page, limit: 10, ...(status && { status }) }, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        if (page > 1 && page > result.meta.totalPages) {
          setPage(Math.max(1, result.meta.totalPages))
          return
        }
        setLoaded({ key, data: result })
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) {
          setLoaded({ key, error: getManagerErrorMessage(failure) })
        }
      })
    return () => controller.abort()
  }, [examId, key, page, status])

  const hasSubmitted = (data?.summary.submittedCount ?? 0) > 0
  const leaderboardEntries = data?.leaderboard ?? data?.data ?? []

  return (
    <div className="exam-page manager-page">
      <Link className="exam-back-link" to={`/manage/exams/${examId}`}>
        <ArrowLeft size={16} aria-hidden="true" />
        Về quản lý đề
      </Link>
      <header className="exam-page-heading">
        <div>
          <h1>Kết quả học sinh</h1>
          {data && <p>{data.exam.title}</p>}
        </div>
        <button
          className="button button-secondary button-inline"
          onClick={() => setRevision((value) => value + 1)}
        >
          Làm mới kết quả
        </button>
      </header>
      <label className="manager-results-filter">
        Chế độ hiển thị / Trạng thái bài làm
        <select
          value={status}
          onChange={(event) => {
            setStatus(event.target.value as AttemptStatus | '')
            setPage(1)
          }}
        >
          <option value="">Bảng xếp hạng (điểm cao nhất)</option>
          {Object.entries(attemptStatusLabels).map(([value, label]) => (
            <option key={value} value={value}>
              Lượt làm: {label}
            </option>
          ))}
        </select>
      </label>
      {!current ? (
        <p className="exam-panel" role="status">
          Đang tải kết quả…
        </p>
      ) : current.error ? (
        <section className="exam-panel">
          <p className="form-error" role="alert">
            {current.error}
          </p>
          <button
            className="button button-primary button-inline"
            onClick={() => setRevision((value) => value + 1)}
          >
            Thử lại
          </button>
        </section>
      ) : (
        data && (
          <>
            <section className="manager-result-summary" aria-label="Thống kê toàn bộ đề thi">
              <div>
                <span>Tổng lượt làm bài</span>
                <strong>{data.summary.totalAttempts}</strong>
              </div>
              <div>
                <span>Đã nộp</span>
                <strong>{data.summary.submittedCount}</strong>
              </div>
              <div>
                <span>Đang làm / Đã hủy</span>
                <strong>
                  {data.summary.inProgressCount} / {data.summary.cancelledCount}
                </strong>
              </div>
              <div>
                <span>Điểm trung bình</span>
                <strong>{hasSubmitted ? formatScore(data.summary.averageScore) : '—'}</strong>
              </div>
              <div>
                <span>Cao nhất / Thấp nhất</span>
                <strong>
                  {hasSubmitted ? formatScore(data.summary.highestScore) : '—'} /{' '}
                  {hasSubmitted ? formatScore(data.summary.lowestScore) : '—'}
                </strong>
              </div>
            </section>

            {!status ? (
              leaderboardEntries.length === 0 ? (
                <section className="exam-panel">
                  <h2>Chưa có dữ liệu bảng xếp hạng</h2>
                  <p>
                    Bảng xếp hạng xuất hiện sau khi có ít nhất một học sinh nộp bài cho đề thi này.
                  </p>
                </section>
              ) : (
                <section
                  className="exam-panel manager-leaderboard-panel"
                  aria-label="Bảng xếp hạng điểm cao nhất"
                >
                  <h2>BẢNG XẾP HẠNG (ĐIỂM CAO NHẤT CỦA MỖI HỌC VIÊN)</h2>
                  <p className="exam-muted">
                    Mỗi học sinh được ghi nhận bằng lần làm bài có kết quả cao nhất. Chọn bộ lọc
                    trạng thái phía trên để xem chi tiết từng lượt làm và nhật ký vi phạm.
                  </p>
                  <div className="manager-leaderboard-grid">
                    {leaderboardEntries.map((item, idx) => {
                      const rank = item.rank ?? idx + 1
                      const name = item.fullName ?? 'Thí sinh'
                      return (
                        <div key={item.userId || item.id || idx} className="manager-leaderboard-card">
                          <div className="manager-leaderboard-rank">
                            <span className={`manager-rank-badge rank-${rank}`}>#{rank}</span>
                          </div>
                          <div className="manager-leaderboard-info">
                            <strong>{name}</strong>
                            {item.email && (
                              <span className="manager-student-email">{item.email}</span>
                            )}
                          </div>
                          <div className="manager-leaderboard-stats">
                            <div>
                              <span className="leaderboard-label">Điểm cao nhất:</span>
                              <strong className="leaderboard-score">
                                {formatScore(item.bestScore)} / 10
                              </strong>
                            </div>
                            <div>
                              <span className="leaderboard-label">Thời gian làm:</span>
                              <span>{formatDuration(item.durationSeconds)}</span>
                            </div>
                            <div>
                              <span className="leaderboard-label">Nộp lúc:</span>
                              <span>{formatDate(item.submittedAt)}</span>
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </section>
              )
            ) : data.data.length === 0 ? (
              <section className="exam-panel">
                <h2>Chưa có bài làm phù hợp</h2>
                <p>Không tìm thấy lượt làm bài ở trạng thái “{attemptStatusLabels[status]}”.</p>
              </section>
            ) : (
              <div
                className="manager-results-scroll"
                tabIndex={0}
                aria-label="Bảng kết quả học sinh"
              >
                <table className="manager-results-table">
                  <thead>
                    <tr>
                      <th scope="col">Học sinh</th>
                      <th scope="col">Trạng thái</th>
                      <th scope="col">Điểm</th>
                      <th scope="col">Thời gian làm</th>
                      <th scope="col">Bắt đầu</th>
                      <th scope="col">Nộp / Hủy</th>
                      <th scope="col">Giám sát</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.data.map((attempt) => {
                      const studentName = attempt.user?.fullName || attempt.fullName || 'Thí sinh'
                      const studentEmail = attempt.user?.email || attempt.email
                      const attemptStatus = attempt.status ?? status
                      return (
                        <tr key={attempt.id}>
                          <td>
                            <strong>{studentName}</strong>
                            {studentEmail && (
                              <span className="manager-student-email">{studentEmail}</span>
                            )}
                          </td>
                          <td>{attemptStatusLabels[attemptStatus]}</td>
                          <td>
                            {attemptStatus === 'SUBMITTED'
                              ? `${formatScore(attempt.score ?? attempt.bestScore)} / 10`
                              : '—'}
                          </td>
                          <td>{formatDuration(attempt.durationSeconds)}</td>
                          <td>{formatDate(attempt.startedAt)}</td>
                          <td>{formatDate(attempt.submittedAt ?? attempt.cancelledAt)}</td>
                          <td>
                            <button
                              type="button"
                              className="button button-secondary button-inline"
                              onClick={() => setSelectedAttempt(attempt)}
                            >
                              Xem nhật ký vi phạm
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <nav className="exam-pagination" aria-label="Phân trang kết quả học sinh">
              <button disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>
                Trang trước
              </button>
              <span>
                Trang {data.meta.page} / {Math.max(1, data.meta.totalPages)} · {data.meta.total}{' '}
                {status ? 'lượt' : 'học viên'}
              </span>
              <button
                disabled={page >= data.meta.totalPages}
                onClick={() => setPage((value) => value + 1)}
              >
                Trang sau
              </button>
            </nav>

            <CheatTimelineModal
              isOpen={Boolean(selectedAttempt)}
              attempt={selectedAttempt}
              maxViolations={data.exam.maxViolations ?? 3}
              onClose={() => setSelectedAttempt(null)}
            />
          </>
        )
      )}
    </div>
  )
}
