import { DownloadOutlined } from '@ant-design/icons';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Col,
  Descriptions,
  Flex,
  Form,
  Input,
  List,
  Modal,
  Row,
  Select,
  Skeleton,
  Space,
  Statistic,
  Table,
  Tag,
  Typography,
} from 'antd';
import { Link } from 'react-router-dom';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { CONSENT_PURPOSES, PREFERENCE_KEYS } from '@hm/shared';
import { EmptyState } from '@hm/ui';

import { useApiError } from '../../auth/useApiError';
import { useCan } from '../../auth/useCan';
import { formatDayLong, get, patch, post } from '../../reservations/api';
import { money } from '../billing/model';
import {
  crmKeys,
  prefToText,
  put,
  textToPref,
  useCommunications,
  useConsents,
  useStays,
} from './api';
import type { Communication, CommunicationKind, Guest, Preference, Profile, Stay } from './api';
import { DateInput } from '../../components/DateInput';

const { Text, Paragraph } = Typography;

const dateTime = (iso: string, lang: string) =>
  new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));

function useRefresh(guestId: string) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: crmKeys.profile(guestId) });
    void qc.invalidateQueries({ queryKey: crmKeys.guests });
  };
}

function QueryError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useTranslation('crm');
  const toMessage = useApiError();
  return (
    <Alert
      type="error"
      showIcon
      message={toMessage(error)}
      action={
        <Button size="small" onClick={onRetry}>
          {t('common.retry')}
        </Button>
      }
    />
  );
}

// ───────────────────────────────── Profil ─────────────────────────────────

interface EditValues {
  lastName: string;
  firstName: string;
  phone?: string;
  email?: string;
  address?: string;
  nationality?: string;
  profession?: string;
  birthDate?: string;
  tags?: string[];
  notes?: string;
}

function EditGuestModal({
  guest,
  open,
  onClose,
}: {
  guest: Guest;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation('crm');
  const { message } = AntApp.useApp();
  const toMessage = useApiError();
  const refresh = useRefresh(guest.id);
  const [form] = Form.useForm<EditValues>();
  const save = useMutation({
    mutationFn: (v: EditValues) =>
      patch<Guest>(`/guests/${guest.id}`, {
        firstName: v.firstName.trim(),
        lastName: v.lastName.trim(),
        phone: v.phone?.trim() || null,
        email: v.email?.trim() || null,
        address: v.address?.trim() || null,
        nationality: v.nationality?.trim().toUpperCase() || null,
        profession: v.profession?.trim() || null,
        birthDate: v.birthDate || null,
        tags: v.tags ?? [],
        notes: v.notes?.trim() || null,
      }),
    onSuccess: () => {
      void message.success(t('profile.saved'));
      refresh();
      onClose();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  return (
    <Modal
      open={open}
      title={t('profile.edit')}
      onCancel={onClose}
      okText={t('common.save')}
      cancelText={t('common.cancel')}
      confirmLoading={save.isPending}
      onOk={() => void form.validateFields().then((v) => save.mutate(v))}
      destroyOnHidden
    >
      <Form
        form={form}
        layout="vertical"
        requiredMark={false}
        initialValues={{
          lastName: guest.lastName,
          firstName: guest.firstName,
          phone: guest.phone ?? '',
          email: guest.email ?? '',
          address: guest.address ?? '',
          nationality: guest.nationality ?? '',
          profession: guest.profession ?? '',
          birthDate: guest.birthDate ?? '',
          tags: guest.tags,
          notes: guest.notes ?? '',
        }}
      >
        <Form.Item
          name="lastName"
          label={t('fields.lastName')}
          rules={[{ required: true, message: t('common.required') }]}
        >
          <Input />
        </Form.Item>
        <Form.Item
          name="firstName"
          label={t('fields.firstName')}
          rules={[{ required: true, message: t('common.required') }]}
        >
          <Input />
        </Form.Item>
        <Form.Item name="phone" label={t('fields.phone')}>
          <Input inputMode="tel" />
        </Form.Item>
        <Form.Item
          name="email"
          label={t('fields.email')}
          rules={[{ type: 'email', message: t('common.invalidEmail') }]}
        >
          <Input inputMode="email" />
        </Form.Item>
        <Form.Item name="address" label={t('fields.address')}>
          <Input />
        </Form.Item>
        <Flex gap={12} wrap>
          <Form.Item
            name="nationality"
            label={t('fields.nationality')}
            style={{ flex: '1 1 120px' }}
            rules={[{ pattern: /^([A-Za-z]{2})?$/, message: t('fields.nationalityHint') }]}
          >
            <Input maxLength={2} placeholder="TG" />
          </Form.Item>
          <Form.Item name="profession" label={t('fields.profession')} style={{ flex: '2 1 180px' }}>
            <Input />
          </Form.Item>
          <Form.Item name="birthDate" label={t('fields.birthDate')} style={{ flex: '1 1 160px' }}>
            <DateInput />
          </Form.Item>
        </Flex>
        <Form.Item name="tags" label={t('fields.tags')}>
          <Select mode="tags" tokenSeparators={[',']} open={false} />
        </Form.Item>
        <Form.Item name="notes" label={t('fields.notes')}>
          <Input.TextArea rows={3} maxLength={2000} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

export function ProfileTab({ profile }: { profile: Profile }) {
  const { t, i18n } = useTranslation('crm');
  const { can } = useCan();
  const [editing, setEditing] = useState(false);
  const g = profile.guest;
  const locked = !!g.anonymizedAt;
  return (
    <Flex vertical gap={16}>
      <Row gutter={[12, 12]}>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic title={t('profile.stays')} value={profile.stats.stays} />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card size="small">
            <Statistic title={t('profile.nights')} value={profile.stats.nights} />
          </Card>
        </Col>
        <Col xs={24} md={12}>
          <Card size="small" data-testid="revenue">
            <Statistic
              title={t('profile.revenue')}
              value={
                profile.stats.revenue.length
                  ? profile.stats.revenue.map((r) => money(r.amount, r.currency)).join(' + ')
                  : money(0)
              }
            />
            <Text type="secondary">
              {profile.stats.lastDeparture
                ? t('profile.lastDeparture', {
                    date: formatDayLong(profile.stats.lastDeparture, i18n.language),
                  })
                : t('profile.neverStayed')}
            </Text>
          </Card>
        </Col>
      </Row>
      <Card
        size="small"
        title={t('profile.identity')}
        extra={
          can('guests.update') && !locked ? (
            <Button size="small" onClick={() => setEditing(true)}>
              {t('profile.edit')}
            </Button>
          ) : null
        }
      >
        <Descriptions size="small" column={{ xs: 1, sm: 2 }} bordered>
          <Descriptions.Item label={t('fields.lastName')}>{g.lastName}</Descriptions.Item>
          <Descriptions.Item label={t('fields.firstName')}>{g.firstName}</Descriptions.Item>
          <Descriptions.Item label={t('fields.phone')}>{g.phone ?? '—'}</Descriptions.Item>
          <Descriptions.Item label={t('fields.email')}>
            <span style={{ overflowWrap: 'anywhere' }}>{g.email ?? '—'}</span>
          </Descriptions.Item>
          <Descriptions.Item label={t('fields.address')} span={2}>
            {g.address ?? '—'}
          </Descriptions.Item>
          <Descriptions.Item label={t('fields.birthDate')}>
            {g.birthDate ? formatDayLong(g.birthDate, i18n.language) : '—'}
          </Descriptions.Item>
          <Descriptions.Item label={t('fields.nationality')}>
            {g.nationality ?? '—'}
          </Descriptions.Item>
          <Descriptions.Item label={t('fields.profession')}>
            {g.profession ?? '—'}
          </Descriptions.Item>
          <Descriptions.Item label={t('fields.idDoc')}>
            {g.idDocNumberMasked ? `${g.idDocType ?? ''} ${g.idDocNumberMasked}`.trim() : '—'}
          </Descriptions.Item>
          <Descriptions.Item label={t('fields.tags')} span={2}>
            <Space size={4} wrap>
              {g.tags.length ? g.tags.map((x) => <Tag key={x}>{x}</Tag>) : '—'}
            </Space>
          </Descriptions.Item>
          <Descriptions.Item label={t('fields.notes')} span={2}>
            {g.notes ?? '—'}
          </Descriptions.Item>
        </Descriptions>
      </Card>
      {profile.loyalty.length ? (
        <Card size="small" title={t('profile.loyalty')}>
          {profile.loyalty.map((a) => (
            <Text key={a.programId} style={{ display: 'block' }}>
              {t('profile.loyaltyLine', {
                program: a.programName,
                points: a.balance,
                tier: a.tier ?? '—',
              })}
            </Text>
          ))}
        </Card>
      ) : null}
      {profile.hasPortalAccount ? <Text type="secondary">{t('profile.portalAccount')}</Text> : null}
      {editing ? <EditGuestModal guest={g} open onClose={() => setEditing(false)} /> : null}
    </Flex>
  );
}

// ──────────────────────────────── Préférences ────────────────────────────────

function PreferencesForm({
  guestId,
  items,
  readOnly,
}: {
  guestId: string;
  items: Preference[];
  readOnly: boolean;
}) {
  const { t } = useTranslation('crm');
  const { message } = AntApp.useApp();
  const toMessage = useApiError();
  const refresh = useRefresh(guestId);
  const initial = Object.fromEntries(items.map((p) => [p.key, prefToText(p.value)]));
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [extraKey, setExtraKey] = useState('');
  const custom = Object.keys(values).filter(
    (k) => !(PREFERENCE_KEYS as readonly string[]).includes(k),
  );
  const label = (k: string) => t(`preferences.keys.${k}`, { defaultValue: k });

  const save = useMutation({
    mutationFn: () => {
      const preferences: Record<string, string | string[] | null> = {};
      for (const key of new Set([...Object.keys(initial), ...Object.keys(values)])) {
        const next = (values[key] ?? '').trim();
        if ((initial[key] ?? '') === next) continue;
        preferences[key] = next ? textToPref(key, next) : null;
      }
      return put(`/guests/${guestId}/preferences`, { preferences });
    },
    onSuccess: () => {
      void message.success(t('preferences.saved'));
      refresh();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const dirty = [...new Set([...Object.keys(initial), ...Object.keys(values)])].some(
    (k) => (initial[k] ?? '') !== (values[k] ?? '').trim(),
  );
  const addCustom = () => {
    const k = extraKey.trim().toLowerCase();
    if (!/^[a-z][a-z0-9_.]{0,59}$/.test(k) || k in values) return;
    setValues((v) => ({ ...v, [k]: '' }));
    setExtraKey('');
  };

  return (
    <Flex vertical gap={12}>
      <Paragraph type="secondary" style={{ margin: 0 }}>
        {t('preferences.hint')}
      </Paragraph>
      <Form layout="vertical" disabled={readOnly}>
        {[...PREFERENCE_KEYS, ...custom].map((k) => (
          <Form.Item
            key={k}
            label={label(k)}
            help={k === 'allergies' ? t('preferences.allergiesHint') : undefined}
          >
            {k === 'allergies' ? (
              <Input.TextArea
                rows={2}
                aria-label={label(k)}
                value={values[k] ?? ''}
                onChange={(e) => setValues((v) => ({ ...v, [k]: e.target.value }))}
              />
            ) : (
              <Input
                aria-label={label(k)}
                value={values[k] ?? ''}
                onChange={(e) => setValues((v) => ({ ...v, [k]: e.target.value }))}
              />
            )}
          </Form.Item>
        ))}
      </Form>
      {!readOnly ? (
        <Flex gap={8} wrap>
          <Input
            aria-label={t('preferences.newKey')}
            placeholder={t('preferences.newKey')}
            value={extraKey}
            onChange={(e) => setExtraKey(e.target.value)}
            onPressEnter={addCustom}
            style={{ maxWidth: 220 }}
          />
          <Button onClick={addCustom}>{t('preferences.addKey')}</Button>
          <Button
            type="primary"
            disabled={!dirty}
            loading={save.isPending}
            onClick={() => save.mutate()}
          >
            {t('common.save')}
          </Button>
        </Flex>
      ) : null}
    </Flex>
  );
}

export function PreferencesTab({ profile }: { profile: Profile }) {
  const { can } = useCan();
  return (
    <PreferencesForm
      key={JSON.stringify(profile.preferences)}
      guestId={profile.guest.id}
      items={profile.preferences}
      readOnly={!can('guests.update') || !!profile.guest.anonymizedAt}
    />
  );
}

// ───────────────────────────────── Séjours ─────────────────────────────────

export function StaysTab({ guestId }: { guestId: string }) {
  const { t, i18n } = useTranslation('crm');
  const { can } = useCan();
  const q = useStays(guestId);
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  if (q.isError) return <QueryError error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <>
      <Table<Stay>
        rowKey="reservationId"
        loading={q.isLoading}
        dataSource={items}
        pagination={false}
        scroll={{ x: 'max-content' }}
        locale={{
          emptyText: <EmptyState title={t('stays.empty')} description={t('stays.emptyHint')} />,
        }}
        columns={[
          {
            title: t('stays.reservation'),
            key: 'number',
            render: (_: unknown, s) => (
              <Space direction="vertical" size={0}>
                <strong>{s.number}</strong>
                <Text type="secondary">{t(`stays.role.${s.role}`)}</Text>
              </Space>
            ),
          },
          {
            title: t('stays.dates'),
            key: 'dates',
            render: (_: unknown, s) => (
              <Space direction="vertical" size={0}>
                <span>
                  {formatDayLong(s.arrival, i18n.language)} →{' '}
                  {formatDayLong(s.departure, i18n.language)}
                </span>
                <Text type="secondary">{t('stays.nights', { count: s.nights })}</Text>
              </Space>
            ),
          },
          {
            title: t('stays.rooms'),
            key: 'rooms',
            render: (_: unknown, s) =>
              s.rooms.map((r, i) => (
                <div key={i}>{[r.roomType, r.roomNumber].filter(Boolean).join(' · ')}</div>
              )),
          },
          {
            title: t('stays.company'),
            key: 'company',
            render: (_: unknown, s) => s.companyName ?? '—',
          },
          {
            title: t('stays.status'),
            key: 'status',
            render: (_: unknown, s) => <Tag>{s.status}</Tag>,
          },
          {
            title: t('stays.invoiced'),
            key: 'invoiced',
            align: 'right' as const,
            render: (_: unknown, s) => money(s.invoiced, s.currency),
          },
          {
            title: t('stays.folios'),
            key: 'folios',
            render: (_: unknown, s) =>
              can('folio.read') ? (
                <Space direction="vertical" size={0}>
                  {s.folios.map((f) => (
                    <Link key={f.id} to={`/folios/${f.id}`}>
                      {f.number}
                    </Link>
                  ))}
                </Space>
              ) : (
                s.folios.map((f) => <div key={f.id}>{f.number}</div>)
              ),
          },
        ]}
      />
      {q.hasNextPage ? (
        <Flex justify="center" style={{ marginTop: 12 }}>
          <Button loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {t('common.loadMore')}
          </Button>
        </Flex>
      ) : null}
    </>
  );
}

// ─────────────────────────────── Communications ───────────────────────────────

const MANUAL_KINDS: CommunicationKind[] = ['NOTE', 'CALL', 'SPECIAL_REQUEST'];
const KIND_COLORS: Record<CommunicationKind, string> = {
  MESSAGE: 'blue',
  NOTE: 'default',
  CALL: 'cyan',
  SPECIAL_REQUEST: 'gold',
};

function Composer({ guestId }: { guestId: string }) {
  const { t } = useTranslation('crm');
  const { message } = AntApp.useApp();
  const toMessage = useApiError();
  const refresh = useRefresh(guestId);
  const qc = useQueryClient();
  const [kind, setKind] = useState<CommunicationKind>('NOTE');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const add = useMutation({
    mutationFn: () =>
      post<Communication>(`/guests/${guestId}/communications`, {
        kind,
        body: body.trim(),
        ...(subject.trim() ? { subject: subject.trim() } : {}),
      }),
    onSuccess: () => {
      void message.success(t('communications.added'));
      setBody('');
      setSubject('');
      void qc.invalidateQueries({ queryKey: ['crm', 'guest', guestId, 'communications'] });
      refresh();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  return (
    <Card size="small" title={t('communications.add')}>
      <Flex vertical gap={8}>
        <Flex gap={8} wrap>
          <Select<CommunicationKind>
            aria-label={t('communications.kind')}
            value={kind}
            onChange={setKind}
            style={{ minWidth: 180 }}
            options={MANUAL_KINDS.map((k) => ({ value: k, label: t(`communications.kinds.${k}`) }))}
          />
          <Input
            aria-label={t('communications.subject')}
            placeholder={t('communications.subject')}
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            style={{ flex: '1 1 200px' }}
            maxLength={200}
          />
        </Flex>
        <Input.TextArea
          aria-label={t('communications.body')}
          placeholder={t('communications.body')}
          rows={3}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          maxLength={5000}
        />
        <div>
          <Button
            type="primary"
            disabled={!body.trim()}
            loading={add.isPending}
            onClick={() => add.mutate()}
          >
            {t('communications.submit')}
          </Button>
        </div>
      </Flex>
    </Card>
  );
}

export function CommunicationsTab({ guestId, locked }: { guestId: string; locked: boolean }) {
  const { t, i18n } = useTranslation('crm');
  const { can } = useCan();
  const [kind, setKind] = useState<string>();
  const q = useCommunications(guestId, kind);
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <Flex vertical gap={16}>
      {can('guests.update') && !locked ? <Composer guestId={guestId} /> : null}
      <Select
        allowClear
        aria-label={t('communications.filter')}
        placeholder={t('communications.filter')}
        value={kind}
        onChange={setKind}
        style={{ maxWidth: 240 }}
        options={(['MESSAGE', ...MANUAL_KINDS] as CommunicationKind[]).map((k) => ({
          value: k,
          label: t(`communications.kinds.${k}`),
        }))}
      />
      {q.isError ? <QueryError error={q.error} onRetry={() => void q.refetch()} /> : null}
      <List<Communication>
        loading={q.isLoading}
        dataSource={items}
        locale={{
          emptyText: (
            <EmptyState
              title={t('communications.empty')}
              description={t('communications.emptyHint')}
            />
          ),
        }}
        renderItem={(c) => (
          <List.Item data-testid="communication">
            <List.Item.Meta
              title={
                <Space wrap size={6}>
                  <Tag color={KIND_COLORS[c.kind]}>{t(`communications.kinds.${c.kind}`)}</Tag>
                  <span>{c.subject ?? ''}</span>
                </Space>
              }
              description={
                <>
                  <Paragraph
                    style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
                  >
                    {c.body}
                  </Paragraph>
                  <Text type="secondary">
                    {dateTime(c.occurredAt, i18n.language)}
                    {c.user ? ` · ${c.user.name}` : ''}
                    {c.channel === 'EMAIL' || c.channel === 'SMS' || c.channel === 'WHATSAPP'
                      ? ` · ${c.channel}`
                      : ''}
                  </Text>
                </>
              }
            />
          </List.Item>
        )}
      />
      {q.hasNextPage ? (
        <Flex justify="center">
          <Button loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {t('common.loadMore')}
          </Button>
        </Flex>
      ) : null}
    </Flex>
  );
}

// ──────────────────────────────── Consentements ────────────────────────────────

const SOURCES = ['front_desk', 'paper_form', 'phone', 'email'] as const;

export function ConsentsTab({ guestId, locked }: { guestId: string; locked: boolean }) {
  const { t, i18n } = useTranslation('crm');
  const { message } = AntApp.useApp();
  const toMessage = useApiError();
  const { can } = useCan();
  const qc = useQueryClient();
  const q = useConsents(guestId);
  const [source, setSource] = useState<string>('front_desk');
  const record = useMutation({
    mutationFn: (v: { purpose: string; granted: boolean }) =>
      post(`/guests/${guestId}/consents`, { ...v, source }),
    onSuccess: () => {
      void message.success(t('consents.recorded'));
      void qc.invalidateQueries({ queryKey: crmKeys.consents(guestId) });
      void qc.invalidateQueries({ queryKey: crmKeys.profile(guestId) });
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  if (q.isError) return <QueryError error={q.error} onRetry={() => void q.refetch()} />;
  if (q.isLoading || !q.data) return <Skeleton active />;
  const editable = can('guests.update') && !locked;
  return (
    <Flex vertical gap={16}>
      <Paragraph type="secondary" style={{ margin: 0 }}>
        {t('consents.hint')}
      </Paragraph>
      {editable ? (
        <Select
          aria-label={t('consents.source')}
          value={source}
          onChange={setSource}
          style={{ maxWidth: 260 }}
          options={SOURCES.map((s) => ({ value: s, label: t(`consents.sources.${s}`) }))}
        />
      ) : null}
      <Row gutter={[12, 12]}>
        {CONSENT_PURPOSES.map((purpose) => {
          const c = q.data.current.find((x) => x.purpose === purpose);
          return (
            <Col key={purpose} xs={24} md={12}>
              <Card
                size="small"
                title={t(`consents.purposes.${purpose}`)}
                data-testid={`consent-${purpose}`}
              >
                <Space direction="vertical" size={4}>
                  {c?.at ? (
                    <Tag color={c.granted ? 'green' : 'red'}>
                      {c.granted ? t('consents.granted') : t('consents.refused')}
                    </Tag>
                  ) : (
                    <Tag>{t('consents.never')}</Tag>
                  )}
                  {c?.at ? (
                    <Text type="secondary">
                      {dateTime(c.at, i18n.language)} ·{' '}
                      {t(`consents.sources.${c.source ?? ''}`, { defaultValue: c.source ?? '' })}
                    </Text>
                  ) : null}
                  {editable ? (
                    <Button
                      size="small"
                      loading={record.isPending}
                      onClick={() => record.mutate({ purpose, granted: !c?.granted })}
                    >
                      {c?.granted ? t('consents.withdraw') : t('consents.grant')}
                    </Button>
                  ) : null}
                </Space>
              </Card>
            </Col>
          );
        })}
      </Row>
      <Table
        size="small"
        rowKey="id"
        title={() => t('consents.history')}
        pagination={false}
        scroll={{ x: 'max-content' }}
        dataSource={q.data.history}
        locale={{ emptyText: t('consents.historyEmpty') }}
        columns={[
          {
            title: t('consents.date'),
            key: 'at',
            render: (_: unknown, h) => dateTime(h.at, i18n.language),
          },
          {
            title: t('consents.purpose'),
            key: 'p',
            render: (_: unknown, h) => t(`consents.purposes.${h.purpose}`),
          },
          {
            title: t('consents.choice'),
            key: 'g',
            render: (_: unknown, h) => (
              <Tag color={h.granted ? 'green' : 'red'}>
                {h.granted ? t('consents.granted') : t('consents.refused')}
              </Tag>
            ),
          },
          {
            title: t('consents.source'),
            key: 's',
            render: (_: unknown, h) =>
              t(`consents.sources.${h.source}`, { defaultValue: h.source }),
          },
        ]}
      />
    </Flex>
  );
}

// ───────────────────────────── Données personnelles ─────────────────────────────

export function PrivacyTab({ guest }: { guest: Guest }) {
  const { t, i18n } = useTranslation('crm');
  const { message } = AntApp.useApp();
  const toMessage = useApiError();
  const { can } = useCan();
  const refresh = useRefresh(guest.id);
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState('');
  const exportData = useMutation({
    mutationFn: () => get<unknown>(`/guests/${guest.id}/export`),
    onSuccess: (data) => {
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      if (typeof URL.createObjectURL === 'function') {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `guest-${guest.id}.json`;
        a.click();
        URL.revokeObjectURL(url);
      }
      void message.success(t('privacy.exported'));
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const anonymize = useMutation({
    mutationFn: () => post(`/guests/${guest.id}/anonymize`, { confirm: 'ANONYMIZE' }),
    onSuccess: () => {
      void message.success(t('privacy.anonymized'));
      setConfirming(false);
      setTyped('');
      refresh();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  return (
    <Flex vertical gap={16}>
      {guest.anonymizedAt ? (
        <Alert
          type="info"
          showIcon
          message={t('privacy.alreadyAnonymized', {
            date: dateTime(guest.anonymizedAt, i18n.language),
          })}
        />
      ) : null}
      <Card size="small" title={t('privacy.exportTitle')}>
        <Paragraph>{t('privacy.exportText')}</Paragraph>
        {can('guests.export') ? (
          <Button
            icon={<DownloadOutlined />}
            loading={exportData.isPending}
            onClick={() => exportData.mutate()}
          >
            {t('privacy.export')}
          </Button>
        ) : (
          <Text type="secondary">{t('privacy.noPermission')}</Text>
        )}
      </Card>
      <Card size="small" title={t('privacy.anonymizeTitle')}>
        <Paragraph>{t('privacy.anonymizeText')}</Paragraph>
        <Paragraph type="secondary">{t('privacy.kept')}</Paragraph>
        {can('guests.anonymize') ? (
          <Button danger disabled={!!guest.anonymizedAt} onClick={() => setConfirming(true)}>
            {t('privacy.anonymize')}
          </Button>
        ) : (
          <Text type="secondary">{t('privacy.noPermission')}</Text>
        )}
      </Card>
      <Modal
        open={confirming}
        title={t('privacy.confirmTitle')}
        onCancel={() => {
          setConfirming(false);
          setTyped('');
        }}
        okText={t('privacy.anonymize')}
        cancelText={t('common.cancel')}
        okButtonProps={{
          danger: true,
          disabled: typed !== 'ANONYMIZE',
          loading: anonymize.isPending,
        }}
        onOk={() => anonymize.mutate()}
        destroyOnHidden
      >
        <Paragraph>{t('privacy.confirmText')}</Paragraph>
        <Input
          aria-label={t('privacy.typeToConfirm')}
          placeholder={t('privacy.typeToConfirm')}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
      </Modal>
    </Flex>
  );
}
