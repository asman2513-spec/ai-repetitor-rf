import { DEFAULT_ASSUMPTIONS, simulate } from "../src/landing/finance.ts";

const result = simulate(DEFAULT_ASSUMPTIONS);

if (result.rows.length !== 24) {
  throw new Error(`ожидали 24 месяца, получили ${result.rows.length}`);
}

const first = result.rows[0];
if (!first) throw new Error("пустая модель");

const expectedSubs = 200 * (1 - 0.06) + 80;
if (Math.abs(first.subscribers - expectedSubs) > 1e-9) {
  throw new Error(`база месяца 1: ${first.subscribers}, ожидали ${expectedSubs}`);
}

const uni = (5 * 480_000) / 12;
if (Math.abs(first.universityRevenue - uni) > 1e-6) {
  throw new Error("лицензия вуза не разнеслась на месяц");
}

if (first.deskRevenue !== 0) {
  throw new Error("комплект парты по умолчанию должен быть выключен");
}

const margin = (1490 - 180) / 1490;
if (result.grossMargin == null || Math.abs(result.grossMargin - margin) > 1e-9) {
  throw new Error("валовая маржа подписки посчитана иначе");
}

const breakEven = (1_500_000 - uni) / (1490 - 180);
if (
  result.breakEvenSubscribers == null ||
  Math.abs(result.breakEvenSubscribers - breakEven) > 1e-6
) {
  throw new Error("точка по подписчикам не сходится");
}

const zeroChurn = simulate({ ...DEFAULT_ASSUMPTIONS, monthlyChurn: 0 });
if (zeroChurn.ltv !== null) {
  throw new Error("при нулевом оттоке LTV не считается");
}

const lossPrice = simulate({
  ...DEFAULT_ASSUMPTIONS,
  subscriptionPrice: 100,
  inferenceCost: 180,
});
if (lossPrice.breakEvenSubscribers !== null || lossPrice.cacPaybackMonths !== null) {
  throw new Error("при отрицательном вкладе окупаемость не должна появляться");
}

let cumulative = 0;
for (const row of result.rows) {
  cumulative += row.profit;
  if (Math.abs(cumulative - row.cumulative) > 1e-6) {
    throw new Error(`нарастающий итог сломался на месяце ${row.month}`);
  }
}

console.log("finance ok", {
  profit: Math.round(result.profit),
  endingSubscribers: Math.round(result.endingSubscribers),
  breakEven: Math.round(result.breakEvenSubscribers ?? -1),
});
