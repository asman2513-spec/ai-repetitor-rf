/** Модель экономики прототипа. Все входные числа — допущения, не рыночная статистика. */

export interface Assumptions {
  startSubscribers: number;
  newSubscribersPerMonth: number;
  monthlyChurn: number;
  subscriptionPrice: number;
  inferenceCost: number;
  cac: number;
  universityLicenses: number;
  universityLicenseYearPrice: number;
  desksPerYear: number;
  deskPrice: number;
  deskCost: number;
  monthlyOpex: number;
  horizonMonths: number;
}

export interface MonthRow {
  month: number;
  subscribers: number;
  newSubscribers: number;
  subscriptionRevenue: number;
  universityRevenue: number;
  deskRevenue: number;
  inference: number;
  cacSpend: number;
  deskCogs: number;
  opex: number;
  totalRevenue: number;
  totalCost: number;
  profit: number;
  cumulative: number;
}

export interface FinanceResult {
  rows: MonthRow[];
  revenue: number;
  cost: number;
  profit: number;
  endingSubscribers: number;
  endingMrr: number;
  contributionPerSub: number;
  grossMargin: number | null;
  ltv: number | null;
  ltvToCac: number | null;
  cacPaybackMonths: number | null;
  breakEvenSubscribers: number | null;
  firstPositiveMonth: number | null;
  universityMonthly: number;
}

export const DEFAULT_ASSUMPTIONS: Assumptions = {
  startSubscribers: 200,
  newSubscribersPerMonth: 80,
  monthlyChurn: 0.06,
  subscriptionPrice: 1490,
  inferenceCost: 180,
  cac: 1200,
  universityLicenses: 5,
  universityLicenseYearPrice: 480_000,
  desksPerYear: 0,
  deskPrice: 89_000,
  deskCost: 54_000,
  monthlyOpex: 1_500_000,
  horizonMonths: 24,
};

function num(value: number, fallback = 0): number {
  if (!Number.isFinite(value)) return fallback;
  return value;
}

export function sanitizeAssumptions(input: Assumptions): Assumptions {
  const churn = Math.min(0.95, Math.max(0, num(input.monthlyChurn)));
  const horizon = Math.min(60, Math.max(1, Math.round(num(input.horizonMonths, 12))));
  return {
    startSubscribers: Math.max(0, num(input.startSubscribers)),
    newSubscribersPerMonth: Math.max(0, num(input.newSubscribersPerMonth)),
    monthlyChurn: churn,
    subscriptionPrice: Math.max(0, num(input.subscriptionPrice)),
    inferenceCost: Math.max(0, num(input.inferenceCost)),
    cac: Math.max(0, num(input.cac)),
    universityLicenses: Math.max(0, num(input.universityLicenses)),
    universityLicenseYearPrice: Math.max(0, num(input.universityLicenseYearPrice)),
    desksPerYear: Math.max(0, num(input.desksPerYear)),
    deskPrice: Math.max(0, num(input.deskPrice)),
    deskCost: Math.max(0, num(input.deskCost)),
    monthlyOpex: Math.max(0, num(input.monthlyOpex)),
    horizonMonths: horizon,
  };
}

export function simulate(raw: Assumptions): FinanceResult {
  const a = sanitizeAssumptions(raw);
  const rows: MonthRow[] = [];
  let subscribers = a.startSubscribers;
  let cumulative = 0;
  const universityMonthly = (a.universityLicenses * a.universityLicenseYearPrice) / 12;
  const desksPerMonth = a.desksPerYear / 12;
  const contribution = a.subscriptionPrice - a.inferenceCost;

  for (let month = 1; month <= a.horizonMonths; month += 1) {
    const retained = subscribers * (1 - a.monthlyChurn);
    const added = a.newSubscribersPerMonth;
    subscribers = retained + added;
    const subscriptionRevenue = subscribers * a.subscriptionPrice;
    const deskRevenue = desksPerMonth * a.deskPrice;
    const inference = subscribers * a.inferenceCost;
    const cacSpend = added * a.cac;
    const deskCogs = desksPerMonth * a.deskCost;
    const totalRevenue = subscriptionRevenue + universityMonthly + deskRevenue;
    const totalCost = inference + cacSpend + deskCogs + a.monthlyOpex;
    const profit = totalRevenue - totalCost;
    cumulative += profit;
    rows.push({
      month,
      subscribers,
      newSubscribers: added,
      subscriptionRevenue,
      universityRevenue: universityMonthly,
      deskRevenue,
      inference,
      cacSpend,
      deskCogs,
      opex: a.monthlyOpex,
      totalRevenue,
      totalCost,
      profit,
      cumulative,
    });
  }

  const revenue = rows.reduce((sum, row) => sum + row.totalRevenue, 0);
  const cost = rows.reduce((sum, row) => sum + row.totalCost, 0);
  const last = rows[rows.length - 1];
  const fixedAfterLicenses = a.monthlyOpex - universityMonthly;
  let breakEvenSubscribers: number | null = null;
  if (contribution > 0) {
    breakEvenSubscribers = Math.max(0, fixedAfterLicenses / contribution);
  }

  const firstPositive = rows.find((row) => row.cumulative >= 0);

  return {
    rows,
    revenue,
    cost,
    profit: revenue - cost,
    endingSubscribers: last?.subscribers ?? a.startSubscribers,
    endingMrr: (last?.subscribers ?? 0) * a.subscriptionPrice,
    contributionPerSub: contribution,
    grossMargin: a.subscriptionPrice > 0 ? contribution / a.subscriptionPrice : null,
    ltv: a.monthlyChurn > 0 && contribution > 0 ? contribution / a.monthlyChurn : null,
    ltvToCac:
      a.monthlyChurn > 0 && contribution > 0 && a.cac > 0
        ? contribution / a.monthlyChurn / a.cac
        : null,
    cacPaybackMonths: contribution > 0 && a.cac > 0 ? a.cac / contribution : null,
    breakEvenSubscribers,
    firstPositiveMonth: firstPositive?.month ?? null,
    universityMonthly,
  };
}

export const rub = new Intl.NumberFormat("ru-RU", {
  style: "currency",
  currency: "RUB",
  maximumFractionDigits: 0,
});

export const numFmt = new Intl.NumberFormat("ru-RU", {
  maximumFractionDigits: 0,
});

export const pctFmt = new Intl.NumberFormat("ru-RU", {
  style: "percent",
  maximumFractionDigits: 1,
});
