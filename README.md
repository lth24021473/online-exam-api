# Online Exam API (`online-exam-api`)

> **Tài liệu kiến trúc hệ thống và đặc tả kỹ thuật** của nền tảng thi trắc nghiệm trực tuyến (**Online Exam System**), bao gồm REST API backend (NestJS + Prisma + MongoDB + Redis + BullMQ + S3/MinIO + Socket.IO) và giao diện frontend (React + Vite + TypeScript) trong cùng một monorepo.

---

## Mục lục

1. [Tổng quan & Công nghệ sử dụng](#1-tổng-quan--công-nghệ-sử-dụng)
2. [Cấu trúc Repository](#2-cấu-trúc-repository)
3. [Kiến trúc hệ thống (Pha 1 → Pha 2)](#3-kiến-trúc-hệ-thống-pha-1--pha-2)
   - [3.1. Tiến hóa kiến trúc & 8 Cloud Design Patterns](#31-tiến-hóa-kiến-trúc--8-cloud-design-patterns)
   - [3.2. Sơ đồ kiến trúc tổng thể](#32-sơ-đồ-kiến-trúc-tổng-thể)
   - [3.3. Sơ đồ luồng làm bài, Auto-save bất đồng bộ & Chấm điểm CQRS](#33-sơ-đồ-luồng-làm-bài-auto-save-bất-đồng-bộ--chấm-điểm-cqrs)
4. [Đặc tả dự án](#4-đặc-tả-dự-án)
   - [4.1. Đặc tả chức năng theo vai trò (RBAC)](#41-đặc-tả-chức-năng-theo-vai-trò-rbac)
   - [4.2. Quy tắc nghiệp vụ cốt lõi](#42-quy-tắc-nghiệp-vụ-cốt-lõi)
   - [4.3. Đặc tả phi chức năng](#43-đặc-tả-phi-chức-năng)
   - [4.4. Kiến trúc dữ liệu & Sơ đồ ERD](#44-kiến-trúc-dữ-liệu--sơ-đồ-erd)
   - [4.5. Đặc tả API (REST & WebSocket)](#45-đặc-tả-api-rest--websocket)
5. [Kiểm thử hiệu năng & Dẫn chứng Benchmark Kaggle CPU](#5-kiểm-thử-hiệu-năng--dẫn-chứng-benchmark-kaggle-cpu)
   - [5.1. Baseline Pha 1 — Kaggle CPU (10 VU)](#51-baseline-pha-1--kaggle-cpu-10-vu)
   - [5.2. Đối chiếu cùng mức tải 10 VU (Pha 1 vs Pha 2)](#52-đối-chiếu-cùng-mức-tải-10-vu-pha-1-vs-pha-2)
   - [5.3. Kiểm thử chịu tải Pha 2 — Kaggle CPU (400 VU)](#53-kiểm-thử-chịu-tải-pha-2--kaggle-cpu-400-vu)
6. [Hướng dẫn cài đặt, cấu hình và vận hành](#6-hướng-dẫn-cài-đặt-cấu-hình-và-vận-hành)
7. [Kiểm tra Repository Public](#7-kiểm-tra-repository-public)

---

## 1. Tổng quan & Công nghệ sử dụng

`online-exam-api` cung cấp hạ tầng thi trắc nghiệm trực tuyến với ba nhóm người dùng theo cơ chế phân quyền dựa trên vai trò (**RBAC**): `STUDENT` (thí sinh), `EXAM_MANAGER` (giảng viên / người tạo đề và quản lý lớp học) và `ADMIN` (quản trị tài khoản và phân quyền hệ thống).

| Thành phần | Công nghệ & Phiên bản chính | Vai trò trong hệ thống |
| :--- | :--- | :--- |
| **Backend API** | NestJS 12, TypeScript 6, Express (`100kb` JSON limit) | REST API chuẩn `/api/v1`, Swagger OpenAPI (`/docs`), validation pipe |
| **ORM & Database** | Prisma 6.19, MongoDB 8.0 Replica Set (`rs0`) | Lưu trữ dữ liệu nghiệp vụ, hỗ trợ multi-document ACID transactions |
| **Cache & Queue** | Redis 7 Alpine (AOF), `ioredis` 6, BullMQ 6.7 (`@nestjs/bullmq`) | Cache-Aside, Rate Limiting phân tán, hàng đợi lưu đáp án/chốt bài/thống kê |
| **Realtime Proctoring** | Socket.IO 4.8 (`@nestjs/websockets`, namespace `/proctoring`) | Giám sát phòng thi trực tiếp, heartbeat trạng thái thí sinh, cảnh báo vi phạm |
| **Object Storage** | AWS S3 SDK v3 (`@aws-sdk/client-s3`, presigner), MinIO | Cấp presigned URL (Valet Key) để client upload trực tiếp `avatar`/`cover` |
| **Bảo mật & Vận hành** | `bcrypt` 6, `@nestjs/jwt`, `@nestjs/throttler`, `@nestjs/terminus`, `@nestjs/schedule` | Băm mật khẩu, JWT access/refresh, thu hồi token, throttler, liveness/readiness probes |
| **Tiện ích nghiệp vụ** | `exceljs`, `mammoth`, `nodemailer` | Import câu hỏi từ Word/Excel, xuất bảng điểm `.xlsx`, gửi mã đặt lại mật khẩu |
| **Frontend UI** | React 19, Vite 6, TypeScript 5.8, Tailwind CSS 4, React Router 7, Axios, KaTeX, `highlight.js`, `socket.io-client` | Giao diện làm bài, hiển thị công thức toán & mã nguồn, quản trị đề/lớp/giám sát |
| **Container & Test** | Docker Compose, Jest 30, Supertest, `oxlint`, ESLint, k6 | Khởi chạy đồng bộ `api`, `mongo`, `redis`, `minio`; kiểm thử đơn vị, E2E và tải |

---

## 2. Cấu trúc Repository

Dự án được tổ chức theo mô hình monorepo gồm hai ứng dụng ngang hàng `backend/` và `frontend/` cùng hạ tầng Docker Compose và tài liệu kiến trúc:

```text
online-exam-api/
├── backend/
│   ├── prisma/
│   │   ├── schema.prisma                  # Mô hình dữ liệu MongoDB (13 models, 6 enums)
│   │   ├── setup-mongo-ttl.ts             # Thiết lập index đặc thù MongoDB (partial unique & TTL)
│   │   └── migrate-options.ts             # Script hỗ trợ chuyển đổi dữ liệu option cũ
│   ├── src/
│   │   ├── auth/                          # Đăng ký, đăng nhập, refresh, logout, forgot/reset/change password, Guards
│   │   ├── users/                         # Hồ sơ cá nhân (/users/me), presigned upload, quản trị /admin/users
│   │   ├── classrooms/                    # Lớp học mã 6 ký tự, duyệt thành viên, gán/cô lập đề thi
│   │   ├── exams/                         # CRUD đề thi, vòng đời DRAFT/PUBLISHED/CLOSED/REOPEN, import/export
│   │   │   ├── questions/                 # CRUD & import câu hỏi (SINGLE/MULTIPLE/TRUE_FALSE), chuẩn hóa rich content
│   │   │   └── materialized-views/        # CQRS ExamLeaderboardService & ExamStatsWorker
│   │   ├── attempts/                      # Bắt đầu/tiếp tục thi, buffer đáp án, Worker lưu bài/hết hạn, chấm điểm
│   │   ├── proctoring/                    # WebSocket Gateway (/proctoring) & snapshot phòng thi trực tiếp
│   │   ├── storage/                       # Sinh presigned S3/MinIO/R2 upload URL (Valet Key)
│   │   ├── redis/                         # RedisService & kết nối ioredis
│   │   ├── queue/                         # Định nghĩa 3 BullMQ queues + retry/DLQ options
│   │   ├── mail/                          # MailService gửi email đặt lại mật khẩu qua SMTP
│   │   ├── health/                        # Terminus health probes (/health, /health/live, /health/ready)
│   │   ├── common/throttler/              # RedisThrottlerStorage & user/IP tracker
│   │   ├── config/                        # Kiểm tra biến môi trường lúc khởi động (env.validation.ts)
│   │   └── database/                      # PrismaService, mongo-indexes.ts, mongo-conflict-retry.ts
│   ├── benchmarks/                        # Kịch bản k6, notebook Kaggle CPU, kết quả đo Pha 1 & Pha 2
│   ├── test/                              # Bộ kiểm thử E2E (Supertest)
│   └── .env.example                       # Mẫu cấu hình biến môi trường backend
├── frontend/
│   └── src/
│       ├── api/                           # Axios client & silent token refresh
│       ├── auth/                          # AuthContext & bảo vệ route theo RBAC
│       ├── attempts/                      # Trạng thái phòng thi, auto-save, khôi phục khi mất mạng
│       └── pages/                         # Các trang Student, Exam Manager, Admin, Live Proctoring
├── docs/
│   ├── images/                            # Ảnh chụp dẫn chứng benchmark Kaggle CPU
│   └── system-architecture.md             # Tài liệu chi tiết kiến trúc và các luồng nghiệp vụ
├── docker-compose.yml                     # Khởi chạy api, mongo (rs0), redis (AOF), minio, minio-init
└── package.json                           # Scripts điều phối monorepo
```

---

## 3. Kiến trúc hệ thống (Pha 1 → Pha 2)

### 3.1. Tiến hóa kiến trúc & 8 Cloud Design Patterns

Hệ thống được phát triển qua hai pha rõ rệt nhằm đảm bảo tính đúng đắn dữ liệu trước khi mở rộng khả năng chịu tải đồng thời cao:

- **Pha 1 (Core Modular Monolith)**: Xây dựng theo kiến trúc phân tầng (**Controller → Service → Repository → Prisma → MongoDB Replica Set `rs0`**). Xác thực JWT kiểm tra trực tiếp `RevokedToken` và `User.authVersion` trong MongoDB; mọi thao tác quan trọng (tạo lượt thi, nộp bài, xóa đề) chạy trong giao dịch ACID; khởi tạo lượt thi sử dụng khóa ghi mức tài liệu đề (`lockExamStatus`) để tránh trùng lượt đang làm.
- **Pha 2 (Cloud-Native Architecture)**: Nâng cấp bằng Redis 7, BullMQ, Object Storage S3/MinIO và **8 mẫu thiết kế đám mây (Azure Cloud Design Patterns)** để triệt tiêu điểm nghẽn database khi hàng trăm thí sinh truy cập đồng thời:

| # | Mẫu thiết kế (Pattern) | Thành phần cài đặt thực tế | Vấn đề giải quyết |
| :-: | :--- | :--- | :--- |
| 1 | **Cache-Aside** | `AuthSessionService`, `ExamCacheService` | Cache phiên user `user:auth:{userId}` (15 phút), blacklist `revoked:{sha256}` tra cứu `O(1)`, tách 2 key đề thi `exam:student:{examId}` (ẩn đáp án) và `exam:grading:{examId}` (có `isCorrect`, TTL 15 phút), danh sách đề công khai `exam:published:public` (TTL 10 phút) và `user:exam-stats:{userId}` (TTL 120s). Tự động xóa cache khi đổi quyền hoặc sửa/đóng/mở/xóa đề. |
| 2 | **Queue-Based Load Leveling (Write-Behind)** | `AttemptAnswerBufferService`, `AnswerSaveWorker`, `answer-save-queue` | Lưu đáp án tức thì vào Redis Hash buffer (TTL 24 giờ), debounce 3 giây trước khi đẩy job `save-answer` vào BullMQ để xả theo batch xuống MongoDB (tối đa 5 lần thử, exponential backoff 500 ms, giữ job lỗi trong DLQ `removeOnFail: false`). |
| 3 | **Scheduler Agent Supervisor** | `AttemptExpiryService`, `AttemptExpiryWorker`, `attempt-expiry-queue` | Đặt delayed job `expire-attempt` (`jobId: expire-{attemptId}`) đúng thời điểm `deadlineAt` để tự động chốt/chấm bài hết giờ; kết hợp fail-safe Cron mỗi phút (`*/1 * * * *`, batch 50) cứu hộ các bài quá hạn nếu tiến trình bị khởi động lại. |
| 4 | **CQRS & Materialized View** | `ExamLeaderboardService`, `ExamStatsWorker`, `exam-stats-queue`, models `ExamLeaderboard` & `ExamSummaryStats` | Tách truy vấn đọc bảng xếp hạng và thống kê toàn đề khỏi collection `Attempt` thô; cập nhật bất đồng bộ có deduplication/debounce 3 giây mỗi khi có bài nộp hoặc thay đổi kết quả. |
| 5 | **Valet Key** | `UsersController`, `StorageService` (`@aws-sdk/client-s3`) | Không nhận chuỗi Base64 qua Express (giới hạn body `100kb`). Backend cấp presigned `PUT` URL (hạn 300 giây) để client đẩy ảnh nhị phân trực tiếp lên MinIO/S3/R2 rồi lưu URL công khai qua `PATCH /users/me`. |
| 6 | **Distributed Throttling** | `AppModule`, `AuthController`, `AttemptsController`, `ClassroomsController`, `RedisThrottlerStorage` | Đồng bộ bộ đếm giới hạn tốc độ trên Redis giữa mọi replica API: mặc định 120 req/phút theo user/IP; các route Auth 5 req/phút; lưu đáp án 60 req/phút/user; classrooms 10 req/phút; hỗ trợ `TRUST_PROXY`. |
| 7 | **Retry with Full Jitter & Fine-Grained Concurrency** | `retryWithWriteConflict` (`mongo-conflict-retry.ts`), `setupAttemptInProgressIndex` (`mongo-indexes.ts`) | Thay thế khóa thô `lockExamStatus` bằng partial unique index `uniq_attempt_user_exam_in_progress` trên `(userId, examId)` khi `status = IN_PROGRESS`; mọi xung đột ghi MongoDB tự động retry theo exponential backoff + full jitter. |
| 8 | **Health Endpoint Monitoring & External Config** | `HealthController` (`@nestjs/terminus`), `env.validation.ts` | Cung cấp `/health/live` và `/health/ready` (kiểm tra MongoDB + Redis ping timeout 2s, bỏ qua throttle) cho Docker/orchestrator; kiểm tra toàn bộ biến môi trường hợp lệ ngay khi khởi động. |

---

### 3.2. Sơ đồ kiến trúc tổng thể

```mermaid
flowchart TB
    subgraph ClientLayer["Tầng Giao Diện & Giám Sát Client"]
        WebUI["React 19 + Vite SPA (Student / Manager / Admin)"]
        ProctorClient["Client Proctoring & Socket.IO Client"]
    end

    subgraph SecurityPipeline["Cổng Bảo Mật & Tiền Xử Lý NestJS"]
        ExpressLimit["CORS + Body Limit (100kb) + ValidationPipe"]
        RateLimit["ThrottlerGuard (RedisThrottlerStorage)"]
        AuthGuards["JwtAuthGuard (Revoked Check + authVersion) -> RolesGuard"]
        ExpressLimit --> RateLimit --> AuthGuards
    end

    subgraph BackendCore["Tầng Nghiệp Vụ & Workers (NestJS 12)"]
        AuthUsers["AuthModule & UsersModule (RBAC, Password Reset, Profile)"]
        ClassroomExam["ClassroomsModule, ExamsModule & QuestionsModule"]
        AttemptCore["AttemptsModule + AttemptAnswerBuffer + AttemptExpiry"]
        ProctorGW["ExamProctorGateway (WebSocket /proctoring)"]
        CQRSView["Materialized Views (ExamLeaderboard & ExamStatsWorker)"]
        SupportMods["StorageModule (Valet Key), MailModule, HealthModule"]
    end

    subgraph DataInfra["Tầng Dữ Liệu & Hạ Tầng"]
        MongoDB[("MongoDB 8.0 Replica Set rs0 (ACID + Partial Unique Index)")]
        Redis[("Redis 7 Alpine AOF (Cache-Aside, Throttler, Answer Buffer)")]
        BullMQ["BullMQ Queues (answer-save, attempt-expiry, exam-stats)"]
        S3MinIO["Object Storage (MinIO / AWS S3 / Cloudflare R2)"]
        SMTP["SMTP Server (Password Reset Email)"]
    end

    WebUI -->|"REST HTTPS /api/v1"| ExpressLimit
    ProctorClient -->|"WebSocket /proctoring"| ProctorGW
    WebUI -.->|"PUT Binary Image (Presigned URL)"| S3MinIO

    AuthGuards --> AuthUsers
    AuthGuards --> ClassroomExam
    AuthGuards --> AttemptCore
    AuthGuards --> SupportMods

    AuthUsers --> MongoDB
    AuthUsers --> Redis
    ClassroomExam --> MongoDB
    ClassroomExam --> Redis
    AttemptCore --> MongoDB
    AttemptCore --> Redis
    AttemptCore --> BullMQ
    BullMQ --> Redis
    BullMQ --> AttemptCore
    BullMQ --> CQRSView
    CQRSView --> MongoDB
    ProctorGW --> AttemptCore
    SupportMods --> S3MinIO
    SupportMods --> SMTP
    SupportMods --> MongoDB
    SupportMods --> Redis
```

---

### 3.3. Sơ đồ luồng làm bài, Auto-save bất đồng bộ & Chấm điểm CQRS

```mermaid
sequenceDiagram
    autonumber
    actor Student as Thí sinh
    participant UI as Frontend (Room & Proctoring)
    participant API as AttemptsController / Service
    participant Redis as Redis Cache & Buffer
    participant Queue as BullMQ (Workers)
    participant DB as MongoDB (rs0 ACID)

    Note over Student,DB: 1. Bắt đầu hoặc tiếp tục làm bài (Idempotent)
    Student->>UI: Nhấn "Bắt đầu làm bài"
    UI->>API: POST /api/v1/exams/:examId/attempts
    API->>Redis: Đọc exam:student:{examId} (ẩn đáp án đúng)
    alt Cache miss
        API->>DB: Truy vấn đề thi & câu hỏi
        API->>Redis: Ghi cache exam:student:{examId}
    end
    API->>DB: Kiểm tra lịch thi, maxAttempts & tạo/resume Attempt (Partial Unique Index)
    API->>Queue: Đặt delayed job expire-attempt tại deadlineAt (attempt-expiry-queue)
    API-->>UI: 201 Created (Attempt + deadlineAt + Câu hỏi)

    Note over Student,DB: 2. Lưu đáp án realtime (Write-Behind) & Giám sát (Proctoring)
    par Chọn đáp án
        Student->>UI: Chọn phương án câu X
        UI->>API: PUT /api/v1/attempts/:attemptId/answers/:questionId
        API->>Redis: Ghi vào Redis Hash buffer (TTL 24h)
        API->>Queue: Debounce 3s -> đẩy save-answer (answer-save-queue)
        API-->>UI: 200 OK (Phản hồi tức thì)
        Queue->>DB: AnswerSaveWorker xả batch xuống Answer
    and Giám sát trực tiếp
        UI->>API: WS /proctoring (student:heartbeat / student:violation) hoặc POST .../violations
        API->>DB: Ghi AttemptViolation & tăng violationCount
        alt violationCount >= maxViolations
            API->>DB: Chốt bài với terminatedReason = VIOLATION_LIMIT_EXCEEDED
            API-->>UI: Buộc kết thúc lượt thi
        end
    end

    Note over Student,DB: 3. Nộp bài hoặc Tự động hết giờ -> Chấm điểm & Cập nhật CQRS View
    alt Thí sinh nộp bài HOẶC Worker AttemptExpiry kích hoạt tại deadlineAt
        UI->>API: POST /api/v1/attempts/:attemptId/submit
        API->>Redis: Đọc & flush đáp án còn lại trong buffer
        API->>Redis: Đọc exam:grading:{examId} (chứa isCorrect)
        API->>DB: ACID Transaction -> Chốt SUBMITTED, tính điểm thang 10, hủy delayed job
        API->>Queue: Đẩy recalculate-exam-stats (debounce 3s, exam-stats-queue)
        API-->>UI: 200 OK (Điểm số & chi tiết đối chiếu)
        Queue->>DB: ExamStatsWorker cập nhật ExamLeaderboard & ExamSummaryStats
    end
```

---

## 4. Đặc tả dự án

### 4.1. Đặc tả chức năng theo vai trò (RBAC)

| Vai trò | Nhóm chức năng được phép thực hiện |
| :--- | :--- |
| **Khách (Chưa đăng nhập)** | • Đăng ký tài khoản (`STUDENT`), đăng nhập, làm mới token (`refresh`), yêu cầu mã đặt lại mật khẩu 6 số qua email (`forgot-password`) và đặt lại mật khẩu (`reset-password`).<br/>• Kiểm tra sức khỏe container (`/health`, `/health/live`, `/health/ready`). |
| **`STUDENT` (Thí sinh)** | • Quản lý hồ sơ cá nhân, đổi mật khẩu, upload `avatar`/`cover` qua Valet Key, đăng xuất (thu hồi token).<br/>• Tham gia/rời lớp học bằng mã lớp 6 ký tự và mật khẩu; xem danh sách lớp đã tham gia, thành viên và đề thi trong lớp; xem danh sách bài tập/nhiệm vụ được giao (`/exams/assignments`).<br/>• Xem danh sách và chi tiết đề `PUBLISHED` hợp lệ (không bao giờ thấy `isCorrect` hoặc đáp án đúng trước khi nộp bài).<br/>• Bắt đầu/tiếp tục lượt thi, lưu/đổi đáp án realtime, hủy bài (`CANCELLED`), nộp bài, xem kết quả và lịch sử thi; gửi heartbeat và sự kiện giám sát qua WebSocket `/proctoring`. |
| **`EXAM_MANAGER` (Giáo viên / Người ra đề)** | • Toàn bộ quyền lớp học phía quản lý: tạo lớp (sinh mã 6 ký tự duy nhất, đổi mã mới), cập nhật/xóa lớp, bật cơ chế duyệt thành viên (`requireApproval`), duyệt/từ chối/xóa học sinh khỏi lớp, gán hoặc gỡ đề thi vào lớp.<br/>• Tạo đề `DRAFT`, cấu hình thời lượng, khung giờ mở/đóng (`opensAt`, `closesAt`), số lượt làm tối đa (`maxAttempts`), mã truy cập (`accessCode`), bật/tắt giám sát và ngưỡng vi phạm (`enableProctoring`, `maxViolations`).<br/>• Soạn, sửa, xóa câu hỏi (`SINGLE_CHOICE`, `MULTIPLE_CHOICE`, `TRUE_FALSE`), tải mẫu Excel và import hàng loạt câu hỏi từ `.xlsx`/`.docx`.<br/>• Xuất bản (`PUBLISHED`), đóng (`CLOSED`), mở lại (`REOPEN`), xóa vĩnh viễn đề ở mọi trạng thái; theo dõi phòng thi trực tiếp (`/exams/:id/live` + WebSocket), xem thống kê/kết quả phân trang và xuất bảng điểm Excel (`.xlsx`). |
| **`ADMIN` (Quản trị viên)** | • Toàn bộ quyền quản lý đề thi và lớp học trên phạm vi toàn hệ thống (không bị giới hạn chỉ đề/lớp do mình sở hữu).<br/>• Xem danh sách người dùng có tìm kiếm/phân trang (`/admin/users`), xem chi tiết (`/admin/users/:id`) và đổi vai trò tài khoản (`/admin/users/:id/role`).<br/>• **Chính sách bảo toàn dữ liệu**: Không hỗ trợ API xóa tài khoản người dùng (`DELETE /admin/users/:id` đã được loại bỏ khỏi hệ thống). |

---

### 4.2. Quy tắc nghiệp vụ cốt lõi

1. **Xác thực, phiên đăng nhập và `authVersion`**:
   - Đăng nhập/đăng ký cấp `accessToken` (15 phút) và `refreshToken` (7 ngày). Đăng ký luôn gán vai trò mặc định `STUDENT`, không cho tự nâng quyền.
   - Đăng xuất lưu SHA-256 hash của JWT vào `RevokedToken` (MongoDB) đồng thời ghi vào Redis với TTL khớp thời hạn `exp`.
   - Đổi vai trò hoặc đặt lại/đổi mật khẩu làm tăng `User.authVersion` và xóa cache `user:auth:{userId}`, vô hiệu hóa tức thì mọi JWT cũ. Gán lại cùng vai trò hiện tại không làm mất phiên đang hoạt động.
2. **Cô lập đề thi theo lớp học (Classroom Isolation)**:
   - Đề thi có `classroomId` không xuất hiện trong danh mục đề công khai của hệ thống. Chỉ học sinh có trạng thái `APPROVED` trong lớp đó mới thấy và làm được bài qua API lớp học hoặc `/exams/assignments`.
3. **Vòng đời đề thi & Nội dung câu hỏi**:
   - Chỉ được sửa thông tin đề hoặc thêm/sửa/xóa câu hỏi khi đề ở trạng thái `DRAFT`.
   - Xuất bản (`PUBLISHED`) yêu cầu tối thiểu 1 câu hỏi; mỗi câu hỏi phải có tối thiểu 2 lựa chọn có nội dung và thỏa điều kiện đáp án đúng theo loại câu hỏi (`SINGLE_CHOICE`, `MULTIPLE_CHOICE`, `TRUE_FALSE`).
   - Đóng đề (`CLOSED`) chặn tạo lượt làm bài mới nhưng cho phép thí sinh đang có lượt `IN_PROGRESS` tiếp tục lưu đáp án và nộp bài bình thường. Mở lại (`REOPEN`) chuyển đề từ `CLOSED` về `PUBLISHED` và bảo toàn toàn bộ lịch sử đợt thi cũ.
   - Xóa vĩnh viễn đề (`DELETE /exams/:id`) áp dụng cho mọi trạng thái (`DRAFT`/`PUBLISHED`/`CLOSED`), thực thi trong một ACID transaction để dọn sạch đáp án, vi phạm, lượt làm, lựa chọn, câu hỏi và đề thi.
4. **Quy tắc làm bài, Chấm điểm & Giám sát**:
   - `deadlineAt = min(startedAt + durationMinutes, closesAt)` (nếu có `closesAt`). Tải lại trang hoặc bắt đầu lại khi còn `IN_PROGRESS` sẽ tiếp tục lượt thi cũ và giữ nguyên `deadlineAt` (không cộng thêm thời gian).
   - Xáo trộn thứ tự câu hỏi/lựa chọn được lưu cố định theo từng lượt thi trong `Attempt.shuffledMapping`.
   - Chấm điểm thang 10 hoàn toàn ở backend (bao gồm hỗ trợ chấm điểm từng phần cho `MULTIPLE_CHOICE`). Nộp bài là thao tác idempotent; hủy bài chuyển trạng thái sang `CANCELLED` và giữ lại đáp án đã lưu.
   - Vi phạm giám sát gồm 6 loại (`TAB_SWITCH`, `FULLSCREEN_EXIT`, `DEVTOOLS_OPEN`, `CLIPBOARD_ACTION`, `MULTIPLE_FACES`, `NO_FACE_DETECTED`). Nếu `enableProctoring = true` và `violationCount >= maxViolations`, hệ thống tự động chấm dứt và chốt bài thi.

---

### 4.3. Đặc tả phi chức năng

- **Bảo mật dữ liệu & Chống lạm dụng**:
  - Băm mật khẩu với `bcrypt`; validate toàn bộ DTO đầu vào bằng `ValidationPipe` (`whitelist: true`, `forbidNonWhitelisted: true`, `transform: true`); giới hạn body JSON/URL-encoded `100kb`.
  - Tách biệt hoàn toàn payload đề thi học sinh (`exam:student:{examId}`) và khóa chấm điểm (`exam:grading:{examId}`) để tránh rò rỉ đáp án qua cache.
  - Chuẩn hóa nội dung câu hỏi/lựa chọn để hỗ trợ Markdown + KaTeX và chặn XSS ngoài code block.
  - Giới hạn tần suất phân tán bằng Redis trên các route nhạy cảm (Auth: 5 req/phút; Save Answer: 60 req/phút/user; chung: 120 req/phút).
- **Tính toàn vẹn & Chống tranh chấp (Concurrency Safety)**:
  - MongoDB Replica Set `rs0` bảo đảm multi-document ACID transactions cho giao dịch chấm điểm và xóa đề.
  - Partial unique index `uniq_attempt_user_exam_in_progress` đảm bảo một học sinh không bao giờ mở được 2 lượt `IN_PROGRESS` cho cùng một đề khi bấm bắt đầu đồng thời.
  - Cơ chế `retryWithWriteConflict` (exponential backoff + full jitter) tự động thử lại khi gặp xung đột ghi MongoDB.
  - Redis bật AOF (`--appendonly yes --appendfsync everysec`) để giảm thiểu mất mát bộ đệm đáp án write-behind nếu container khởi động lại.
- **Khả năng quan sát & Độ sẵn sàng**:
  - Endpoint `/health/live` và `/health/ready` tích hợp Docker Compose healthcheck; Redis được thiết kế theo hướng *graceful degradation* (mất cấu hình Redis vẫn không làm sập luồng fallback của ứng dụng, `/health/ready` phản ánh chính xác trạng thái phụ thuộc qua HTTP `503`).
  - BullMQ giữ lại các job thất bại (`removeOnFail: false`) đóng vai trò Dead-Letter Queue (DLQ) phục vụ kiểm tra và replay.

---

### 4.4. Kiến trúc dữ liệu & Sơ đồ ERD

Schema Prisma (`backend/prisma/schema.prisma`) định nghĩa **13 model** trên MongoDB (trong đó `AttemptAnswer` ánh xạ tới collection `Answer`):

```mermaid
erDiagram
    User ||--o{ Exam : "quan ly de"
    User ||--o{ Attempt : "lam bai"
    User ||--o{ Classroom : "quan ly lop"
    User ||--o{ ClassroomMember : "tham gia lop"

    Classroom ||--o{ ClassroomMember : "gom thanh vien"
    Classroom ||--o{ Exam : "co lap de thi"

    Exam ||--o{ Question : "chua cau hoi"
    Exam ||--o{ Attempt : "co luot lam"
    Exam ||--o| ExamSummaryStats : "thong ke CQRS"
    Exam ||--o{ ExamLeaderboard : "xep hang CQRS"

    Question ||--o{ Option : "co lua chon"
    Question ||--o{ AttemptAnswer : "duoc tra loi"

    Option ||--o{ AttemptAnswer : "duoc chon"

    Attempt ||--o{ AttemptAnswer : "chua dap an"
    Attempt ||--o{ AttemptViolation : "ghi nhan vi pham"

    User {
        ObjectId id PK
        string email UK
        string passwordHash
        string fullName
        Role role
        string avatar
        string cover
        string workplace
        string currentResidence
        int authVersion
        datetime createdAt
        datetime updatedAt
    }

    RevokedToken {
        string tokenHash PK
        datetime expiresAt
    }

    PasswordResetToken {
        string tokenHash PK
        string email
        datetime expiresAt
        datetime createdAt
    }

    Classroom {
        ObjectId id PK
        string name
        string code UK
        string description
        string password
        boolean requireApproval
        ObjectId managerId FK
    }

    ClassroomMember {
        ObjectId id PK
        ObjectId classroomId FK
        ObjectId userId FK
        ClassroomMemberStatus status
        datetime joinedAt
        datetime reviewedAt
    }

    Exam {
        ObjectId id PK
        string title
        int durationMinutes
        ExamStatus status
        datetime opensAt
        datetime closesAt
        int maxAttempts
        string accessCode
        boolean enableProctoring
        int maxViolations
        ObjectId managerId FK
        ObjectId classroomId FK
    }

    Question {
        ObjectId id PK
        ObjectId examId FK
        QuestionType type
        string content
        int position
    }

    Option {
        ObjectId id PK
        ObjectId questionId FK
        string content
        int position
        boolean isCorrect
    }

    Attempt {
        ObjectId id PK
        ObjectId userId FK
        ObjectId examId FK
        AttemptStatus status
        datetime startedAt
        datetime deadlineAt
        datetime submittedAt
        int answerVersion
        float score
        int totalQuestions
        int correctCount
        int incorrectCount
        int violationCount
        string terminatedReason
        json shuffledMapping
    }

    AttemptAnswer {
        ObjectId id PK
        ObjectId attemptId FK
        ObjectId questionId FK
        ObjectId selectedOptionId FK
        ObjectIdArray selectedOptionIds
        datetime updatedAt
    }

    AttemptViolation {
        ObjectId id PK
        ObjectId attemptId FK
        ViolationType type
        string detail
        datetime createdAt
    }

    ExamLeaderboard {
        ObjectId id PK
        ObjectId examId FK
        ObjectId userId FK
        string fullName
        float bestScore
        int durationSeconds
        datetime submittedAt
    }

    ExamSummaryStats {
        ObjectId id PK
        ObjectId examId UK
        int totalAttempts
        int submittedCount
        int inProgressCount
        int cancelledCount
        float averageScore
        float highestScore
        float lowestScore
        datetime updatedAt
    }
```

**Chỉ mục (Index) đặc thù tại MongoDB (`src/database/mongo-indexes.ts` & `prisma/setup-mongo-ttl.ts`)**:
- `uniq_attempt_user_exam_in_progress`: Partial unique index `{ userId: 1, examId: 1 }` với điều kiện `{ status: 'IN_PROGRESS' }` (Prisma chưa hỗ trợ cú pháp partial index nên được tạo qua `$runCommandRaw` khi khởi động).
- Các composite index tối ưu truy vấn: `Exam(status, classroomId, publishedAt desc)`, `Exam(managerId, createdAt desc)`, `Attempt(status, deadlineAt)`, `Attempt(examId, status, startedAt desc)`, `ExamLeaderboard(examId, bestScore desc, durationSeconds asc)`.

---

### 4.5. Đặc tả API (REST & WebSocket)

Mọi endpoint REST có tiền tố `/api/v1` (riêng nhóm `Health` phục vụ ở cả `/health/*` và `/api/v1/health/*`). Tài liệu tương tác Swagger phục vụ tại `/docs`.

#### 4.5.1. Auth (`/api/v1/auth`)

| Method & Endpoint | Chức năng | Quyền | Throttle |
| :--- | :--- | :--- | :--- |
| `POST /auth/register` | Đăng ký tài khoản `STUDENT`, cấp `accessToken` (15p) & `refreshToken` (7d) | Public | 5 req/phút |
| `POST /auth/login` | Đăng nhập, cấp cặp token & thông tin user | Public | 5 req/phút (IP + email) |
| `POST /auth/refresh` | Cấp mới cặp `accessToken` & `refreshToken` từ refresh token hợp lệ | Public | 5 req/phút |
| `POST /auth/logout` | Thu hồi JWT hiện tại (MongoDB + Redis), trả `204 No Content` | Đã đăng nhập | 5 req/phút |
| `POST /auth/forgot-password` | Gửi mã xác nhận 6 số / liên kết đặt lại mật khẩu qua email (hạn 15 phút) | Public | 5 req/phút |
| `POST /auth/reset-password` | Đặt lại mật khẩu bằng mã 6 số, tăng `authVersion` hủy phiên cũ | Public | 5 req/phút |
| `POST /auth/change-password` | Đổi mật khẩu chủ động, tăng `authVersion` và trả token mới | Đã đăng nhập | 5 req/phút |

#### 4.5.2. Users & Admin (`/api/v1/users`, `/api/v1/admin/users`)

| Method & Endpoint | Chức năng | Quyền |
| :--- | :--- | :--- |
| `GET /users/me` | Lấy thông tin tài khoản hiện tại (ẩn `passwordHash`) | Đã đăng nhập |
| `POST /users/me/upload-url` | Bước 1 Valet Key: cấp presigned `{ uploadUrl, filePublicUrl, key, expiresIn }` (`expiresIn = 300s`) | Đã đăng nhập |
| `PATCH /users/me` | Cập nhật hồ sơ (`fullName`, `workplace`, `currentResidence`, `avatar`, `cover`; truyền `null` để xóa ảnh) | Đã đăng nhập |
| `GET /admin/users` | Danh sách tài khoản có phân trang & tìm kiếm | `ADMIN` |
| `GET /admin/users/:id` | Chi tiết một tài khoản theo ID | `ADMIN` |
| `PATCH /admin/users/:id/role` | Đổi vai trò `{ "role": "STUDENT" \| "EXAM_MANAGER" \| "ADMIN" }` | `ADMIN` |

**Contract Upload Ảnh Hồ Sơ (Valet Key 3 bước)**:
`PATCH /api/v1/users/me` từ chối chuỗi Base64 (`data:image/...`) với HTTP `400`. Client thực hiện theo đúng 3 bước:
1. Gọi `POST /api/v1/users/me/upload-url` với `{ "fileName": "avatar.jpg", "mimeType": "image/jpeg", "folder": "avatars" }` (`mimeType`: `image/jpeg | image/png | image/webp`; `folder`: `avatars | covers`).
2. Gửi `PUT <uploadUrl>` chứa binary ảnh trực tiếp lên S3/MinIO với header `Content-Type: <mimeType>` (**không** gửi header `Authorization`).
3. Gọi `PATCH /api/v1/users/me` với `{ "avatar": "<filePublicUrl>" }` (hoặc `cover`). URL phải `<= 500` ký tự và vượt qua `@IsUrl()` (lưu ý `http://localhost:...` bị `@IsUrl()` mặc định từ chối `400`; khi chạy MinIO local hãy cấu hình `S3_PUBLIC_URL_PREFIX` bằng `http://127.0.0.1:9000/online-exam-storage` hoặc domain có TLD hợp lệ).

#### 4.5.3. Classrooms (`/api/v1/classrooms`)

Tất cả endpoint lớp học áp dụng throttle `10 req/phút`.

| Method & Endpoint | Chức năng | Quyền |
| :--- | :--- | :--- |
| `POST /classrooms` | Tạo lớp học, tự sinh mã `code` 6 ký tự duy nhất | `EXAM_MANAGER`, `ADMIN` |
| `GET /classrooms/managed` | Danh sách lớp học đang quản lý | `EXAM_MANAGER`, `ADMIN` |
| `GET /classrooms/joined` | Danh sách lớp học đã tham gia / đang chờ duyệt | Đã đăng nhập |
| `POST /classrooms/join` | Tham gia lớp bằng `code` và `password` | Đã đăng nhập |
| `GET /classrooms/:id` | Chi tiết lớp học | Thành viên / Chủ lớp / `ADMIN` |
| `PATCH /classrooms/:id` | Cập nhật thông tin lớp học | Chủ lớp, `ADMIN` |
| `DELETE /classrooms/:id` | Xóa lớp học | Chủ lớp, `ADMIN` |
| `POST /classrooms/:id/regenerate-code` | Tạo lại mã lớp 6 ký tự mới | Chủ lớp, `ADMIN` |
| `GET /classrooms/:id/members` | Danh sách thành viên lớp (lọc trạng thái) | Thành viên / Chủ lớp / `ADMIN` |
| `PATCH /classrooms/:id/members/:userId/approve` | Duyệt yêu cầu tham gia lớp (`APPROVED`) | Chủ lớp, `ADMIN` |
| `PATCH /classrooms/:id/members/:userId/reject` | Từ chối yêu cầu tham gia lớp (`REJECTED`) | Chủ lớp, `ADMIN` |
| `DELETE /classrooms/:id/leave` | Tự rời khỏi lớp học | Đã đăng nhập |
| `DELETE /classrooms/:id/members/:userId` | Xóa thành viên khỏi lớp | Chủ lớp, `ADMIN` |
| `GET /classrooms/:id/exams` | Danh sách đề thi thuộc lớp học | Thành viên đã duyệt / Chủ lớp / `ADMIN` |
| `PATCH /classrooms/:id/exams/:examId/assign` | Gán đề thi vào lớp | Chủ lớp, `ADMIN` |
| `DELETE /classrooms/:id/exams/:examId/assign` | Gỡ đề thi khỏi lớp | Chủ lớp, `ADMIN` |

#### 4.5.4. Exams & Questions (`/api/v1/exams`)

| Method & Endpoint | Chức năng | Quyền |
| :--- | :--- | :--- |
| `POST /exams` | Tạo đề thi mới ở trạng thái `DRAFT` | `EXAM_MANAGER`, `ADMIN` |
| `GET /exams` | Danh sách đề (ADMIN: tất cả; MANAGER: của mình; STUDENT: đề công khai `PUBLISHED`) | Đã đăng nhập |
| `GET /exams/assignments` | Danh sách nhiệm vụ/đề thi từ các lớp học đã được duyệt (`TODO`, `IN_PROGRESS`, `COMPLETED`, `OVERDUE`, `UPCOMING`) | Đã đăng nhập |
| `GET /exams/import-template` | Tải file Excel mẫu (`.xlsx`) để nhập nhanh câu hỏi | `EXAM_MANAGER`, `ADMIN` |
| `GET /exams/:id` | Chi tiết đề thi và câu hỏi (STUDENT chỉ thấy đề hợp lệ và không thấy đáp án đúng) | Đã đăng nhập |
| `PATCH /exams/:id` | Cập nhật metadata đề thi nháp | Chủ đề, `ADMIN` |
| `DELETE /exams/:id` | Xóa vĩnh viễn đề ở mọi trạng thái cùng toàn bộ câu hỏi, đáp án, lượt làm | Chủ đề, `ADMIN` |
| `PUT /exams/:id/publish` | Xuất bản đề từ `DRAFT` → `PUBLISHED` | Chủ đề, `ADMIN` |
| `PUT /exams/:id/close` | Đóng đề `PUBLISHED` → `CLOSED` | Chủ đề, `ADMIN` |
| `PUT /exams/:id/reopen` • `POST /exams/:id/reopen` | Mở lại đề `CLOSED` → `PUBLISHED` (bảo lưu lịch sử đợt cũ) | Chủ đề, `ADMIN` |
| `GET /exams/:id/results` | Kết quả bài làm phân trang (`page`, `limit <= 100`, `status`) + `summary` toàn đề từ CQRS View | Chủ đề, `ADMIN` |
| `GET /exams/:id/results/export` | Xuất bảng điểm và thống kê đề thi ra file Excel (`.xlsx`) | Chủ đề, `ADMIN` |
| `POST /exams/:examId/questions` | Thêm một câu hỏi vào đề nháp | Chủ đề, `ADMIN` |
| `POST /exams/:examId/questions/import` | Nhập hàng loạt câu hỏi từ `.xlsx` / `.docx` (tối đa `5 MB`, hỗ trợ `?replaceExisting=true`) | Chủ đề, `ADMIN` |
| `GET /exams/:examId/questions` | Danh sách câu hỏi của đề | Chủ đề, `ADMIN` |
| `GET /exams/:examId/questions/:id` | Chi tiết một câu hỏi | Chủ đề, `ADMIN` |
| `PATCH /exams/:examId/questions/:id` | Sửa câu hỏi trong đề nháp | Chủ đề, `ADMIN` |
| `DELETE /exams/:examId/questions/:id` | Xóa câu hỏi khỏi đề nháp | Chủ đề, `ADMIN` |

#### 4.5.5. Attempts & Violations (`/api/v1`)

| Method & Endpoint | Chức năng | Quyền | Throttle |
| :--- | :--- | :--- | :--- |
| `POST /exams/:examId/attempts` | Bắt đầu lượt thi mới hoặc tiếp tục lượt `IN_PROGRESS` hiện tại (idempotent) | `STUDENT` | Mặc định (120/phút) |
| `GET /attempts` | Lịch sử làm bài của thí sinh (phân trang `page`, `limit`, lọc `examId`, `status`) | `STUDENT` | Mặc định |
| `PUT /attempts/:attemptId/answers/:questionId` | Lưu/đổi đáp án (`selectedOptionIndex` hoặc `selectedOptionIndices`) | `STUDENT` (chủ bài) | 60 req/phút/user |
| `POST /attempts/:attemptId/submit` | Nộp bài và chấm điểm thang 10 tại backend (idempotent) | `STUDENT` (chủ bài) | Mặc định |
| `DELETE /attempts/:attemptId` | Hủy lượt thi chưa nộp (`CANCELLED`, giữ lại đáp án đã lưu) | `STUDENT` (chủ bài) | Mặc định |
| `GET /attempts/:attemptId/result` | Xem điểm số và đối chiếu đáp án đúng/sai sau khi nộp | `STUDENT` (chủ bài) | Mặc định |
| `POST /attempts/:attemptId/violations` | Ghi nhận sự kiện vi phạm cho bài đang thi | `STUDENT` (chủ bài) | Mặc định |
| `GET /attempts/:attemptId/violations` | Xem toàn bộ nhật ký vi phạm của lượt thi | `STUDENT` (chủ bài), `EXAM_MANAGER`, `ADMIN` | Mặc định |

#### 4.5.6. Live Proctoring (REST & WebSocket `/proctoring`)

- **REST**: `GET /api/v1/exams/:id/live` (`EXAM_MANAGER`, `ADMIN`) — Trả về snapshot phòng thi trực tiếp (danh sách thí sinh đang thi, trạng thái kết nối/heartbeat và nhật ký vi phạm gần nhất).
- **WebSocket** (`namespace: '/proctoring'`, xác thực Bearer JWT qua `handshake.auth.token`, `headers.authorization` hoặc `query.token`):
  - **Sự kiện giám thị (`EXAM_MANAGER` / `ADMIN`)**: `proctor:join`, `proctor:leave`; nhận `proctor:snapshot`, `student:presence`, `student:heartbeat`.
  - **Sự kiện thí sinh (`STUDENT`)**: `student:join`, `student:heartbeat` (`isFullscreen`, `tabFocused`, `answeredCount`), `student:violation` (`type`, `detail`).

#### 4.5.7. Health Probes

- `GET /health` hoặc `GET /api/v1/health`: Kiểm tra đồng thời kết nối MongoDB (`PrismaHealthIndicator`) và Redis (`PING` timeout 2s).
- `GET /health/live` hoặc `GET /api/v1/health/live`: Liveness probe cho container orchestration.
- `GET /health/ready` hoặc `GET /api/v1/health/ready`: Readiness probe (trả `200` khi MongoDB & Redis sẵn sàng, `503` khi phụ thuộc chưa sẵn sàng). Không chịu giới hạn tốc độ (`@SkipThrottle()`).

---

## 5. Kiểm thử hiệu năng & Dẫn chứng Benchmark Kaggle CPU

Toàn bộ benchmark được thực hiện trên môi trường độc lập **Kaggle Linux CPU-only** (`4 × Intel(R) Xeon(R) CPU @ 2.20GHz`, Node `v24.12.0`, MongoDB `8.0.30`, k6 `v1.6.1`) với kịch bản tải đọc có xác thực JWT: mỗi vòng gọi tuần tự 4 endpoint (`GET /users/me`, `GET /exams`, `GET /exams/:id`, `GET /attempts?page=1&limit=10`) rồi nghỉ `250 ms`; bước đăng nhập và warmup `10s` không tính vào số đo cửa sổ `60s`.

### 5.1. Baseline Pha 1 — Kaggle CPU (10 VU)

- **Run ID**: `kaggle-cpu-2026-10-05T16-20-34-295Z-3cad7c` (Thời điểm: `2026-10-05T16:20:34.332Z`)
- **Dataset**: `phase1-v1` (10 học sinh, 1 đề, 20 câu, 4 đáp án/câu, 1 bài nộp/học sinh)
- **Kết quả tổng thể**: `10/10` VU hoàn tất `8.228` requests trong `60s` • Throughput **`137.133 request/s`** • Độ trễ **p50 `8.532 ms`** / **p95 `15.815 ms`** / **p99 `23.281 ms`** • **0 lỗi (`0.000%`)**.

![Baseline Pha 1 — Kaggle CPU (10 VU)](docs/images/kaggle-phase-1-10vu.png)

### 5.2. Đối chiếu cùng mức tải 10 VU (Pha 1 vs Pha 2)

Đối chiếu trên cùng dataset `phase1-v1` và mức tải `10 VU` giữa Baseline Pha 1 (`3cad7c`) và Pha 2 mới nhất (`kaggle-cpu-2026-12-04T16-20-00-991Z-38844c` — trích từ [báo cáo đối chiếu](backend/benchmarks/results/phase1-vs-phase2-2026-12-04.md)):

| Chỉ số | Pha 1 (`3cad7c`) | Pha 2 (`38844c`) | Thay đổi |
| :--- | ---: | ---: | ---: |
| Request hoàn tất (60s) | 8.228 | 8.856 | +628 (+7,63%) |
| Throughput | 137,133 request/s | 147,600 request/s | +10,467 request/s (+7,63%) |
| Độ trễ p50 | 8,532 ms | 3,444 ms | −5,088 ms (**−59,63%**) |
| Độ trễ p95 | 15,815 ms | 9,208 ms | −6,607 ms (**−41,78%**) |
| Độ trễ p99 | 23,281 ms | 13,316 ms | −9,965 ms (**−42,80%**) |
| Lỗi HTTP/JSON | 0 (0,000%) | 0 (0,000%) | Không đổi |

> Đáng chú ý, endpoint nặng `GET /exams/{id}` (kèm câu hỏi và lựa chọn) giảm độ trễ p50 từ `13,689 ms` xuống `3,393 ms` (**−75,2%**) nhờ lớp Redis Cache-Aside. *(Ghi chú: Hai lượt đo diễn ra vào 2026-10-05 và 2026-12-04 trên máy ảo Kaggle khác phiên nên đây là tín hiệu so sánh theo hướng, không phải phép thử A/B loại bỏ hoàn toàn biến động hạ tầng).*

### 5.3. Kiểm thử chịu tải Pha 2 — Kaggle CPU (400 VU)

Khi nâng tải đồng thời lên **gấp 40 lần** (`400 VU`, 400 học viên, cùng kịch bản warmup `10s` / đo `60s`), kiến trúc Pha 2 vẫn đạt **0% lỗi** với throughput vượt mốc **1.000 request/s** ngay trên Kaggle CPU-only:

- **Run ID**: `kaggle-cpu-2026-12-04T17-37-10-164Z-b573b5` (Thời điểm: `2026-12-04T17:37:10.186Z`)
- **Kết quả tổng thể**: `400/400` VU • **`63.456`** requests trong `60s` • Throughput **`1.057,600 request/s`** • Độ trễ **p50 `296,970 ms`** / **p95 `424,426 ms`** / **p99 `544,148 ms`** • **0 lỗi (`0,000%`, đạt ngưỡng `< 1%`)**.

| Endpoint | Request hoàn tất | Lỗi | p50 (ms) | p95 (ms) | p99 (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `GET /users/me` | 15.987 | 0,000% | 176,585 | 320,603 | 4.658,901 |
| `GET /exams` | 15.907 | 0,000% | 309,615 | 405,696 | 489,127 |
| `GET /exams/:id` | 15.826 | 0,000% | 309,815 | 411,119 | 461,014 |
| `GET /attempts?page=1&limit=10` | 15.736 | 0,000% | 348,442 | 463,201 | 557,337 |

![Baseline Pha 2 — Kaggle CPU (400 VU)](docs/images/kaggle-phase-2-400vu.png)

Tài liệu tham chiếu chi tiết trong repository:
- [Kiến trúc hệ thống & Luồng nghiệp vụ chi tiết](docs/system-architecture.md)
- [Hướng dẫn benchmark](backend/benchmarks/README.md) • [Notebook Kaggle CPU](backend/benchmarks/kaggle-baseline.ipynb)
- [Báo cáo gốc Pha 1 (10 VU)](backend/benchmarks/results/kaggle-cpu-2026-10-05T16-20-34-295Z-3cad7c.md) • [Báo cáo 400 VU Pha 2](backend/benchmarks/results/kaggle-cpu-2026-12-04T17-37-10-164Z-b573b5.md) • [Báo cáo đối chiếu Pha 1 vs Pha 2](backend/benchmarks/results/phase1-vs-phase2-2026-12-04.md)

---

## 6. Hướng dẫn cài đặt, cấu hình và vận hành

### Yêu cầu hệ thống
- **Node.js 24+** & npm
- **Docker & Docker Compose** (khởi chạy MongoDB 8.0 replica set `rs0`, Redis 7 AOF, MinIO Object Storage)

### Cấu hình biến môi trường

Tạo `backend/.env` từ [backend/.env.example](backend/.env.example) (không đưa `.env` lên Git):

| Biến môi trường | Ý nghĩa & Giá trị mẫu |
| :--- | :--- |
| `DATABASE_URL` | Chuỗi kết nối MongoDB có replica set (`mongodb://localhost:27017/online_exam?replicaSet=rs0`) |
| `PORT` | Cổng HTTP Backend (mặc định `3000`) |
| `JWT_SECRET` / `JWT_EXPIRES_IN` | Khóa bí mật ký JWT và thời hạn mặc định |
| `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD` (hoặc `REDIS_URL`) | Kết nối Redis 7 (nếu dùng production cần bật AOF `--appendonly yes --appendfsync everysec`) |
| `FRONTEND_URL`, `CORS_ORIGINS` | Origin Frontend cho link reset mật khẩu & CORS (`http://localhost:5173,http://127.0.0.1:5173`) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Cấu hình SMTP gửi email reset password (nếu để trống sẽ log token ra console) |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_PUBLIC_URL_PREFIX` | Cấu hình MinIO / Cloudflare R2 / AWS S3 cho luồng Valet Key (`127.0.0.1` khi chạy local) |
| `THROTTLE_DEFAULT_LIMIT`, `THROTTLE_AUTH_LIMIT`, `TRUST_PROXY` | Tùy chỉnh giới hạn rate limit và cấu hình proxy phía trước API |

`frontend/.env` mặc định sử dụng `VITE_API_BASE_URL=/api/v1` và `VITE_API_PROXY_TARGET=http://localhost:3000`.

### Khởi chạy bằng Docker Compose

Xem chi tiết cấu hình tại [docker-compose.yml](docker-compose.yml):

```sh
npm run install:all
npm run prisma:generate
npm run build
docker compose up -d --build
```

Để đồng bộ collection, TTL và partial unique index sau khi cập nhật Prisma schema:

```sh
docker compose exec api npm run prisma:db-push
```

*(Nếu database còn dữ liệu option theo cấu trúc cũ, sao lưu trước và chạy `npm --prefix backend run prisma:migrate-options`).*

### Khởi chạy phát triển Local

Sau khi có MongoDB (`rs0`), Redis và MinIO đang chạy:

```sh
npm run install:all
npm run prisma:generate
npm --prefix backend run prisma:db-push
npm run dev:backend   # API: http://localhost:3000/api/v1 | Swagger: http://localhost:3000/docs
npm run dev:frontend  # UI:  http://localhost:5173
```

### Lệnh Build, Lint và Kiểm thử

```sh
npm run build           # Build cả backend và frontend
npm run lint:backend    # Chạy oxlint trên backend
npm run lint:frontend   # Chạy ESLint trên frontend
npm run test:backend    # Chạy unit tests (Jest)
npm run test:e2e:backend # Chạy E2E tests (Supertest)
```

---

## 7. Kiểm tra Repository Public

Repository cần truy cập được công khai khi không đăng nhập tại: [online-exam-api](https://github.com/lth24021473/online-exam-api). Sau khi kiểm tra không có secrets trong lịch sử Git, có thể xác minh tự động bằng GitHub REST API (không dùng token/cookie):

```sh
npm --prefix backend run github:check-public
```

Kết quả kiểm tra được lưu tại `backend/benchmarks/results/github-public-check.json`; lệnh sẽ trả về mã thoát khác `0` nếu chưa xác minh được repository ở trạng thái public.
