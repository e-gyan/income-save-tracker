import {
  AppAssistantIntelligence,
  QueryMatchedRecords,
  isOutOfAppContextQuery,
} from './appAssistantIntelligence.ts';
import { formatAmount } from './calculations.ts';

export type AssistantSkillId =
  | 'cashflow-and-runway-audit'
  | 'affordability-and-budget-guard'
  | 'fx-and-multicurrency-advisor'
  | 'savings-vaults-and-earnings'
  | 'spending-and-recurring-optimizer'
  | 'record-and-deduction-automation'
  | 'app-navigation-and-workflows';

export interface AssistantSkillCatalogEntry {
  id: AssistantSkillId;
  title: string;
  description: string;
}

export interface ActivatedAssistantSkill {
  id: AssistantSkillId;
  title: string;
  description: string;
  instructions: string;
  groundedMetrics: Record<string, unknown>;
}

export interface ProgressiveSkillActivation {
  outOfContext: boolean;
  catalog: AssistantSkillCatalogEntry[];
  activatedSkills: ActivatedAssistantSkill[];
}

interface InternalSkillDefinition extends AssistantSkillCatalogEntry {
  keywords: string[];
  buildPlaybook: (
    query: string,
    intel: AppAssistantIntelligence,
    queryMatches?: QueryMatchedRecords
  ) => {
    instructions: string;
    groundedMetrics: Record<string, unknown>;
  };
}

function round2(val: number): number {
  return Math.round((Number(val) || 0) * 100) / 100;
}

const SKILL_DEFINITIONS: InternalSkillDefinition[] = [
  {
    id: 'affordability-and-budget-guard',
    title: 'Affordability and Budget Guard',
    description:
      'Stress-tests planned purchases against operating cash, active budget limits, days remaining, and savings vaults.',
    keywords: [
      'afford',
      'buy',
      'purchase',
      'budget',
      'budgets',
      'limit',
      'limits',
      'headroom',
      'overdraft',
      'can i spend',
      'if i spend',
      'goal',
      'goals',
    ],
    buildPlaybook: (query, intel) => {
      const amountMatch = query.replace(/,/g, '').match(/(\d+(?:\.\d{1,2})?)/);
      const parsedAmount = amountMatch ? Number(amountMatch[1]) : null;
      const operatingCash = intel.totals.operatingCash;
      const savingsVaults = intel.totals.savingsVaults;
      const remainingIfSpent =
        parsedAmount !== null ? round2(operatingCash - parsedAmount) : null;
      const pctOfOperating =
        parsedAmount !== null && operatingCash > 0
          ? round2((parsedAmount / operatingCash) * 100)
          : null;

      return {
        instructions: [
          'SKILL PROCEDURE (Affordability and Budget Guard):',
          '1. Compare any requested spend amount directly against operatingCash first, then note savingsVaults separately.',
          '2. Check active budgets for exceeded, at_limit, or warning statuses and report exact remaining allowance and days left.',
          '3. Give a clear verdict (Yes, Caution, or Not from operating cash) with exact remaining cash figures.',
          '4. Attach a navigate suggestion to budgets or accounts when the user should inspect limits or balances.',
        ].join('\n'),
        groundedMetrics: {
          parsedSpendAmount: parsedAmount,
          currency: intel.currency,
          operatingCash,
          savingsVaults,
          remainingOperatingCashIfSpent: remainingIfSpent,
          percentOfOperatingCash: pctOfOperating,
          activeBudgetsCount: intel.totals.activeBudgetsCount,
          exceededBudgetsCount: intel.totals.exceededBudgetsCount,
          warningBudgetsCount: intel.totals.warningBudgetsCount,
          tightestBudgets: intel.evaluatedBudgets.slice(0, 5).map((b) => ({
            name: b.budget.name,
            spent: b.spentAmount,
            limit: b.budgetLimit,
            remaining: b.residualAmount,
            currency: b.budget.currency,
            usagePercent: round2(b.usagePercentage),
            status: b.status,
            daysRemaining: b.periodWindow.daysRemaining,
          })),
        },
      };
    },
  },
  {
    id: 'fx-and-multicurrency-advisor',
    title: 'FX and Multi-Currency Advisor',
    description:
      'Evaluates multi-currency exposure, Bank of Ghana vs. Live Market FX settings, and custom forex rate dealings.',
    keywords: [
      'fx',
      'forex',
      'currency',
      'currencies',
      'exchange',
      'rate',
      'rates',
      'bank of ghana',
      'bog',
      'usd',
      'eur',
      'gbp',
      'ghs',
      'conversion',
      'foreign',
    ],
    buildPlaybook: (_query, intel) => {
      const foreignAccounts = intel.accountBalances.filter(
        (a) => a.currency.toUpperCase() !== intel.currency.toUpperCase()
      );
      return {
        instructions: [
          'SKILL PROCEDURE (FX and Multi-Currency Advisor):',
          '1. State the active base currency and active automatic FX provider (Bank of Ghana or Live Market).',
          '2. List any foreign-currency accounts with their native and base balances.',
          '3. Explain how to switch the default provider in Settings (Automatic FX Rate Source) and how to toggle Custom Rate on any cross-currency account, transfer, income, or expense (foreign to base or base to foreign).',
          '4. Offer a navigate suggestion to settings or analytics (Multi-Currency and FX Exposure).',
        ].join('\n'),
        groundedMetrics: {
          baseCurrency: intel.currency,
          activeFxRateSource: String(intel.aiContext.fxRateSource || 'Live Market'),
          foreignAccountsCount: foreignAccounts.length,
          foreignAccounts: foreignAccounts.slice(0, 8),
        },
      };
    },
  },
  {
    id: 'cashflow-and-runway-audit',
    title: 'Cash Flow and Runway Audit',
    description:
      'Audits 6-month income vs. expense trends, monthly burn velocity, net cash flow, and operating runway.',
    keywords: [
      'cash',
      'cashflow',
      'cash flow',
      'runway',
      'burn',
      'trend',
      'trends',
      'month',
      'monthly',
      'quarter',
      'net',
      'health',
      'brief',
      'summary',
      'overview',
      'liquidity',
      'balance',
      'balances',
      'account',
      'accounts',
    ],
    buildPlaybook: (_query, intel) => {
      const net30 = round2(
        intel.totals.recent30DayIncome - intel.totals.recent30DayExpenses
      );
      const runwayMonths =
        intel.totals.recent30DayExpenses > 0
          ? round2(intel.totals.operatingCash / intel.totals.recent30DayExpenses)
          : null;
      return {
        instructions: [
          'SKILL PROCEDURE (Cash Flow and Runway Audit):',
          '1. Report operating cash, savings vaults, total balance, and 30-day net cash flow clearly.',
          '2. Highlight operating cash runway in months when 30-day expenses are above zero, and reference 6-month trend shifts.',
          '3. Point out the largest operating or vault balances without inventing unrecorded entries.',
          '4. Offer a navigate suggestion to analytics or accounts for deeper inspection.',
        ].join('\n'),
        groundedMetrics: {
          currency: intel.currency,
          operatingCash: intel.totals.operatingCash,
          savingsVaults: intel.totals.savingsVaults,
          totalBalance: intel.totals.totalBalance,
          recent30DayIncome: intel.totals.recent30DayIncome,
          recent30DayExpenses: intel.totals.recent30DayExpenses,
          net30DayCashFlow: net30,
          operatingRunwayMonths: runwayMonths,
          monthlyTrend: intel.aiContext.monthlyTrend || [],
          topAccounts: intel.accountBalances.slice(0, 6),
        },
      };
    },
  },
  {
    id: 'savings-vaults-and-earnings',
    title: 'Savings Vaults and Earnings',
    description:
      'Reviews savings vault balances, allocation rate, deployed causes, credited earnings, and Group Credit/Debit workflows.',
    keywords: [
      'saving',
      'savings',
      'vault',
      'vaults',
      'pillar',
      'earnings',
      'interest',
      'principal',
      'credit',
      'debit',
      'cause',
      'bond',
      'investment',
      'invest',
    ],
    buildPlaybook: (_query, intel) => {
      const vaults = intel.accountBalances.filter((a) => a.isVault);
      return {
        instructions: [
          'SKILL PROCEDURE (Savings Vaults and Earnings):',
          '1. Report total savings vault liquidity, current quarterly allocation rate, deployed causes total, and credited earnings total.',
          '2. Summarize individual vault balances cleanly.',
          '3. Explain that Debit Vault defaults to Investment and Savings Plans while Credit Vault uses Settings Income Sources (default Financial Earnings) and Sources / Origins, and supports Group Credit with optional interest earnings.',
          '4. Offer a navigate suggestion to accounts.',
        ].join('\n'),
        groundedMetrics: {
          currency: intel.currency,
          currentQuarter: intel.currentQuarter,
          savingsVaultsTotal: intel.totals.savingsVaults,
          savingsRatePercent: intel.totals.savingsRatePercent,
          vaultDeployedTotal: (intel.aiContext.totals as any)?.vaultDeployedTotal ?? 0,
          vaultEarnedTotal: (intel.aiContext.totals as any)?.vaultEarnedTotal ?? 0,
          vaultCount: vaults.length,
          vaults: vaults.slice(0, 8),
        },
      };
    },
  },
  {
    id: 'spending-and-recurring-optimizer',
    title: 'Spending and Recurring Optimizer',
    description:
      'Pinpoints top expense categories, recurring subscriptions or bills, and concrete savings trim scenarios.',
    keywords: [
      'spend',
      'spending',
      'spent',
      'expense',
      'expenses',
      'cost',
      'category',
      'categories',
      'subcategory',
      'cut',
      'reduce',
      'optimize',
      'save more',
      'recur',
      'recurring',
      'occur',
      'occurrence',
      'pattern',
      'subscription',
      'frequent',
      'habit',
    ],
    buildPlaybook: (_query, intel, queryMatches) => {
      const topCat = intel.topCategories[0];
      const trim15Savings = topCat ? round2(topCat.amount * 0.15) : 0;
      return {
        instructions: [
          'SKILL PROCEDURE (Spending and Recurring Optimizer):',
          '1. Answer with exact totals from queryMatches first if the user named a specific category, subcategory, or merchant.',
          '2. Identify the top spending categories and recurring expense cadences.',
          '3. Provide one concrete optimization calculation (such as a 15% reduction in the leading category) using exact figures.',
          '4. Attach a navigate suggestion to analytics or flexible_expenses, or record_expense when relevant.',
        ].join('\n'),
        groundedMetrics: {
          currency: intel.currency,
          totalExpenses: intel.totals.totalExpenses,
          recent30DayExpenses: intel.totals.recent30DayExpenses,
          topCategories: intel.topCategories.slice(0, 5),
          topSubcategories: intel.topSubcategories.slice(0, 5),
          estimated15PctTopCategoryTrim: trim15Savings,
          recurringExpenses: intel.recurringOccurrences
            .filter((o) => o.kind === 'expense')
            .slice(0, 6),
          matchedExpenseCount: queryMatches?.matchedExpenseCount ?? 0,
          matchedExpenseTotal: queryMatches?.matchedExpenseTotal ?? 0,
        },
      };
    },
  },
  {
    id: 'record-and-deduction-automation',
    title: 'Record and Deduction Automation',
    description:
      'Assists with income logging, defined deduction rules, quarterly rates, and one-click ledger recording.',
    keywords: [
      'record',
      'log',
      'add',
      'deduction',
      'deductions',
      'income',
      'salary',
      'rule',
      'rules',
      'split',
      'automate',
      'tithe',
      'tax',
    ],
    buildPlaybook: (_query, intel) => {
      return {
        instructions: [
          'SKILL PROCEDURE (Record and Deduction Automation):',
          '1. Reference defined deductions and learned recurring income or expense patterns from the live ledger.',
          '2. When the user wants to log a recurring entry or create a rule, return structured suggestions using record_expense, record_income, or apply_deduction_rule.',
          '3. Keep amounts and categories grounded strictly in existing ledger records or values specified by the user.',
        ].join('\n'),
        groundedMetrics: {
          currency: intel.currency,
          currentQuarter: intel.currentQuarter,
          totalIncome: intel.totals.totalIncome,
          recent30DayIncome: intel.totals.recent30DayIncome,
          definedDeductions: intel.aiContext.definedDeductions || [],
          learnedDeductionPatterns: intel.aiContext.learnedDeductionPatterns || [],
          recurringIncomes: intel.recurringOccurrences
            .filter((o) => o.kind === 'income')
            .slice(0, 4),
        },
      };
    },
  },
  {
    id: 'app-navigation-and-workflows',
    title: 'App Navigation and Workflows',
    description:
      'Guides users step by step to any Save N Know feature, report, setting, icon editor, import, or Drive alignment tool.',
    keywords: [
      'how',
      'where',
      'find',
      'guide',
      'setting',
      'settings',
      'icon',
      'icons',
      'color',
      'rename',
      'edit',
      'import',
      'export',
      'drive',
      'biometric',
      'lock',
      'date filter',
      'today',
      'analytics',
      'menu',
    ],
    buildPlaybook: (_query, intel) => {
      return {
        instructions: [
          'SKILL PROCEDURE (App Navigation and Workflows):',
          '1. Give a brief, exact navigation path using appWorkflowGuide so the user reaches the exact screen in 1 to 2 taps.',
          '2. Always include a matching navigate suggestion with the correct targetTab.',
          '3. Mention any relevant live counts (for example active budgets, accounts, or active FX provider) so guidance feels tailored.',
        ].join('\n'),
        groundedMetrics: {
          activeScreen: intel.aiContext.activeScreen,
          appWorkflowGuide: intel.aiContext.appWorkflowGuide || {},
          fxRateSource: intel.aiContext.fxRateSource,
        },
      };
    },
  },
];

export const APP_ASSISTANT_SKILL_CATALOG: AssistantSkillCatalogEntry[] =
  SKILL_DEFINITIONS.map(({ id, title, description }) => ({
    id,
    title,
    description,
  }));

/**
 * Progressive skill loader for the Save N Know App Assistant.
 * Keeps only the lightweight catalog always loaded and activates 1 to 2 deep skill
 * playbooks on demand based on the user's natural-language prompt and live records.
 */
export function activateAppAssistantSkills(
  query: string,
  intel: AppAssistantIntelligence,
  queryMatches?: QueryMatchedRecords
): ProgressiveSkillActivation {
  if (isOutOfAppContextQuery(query, intel, queryMatches)) {
    return {
      outOfContext: true,
      catalog: APP_ASSISTANT_SKILL_CATALOG,
      activatedSkills: [],
    };
  }

  const lower = (query || '').toLowerCase();
  const scored: { def: InternalSkillDefinition; score: number }[] = [];

  for (const def of SKILL_DEFINITIONS) {
    let score = 0;
    for (const kw of def.keywords) {
      if (kw.includes(' ')) {
        if (lower.includes(kw)) score += 3;
      } else if (kw.length <= 3) {
        const re = new RegExp(`\\b${kw}\\b`, 'i');
        if (re.test(lower)) score += 2;
      } else if (lower.includes(kw)) {
        score += 2;
      }
    }

    // Boost relevant skills based on live queryMatches entities
    if (queryMatches) {
      if (
        def.id === 'affordability-and-budget-guard' &&
        queryMatches.matchedBudgets.length > 0
      ) {
        score += 3;
      }
      if (
        def.id === 'spending-and-recurring-optimizer' &&
        queryMatches.matchedExpenseCount > 0
      ) {
        score += 3;
      }
      if (
        def.id === 'cashflow-and-runway-audit' &&
        queryMatches.matchedAccounts.length > 0
      ) {
        score += 2;
      }
      if (
        def.id === 'record-and-deduction-automation' &&
        queryMatches.matchedIncomeCount > 0
      ) {
        score += 2;
      }
    }

    if (score > 0) {
      scored.push({ def, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);

  // Default to Cash Flow and Runway Audit if prompt is in-context (e.g., greeting or general status)
  const chosenDefs =
    scored.length > 0
      ? scored.slice(0, 2).map((s) => s.def)
      : [SKILL_DEFINITIONS.find((d) => d.id === 'cashflow-and-runway-audit')!];

  const activatedSkills: ActivatedAssistantSkill[] = chosenDefs.map((def) => {
    const playbook = def.buildPlaybook(query, intel, queryMatches);
    return {
      id: def.id,
      title: def.title,
      description: def.description,
      instructions: playbook.instructions,
      groundedMetrics: playbook.groundedMetrics,
    };
  });

  return {
    outOfContext: false,
    catalog: APP_ASSISTANT_SKILL_CATALOG,
    activatedSkills,
  };
}

export function formatSkillSummaryPreview(
  skill: ActivatedAssistantSkill,
  currency: string
): string {
  const m = skill.groundedMetrics;
  if (skill.id === 'cashflow-and-runway-audit') {
    return `Operating ${formatAmount(Number(m.operatingCash) || 0, currency)}`;
  }
  if (skill.id === 'affordability-and-budget-guard') {
    return `${Number(m.activeBudgetsCount) || 0} active budgets`;
  }
  if (skill.id === 'fx-and-multicurrency-advisor') {
    return String(m.activeFxRateSource || 'Live Market');
  }
  if (skill.id === 'savings-vaults-and-earnings') {
    return `Vaults ${formatAmount(Number(m.savingsVaultsTotal) || 0, currency)}`;
  }
  return skill.title;
}
