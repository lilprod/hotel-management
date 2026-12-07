import { PaperClipOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  App,
  Badge,
  Button,
  Empty,
  Flex,
  Grid,
  Input,
  Modal,
  Segmented,
  Select,
  Spin,
  Typography,
  theme,
} from 'antd';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';

import { MESSAGING_LIMITS } from '@hm/shared';
import { PageHeader } from '@hm/ui';

import { useMeStore } from '../auth/session';
import { departmentLabel } from '../lib/departments';
import { useApiError } from '../auth/useApiError';
import { useCan } from '../auth/useCan';
import { msgApi, msgKeys, useMessagingLive } from './api';
import type { Conversation, Person } from './api';
import { ConversationAvatar, Thread } from './Thread';

function useWhen() {
  const { i18n } = useTranslation();
  return (iso: string | null): string => {
    if (!iso) return '';
    const d = new Date(iso);
    const sameDay = d.toDateString() === new Date().toDateString();
    return new Intl.DateTimeFormat(
      i18n.language,
      sameDay ? { hour: '2-digit', minute: '2-digit' } : { day: '2-digit', month: 'short' },
    ).format(d);
  };
}

function Preview({ c, meId }: { c: Conversation; meId: string }) {
  const { t } = useTranslation('messages');
  const l = c.lastMessage;
  if (!l) return null;
  if (l.deleted) return <em>{t('deletedMessage')}</em>;
  const who = l.senderId === meId ? t('you') : l.senderName.split(' ')[0];
  return (
    <>
      {c.type === 'DIRECT' && l.senderId !== meId ? '' : `${who} : `}
      {l.body ? l.body : null}
      {l.hasAttachments ? (
        <span>
          {l.body ? ' ' : null}
          <PaperClipOutlined aria-hidden /> {l.body ? '' : t('attachment')}
        </span>
      ) : null}
    </>
  );
}

function ConversationRow({
  c,
  active,
  meId,
  onSelect,
}: {
  c: Conversation;
  active: boolean;
  meId: string;
  onSelect: () => void;
}) {
  const { token } = theme.useToken();
  const when = useWhen();
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-current={active ? 'true' : undefined}
        style={{
          display: 'flex',
          gap: 12,
          width: '100%',
          textAlign: 'start',
          alignItems: 'center',
          padding: '12px 16px',
          border: 0,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
          background: active
            ? `color-mix(in srgb, ${token.colorPrimary} 12%, transparent)`
            : 'transparent',
          color: token.colorText,
          cursor: 'pointer',
          font: 'inherit',
        }}
      >
        <ConversationAvatar type={c.type} />
        <span style={{ flex: 1, minWidth: 0 }}>
          <Flex justify="space-between" gap={8}>
            <Typography.Text strong={c.unread > 0} ellipsis style={{ flex: 1 }}>
              {c.type === 'DEPARTMENT' && c.department ? departmentLabel(c.department) : c.title}
            </Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 12, flex: 'none' }}>
              {when(c.lastMessageAt)}
            </Typography.Text>
          </Flex>
          <Flex justify="space-between" gap={8} align="center">
            <Typography.Text
              type="secondary"
              ellipsis
              style={{ flex: 1, fontSize: 13, fontWeight: c.unread > 0 ? 600 : 400 }}
            >
              <Preview c={c} meId={meId} />
            </Typography.Text>
            {c.unread > 0 ? (
              <Badge count={c.unread} overflowCount={99} aria-label={String(c.unread)} />
            ) : null}
          </Flex>
        </span>
      </button>
    </li>
  );
}

function NewConversationModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (c: Conversation) => void;
}) {
  const { t } = useTranslation('messages');
  const { can } = useCan();
  const { message } = App.useApp();
  const toMessage = useApiError();
  const [mode, setMode] = useState<'DIRECT' | 'GROUP'>('DIRECT');
  const [q, setQ] = useState('');
  const [title, setTitle] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const people = useQuery({
    queryKey: [...msgKeys.people, q],
    queryFn: () => msgApi.people(q),
    enabled: open,
  });
  const options = (people.data?.items ?? []).map((p: Person) => ({
    value: p.id,
    label: p.name,
    desc: [p.position, p.department ? departmentLabel(p.department) : null].filter(Boolean).join(' · '),
  }));
  const done = (c: Conversation) => {
    setTitle('');
    setMembers([]);
    setQ('');
    onCreated(c);
  };
  const fail = (e: unknown) => void message.error(toMessage(e));
  const open1 = useMutation({ mutationFn: msgApi.open, onSuccess: done, onError: fail });
  const group = useMutation({
    mutationFn: () => msgApi.createGroup(title.trim(), members),
    onSuccess: done,
    onError: fail,
  });
  const renderOption = (o: { label?: unknown; data?: { desc?: string } }) => (
    <span>
      {o.label as string}
      {o.data?.desc ? (
        <Typography.Text type="secondary" style={{ marginInlineStart: 8, fontSize: 12 }}>
          {o.data.desc}
        </Typography.Text>
      ) : null}
    </span>
  );
  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={t('new.title')}
      destroyOnHidden
      footer={
        mode === 'GROUP' ? (
          <Button
            type="primary"
            disabled={!title.trim() || !members.length}
            loading={group.isPending}
            onClick={() => group.mutate()}
          >
            {t('new.create')}
          </Button>
        ) : null
      }
    >
      {can('messaging.manage') ? (
        <Segmented
          block
          value={mode}
          onChange={(v) => setMode(v as 'DIRECT' | 'GROUP')}
          options={[
            { value: 'DIRECT', label: t('new.direct') },
            { value: 'GROUP', label: t('new.group') },
          ]}
          style={{ marginBottom: 16 }}
        />
      ) : null}
      {mode === 'GROUP' ? (
        <Flex vertical gap={12}>
          <Input
            value={title}
            maxLength={MESSAGING_LIMITS.titleMax}
            placeholder={t('new.groupTitle')}
            aria-label={t('new.groupTitle')}
            onChange={(e) => setTitle(e.target.value)}
          />
          <Select
            mode="multiple"
            showSearch
            filterOption={false}
            onSearch={setQ}
            value={members}
            onChange={setMembers}
            options={options}
            optionRender={renderOption}
            loading={people.isLoading}
            placeholder={t('new.people')}
            aria-label={t('new.people')}
            notFoundContent={t('new.noPeople')}
          />
        </Flex>
      ) : (
        <Select
          showSearch
          filterOption={false}
          onSearch={setQ}
          value={null}
          options={options}
          optionRender={renderOption}
          loading={people.isLoading || open1.isPending}
          placeholder={t('new.searchPeople')}
          aria-label={t('new.person')}
          style={{ width: '100%' }}
          notFoundContent={t('new.noPeople')}
          onChange={(id) => id && open1.mutate(id)}
        />
      )}
    </Modal>
  );
}

/** Internal messaging: conversation list + thread (list OR thread on a phone). */
export function MessagesPage() {
  const { t } = useTranslation('messages');
  const { token } = theme.useToken();
  const screens = Grid.useBreakpoint();
  const mobile = !screens.md;
  const qc = useQueryClient();
  const meId = useMeStore((s) => s.me?.user.id) ?? '';
  const [params, setParams] = useSearchParams();
  const selectedId = params.get('c');
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [creating, setCreating] = useState(false);
  useMessagingLive();
  const frame = useRef<HTMLDivElement>(null);
  // On a phone the open thread takes the whole screen (banners scroll away).
  useEffect(() => {
    if (mobile && selectedId) frame.current?.scrollIntoView?.({ block: 'start' });
  }, [mobile, selectedId]);

  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(search.trim()), 250);
    return () => window.clearTimeout(id);
  }, [search]);

  const list = useQuery({
    queryKey: [...msgKeys.conversations, debounced],
    queryFn: () => msgApi.conversations(debounced || undefined),
    placeholderData: (prev) => prev,
  });
  const items = list.data?.items ?? [];
  const selected = items.find((c) => c.id === selectedId) ?? null;
  const select = (id: string | null) => setParams(id ? { c: id } : {}, { replace: false });

  // Opening a conversation (or receiving a message in it) marks it read.
  const read = useMutation({
    mutationFn: msgApi.read,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: msgKeys.conversations });
      void qc.invalidateQueries({ queryKey: msgKeys.unread });
    },
  });
  const marked = useRef('');
  useEffect(() => {
    if (!selected || selected.unread === 0) return;
    const stamp = `${selected.id}:${selected.unread}:${selected.lastMessage?.id ?? ''}`;
    if (marked.current === stamp) return;
    marked.current = stamp;
    read.mutate(selected.id);
  }, [selected, read]);

  const showList = !mobile || !selectedId;
  const showThread = !mobile || !!selectedId;

  return (
    <>
      {!mobile || !selectedId ? (
        <PageHeader
          title={t('title')}
          subtitle={mobile ? undefined : t('subtitle')}
          actions={
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>
              {t('newConversation')}
            </Button>
          }
        />
      ) : null}
      <div
        ref={frame}
        data-testid="messages-frame"
        style={{
          display: 'flex',
          height: mobile ? 'calc(100dvh - 80px)' : 'calc(100dvh - 280px)',
          minHeight: 420,
          border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: token.borderRadiusLG,
          background: token.colorBgContainer,
          overflow: 'hidden',
          scrollMarginTop: 72,
        }}
      >
        {showList ? (
          <section
            aria-label={t('title')}
            style={{
              width: mobile ? '100%' : 340,
              flex: 'none',
              display: 'flex',
              flexDirection: 'column',
              borderInlineEnd: mobile ? 0 : `1px solid ${token.colorBorderSecondary}`,
              minHeight: 0,
            }}
          >
            <div style={{ padding: 12 }}>
              <Input
                allowClear
                prefix={<SearchOutlined />}
                value={search}
                placeholder={t('search')}
                aria-label={t('search')}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
              {list.isLoading ? (
                <Flex justify="center" style={{ padding: 24 }}>
                  <Spin />
                </Flex>
              ) : items.length === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  style={{ padding: 24 }}
                  description={
                    debounced ? (
                      t('noResults')
                    ) : (
                      <span>
                        {t('emptyList')}
                        <br />
                        <Typography.Text type="secondary">{t('emptyListHint')}</Typography.Text>
                      </span>
                    )
                  }
                />
              ) : (
                <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {items.map((c) => (
                    <ConversationRow
                      key={c.id}
                      c={c}
                      meId={meId}
                      active={c.id === selectedId}
                      onSelect={() => select(c.id)}
                    />
                  ))}
                </ul>
              )}
            </div>
          </section>
        ) : null}
        {showThread ? (
          <section style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
            {selected ? (
              <Thread conv={selected} mobile={mobile} onBack={() => select(null)} />
            ) : (
              <Flex vertical align="center" justify="center" style={{ flex: 1, padding: 24 }}>
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    <span>
                      {t('noSelection')}
                      <br />
                      <Typography.Text type="secondary">{t('noSelectionHint')}</Typography.Text>
                    </span>
                  }
                />
              </Flex>
            )}
          </section>
        ) : null}
      </div>
      <NewConversationModal
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(c) => {
          setCreating(false);
          void qc.invalidateQueries({ queryKey: msgKeys.conversations });
          select(c.id);
        }}
      />
    </>
  );
}
