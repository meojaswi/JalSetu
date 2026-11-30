import { renderReport, reportTotals, type ReportPeriod } from '../notifications/reports.js';
import type { Admin, Screen } from './types.js';

export async function report(ctx: Admin, period: ReportPeriod): Promise<Screen> {
  const totals = await reportTotals(ctx.db, ctx.today, period);
  return { text: renderReport(ctx.language, totals, period) };
}
