import { MergeCellsOutlined, StopOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  App as AntApp,
  Button,
  Flex,
  Input,
  List,
  Modal,
  Popconfirm,
  Select,
  Skeleton,
  Switch,
  Tabs,
  Typography,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { ApiError, EmptyState, PageHeader } from '@hm/ui';

import { useApiError } from '../../auth/useApiError';
import { useCan } from '../../auth/useCan';
import { get, patch, qs } from '../../reservations/api';
import { AlertTags } from './AlertTags';
import { crmKeys, useDuplicates, useProfile } from './api';
import type { Guest, Page, Profile } from './api';
import {
  CommunicationsTab,
  ConsentsTab,
  PreferencesTab,
  PrivacyTab,
  ProfileTab,
  StaysTab,
} from './GuestTabs';
import { MergeDialog } from './MergeDialog';
import { LoyaltyTab } from '../loyalty/LoyaltyTab';

const { Text } = Typography;
const TABS = [
  'profile',
  'preferences',
  'stays',
  'communications',
  'consents',
  'loyalty',
  'privacy',
] as const;
type TabKey = (typeof TABS)[number];

/** Reason mandatory (OP-33): the blacklist cannot be set without it. */
function BlacklistModal({
  guestId,
  open,
  onClose,
}: {
  guestId: string;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation('crm');
  const { message } = AntApp.useApp();
  const toMessage = useApiError();
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const save = useMutation({
    mutationFn: () =>
      patch<Guest>(`/guests/${guestId}`, { isBlacklisted: true, blacklistReason: reason.trim() }),
    onSuccess: () => {
      void message.success(t('blacklist.done'));
      void qc.invalidateQueries({ queryKey: crmKeys.profile(guestId) });
      void qc.invalidateQueries({ queryKey: crmKeys.guests });
      setReason('');
      onClose();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  return (
    <Modal
      open={open}
      title={t('blacklist.title')}
      onCancel={onClose}
      okText={t('blacklist.confirm')}
      cancelText={t('common.cancel')}
      okButtonProps={{ danger: true, disabled: reason.trim().length < 3, loading: save.isPending }}
      onOk={() => save.mutate()}
      destroyOnHidden
    >
      <Text>{t('blacklist.hint')}</Text>
      <Input.TextArea
        aria-label={t('blacklist.reason')}
        placeholder={t('blacklist.reason')}
        rows={3}
        maxLength={500}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        style={{ marginTop: 12 }}
      />
    </Modal>
  );
}

/** Picks the other profile of a duplicate: detected candidates first, then a name / e-mail / phone search. */
function MergeLauncher({
  guest,
  open,
  onClose,
}: {
  guest: Guest;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation('crm');
  const navigate = useNavigate();
  const [other, setOther] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const candidates = useDuplicates(open, guest.id);
  const found = useQuery({
    queryKey: ['crm', 'merge-search', search],
    queryFn: () => get<Page<Guest>>(`/guests${qs({ search, limit: 10 })}`),
    enabled: open && search.trim().length >= 2,
  });
  const name = (g: { firstName: string; lastName: string }) =>
    `${g.lastName.toUpperCase()} ${g.firstName}`;
  const options = [
    ...(candidates.data?.items ?? []).map((p) => {
      const o = p.a.id === guest.id ? p.b : p.a;
      return {
        value: o.id,
        label: `${name(o)} — ${[o.email, o.phone].filter(Boolean).join(' · ')}`,
      };
    }),
    ...(found.data?.items ?? [])
      .filter((g) => g.id !== guest.id)
      .map((g) => ({
        value: g.id,
        label: `${name(g)} — ${[g.email, g.phone].filter(Boolean).join(' · ')}`,
      })),
  ].filter((o, i, all) => all.findIndex((x) => x.value === o.value) === i);

  if (other)
    return (
      <MergeDialog
        open
        sourceId={other}
        targetId={guest.id}
        onClose={() => {
          setOther(null);
          onClose();
        }}
        onMerged={(id) => {
          setOther(null);
          onClose();
          navigate(`/guests/${id}`);
        }}
      />
    );
  return (
    <Modal open={open} onCancel={onClose} footer={null} title={t('merge.launchTitle')}>
      <Flex vertical gap={12}>
        <Text type="secondary">{t('merge.launchHint')}</Text>
        <Select
          showSearch
          filterOption={false}
          aria-label={t('merge.pick')}
          placeholder={t('merge.pick')}
          onSearch={setSearch}
          onChange={(v: string) => setOther(v)}
          loading={candidates.isLoading || found.isFetching}
          options={options}
          notFoundContent={t('merge.noCandidate')}
        />
        {candidates.data?.items.length ? (
          <List
            size="small"
            header={t('merge.detected')}
            dataSource={candidates.data.items}
            renderItem={(p) => {
              const o = p.a.id === guest.id ? p.b : p.a;
              return (
                <List.Item
                  actions={[
                    <Button key="b" size="small" onClick={() => setOther(o.id)}>
                      {t('duplicates.compare')}
                    </Button>,
                  ]}
                >
                  {name(o)}
                </List.Item>
              );
            }}
          />
        ) : null}
      </Flex>
    </Modal>
  );
}

function Header({ profile }: { profile: Profile }) {
  const { t, i18n } = useTranslation('crm');
  const { message } = AntApp.useApp();
  const toMessage = useApiError();
  const { can } = useCan();
  const qc = useQueryClient();
  const [blacklisting, setBlacklisting] = useState(false);
  const [merging, setMerging] = useState(false);
  const g = profile.guest;
  const locked = !!g.anonymizedAt;
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: crmKeys.profile(g.id) });
    void qc.invalidateQueries({ queryKey: crmKeys.guests });
  };
  const update = useMutation({
    mutationFn: (body: Record<string, unknown>) => patch<Guest>(`/guests/${g.id}`, body),
    onSuccess: refresh,
    onError: (e) => void message.error(toMessage(e)),
  });
  const canUpdate = can('guests.update') && !locked;
  const since = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }).format(
    new Date(g.createdAt),
  );
  return (
    <>
      <PageHeader
        breadcrumb={[
          { title: t('list.title'), href: '/guests' },
          { title: `${g.lastName.toUpperCase()} ${g.firstName}` },
        ]}
        title={
          <Flex gap={12} align="center" wrap>
            <span>
              {g.lastName.toUpperCase()} {g.firstName}
            </span>
            <AlertTags alerts={g.alerts} reason={g.blacklistReason} />
          </Flex>
        }
        subtitle={t('profile.since', { date: since })}
        actions={
          <>
            {canUpdate ? (
              <Flex align="center" gap={8}>
                <Switch
                  aria-label={t('alerts.vip')}
                  checked={g.vip}
                  loading={update.isPending}
                  onChange={(vip) => update.mutate({ vip })}
                />
                <span>{t('alerts.vip')}</span>
              </Flex>
            ) : null}
            {canUpdate && !g.isBlacklisted ? (
              <Button danger icon={<StopOutlined />} onClick={() => setBlacklisting(true)}>
                {t('blacklist.add')}
              </Button>
            ) : null}
            {canUpdate && g.isBlacklisted ? (
              <Popconfirm
                title={t('blacklist.liftTitle')}
                okText={t('blacklist.lift')}
                cancelText={t('common.cancel')}
                onConfirm={() => update.mutate({ isBlacklisted: false })}
              >
                <Button>{t('blacklist.lift')}</Button>
              </Popconfirm>
            ) : null}
            {can('guests.merge') && !locked ? (
              <Button icon={<MergeCellsOutlined />} onClick={() => setMerging(true)}>
                {t('merge.open')}
              </Button>
            ) : null}
          </>
        }
      />
      {g.isBlacklisted ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('blacklist.banner')}
          description={g.blacklistReason ?? undefined}
        />
      ) : null}
      {g.alerts.allergies.length ? (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('alerts.allergyBanner', { list: g.alerts.allergies.join(', ') })}
        />
      ) : null}
      {locked ? (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('privacy.lockedBanner')}
        />
      ) : null}
      {blacklisting ? (
        <BlacklistModal guestId={g.id} open onClose={() => setBlacklisting(false)} />
      ) : null}
      {merging ? <MergeLauncher guest={g} open onClose={() => setMerging(false)} /> : null}
    </>
  );
}

/** Guest file 360° (OP-30): profile, preferences, stays, journal, consents, personal data. */
export function GuestPage() {
  const { t } = useTranslation('crm');
  const { t: tl } = useTranslation('loyalty');
  const { can, has } = useCan();
  const toMessage = useApiError();
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const profile = useProfile(id);
  const tab = (TABS as readonly string[]).includes(params.get('tab') ?? '')
    ? (params.get('tab') as TabKey)
    : 'profile';

  if (profile.isLoading) return <Skeleton active paragraph={{ rows: 8 }} />;
  if (profile.isError || !profile.data) {
    const notFound = profile.error instanceof ApiError && profile.error.status === 404;
    return notFound ? (
      <EmptyState
        title={t('notFound.title')}
        description={t('notFound.description')}
        action={<Button href="/guests">{t('list.title')}</Button>}
      />
    ) : (
      <Alert
        type="error"
        showIcon
        message={toMessage(profile.error)}
        action={
          <Button size="small" onClick={() => void profile.refetch()}>
            {t('common.retry')}
          </Button>
        }
      />
    );
  }
  const p = profile.data;
  const locked = !!p.guest.anonymizedAt;
  return (
    <>
      <Header profile={p} />
      <Tabs
        activeKey={tab}
        onChange={(k) => setParams({ tab: k }, { replace: true })}
        items={[
          { key: 'profile', label: t('tabs.profile'), children: <ProfileTab profile={p} /> },
          {
            key: 'preferences',
            label: t('tabs.preferences'),
            children: <PreferencesTab profile={p} />,
          },
          { key: 'stays', label: t('tabs.stays'), children: <StaysTab guestId={id} /> },
          {
            key: 'communications',
            label: t('tabs.communications'),
            children: <CommunicationsTab guestId={id} locked={locked} />,
          },
          {
            key: 'consents',
            label: t('tabs.consents'),
            children: <ConsentsTab guestId={id} locked={locked} />,
          },
          // L9b: loyalty tab (feature `loyalty`, permission loyalty.read).
          ...(has('loyalty') && can('loyalty.read')
            ? [
                {
                  key: 'loyalty',
                  label: tl('tab'),
                  children: <LoyaltyTab guestId={id} locked={locked} />,
                },
              ]
            : []),
          { key: 'privacy', label: t('tabs.privacy'), children: <PrivacyTab guest={p.guest} /> },
        ]}
      />
    </>
  );
}
