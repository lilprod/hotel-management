import { HK_MANUAL_STATUSES, HK_ROOM_STATUSES } from '@hm/shared';
import { z } from 'zod';
import { dayString, idParams, uuid } from '../property/common.js';
import { prioritySchema } from '../maintenance/schemas.js';

export { idParams };

const hkStatus = z.enum(HK_ROOM_STATUSES);
const priority = z.enum(['URGENT', 'HIGH', 'NORMAL', 'LOW']);

export const boardQuery = z.object({ propertyId: uuid, date: dayString.optional() });

const stayRef = z
  .object({
    reservationRoomId: z.string().uuid(),
    reservationNumber: z.string(),
    status: z.string(),
  })
  .nullable();

export const boardRoomSchema = z.object({
  roomId: z.string().uuid(),
  number: z.string(),
  floor: z.string().nullable(),
  building: z.string().nullable(),
  roomTypeId: z.string().uuid(),
  roomTypeName: z.string(),
  hkStatus: hkStatus,
  status: hkStatus,
  occupancy: z.enum(['OCCUPIED', 'VACANT']),
  arrival: stayRef,
  departure: stayRef,
  priority,
  readyForArrival: z.boolean(),
  blockedUntil: z.string().nullable(),
  openMaintenance: z.number().int(),
  task: z
    .object({
      id: z.string().uuid(),
      type: z.string(),
      status: z.string(),
      assignedToId: z.string().uuid().nullable(),
      assignedToName: z.string().nullable(),
      sortOrder: z.number().int(),
    })
    .nullable(),
});

export const boardSchema = z.object({
  propertyId: z.string().uuid(),
  date: z.string(),
  requireInspection: z.boolean(),
  summary: z.record(z.string(), z.number()),
  rooms: z.array(boardRoomSchema),
});

export const statusBody = z.object({
  status: z.enum(HK_MANUAL_STATUSES),
  reason: z.string().trim().max(500).optional(),
});

export const transitionSchema = z.object({
  roomId: z.string().uuid(),
  from: z.string(),
  to: z.string(),
});

export const inspectBody = z.object({
  passed: z.boolean(),
  note: z.string().trim().max(500).optional(),
});

export const planQuery = z.object({
  propertyId: uuid,
  date: dayString.optional(),
  assignedToId: uuid.optional(),
});

export const taskSchema = z.object({
  id: z.string().uuid(),
  roomId: z.string().uuid(),
  roomNumber: z.string(),
  floor: z.string().nullable(),
  roomStatus: z.string(),
  type: z.string(),
  status: z.string(),
  assignedToId: z.string().uuid().nullable(),
  assignedToName: z.string().nullable(),
  sortOrder: z.number().int(),
  estimatedMinutes: z.number().int().nullable(),
  notes: z.string().nullable(),
});

export const planSchema = z.object({
  propertyId: z.string().uuid(),
  date: z.string(),
  tasks: z.array(taskSchema),
  loads: z.record(z.string(), z.number()),
});

export const generateBody = z.object({
  propertyId: uuid,
  date: dayString.optional(),
  agentIds: z.array(uuid).max(100).default([]),
  includeStayovers: z.boolean().optional(),
});

export const generateResultSchema = z.object({
  date: z.string(),
  created: z.number().int(),
  kept: z.number().int(),
  loads: z.record(z.string(), z.number()),
  overloaded: z.array(z.string()),
});

export const assignBody = z.object({ assignedToId: uuid.nullable() });

export const agentsQuery = z.object({ propertyId: uuid });
export const agentSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  onLeave: z.boolean().optional(),
  scheduled: z.boolean().optional(),
  shift: z.object({ start: z.string(), end: z.string() }).nullable().optional(),
});

export const historyQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export const historySchema = z.object({
  items: z.array(
    z.object({
      id: z.string().uuid(),
      from: z.string().nullable(),
      to: z.string(),
      at: z.string(),
      userId: z.string().uuid().nullable(),
      userName: z.string().nullable(),
      reason: z.string().nullable(),
    }),
  ),
});

export const myRoomsQuery = z.object({ propertyId: uuid, date: dayString.optional() });

export const myRoomsSchema = z.object({
  date: z.string(),
  requireInspection: z.boolean(),
  items: z.array(
    taskSchema.extend({
      priority,
      occupancy: z.enum(['OCCUPIED', 'VACANT']),
      arrivalToday: z.boolean(),
      departureToday: z.boolean(),
      outOfService: z.boolean(),
      openMaintenance: z.number().int(),
    }),
  ),
});

export const readinessSchema = z.object({
  roomId: z.string().uuid(),
  hkStatus: z.string(),
  requireInspection: z.boolean(),
  ready: z.boolean(),
});

/** Issue reported by an agent from a room: becomes a maintenance request. */
export const issueBody = z.object({
  title: z.string().trim().min(2).max(200),
  description: z.string().trim().max(4000).optional(),
  priority: prioritySchema.default('NORMAL'),
  /** Take the room out of service from today (needs `lodging.blocks.manage`-level rights: ignored here). */
  blocksRoom: z.boolean().optional(),
});
