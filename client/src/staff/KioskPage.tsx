import { DeleteColumnOutlined, CloseOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Input, Result, Space, Tag, Typography } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { ApiError } from '@hm/ui';

import { hKeys, hget, hpost } from './api';
import type { RosterItem, TimeEntry } from './api';
import { QueryState, useStaffError } from './common';

const PIN_MAX = 8;
const RESET_MS = 5000;

interface Punch {
  action: 'IN' | 'OUT';
  employeeName: string;
  entry: TimeEntry;
}

/**
 * Shared tablet (OP-42), full screen: pick your name (or type your staff number), enter your PIN
 * on the pad, the punch is recorded in the time zone of the establishment. The tablet is a staff
 * session holding `hr.timeclock.kiosk`; the PIN proves who punches. After a punch (or 30 s of
 * inactivity) the screen goes back to the list.
 */
export function KioskPage() {
  const { t } = useTranslation('staff');
  const navigate = useNavigate();
  const qc = useQueryClient();
  const staffError = useStaffError();
  const [who, setWho] = useState<RosterItem | null>(null);
  const [byNumber, setByNumber] = useState(false);
  const [matricule, setMatricule] = useState('');
  const [pin, setPin] = useState('');
  const [result, setResult] = useState<Punch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const idle = useRef<ReturnType<typeof setTimeout> | null>(null);

  const roster = useQuery({
    queryKey: hKeys.roster,
    queryFn: () => hget<{ items: RosterItem[] }>('/kiosk/roster'),
  });

  const reset = () => {
    setWho(null);
    setByNumber(false);
    setMatricule('');
    setPin('');
    setResult(null);
    setError(null);
    setFilter('');
  };
  // Back to the list after a period of inactivity.
  useEffect(() => {
    if (idle.current) clearTimeout(idle.current);
    if (who || byNumber || pin) idle.current = setTimeout(reset, 30_000);
    return () => {
      if (idle.current) clearTimeout(idle.current);
    };
  }, [who, byNumber, pin]);
  useEffect(() => {
    if (!result) return;
    const id = setTimeout(reset, RESET_MS);
    return () => clearTimeout(id);
  }, [result]);

  const punch = useMutation({
    mutationFn: () =>
      hpost<Punch>('/kiosk/punch', {
        pin,
        ...(who ? { employeeId: who.id } : { matricule: matricule.trim() }),
      }),
    onSuccess: (r) => {
      setResult(r);
      setError(null);
      void qc.invalidateQueries({ queryKey: hKeys.roster });
    },
    onError: (err) => {
      setPin('');
      if (err instanceof ApiError && err.reason === 'INVALID_PIN') {
        const left = err.meta?.['attemptsLeft'];
        setError(
          typeof left === 'number' ? t('kiosk.invalidPinLeft', { n: left }) : t('kiosk.invalidPin'),
        );
      } else setError(staffError(err));
    },
  });

  const press = (d: string) => {
    setError(null);
    setPin((p) => (p.length < PIN_MAX ? p + d : p));
  };
  const canSubmit = pin.length >= 4 && (!!who || matricule.trim().length > 0) && !punch.isPending;
  const items = (roster.data?.items ?? []).filter((r) =>
    r.name.toLowerCase().includes(filter.toLowerCase()),
  );

  return (
    <div
      role="dialog"
      aria-label={t('kiosk.title')}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        overflow: 'auto',
        padding: 16,
        background: 'var(--ant-color-bg-layout, #f5f5f5)',
      }}
    >
      <Space style={{ width: '100%', justifyContent: 'space-between' }} align="start">
        <Typography.Title level={3} style={{ margin: 0 }}>
          {t('kiosk.title')}
        </Typography.Title>
        <Button icon={<CloseOutlined />} onClick={() => navigate('/staff')}>
          {t('kiosk.exit')}
        </Button>
      </Space>
      {result ? (
        <Result
          status="success"
          title={t(result.action === 'IN' ? 'kiosk.welcome' : 'kiosk.goodbye', {
            name: result.employeeName,
          })}
          subTitle={
            <Space direction="vertical">
              <span>
                {result.action === 'IN'
                  ? result.entry.localIn.slice(11, 16)
                  : (result.entry.localOut ?? '').slice(11, 16)}
              </span>
              {result.entry.lateMinutes > 0 ? (
                <Tag color="orange">{t('clock.late', { n: result.entry.lateMinutes })}</Tag>
              ) : null}
              {result.entry.overtimeMinutes > 0 ? (
                <Tag color="blue">{t('clock.overtime', { n: result.entry.overtimeMinutes })}</Tag>
              ) : null}
            </Space>
          }
          extra={
            <Button type="primary" size="large" onClick={reset}>
              {t('kiosk.next')}
            </Button>
          }
        />
      ) : !who && !byNumber ? (
        <div style={{ maxWidth: 720, margin: '16px auto' }}>
          <Space.Compact style={{ width: '100%', marginBottom: 12 }}>
            <Input
              size="large"
              allowClear
              aria-label={t('kiosk.search')}
              placeholder={t('kiosk.search')}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <Button
              size="large"
              onClick={() => {
                setMatricule(filter.trim());
                setByNumber(true);
              }}
            >
              {t('kiosk.byNumber')}
            </Button>
          </Space.Compact>
          <QueryState
            loading={roster.isLoading}
            error={roster.error}
            onRetry={() => void roster.refetch()}
            empty={!items.length}
            emptyText={t('kiosk.empty')}
          >
            <div
              style={{
                display: 'grid',
                gap: 8,
                gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))',
              }}
            >
              {items.map((r) => (
                <Button
                  key={r.id}
                  size="large"
                  style={{ height: 'auto', padding: 12, textAlign: 'start' }}
                  onClick={() => setWho(r)}
                >
                  <div>
                    <strong>{r.name}</strong>
                    <div style={{ fontSize: 12, opacity: 0.7 }}>{r.department ?? ''}</div>
                    {r.clockedIn ? <Tag color="green">{t('kiosk.present')}</Tag> : null}
                  </div>
                </Button>
              ))}
            </div>
          </QueryState>
        </div>
      ) : (
        <div style={{ maxWidth: 360, margin: '16px auto' }}>
          <Typography.Title level={4} style={{ textAlign: 'center' }}>
            {who ? who.name : t('kiosk.staffNumber')}
          </Typography.Title>
          {!who ? (
            <Input
              size="large"
              aria-label={t('kiosk.staffNumber')}
              value={matricule}
              onChange={(e) => setMatricule(e.target.value)}
              style={{ marginBottom: 12 }}
            />
          ) : null}
          <Input.Password
            size="large"
            readOnly
            aria-label={t('kiosk.pin')}
            value={pin}
            visibilityToggle={false}
            style={{ textAlign: 'center', letterSpacing: 8, marginBottom: 12 }}
          />
          {error ? (
            <Alert type="error" showIcon message={error} style={{ marginBottom: 12 }} />
          ) : null}
          <div
            role="group"
            aria-label={t('kiosk.pad')}
            style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}
          >
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
              <Button
                key={d}
                size="large"
                style={{ height: 64, fontSize: 24 }}
                onClick={() => press(d)}
              >
                {d}
              </Button>
            ))}
            <Button
              size="large"
              style={{ height: 64 }}
              aria-label={t('kiosk.cancel')}
              onClick={reset}
            >
              <CloseOutlined />
            </Button>
            <Button size="large" style={{ height: 64, fontSize: 24 }} onClick={() => press('0')}>
              0
            </Button>
            <Button
              size="large"
              style={{ height: 64 }}
              aria-label={t('kiosk.erase')}
              onClick={() => setPin((p) => p.slice(0, -1))}
            >
              <DeleteColumnOutlined />
            </Button>
          </div>
          <Button
            type="primary"
            block
            size="large"
            style={{ marginTop: 12, height: 56 }}
            disabled={!canSubmit}
            loading={punch.isPending}
            onClick={() => punch.mutate()}
          >
            {t('kiosk.validate')}
          </Button>
        </div>
      )}
    </div>
  );
}
