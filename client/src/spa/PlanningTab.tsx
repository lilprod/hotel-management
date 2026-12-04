import { LeftOutlined, PlusOutlined, RightOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Space, Tag, message } from 'antd';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ResourceTimeline, useUiStore } from '@hm/ui';
import type { MoveEvent, TimelineBlock, TimelineSegment } from '@hm/ui';

import { useCan } from '../auth/useCan';
import { AppointmentDrawer } from './AppointmentDrawer';
import { BookingModal } from './BookingModal';
import { qs, sKeys, sget, spost } from './api';
import type { Appointment, Planning } from './api';
import { NoProperty, QueryState, addDays, instantOf, today, useSpaError } from './common';
import { DateInput } from '../components/DateInput';

const SLOTS = 96; // 15-minute cells
const pad = (n: number) => String(n).padStart(2, '0');
const stamp = (day: string, min: number) =>
  min >= 1440 ? `${addDays(day, 1)}T00:00` : `${day}T${pad(Math.floor(min / 60))}:${pad(min % 60)}`;

/**
 * Spa planning (OP-62): one row per therapist over a day in 15-minute cells. Dragging an
 * appointment asks the server to move it (hours, preparation, room and concurrency are checked
 * there); a refused move is rolled back with the reason. Out-of-hours and absences are shaded.
 */
export function PlanningTab({ propertyId }: { propertyId: string | null }) {
  const { t } = useTranslation('spa');
  const { can } = useCan();
  const qc = useQueryClient();
  const spaError = useSpaError();
  const locale = useUiStore((s) => s.language);
  const [date, setDate] = useState(today());
  const [detail, setDetail] = useState<string | null>(null);
  const [booking, setBooking] = useState<{ date: string; therapistId?: string } | null>(null);
  const q = useQuery({
    queryKey: [...sKeys.planning, propertyId, date],
    queryFn: () => sget<Planning>(`/planning${qs({ propertyId, date })}`),
    enabled: !!propertyId,
  });
  const move = useMutation({
    mutationFn: (v: { id: string; startAt: string; therapistId: string }) =>
      spost<Appointment>(`/appointments/${v.id}/move`, {
        startAt: v.startAt,
        therapistId: v.therapistId,
      }),
    onSuccess: () => void message.success(t('moved')),
    onError: (err) => void message.error(spaError(err)),
    onSettled: () => void qc.invalidateQueries({ queryKey: sKeys.all }),
  });

  const model = useMemo(() => {
    const p = q.data;
    if (!p) return null;
    const segments: TimelineSegment[] = p.appointments
      .filter((a) => a.status !== 'CANCELLED')
      .map((a) => ({
        id: a.id,
        resourceId: a.therapistId,
        start: a.localStart ?? a.startAt.slice(0, 16),
        end: a.localEnd ?? a.endAt.slice(0, 16),
        label: `${a.serviceName} · ${a.guestName}`,
        ariaLabel: `${a.serviceName}, ${a.guestName}, ${(a.localStart ?? a.startAt).slice(11, 16)}`,
        colorKey: a.status,
        draggable: can('spa.appointments.manage') && (a.status === 'BOOKED' || a.status === 'CONFIRMED'),
        resizable: false,
        tooltip: `${(a.localStart ?? '').slice(11, 16)}–${(a.localEnd ?? '').slice(11, 16)} · ${a.treatmentRoomName ?? ''}`,
        data: a,
      }));
    const blocks: TimelineBlock[] = [];
    for (const th of p.therapists) {
      const hours = [...th.hours].sort((x, y) => x.startMin - y.startMin);
      let cursor = 0;
      for (const h of hours) {
        if (h.startMin > cursor)
          blocks.push({ id: `${th.id}-off-${cursor}`, resourceId: th.id, start: stamp(p.date, cursor), end: stamp(p.date, h.startMin), label: t('offHours') });
        cursor = Math.max(cursor, h.endMin);
      }
      if (cursor < 1440)
        blocks.push({ id: `${th.id}-off-${cursor}`, resourceId: th.id, start: stamp(p.date, cursor), end: stamp(p.date, 1440), label: t('offHours') });
    }
    for (const u of p.unavailabilities)
      for (const th of p.therapists)
        if (u.therapistId === th.id || u.kind === 'CLOSURE')
          blocks.push({ id: `${u.id}-${th.id}`, resourceId: th.id, start: u.localStart, end: u.localEnd, label: t(`unavailability.${u.kind}`) });
    return {
      resources: p.therapists.map((th) => ({
        id: th.id,
        label: th.name,
        sublabel: th.gender ? t(`gender.${th.gender}`) : undefined,
        ariaLabel: th.name,
      })),
      segments,
      blocks,
      timezone: p.timezone,
    };
  }, [q.data, can, t]);

  if (!propertyId) return <NoProperty />;

  const onMove = (e: MoveEvent) => {
    const a = e.segment.data as Appointment;
    move.mutate({
      id: a.id,
      startAt: instantOf(e.start, model?.timezone ?? 'UTC'),
      therapistId: e.resourceId,
    });
  };

  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <Button aria-label={t('prevDay')} icon={<LeftOutlined />} onClick={() => setDate(addDays(date, -1))} />
        <DateInput
          aria-label={t('date')}
          value={date}
          onChange={(v: string) => v && setDate(v)}
          style={{ width: 160 }}
        />
        <Button aria-label={t('nextDay')} icon={<RightOutlined />} onClick={() => setDate(addDays(date, 1))} />
        <Button onClick={() => setDate(today())}>{t('today')}</Button>
        {can('spa.appointments.manage') ? (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setBooking({ date })}>
            {t('newAppointment')}
          </Button>
        ) : null}
        {q.data ? <Tag>{q.data.timezone}</Tag> : null}
      </Space>
      <QueryState
        loading={q.isLoading}
        error={q.error}
        onRetry={() => void q.refetch()}
        empty={!!model && !model.resources.length}
        emptyText={t('noTherapist')}
      >
        {model ? (
          <div style={{ overflowX: 'auto' }}>
            <ResourceTimeline
              ariaLabel={t('planningAria')}
              resources={model.resources}
              segments={model.segments}
              blocks={model.blocks}
              from={date}
              to={addDays(date, 1)}
              slotsPerDay={SLOTS}
              cellWidth={16}
              labelWidth={200}
              snap={1}
              height={Math.max(240, model.resources.length * 48 + 120)}
              locale={locale}
              colors={{
                BOOKED: { bg: '#bae0ff', fg: '#002c8c' },
                CONFIRMED: { bg: '#adc6ff', fg: '#10239e' },
                IN_PROGRESS: { bg: '#ffe58f', fg: '#614700' },
                COMPLETED: { bg: '#b7eb8f', fg: '#135200' },
                NO_SHOW: { bg: '#ffccc7', fg: '#820014' },
              }}
              cornerLabel={t('therapists')}
              onMove={onMove}
              onSegmentClick={(s) => setDetail((s.data as Appointment).id)}
              onSelectRange={
                can('spa.appointments.manage')
                  ? (e) => setBooking({ date: e.start.slice(0, 10), therapistId: e.resourceId })
                  : undefined
              }
              labels={{
                hint: t('timeline.hint'),
                grabbed: (s) => t('timeline.grabbed', { s }),
                moved: (r, a, b) => t('timeline.moved', { r, a, b }),
                dropped: (s) => t('timeline.dropped', { s }),
                cancelled: t('timeline.cancelled'),
              }}
            />
          </div>
        ) : null}
      </QueryState>
      <AppointmentDrawer id={detail} onClose={() => setDetail(null)} />
      {booking ? (
        <BookingModal
          propertyId={propertyId}
          open
          prefill={booking}
          onClose={() => setBooking(null)}
        />
      ) : null}
    </>
  );
}
