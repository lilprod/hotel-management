import {
  ArrowLeftOutlined,
  DeleteOutlined,
  EditOutlined,
  FileOutlined,
  MoreOutlined,
  PaperClipOutlined,
  SendOutlined,
  TeamOutlined,
  UserOutlined,
  UsergroupAddOutlined,
} from '@ant-design/icons';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  App,
  Alert,
  Avatar,
  Button,
  Dropdown,
  Empty,
  Flex,
  Input,
  Modal,
  Select,
  Spin,
  Tag,
  Typography,
  Upload,
  theme,
} from 'antd';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { MESSAGE_FILE_TYPES, MESSAGING_LIMITS, messageLinks } from '@hm/shared';

import { useMeStore } from '../auth/session';
import { useApiError } from '../auth/useApiError';
import { useCan } from '../auth/useCan';
import { useTyping } from '../reservations/realtime';
import { msgApi, msgKeys } from './api';
import type { Attachment, Conversation, Message } from './api';

const FILE_MIMES: readonly string[] = MESSAGE_FILE_TYPES;

export function ConversationAvatar({
  type,
  size = 40,
}: {
  type: Conversation['type'];
  size?: number;
}) {
  const icon =
    type === 'DEPARTMENT' ? (
      <TeamOutlined />
    ) : type === 'GROUP' ? (
      <UsergroupAddOutlined />
    ) : (
      <UserOutlined />
    );
  return (
    <Avatar size={size} icon={icon} style={{ flex: 'none' }} aria-hidden>
      {null}
    </Avatar>
  );
}

const dayKey = (iso: string) => new Date(iso).toDateString();

function useFormatters() {
  const { t, i18n } = useTranslation('messages');
  const lang = i18n.language;
  return useMemo(
    () => ({
      time: (iso: string) =>
        new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(new Date(iso)),
      day: (iso: string) => {
        const d = new Date(iso);
        const today = new Date();
        const yesterday = new Date(today.getTime() - 86_400_000);
        if (d.toDateString() === today.toDateString()) return t('today');
        if (d.toDateString() === yesterday.toDateString()) return t('yesterday');
        return new Intl.DateTimeFormat(lang, {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
        }).format(d);
      },
    }),
    [lang, t],
  );
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Plain text with safe links (http/https only) and highlighted @mentions: never raw HTML. */
function Body({ text, names }: { text: string; names: string[] }) {
  const mention = useMemo(
    () => (names.length ? new RegExp(`(@(?:${names.map(escapeRe).join('|')}))`, 'g') : null),
    [names],
  );
  const withMentions = (s: string, key: string): ReactNode =>
    mention
      ? s
          .split(mention)
          .map((part, i) =>
            i % 2 === 1 ? (
              <strong key={`${key}-${i}`}>{part}</strong>
            ) : (
              <Fragment key={`${key}-${i}`}>{part}</Fragment>
            ),
          )
      : s;
  const out: ReactNode[] = [];
  let at = 0;
  for (const l of messageLinks(text)) {
    if (l.start > at) out.push(withMentions(text.slice(at, l.start), `t${at}`));
    out.push(
      <a key={`l${l.start}`} href={l.url} target="_blank" rel="noopener noreferrer nofollow">
        {text.slice(l.start, l.end)}
      </a>,
    );
    at = l.end;
  }
  if (at < text.length) out.push(withMentions(text.slice(at), `t${at}`));
  return <span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{out}</span>;
}

const size = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} Mo` : `${Math.max(1, Math.round(n / 1000))} Ko`;

function AttachmentView({ a }: { a: Attachment }) {
  const { t } = useTranslation('messages');
  const isImage = a.mimeType.startsWith('image/');
  const [broken, setBroken] = useState(false);
  // Signed URLs last 5 minutes: refetched shortly before they expire.
  const url = useQuery({
    queryKey: ['messaging', 'attachment', a.id],
    queryFn: () => msgApi.attachmentUrl(a.id),
    enabled: isImage,
    staleTime: 4 * 60_000,
  });
  if (isImage && url.data && !broken)
    return (
      <a href={url.data.url} target="_blank" rel="noopener noreferrer">
        <img
          src={url.data.url}
          alt={a.name}
          loading="lazy"
          onError={() => setBroken(true)}
          style={{ display: 'block', maxWidth: 240, maxHeight: 180, borderRadius: 6, marginTop: 6 }}
        />
      </a>
    );
  return (
    <Button
      size="small"
      icon={isImage ? <PaperClipOutlined /> : <FileOutlined />}
      style={{ marginTop: 6, maxWidth: '100%' }}
      aria-label={`${t('openFile')} ${a.name}`}
      onClick={() => {
        void msgApi.attachmentUrl(a.id).then((r) => window.open(r.url, '_blank', 'noopener'));
      }}
    >
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.name}</span>
      <Typography.Text type="secondary" style={{ marginInlineStart: 6, fontSize: 12 }}>
        {size(a.sizeBytes)}
      </Typography.Text>
    </Button>
  );
}

function Bubble({
  m,
  mine,
  names,
  receipt,
  onEdit,
  onDelete,
  editing,
  onSaveEdit,
  onCancelEdit,
  showSender,
}: {
  m: Message;
  mine: boolean;
  names: string[];
  receipt: string | null;
  onEdit: () => void;
  onDelete: () => void;
  editing: boolean;
  onSaveEdit: (body: string) => void;
  onCancelEdit: () => void;
  showSender: boolean;
}) {
  const { t } = useTranslation('messages');
  const { token } = theme.useToken();
  const fmt = useFormatters();
  const [draft, setDraft] = useState(m.body ?? '');
  const withinWindow =
    Date.now() - new Date(m.createdAt).getTime() < MESSAGING_LIMITS.editWindowMinutes * 60_000;
  const items = [
    ...(withinWindow && m.body ? [{ key: 'edit', icon: <EditOutlined />, label: t('edit') }] : []),
    { key: 'delete', icon: <DeleteOutlined />, label: t('delete'), danger: true },
  ];
  return (
    <Flex vertical align={mine ? 'flex-end' : 'flex-start'} style={{ marginBottom: 8 }}>
      <div
        data-testid={`msg-${m.id}`}
        style={{
          maxWidth: 'min(560px, 88%)',
          padding: '8px 12px',
          borderRadius: 12,
          background: mine
            ? `color-mix(in srgb, ${token.colorPrimary} 12%, transparent)`
            : token.colorFillTertiary,
          color: token.colorText,
        }}
      >
        {showSender && !mine ? (
          <Typography.Text
            strong
            style={{ display: 'block', fontSize: 12, color: token.colorPrimary }}
          >
            {m.senderName}
          </Typography.Text>
        ) : null}
        {m.deleted ? (
          <Typography.Text type="secondary" italic>
            {t('deletedMessage')}
          </Typography.Text>
        ) : editing ? (
          <Flex vertical gap={6} style={{ minWidth: 220 }}>
            <Input.TextArea
              ref={(el) => el?.focus()}
              value={draft}
              maxLength={MESSAGING_LIMITS.bodyMax}
              autoSize={{ minRows: 1, maxRows: 6 }}
              aria-label={t('editTitle')}
              onChange={(e) => setDraft(e.target.value)}
            />
            <Flex gap={6} justify="flex-end">
              <Button size="small" onClick={onCancelEdit}>
                {t('cancel')}
              </Button>
              <Button
                size="small"
                type="primary"
                disabled={!draft.trim()}
                onClick={() => onSaveEdit(draft)}
              >
                {t('save')}
              </Button>
            </Flex>
          </Flex>
        ) : (
          <>
            {m.body ? <Body text={m.body} names={names} /> : null}
            {m.attachments.map((a) => (
              <AttachmentView key={a.id} a={a} />
            ))}
          </>
        )}
        <Flex gap={6} justify="flex-end" align="center" style={{ marginTop: 2 }}>
          {m.editedAt && !m.deleted ? (
            <Typography.Text type="secondary" style={{ fontSize: 11 }}>
              {t('edited')}
            </Typography.Text>
          ) : null}
          <Typography.Text type="secondary" style={{ fontSize: 11 }}>
            {fmt.time(m.createdAt)}
          </Typography.Text>
          {mine && !m.deleted && !editing ? (
            <Dropdown
              trigger={['click']}
              menu={{
                items,
                onClick: ({ key }) =>
                  key === 'edit' ? (setDraft(m.body ?? ''), onEdit()) : onDelete(),
              }}
            >
              <Button
                type="text"
                size="small"
                icon={<MoreOutlined />}
                aria-label={`${t('edit')} / ${t('delete')}`}
                style={{ height: 20, width: 20, minWidth: 20 }}
              />
            </Dropdown>
          ) : null}
        </Flex>
      </div>
      {receipt ? (
        <Typography.Text type="secondary" style={{ fontSize: 11, marginTop: 2 }}>
          {receipt}
        </Typography.Text>
      ) : null}
    </Flex>
  );
}

function MembersModal({
  conv,
  open,
  onClose,
}: {
  conv: Conversation;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation('messages');
  const { can } = useCan();
  const { message } = App.useApp();
  const toMessage = useApiError();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const people = useQuery({
    queryKey: [...msgKeys.people, q],
    queryFn: () => msgApi.people(q),
    enabled: open && conv.type === 'GROUP',
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: msgKeys.conversations });
  const add = useMutation({
    mutationFn: (userId: string) => msgApi.addMembers(conv.id, [userId]),
    onSuccess: refresh,
    onError: (e) => void message.error(toMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (userId: string) => msgApi.removeMember(conv.id, userId),
    onSuccess: refresh,
    onError: (e) => void message.error(toMessage(e)),
  });
  const manage = conv.type === 'GROUP' && can('messaging.manage');
  const present = new Set(conv.members.map((m) => m.userId));
  return (
    <Modal open={open} onCancel={onClose} footer={null} title={t('members')} destroyOnHidden>
      {conv.type === 'DEPARTMENT' ? (
        <Alert type="info" showIcon message={t('autoMembers')} style={{ marginBottom: 12 }} />
      ) : null}
      {manage ? (
        <Select
          showSearch
          filterOption={false}
          onSearch={setQ}
          value={null}
          placeholder={t('addMembers')}
          style={{ width: '100%', marginBottom: 12 }}
          loading={people.isLoading}
          options={(people.data?.items ?? [])
            .filter((p) => !present.has(p.id))
            .map((p) => ({ value: p.id, label: p.name }))}
          onChange={(id) => id && add.mutate(id)}
          aria-label={t('addMembers')}
        />
      ) : null}
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {conv.members.map((m) => (
          <li
            key={m.userId}
            style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0' }}
          >
            <Avatar size={28} icon={<UserOutlined />} />
            <span style={{ flex: 1 }}>{m.name}</span>
            {!m.active ? <Tag>{t('inactive')}</Tag> : null}
            {manage ? (
              <Button size="small" danger type="text" onClick={() => remove.mutate(m.userId)}>
                {t('removeMember')}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </Modal>
  );
}

export function Thread({
  conv,
  onBack,
  mobile,
}: {
  conv: Conversation;
  onBack: () => void;
  mobile: boolean;
}) {
  const { t } = useTranslation('messages');
  const { token } = theme.useToken();
  const { can } = useCan();
  const { message } = App.useApp();
  const toMessage = useApiError();
  const qc = useQueryClient();
  const fmt = useFormatters();
  const meId = useMeStore((s) => s.me?.user.id) ?? '';
  const [text, setText] = useState('');
  const [files, setFiles] = useState<Attachment[]>([]);
  const [mentions, setMentions] = useState<{ id: string; name: string }[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [typers, setTypers] = useState<Record<string, number>>({});
  const [membersOpen, setMembersOpen] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const canSend = can('messaging.send');

  const q = useInfiniteQuery({
    queryKey: msgKeys.messages(conv.id),
    queryFn: ({ pageParam }) => msgApi.messages(conv.id, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const messages = useMemo(
    () => [...(q.data?.pages ?? [])].reverse().flatMap((p) => p.items),
    [q.data],
  );
  const reads = q.data?.pages[0]?.reads ?? [];
  const names = useMemo(() => conv.members.map((m) => m.name), [conv.members]);
  const lastId = messages[messages.length - 1]?.id;

  // Stay at the bottom when a new message arrives or another conversation opens.
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lastId, conv.id]);

  const notifyTyping = useTyping(conv.id, (userId) => {
    if (userId === meId) return;
    setTypers((s) => ({ ...s, [userId]: Date.now() + 4_000 }));
  });
  useEffect(() => {
    if (!Object.keys(typers).length) return;
    const id = window.setTimeout(() => {
      const now = Date.now();
      setTypers((s) => Object.fromEntries(Object.entries(s).filter(([, until]) => until > now)));
    }, 1_000);
    return () => window.clearTimeout(id);
  }, [typers]);
  const typing = Object.keys(typers).map(
    (id) => conv.members.find((m) => m.userId === id)?.name ?? '',
  );

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: msgKeys.messages(conv.id) });
    void qc.invalidateQueries({ queryKey: msgKeys.conversations });
  };
  const fail = (e: unknown) => void message.error(toMessage(e));
  const send = useMutation({
    mutationFn: () =>
      msgApi.send(conv.id, {
        body: text.trim(),
        fileIds: files.map((f) => f.id),
        mentionIds: mentions.filter((m) => text.includes(`@${m.name}`)).map((m) => m.id),
      }),
    onSuccess: () => {
      setText('');
      setFiles([]);
      setMentions([]);
      refresh();
    },
    onError: fail,
  });
  const upload = useMutation({
    mutationFn: (f: File) => msgApi.upload(conv.id, f),
    onSuccess: (a) => setFiles((s) => [...s, a]),
    onError: fail,
  });
  const edit = useMutation({
    mutationFn: (v: { id: string; body: string }) => msgApi.edit(v.id, v.body),
    onSuccess: () => {
      setEditing(null);
      refresh();
    },
    onError: fail,
  });
  const del = useMutation({
    mutationFn: (id: string) => msgApi.remove(id),
    onSuccess: refresh,
    onError: fail,
  });

  const lastMine = [...messages].reverse().find((m) => m.senderId === meId && !m.deleted);
  const receiptFor = (m: Message): string | null => {
    if (m.id !== lastMine?.id) return null;
    const others = reads.filter((r) => r.userId !== meId);
    const readers = others.filter((r) => r.lastReadAt && r.lastReadAt >= m.createdAt);
    if (!readers.length) return null;
    return conv.type === 'DIRECT' ? t('read') : t('readBy', { count: readers.length });
  };

  const beforeUpload = (f: File) => {
    if (files.length >= MESSAGING_LIMITS.attachmentsPerMessage)
      void message.warning(t('composer.limit'));
    else if (!FILE_MIMES.includes(f.type)) void message.warning(t('composer.badType'));
    else if (f.size > MESSAGING_LIMITS.fileMaxBytes) void message.warning(t('composer.tooBig'));
    else upload.mutate(f);
    return false;
  };

  const submit = () => {
    if (!canSend || send.isPending || (!text.trim() && !files.length)) return;
    send.mutate();
  };
  const mentionable = conv.members.filter((m) => m.userId !== meId && m.active);

  let prevDay = '';
  return (
    <Flex vertical style={{ height: '100%', minHeight: 0 }}>
      <Flex
        align="center"
        gap={12}
        style={{ padding: '10px 16px', borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        {mobile ? (
          <Button
            type="text"
            icon={<ArrowLeftOutlined />}
            onClick={onBack}
            aria-label={t('back')}
          />
        ) : null}
        <ConversationAvatar type={conv.type} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <Typography.Title level={2} style={{ fontSize: 16, margin: 0 }} ellipsis>
            {conv.title}
          </Typography.Title>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {t(`types.${conv.type}`)}
            {conv.type !== 'DIRECT'
              ? ` · ${t('membersCount', { count: conv.members.length })}`
              : ''}
          </Typography.Text>
        </div>
        {conv.type !== 'DIRECT' ? (
          <Button
            icon={<TeamOutlined />}
            onClick={() => setMembersOpen(true)}
            aria-label={t('members')}
          >
            {mobile ? null : t('members')}
          </Button>
        ) : null}
      </Flex>

      <div
        ref={scroller}
        role="log"
        aria-live="polite"
        aria-label={conv.title}
        style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 16 }}
      >
        {q.hasNextPage ? (
          <Flex justify="center" style={{ marginBottom: 12 }}>
            <Button
              size="small"
              loading={q.isFetchingNextPage}
              onClick={() => void q.fetchNextPage()}
            >
              {t('loadOlder')}
            </Button>
          </Flex>
        ) : null}
        {q.isLoading ? (
          <Flex justify="center">
            <Spin />
          </Flex>
        ) : messages.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('emptyThread')} />
        ) : (
          messages.map((m, i) => {
            const d = dayKey(m.createdAt);
            const sep = d !== prevDay;
            prevDay = d;
            const prev = messages[i - 1];
            return (
              <Fragment key={m.id}>
                {sep ? (
                  <Flex justify="center" style={{ margin: '8px 0 12px' }}>
                    <Tag bordered={false}>{fmt.day(m.createdAt)}</Tag>
                  </Flex>
                ) : null}
                <Bubble
                  m={m}
                  mine={m.senderId === meId}
                  names={names}
                  showSender={conv.type !== 'DIRECT' && (sep || prev?.senderId !== m.senderId)}
                  receipt={receiptFor(m)}
                  editing={editing === m.id}
                  onEdit={() => setEditing(m.id)}
                  onCancelEdit={() => setEditing(null)}
                  onSaveEdit={(body) => edit.mutate({ id: m.id, body })}
                  onDelete={() =>
                    Modal.confirm({
                      title: t('delete'),
                      content: t('confirmDelete'),
                      okText: t('delete'),
                      okButtonProps: { danger: true },
                      cancelText: t('cancel'),
                      onOk: () => del.mutateAsync(m.id).catch(() => undefined),
                    })
                  }
                />
              </Fragment>
            );
          })
        )}
      </div>

      <div style={{ minHeight: 20, padding: '0 16px' }} aria-live="polite">
        {typing.length ? (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {typing.length === 1 ? t('typing', { names: typing[0] }) : t('typingMany')}
          </Typography.Text>
        ) : null}
      </div>

      {canSend ? (
        <div style={{ padding: '4px 16px 12px' }}>
          {files.length ? (
            <Flex gap={6} wrap style={{ marginBottom: 6 }}>
              {files.map((f) => (
                <Tag
                  key={f.id}
                  closable
                  icon={<PaperClipOutlined />}
                  onClose={() => setFiles((s) => s.filter((x) => x.id !== f.id))}
                >
                  {f.name}
                </Tag>
              ))}
            </Flex>
          ) : null}
          <Flex gap={8} align="flex-end">
            <Upload
              showUploadList={false}
              beforeUpload={beforeUpload}
              accept={FILE_MIMES.join(',')}
              disabled={upload.isPending}
            >
              <Button
                icon={<PaperClipOutlined />}
                loading={upload.isPending}
                aria-label={t('composer.attach')}
                title={t('composer.attach')}
              />
            </Upload>
            {conv.type !== 'DIRECT' && mentionable.length ? (
              <Dropdown
                trigger={['click']}
                menu={{
                  items: mentionable.map((m) => ({ key: m.userId, label: m.name })),
                  onClick: ({ key }) => {
                    const m = mentionable.find((x) => x.userId === key);
                    if (!m) return;
                    setMentions((s) => [...s, { id: m.userId, name: m.name }]);
                    setText((s) => `${s}${s && !s.endsWith(' ') ? ' ' : ''}@${m.name} `);
                  },
                }}
              >
                <Button aria-label={t('composer.mention')} title={t('composer.mention')}>
                  @
                </Button>
              </Dropdown>
            ) : null}
            <Input.TextArea
              value={text}
              maxLength={MESSAGING_LIMITS.bodyMax}
              placeholder={t('composer.placeholder')}
              aria-label={t('composer.placeholder')}
              autoSize={{ minRows: 1, maxRows: 5 }}
              onChange={(e) => {
                setText(e.target.value);
                notifyTyping();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
              style={{ flex: 1 }}
            />
            <Button
              type="primary"
              icon={<SendOutlined />}
              loading={send.isPending}
              disabled={!text.trim() && !files.length}
              onClick={submit}
              aria-label={t('composer.send')}
            >
              {mobile ? null : t('composer.send')}
            </Button>
          </Flex>
        </div>
      ) : (
        <Alert type="info" banner message={t('composer.noSend')} />
      )}
      {conv.type !== 'DIRECT' ? (
        <MembersModal conv={conv} open={membersOpen} onClose={() => setMembersOpen(false)} />
      ) : null}
    </Flex>
  );
}
