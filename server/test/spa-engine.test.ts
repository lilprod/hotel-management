import { describe, expect, it } from 'vitest';
import {
  checkSlot,
  findSlots,
  type EngineRoom,
  type EngineService,
  type EngineTherapist,
} from '../src/modules/spa/engine.js';
import { localDayOf, localStamp, localToInstant } from '../src/modules/spa/time.js';
import { allergyAlertsFor, feeOf } from '../src/modules/spa/appointments.js';

const DAY = '2027-03-15'; // Monday
const at = (hhmm: string) => Date.parse(`${DAY}T${hhmm}:00Z`);
const massage: EngineService = { durationMin: 60, prepMin: 15, bufferMin: 15 };
const ther = (id: string, extra: Partial<EngineTherapist> = {}): EngineTherapist => ({
  id,
  name: id,
  gender: 'F',
  skills: [],
  hours: [{ weekday: 1, startMin: 9 * 60, endMin: 18 * 60 }],
  busy: [],
  ...extra,
});
const room = (id: string, extra: Partial<EngineRoom> = {}): EngineRoom => ({
  id,
  name: id,
  capabilities: [],
  busy: [],
  ...extra,
});
const q = { day: DAY, timeZone: 'UTC', stepMin: 15 };

describe('spa slot engine', () => {
  it('keeps the preparation and cleaning inside the working hours', () => {
    const slots = findSlots(massage, [ther('a')], [room('r')], q);
    // 09:00 + 15 min prep -> first start 09:15 ; last start: 18:00 - 15 cleaning - 60 = 16:45
    expect(slots[0]!.start).toBe(new Date(at('09:15')).toISOString());
    expect(slots.at(-1)!.start).toBe(new Date(at('16:45')).toISOString());
    expect(slots[0]!.blockStart).toBe(new Date(at('09:00')).toISOString());
  });

  it('needs the therapist AND a room free, busy ranges including preparation', () => {
    // The only room is busy 10:00-11:30 (block of another appointment).
    const r = room('r', { busy: [{ start: at('10:00'), end: at('11:30') }] });
    const starts = findSlots(massage, [ther('a')], [r], q).map((s) => s.start);
    // 09:15 would block 09:00-10:30 -> overlaps 10:00 ; 11:45 is the first after (block 11:30).
    expect(starts).not.toContain(new Date(at('09:15')).toISOString());
    expect(starts).not.toContain(new Date(at('11:30')).toISOString());
    expect(starts).toContain(new Date(at('11:45')).toISOString());
    // The same with a second room: the other room serves the morning.
    const both = findSlots(massage, [ther('a')], [r, room('s')], q);
    expect(both.find((s) => s.start === new Date(at('09:15')).toISOString())?.roomId).toBe('s');
  });

  it('ranks the requested gender first, then the less loaded therapist', () => {
    const f = ther('f', { gender: 'F', busy: [{ start: at('15:00'), end: at('16:00') }] });
    const m = ther('m', { gender: 'M' });
    const f2 = ther('f2', { gender: 'F' });
    const slots = findSlots(massage, [m, f, f2], [room('r1'), room('r2'), room('r3')], {
      ...q,
      gender: 'F',
    });
    const first = slots.filter((s) => s.start === slots[0]!.start);
    expect(first[0]!.genderMatch).toBe(true);
    expect(first[0]!.therapistId).toBe('f2'); // F and free all day
    expect(first.at(-1)!.therapistId).toBe('m');
    const strict = findSlots(massage, [m, f2], [room('r')], {
      ...q,
      gender: 'F',
      strictGender: true,
    });
    expect(strict.every((s) => s.therapistId === 'f2')).toBe(true);
  });

  it('honours skills, room capabilities, closures and absences', () => {
    const facial: EngineService = {
      ...massage,
      requiredSkill: 'FACIAL',
      roomTypeRequired: 'HAMMAM',
    };
    expect(findSlots(facial, [ther('a')], [room('r')], q)).toHaveLength(0);
    const ok = findSlots(
      facial,
      [ther('a', { skills: ['FACIAL'] })],
      [room('r', { capabilities: ['HAMMAM'] })],
      {
        ...q,
        closures: [{ start: at('00:00'), end: at('13:00') }],
      },
    );
    expect(Date.parse(ok[0]!.blockStart)).toBeGreaterThanOrEqual(at('13:00'));
    const t = ther('a');
    expect(checkSlot(massage, t, room('r'), true, new Date(at('08:50')), q)).toBe('OUTSIDE_HOURS');
    expect(checkSlot(massage, t, null, true, new Date(at('10:00')), q)).toBe('ROOM_REQUIRED');
    expect(
      checkSlot(
        massage,
        ther('a', { busy: [{ start: at('11:00'), end: at('12:00') }] }),
        room('r'),
        true,
        new Date(at('10:00')),
        q,
      ),
    ).toBe('THERAPIST_BUSY');
    expect(checkSlot(massage, t, room('r'), true, new Date(at('10:00')), q)).toBeNull();
  });

  it('reads the hours in the property time zone (DST included)', () => {
    // Paris, summer (UTC+2): 09:00 local = 07:00Z
    const paris = findSlots(
      { ...massage, prepMin: 0 },
      [ther('a', { hours: [{ weekday: 3, startMin: 540, endMin: 1080 }] })],
      [room('r')],
      {
        day: '2027-07-07',
        timeZone: 'Europe/Paris',
        stepMin: 15,
      },
    );
    expect(paris[0]!.start).toBe('2027-07-07T07:00:00.000Z');
    expect(localToInstant('2027-01-06', 540, 'Europe/Paris').toISOString()).toBe(
      '2027-01-06T08:00:00.000Z',
    );
    expect(localStamp(new Date('2027-07-07T07:00:00Z'), 'Europe/Paris')).toBe('2027-07-07T09:00');
    expect(localDayOf(new Date('2027-07-06T23:30:00Z'), 'Europe/Paris')).toBe('2027-07-07');
    // Lomé is UTC all year.
    expect(localToInstant('2027-07-07', 540, 'Africa/Lome').toISOString()).toBe(
      '2027-07-07T09:00:00.000Z',
    );
  });

  it('never proposes a start in the past and computes integer fees', () => {
    const slots = findSlots(massage, [ther('a')], [room('r')], { ...q, notBefore: at('12:00') });
    expect(Date.parse(slots[0]!.start)).toBeGreaterThanOrEqual(at('12:00'));
    expect(feeOf(25_000n, 50)).toBe(12_500n);
    expect(feeOf(25_001n, 50)).toBe(12_500n);
  });

  it('matches allergies of the client with the products of the treatment (EX-44)', () => {
    const alerts = allergyAlertsFor(['NUTS', 'SESAME'], ['nuts', 'karite']);
    expect(alerts.length).toBeGreaterThan(0);
    expect(allergyAlertsFor([], ['nuts'])).toHaveLength(0);
  });
});
