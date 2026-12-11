import {
  IncomeReceipt,
  FlexibleExpense,
  FinancialAccount,
  AccountTransfer,
  FinancialBudget,
  UserSettings,
} from '../types/finance.ts';
import {
  calculateAccountSummaries,
  formatAmount,
  getQuarterFromDate,
  isSavingsVaultAccount,
  LEGACY_SEEDED_CUT_IDS,
  getEffectiveExpenseCategoryPreferences,
} from './calculations.ts';
import { evaluateAllBudgets, EvaluatedBudget } from './budgetCalculations.ts';
import { formatDateDDMMYYYY, parseLocalCalendarDate } from './dateFilters.ts';
import {
  AgentRecordAction,
  learnDeductionSuggestions,
} from './deductionIntelligence.ts';
import { ActiveTab } from '../components/Navigation.tsx';

export type AssistantActionKind =
  | 'apply_deduction_rule'
  | 'record_income'
  | 'record_expense'
  | 'navigate';

export interface AppAssistantAction extends Omit<AgentRecordAction, 'kind'> {
  kind: AssistantActionKind;
  targetTab?: ActiveTab;
  actionLabel?: string;
}

export interface DetectedOccurrence {
  id: string;
  kind: 'expense' | 'income';
  label: string;
  category: string;
  subcategory?: string;
  count: number;
  averageAmount: number;
  totalAmount: number;
  averageIntervalDays: number | null;
  lastDate: string;
  lastDateFormatted: string;
  accountId?: string;
}

export interface ProactiveInsight {
  id: string;
  severity: 'alert' | 'warning' | 'positive' | 'info';
  badge: string;
  title: string;
  summary: string;
  detail: string;
  action?: AppAssistantAction;
}

export interface AssistantAccountBalance {
  id: string;
  name: string;
  isVault: boolean;
  currency: string;
  nativeBalance: number;
  baseBalance: number;
}

export interface QueryMatchedRecords {
  keywords: string[];
  matchedExpenseCount: number;
  matchedExpenseTotal: number;
  matchedExpenses: {
    date: string;
    recipient: string;
    category: string;
    subcategory: string;
    amount: number;
    notes?: string;
  }[];
  matchedIncomeCount: number;
  matchedIncomeTotal: number;
  matchedIncomes: {
    date: string;
    source: string;
    category: string;
    grossAmount: number;
  }[];
  matchedAccounts: AssistantAccountBalance[];
  matchedBudgets: {
    name: string;
    spent: number;
    limit: number;
    currency: string;
    usagePercent: number;
    status: string;
  }[];
  matchedTransferCount: number;
  matchedTransferTotal: number;
}

export interface AppAssistantIntelligence {
  currentQuarter: 'Q1' | 'Q2' | 'Q3' | 'Q4';
  todayStr: string;
  currency: string;
  totals: {
    operatingCash: number;
    savingsVaults: number;
    totalBalance: number;
    totalIncome: number;
    totalExpenses: number;
    recent30DayExpenses: number;
    recent30DayIncome: number;
    savingsRatePercent: number;
    activeBudgetsCount: number;
    exceededBudgetsCount: number;
    warningBudgetsCount: number;
  };
  accountBalances: AssistantAccountBalance[];
  evaluatedBudgets: EvaluatedBudget[];
  topCategories: { category: string; amount: number; count: number; sharePercent: number }[];
  topSubcategories: {
    subcategory: string;
    category: string;
    amount: number;
    count: number;
  }[];
  recurringOccurrences: DetectedOccurrence[];
  insights: ProactiveInsight[];
  dynamicQuickPrompts: string[];
  aiContext: Record<string, unknown>;
}

function round2(val: number): number {
  return Math.round((Number(val) || 0) * 100) / 100;
}

function computeAverageIntervalDays(datesYmd: string[]): number | null {
  if (datesYmd.length < 2) return null;
  const timestamps = datesYmd
    .map((d) => parseLocalCalendarDate(d)?.getTime())
    .filter((t): t is number => typeof t === 'number' && !Number.isNaN(t))
    .sort((a, b) => a - b);

  if (timestamps.length < 2) return null;

  let diffSum = 0;
  let intervals = 0;
  for (let i = 1; i < timestamps.length; i++) {
    const days = (timestamps[i] - timestamps[i - 1]) / (1000 * 60 * 60 * 24);
    if (days > 0) {
      diffSum += days;
      intervals++;
    }
  }
  if (intervals === 0) return null;
  return Math.max(1, Math.round(diffSum / intervals));
}

function formatCadenceLabel(days: number | null): string {
  if (!days) return 'Repeating pattern';
  if (days <= 2) return 'Almost daily';
  if (days >= 5 && days <= 9) return 'Weekly';
  if (days >= 12 && days <= 17) return 'Bi-weekly';
  if (days >= 25 && days <= 35) return 'Monthly';
  return `Every ${days} days`;
}

export function buildAppAssistantIntelligence(params: {
  incomes: IncomeReceipt[];
  expenses: FlexibleExpense[];
  accounts: FinancialAccount[];
  transfers: AccountTransfer[];
  budgets: FinancialBudget[];
  settings: UserSettings;
  currency: string;
  activeTab?: ActiveTab;
}): AppAssistantIntelligence {
  const {
    incomes,
    expenses,
    accounts,
    transfers,
    budgets,
    settings,
    currency,
    activeTab = 'dashboard',
  } = params;

  const today = new Date();
  const todayStr = today.toISOString().split('T')[0];
  const currentQuarter = getQuarterFromDate(todayStr);
  const thirtyDaysAgoMs = today.getTime() - 30 * 24 * 60 * 60 * 1000;

  const standaloneExpenses = expenses.filter(
    (e) => e && !e.id?.startsWith('exp_ded_') && !e.id?.startsWith('exp_cut_')
  );

  // 1. Account summaries using app's canonical calculation engine
  const accountReport = calculateAccountSummaries(
    accounts,
    incomes,
    expenses,
    settings,
    transfers
  );

  const accountBalances: AssistantAccountBalance[] = accountReport.summaries.map((s) => ({
    id: s.account.id,
    name: s.account.name,
    isVault: isSavingsVaultAccount(s.account, settings),
    currency: s.accountCurrency || s.account.currency || currency,
    nativeBalance: round2(s.nativeCurrentCashBalance ?? s.currentCashBalance),
    baseBalance: round2(s.currentCashBalance),
  }));

  const operatingCash = round2(
    accountBalances
      .filter((a) => !a.isVault)
      .reduce((sum, a) => sum + a.baseBalance, 0)
  );
  const savingsVaults = round2(
    accountBalances
      .filter((a) => a.isVault)
      .reduce((sum, a) => sum + a.baseBalance, 0)
  );
  const totalBalance = round2(accountReport.totalCashAcrossAllAccounts);

  // 2. Income and Expense totals (overall and trailing 30 days)
  const totalIncome = round2(
    incomes.reduce((sum, inc) => sum + (Number(inc.grossAmount) || 0), 0)
  );
  const totalExpenses = round2(
    standaloneExpenses.reduce((sum, exp) => sum + (Number(exp.amount) || 0), 0)
  );

  let recent30DayExpenses = 0;
  let recent30DayIncome = 0;

  for (const exp of standaloneExpenses) {
    const dt = parseLocalCalendarDate(exp.date);
    if (dt && dt.getTime() >= thirtyDaysAgoMs) {
      recent30DayExpenses += Number(exp.amount) || 0;
    }
  }
  for (const inc of incomes) {
    const dt = parseLocalCalendarDate(inc.date);
    if (dt && dt.getTime() >= thirtyDaysAgoMs) {
      recent30DayIncome += Number(inc.grossAmount) || 0;
    }
  }
  recent30DayExpenses = round2(recent30DayExpenses);
  recent30DayIncome = round2(recent30DayIncome);

  const savingsRatePercent =
    totalIncome > 0
      ? round2(
          Math.max(
            0,
            ((accountReport.totalIncomeSavingsAccumulated || 0) / totalIncome) * 100
          )
        )
      : 0;

  // 3. Budget and goal evaluations
  const evaluatedBudgets = evaluateAllBudgets(
    budgets,
    expenses,
    incomes,
    accounts,
    settings,
    undefined,
    today,
    false,
    transfers
  );

  const exceededBudgets = evaluatedBudgets.filter(
    (b) => b.purposeType === 'budget' && (b.status === 'exceeded' || b.status === 'at_limit')
  );
  const warningBudgets = evaluatedBudgets.filter(
    (b) => b.purposeType === 'budget' && b.status === 'warning'
  );

  // 4. Category and Subcategory concentration
  const catTotals = new Map<string, { amount: number; count: number }>();
  const subTotals = new Map<
    string,
    { subcategory: string; category: string; amount: number; count: number }
  >();

  for (const exp of standaloneExpenses) {
    const cat = (exp.category || 'Uncategorized').trim() || 'Uncategorized';
    const sub = (exp.subcategory || '').trim();
    const amt = Number(exp.amount) || 0;

    const existingCat = catTotals.get(cat) || { amount: 0, count: 0 };
    existingCat.amount += amt;
    existingCat.count += 1;
    catTotals.set(cat, existingCat);

    if (sub) {
      const subKey = `${cat.toLowerCase()}:::${sub.toLowerCase()}`;
      const existingSub = subTotals.get(subKey) || {
        subcategory: sub,
        category: cat,
        amount: 0,
        count: 0,
      };
      existingSub.amount += amt;
      existingSub.count += 1;
      subTotals.set(subKey, existingSub);
    }
  }

  const topCategories = Array.from(catTotals.entries())
    .map(([category, v]) => ({
      category,
      amount: round2(v.amount),
      count: v.count,
      sharePercent: totalExpenses > 0 ? round2((v.amount / totalExpenses) * 100) : 0,
    }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 6);

  const topSubcategories = Array.from(subTotals.values())
    .map((v) => ({
      ...v,
      amount: round2(v.amount),
    }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 6);

  // 5. Occurrence detection (repeating expense and income patterns)
  const expGroups = new Map<
    string,
    {
      label: string;
      category: string;
      subcategory: string;
      amounts: number[];
      dates: string[];
      lastDate: string;
      accountId?: string;
    }
  >();

  for (const exp of standaloneExpenses) {
    const label = (exp.recipient || exp.subcategory || exp.description || '').trim();
    if (!label) continue;
    const sub = (exp.subcategory || '').trim();
    const cat = (exp.category || 'Uncategorized').trim();
    const key = `${label.toLowerCase()}:::${sub.toLowerCase()}`;
    const existing = expGroups.get(key) || {
      label,
      category: cat,
      subcategory: sub,
      amounts: [],
      dates: [],
      lastDate: exp.date,
      accountId: exp.accountId,
    };
    existing.amounts.push(Number(exp.amount) || 0);
    if (exp.date) existing.dates.push(exp.date);
    if (exp.date && exp.date >= existing.lastDate) {
      existing.lastDate = exp.date;
      existing.accountId = exp.accountId || existing.accountId;
    }
    expGroups.set(key, existing);
  }

  const incGroups = new Map<
    string,
    {
      label: string;
      category: string;
      amounts: number[];
      dates: string[];
      lastDate: string;
      accountId?: string;
    }
  >();

  for (const inc of incomes) {
    const label = (inc.clientOrSource || '').trim();
    if (!label) continue;
    const key = label.toLowerCase();
    const existing = incGroups.get(key) || {
      label,
      category: inc.category || 'Salary',
      amounts: [],
      dates: [],
      lastDate: inc.date,
      accountId: inc.accountId,
    };
    existing.amounts.push(Number(inc.grossAmount) || 0);
    if (inc.date) existing.dates.push(inc.date);
    if (inc.date && inc.date >= existing.lastDate) {
      existing.lastDate = inc.date;
      existing.accountId = inc.accountId || existing.accountId;
    }
    incGroups.set(key, existing);
  }

  const recurringExpenseOccurrences: DetectedOccurrence[] = Array.from(expGroups.entries())
    .filter(([, g]) => g.amounts.length >= 2)
    .map(([key, g]) => {
      const totalAmt = round2(g.amounts.reduce((s, a) => s + a, 0));
      const avgAmt = round2(totalAmt / g.amounts.length);
      return {
        id: `occ_exp_${key.replace(/[^a-z0-9]/g, '_')}`,
        kind: 'expense' as const,
        label: g.label,
        category: g.category,
        subcategory: g.subcategory || undefined,
        count: g.amounts.length,
        averageAmount: avgAmt,
        totalAmount: totalAmt,
        averageIntervalDays: computeAverageIntervalDays(g.dates),
        lastDate: g.lastDate,
        lastDateFormatted: formatDateDDMMYYYY(g.lastDate),
        accountId: g.accountId,
      };
    })
    .sort((a, b) => b.count - a.count || b.totalAmount - a.totalAmount)
    .slice(0, 6);

  const recurringIncomeOccurrences: DetectedOccurrence[] = Array.from(incGroups.entries())
    .filter(([, g]) => g.amounts.length >= 2)
    .map(([key, g]) => {
      const totalAmt = round2(g.amounts.reduce((s, a) => s + a, 0));
      const avgAmt = round2(totalAmt / g.amounts.length);
      return {
        id: `occ_inc_${key.replace(/[^a-z0-9]/g, '_')}`,
        kind: 'income' as const,
        label: g.label,
        category: g.category,
        count: g.amounts.length,
        averageAmount: avgAmt,
        totalAmount: totalAmt,
        averageIntervalDays: computeAverageIntervalDays(g.dates),
        lastDate: g.lastDate,
        lastDateFormatted: formatDateDDMMYYYY(g.lastDate),
        accountId: g.accountId,
      };
    })
    .sort((a, b) => b.count - a.count || b.totalAmount - a.totalAmount)
    .slice(0, 4);

  const recurringOccurrences = [
    ...recurringExpenseOccurrences,
    ...recurringIncomeOccurrences,
  ];

  // 6. Build prioritized proactive insights
  const insights: ProactiveInsight[] = [];

  for (const b of exceededBudgets.slice(0, 2)) {
    insights.push({
      id: `ins_budget_over_${b.budget.id}`,
      severity: 'alert',
      badge: 'Budget limit',
      title: `${b.budget.name} at ${Math.round(b.usagePercentage)}%`,
      summary: `${formatAmount(b.spentAmount, b.budget.currency)} spent of ${formatAmount(
        b.budgetLimit,
        b.budget.currency
      )}`,
      detail:
        b.overageAmount > 0
          ? `Over limit by ${formatAmount(b.overageAmount, b.budget.currency)} in ${b.periodWindow.label}.`
          : `Reached limit for ${b.periodWindow.label}.`,
      action: {
        id: `act_nav_budget_${b.budget.id}`,
        kind: 'navigate',
        targetTab: 'budgets',
        title: `Open ${b.budget.name}`,
        summary: 'Review budget status and transactions',
        reason: 'Budget reached or exceeded limit',
        actionLabel: 'Open Budgets',
      },
    });
  }

  for (const b of warningBudgets.slice(0, 2)) {
    insights.push({
      id: `ins_budget_warn_${b.budget.id}`,
      severity: 'warning',
      badge: 'Budget watch',
      title: `${b.budget.name} at ${Math.round(b.usagePercentage)}%`,
      summary: `${formatAmount(b.residualAmount, b.budget.currency)} remaining`,
      detail: `${b.periodWindow.daysRemaining} days left in ${b.periodWindow.label}.`,
      action: {
        id: `act_nav_budget_warn_${b.budget.id}`,
        kind: 'navigate',
        targetTab: 'budgets',
        title: `Review ${b.budget.name}`,
        summary: 'Track remaining allowance',
        reason: 'Approaching budget alert threshold',
        actionLabel: 'Open Budgets',
      },
    });
  }

  const uncategorizedCount = standaloneExpenses.filter(
    (e) => !e.category || e.category.trim().toLowerCase() === 'uncategorized'
  ).length;
  if (uncategorizedCount > 0) {
    insights.push({
      id: 'ins_uncategorized',
      severity: 'warning',
      badge: 'Data hygiene',
      title: `${uncategorizedCount} uncategorized expense${uncategorizedCount === 1 ? '' : 's'}`,
      summary: 'Assign categories for accurate analytics and budgets',
      detail: 'Open Expenses to categorize ungrouped records.',
      action: {
        id: 'act_nav_expenses_uncat',
        kind: 'navigate',
        targetTab: 'flexible_expenses',
        title: 'Review uncategorized expenses',
        summary: `${uncategorizedCount} records need a category`,
        reason: 'Improves reporting accuracy',
        actionLabel: 'Open Expenses',
      },
    });
  }

  if (recurringExpenseOccurrences.length > 0) {
    const topOcc = recurringExpenseOccurrences[0];
    insights.push({
      id: `ins_occ_${topOcc.id}`,
      severity: 'info',
      badge: formatCadenceLabel(topOcc.averageIntervalDays),
      title: `Recurring: ${topOcc.label}`,
      summary: `${topOcc.count} occurrences · avg ${formatAmount(topOcc.averageAmount, currency)}`,
      detail: `Last recorded ${topOcc.lastDateFormatted} under ${topOcc.subcategory || topOcc.category}.`,
      action: {
        id: `act_rec_${topOcc.id}`,
        kind: 'record_expense',
        title: topOcc.label,
        summary: `${formatAmount(topOcc.averageAmount, currency)} · ${topOcc.subcategory || topOcc.category}`,
        reason: `Observed ${topOcc.count} times in your ledger`,
        actionLabel: 'Record again',
        expenseDraft: {
          recipient: topOcc.label,
          category: topOcc.category,
          subcategory: topOcc.subcategory || topOcc.category,
          amount: topOcc.averageAmount,
          date: todayStr,
          accountId: topOcc.accountId,
          notes: 'Recorded from App Assistant recurring occurrence',
        },
      },
    });
  }

  if (topCategories.length > 0) {
    const topCat = topCategories[0];
    insights.push({
      id: 'ins_top_cost_driver',
      severity: 'info',
      badge: 'Top spending',
      title: `${topCat.category} leads spend (${topCat.sharePercent}%)`,
      summary: `${formatAmount(topCat.amount, currency)} across ${topCat.count} records`,
      detail: 'Inspect category trends and account outflows in Analytics.',
      action: {
        id: 'act_nav_analytics_top',
        kind: 'navigate',
        targetTab: 'analytics',
        title: 'Open Analytics',
        summary: 'View category and account breakdown',
        reason: 'Top expense category',
        actionLabel: 'Open Analytics',
      },
    });
  }

  if (savingsVaults > 0) {
    insights.push({
      id: 'ins_savings_health',
      severity: 'positive',
      badge: `${currentQuarter} savings`,
      title: `Savings vaults at ${formatAmount(savingsVaults, currency)}`,
      summary: `Operating cash at ${formatAmount(operatingCash, currency)}`,
      detail:
        savingsRatePercent > 0
          ? `Current income allocation rate is ${savingsRatePercent}% across ${accounts.length} accounts.`
          : `Tracked across ${accounts.length} active accounts and vaults.`,
      action: {
        id: 'act_nav_accounts',
        kind: 'navigate',
        targetTab: 'accounts',
        title: 'Open Accounts',
        summary: 'Review operating accounts and vaults',
        reason: 'Live liquidity overview',
        actionLabel: 'Open Accounts',
      },
    });
  }

  // 7. Build structured AI context payload for /api/ai/app-assistant
  const learnedDeductions = learnDeductionSuggestions({
    incomes,
    expenses,
    settings,
    activeDate: todayStr,
  });

  const effectiveCategories = getEffectiveExpenseCategoryPreferences(settings, expenses);

  // Build 6-month trend for intelligent month-over-month reasoning
  const monthBuckets = new Map<string, { income: number; expenses: number }>();
  for (let i = 5; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    monthBuckets.set(key, { income: 0, expenses: 0 });
  }
  for (const inc of incomes) {
    const mKey = (inc.date || '').slice(0, 7);
    const b = monthBuckets.get(mKey);
    if (b) b.income = round2(b.income + (Number(inc.grossAmount) || 0));
  }
  for (const exp of standaloneExpenses) {
    if (exp.vaultAction === 'credit') continue;
    const mKey = (exp.date || '').slice(0, 7);
    const b = monthBuckets.get(mKey);
    if (b) b.expenses = round2(b.expenses + (Number(exp.amount) || 0));
  }
  const monthlyTrend = Array.from(monthBuckets.entries()).map(([month, v]) => ({
    month,
    income: v.income,
    expenses: v.expenses,
    net: round2(v.income - v.expenses),
  }));

  let vaultEarnedTotal = 0;
  let vaultDeployedTotal = 0;
  for (const exp of standaloneExpenses) {
    if (exp.vaultAction === 'debit') {
      vaultDeployedTotal = round2(vaultDeployedTotal + (Number(exp.amount) || 0));
    } else if (exp.vaultAction === 'credit') {
      if (
        (exp.recipient || '').toLowerCase().startsWith('earnings') ||
        (exp.notes || '').toLowerCase().includes('earnings')
      ) {
        vaultEarnedTotal = round2(vaultEarnedTotal + (Number(exp.amount) || 0));
      }
    }
  }

  const aiContext = {
    currency,
    fxRateSource: settings.fxRateSource === 'bog' ? 'Bank of Ghana' : 'Live Market',
    currentQuarter,
    today: formatDateDDMMYYYY(todayStr),
    activeScreen: activeTab,
    totals: {
      operatingCash,
      savingsVaults,
      totalBalance,
      totalIncome,
      totalExpenses,
      recent30DayIncome,
      recent30DayExpenses,
      savingsRatePercent,
      vaultDeployedTotal,
      vaultEarnedTotal,
      incomeCount: incomes.length,
      expenseCount: standaloneExpenses.length,
      transferCount: transfers.length,
      activeBudgetsCount: evaluatedBudgets.length,
    },
    monthlyTrend,
    appWorkflowGuide: {
      fxRates:
        'Change automatic FX provider (Bank of Ghana or Live Market) in Settings under Automatic FX Rate Source. On any foreign-currency account, transfer, income, or expense, switch between Auto and Custom Rate to enter your exact forex dealing rate.',
      analytics:
        'Open Analytics and use the quick-jump bar or Expand All to view Financial Summary, Key Metrics, Budgets and Goals, Multi-Currency FX Exposure, Allocation Pie, Accounts, MoM Trends, Categories, Recipients, Vaults, Income Sources, Recurring Patterns, Timeline, and Transactions.',
      savingsVaults:
        'Open Accounts to view Savings Vaults, debit funds to a cause, or credit returns and interest earnings (single or group credit).',
      budgets:
        'Open Budgets to create or review spending limits and savings goals with automatic alerts.',
      iconsAndCategories:
        'Open Settings to edit expense categories, subcategories, income sources, origins, colors, and categorized icons.',
    },
    accounts: accountBalances.slice(0, 14),
    budgets: evaluatedBudgets.slice(0, 10).map((b) => ({
      name: b.budget.name,
      purposeType: b.purposeType,
      currency: b.budget.currency,
      limit: b.budgetLimit,
      spent: b.spentAmount,
      remaining: b.residualAmount,
      usagePercent: round2(b.usagePercentage),
      status: b.status,
      period: b.periodWindow.label,
      daysRemaining: b.periodWindow.daysRemaining,
    })),
    topCategories,
    topSubcategories,
    recurringOccurrences: recurringOccurrences.map((o) => ({
      kind: o.kind,
      label: o.label,
      category: o.category,
      subcategory: o.subcategory,
      count: o.count,
      averageAmount: o.averageAmount,
      cadence: formatCadenceLabel(o.averageIntervalDays),
      lastDate: o.lastDateFormatted,
    })),
    definedDeductions: (settings.customCuts || [])
      .filter((c) => !LEGACY_SEEDED_CUT_IDS.has(c.id))
      .map((c) => ({
        name: c.name,
        type: c.type,
        amount: c.amount,
        quarterlyRates: c.quarterlyRates,
        isSavingsSplit: c.isSavingsSplit,
        expenseCategory: c.expenseCategory,
        expenseSubcategory: c.expenseSubcategory,
      })),
    learnedDeductionPatterns: learnedDeductions.slice(0, 6),
    categories: effectiveCategories.slice(0, 15).map((c) => ({
      name: c.name,
      subcategories: c.subcategories.slice(0, 10),
    })),
    recentExpenses: standaloneExpenses.slice(0, 10).map((e) => ({
      date: formatDateDDMMYYYY(e.date),
      recipient: e.recipient || e.description,
      category: e.category,
      subcategory: e.subcategory,
      amount: e.amount,
    })),
    recentIncomes: incomes.slice(0, 8).map((i) => ({
      date: formatDateDDMMYYYY(i.date),
      source: i.clientOrSource,
      grossAmount: i.grossAmount,
      category: i.category,
    })),
  };

  // 8. Build real-time dynamic quick prompts that adapt as data and active screen change
  const dynamicQuickPrompts: string[] = [];
  const pushUniquePrompt = (prompt: string) => {
    const clean = prompt.trim();
    if (
      clean &&
      !dynamicQuickPrompts.some((p) => p.toLowerCase() === clean.toLowerCase())
    ) {
      dynamicQuickPrompts.push(clean);
    }
  };

  if (exceededBudgets.length > 0) {
    pushUniquePrompt(`Review ${exceededBudgets[0].budget.name} budget`);
  } else if (warningBudgets.length > 0) {
    pushUniquePrompt(`Check ${warningBudgets[0].budget.name} budget`);
  }

  if (uncategorizedCount > 0) {
    pushUniquePrompt(`Review ${uncategorizedCount} uncategorized`);
  }

  if (recurringExpenseOccurrences.length > 0) {
    pushUniquePrompt(`Analyze ${recurringExpenseOccurrences[0].label} spending`);
  }

  if (topCategories.length > 0) {
    pushUniquePrompt(`Breakdown of ${topCategories[0].category}`);
  }

  if (activeTab === 'accounts') {
    pushUniquePrompt('Compare account and vault balances');
  } else if (activeTab === 'budgets') {
    pushUniquePrompt('Check budget headroom');
  } else if (activeTab === 'income_log') {
    pushUniquePrompt(`Review ${currentQuarter} savings rate`);
  } else if (activeTab === 'analytics') {
    pushUniquePrompt('Summarize top spending drivers');
  } else {
    pushUniquePrompt('Live ledger brief');
  }

  if (dynamicQuickPrompts.length < 4) {
    pushUniquePrompt('Account balances');
    pushUniquePrompt('Recurring occurrences');
    pushUniquePrompt('Budget status');
  }

  return {
    currentQuarter,
    todayStr,
    currency,
    totals: {
      operatingCash,
      savingsVaults,
      totalBalance,
      totalIncome,
      totalExpenses,
      recent30DayExpenses,
      recent30DayIncome,
      savingsRatePercent,
      activeBudgetsCount: evaluatedBudgets.length,
      exceededBudgetsCount: exceededBudgets.length,
      warningBudgetsCount: warningBudgets.length,
    },
    accountBalances,
    evaluatedBudgets,
    topCategories,
    topSubcategories,
    recurringOccurrences,
    insights,
    dynamicQuickPrompts: dynamicQuickPrompts.slice(0, 5),
    aiContext,
  };
}

const QUERY_STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'what',
  'how',
  'much',
  'many',
  'show',
  'tell',
  'about',
  'have',
  'has',
  'are',
  'was',
  'were',
  'did',
  'does',
  'all',
  'can',
  'you',
  'check',
  'review',
  'analyze',
  'breakdown',
  'summarize',
  'give',
  'brief',
  'live',
  'ledger',
  'total',
  'spend',
  'spending',
  'spent',
  'expense',
  'expenses',
  'income',
  'incomes',
  'account',
  'accounts',
  'balance',
  'balances',
  'budget',
  'budgets',
  'transfer',
  'transfers',
  'recent',
  'last',
  'month',
  'today',
]);

/**
 * Searches the full live database for records directly matching the user's typed query
 * so both Gemini 4 and the offline fallback ground answers in exact matching records.
 */
export function extractQueryMatchedRecords(
  query: string,
  params: {
    incomes: IncomeReceipt[];
    expenses: FlexibleExpense[];
    transfers: AccountTransfer[];
    intel: AppAssistantIntelligence;
  }
): QueryMatchedRecords {
  const { incomes, expenses, transfers, intel } = params;
  const rawTokens = query
    .toLowerCase()
    .replace(/[^a-z0-9/\s-]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => (t.length >= 3 || /^q[1-4]$/.test(t)) && !QUERY_STOP_WORDS.has(t));

  const keywords = Array.from(new Set(rawTokens)).slice(0, 6);
  if (keywords.length === 0) {
    return {
      keywords: [],
      matchedExpenseCount: 0,
      matchedExpenseTotal: 0,
      matchedExpenses: [],
      matchedIncomeCount: 0,
      matchedIncomeTotal: 0,
      matchedIncomes: [],
      matchedAccounts: [],
      matchedBudgets: [],
      matchedTransferCount: 0,
      matchedTransferTotal: 0,
    };
  }

  const matchesAny = (haystack: string) => {
    const h = haystack.toLowerCase();
    return keywords.some((kw) => h.includes(kw));
  };

  const standaloneExpenses = expenses.filter(
    (e) => e && !e.id?.startsWith('exp_ded_') && !e.id?.startsWith('exp_cut_')
  );

  const matchedExpAll = standaloneExpenses
    .filter((e) =>
      matchesAny(
        `${e.recipient || ''} ${e.category || ''} ${e.subcategory || ''} ${
          e.description || ''
        } ${e.notes || ''} ${e.date || ''} ${formatDateDDMMYYYY(e.date)}`
      )
    )
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const matchedExpenseTotal = round2(
    matchedExpAll.reduce((sum, e) => sum + (Number(e.amount) || 0), 0)
  );

  const matchedIncAll = incomes
    .filter((i) =>
      matchesAny(
        `${i.clientOrSource || ''} ${i.category || ''} ${i.notes || ''} ${
          i.date || ''
        } ${formatDateDDMMYYYY(i.date)}`
      )
    )
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const matchedIncomeTotal = round2(
    matchedIncAll.reduce((sum, i) => sum + (Number(i.grossAmount) || 0), 0)
  );

  const matchedAccounts = intel.accountBalances.filter((a) =>
    matchesAny(`${a.name} ${a.currency} ${a.isVault ? 'vault savings' : 'operating'}`)
  );

  const matchedBudgets = intel.evaluatedBudgets
    .filter((b) =>
      matchesAny(
        `${b.budget.name} ${(b.budget.subcategories || []).join(' ')} ${(
          b.budget.categories || []
        ).join(' ')}`
      )
    )
    .map((b) => ({
      name: b.budget.name,
      spent: b.spentAmount,
      limit: b.budgetLimit,
      currency: b.budget.currency,
      usagePercent: round2(b.usagePercentage),
      status: b.status,
    }));

  const matchedTransAll = transfers.filter((t) =>
    matchesAny(`${t.description || ''} ${t.date || ''} ${formatDateDDMMYYYY(t.date)}`)
  );
  const matchedTransferTotal = round2(
    matchedTransAll.reduce((sum, t) => sum + (Number(t.amount) || 0), 0)
  );

  return {
    keywords,
    matchedExpenseCount: matchedExpAll.length,
    matchedExpenseTotal,
    matchedExpenses: matchedExpAll.slice(0, 12).map((e) => ({
      date: formatDateDDMMYYYY(e.date),
      recipient: e.recipient || e.description || e.subcategory || 'Expense',
      category: e.category || 'Uncategorized',
      subcategory: e.subcategory || '',
      amount: round2(e.amount),
      notes: e.notes || undefined,
    })),
    matchedIncomeCount: matchedIncAll.length,
    matchedIncomeTotal,
    matchedIncomes: matchedIncAll.slice(0, 10).map((i) => ({
      date: formatDateDDMMYYYY(i.date),
      source: i.clientOrSource || 'Income',
      category: i.category || 'Salary',
      grossAmount: round2(i.grossAmount),
    })),
    matchedAccounts: matchedAccounts.slice(0, 8),
    matchedBudgets: matchedBudgets.slice(0, 6),
    matchedTransferCount: matchedTransAll.length,
    matchedTransferTotal,
  };
}

const IN_APP_DOMAIN_KEYWORDS = [
  'income',
  'expense',
  'spend',
  'spent',
  'spending',
  'cost',
  'pay',
  'paid',
  'payment',
  'bill',
  'salary',
  'earn',
  'earning',
  'earnings',
  'interest',
  'save',
  'saving',
  'savings',
  'vault',
  'vaults',
  'account',
  'accounts',
  'balance',
  'balances',
  'cash',
  'liquidity',
  'budget',
  'budgets',
  'goal',
  'goals',
  'limit',
  'transfer',
  'transfers',
  'deduction',
  'deductions',
  'allocation',
  'quarter',
  'q1',
  'q2',
  'q3',
  'q4',
  'month',
  'monthly',
  'week',
  'weekly',
  'today',
  'year',
  'date',
  'filter',
  'category',
  'categories',
  'subcategory',
  'subcategories',
  'recipient',
  'merchant',
  'vendor',
  'source',
  'origin',
  'ledger',
  'record',
  'records',
  'transaction',
  'transactions',
  'analytics',
  'insight',
  'insights',
  'report',
  'trend',
  'trends',
  'metric',
  'metrics',
  'runway',
  'burn',
  'ratio',
  'net',
  'gross',
  'profit',
  'loss',
  'money',
  'finance',
  'financial',
  'afford',
  'buy',
  'purchase',
  'price',
  'cut',
  'reduce',
  'optimize',
  'fx',
  'forex',
  'currency',
  'currencies',
  'exchange',
  'rate',
  'rates',
  'bog',
  'bank of ghana',
  'ghs',
  'usd',
  'eur',
  'gbp',
  'ngn',
  'kes',
  'zar',
  'cad',
  'aud',
  'cedi',
  'cedis',
  'dollar',
  'dollars',
  'euro',
  'pound',
  'setting',
  'settings',
  'drive',
  'import',
  'export',
  'csv',
  'backup',
  'biometric',
  'passcode',
  'lock',
  'theme',
  'icon',
  'icons',
  'color',
  'recurring',
  'occurrence',
  'occurrences',
  'pattern',
  'patterns',
  'subscription',
  'habit',
  'dashboard',
  'overview',
  'quick record',
  'save n know',
  'app',
  'credit',
  'debit',
  'principal',
  'bond',
  'investment',
  'invest',
  'tax',
  'tithe',
  'giving',
  'debt',
  'loan',
];

const GREETING_PATTERNS =
  /^(hi|hello|hey|good morning|good afternoon|good evening|thanks|thank you|help|what can you do|who are you|capabilities)[\s!?.,]*$/i;

/**
 * Determines whether a natural-language user prompt falls outside Save N Know
 * and the user's financial data context.
 */
export function isOutOfAppContextQuery(
  query: string,
  intel: AppAssistantIntelligence,
  queryMatches?: QueryMatchedRecords
): boolean {
  const clean = (query || '').trim();
  if (!clean) return false;
  if (GREETING_PATTERNS.test(clean)) return false;

  // If the query matched any real entity in the user's database, it is strictly in context
  if (
    queryMatches &&
    (queryMatches.matchedExpenseCount > 0 ||
      queryMatches.matchedIncomeCount > 0 ||
      queryMatches.matchedAccounts.length > 0 ||
      queryMatches.matchedBudgets.length > 0 ||
      queryMatches.matchedTransferCount > 0)
  ) {
    return false;
  }

  const lower = clean.toLowerCase();

  // Check if query mentions any known account name, category, subcategory, or budget name
  for (const acc of intel.accountBalances) {
    if (acc.name && acc.name.length >= 3 && lower.includes(acc.name.toLowerCase())) {
      return false;
    }
  }
  for (const cat of intel.topCategories) {
    if (cat.category && cat.category.length >= 3 && lower.includes(cat.category.toLowerCase())) {
      return false;
    }
  }
  for (const b of intel.evaluatedBudgets) {
    if (b.budget.name && b.budget.name.length >= 3 && lower.includes(b.budget.name.toLowerCase())) {
      return false;
    }
  }

  // Check in-app domain keywords (word-boundary safe for short tokens)
  for (const kw of IN_APP_DOMAIN_KEYWORDS) {
    if (kw.includes(' ')) {
      if (lower.includes(kw)) return false;
    } else if (kw.length <= 3) {
      const re = new RegExp(`\\b${kw}\\b`, 'i');
      if (re.test(lower)) return false;
    } else if (lower.includes(kw)) {
      return false;
    }
  }

  return true;
}

/**
 * Deterministic local database agent fallback so the App Assistant always answers
 * accurately with live figures and guided actions even offline or without an API key.
 */
export function answerAppAssistantLocally(
  query: string,
  intel: AppAssistantIntelligence,
  actionableSuggestions: AgentRecordAction[],
  queryMatches?: QueryMatchedRecords
): {
  reply: string;
  suggestions: AppAssistantAction[];
  followUpPrompts?: string[];
  outOfContext?: boolean;
} {
  const cleanQuery = (query || '').trim();
  const q = cleanQuery.toLowerCase();
  const { totals, currency } = intel;

  // 0a. Greeting / capability discovery
  if (GREETING_PATTERNS.test(cleanQuery)) {
    return {
      reply: `I am your Save N Know assistant. Ask me in plain language about your balances, spending trends, affordability checks, savings vaults, budgets, FX rates, or where to find any report in the app.`,
      suggestions: [],
      followUpPrompts: intel.dynamicQuickPrompts.slice(0, 4),
    };
  }

  // 0b. Strict Out-of-Context Guard
  if (isOutOfAppContextQuery(cleanQuery, intel, queryMatches)) {
    return {
      reply:
        'That request is outside the context of Save N Know and your financial records. I can only help with insights from your app data, including accounts, income, expenses, savings vaults, budgets, FX conversion rates, analytics trends, and how to use features in the app.',
      suggestions: [],
      outOfContext: true,
    };
  }

  // 0c. Affordability / What-if spend reasoning (e.g. "Can I afford 500 for a laptop?")
  if (
    q.includes('afford') ||
    (q.includes('can i') && (q.includes('spend') || q.includes('buy') || q.includes('pay'))) ||
    q.includes('if i spend')
  ) {
    const amountMatch = cleanQuery.replace(/,/g, '').match(/(\d+(?:\.\d{1,2})?)/);
    if (amountMatch) {
      const plannedAmt = Number(amountMatch[1]);
      if (Number.isFinite(plannedAmt) && plannedAmt > 0) {
        const remainingOpCash = round2(totals.operatingCash - plannedAmt);
        const monthlyBurn = totals.recent30DayExpenses;
        const pctOfOpCash =
          totals.operatingCash > 0
            ? round2((plannedAmt / totals.operatingCash) * 100)
            : 100;
        let verdict = '';
        if (remainingOpCash < 0) {
          verdict = `Not from operating cash alone. Spending ${formatAmount(
            plannedAmt,
            currency
          )} exceeds your current operating cash of ${formatAmount(
            totals.operatingCash,
            currency
          )} by ${formatAmount(Math.abs(remainingOpCash), currency)}. Your savings vaults hold ${formatAmount(
            totals.savingsVaults,
            currency
          )} if you intend to draw from savings.`;
        } else if (pctOfOpCash >= 50) {
          verdict = `Possible, but use caution. Spending ${formatAmount(
            plannedAmt,
            currency
          )} uses ${pctOfOpCash}% of your operating cash, leaving ${formatAmount(
            remainingOpCash,
            currency
          )} (against ${formatAmount(monthlyBurn, currency)} in 30-day expenses).`;
        } else {
          verdict = `Yes, your operating cash covers it. After spending ${formatAmount(
            plannedAmt,
            currency
          )}, you would still have ${formatAmount(
            remainingOpCash,
            currency
          )} in operating accounts and ${formatAmount(
            totals.savingsVaults,
            currency
          )} in savings vaults.`;
        }
        return {
          reply: verdict,
          suggestions: [
            {
              id: `local_afford_acc_${Date.now()}`,
              kind: 'navigate',
              targetTab: 'accounts',
              title: 'Inspect Account Balances',
              summary: `Operating cash: ${formatAmount(totals.operatingCash, currency)}`,
              reason: 'Verify which account will fund this spend',
              actionLabel: 'Open Accounts',
            },
            {
              id: `local_afford_bgt_${Date.now()}`,
              kind: 'navigate',
              targetTab: 'budgets',
              title: 'Check Budget Headroom',
              summary: `${totals.activeBudgetsCount} active trackers`,
              reason: 'Confirm this spend fits your limits',
              actionLabel: 'Open Budgets',
            },
          ],
          followUpPrompts: intel.dynamicQuickPrompts.slice(0, 4),
        };
      }
    }
  }

  // 0d. FX / Currency / Bank of Ghana guidance
  if (
    q.includes('fx') ||
    q.includes('forex') ||
    q.includes('exchange') ||
    q.includes('bank of ghana') ||
    /\bbog\b/i.test(cleanQuery) ||
    q.includes('currency') ||
    q.includes('conversion')
  ) {
    const activeProvider = String(intel.aiContext.fxRateSource || 'Live Market');
    const foreignAccounts = intel.accountBalances.filter(
      (a) => a.currency.toUpperCase() !== currency.toUpperCase()
    );
    const foreignSummary =
      foreignAccounts.length > 0
        ? ` Foreign-currency accounts detected: ${foreignAccounts
            .slice(0, 4)
            .map((a) => `${a.name} (${formatAmount(a.nativeBalance, a.currency)})`)
            .join(', ')}.`
        : ' All current accounts use your base currency.';

    return {
      reply: `Your base currency is ${currency} and your automatic FX provider is set to ${activeProvider}.${foreignSummary} To switch between Bank of Ghana and Live Market rates, open Settings. On any foreign-currency account, transfer, income, or expense, toggle Custom Rate to enter your own forex dealing rate.`,
      suggestions: [
        {
          id: `local_fx_settings_${Date.now()}`,
          kind: 'navigate',
          targetTab: 'settings',
          title: 'Configure FX Rate Source',
          summary: `Active: ${activeProvider} (${currency})`,
          reason: 'Switch between Bank of Ghana and Live Market',
          actionLabel: 'Open Settings',
        },
        {
          id: `local_fx_analytics_${Date.now()}`,
          kind: 'navigate',
          targetTab: 'analytics',
          title: 'View FX Exposure',
          summary: 'Balances and live rates per currency',
          reason: 'Inspect multi-currency liquidity in Analytics',
          actionLabel: 'Open Analytics',
        },
      ],
      followUpPrompts: intel.dynamicQuickPrompts.slice(0, 4),
    };
  }

  // 0e. Strategic optimization, savings cuts, runway, and health analysis
  if (
    q.includes('optimize') ||
    q.includes('cut') ||
    q.includes('reduce') ||
    q.includes('save more') ||
    q.includes('runway') ||
    q.includes('health') ||
    q.includes('net worth') ||
    q.includes('cash flow') ||
    q.includes('trend')
  ) {
    const net30 = round2(totals.recent30DayIncome - totals.recent30DayExpenses);
    const runwayMonths =
      totals.recent30DayExpenses > 0
        ? round2(totals.operatingCash / totals.recent30DayExpenses)
        : null;
    const topCat = intel.topCategories[0];
    const trimTip = topCat
      ? ` Trimming ${topCat.category} (${formatAmount(topCat.amount, currency)}, ${
          topCat.sharePercent
        }% of spend) by 15% would free roughly ${formatAmount(
          round2(topCat.amount * 0.15),
          currency
        )}.`
      : '';
    const runwayText =
      runwayMonths !== null
        ? ` Operating cash covers about ${runwayMonths} months at your current 30-day spend pace.`
        : '';

    return {
      reply: `30-day net cash flow is ${net30 >= 0 ? '+' : ''}${formatAmount(
        net30,
        currency
      )} (income ${formatAmount(totals.recent30DayIncome, currency)} vs expenses ${formatAmount(
        totals.recent30DayExpenses,
        currency
      )}). Total balance is ${formatAmount(
        totals.totalBalance,
        currency
      )} with a ${totals.savingsRatePercent}% savings rate.${runwayText}${trimTip} Open Analytics for full Month-over-Month trends and Key Metrics.`,
      suggestions: [
        {
          id: `local_opt_analytics_${Date.now()}`,
          kind: 'navigate',
          targetTab: 'analytics',
          title: 'Open Analytics and Trends',
          summary: 'Inspect Key Metrics, MoM Trends, and Budgets',
          reason: 'Deep financial health analysis',
          actionLabel: 'Open Analytics',
        },
      ],
      followUpPrompts: intel.dynamicQuickPrompts.slice(0, 4),
    };
  }

  // 0. Direct entity or record lookup when user asks about a specific merchant, category, account, or budget
  if (queryMatches && queryMatches.keywords.length > 0) {
    const hasSpecificMatch =
      queryMatches.matchedExpenseCount > 0 ||
      queryMatches.matchedIncomeCount > 0 ||
      queryMatches.matchedAccounts.length > 0 ||
      queryMatches.matchedBudgets.length > 0;

    if (hasSpecificMatch) {
      const parts: string[] = [];
      const suggestions: AppAssistantAction[] = [];

      if (queryMatches.matchedAccounts.length > 0) {
        const accLines = queryMatches.matchedAccounts
          .slice(0, 3)
          .map(
            (a) =>
              `${a.name}${a.isVault ? ' (Vault)' : ''}: ${formatAmount(
                a.nativeBalance,
                a.currency
              )}`
          );
        parts.push(`Matching accounts: ${accLines.join('; ')}.`);
        suggestions.push({
          id: `local_match_acc_${Date.now()}`,
          kind: 'navigate',
          targetTab: 'accounts',
          title: 'Open Accounts',
          summary: `${queryMatches.matchedAccounts.length} matching account${
            queryMatches.matchedAccounts.length === 1 ? '' : 's'
          }`,
          reason: 'Direct match to your query',
          actionLabel: 'Open Accounts',
        });
      }

      if (queryMatches.matchedBudgets.length > 0) {
        const bLines = queryMatches.matchedBudgets
          .slice(0, 3)
          .map(
            (b) =>
              `${b.name}: ${formatAmount(b.spent, b.currency)} of ${formatAmount(
                b.limit,
                b.currency
              )} (${Math.round(b.usagePercent)}%)`
          );
        parts.push(`Matching budgets: ${bLines.join('; ')}.`);
        suggestions.push({
          id: `local_match_bgt_${Date.now()}`,
          kind: 'navigate',
          targetTab: 'budgets',
          title: 'Open Budgets',
          summary: `${queryMatches.matchedBudgets.length} matching tracker${
            queryMatches.matchedBudgets.length === 1 ? '' : 's'
          }`,
          reason: 'Direct match to your query',
          actionLabel: 'Open Budgets',
        });
      }

      if (queryMatches.matchedExpenseCount > 0) {
        const latest = queryMatches.matchedExpenses[0];
        parts.push(
          `Found ${queryMatches.matchedExpenseCount} matching expense${
            queryMatches.matchedExpenseCount === 1 ? '' : 's'
          } totaling ${formatAmount(
            queryMatches.matchedExpenseTotal,
            currency
          )} (latest: ${latest.recipient} for ${formatAmount(
            latest.amount,
            currency
          )} on ${latest.date}).`
        );
        suggestions.push({
          id: `local_match_exp_${Date.now()}`,
          kind: 'navigate',
          targetTab: 'flexible_expenses',
          title: 'View Matching Expenses',
          summary: `${queryMatches.matchedExpenseCount} records · ${formatAmount(
            queryMatches.matchedExpenseTotal,
            currency
          )}`,
          reason: 'Direct match to your query',
          actionLabel: 'Open Expenses',
        });
      }

      if (queryMatches.matchedIncomeCount > 0) {
        const latestInc = queryMatches.matchedIncomes[0];
        parts.push(
          `Found ${queryMatches.matchedIncomeCount} matching income record${
            queryMatches.matchedIncomeCount === 1 ? '' : 's'
          } totaling ${formatAmount(
            queryMatches.matchedIncomeTotal,
            currency
          )} (latest: ${latestInc.source} on ${latestInc.date}).`
        );
      }

      return {
        reply: parts.join('\n'),
        suggestions: suggestions.slice(0, 3),
        followUpPrompts: intel.dynamicQuickPrompts.slice(0, 4),
      };
    }
  }

  // 1. Budgets and goals
  if (q.includes('budget') || q.includes('goal') || q.includes('limit')) {
    if (intel.evaluatedBudgets.length === 0) {
      return {
        reply:
          'You have no active budgets or goals configured yet. Open Budgets to create a spending limit or savings target.',
        suggestions: [
          {
            id: `local_nav_budgets_${Date.now()}`,
            kind: 'navigate',
            targetTab: 'budgets',
            title: 'Create a budget or goal',
            summary: 'Track spending limits and savings targets',
            reason: 'No active budgets found in database',
            actionLabel: 'Open Budgets',
          },
        ],
      };
    }

    const lines = intel.evaluatedBudgets.slice(0, 4).map((b) => {
      const pct = Math.round(b.usagePercentage);
      return `${b.budget.name}: ${formatAmount(b.spentAmount, b.budget.currency)} of ${formatAmount(
        b.budgetLimit,
        b.budget.currency
      )} (${pct}%).`;
    });

    return {
      reply: `You have ${intel.evaluatedBudgets.length} active budgets and goals (${totals.exceededBudgetsCount} at or over limit, ${totals.warningBudgetsCount} on watch).\n${lines.join('\n')}`,
      suggestions: [
        {
          id: `local_nav_budgets_${Date.now()}`,
          kind: 'navigate',
          targetTab: 'budgets',
          title: 'Review Budgets and Goals',
          summary: `${intel.evaluatedBudgets.length} active trackers`,
          reason: 'Live budget evaluation',
          actionLabel: 'Open Budgets',
        },
      ],
    };
  }

  // 2. Account balances and liquidity
  if (
    q.includes('account') ||
    q.includes('balance') ||
    q.includes('vault') ||
    q.includes('cash') ||
    q.includes('liquidity')
  ) {
    const topAccounts = intel.accountBalances
      .slice(0, 5)
      .map(
        (a) =>
          `${a.name}${a.isVault ? ' (Vault)' : ''}: ${formatAmount(a.nativeBalance, a.currency)}`
      )
      .join('\n');

    return {
      reply: `Operating cash is ${formatAmount(totals.operatingCash, currency)} and savings vaults hold ${formatAmount(
        totals.savingsVaults,
        currency
      )}.\n${topAccounts}`,
      suggestions: [
        {
          id: `local_nav_accounts_${Date.now()}`,
          kind: 'navigate',
          targetTab: 'accounts',
          title: 'Open Accounts and Vaults',
          summary: `${intel.accountBalances.length} active accounts`,
          reason: 'Inspect balances and transfer funds',
          actionLabel: 'Open Accounts',
        },
      ],
    };
  }

  // 3. Recurring occurrences and patterns
  if (
    q.includes('recur') ||
    q.includes('occur') ||
    q.includes('pattern') ||
    q.includes('frequent') ||
    q.includes('habit')
  ) {
    if (intel.recurringOccurrences.length === 0) {
      return {
        reply:
          'No repeating transaction patterns have been detected yet. As you record more entries, recurring expenses and income cadences will appear here automatically.',
        suggestions: [],
      };
    }

    const lines = intel.recurringOccurrences.slice(0, 4).map((o) => {
      const cadence = formatCadenceLabel(o.averageIntervalDays);
      return `${o.label} (${o.kind}): ${o.count} times, avg ${formatAmount(
        o.averageAmount,
        currency
      )}, ${cadence.toLowerCase()}, last on ${o.lastDateFormatted}.`;
    });

    const firstExp = intel.recurringOccurrences.find((o) => o.kind === 'expense');
    const suggestions: AppAssistantAction[] = firstExp
      ? [
          {
            id: `local_rec_occ_${Date.now()}`,
            kind: 'record_expense',
            title: `Record ${firstExp.label}`,
            summary: `${formatAmount(firstExp.averageAmount, currency)} · ${
              firstExp.subcategory || firstExp.category
            }`,
            reason: `Detected ${firstExp.count} occurrences`,
            actionLabel: 'Record',
            expenseDraft: {
              recipient: firstExp.label,
              category: firstExp.category,
              subcategory: firstExp.subcategory || firstExp.category,
              amount: firstExp.averageAmount,
              date: intel.todayStr,
              accountId: firstExp.accountId,
            },
          },
        ]
      : [];

    return {
      reply: `Top detected occurrences in your database:\n${lines.join('\n')}`,
      suggestions,
    };
  }

  // 4. Spending, expenses, top categories
  if (
    q.includes('spend') ||
    q.includes('expense') ||
    q.includes('cost') ||
    q.includes('where') ||
    q.includes('category')
  ) {
    const topLines = intel.topCategories
      .slice(0, 4)
      .map(
        (c) =>
          `${c.category}: ${formatAmount(c.amount, currency)} (${c.sharePercent}%, ${c.count} records).`
      )
      .join('\n');

    return {
      reply: `Total recorded expenses are ${formatAmount(
        totals.totalExpenses,
        currency
      )}, with ${formatAmount(totals.recent30DayExpenses, currency)} in the last 30 days.\n${
        topLines || 'No categorized expenses recorded yet.'
      }`,
      suggestions: [
        {
          id: `local_nav_analytics_${Date.now()}`,
          kind: 'navigate',
          targetTab: 'analytics',
          title: 'Open Analytics',
          summary: 'Inspect category and account spending trends',
          reason: 'Detailed spend breakdown',
          actionLabel: 'Open Analytics',
        },
      ],
    };
  }

  // 5. Deductions and savings rate
  if (q.includes('deduction') || q.includes('saving') || q.includes('rate') || q.includes('income')) {
    return {
      reply: `Total recorded income is ${formatAmount(
        totals.totalIncome,
        currency
      )} (${formatAmount(totals.recent30DayIncome, currency)} in the last 30 days). Savings vaults hold ${formatAmount(
        totals.savingsVaults,
        currency
      )} with a ${totals.savingsRatePercent}% allocation rate for ${intel.currentQuarter}.`,
      suggestions: actionableSuggestions.slice(0, 2).map((s) => ({
        ...s,
        actionLabel: 'Record',
      })),
    };
  }

  // 6. How-to / App guidance
  if (
    q.includes('how') ||
    q.includes('import') ||
    q.includes('drive') ||
    q.includes('rename') ||
    q.includes('setting') ||
    q.includes('guide')
  ) {
    return {
      reply:
        'You can manage categories, subcategories, Google Drive alignment, file imports, deduction rules, and biometric lock in Settings. Use Quick Record for fast income, expense, and transfer entries.',
      suggestions: [
        {
          id: `local_nav_settings_${Date.now()}`,
          kind: 'navigate',
          targetTab: 'settings',
          title: 'Open Settings',
          summary: 'Categories, imports, Drive alignment, and rules',
          reason: 'App configuration and tools',
          actionLabel: 'Open Settings',
        },
      ],
    };
  }

  // 7. Default concise ledger brief
  const alertNote =
    totals.exceededBudgetsCount > 0
      ? ` ${totals.exceededBudgetsCount} budget${totals.exceededBudgetsCount === 1 ? ' is' : 's are'} at or over limit.`
      : '';
  const topCatNote =
    intel.topCategories.length > 0
      ? ` Top spend is ${intel.topCategories[0].category} (${intel.topCategories[0].sharePercent}%).`
      : '';

  return {
    reply: `Ledger brief for ${intel.currentQuarter}: Operating cash is ${formatAmount(
      totals.operatingCash,
      currency
    )}, savings vaults hold ${formatAmount(
      totals.savingsVaults,
      currency
    )}, and 30-day spend is ${formatAmount(
      totals.recent30DayExpenses,
      currency
    )}.${topCatNote}${alertNote}`,
    suggestions: intel.insights
      .map((i) => i.action)
      .filter((a): a is AppAssistantAction => Boolean(a))
      .slice(0, 2),
  };
}
