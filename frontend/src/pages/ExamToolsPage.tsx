import {
  type DragEvent,
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { ApiError } from '../lib/api';
import {
  type AuthUser,
  type ClassroomExamItem,
  getCurrentUser,
  listPublicExams,
  loginWithPassword,
} from '../lib/classrooms.api';
import {
  type ImportQuestionsResponse,
  downloadQuestionImportTemplate,
  exportExamResultsExcel,
  importExamQuestionsFile,
} from '../lib/exam-tools.api';

const TOKEN_STORAGE_KEY = 'online_exam_access_token';

export function ExamToolsPage() {
  const [token, setToken] = useState<string>(
    () => localStorage.getItem(TOKEN_STORAGE_KEY) || '',
  );
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(Boolean(token));
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [notice, setNotice] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const [exams, setExams] = useState<ClassroomExamItem[]>([]);
  const [selectedExamId, setSelectedExamId] = useState('');
  const [exporting, setExporting] = useState(false);
  const [downloadingTemplate, setDownloadingTemplate] = useState(false);

  // Import modal & dropzone state
  const [modalOpen, setModalOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] =
    useState<ImportQuestionsResponse | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const canManage = user?.role === 'EXAM_MANAGER' || user?.role === 'ADMIN';

  const showError = useCallback((err: unknown, fallback: string) => {
    const text =
      err instanceof ApiError || err instanceof Error ? err.message : fallback;
    setNotice({ type: 'err', text });
  }, []);

  useEffect(() => {
    if (!token) {
      setUser(null);
      setAuthLoading(false);
      return;
    }

    let cancelled = false;
    setAuthLoading(true);
    getCurrentUser(token)
      .then(async (me) => {
        if (cancelled) return;
        setUser(me);
        if (me.role === 'EXAM_MANAGER' || me.role === 'ADMIN') {
          const list = await listPublicExams(token);
          if (!cancelled) {
            setExams(list);
            if (list.length > 0 && !selectedExamId) {
              setSelectedExamId(list[0].id);
            }
          }
        }
      })
      .catch(() => {
        if (cancelled) return;
        localStorage.removeItem(TOKEN_STORAGE_KEY);
        setToken('');
        setUser(null);
      })
      .finally(() => {
        if (!cancelled) setAuthLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token, selectedExamId]);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);
    try {
      const res = await loginWithPassword(loginEmail.trim(), loginPassword);
      localStorage.setItem(TOKEN_STORAGE_KEY, res.accessToken);
      setToken(res.accessToken);
      setLoginPassword('');
    } catch (err) {
      showError(err, 'Đăng nhập thất bại');
    }
  };

  const handleExportExcel = async () => {
    if (!token || !selectedExamId.trim()) return;
    setExporting(true);
    setNotice(null);
    try {
      const fileName = await exportExamResultsExcel(
        token,
        selectedExamId.trim(),
      );
      setNotice({
        type: 'ok',
        text: `Đã xuất bảng điểm thành công: ${fileName}`,
      });
    } catch (err) {
      showError(err, 'Không thể xuất bảng điểm Excel');
    } finally {
      setExporting(false);
    }
  };

  const handleDownloadTemplate = async () => {
    if (!token) return;
    setDownloadingTemplate(true);
    setNotice(null);
    try {
      const fileName = await downloadQuestionImportTemplate(token);
      setNotice({ type: 'ok', text: `Đã tải file mẫu: ${fileName}` });
    } catch (err) {
      showError(err, 'Không thể tải file Excel mẫu');
    } finally {
      setDownloadingTemplate(false);
    }
  };

  const pickFile = (file: File | null | undefined) => {
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.xlsx') && !lower.endsWith('.docx')) {
      setNotice({
        type: 'err',
        text: 'Chỉ chấp nhận file Excel (.xlsx) hoặc Word (.docx)',
      });
      return;
    }
    setNotice(null);
    setSelectedFile(file);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const dropped = e.dataTransfer.files?.[0];
    pickFile(dropped);
  };

  const handleImportSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || !selectedExamId.trim() || !selectedFile) return;
    setImporting(true);
    setNotice(null);
    try {
      const res = await importExamQuestionsFile(
        token,
        selectedExamId.trim(),
        selectedFile,
        replaceExisting,
      );
      setImportResult(res);
      setSelectedFile(null);
      setModalOpen(false);
      setNotice({
        type: 'ok',
        text: `Đã nạp thành công ${res.importedCount} câu hỏi (bỏ qua ${res.skippedCount} dòng lỗi).`,
      });
    } catch (err) {
      showError(err, 'Nhập câu hỏi thất bại');
    } finally {
      setImporting(false);
    }
  };

  if (authLoading) {
    return (
      <section className="panel">
        <p className="subtitle">Đang kiểm tra quyền truy cập...</p>
      </section>
    );
  }

  if (!user) {
    return (
      <section className="panel narrow">
        <h2 className="section-title">
          Đăng nhập để Xuất Excel &amp; Nhập Đề thi
        </h2>
        <p className="subtitle">
          Sử dụng tài khoản <code>EXAM_MANAGER</code> hoặc <code>ADMIN</code>.
        </p>
        {notice && (
          <div className={`alert alert-${notice.type}`}>{notice.text}</div>
        )}
        <form className="form-stack" onSubmit={(e) => void handleLogin(e)}>
          <label className="field">
            <span>Email</span>
            <input
              type="email"
              required
              value={loginEmail}
              onChange={(e) => setLoginEmail(e.target.value)}
              placeholder="teacher@example.com"
            />
          </label>
          <label className="field">
            <span>Mật khẩu</span>
            <input
              type="password"
              required
              value={loginPassword}
              onChange={(e) => setLoginPassword(e.target.value)}
              placeholder="••••••••"
            />
          </label>
          <button type="submit" className="btn-primary">
            Đăng nhập
          </button>
        </form>
      </section>
    );
  }

  if (!canManage) {
    return (
      <section className="panel">
        <h2 className="section-title">Không đủ quyền truy cập</h2>
        <p className="subtitle">
          Chức năng Xuất Bảng điểm Excel &amp; Import Đề Word/Excel chỉ dành cho{' '}
          <code>EXAM_MANAGER</code> hoặc <code>ADMIN</code>.
        </p>
      </section>
    );
  }

  return (
    <div className="classes-layout">
      <section className="panel">
        <h2 className="section-title">
          Xuất Bảng điểm Excel &amp; Nhập Đề thi Word/Excel
        </h2>
        <p className="subtitle">
          Chọn đề thi cần xuất báo cáo điểm (.xlsx) hoặc nạp nhanh hàng loạt câu
          hỏi từ file Word (.docx) / Excel (.xlsx).
        </p>
        <div className="row-gap">
          {exams.length > 0 && (
            <select
              className="proctor-select"
              value={selectedExamId}
              onChange={(e) => setSelectedExamId(e.target.value)}
            >
              <option value="">-- Chọn đề thi --</option>
              {exams.map((exam) => (
                <option key={exam.id} value={exam.id}>
                  {exam.title} ({exam.status})
                </option>
              ))}
            </select>
          )}
          <input
            className="proctor-input"
            type="text"
            value={selectedExamId}
            onChange={(e) => setSelectedExamId(e.target.value)}
            placeholder="Hoặc nhập Exam ObjectId (24 ký tự)..."
          />
        </div>
      </section>

      {notice && (
        <div className={`alert alert-${notice.type}`}>{notice.text}</div>
      )}

      <div className="grid-two">
        <section className="panel">
          <h3 className="section-title">Xuất Bảng điểm Excel (.xlsx)</h3>
          <p className="subtitle">
            Xuất file gồm 2 trang tính: <strong>Bảng điểm chi tiết</strong> và{' '}
            <strong>Thống kê tổng quan &amp; Phổ điểm</strong>.
          </p>
          <button
            type="button"
            className="btn-primary"
            disabled={exporting || !selectedExamId.trim()}
            onClick={() => void handleExportExcel()}
          >
            {exporting ? 'Đang tạo file Excel...' : 'Xuất Bảng điểm Excel (.xlsx)'}
          </button>
        </section>

        <section className="panel">
          <h3 className="section-title">Nhập Đề thi từ Word / Excel</h3>
          <p className="subtitle">
            Hỗ trợ nạp nhanh 50+ câu hỏi (1 đáp án, nhiều đáp án, Đúng/Sai) vào
            đề thi ở trạng thái <code>DRAFT</code>.
          </p>
          <div className="actions">
            <button
              type="button"
              className="btn-primary"
              disabled={!selectedExamId.trim()}
              onClick={() => {
                setSelectedFile(null);
                setModalOpen(true);
              }}
            >
              Mở Modal Kéo thả File (.docx / .xlsx)
            </button>
            <button
              type="button"
              disabled={downloadingTemplate}
              onClick={() => void handleDownloadTemplate()}
            >
              {downloadingTemplate ? 'Đang tải...' : 'Tải file Excel mẫu'}
            </button>
          </div>
        </section>
      </div>

      <section className="panel">
        <h3 className="section-title">Định dạng file Word (.docx) hỗ trợ</h3>
        <pre className="code-block">{`Câu 1: Thủ đô của Việt Nam là gì?
A. TP. Hồ Chí Minh
*B. Hà Nội
C. Đà Nẵng
D. Huế

Câu 2: [MULTIPLE_CHOICE] Chọn các số nguyên tố:
A. 2
B. 4
C. 5
D. 9
Đáp án: A, C`}</pre>
      </section>

      {importResult && (
        <section className="panel">
          <h3 className="section-title">
            Kết quả Import gần nhất ({importResult.importedCount} câu thành công
            / {importResult.skippedCount} dòng lỗi)
          </h3>
          {importResult.errors.length > 0 && (
            <div className="alert alert-err" style={{ marginBottom: 12 }}>
              {importResult.errors.map((err, idx) => (
                <div key={idx}>
                  Dòng/Câu #{err.row}: {err.message}
                </div>
              ))}
            </div>
          )}
          <div className="list-stack">
            {importResult.questions.slice(0, 10).map((q) => (
              <div key={q.id} className="status-row">
                <div>
                  <strong>
                    Câu {q.position}: {q.content}
                  </strong>
                  <div className="muted small">
                    {q.options.length} đáp án · Đúng:{' '}
                    {q.options
                      .filter((o) => o.isCorrect)
                      .map((o) => String.fromCharCode(65 + o.position))
                      .join(', ')}
                  </div>
                </div>
                <span className="badge badge-info">{q.type}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {modalOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Nhập câu hỏi từ file Word hoặc Excel"
        >
          <div className="modal-card">
            <div className="detail-header">
              <h3 className="section-title">Kéo thả file đề thi (.xlsx / .docx)</h3>
              <button type="button" onClick={() => setModalOpen(false)}>
                Đóng
              </button>
            </div>

            <form
              className="form-stack"
              onSubmit={(e) => void handleImportSubmit(e)}
            >
              <div
                className={`dropzone ${dragging ? 'dragging' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.docx"
                  style={{ display: 'none' }}
                  onChange={(e) => pickFile(e.target.files?.[0])}
                />
                {selectedFile ? (
                  <div>
                    <strong>{selectedFile.name}</strong>
                    <div className="muted small">
                      {(selectedFile.size / 1024).toFixed(1)} KB — Nhấp để đổi
                      file
                    </div>
                  </div>
                ) : (
                  <div>
                    <strong>Kéo thả file .xlsx hoặc .docx vào đây</strong>
                    <div className="muted small">
                      Hoặc nhấp để chọn từ máy tính (tối đa 5MB)
                    </div>
                  </div>
                )}
              </div>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={replaceExisting}
                  onChange={(e) => setReplaceExisting(e.target.checked)}
                />
                <span>Thay thế toàn bộ câu hỏi hiện có của đề thi này</span>
              </label>

              <div className="actions">
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={importing || !selectedFile}
                >
                  {importing ? 'Đang bóc tách & lưu câu hỏi...' : 'Bắt đầu Import'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadTemplate()}
                >
                  Tải file Excel mẫu
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
