import { local as localStorage } from "../app/storage.ts";
import "../fonts.css";
import "../styles.css";
import {
  DEFAULT_ASSUMPTIONS,
  numFmt,
  pctFmt,
  rub,
  simulate,
  type Assumptions,
  type FinanceResult,
} from "./finance.ts";

const STORAGE_KEY = "airf-calculator-v1";

const form = document.querySelector<HTMLFormElement>("#calc-form");
const output = document.querySelector<HTMLElement>("#calc-out");
const reset = document.querySelector<HTMLButtonElement>("#calc-reset");

function readAssumptions(): Assumptions {
  if (!form) return { ...DEFAULT_ASSUMPTIONS };
  const data = new FormData(form);
  const value = (name: string) => Number(data.get(name));
  return {
    startSubscribers: value("startSubscribers"),
    newSubscribersPerMonth: value("newSubscribersPerMonth"),
    monthlyChurn: value("monthlyChurnPercent") / 100,
    subscriptionPrice: value("subscriptionPrice"),
    inferenceCost: value("inferenceCost"),
    cac: value("cac"),
    universityLicenses: value("universityLicenses"),
    universityLicenseYearPrice: value("universityLicenseYearPrice"),
    desksPerYear: value("desksPerYear"),
    deskPrice: value("deskPrice"),
    deskCost: value("deskCost"),
    monthlyOpex: value("monthlyOpex"),
    horizonMonths: value("horizonMonths"),
  };
}

function fill(assumptions: Assumptions): void {
  if (!form) return;
  const fields: Record<string, number> = {
    startSubscribers: assumptions.startSubscribers,
    newSubscribersPerMonth: assumptions.newSubscribersPerMonth,
    monthlyChurnPercent: Math.round(assumptions.monthlyChurn * 1000) / 10,
    subscriptionPrice: assumptions.subscriptionPrice,
    inferenceCost: assumptions.inferenceCost,
    cac: assumptions.cac,
    universityLicenses: assumptions.universityLicenses,
    universityLicenseYearPrice: assumptions.universityLicenseYearPrice,
    desksPerYear: assumptions.desksPerYear,
    deskPrice: assumptions.deskPrice,
    deskCost: assumptions.deskCost,
    monthlyOpex: assumptions.monthlyOpex,
    horizonMonths: assumptions.horizonMonths,
  };
  for (const [name, number] of Object.entries(fields)) {
    const input = form.elements.namedItem(name);
    if (input instanceof HTMLInputElement) input.value = String(number);
  }
}

function moneyOrDash(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "не считается";
  return rub.format(value);
}

function render(result: FinanceResult): void {
  if (!output) return;
  const profitClass = result.profit >= 0 ? "pos" : "neg";
  const breakEven =
    result.breakEvenSubscribers == null
      ? "Вклад подписки не покрывает расходы: цена не выше инференса."
      : `Около ${numFmt.format(result.breakEvenSubscribers)} подписчиков, если лицензии уже вычтены из постоянных расходов.`;
  const payback =
    result.cacPaybackMonths == null
      ? "не считается"
      : `${result.cacPaybackMonths.toLocaleString("ru-RU", { maximumFractionDigits: 1 })} мес.`;
  const positive =
    result.firstPositiveMonth == null
      ? "За горизонт нарастающий итог не выходит в плюс."
      : `Нарастающий итог становится неотрицательным на месяце ${result.firstPositiveMonth}.`;
  const rows = result.rows
    .map(
      (row) => `<tr>
        <td>${row.month}</td>
        <td>${numFmt.format(row.subscribers)}</td>
        <td>${rub.format(row.totalRevenue)}</td>
        <td>${rub.format(row.totalCost)}</td>
        <td>${rub.format(row.profit)}</td>
        <td>${rub.format(row.cumulative)}</td>
      </tr>`,
    )
    .join("");

  output.innerHTML = `
    <p class="assume">Все итоги примерные и следуют из допущений слева</p>
    <h3>Итог за ${result.rows.length} мес.</h3>
    <div class="metrics">
      <div class="metric"><em>Выручка</em><b>${rub.format(result.revenue)}</b></div>
      <div class="metric"><em>Расходы</em><b>${rub.format(result.cost)}</b></div>
      <div class="metric ${profitClass}"><em>Результат</em><b>${rub.format(result.profit)}</b></div>
      <div class="metric"><em>Подписчики в конце</em><b>${numFmt.format(result.endingSubscribers)}</b></div>
      <div class="metric"><em>MRR подписки в конце</em><b>${rub.format(result.endingMrr)}</b></div>
      <div class="metric"><em>Валовая маржа подписки</em><b>${result.grossMargin == null ? "—" : pctFmt.format(result.grossMargin)}</b></div>
      <div class="metric"><em>Грубая LTV</em><b>${moneyOrDash(result.ltv)}</b></div>
      <div class="metric"><em>LTV / CAC</em><b>${result.ltvToCac == null ? "не считается" : result.ltvToCac.toLocaleString("ru-RU", { maximumFractionDigits: 1 })}</b></div>
      <div class="metric"><em>Окупаемость привлечения</em><b>${payback}</b></div>
      <div class="metric"><em>Лицензии в месяц</em><b>${rub.format(result.universityMonthly)}</b></div>
    </div>
    <p>${breakEven} ${positive} LTV здесь — вклад подписки, делённый на месячный отток, без горизонта жизни и без удержания комплекта.</p>
    <div class="table-wrap">
      <table class="months">
        <thead><tr><th>Месяц</th><th>База</th><th>Выручка</th><th>Расходы</th><th>Итог месяца</th><th>Нарастающий</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function publish(): void {
  const assumptions = readAssumptions();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(assumptions));
  render(simulate(assumptions));
}

const stored = localStorage.getItem(STORAGE_KEY);
if (stored) {
  try {
    fill({ ...DEFAULT_ASSUMPTIONS, ...JSON.parse(stored) });
  } catch {
    fill(DEFAULT_ASSUMPTIONS);
  }
} else {
  fill(DEFAULT_ASSUMPTIONS);
}
publish();

form?.addEventListener("input", publish);
reset?.addEventListener("click", () => {
  localStorage.removeItem(STORAGE_KEY);
  fill(DEFAULT_ASSUMPTIONS);
  publish();
});
