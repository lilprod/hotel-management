import { get, patch, post, qs } from '../reservations/api';

export { get, patch, post, qs };

/** Tasks API (`/api/v1/t/tasks`, OP-43). */
export const tget = <T>(path: string) => get<T>(`/tasks${path}`);
export const tpost = <T>(path: string, body?: unknown) => post<T>(`/tasks${path}`, body ?? {});
export const tpatch = <T>(path: string, body?: unknown) => patch<T>(`/tasks${path}`, body);

export const TASK_EVENT_TYPES = [
  'tasks.assigned',
  'tasks.department_assigned',
  'tasks.status_changed',
  'tasks.commented',
  'tasks.changed',
] as const;
export const tKeys = {
  all: ['tasks'] as const,
  list: ['tasks', 'list'] as const,
  one: ['tasks', 'one'] as const,
};

export type TaskStatus = 'TODO' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED';
export type TaskPriority = 'URGENT' | 'HIGH' | 'NORMAL' | 'LOW';
export const TASK_STATUSES: readonly TaskStatus[] = ['TODO', 'IN_PROGRESS', 'DONE', 'CANCELLED'];
export const TASK_PRIORITIES: readonly TaskPriority[] = ['URGENT', 'HIGH', 'NORMAL', 'LOW'];

export interface TaskComment {
  id: string;
  authorId: string;
  authorName: string | null;
  body: string;
  createdAt: string;
}

export interface Task {
  id: string;
  propertyId: string;
  title: string;
  description: string | null;
  priority: TaskPriority;
  status: TaskStatus;
  dueAt: string | null;
  overdue: boolean;
  assignedToId: string | null;
  assignedToName: string | null;
  departmentId: string | null;
  department: { id: string; name: string } | null;
  createdBy: string | null;
  createdByName: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  comments: TaskComment[];
}
