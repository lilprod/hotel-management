import { defineModule } from '../../core/module.js';
import { reportDispatchJob, reportSendJob } from './jobs.js';
import { forecastSettings } from './forecast.js';
import { analyticsRouter } from './routes.js';

export { dashboard } from './dashboard.js';
export { forecast, forecastSettings, projectDays, windowsOf } from './forecast.js';
export { buildReport } from './reports.js';
export { renderReport, toCsv, toXlsx } from './export.js';
export {
  ANALYTICS_QUEUE,
  dispatchScheduledReports,
  reportDispatchJob,
  reportSendJob,
  sendScheduledReport,
} from './jobs.js';
export { kpiOf, periodsOf, previousOf, n1Of } from './kpi.js';
export { nextRun, periodOf } from './scheduling.js';

/**
 * Dashboards and reports (L16, OP-100 to OP-104): real-time TO / ADR / RevPAR, KPI per department,
 * 30 / 60 / 90-day forecast, staff performance, CSV / Excel / PDF exports and scheduled e-mailing
 * (Premium). Closed days come from the night-audit aggregates; nothing is recomputed from the
 * postings except the open business day (estimated).
 */
export const analyticsModule = defineModule({
  key: 'analytics',
  router: { t: analyticsRouter },
  permissions: [
    'analytics.read',
    'analytics.advanced',
    'analytics.staff',
    'reports.read',
    'reports.export',
    'reports.schedule',
  ],
  features: ['analytics.advanced', 'reports.scheduled'],
  settings: Object.values(forecastSettings),
  jobs: [reportSendJob, reportDispatchJob],
});
