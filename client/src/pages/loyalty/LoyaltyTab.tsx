import { CrownOutlined, PlusOutlined, RollbackOutlined } from '@ant-design/icons';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Col,
  Flex,
  Form,
  Input,
  InputNumber,
  List,
  Modal,
  Progress,
  Row,
  Skeleton,
  Statistic,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { EmptyState } from '@hm/ui';

import { useApiError } from '../../auth/useApiError';
import { useCan } from '../../auth/useCan';
import { post } from '../../reservations/api';
import { money } from '../billing/model';
import { loyaltyKeys, useGuestLoyalty, useTransactions } from './api';
import type { Account, LoyaltyTx } from './api';

const { Text } = Typography;

const TYPE_COLORS: Record<string, string> = {
  EARN: 'green',
  REDEEM: 'blue',
  EXPIRE: 'default',
  ADJUST: 'gold',
  REVERSAL: 'volcano',
};

export const fmtDate = (iso: string, lang: string) =>
  new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(new Date(iso));

/** Manual adjustment (loyalty.adjust): signed points and a mandatory reason, one Idempotency-Key per attempt. */
function AdjustModal({ account, onClose }: { account: Account; onClose: () => void }) {
  const { t } = useTranslation('loyalty');
  const { message } = AntApp.useApp();
  const toMessage = useApiError();
  const qc = useQueryClient();
  const [points, setPoints] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const key = useRef(crypto.randomUUID());
  const save = useMutation({
    mutationFn: () =>
      post(
        `/loyalty/accounts/${account.id}/adjustments`,
        { points, reason: reason.trim() },
        { 'Idempotency-Key': key.current },
      ),
    onSuccess: () => {
      void message.success(t('adjust.done'));
      void qc.invalidateQueries({ queryKey: loyaltyKeys.all });
      onClose();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const valid = !!points && reason.trim().length >= 3 && account.balance + points >= 0;
  return (
    <Modal
      open
      title={t('adjust.title')}
      onCancel={onClose}
      okText={t('adjust.submit')}
      cancelText={t('common.cancel')}
      okButtonProps={{ disabled: !valid, loading: save.isPending }}
      onOk={() => save.mutate()}
      destroyOnHidden
    >
      <Form layout="vertical">
        <Form.Item
          label={t('adjust.points')}
          help={t('adjust.pointsHint', { balance: account.balance })}
        >
          <InputNumber
            aria-label={t('adjust.points')}
            style={{ width: '100%' }}
            precision={0}
            value={points}
            onChange={(v) => {
              setPoints(v);
              key.current = crypto.randomUUID();
            }}
          />
        </Form.Item>
        <Form.Item label={t('adjust.reason')} required>
          <Input.TextArea
            aria-label={t('adjust.reason')}
            rows={3}
            maxLength={200}
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              key.current = crypto.randomUUID();
            }}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function ReverseModal({ tx, onClose }: { tx: LoyaltyTx; onClose: () => void }) {
  const { t } = useTranslation('loyalty');
  const { message } = AntApp.useApp();
  const toMessage = useApiError();
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const save = useMutation({
    mutationFn: () => post(`/loyalty/transactions/${tx.id}/reverse`, { reason: reason.trim() }),
    onSuccess: () => {
      void message.success(t('reverse.done'));
      void qc.invalidateQueries({ queryKey: loyaltyKeys.all });
      onClose();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  return (
    <Modal
      open
      title={t('reverse.title', { points: tx.points })}
      onCancel={onClose}
      okText={t('reverse.submit')}
      cancelText={t('common.cancel')}
      okButtonProps={{ danger: true, disabled: reason.trim().length < 3, loading: save.isPending }}
      onOk={() => save.mutate()}
      destroyOnHidden
    >
      <Text type="secondary">{t('reverse.hint')}</Text>
      <Input.TextArea
        aria-label={t('adjust.reason')}
        placeholder={t('adjust.reason')}
        rows={3}
        maxLength={200}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        style={{ marginTop: 12 }}
      />
    </Modal>
  );
}

/** A line can be reversed by hand unless it is a reversal, already reversed, or a points payment. */
const reversible = (tx: LoyaltyTx) =>
  tx.type !== 'REVERSAL' &&
  !tx.reversedById &&
  !(tx.type === 'REDEEM' && tx.sourceType === 'folio_payment');

function History({ account }: { account: Account }) {
  const { t, i18n } = useTranslation('loyalty');
  const { can } = useCan();
  const toMessage = useApiError();
  const txs = useTransactions(account.id);
  const [reversing, setReversing] = useState<LoyaltyTx | null>(null);
  if (txs.isError) return <Alert type="error" showIcon message={toMessage(txs.error)} />;
  return (
    <>
      <Table<LoyaltyTx>
        size="small"
        rowKey="id"
        loading={txs.isLoading}
        dataSource={txs.data?.items ?? []}
        pagination={false}
        scroll={{ x: 560 }}
        locale={{ emptyText: t('history.empty') }}
        columns={[
          {
            title: t('history.date'),
            dataIndex: 'createdAt',
            render: (v: string) => fmtDate(v, i18n.language),
          },
          {
            title: t('history.type'),
            dataIndex: 'type',
            render: (v: string, r) => (
              <Flex gap={4} wrap>
                <Tag color={TYPE_COLORS[v]}>{t(`types.${v}`)}</Tag>
                {r.reversedById ? <Tag>{t('history.reversed')}</Tag> : null}
              </Flex>
            ),
          },
          {
            title: t('history.points'),
            dataIndex: 'points',
            align: 'right',
            render: (v: number) => (
              <Text type={v < 0 ? 'danger' : 'success'} strong>
                {v > 0 ? `+${v}` : v}
              </Text>
            ),
          },
          { title: t('history.note'), dataIndex: 'note', render: (v: string | null) => v ?? '—' },
          {
            title: t('history.expires'),
            dataIndex: 'expiresAt',
            render: (v: string | null) => (v ? fmtDate(v, i18n.language) : '—'),
          },
          ...(can('loyalty.adjust')
            ? [
                {
                  title: '',
                  key: 'actions',
                  render: (_: unknown, r: LoyaltyTx) =>
                    reversible(r) ? (
                      <Button
                        size="small"
                        icon={<RollbackOutlined />}
                        aria-label={t('reverse.submit')}
                        onClick={() => setReversing(r)}
                      />
                    ) : null,
                },
              ]
            : []),
        ]}
      />
      {reversing ? <ReverseModal tx={reversing} onClose={() => setReversing(null)} /> : null}
    </>
  );
}

/** Loyalty tab of the guest file (OP-31): balance and value, tier, next tier, expiries, history. */
export function LoyaltyTab({ guestId, locked }: { guestId: string; locked: boolean }) {
  const { t, i18n } = useTranslation('loyalty');
  const { message } = AntApp.useApp();
  const { can } = useCan();
  const toMessage = useApiError();
  const qc = useQueryClient();
  const q = useGuestLoyalty(guestId);
  const [adjusting, setAdjusting] = useState(false);
  const enroll = useMutation({
    mutationFn: () => post(`/loyalty/guests/${guestId}/enroll`),
    onSuccess: () => {
      void message.success(t('enroll.done'));
      void qc.invalidateQueries({ queryKey: loyaltyKeys.guest(guestId) });
    },
    onError: (e) => void message.error(toMessage(e)),
  });

  if (q.isLoading) return <Skeleton active paragraph={{ rows: 4 }} />;
  if (q.isError || !q.data)
    return (
      <Alert
        type="error"
        showIcon
        message={toMessage(q.error)}
        action={
          <Button size="small" onClick={() => void q.refetch()}>
            {t('common.retry')}
          </Button>
        }
      />
    );
  const { program, account } = q.data;
  if (!program)
    return (
      <EmptyState
        title={t('guest.noProgram')}
        description={t('guest.noProgramHint')}
        action={
          can('loyalty.manage') ? (
            <Link to="/settings?tab=loyalty">{t('guest.configure')}</Link>
          ) : undefined
        }
      />
    );
  if (!account)
    return (
      <EmptyState
        title={t('guest.notMember')}
        description={program.autoEnroll ? t('guest.autoEnrollHint') : t('guest.manualEnrollHint')}
        action={
          can('loyalty.manage') && !locked ? (
            <Button
              type="primary"
              icon={<PlusOutlined />}
              loading={enroll.isPending}
              onClick={() => enroll.mutate()}
            >
              {t('enroll.submit')}
            </Button>
          ) : undefined
        }
      />
    );

  const tier = account.tier;
  const next = account.nextTier;
  const pct = next
    ? Math.min(100, Math.round((account.qualifyingPoints / next.minPoints) * 100))
    : 100;
  return (
    <Flex vertical gap={16}>
      <Row gutter={[16, 16]}>
        <Col xs={12} md={6}>
          <Statistic title={t('guest.balance')} value={account.balance} suffix={t('guest.pts')} />
        </Col>
        <Col xs={12} md={6}>
          <Statistic
            title={t('guest.value')}
            value={money(account.balanceValue, program.currency)}
          />
        </Col>
        <Col xs={12} md={6}>
          <Statistic
            title={t('guest.lifetime')}
            value={account.lifetimePoints}
            suffix={t('guest.pts')}
          />
        </Col>
        <Col xs={12} md={6}>
          <Statistic
            title={t('guest.qualifying')}
            value={account.qualifyingPoints}
            suffix={t('guest.pts')}
          />
        </Col>
      </Row>
      <Card size="small" title={t('guest.tier')}>
        <Flex vertical gap={8}>
          <Flex gap={8} align="center" wrap>
            {tier ? (
              <Tag color="gold" icon={<CrownOutlined />} data-testid="tier">
                {tier.name}
              </Tag>
            ) : (
              <Text type="secondary">{t('guest.noTier')}</Text>
            )}
            {tier?.vip ? <Tag color="purple">VIP</Tag> : null}
            {tier && tier.discountPercent > 0 ? (
              <Text>{t('guest.discount', { percent: tier.discountPercent })}</Text>
            ) : null}
          </Flex>
          {tier?.perks.length ? (
            <List
              size="small"
              dataSource={tier.perks}
              renderItem={(p) => <List.Item>{p}</List.Item>}
            />
          ) : null}
          {next ? (
            <>
              <Progress percent={pct} size="small" aria-label={t('guest.progress')} />
              <Text type="secondary">
                {t('guest.next', { tier: next.name, missing: next.missing })}
              </Text>
            </>
          ) : null}
        </Flex>
      </Card>
      {account.expiringSoon.length ? (
        <Card size="small" title={t('guest.expiring')}>
          <List
            size="small"
            dataSource={account.expiringSoon}
            renderItem={(e) => (
              <List.Item>
                {t('guest.expiringLine', {
                  points: e.points,
                  date: fmtDate(e.expiresAt, i18n.language),
                })}
              </List.Item>
            )}
          />
        </Card>
      ) : null}
      <Card
        size="small"
        title={t('history.title')}
        extra={
          can('loyalty.adjust') && !locked ? (
            <Button size="small" onClick={() => setAdjusting(true)}>
              {t('adjust.open')}
            </Button>
          ) : null
        }
      >
        <History account={account} />
      </Card>
      {adjusting ? <AdjustModal account={account} onClose={() => setAdjusting(false)} /> : null}
    </Flex>
  );
}
