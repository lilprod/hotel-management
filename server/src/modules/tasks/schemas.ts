import { z } from 'zod';
import { idParams, uuid } from '../property/common.js';

export { idParams };

const instant = z.string().datetime({ offset: true });
const priority = z.enum(['URGENT', 'HIGH', 'NORMAL', 'LOW']);
const status = z.enum(['TODO', 'IN_PROGRESS', 'DONE', 'CANCELLED']);
const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

export const taskBody = z.object({
  propertyId: uuid,
  title: z.string().trim().min(2).max(160),
  description: z.string().trim().max(4000).nullish(),
  /** Person (a staff account) and/or department the task is assigned to. */
  assignedToId: uuid.nullish(),
  departmentId: uuid.nullish(),
  dueAt: instant.nullish(),
  priority: priority.default('NORMAL'),
});

export const taskUpdate = taskBody.omit({ propertyId: true }).partial().strict();

export const statusBody = z.object({ status });
export const commentBody = z.object({ body: z.string().trim().min(1).max(2000) });

export const listTasksQuery = z.object({
  propertyId: uuid.optional(),
  /** `mine` = assigned to me, `department` = my department's unassigned tasks, `created` = by me. */
  scope: z.enum(['mine', 'department', 'created', 'all']).default('all'),
  status: status.optional(),
  open: bool.optional(),
  priority: priority.optional(),
  departmentId: uuid.optional(),
  assignedToId: uuid.optional(),
  overdue: bool.optional(),
  q: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
