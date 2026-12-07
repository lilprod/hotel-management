/**
 * Rates: rate plans (created from their code when unknown), seasons (periods) and the price per
 * night of a room type. Amounts are whole XOF; a decimal is refused by the normaliser. Plans and
 * periods created for a row are visible to the next rows (same file) in simulation and for real.
 */
import type { MEAL_PLANS } from '../../rates/schemas.js';
import { createRateBody, createRatePlanBody, createSeasonBody, updateRateBody } from '../../rates/schemas.js';
import { createRate, createRatePlan, createSeason, updateRate } from '../../rates/service.js';
import { AppError } from '../../../lib/errors.js';
import { formatDay } from '../../property/common.js';
import { fold } from '../normalize.js';
import { readValues, recordRef } from '../read.js';
import { issue, issuesOfZod, newPlan, type Handler } from '../types.js';

type Meal = (typeof MEAL_PLANS)[number];

const MEALS: Record<string, Meal> = {
  ro: 'RO',
  'sans repas': 'RO',
  'chambre seule': 'RO',
  'room only': 'RO',
  bb: 'BB',
  'petit dejeuner': 'BB',
  'petit dej': 'BB',
  breakfast: 'BB',
  hb: 'HB',
  'demi pension': 'HB',
  'half board': 'HB',
  fb: 'FB',
  'pension complete': 'FB',
  'full board': 'FB',
};

interface PlanRow {
  id: string | null;
  code: string;
  currency: string;
}
interface SeasonRow {
  id: string | null;
  name: string;
  from: string;
  to: string;
}
interface RateRow {
  id: string;
  price: number;
  extraAdult: number;
  extraChild: number;
  minStay: number;
}
interface State {
  plans: Map<string, PlanRow>;
  types: Map<string, string>;
  seasons: Map<string, SeasonRow>;
  /** `plan|type|season` → existing rate (dowMask 127). */
  rates: Map<string, RateRow>;
}

const keyOf = (plan: string, type: string, season: string) => `${plan}|${type}|${season}`;

export const ratesHandler: Handler<State> = {
  entity: 'rates',
  async prepare(ctx, run) {
    const propertyId = run.propertyId;
    if (!propertyId) throw new AppError('BAD_REQUEST', undefined, { detail: 'A property is required' });
    const [plans, types, seasons] = await Promise.all([
      ctx.db.ratePlan.findMany({ where: { propertyId, deletedAt: null } }),
      ctx.db.roomType.findMany({ where: { propertyId, deletedAt: null } }),
      ctx.db.season.findMany({ where: { propertyId } }),
    ]);
    const rates = await ctx.db.rate.findMany({
      where: { ratePlanId: { in: plans.map((x) => x.id) }, dowMask: 127 },
    });
    const planCode = new Map(plans.map((x) => [x.id, x.code.toLowerCase()]));
    const typeCode = new Map(types.map((x) => [x.id, x.code.toLowerCase()]));
    const seasonName = new Map(seasons.map((x) => [x.id, fold(x.name)]));
    return {
      plans: new Map(plans.map((x) => [x.code.toLowerCase(), { id: x.id, code: x.code, currency: x.currency }])),
      types: new Map(types.map((x) => [x.code.toLowerCase(), x.id])),
      seasons: new Map(
        seasons.map((x) => [
          fold(x.name),
          { id: x.id, name: x.name, from: formatDay(x.fromDate), to: formatDay(x.toDate) },
        ]),
      ),
      rates: new Map(
        rates.map((r) => [
          keyOf(planCode.get(r.ratePlanId) ?? '', typeCode.get(r.roomTypeId) ?? '', r.seasonId ? (seasonName.get(r.seasonId) ?? '') : ''),
          {
            id: r.id,
            price: Number(r.price),
            extraAdult: Number(r.extraAdult),
            extraChild: Number(r.extraChild),
            minStay: r.minStay,
          },
        ]),
      ),
    };
  },

  async plan(ctx, raw, st, run) {
    const propertyId = run.propertyId!;
    const p = newPlan();
    readValues('rates', raw, p);
    const v = p.values;
    if (p.errors.length) return p;
    const planCode = String(v.planCode);
    const type = st.types.get(String(v.roomType).toLowerCase());
    if (!type) {
      p.errors.push(issue('roomType', 'ROOM_TYPE_UNKNOWN', { value: String(v.roomType) }));
      return p;
    }
    let meal: Meal | undefined;
    if (v.mealPlan !== undefined) {
      meal = MEALS[fold(String(v.mealPlan))];
      if (!meal) {
        p.errors.push(issue('mealPlan', 'MEAL_PLAN_UNKNOWN', { value: String(v.mealPlan) }));
        return p;
      }
    }
    const from = v.dateFrom as string | undefined;
    const to = v.dateTo as string | undefined;
    if ((from && !to) || (!from && to)) {
      p.errors.push(issue(from ? 'dateTo' : 'dateFrom', 'PERIOD_INCOMPLETE'));
      return p;
    }
    if (from && to && to < from) {
      p.errors.push(issue('dateTo', 'PERIOD_REVERSED'));
      return p;
    }
    let seasonKey = '';
    let seasonName = '';
    if (from && to) {
      seasonName = v.season ? String(v.season) : `${from} → ${to}`;
      seasonKey = fold(seasonName);
    } else if (v.season) {
      seasonKey = fold(String(v.season));
      if (!st.seasons.has(seasonKey)) {
        p.errors.push(issue('season', 'SEASON_UNKNOWN', { value: String(v.season) }));
        return p;
      }
    }
    const season = seasonKey ? (st.seasons.get(seasonKey) ?? null) : null;
    if (season && from && to && (season.from !== from || season.to !== to)) {
      p.errors.push(issue('season', 'SEASON_DATES_DIFFER', { value: season.name, from: season.from, to: season.to }));
      return p;
    }
    const plan = st.plans.get(planCode.toLowerCase()) ?? null;
    const rateKey = keyOf(planCode.toLowerCase(), String(v.roomType).toLowerCase(), seasonKey);
    p.key = rateKey;
    const existing = st.rates.get(rateKey) ?? null;

    const planInput = plan
      ? null
      : createRatePlanBody.safeParse({
          propertyId,
          code: planCode,
          name: v.planName ? String(v.planName) : planCode,
          ...(meal ? { mealPlan: meal } : {}),
        });
    if (planInput && !planInput.success) {
      p.errors.push(...issuesOfZod(planInput.error, { code: 'planCode', name: 'planName' }));
      return p;
    }
    const seasonInput =
      !season && from && to
        ? createSeasonBody.safeParse({ propertyId, name: seasonName, fromDate: from, toDate: to })
        : null;
    if (seasonInput && !seasonInput.success) {
      p.errors.push(...issuesOfZod(seasonInput.error));
      return p;
    }
    const money = {
      price: v.price,
      extraAdult: v.extraAdult,
      extraChild: v.extraChild,
      minStay: v.minStay,
    };
    const clear = Object.fromEntries(Object.entries(money).filter(([, x]) => x !== undefined));
    if (existing) {
      p.entityId = existing.id;
      if (run.options.existing === 'SKIP') {
        p.action = 'SKIP';
        p.warnings.push(issue(null, 'EXISTS_LEFT_AS_IS'));
        return p;
      }
      const patch = Object.fromEntries(
        Object.entries(clear).filter(([k, x]) => (existing as unknown as Record<string, unknown>)[k] !== x),
      );
      if (!Object.keys(patch).length) {
        p.action = 'SKIP';
        p.warnings.push(issue(null, 'UNCHANGED'));
        return p;
      }
      const parsed = updateRateBody.safeParse(patch);
      if (!parsed.success) {
        p.errors.push(...issuesOfZod(parsed.error));
        return p;
      }
      if (!Object.keys(parsed.data).length) {
        p.action = 'SKIP';
        p.warnings.push(issue(null, 'UNCHANGED'));
        return p;
      }
      p.action = 'UPDATE';
      p.data = { patch: parsed.data };
      return p;
    }
    const rate = createRateBody.safeParse({
      ratePlanId: plan?.id ?? '00000000-0000-4000-8000-000000000000',
      roomTypeId: type,
      ...clear,
    });
    if (!rate.success) {
      p.errors.push(...issuesOfZod(rate.error));
      return p;
    }
    if (planInput?.success) {
      p.warnings.push(issue('planCode', 'PLAN_WILL_BE_CREATED', { value: planCode }));
      st.plans.set(planCode.toLowerCase(), { id: null, code: planCode, currency: 'XOF' });
    }
    if (seasonInput?.success) {
      p.warnings.push(issue('season', 'SEASON_WILL_BE_CREATED', { value: seasonName }));
      st.seasons.set(seasonKey, { id: null, name: seasonName, from: from!, to: to! });
    }
    st.rates.set(rateKey, { id: '', price: Number(v.price), extraAdult: Number(v.extraAdult ?? 0), extraChild: Number(v.extraChild ?? 0), minStay: Number(v.minStay ?? 1) });
    p.data = {
      planInput: planInput?.success ? planInput.data : null,
      seasonInput: seasonInput?.success ? seasonInput.data : null,
      rate: rate.data,
      planCode,
      seasonKey,
      typeId: type,
    };
    return p;
  },

  async commit(ctx, p, st, run) {
    const d = p.data as {
      patch?: Parameters<typeof updateRate>[2];
      planInput: Parameters<typeof createRatePlan>[1] | null;
      seasonInput: Parameters<typeof createSeason>[1] | null;
      rate: Parameters<typeof createRate>[1];
      planCode: string;
      seasonKey: string;
    };
    if (p.action === 'UPDATE' && p.entityId) {
      await updateRate(ctx, p.entityId, d.patch!);
      return { result: 'UPDATED', entityId: p.entityId };
    }
    const planKey = d.planCode.toLowerCase();
    let plan = st.plans.get(planKey);
    if (!plan?.id) {
      const created = await createRatePlan(ctx, d.planInput!);
      plan = { id: created.id, code: created.code, currency: created.currency };
      st.plans.set(planKey, plan);
    }
    let seasonId: string | null = null;
    if (d.seasonKey) {
      let season = st.seasons.get(d.seasonKey);
      if (!season?.id) {
        const created = await createSeason(ctx, d.seasonInput!);
        season = { id: created.id, name: created.name, from: created.fromDate, to: created.toDate };
        st.seasons.set(d.seasonKey, season);
      }
      seasonId = season.id;
    }
    const r = await createRate(ctx, { ...d.rate, ratePlanId: plan.id!, seasonId });
    st.rates.set(p.key!, { id: r.id, price: r.price, extraAdult: r.extraAdult, extraChild: r.extraChild, minStay: r.minStay });
    await recordRef(ctx, 'rates', p.values.externalRef as string | undefined, r.id, run.jobId);
    return { result: 'CREATED', entityId: r.id };
  },
};
