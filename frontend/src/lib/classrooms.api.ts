import { apiRequest } from './api';

export type UserRole = 'STUDENT' | 'EXAM_MANAGER' | 'ADMIN';
export type ClassroomMemberStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
export type AssignmentTaskStatus =
  | 'TODO'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'OVERDUE'
  | 'UPCOMING';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  avatar?: string | null;
  workplace?: string | null;
  currentResidence?: string | null;
}

export interface LoginResponse {
  accessToken: string;
  user?: AuthUser;
}

export interface ClassroomManager {
  id: string;
  fullName: string;
  email: string;
  avatar?: string | null;
}

export interface ClassroomItem {
  id: string;
  name: string;
  description?: string | null;
  code: string;
  requireApproval: boolean;
  managerId: string;
  createdAt: string;
  updatedAt: string;
  manager?: ClassroomManager;
  _count?: {
    members: number;
    exams: number;
  };
}

export interface JoinedClassroomItem extends ClassroomItem {
  joinedAt: string;
  membershipStatus: ClassroomMemberStatus;
  reviewedAt?: string | null;
}

export interface JoinClassroomResponse extends ClassroomItem {
  membershipStatus: ClassroomMemberStatus;
}

export interface ClassroomMemberItem {
  id: string;
  userId: string;
  fullName: string;
  email: string;
  avatar?: string | null;
  role: UserRole;
  status: ClassroomMemberStatus;
  joinedAt: string;
  reviewedAt?: string | null;
}

export interface ClassroomExamItem {
  id: string;
  title: string;
  description?: string | null;
  durationMinutes: number;
  status: 'DRAFT' | 'PUBLISHED' | 'CLOSED';
  opensAt?: string | null;
  closesAt?: string | null;
  maxAttempts?: number;
  requiresAccessCode?: boolean;
  attemptsUsed?: number;
  remainingAttempts?: number;
  hasActiveAttempt?: boolean;
  _count?: {
    questions?: number;
    attempts?: number;
  };
}

export interface StudentAssignmentItem extends ClassroomExamItem {
  publishedAt?: string | null;
  classroomId?: string | null;
  classroom?: {
    id: string;
    name: string;
    code: string;
    manager?: ClassroomManager;
  } | null;
  taskStatus: AssignmentTaskStatus;
  activeAttemptId: string | null;
  bestScore: number | null;
  lastSubmittedAt: string | null;
}

export interface StudentAssignmentsResponse {
  summary: {
    total: number;
    todo: number;
    inProgress: number;
    completed: number;
    overdue: number;
    upcoming: number;
  };
  items: StudentAssignmentItem[];
}

export function loginWithPassword(email: string, password: string) {
  return apiRequest<LoginResponse>('/auth/login', {
    method: 'POST',
    body: { email, password },
  });
}

export function getCurrentUser(token: string) {
  return apiRequest<AuthUser>('/users/me', { token });
}

export function listManagedClassrooms(token: string) {
  return apiRequest<ClassroomItem[]>('/classrooms/managed', { token });
}

export function listJoinedClassrooms(token: string) {
  return apiRequest<JoinedClassroomItem[]>('/classrooms/joined', { token });
}

export function createClassroom(
  token: string,
  payload: {
    name: string;
    description?: string;
    password: string;
    requireApproval?: boolean;
  },
) {
  return apiRequest<ClassroomItem>('/classrooms', {
    method: 'POST',
    token,
    body: payload,
  });
}

export function updateClassroom(
  token: string,
  classroomId: string,
  payload: {
    name?: string;
    description?: string | null;
    password?: string;
    requireApproval?: boolean;
  },
) {
  return apiRequest<ClassroomItem>(`/classrooms/${classroomId}`, {
    method: 'PATCH',
    token,
    body: payload,
  });
}

export function regenerateClassroomCode(token: string, classroomId: string) {
  return apiRequest<ClassroomItem>(
    `/classrooms/${classroomId}/regenerate-code`,
    {
      method: 'POST',
      token,
    },
  );
}

export function deleteClassroom(token: string, classroomId: string) {
  return apiRequest<ClassroomItem>(`/classrooms/${classroomId}`, {
    method: 'DELETE',
    token,
  });
}

export function joinClassroom(
  token: string,
  payload: { code: string; password: string },
) {
  return apiRequest<JoinClassroomResponse>('/classrooms/join', {
    method: 'POST',
    token,
    body: payload,
  });
}

export function leaveClassroom(token: string, classroomId: string) {
  return apiRequest<{ count: number }>(`/classrooms/${classroomId}/leave`, {
    method: 'DELETE',
    token,
  });
}

export function listClassroomMembers(
  token: string,
  classroomId: string,
  status?: ClassroomMemberStatus,
) {
  const qs = status ? `?status=${encodeURIComponent(status)}` : '';
  return apiRequest<ClassroomMemberItem[]>(
    `/classrooms/${classroomId}/members${qs}`,
    { token },
  );
}

export function approveClassroomMember(
  token: string,
  classroomId: string,
  userId: string,
) {
  return apiRequest<ClassroomMemberItem>(
    `/classrooms/${classroomId}/members/${userId}/approve`,
    {
      method: 'PATCH',
      token,
    },
  );
}

export function rejectClassroomMember(
  token: string,
  classroomId: string,
  userId: string,
) {
  return apiRequest<ClassroomMemberItem>(
    `/classrooms/${classroomId}/members/${userId}/reject`,
    {
      method: 'PATCH',
      token,
    },
  );
}

export function removeClassroomMember(
  token: string,
  classroomId: string,
  userId: string,
) {
  return apiRequest<{ count: number }>(
    `/classrooms/${classroomId}/members/${userId}`,
    {
      method: 'DELETE',
      token,
    },
  );
}

export function listClassroomExams(token: string, classroomId: string) {
  return apiRequest<ClassroomExamItem[]>(`/classrooms/${classroomId}/exams`, {
    token,
  });
}

export function listPublicExams(token: string) {
  return apiRequest<ClassroomExamItem[]>('/exams', { token });
}

export function createClassroomExam(
  token: string,
  payload: {
    title: string;
    description?: string;
    durationMinutes: number;
    maxAttempts?: number;
    accessCode?: string;
    classroomId: string;
  },
) {
  return apiRequest<ClassroomExamItem>('/exams', {
    method: 'POST',
    token,
    body: payload,
  });
}

export function assignExamToClassroom(
  token: string,
  classroomId: string,
  examId: string,
) {
  return apiRequest<ClassroomExamItem>(
    `/classrooms/${classroomId}/exams/${examId}/assign`,
    {
      method: 'PATCH',
      token,
    },
  );
}

export function unassignExamFromClassroom(
  token: string,
  classroomId: string,
  examId: string,
) {
  return apiRequest<ClassroomExamItem>(
    `/classrooms/${classroomId}/exams/${examId}/assign`,
    {
      method: 'DELETE',
      token,
    },
  );
}

export function listMyAssignments(
  token: string,
  params?: { classroomId?: string; taskStatus?: AssignmentTaskStatus },
) {
  const search = new URLSearchParams();
  if (params?.classroomId) search.set('classroomId', params.classroomId);
  if (params?.taskStatus) search.set('taskStatus', params.taskStatus);
  const qs = search.toString() ? `?${search.toString()}` : '';
  return apiRequest<StudentAssignmentsResponse>(`/exams/assignments${qs}`, {
    token,
  });
}

export function updateMyProfile(
  token: string,
  payload: {
    fullName?: string;
    workplace?: string | null;
    currentResidence?: string | null;
  },
) {
  return apiRequest<AuthUser>('/users/me', {
    method: 'PATCH',
    token,
    body: payload,
  });
}
