import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError } from '@hm/ui';

import { useApiError } from '../auth/useApiError';
import { useSocketEvents } from '../reservations/realtime';

import { importsApi, type JobDetail, type Totals } from './api';

export const importKeys = {
  catalogue: (lang: string) => ['imports', 'catalogue', lang] as const,
  job: (id: string | null) => ['imports', 'job', id] as const,
  rows: (id: string | null, status: string, lang: string) => ['imports', 'rows', id, status, lang] as const,
  models: (entity: string) => ['imports', 'models', entity] as const,
  runs: (entity: string) => ['imports', 'runs', entity] as const,
};

/** Message of a failed import call: file / mapping codes first, then the generic API messages. */
export function useImportError() {
  const { t, i18n } = useTranslation('imports');
  const generic = useApiError();
  return useCallback(
    (e: unknown): string => {
      if (e instanceof ApiError) {
        for (const key of [...e.errors.map((x) => x.code), e.reason]) {
          if (key && i18n.exists(`imports:fileErrors.${key}`)) return t(`fileErrors.${key}`);
          if (key && i18n.exists(`imports:errors.${key}`)) return t(`errors.${key}`);
        }
      }
      return generic(e);
    },
    [t, i18n, generic],
  );
}

export interface LiveProgress {
  jobId: string;
  status: string;
  phase: string;
  processed: number;
  total: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  invalid: number;
}

/**
 * The job of the wizard: refetched while it runs (polling fallback) and refreshed by the
 * `imports.progress` events pushed to the importing user (Socket.io, room of the user).
 */
export function useJob(jobId: string | null, opts: { untilFinished?: boolean } = {}) {
  const qc = useQueryClient();
  const [live, setLive] = useState<LiveProgress | null>(null);
  const query = useQuery({
    queryKey: importKeys.job(jobId),
    queryFn: () => importsApi.job(jobId!),
    enabled: !!jobId,
    refetchInterval: (q) => {
      const s = q.state.data?.job.status;
      if (opts.untilFinished) return s === 'COMPLETED' || s === 'CANCELLED' || s === 'FAILED' ? false : 1500;
      return s === 'VALIDATING' || s === 'RUNNING' ? 1500 : false;
    },
  });
  useSocketEvents(['imports.progress'], (_type, payload) => {
    if (!jobId || payload['jobId'] !== jobId) return;
    const p = payload as unknown as LiveProgress;
    setLive(p);
    // Keep the cached counters in step so the page never lags behind the push.
    qc.setQueryData<JobDetail>(importKeys.job(jobId), (old) =>
      old
        ? {
            ...old,
            job: {
              ...old.job,
              totals: {
                ...(old.job.totals ?? ({} as Totals)),
                processed: p.processed,
                total: p.total,
                created: p.created,
                updated: p.updated,
                skipped: p.skipped,
                failed: p.failed,
                invalid: p.invalid,
              },
            },
          }
        : old,
    );
  });
  return { job: query.data?.job ?? null, detail: query.data ?? null, query, live };
}
