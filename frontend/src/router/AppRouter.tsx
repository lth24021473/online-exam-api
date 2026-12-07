import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import AuthLayout from '../layouts/AuthLayout'
import AppLayout from '../layouts/AppLayout'
import GuestRoute from './GuestRoute'
import ProtectedRoute from './ProtectedRoute'
import StudentRoute from './StudentRoute'
import ManagerRoute from './ManagerRoute'
import AdminRoute from './AdminRoute'

const LoginPage = lazy(() => import('../pages/LoginPage'))
const RegisterPage = lazy(() => import('../pages/RegisterPage'))
const ForgotPasswordPage = lazy(() => import('../pages/ForgotPasswordPage'))
const DashboardPage = lazy(() => import('../pages/DashboardPage'))
const ProfilePage = lazy(() => import('../pages/ProfilePage'))
const SettingsPage = lazy(() => import('../pages/SettingsPage'))
const NotFoundPage = lazy(() => import('../pages/NotFoundPage'))
const ManagerExamsPage = lazy(() => import('../pages/ManagerExamsPage'))
const ManagerCreateExamPage = lazy(() => import('../pages/ManagerCreateExamPage'))
const ManagerExamDetailPage = lazy(() => import('../pages/ManagerExamDetailPage'))
const ManagerExamResultsPage = lazy(() => import('../pages/ManagerExamResultsPage'))
const ManagerClassesPage = lazy(() => import('../pages/ManagerClassesPage'))
const ManagerClassDetailPage = lazy(() => import('../pages/ManagerClassDetailPage'))
const StudentClassesPage = lazy(() => import('../pages/StudentClassesPage'))
const StudentClassDetailPage = lazy(() => import('../pages/StudentClassDetailPage'))
const AdminUsersPage = lazy(() => import('../pages/AdminUsersPage'))
const ExamDetailPage = lazy(() => import('../pages/ExamDetailPage'))
const TakeExamPage = lazy(() => import('../pages/TakeExamPage'))
const AttemptResultPage = lazy(() => import('../pages/AttemptResultPage'))
const AttemptHistoryPage = lazy(() => import('../pages/AttemptHistoryPage'))

function RouteFallback() {
  return (
    <div className="route-loading" role="status">
      <span className="loading-spinner" aria-hidden="true" />
      <span>Đang tải trang…</span>
    </div>
  )
}

export default function AppRouter() {
  return (
    <Suspense fallback={<RouteFallback />}>
      <Routes>
        <Route element={<GuestRoute />}>
          <Route element={<AuthLayout />}>
            <Route index element={<Navigate to="/login" replace />} />
            <Route path="login" element={<LoginPage />} />
            <Route path="register" element={<RegisterPage />} />
            <Route path="forgot-password" element={<ForgotPasswordPage />} />
          </Route>
        </Route>
        <Route element={<ProtectedRoute />}>
          <Route element={<AppLayout />}>
            <Route path="dashboard" element={<DashboardPage />} />
            <Route path="profile" element={<ProfilePage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="exams" element={<Navigate to="/dashboard" replace />} />
            <Route path="exams/:examId" element={<ExamDetailPage />} />
            <Route path="classes" element={<StudentClassesPage />} />
            <Route path="classes/:classId" element={<StudentClassDetailPage />} />
            <Route element={<ManagerRoute />}>
              <Route path="manage/exams" element={<ManagerExamsPage />} />
              <Route path="manage/exams/create" element={<ManagerCreateExamPage />} />
              <Route path="manage/exams/:examId" element={<ManagerExamDetailPage />} />
              <Route path="manage/exams/:examId/results" element={<ManagerExamResultsPage />} />
              <Route path="manage/classes" element={<ManagerClassesPage />} />
              <Route path="manage/classes/:classId" element={<ManagerClassDetailPage />} />
            </Route>
            <Route element={<AdminRoute />}>
              <Route path="admin/users" element={<AdminUsersPage />} />
            </Route>
            <Route element={<StudentRoute />}>
              <Route path="exams/:examId/take" element={<TakeExamPage />} />
              <Route path="history" element={<AttemptHistoryPage />} />
              <Route path="attempts/:attemptId/result" element={<AttemptResultPage />} />
            </Route>
          </Route>
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </Suspense>
  )
}
