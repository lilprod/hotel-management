/**
 * Room types and rooms (property module). The natural key of a room type is its code, of a room
 * its number (per property). The `units` quota of the plan is checked row by row, like the room
 * creation endpoints do.
 */
import { createRoomBody, createRoomTypeBody, updateRoomBody, updateRoomTypeBody } from '../../property/schemas.js';
import { createRoom, createRoomType, updateRoom, updateRoomType } from '../../property/service.js';
import { setRoomStatus } from '../../housekeeping/service.js';
import { AppError } from '../../../lib/errors.js';
import { fold } from '../normalize.js';
import { changedFields, readValues, recordRef } from '../read.js';
import { issue, issuesOfZod, newPlan, type Handler } from '../types.js';

const propertyOf = (propertyId: string | null): string => {
  if (!propertyId) throw new AppError('BAD_REQUEST', undefined, { detail: 'A property is required' });
  return propertyId;
};

// ───────────────────────────── room types ─────────────────────────────

interface TypeRow {
  id: string | null;
  code: string;
  name: string;
  description: string | null;
  maxAdults: number;
  maxChildren: number;
  baseOccupancy: number;
  beds: string | null;
  sizeM2: number | null;
  amenities: string[];
}
interface TypeState {
  byCode: Map<string, TypeRow>;
}

export const roomTypesHandler: Handler<TypeState> = {
  entity: 'room_types',
  async prepare(ctx, run) {
    const rows = await ctx.db.roomType.findMany({
      where: { propertyId: propertyOf(run.propertyId), deletedAt: null },
    });
    return { byCode: new Map(rows.map((r) => [r.code.toLowerCase(), r as unknown as TypeRow])) };
  },

  async plan(ctx, raw, st, run) {
    const propertyId = propertyOf(run.propertyId);
    const p = newPlan();
    readValues('room_types', raw, p);
    if (p.errors.length) return p;
    const v = p.values;
    const code = String(v.code);
    p.key = code.toLowerCase();
    const existing = st.byCode.get(code.toLowerCase()) ?? null;
    const fields = {
      name: v.name,
      description: v.description,
      maxAdults: v.maxAdults,
      maxChildren: v.maxChildren,
      baseOccupancy: v.baseOccupancy ?? (existing ? undefined : Math.min(2, Number(v.maxAdults))),
      beds: v.beds,
      sizeM2: v.sizeM2,
      amenities: v.amenities,
    };
    const clear = Object.fromEntries(Object.entries(fields).filter(([, x]) => x !== undefined));
    if (existing) {
      p.entityId = existing.id;
      if (run.options.existing === 'SKIP') {
        p.action = 'SKIP';
        p.warnings.push(issue(null, 'EXISTS_LEFT_AS_IS'));
        return p;
      }
      const patch = changedFields(existing as unknown as Record<string, unknown>, clear);
      if (!Object.keys(patch).length) {
        p.action = 'SKIP';
        p.warnings.push(issue(null, 'UNCHANGED'));
        return p;
      }
      const parsed = updateRoomTypeBody.safeParse(patch);
      if (!parsed.success) {
        p.errors.push(...issuesOfZod(parsed.error));
        return p;
      }
      if (!Object.keys(parsed.data).length) {
        p.action = 'SKIP';
        p.warnings.push(issue(null, 'UNCHANGED'));
        return p;
      }
      p.action = 'UPDATE';
      p.data = { patch: parsed.data };
      return p;
    }
    const parsed = createRoomTypeBody.safeParse({ propertyId, code, ...clear });
    if (!parsed.success) {
      p.errors.push(...issuesOfZod(parsed.error));
      return p;
    }
    p.data = { input: parsed.data };
    // Later rows of the file (rooms, rates) see the new type in simulation too.
    st.byCode.set(code.toLowerCase(), { id: null, code, ...(clear as object) } as TypeRow);
    return p;
  },

  async commit(ctx, p, st, run) {
    const d = p.data as { input?: Parameters<typeof createRoomType>[1]; patch?: Parameters<typeof updateRoomType>[2] };
    if (p.action === 'UPDATE' && p.entityId) {
      await updateRoomType(ctx, p.entityId, d.patch!);
      return { result: 'UPDATED', entityId: p.entityId };
    }
    const t = await createRoomType(ctx, d.input!);
    st.byCode.set(t.code.toLowerCase(), { ...(t as unknown as TypeRow), id: t.id });
    await recordRef(ctx, 'room_types', p.values.externalRef as string | undefined, t.id, run.jobId);
    return { result: 'CREATED', entityId: t.id };
  },
};

// ───────────────────────────── rooms ─────────────────────────────

interface RoomRow {
  id: string;
  number: string;
  roomTypeId: string;
  floor: string | null;
  building: string | null;
  features: string[];
  isActive: boolean;
  hkStatus: string;
}
interface RoomState {
  types: Map<string, { id: string | null; code: string }>;
  byNumber: Map<string, RoomRow>;
  /** Units of the tenant already counted against the plan quota. */
  used: number;
  limit: number | null;
}

const STATUS_WORDS: Record<string, { active?: boolean; hk?: 'CLEAN' | 'DIRTY' }> = {
  actif: { active: true },
  active: { active: true },
  inactif: { active: false },
  inactive: { active: false },
  propre: { hk: 'CLEAN' },
  clean: { hk: 'CLEAN' },
  sale: { hk: 'DIRTY' },
  dirty: { hk: 'DIRTY' },
};

export const roomsHandler: Handler<RoomState> = {
  entity: 'rooms',
  async prepare(ctx, run) {
    const propertyId = propertyOf(run.propertyId);
    const [types, rooms, used, limit] = await Promise.all([
      ctx.db.roomType.findMany({ where: { propertyId, deletedAt: null } }),
      ctx.db.room.findMany({ where: { propertyId, deletedAt: null } }),
      ctx.db.room.count({ where: { deletedAt: null } }),
      ctx.services.entitlements.limit(ctx.tenantId, 'units'),
    ]);
    const map = new Map<string, { id: string | null; code: string }>();
    for (const t of types) {
      map.set(t.code.toLowerCase(), { id: t.id, code: t.code });
      map.set(fold(t.name), { id: t.id, code: t.code });
    }
    return {
      types: map,
      byNumber: new Map(rooms.map((r) => [r.number.toLowerCase(), r as unknown as RoomRow])),
      used,
      limit,
    };
  },

  async plan(ctx, raw, st, run) {
    const propertyId = propertyOf(run.propertyId);
    const p = newPlan();
    readValues('rooms', raw, p);
    if (p.errors.length) return p;
    const v = p.values;
    const number = String(v.number);
    p.key = number.toLowerCase();
    const type = st.types.get(String(v.roomType).toLowerCase()) ?? st.types.get(fold(String(v.roomType)));
    if (!type) {
      p.errors.push(issue('roomType', 'ROOM_TYPE_UNKNOWN', { value: String(v.roomType) }));
      return p;
    }
    let active: boolean | undefined;
    let hk: 'CLEAN' | 'DIRTY' | undefined;
    if (v.status !== undefined) {
      const s = STATUS_WORDS[fold(String(v.status))];
      if (!s) {
        p.errors.push(issue('status', 'ROOM_STATUS_UNKNOWN', { value: String(v.status) }));
        return p;
      }
      active = s.active;
      hk = s.hk;
    }
    const base = { floor: v.floor, building: v.building, features: v.features };
    const clear = Object.fromEntries(Object.entries(base).filter(([, x]) => x !== undefined));
    const existing = st.byNumber.get(number.toLowerCase()) ?? null;
    if (existing) {
      p.entityId = existing.id;
      if (run.options.existing === 'SKIP') {
        p.action = 'SKIP';
        p.warnings.push(issue(null, 'EXISTS_LEFT_AS_IS'));
        return p;
      }
      const patch = changedFields(existing as unknown as Record<string, unknown>, {
        ...clear,
        ...(type.id && type.id !== existing.roomTypeId ? { roomTypeId: type.id } : {}),
        ...(active !== undefined ? { isActive: active } : {}),
      });
      const hkChange = hk && hk !== existing.hkStatus ? hk : undefined;
      if (!Object.keys(patch).length && !hkChange) {
        p.action = 'SKIP';
        p.warnings.push(issue(null, 'UNCHANGED'));
        return p;
      }
      const parsed = Object.keys(patch).length ? updateRoomBody.safeParse(patch) : ({ success: true, data: {} } as const);
      if (!parsed.success) {
        p.errors.push(...issuesOfZod(parsed.error));
        return p;
      }
      if (!Object.keys(parsed.data).length && !hkChange) {
        p.action = 'SKIP';
        p.warnings.push(issue(null, 'UNCHANGED'));
        return p;
      }
      p.action = 'UPDATE';
      p.data = { patch: parsed.data, hk: hkChange };
      return p;
    }
    if (st.limit !== null && st.used + 1 > st.limit) {
      p.errors.push(issue(null, 'QUOTA_UNITS', { limit: st.limit, used: st.used }));
      return p;
    }
    const parsed = createRoomBody.safeParse({
      propertyId,
      roomTypeId: type.id ?? '00000000-0000-4000-8000-000000000000',
      number,
      ...clear,
    });
    if (!parsed.success) {
      p.errors.push(...issuesOfZod(parsed.error));
      return p;
    }
    st.used += 1;
    st.byNumber.set(number.toLowerCase(), {
      id: '',
      number,
      roomTypeId: type.id ?? '',
      floor: null,
      building: null,
      features: [],
      isActive: true,
      hkStatus: 'CLEAN',
    });
    p.data = { input: parsed.data, active, hk };
    return p;
  },

  async commit(ctx, p, st, run) {
    const d = p.data as {
      input?: Parameters<typeof createRoom>[1];
      patch?: Parameters<typeof updateRoom>[2];
      active?: boolean;
      hk?: 'CLEAN' | 'DIRTY';
    };
    const warnings = [];
    let id = p.entityId;
    let result: 'CREATED' | 'UPDATED' = 'UPDATED';
    if (p.action === 'UPDATE' && id) {
      if (d.patch && Object.keys(d.patch).length) await updateRoom(ctx, id, d.patch);
    } else {
      const input = d.input!;
      const type = st.types.get(String(p.values.roomType).toLowerCase()) ?? st.types.get(fold(String(p.values.roomType)));
      if (type?.id) input.roomTypeId = type.id;
      const r = await createRoom(ctx, input);
      id = r.id;
      result = 'CREATED';
      if (d.active === false) await updateRoom(ctx, id, { isActive: false });
      await recordRef(ctx, 'rooms', p.values.externalRef as string | undefined, id, run.jobId);
      st.byNumber.set(r.number.toLowerCase(), r as unknown as RoomRow);
    }
    if (d.hk && id) {
      try {
        await setRoomStatus(ctx, id, { status: d.hk });
      } catch {
        warnings.push(issue('status', 'ROOM_HK_NOT_APPLIED', { value: d.hk }));
      }
    }
    return { result, entityId: id, warnings };
  },
};
