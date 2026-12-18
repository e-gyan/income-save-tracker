import React, { useState, useEffect, useMemo, useDeferredValue } from 'react';
import {
  FinancialAccount,
  AccountTransfer,
  IncomeReceipt,
  FlexibleExpense,
  UserSettings,
  ExpenseCategoryPreference,
} from '../types/finance.ts';
import {
  calculateAccountSummaries,
  formatAmount,
  getEffectiveIncomeDeductions,
  getIncomeDeductionExpenses,
  getSavingsSplitTransfers,
  isSavingsDeduction,
  computeSavingsBreakdownForDeduction,
  getEffectiveSavingsPillars,
  isSavingsVaultAccount,
  isAccountVirtual,
  getNonVirtualOperatingAccounts,
  resolveAttachedMainAccountId,
  getVaultCleanName,
  getEffectiveNetTransferAccountId,
  resolveValidAccountId,
  getIncomeNativeGross,
  formatAccountCardBalanceByMode,
  resolveIntuitiveSubcategoryColor,
  DEFAULT_ACCOUNT_TYPES,
  DEFAULT_INCOME_SOURCES,
  DEFAULT_INCOME_ORIGINS,
} from '../lib/calculations.ts';
import {
  SUPPORTED_CURRENCIES,
  fetchMarketExchangeRates,
  getInitialFxSnapshot,
  convertCurrency2dp,
  convertWithManualOrAutoRate,
  getExchangeRate,
  roundTo2Decimals,
  format2PointFloat,
  getAccountCurrency,
  convertBaseToAccountCurrency,
  getAccountNativeBalance,
  MarketFxSnapshot,
} from '../lib/currencyService.ts';
import { getColorThemeConfig } from '../lib/colorThemes.ts';
import { ActiveTab } from './Navigation.tsx';
import { ConfirmDeleteModal } from './ConfirmDeleteModal.tsx';
import { ModalPortal } from './ModalPortal.tsx';
import { FxRateSelector } from './FxRateSelector.tsx';
import {
  RecordCard,
  ExpenseDetailPopupModal,
  TransferDetailPopupModal,
  IncomeDetailPopupModal,
} from './RecordCard.tsx';
import {
  formatDateDDMMYYYY,
  formatDateTimeDDMMYYYY,
  sortRecordsByArrivalTime,
  groupRecordsByPeriod,
  RecordGroupPeriod,
  TimeRangePreset,
  isDateInPreset,
} from '../lib/dateFilters.ts';
import {
  buildManualTransferSavingsVaultPlan,
  requestBackendManualTransferAutomation,
  plannedVaultDebitToExpensePayload,
  PlannedSavingsVaultDebit,
} from '../lib/deductionIntelligence.ts';

interface AccountsViewProps {
  accounts: FinancialAccount[];
  transfers: AccountTransfer[];
  incomes: IncomeReceipt[];
  expenses: FlexibleExpense[];
  settings: UserSettings;
  currency: string;
  onAddAccount: (
    account: Omit<FinancialAccount, 'id' | 'createdAt' | 'updatedAt'>
  ) => Promise<void>;
  onUpdateAccount: (account: FinancialAccount) => Promise<void>;
  onDeleteAccount: (id: string) => Promise<void>;
  onAddTransfer: (
    transfer: Omit<AccountTransfer, 'id' | 'createdAt'>
  ) => Promise<void>;
  onAddTransfers?: (
    transfers: Omit<AccountTransfer, 'id' | 'createdAt'>[]
  ) => Promise<void>;
  onDeleteTransfer: (id: string) => Promise<void>;
  onUpdateIncome?: (receipt: IncomeReceipt) => Promise<void>;
  onAddExpenses?: (
    items: Omit<FlexibleExpense, 'id' | 'createdAt' | 'userId'>[]
  ) => Promise<void>;
  onDeleteExpense?: (id: string) => Promise<void>;
  onUpdateExpense?: (expense: FlexibleExpense) => Promise<void>;
  onEditExpense?: (expense: FlexibleExpense) => void;
  onSaveSettings?: (settings: UserSettings) => Promise<void>;
  onNavigateToTab?: (tab: ActiveTab) => void;
  openTransferTrigger?: number;
}

const CAUSE_PRESETS: string[] = [];

const ADD_NEW_TYPE_VALUE = '__ADD_NEW_ACCOUNT_TYPE__';

export const AccountsView: React.FC<AccountsViewProps> = ({
  accounts,
  transfers,
  incomes,
  expenses,
  settings,
  currency,
  onAddAccount,
  onUpdateAccount,
  onDeleteAccount,
  onAddTransfer,
  onAddTransfers,
  onDeleteTransfer,
  onUpdateIncome,
  onAddExpenses,
  onDeleteExpense,
  onEditExpense,
  onSaveSettings,
  onNavigateToTab,
  openTransferTrigger,
}) => {
  const themeConfig = useMemo(
    () => getColorThemeConfig(settings.colorTheme),
    [settings.colorTheme]
  );

  const accountColorSwatches = useMemo(
    () =>
      themeConfig.chartPalette.slice(0, 6).map((hex, i) => ({
        label: `Tone ${i + 1}`,
        value: hex,
      })),
    [themeConfig]
  );

  const [customSavedTypes, setCustomSavedTypes] = useState<string[]>([]);

  const accountTypeOptions = useMemo(() => {
    const set = new Set<string>(DEFAULT_ACCOUNT_TYPES);
    if (settings.accountTypes) {
      for (const t of settings.accountTypes) {
        if (t && t.trim()) set.add(t.trim());
      }
    }
    for (const t of customSavedTypes) {
      if (t && t.trim()) set.add(t.trim());
    }
    for (const acc of accounts) {
      if (acc.type && acc.type.trim()) set.add(acc.type.trim());
    }
    return Array.from(set);
  }, [settings.accountTypes, customSavedTypes, accounts]);

  const persistNewAccountTypeOption = async (newTypeRaw: string) => {
    const trimmed = newTypeRaw.trim();
    if (!trimmed) return '';
    if (!accountTypeOptions.includes(trimmed)) {
      const nextTypes = [...accountTypeOptions, trimmed];
      setCustomSavedTypes((prev) =>
        prev.includes(trimmed) ? prev : [...prev, trimmed]
      );
      if (onSaveSettings) {
        await onSaveSettings({
          ...settings,
          accountTypes: nextTypes,
          updatedAt: new Date().toISOString(),
        });
      }
    }
    return trimmed;
  };

  // Collapsible states for Create Account form, Operating Accounts, and Savings Vaults (all collapsed by default)
  const [isCreateAccountCollapsed, setIsCreateAccountCollapsed] = useState(true);
  const [isOperatingAccountsCollapsed, setIsOperatingAccountsCollapsed] = useState(true);
  const [isSavingsVaultsCollapsed, setIsSavingsVaultsCollapsed] = useState(true);

  // Account creation form state
  const [name, setName] = useState('');
  const [institution, setInstitution] = useState('');
  const [type, setType] = useState('');
  const [isAddingCreateType, setIsAddingCreateType] = useState(false);
  const [newCreateTypeInput, setNewCreateTypeInput] = useState('');
  const [accountCurrency, setAccountCurrency] = useState<string>(currency || 'GHS');
  const [initialBalance, setInitialBalance] = useState('0');
  const [description, setDescription] = useState('');
  const [color, setColor] = useState(themeConfig.primary);
  const [isDefaultDeposit, setIsDefaultDeposit] = useState(false);
  const [isVirtual, setIsVirtual] = useState(false);
  const [attachedMainAccountId, setAttachedMainAccountId] = useState('');
  const [isSubmittingAccount, setIsSubmittingAccount] = useState(false);
  const [createRateMode, setCreateRateMode] = useState<'auto' | 'custom'>('auto');
  const [createCustomRate, setCreateCustomRate] = useState('');
  const [editRateMode, setEditRateMode] = useState<'auto' | 'custom'>('auto');
  const [editCustomRate, setEditCustomRate] = useState('');
  const [transferRateMode, setTransferRateMode] = useState<'auto' | 'custom'>('auto');
  const [transferCustomRate, setTransferCustomRate] = useState('');
  const [causeRateMode, setCauseRateMode] = useState<'auto' | 'custom'>('auto');
  const [causeCustomRate, setCauseCustomRate] = useState('');

  // Real-time Exchange Rates state (Live Market or Bank of Ghana)
  const [fxSnapshot, setFxSnapshot] = useState<MarketFxSnapshot>(() =>
    getInitialFxSnapshot(currency, settings.fxRateSource)
  );

  useEffect(() => {
    setAccountCurrency(currency || 'GHS');
    fetchMarketExchangeRates(currency, settings.fxRateSource).then((snap) => {
      setFxSnapshot(snap);
    });
  }, [currency, settings.fxRateSource]);

  // Pop-Up Account History Modal State
  const [historyModalAccountId, setHistoryModalAccountId] = useState<string | null>(
    null
  );
  const [historyGroupBy, setHistoryGroupBy] = useState<RecordGroupPeriod>('none');
  const [historyTypeFilter, setHistoryTypeFilter] = useState<
    'all' | 'income' | 'expenses' | 'transfers' | 'credits' | 'debits'
  >('all');
  const [historyDatePreset, setHistoryDatePreset] =
    useState<TimeRangePreset>('all');
  const [historySearchTerm, setHistorySearchTerm] = useState('');
  const deferredHistorySearch = useDeferredValue(historySearchTerm);
  const [historyVisibleLimit, setHistoryVisibleLimit] = useState(40);
  const [selectedPopupIncome, setSelectedPopupIncome] =
    useState<IncomeReceipt | null>(null);
  const [selectedPopupExpense, setSelectedPopupExpense] =
    useState<FlexibleExpense | null>(null);
  const [selectedPopupTransfer, setSelectedPopupTransfer] =
    useState<AccountTransfer | null>(null);

  useEffect(() => {
    setHistoryVisibleLimit(40);
  }, [
    historyModalAccountId,
    historyGroupBy,
    historyTypeFilter,
    historyDatePreset,
    deferredHistorySearch,
  ]);

  useEffect(() => {
    setHistoryTypeFilter('all');
    setHistoryDatePreset('all');
    setHistorySearchTerm('');
  }, [historyModalAccountId]);

  const accountByIdMap = useMemo(() => {
    const map = new Map<string, FinancialAccount>();
    for (const acc of accounts) {
      map.set(acc.id, acc);
    }
    return map;
  }, [accounts]);

  // Editing Account Pop-up Modal State
  const [editingAccount, setEditingAccount] = useState<FinancialAccount | null>(null);
  const [editAccountCurrency, setEditAccountCurrency] = useState<string>(
    currency || 'GHS'
  );
  const [editInitialBalanceStr, setEditInitialBalanceStr] = useState('0');
  const [isAddingEditType, setIsAddingEditType] = useState(false);
  const [newEditTypeInput, setNewEditTypeInput] = useState('');
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  // Debit / Credit Savings Vault for Cause Modal State
  const [creditVaultAccount, setCreditVaultAccount] =
    useState<FinancialAccount | null>(null);
  const [vaultModalMode, setVaultModalMode] = useState<'debit' | 'credit'>('debit');
  const [creditScopeMode, setCreditScopeMode] = useState<'single' | 'group'>('single');
  const [selectedDebitInstanceId, setSelectedDebitInstanceId] = useState<string>('');
  const [selectedGroupDebitIds, setSelectedGroupDebitIds] = useState<string[]>([]);
  const [causeDate, setCauseDate] = useState(
    () => new Date().toISOString().split('T')[0]
  );
  const [causeRecipient, setCauseRecipient] = useState('');
  const [causeCategory, setCauseCategory] = useState('');
  const [causeSubcategory, setCauseSubcategory] = useState('');
  const [causeCurrency, setCauseCurrency] = useState<string>(currency || 'GHS');
  const [causeAmount, setCauseAmount] = useState('');
  const [hasCauseEarnings, setHasCauseEarnings] = useState(false);
  const [causeEarningsAmount, setCauseEarningsAmount] = useState('');
  const [causeNotes, setCauseNotes] = useState('');
  const [isSubmittingCause, setIsSubmittingCause] = useState(false);

  // Delete / Revert Confirmation Modal State
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    message: string;
    confirmLabel?: string;
    onConfirmAction: () => void;
  } | null>(null);

  // Transfer Modal / Drawer State
  const [isTransferOpen, setIsTransferOpen] = useState(false);

  useEffect(() => {
    if (openTransferTrigger && openTransferTrigger > 0) {
      setIsTransferOpen(true);
    }
  }, [openTransferTrigger]);
  const [transferSourceId, setTransferSourceId] = useState('');
  const [transferDestId, setTransferDestId] = useState('');
  const [transferAmount, setTransferAmount] = useState('');
  const [transferDate, setTransferDate] = useState(
    () => new Date().toISOString().split('T')[0]
  );
  const [transferDesc, setTransferDesc] = useState('');
  const [transferToSavingsVaults, setTransferToSavingsVaults] = useState(false);
  const [applyTransferVaultDebits, setApplyTransferVaultDebits] = useState(true);
  const [excludedTransferDistVaultIds, setExcludedTransferDistVaultIds] = useState<string[]>([]);
  const [excludedTransferDebitVaultIds, setExcludedTransferDebitVaultIds] = useState<string[]>([]);
  const [transferDebitEdits, setTransferDebitEdits] = useState<
    Record<
      string,
      {
        enabledCustom?: boolean;
        recipient?: string;
        category?: string;
        subcategory?: string;
        amountStr?: string;
        notes?: string;
      }
    >
  >({});
  const [editingTransferVaultDebitId, setEditingTransferVaultDebitId] = useState<string | null>(null);
  const [isSubmittingTransfer, setIsSubmittingTransfer] = useState(false);

  // Available To-Accounts: excludes the selected From-Account
  const availableDestinationAccounts = useMemo(
    () => accounts.filter((a) => a.id !== transferSourceId),
    [accounts, transferSourceId]
  );

  const effectiveTransferDestId = useMemo(() => {
    if (
      transferDestId &&
      transferDestId !== transferSourceId &&
      availableDestinationAccounts.some((a) => a.id === transferDestId)
    ) {
      return transferDestId;
    }
    return availableDestinationAccounts[0]?.id || '';
  }, [transferDestId, transferSourceId, availableDestinationAccounts]);

  const { summaries } = useMemo(
    () =>
      calculateAccountSummaries(
        accounts,
        incomes,
        expenses,
        settings,
        transfers,
        fxSnapshot
      ),
    [accounts, incomes, expenses, settings, transfers, fxSnapshot]
  );

  const effectivePillars = useMemo(
    () => getEffectiveSavingsPillars(settings),
    [settings]
  );

  const operatingSummaries = useMemo(
    () => summaries.filter((s) => !isSavingsVaultAccount(s.account, settings)),
    [summaries, settings]
  );

  const savingsSummaries = useMemo(
    () => summaries.filter((s) => isSavingsVaultAccount(s.account, settings)),
    [summaries, settings]
  );

  const operatingAccounts = useMemo(
    () => accounts.filter((a) => !isSavingsVaultAccount(a, settings)),
    [accounts, settings]
  );

  const nonVirtualMainAccounts = useMemo(
    () => getNonVirtualOperatingAccounts(accounts, settings),
    [accounts, settings]
  );

  const defaultAccount =
    nonVirtualMainAccounts.find((a) => a.isDefaultDeposit) ||
    nonVirtualMainAccounts[0] ||
    operatingAccounts.find((a) => a.isDefaultDeposit) ||
    operatingAccounts[0] ||
    accounts[0];

  const categoryPreferences: ExpenseCategoryPreference[] = useMemo(
    () => settings.expenseCategoryPreferences || [],
    [settings.expenseCategoryPreferences]
  );

  // Default Debit category: "Investment and Savings Plans" (matched from Settings or explicit default)
  const defaultDebitCategoryName: string = useMemo(() => {
    const matched = categoryPreferences.find((c) => {
      const norm = c.name.toLowerCase().replace(/&/g, ' and ').replace(/\s+/g, ' ').trim();
      return (
        norm === 'investment and savings plans' ||
        (norm.includes('investment') && norm.includes('saving'))
      );
    });
    return matched?.name || 'Investment and Savings Plans';
  }, [categoryPreferences]);

  const defaultDebitSubcategoryName: string = useMemo(() => {
    const matched = categoryPreferences.find((c) => c.name === defaultDebitCategoryName);
    return matched?.subcategories?.[0] || '';
  }, [categoryPreferences, defaultDebitCategoryName]);

  // Credit Vault Category uses solely Income Sources specified in Settings (with "Financial Earnings" as default)
  const incomeCategoryOptions: string[] = useMemo(() => {
    const userSources = (settings.incomeSources || [])
      .map((s) => String(s || '').trim())
      .filter(Boolean);
    const base =
      userSources.length > 0
        ? ['Financial Earnings', ...userSources]
        : ['Financial Earnings', ...DEFAULT_INCOME_SOURCES];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of base) {
      const clean = String(item || '').trim();
      if (!clean) continue;
      const k = clean.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        out.push(clean);
      }
    }
    return out;
  }, [settings.incomeSources]);

  // Credit Vault Subcategory uses solely Sources / Origins specified in Settings
  const incomeSubcategoryOptions: string[] = useMemo(() => {
    const userOrigins = (settings.incomeOrigins || [])
      .map((s) => String(s || '').trim())
      .filter(Boolean);
    const base = userOrigins.length > 0 ? userOrigins : DEFAULT_INCOME_ORIGINS;
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of base) {
      const clean = String(item || '').trim();
      if (!clean) continue;
      const k = clean.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        out.push(clean);
      }
    }
    return out;
  }, [settings.incomeOrigins]);

  // Multi-Vault Group Credit, Interest Earnings, and Debit Modal state
  const todayStr = new Date().toISOString().split('T')[0];
  const [isMultiVaultBatchOpen, setIsMultiVaultBatchOpen] = useState(false);
  const [multiVaultBatchDate, setMultiVaultBatchDate] = useState(todayStr);
  const [multiVaultBatchIncomeCat, setMultiVaultBatchIncomeCat] = useState(
    'Financial Earnings'
  );
  const [multiVaultBatchIncomeSub, setMultiVaultBatchIncomeSub] = useState('');
  const [multiVaultBatchDebitCat, setMultiVaultBatchDebitCat] = useState(
    'Investment and Savings Plans'
  );
  const [multiVaultBatchDebitSub, setMultiVaultBatchDebitSub] = useState('');
  const [multiVaultBatchDrafts, setMultiVaultBatchDrafts] = useState<
    Record<
      string,
      {
        selected: boolean;
        creditAmount: string;
        earningsAmount: string;
        debitAmount: string;
        note: string;
      }
    >
  >({});
  const [isSubmittingMultiVaultBatch, setIsSubmittingMultiVaultBatch] =
    useState(false);

  const handleOpenMultiVaultBatch = () => {
    setMultiVaultBatchDate(todayStr);
    setMultiVaultBatchIncomeCat(
      incomeCategoryOptions[0] || 'Financial Earnings'
    );
    setMultiVaultBatchIncomeSub(incomeSubcategoryOptions[0] || '');
    setMultiVaultBatchDebitCat(defaultDebitCategoryName);
    setMultiVaultBatchDebitSub(defaultDebitSubcategoryName || '');
    const initialDrafts: typeof multiVaultBatchDrafts = {};
    for (const s of savingsSummaries) {
      initialDrafts[s.account.id] = {
        selected: true,
        creditAmount: '',
        earningsAmount: '',
        debitAmount: '',
        note: '',
      };
    }
    setMultiVaultBatchDrafts(initialDrafts);
    setIsMultiVaultBatchOpen(true);
  };

  const handleSubmitMultiVaultBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onAddExpenses || isSubmittingMultiVaultBatch) return;

    const batchId = `vault_group_${Date.now()}`;
    const payloads: Omit<FlexibleExpense, 'id' | 'createdAt' | 'userId'>[] = [];
    const debitCatLabel =
      multiVaultBatchDebitCat.trim() || defaultDebitCategoryName;
    const debitSubLabel =
      multiVaultBatchDebitSub.trim() ||
      defaultDebitSubcategoryName ||
      debitCatLabel;
    const incomeCatLabel =
      multiVaultBatchIncomeCat.trim() ||
      incomeCategoryOptions[0] ||
      'Financial Earnings';
    const incomeSubLabel =
      multiVaultBatchIncomeSub.trim() || incomeSubcategoryOptions[0] || '';

    for (const s of savingsSummaries) {
      const draft = multiVaultBatchDrafts[s.account.id];
      if (!draft || !draft.selected) continue;

      const vaultCurr = getAccountCurrency(s.account, currency);
      const cleanName = getVaultCleanName(s.account.name);
      const noteText = draft.note.trim();

      const creditAmt = roundTo2Decimals(Math.max(0, parseFloat(draft.creditAmount) || 0));
      const earnAmt = roundTo2Decimals(Math.max(0, parseFloat(draft.earningsAmount) || 0));
      const debitAmt = roundTo2Decimals(Math.max(0, parseFloat(draft.debitAmount) || 0));

      if (creditAmt > 0) {
        const conv = convertCurrency2dp(creditAmt, vaultCurr, currency, fxSnapshot);
        const creditSub = incomeSubLabel || 'Principal Return';
        payloads.push({
          batchId,
          date: multiVaultBatchDate || todayStr,
          accountId: s.account.id,
          recipient: noteText || `${cleanName} Credit`,
          category: incomeCatLabel,
          subcategory: creditSub,
          notes: noteText || `Group vault credit (${cleanName})`,
          description: creditSub,
          currency: vaultCurr,
          originalAmount: creditAmt,
          exchangeRate: conv.exchangeRate2dp,
          amount: conv.convertedAmount,
          vaultAction: 'credit',
        });
      }

      if (earnAmt > 0) {
        const conv = convertCurrency2dp(earnAmt, vaultCurr, currency, fxSnapshot);
        const earnSub = incomeSubLabel || 'Vault Interest';
        payloads.push({
          batchId,
          date: multiVaultBatchDate || todayStr,
          accountId: s.account.id,
          recipient: `Earnings · ${noteText || cleanName}`,
          category: incomeCatLabel,
          subcategory: earnSub,
          notes: noteText
            ? `Interest and earnings · ${noteText}`
            : `Interest and earnings on ${cleanName}`,
          description: earnSub,
          currency: vaultCurr,
          originalAmount: earnAmt,
          exchangeRate: conv.exchangeRate2dp,
          amount: conv.convertedAmount,
          vaultAction: 'credit',
        });
      }

      if (debitAmt > 0) {
        const conv = convertCurrency2dp(debitAmt, vaultCurr, currency, fxSnapshot);
        const debitColor = resolveIntuitiveSubcategoryColor(
          debitSubLabel,
          debitCatLabel,
          settings,
          expenses
        );
        payloads.push({
          batchId,
          date: multiVaultBatchDate || todayStr,
          accountId: s.account.id,
          recipient: noteText || `${cleanName} Cause`,
          category: debitCatLabel,
          subcategory: debitSubLabel,
          subcategoryColor: debitColor,
          notes: noteText || `Group vault debit (${cleanName})`,
          description: debitSubLabel,
          currency: vaultCurr,
          originalAmount: debitAmt,
          exchangeRate: conv.exchangeRate2dp,
          amount: conv.convertedAmount,
          vaultAction: 'debit',
        });
      }
    }

    if (payloads.length === 0) return;

    setIsSubmittingMultiVaultBatch(true);
    try {
      await onAddExpenses(payloads);
      setIsMultiVaultBatchOpen(false);
    } finally {
      setIsSubmittingMultiVaultBatch(false);
    }
  };

  // Helper to resolve which Main Account holds a Virtual Account or Savings Vault's balance
  const getVaultCustodianAccountId = (vaultAcc: FinancialAccount): string => {
    return (
      resolveAttachedMainAccountId(vaultAcc, accounts, settings) ||
      settings.vaultCustodianAccounts?.[vaultAcc.id] ||
      vaultAcc.custodianAccountId ||
      defaultAccount?.id ||
      ''
    );
  };

  const handleAssignVaultCustodian = async (
    vaultAccountId: string,
    custodianAccountId: string
  ) => {
    const nextBuckets = (settings.savingsBuckets || []).map((b) =>
      b.accountId === vaultAccountId ? { ...b, custodianAccountId } : b
    );
    if (onSaveSettings) {
      await onSaveSettings({
        ...settings,
        savingsBuckets:
          nextBuckets.length > 0 ? nextBuckets : settings.savingsBuckets,
        vaultCustodianAccounts: {
          ...(settings.vaultCustodianAccounts || {}),
          [vaultAccountId]: custodianAccountId,
        },
        updatedAt: new Date().toISOString(),
      });
    }
  };

  const handleToggleVaultVirtual = async (
    vaultAcc: FinancialAccount,
    nextIsVirtual: boolean
  ) => {
    const defaultMainId =
      getVaultCustodianAccountId(vaultAcc) || nonVirtualMainAccounts[0]?.id || '';
    const nextBuckets = (settings.savingsBuckets || []).map((b) =>
      b.accountId === vaultAcc.id
        ? {
            ...b,
            isVirtual: nextIsVirtual,
            custodianAccountId: nextIsVirtual ? defaultMainId : undefined,
          }
        : b
    );
    const nextCustodians = { ...(settings.vaultCustodianAccounts || {}) };
    if (nextIsVirtual && defaultMainId) {
      nextCustodians[vaultAcc.id] = defaultMainId;
    } else if (!nextIsVirtual) {
      delete nextCustodians[vaultAcc.id];
    }
    if (onSaveSettings) {
      await onSaveSettings({
        ...settings,
        savingsBuckets:
          nextBuckets.length > 0 ? nextBuckets : settings.savingsBuckets,
        vaultCustodianAccounts: nextCustodians,
        updatedAt: new Date().toISOString(),
      });
    }
  };

  const getExpenseAmountInTargetCurrency = (
    exp: FlexibleExpense,
    targetCurr: string
  ): number => {
    const cleanTarget = (targetCurr || currency || 'GHS').toUpperCase();
    const hasOrig = exp.originalAmount !== undefined && Number(exp.originalAmount) > 0;
    const sourceCurr = (exp.currency || currency || 'GHS').toUpperCase();
    const rawAmt = hasOrig ? Number(exp.originalAmount) : Number(exp.amount) || 0;
    if (sourceCurr === cleanTarget) return roundTo2Decimals(rawAmt);
    return convertCurrency2dp(rawAmt, sourceCurr, cleanTarget, fxSnapshot)
      .convertedAmount;
  };

  // Helper to compute active (unsettled) debited cause instances for any Savings Vault,
  // tracking exact remaining committed principal after any prior partial credits.
  const getActiveVaultDebitsForAccount = (vaultAcc: FinancialAccount | null) => {
    if (!vaultAcc) return [];
    const vaultCurr = getAccountCurrency(vaultAcc, currency);
    const creditedByDebitId = new Map<string, number>();
    for (const exp of expenses) {
      if (exp.vaultAction === 'credit' && exp.linkedExpenseId) {
        const creditedAmt = getExpenseAmountInTargetCurrency(exp, vaultCurr);
        creditedByDebitId.set(
          exp.linkedExpenseId,
          roundTo2Decimals((creditedByDebitId.get(exp.linkedExpenseId) || 0) + creditedAmt)
        );
      }
    }

    return expenses
      .filter(
        (e) =>
          resolveValidAccountId(e.accountId, accounts, settings) === vaultAcc.id &&
          e.vaultAction !== 'credit' &&
          !e.id.startsWith('exp_ded_') &&
          !e.id.startsWith('exp_cut_')
      )
      .map((exp) => {
        const committedInVaultCurr = getExpenseAmountInTargetCurrency(exp, vaultCurr);
        const alreadyCredited = creditedByDebitId.get(exp.id) || 0;
        const remainingCommitted = roundTo2Decimals(
          Math.max(0, committedInVaultCurr - alreadyCredited)
        );
        return {
          expense: exp,
          vaultCurr,
          originalCommitted: committedInVaultCurr,
          alreadyCredited,
          remainingCommitted,
          causeLabel:
            (exp.recipient || exp.description || exp.subcategory || exp.category || 'Committed Cause').trim(),
        };
      })
      .filter((item) => item.remainingCommitted > 0.01)
      .sort((a, b) => (a.expense.date || '').localeCompare(b.expense.date || ''));
  };

  // Active debited cause instances on `creditVaultAccount` that still have committed principal
  const activeVaultDebitEntries = useMemo(
    () => getActiveVaultDebitsForAccount(creditVaultAccount),
    [creditVaultAccount, expenses, accounts, settings, currency, fxSnapshot]
  );

  const selectedActiveVaultDebits = useMemo(() => {
    if (vaultModalMode !== 'credit') return [];
    if (creditScopeMode === 'group') {
      const idSet = new Set(selectedGroupDebitIds);
      return activeVaultDebitEntries.filter((item) => idSet.has(item.expense.id));
    }
    if (selectedDebitInstanceId) {
      const matched = activeVaultDebitEntries.find(
        (item) => item.expense.id === selectedDebitInstanceId
      );
      return matched ? [matched] : [];
    }
    return [];
  }, [
    vaultModalMode,
    creditScopeMode,
    selectedGroupDebitIds,
    selectedDebitInstanceId,
    activeVaultDebitEntries,
  ]);

  const selectedCommittedTotalInCauseCurr = useMemo(() => {
    if (selectedActiveVaultDebits.length === 0) return 0;
    const targetCurr = (
      causeCurrency ||
      getAccountCurrency(creditVaultAccount, currency)
    ).toUpperCase();
    return roundTo2Decimals(
      selectedActiveVaultDebits.reduce((sum, item) => {
        if (item.vaultCurr === targetCurr) return sum + item.remainingCommitted;
        return (
          sum +
          convertCurrency2dp(
            item.remainingCommitted,
            item.vaultCurr,
            targetCurr,
            fxSnapshot
          ).convertedAmount
        );
      }, 0)
    );
  }, [selectedActiveVaultDebits, causeCurrency, creditVaultAccount, currency, fxSnapshot]);

  const distinctActiveCauseNames = useMemo(() => {
    const map = new Map<string, { label: string; ids: string[]; total: number }>();
    for (const item of activeVaultDebitEntries) {
      const key = item.causeLabel.toLowerCase();
      const prev = map.get(key);
      if (prev) {
        prev.ids.push(item.expense.id);
        prev.total = roundTo2Decimals(prev.total + item.remainingCommitted);
      } else {
        map.set(key, {
          label: item.causeLabel,
          ids: [item.expense.id],
          total: item.remainingCommitted,
        });
      }
    }
    return Array.from(map.values());
  }, [activeVaultDebitEntries]);

  const syncGroupSelectionFields = (
    nextIds: string[],
    entries = activeVaultDebitEntries,
    targetCurr = causeCurrency
  ) => {
    const idSet = new Set(nextIds);
    const chosen = entries.filter((item) => idSet.has(item.expense.id));
    if (chosen.length === 0) {
      setCauseAmount('');
      return;
    }
    const cleanCurr = (targetCurr || chosen[0].vaultCurr || currency).toUpperCase();
    const total = roundTo2Decimals(
      chosen.reduce((sum, item) => {
        if (item.vaultCurr === cleanCurr) return sum + item.remainingCommitted;
        return (
          sum +
          convertCurrency2dp(
            item.remainingCommitted,
            item.vaultCurr,
            cleanCurr,
            fxSnapshot
          ).convertedAmount
        );
      }, 0)
    );
    const uniqueLabels = Array.from(new Set(chosen.map((c) => c.causeLabel)));
    setCauseRecipient(
      uniqueLabels.length === 1
        ? uniqueLabels[0]
        : `Group Return (${chosen.length} debits)`
    );
    setCauseCategory(
      chosen[0].expense.category || categoryPreferences[0]?.name || 'Savings Cause'
    );
    setCauseSubcategory(chosen[0].expense.subcategory || '');
    setCauseAmount(total > 0 ? String(total) : '');
  };

  const openVaultCauseModal = (
    acc: FinancialAccount,
    mode: 'debit' | 'credit' = 'debit',
    prefillDebitItem?: FlexibleExpense,
    initialScope?: 'single' | 'group'
  ) => {
    const vaultCurr = getAccountCurrency(acc, currency);
    const activeEntries = getActiveVaultDebitsForAccount(acc);
    setCreditVaultAccount(acc);
    setVaultModalMode(mode);
    setCauseDate(new Date().toISOString().split('T')[0]);
    setHasCauseEarnings(false);
    setCauseEarningsAmount('');

    if (mode === 'credit' && prefillDebitItem) {
      const matchedEntry = activeEntries.find(
        (item) => item.expense.id === prefillDebitItem.id
      );
      setCreditScopeMode('single');
      setSelectedDebitInstanceId(prefillDebitItem.id);
      setSelectedGroupDebitIds([prefillDebitItem.id]);
      setCauseRecipient(
        prefillDebitItem.recipient ||
          prefillDebitItem.description ||
          prefillDebitItem.category ||
          'Cause Return'
      );
      setCauseCategory('Financial Earnings');
      setCauseSubcategory(incomeSubcategoryOptions[0] || '');
      const itemCurr = prefillDebitItem.currency || vaultCurr;
      setCauseCurrency(itemCurr);
      const amtToShow = matchedEntry
        ? itemCurr === matchedEntry.vaultCurr
          ? matchedEntry.remainingCommitted
          : convertCurrency2dp(
              matchedEntry.remainingCommitted,
              matchedEntry.vaultCurr,
              itemCurr,
              fxSnapshot
            ).convertedAmount
        : getExpenseAmountInTargetCurrency(prefillDebitItem, itemCurr);
      setCauseAmount(String(amtToShow || ''));
      setCauseNotes(`Credited back from ${prefillDebitItem.date}`);
    } else if (mode === 'credit' && activeEntries.length > 0 && initialScope !== 'single') {
      const allIds = activeEntries.map((item) => item.expense.id);
      const totalCommitted = roundTo2Decimals(
        activeEntries.reduce((sum, item) => sum + item.remainingCommitted, 0)
      );
      const uniqueLabels = Array.from(new Set(activeEntries.map((c) => c.causeLabel)));
      setCreditScopeMode(
        initialScope || (activeEntries.length > 1 ? 'group' : 'single')
      );
      setSelectedGroupDebitIds(allIds);
      setSelectedDebitInstanceId(activeEntries.length === 1 ? allIds[0] : '');
      setCauseCurrency(vaultCurr);
      setCauseRecipient(
        uniqueLabels.length === 1
          ? uniqueLabels[0]
          : `Group Return (${activeEntries.length} debits)`
      );
      setCauseCategory('Financial Earnings');
      setCauseSubcategory(incomeSubcategoryOptions[0] || '');
      setCauseAmount(totalCommitted > 0 ? String(totalCommitted) : '');
      setCauseNotes('');
    } else {
      setCreditScopeMode('single');
      setSelectedDebitInstanceId('');
      setSelectedGroupDebitIds([]);
      setCauseRecipient('');
      if (mode === 'credit') {
        setCauseCategory('Financial Earnings');
        setCauseSubcategory(incomeSubcategoryOptions[0] || '');
      } else {
        setCauseCategory(defaultDebitCategoryName);
        setCauseSubcategory(defaultDebitSubcategoryName);
      }
      setCauseCurrency(vaultCurr);
      setCauseAmount('');
      setCauseNotes('');
    }
  };

  const handleSelectDebitInstanceToCredit = (instanceId: string) => {
    setSelectedDebitInstanceId(instanceId);
    const matchedEntry = activeVaultDebitEntries.find(
      (d) => d.expense.id === instanceId
    );
    if (matchedEntry) {
      const matched = matchedEntry.expense;
      const vaultCurr = getAccountCurrency(creditVaultAccount, currency);
      const itemCurr = matched.currency || vaultCurr;
      setCauseRecipient(
        matched.recipient || matched.description || matched.category || 'Cause Return'
      );
      setCauseCategory(matched.category || categoryPreferences[0]?.name || '');
      setCauseSubcategory(matched.subcategory || '');
      setCauseCurrency(itemCurr);
      const amtToShow =
        itemCurr === matchedEntry.vaultCurr
          ? matchedEntry.remainingCommitted
          : convertCurrency2dp(
              matchedEntry.remainingCommitted,
              matchedEntry.vaultCurr,
              itemCurr,
              fxSnapshot
            ).convertedAmount;
      setCauseAmount(String(amtToShow || ''));
      setCauseNotes(`Cause ended (${formatDateDDMMYYYY(matched.date)})`);
    }
  };

  const handleSubmitCreditCause = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!creditVaultAccount || !onAddExpenses) return;

    const rawPrincipalAmt = roundTo2Decimals(
      Math.max(0, parseFloat(causeAmount) || 0)
    );
    const rawEarningsAmt =
      vaultModalMode === 'credit' && hasCauseEarnings
        ? roundTo2Decimals(Math.max(0, parseFloat(causeEarningsAmount) || 0))
        : 0;

    if (vaultModalMode === 'debit') {
      if (rawPrincipalAmt <= 0 || !causeRecipient.trim()) return;
    } else {
      if (rawPrincipalAmt <= 0 && rawEarningsAmt <= 0) return;
      if (!causeRecipient.trim()) return;
    }

    setIsSubmittingCause(true);
    try {
      const selectedCurr = (
        causeCurrency || getAccountCurrency(creditVaultAccount, currency)
      ).toUpperCase();
      const toLabel = causeRecipient.trim();
      const noteLabel = causeNotes.trim();
      const catLabel = causeCategory.trim() || 'Savings Cause';
      const subLabel = causeSubcategory.trim() || catLabel;

      if (vaultModalMode === 'debit') {
        const { convertedAmount, exchangeRate2dp } = convertWithManualOrAutoRate(
          rawPrincipalAmt,
          selectedCurr,
          currency,
          fxSnapshot,
          causeRateMode,
          causeCustomRate
        );
        await onAddExpenses([
          {
            date: causeDate,
            accountId: creditVaultAccount.id,
            recipient: toLabel,
            category: catLabel,
            subcategory: subLabel,
            notes: noteLabel || undefined,
            description: subLabel,
            currency: selectedCurr,
            originalAmount: rawPrincipalAmt,
            exchangeRate: exchangeRate2dp,
            amount: convertedAmount,
            vaultAction: 'debit',
          },
        ]);
        setCreditVaultAccount(null);
        setSelectedDebitInstanceId('');
        return;
      }

      // Credit Vault flow (supports single cause, group credit across multiple debits, and optional earnings)
      const creditBatchId = `vault_credit_${Date.now()}`;
      const creditRecords: Omit<FlexibleExpense, 'id' | 'createdAt' | 'userId'>[] =
        [];

      if (rawPrincipalAmt > 0) {
        if (selectedActiveVaultDebits.length > 0) {
          let remainingToAllocate = rawPrincipalAmt;
          for (const item of selectedActiveVaultDebits) {
            if (remainingToAllocate <= 0.005) break;
            const itemCommittedInSelectedCurr =
              item.vaultCurr === selectedCurr
                ? item.remainingCommitted
                : convertCurrency2dp(
                    item.remainingCommitted,
                    item.vaultCurr,
                    selectedCurr,
                    fxSnapshot
                  ).convertedAmount;
            const allocAmt = roundTo2Decimals(
              Math.min(remainingToAllocate, itemCommittedInSelectedCurr)
            );
            if (allocAmt <= 0) continue;
            remainingToAllocate = roundTo2Decimals(remainingToAllocate - allocAmt);

            const conv = convertWithManualOrAutoRate(
              allocAmt,
              selectedCurr,
              currency,
              fxSnapshot,
              causeRateMode,
              causeCustomRate
            );
            const itemCat = item.expense.category || catLabel;
            const itemSub = item.expense.subcategory || subLabel || itemCat;
            creditRecords.push({
              batchId: creditBatchId,
              date: causeDate,
              accountId: creditVaultAccount.id,
              recipient: item.causeLabel || toLabel,
              category: itemCat,
              subcategory: itemSub,
              notes: noteLabel
                ? `${noteLabel} · Principal return (${formatDateDDMMYYYY(item.expense.date)})`
                : `Principal return (${formatDateDDMMYYYY(item.expense.date)})`,
              description: itemSub,
              currency: selectedCurr,
              originalAmount: allocAmt,
              exchangeRate: conv.exchangeRate2dp,
              amount: conv.convertedAmount,
              vaultAction: 'credit',
              linkedExpenseId: item.expense.id,
            });
          }

          // If user entered principal above committed sum, record surplus cleanly on vault
          if (remainingToAllocate > 0.01) {
            const conv = convertWithManualOrAutoRate(
              remainingToAllocate,
              selectedCurr,
              currency,
              fxSnapshot,
              causeRateMode,
              causeCustomRate
            );
            creditRecords.push({
              batchId: creditBatchId,
              date: causeDate,
              accountId: creditVaultAccount.id,
              recipient: toLabel,
              category: catLabel,
              subcategory: subLabel,
              notes: noteLabel || 'Additional principal credit',
              description: subLabel,
              currency: selectedCurr,
              originalAmount: remainingToAllocate,
              exchangeRate: conv.exchangeRate2dp,
              amount: conv.convertedAmount,
              vaultAction: 'credit',
            });
          }
        } else {
          const conv = convertWithManualOrAutoRate(
            rawPrincipalAmt,
            selectedCurr,
            currency,
            fxSnapshot,
            causeRateMode,
            causeCustomRate
          );
          creditRecords.push({
            batchId: creditBatchId,
            date: causeDate,
            accountId: creditVaultAccount.id,
            recipient: toLabel,
            category: catLabel,
            subcategory: subLabel,
            notes: noteLabel || undefined,
            description: subLabel,
            currency: selectedCurr,
            originalAmount: rawPrincipalAmt,
            exchangeRate: conv.exchangeRate2dp,
            amount: conv.convertedAmount,
            vaultAction: 'credit',
          });
        }
      }

      if (rawEarningsAmt > 0) {
        const earnConv = convertWithManualOrAutoRate(
          rawEarningsAmt,
          selectedCurr,
          currency,
          fxSnapshot,
          causeRateMode,
          causeCustomRate
        );
        creditRecords.push({
          batchId: creditBatchId,
          date: causeDate,
          accountId: creditVaultAccount.id,
          recipient: `Earnings · ${toLabel}`,
          category: catLabel || incomeCategoryOptions[0] || 'Investment Return',
          subcategory: subLabel || 'Vault Interest',
          notes: noteLabel
            ? `Earnings from ${toLabel} · ${noteLabel}`
            : `Earnings from committed cause (${toLabel})`,
          description: subLabel || 'Vault Interest',
          currency: selectedCurr,
          originalAmount: rawEarningsAmt,
          exchangeRate: earnConv.exchangeRate2dp,
          amount: earnConv.convertedAmount,
          vaultAction: 'credit',
        });
      }

      if (creditRecords.length > 0) {
        await onAddExpenses(creditRecords);
      }

      setCreditVaultAccount(null);
      setSelectedDebitInstanceId('');
      setSelectedGroupDebitIds([]);
      setHasCauseEarnings(false);
      setCauseEarningsAmount('');
    } finally {
      setIsSubmittingCause(false);
    }
  };

  const selectedHistorySummary = useMemo(
    () =>
      historyModalAccountId
        ? summaries.find((s) => s.account.id === historyModalAccountId) || null
        : null,
    [summaries, historyModalAccountId]
  );

  // Attached Virtual Accounts & Savings Vaults for a Main Account
  const attachedSummariesForSelectedMain = useMemo(() => {
    if (!historyModalAccountId || !selectedHistorySummary) return [];
    if (isAccountVirtual(selectedHistorySummary.account, settings)) return [];
    return summaries.filter(
      (s) =>
        s.account.id !== historyModalAccountId &&
        isAccountVirtual(s.account, settings) &&
        resolveAttachedMainAccountId(s.account, accounts, settings) ===
          historyModalAccountId
    );
  }, [
    historyModalAccountId,
    selectedHistorySummary,
    summaries,
    accounts,
    settings,
  ]);

  // Incomes that fell into the tapped history modal account
  const selectedAccountIncomes = useMemo(() => {
    if (!historyModalAccountId) return [];
    const matched = incomes.filter((inc) => {
      const targetId = resolveValidAccountId(inc.accountId, accounts, settings);
      return targetId === historyModalAccountId;
    });
    return sortRecordsByArrivalTime(matched);
  }, [incomes, historyModalAccountId, accounts, settings]);

  // Incoming Savings Split transfers routed to the tapped history modal account
  const incomingRoutedDeductions = useMemo(() => {
    if (!historyModalAccountId) return [];
    const routed: {
      id: string;
      date: string;
      incomeSource: string;
      deductionName: string;
      amount: number;
    }[] = [];

    for (const inc of incomes) {
      const incAccId = resolveValidAccountId(inc.accountId, accounts, settings);
      if (incAccId === historyModalAccountId) continue;
      const deds = getEffectiveIncomeDeductions(inc, settings);
      for (const d of deds) {
        if (isSavingsDeduction(d)) {
          const shares = computeSavingsBreakdownForDeduction(d, d.amount, accounts, settings);
          for (const share of shares) {
            if (share.accountId === historyModalAccountId && share.amount > 0) {
              routed.push({
                id: `${inc.id}_${d.id}_${share.bucketId}`,
                date: inc.date,
                incomeSource: inc.clientOrSource,
                deductionName: `Savings Transfer: ${share.percentage}% of ${d.name} (${formatAmount(d.amount, currency)})`,
                amount: share.amount,
              });
            }
          }
        }
      }
    }
    return routed;
  }, [incomes, historyModalAccountId, settings, accounts, currency]);

  // Transfers involving the tapped history modal account (includes Savings Split Transfers, Net Income Transfers & Manual Transfers)
  const selectedAccountTransfers = useMemo(() => {
    if (!historyModalAccountId) return [];
    const savingsTransfers = getSavingsSplitTransfers(incomes, settings, accounts);
    const manual = transfers
      .filter(
        (t) =>
          !t.id.startsWith('trans_auto_') &&
          !t.id.startsWith('trans_sav_') &&
          !t.id.startsWith('trans_net_')
      )
      .map((t) => ({
        ...t,
        sourceAccountId: resolveValidAccountId(
          t.sourceAccountId,
          accounts,
          settings
        ),
        destinationAccountId: resolveValidAccountId(
          t.destinationAccountId,
          accounts,
          settings
        ),
      }));
    const matched = [...manual, ...savingsTransfers].filter(
      (t) =>
        t.sourceAccountId === historyModalAccountId ||
        t.destinationAccountId === historyModalAccountId
    );
    return sortRecordsByArrivalTime(matched);
  }, [transfers, incomes, settings, accounts, historyModalAccountId]);

  // Expenses, Vault Debits & Vault Credits for the tapped history modal account
  const selectedAccountExpenses = useMemo(() => {
    if (!historyModalAccountId) return [];
    const deductionExps = getIncomeDeductionExpenses(
      incomes,
      settings,
      accounts,
      expenses
    );
    const standalone = expenses.filter(
      (e) => !e.id.startsWith('exp_cut_') && !e.id.startsWith('exp_ded_')
    );
    const matched = [...standalone, ...deductionExps].filter((e) => {
      const targetId = resolveValidAccountId(e.accountId, accounts, settings);
      return targetId === historyModalAccountId;
    });
    return sortRecordsByArrivalTime(matched);
  }, [expenses, incomes, settings, accounts, historyModalAccountId]);

  const historySubcategoryColorMap = useMemo(() => {
    const map = new Map<string, string>();
    if (!historyModalAccountId) return map;
    for (const exp of selectedAccountExpenses) {
      const subLabel =
        exp.subcategory?.trim() || exp.category?.trim() || 'Expense';
      const key = `${exp.category || ''}::${subLabel}`;
      if (!map.has(key)) {
        map.set(
          key,
          resolveIntuitiveSubcategoryColor(
            subLabel,
            exp.category,
            settings,
            expenses
          )
        );
      }
    }
    return map;
  }, [historyModalAccountId, selectedAccountExpenses, settings, expenses]);

  const normalizedHistorySearch = deferredHistorySearch.trim().toLowerCase();

  const filteredHistoryIncomes = useMemo(() => {
    if (
      historyTypeFilter !== 'all' &&
      historyTypeFilter !== 'income'
    ) {
      return [];
    }
    return selectedAccountIncomes.filter((inc) => {
      if (
        historyDatePreset !== 'all' &&
        !isDateInPreset(inc.date, historyDatePreset)
      ) {
        return false;
      }
      if (!normalizedHistorySearch) return true;
      const haystack = `${inc.clientOrSource || ''} ${inc.category || ''} ${
        inc.notes || ''
      } ${inc.grossAmount || ''} ${formatDateDDMMYYYY(inc.date)}`.toLowerCase();
      return haystack.includes(normalizedHistorySearch);
    });
  }, [
    selectedAccountIncomes,
    historyTypeFilter,
    historyDatePreset,
    normalizedHistorySearch,
  ]);

  const filteredHistoryExpenses = useMemo(() => {
    if (
      historyTypeFilter !== 'all' &&
      historyTypeFilter !== 'expenses' &&
      historyTypeFilter !== 'credits' &&
      historyTypeFilter !== 'debits'
    ) {
      return [];
    }
    return selectedAccountExpenses.filter((exp) => {
      if (historyTypeFilter === 'credits' && exp.vaultAction !== 'credit') {
        return false;
      }
      if (historyTypeFilter === 'debits' && exp.vaultAction === 'credit') {
        return false;
      }
      if (
        historyDatePreset !== 'all' &&
        !isDateInPreset(exp.date, historyDatePreset)
      ) {
        return false;
      }
      if (!normalizedHistorySearch) return true;
      const haystack = `${exp.recipient || ''} ${exp.category || ''} ${
        exp.subcategory || ''
      } ${exp.notes || ''} ${exp.description || ''} ${
        exp.originalAmount ?? exp.amount
      } ${formatDateDDMMYYYY(exp.date)}`.toLowerCase();
      return haystack.includes(normalizedHistorySearch);
    });
  }, [
    selectedAccountExpenses,
    historyTypeFilter,
    historyDatePreset,
    normalizedHistorySearch,
  ]);

  const filteredHistoryTransfers = useMemo(() => {
    if (
      historyTypeFilter !== 'all' &&
      historyTypeFilter !== 'transfers'
    ) {
      return [];
    }
    return selectedAccountTransfers.filter((t) => {
      if (
        historyDatePreset !== 'all' &&
        !isDateInPreset(t.date, historyDatePreset)
      ) {
        return false;
      }
      if (!normalizedHistorySearch) return true;
      const srcName = accountByIdMap.get(t.sourceAccountId)?.name || '';
      const dstName = accountByIdMap.get(t.destinationAccountId)?.name || '';
      const haystack = `${t.description || ''} ${srcName} ${dstName} ${
        t.amount || ''
      } ${formatDateDDMMYYYY(t.date)}`.toLowerCase();
      return haystack.includes(normalizedHistorySearch);
    });
  }, [
    selectedAccountTransfers,
    historyTypeFilter,
    historyDatePreset,
    normalizedHistorySearch,
    accountByIdMap,
  ]);

  const groupedHistoryIncomes = useMemo(
    () =>
      groupRecordsByPeriod(
        filteredHistoryIncomes.slice(0, historyVisibleLimit),
        historyGroupBy
      ),
    [filteredHistoryIncomes, historyVisibleLimit, historyGroupBy]
  );

  const groupedHistoryExpenses = useMemo(
    () =>
      groupRecordsByPeriod(
        filteredHistoryExpenses.slice(0, historyVisibleLimit),
        historyGroupBy
      ),
    [filteredHistoryExpenses, historyVisibleLimit, historyGroupBy]
  );

  const groupedHistoryTransfers = useMemo(
    () =>
      groupRecordsByPeriod(
        filteredHistoryTransfers.slice(0, historyVisibleLimit),
        historyGroupBy
      ),
    [filteredHistoryTransfers, historyVisibleLimit, historyGroupBy]
  );

  const handleSaveNewCreateType = async () => {
    const saved = await persistNewAccountTypeOption(newCreateTypeInput);
    if (saved) {
      setType(saved);
      setNewCreateTypeInput('');
      setIsAddingCreateType(false);
    }
  };

  const handleSaveNewEditType = async () => {
    const saved = await persistNewAccountTypeOption(newEditTypeInput);
    if (saved && editingAccount) {
      setEditingAccount({ ...editingAccount, type: saved });
      setNewEditTypeInput('');
      setIsAddingEditType(false);
    }
  };

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setIsSubmittingAccount(true);
    try {
      let resolvedType = type.trim() || 'Operating Account';
      if (isAddingCreateType && newCreateTypeInput.trim()) {
        resolvedType = await persistNewAccountTypeOption(newCreateTypeInput);
      } else {
        await persistNewAccountTypeOption(resolvedType);
      }

      const resolvedMainId = isVirtual
        ? attachedMainAccountId || nonVirtualMainAccounts[0]?.id || undefined
        : undefined;

      const selectedCurr = (accountCurrency || currency).toUpperCase();
      const rawBal = roundTo2Decimals(parseFloat(initialBalance) || 0);
      const { convertedAmount, exchangeRate2dp } = convertWithManualOrAutoRate(
        rawBal,
        selectedCurr,
        currency,
        fxSnapshot,
        createRateMode,
        createCustomRate
      );

      await onAddAccount({
        name: name.trim(),
        institution: institution.trim() || 'Financial Institution',
        type: resolvedType,
        currency: selectedCurr,
        originalInitialBalance: rawBal,
        exchangeRate: exchangeRate2dp,
        initialBalance: convertedAmount,
        description: description.trim(),
        color,
        isDefaultDeposit: accounts.length === 0 ? true : isDefaultDeposit,
        isVirtual: Boolean(isVirtual),
        custodianAccountId: resolvedMainId,
      });
      setName('');
      setInstitution('');
      setType(resolvedType);
      setIsAddingCreateType(false);
      setNewCreateTypeInput('');
      setAccountCurrency(currency);
      setInitialBalance('0');
      setDescription('');
      setIsDefaultDeposit(false);
      setIsVirtual(false);
      setAttachedMainAccountId('');
    } finally {
      setIsSubmittingAccount(false);
    }
  };

  const openEditAccountModal = (acc: FinancialAccount) => {
    const accIsVirtual = isAccountVirtual(acc, settings);
    const resolvedMainId =
      resolveAttachedMainAccountId(acc, accounts, settings) ||
      nonVirtualMainAccounts.find((m) => m.id !== acc.id)?.id ||
      '';
    const accCurr = getAccountCurrency(acc, currency);
    setEditingAccount({
      ...acc,
      institution: acc.institution || '',
      type: acc.type || 'Operating Account',
      description: acc.description || '',
      color: acc.color || '#0f172a',
      isDefaultDeposit: Boolean(acc.isDefaultDeposit),
      isVirtual: accIsVirtual,
      custodianAccountId: accIsVirtual ? resolvedMainId : undefined,
    });
    setEditAccountCurrency(accCurr);
    const initValToShow =
      accCurr !== currency && acc.originalInitialBalance !== undefined
        ? acc.originalInitialBalance
        : convertBaseToAccountCurrency(
            acc.initialBalance ?? 0,
            { currency: accCurr, exchangeRate: acc.exchangeRate },
            currency,
            fxSnapshot
          );
    setEditInitialBalanceStr(String(roundTo2Decimals(initValToShow)));
    setEditRateMode('auto');
    setEditCustomRate(
      acc.exchangeRate && acc.exchangeRate > 0 ? String(acc.exchangeRate) : ''
    );
    setIsAddingEditType(false);
    setNewEditTypeInput('');
  };

  const handleSaveEditAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAccount || !editingAccount.name.trim()) return;
    setIsSavingEdit(true);
    try {
      let resolvedType = (editingAccount.type || '').trim() || 'Operating Account';
      if (isAddingEditType && newEditTypeInput.trim()) {
        resolvedType = await persistNewAccountTypeOption(newEditTypeInput);
      } else {
        await persistNewAccountTypeOption(resolvedType);
      }

      const nextIsVirtual = Boolean(editingAccount.isVirtual);
      const validMainOptions = nonVirtualMainAccounts.filter(
        (m) => m.id !== editingAccount.id
      );
      const nextCustodianId = nextIsVirtual
        ? editingAccount.custodianAccountId &&
          validMainOptions.some((m) => m.id === editingAccount.custodianAccountId)
          ? editingAccount.custodianAccountId
          : validMainOptions[0]?.id || undefined
        : undefined;

      const selectedCurr = (editAccountCurrency || currency).toUpperCase();
      const rawBal = roundTo2Decimals(parseFloat(editInitialBalanceStr) || 0);
      const { convertedAmount, exchangeRate2dp } = convertWithManualOrAutoRate(
        rawBal,
        selectedCurr,
        currency,
        fxSnapshot,
        editRateMode,
        editCustomRate
      );

      await onUpdateAccount({
        ...editingAccount,
        name: editingAccount.name.trim(),
        institution: (editingAccount.institution || '').trim() || 'Financial Institution',
        type: resolvedType,
        currency: selectedCurr,
        originalInitialBalance: rawBal,
        exchangeRate: exchangeRate2dp,
        initialBalance: convertedAmount,
        description: (editingAccount.description || '').trim(),
        color: editingAccount.color || '#0f172a',
        isDefaultDeposit: Boolean(editingAccount.isDefaultDeposit),
        isVirtual: nextIsVirtual,
        custodianAccountId: nextCustodianId,
        updatedAt: new Date().toISOString(),
      });
      setEditingAccount(null);
      setIsAddingEditType(false);
      setNewEditTypeInput('');
    } finally {
      setIsSavingEdit(false);
    }
  };

  const transferSourceAccountObj = useMemo(
    () => accounts.find((a) => a.id === transferSourceId),
    [accounts, transferSourceId]
  );
  const transferSourceCurr = getAccountCurrency(transferSourceAccountObj, currency);
  const numericTransferAmount = roundTo2Decimals(parseFloat(transferAmount) || 0);

  const transferVaultShares = useMemo(
    () =>
      buildManualTransferSavingsVaultPlan({
        amountInSourceCurr: numericTransferAmount,
        sourceAccountId: transferSourceId,
        sourceCurrency: transferSourceCurr,
        date: transferDate,
        description: transferDesc,
        expenses,
        accounts,
        settings,
        fxSnapshot,
      }),
    [
      numericTransferAmount,
      transferSourceId,
      transferSourceCurr,
      transferDate,
      transferDesc,
      expenses,
      accounts,
      settings,
      fxSnapshot,
    ]
  );

  const selectedTransferVaultShares = useMemo(
    () =>
      transferVaultShares.filter(
        (s) => !excludedTransferDistVaultIds.includes(s.vaultAccountId)
      ),
    [transferVaultShares, excludedTransferDistVaultIds]
  );

  const resetTransferAutomationState = () => {
    setTransferToSavingsVaults(false);
    setApplyTransferVaultDebits(true);
    setExcludedTransferDistVaultIds([]);
    setExcludedTransferDebitVaultIds([]);
    setTransferDebitEdits({});
    setEditingTransferVaultDebitId(null);
  };

  const handleCreateTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    const rawAmt = roundTo2Decimals(parseFloat(transferAmount));
    if (!transferSourceId || isNaN(rawAmt) || rawAmt <= 0) {
      return;
    }

    if (transferToSavingsVaults) {
      if (selectedTransferVaultShares.length === 0) return;
      setIsSubmittingTransfer(true);
      try {
        const debitOverrides: Record<
          string,
          {
            recipient?: string;
            category?: string;
            subcategory?: string;
            debitAmountInVaultCurr?: number;
            notes?: string;
          }
        > = {};

        const finalExcludedDebitIds = new Set<string>(excludedTransferDebitVaultIds);
        for (const share of selectedTransferVaultShares) {
          const edit = transferDebitEdits[share.vaultAccountId];
          if (edit) {
            const parsedEditAmt =
              edit.amountStr !== undefined ? parseFloat(edit.amountStr) : undefined;
            debitOverrides[share.vaultAccountId] = {
              recipient: edit.recipient,
              category: edit.category,
              subcategory: edit.subcategory,
              debitAmountInVaultCurr:
                parsedEditAmt !== undefined && !isNaN(parsedEditAmt)
                  ? roundTo2Decimals(Math.max(0, parsedEditAmt))
                  : undefined,
              notes: edit.notes,
            };
          }
        }

        const backendResult = await requestBackendManualTransferAutomation({
          sourceAccountId: transferSourceId,
          sourceCurrency: transferSourceCurr,
          amount: rawAmt,
          date: transferDate,
          description: transferDesc.trim(),
          baseCurrency: currency,
          accounts,
          settings,
          expenses,
          distributeToSavingsVaults: true,
          applyVaultDebits: applyTransferVaultDebits,
          excludedDistributionVaultIds: excludedTransferDistVaultIds,
          excludedDebitVaultIds: Array.from(finalExcludedDebitIds),
          debitOverrides,
        });

        let transfersToSave = backendResult?.transfers;
        let debitsToSave = backendResult?.vaultDebits;

        if (!transfersToSave || transfersToSave.length === 0) {
          const cleanDesc = transferDesc.trim();
          const batchKey = `manual_vault_${Date.now()}`;
          transfersToSave = selectedTransferVaultShares.map((share) => ({
            date: transferDate,
            sourceAccountId: transferSourceId,
            destinationAccountId: share.vaultAccountId,
            sourceCurrency: transferSourceCurr,
            sourceAmount: share.sourceAmount,
            destinationCurrency: share.vaultCurrency,
            destinationAmount: share.destinationAmount,
            exchangeRate: share.exchangeRateToDest,
            amount: share.baseAmount,
            transferType: 'general' as const,
            description: cleanDesc
              ? `${cleanDesc} · ${share.vaultAccountName} (${share.vaultPercentage}%)`
              : `Savings Vault Distribution · ${share.vaultAccountName} (${share.vaultPercentage}%)`,
          }));

          debitsToSave = [];
          if (applyTransferVaultDebits) {
            for (const share of selectedTransferVaultShares) {
              if (finalExcludedDebitIds.has(share.vaultAccountId)) continue;
              const edit = transferDebitEdits[share.vaultAccountId];
              const basePlan = share.debitPlan;

              const rec =
                edit?.recipient !== undefined
                  ? edit.recipient
                  : basePlan?.recipient || share.vaultAccountName;
              const cat =
                edit?.category !== undefined
                  ? edit.category
                  : basePlan?.category || 'Savings Allocation';
              const sub =
                edit?.subcategory !== undefined
                  ? edit.subcategory
                  : basePlan?.subcategory;
              const notesVal =
                edit?.notes !== undefined ? edit.notes : basePlan?.notes;
              const rawDebitAmt =
                edit?.amountStr !== undefined
                  ? roundTo2Decimals(Math.max(0, parseFloat(edit.amountStr) || 0))
                  : share.destinationAmount;
              if (rawDebitAmt <= 0) continue;

              const toBase =
                share.vaultCurrency === currency
                  ? { convertedAmount: rawDebitAmt, exchangeRate2dp: 1 }
                  : convertCurrency2dp(
                      rawDebitAmt,
                      share.vaultCurrency,
                      currency,
                      fxSnapshot
                    );

              const syntheticPlan: PlannedSavingsVaultDebit = {
                vaultAccountId: share.vaultAccountId,
                vaultAccountName: share.vaultAccountName,
                vaultBucketId: share.bucketId,
                vaultPercentage: share.vaultPercentage,
                vaultCurrency: share.vaultCurrency,
                recipient: rec,
                category: cat,
                subcategory: sub,
                subcategoryColor: basePlan?.subcategoryColor,
                description: sub || rec || cat,
                notes: notesVal,
                shareAmountInIncomeCurr: share.sourceAmount,
                debitAmountInVaultCurr: rawDebitAmt,
                debitAmountInBaseCurr: toBase.convertedAmount,
                exchangeRateToBase: toBase.exchangeRate2dp,
                pastMatchCount: basePlan?.pastMatchCount || 0,
              };
              debitsToSave.push(
                plannedVaultDebitToExpensePayload(syntheticPlan, {
                  date: transferDate,
                  batchId: batchKey,
                })
              );
            }
          }
        }

        if (onAddTransfers) {
          await onAddTransfers(transfersToSave);
        } else {
          for (const t of transfersToSave) {
            await onAddTransfer(t);
          }
        }

        if (applyTransferVaultDebits && onAddExpenses && debitsToSave && debitsToSave.length > 0) {
          await onAddExpenses(debitsToSave);
        }

        setTransferAmount('');
        setTransferDesc('');
        resetTransferAutomationState();
        setIsTransferOpen(false);
      } finally {
        setIsSubmittingTransfer(false);
      }
      return;
    }

    const destId = effectiveTransferDestId;
    if (!destId || transferSourceId === destId) {
      return;
    }
    setIsSubmittingTransfer(true);
    try {
      const sourceAcc = accounts.find((a) => a.id === transferSourceId);
      const destAcc = accounts.find((a) => a.id === destId);
      const sourceCurr = getAccountCurrency(sourceAcc, currency);
      const destCurr = getAccountCurrency(destAcc, currency);
      const destConv = convertWithManualOrAutoRate(
        rawAmt,
        sourceCurr,
        destCurr,
        fxSnapshot,
        transferRateMode,
        transferCustomRate
      );
      const baseConv =
        destCurr === currency
          ? destConv
          : convertWithManualOrAutoRate(
              rawAmt,
              sourceCurr,
              currency,
              fxSnapshot,
              sourceCurr === destCurr ? transferRateMode : 'auto',
              sourceCurr === destCurr ? transferCustomRate : undefined
            );

      await onAddTransfer({
        date: transferDate,
        sourceAccountId: transferSourceId,
        destinationAccountId: destId,
        sourceCurrency: sourceCurr,
        sourceAmount: rawAmt,
        destinationCurrency: destCurr,
        destinationAmount: destConv.convertedAmount,
        exchangeRate: destConv.exchangeRate2dp,
        amount: baseConv.convertedAmount,
        description: transferDesc.trim() || 'Account transfer',
        transferType: 'general',
      });
      setTransferAmount('');
      setTransferDesc('');
      resetTransferAutomationState();
      setIsTransferOpen(false);
    } finally {
      setIsSubmittingTransfer(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 pb-4">
        <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
          Accounts
        </h1>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setIsCreateAccountCollapsed((prev) => !prev)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            {isCreateAccountCollapsed
              ? '+ Create Account'
              : 'Collapse Form'}
          </button>

          {accounts.length >= 2 && (
            <button
              type="button"
              onClick={() => {
                const defaultFrom =
                  defaultAccount?.id || operatingAccounts[0]?.id || accounts[0]?.id || '';
                const defaultTo = accounts.find((a) => a.id !== defaultFrom)?.id || '';
                setTransferSourceId(defaultFrom);
                setTransferDestId(defaultTo);
                resetTransferAutomationState();
                setIsTransferOpen(!isTransferOpen);
              }}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              {isTransferOpen ? 'Close Transfer' : 'Transfer Funds'}
            </button>
          )}
          {onNavigateToTab && (
            <button
              type="button"
              onClick={() => onNavigateToTab('flexible_expenses')}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              + Record Expenses
            </button>
          )}
          {onNavigateToTab && (
            <button
              type="button"
              onClick={() => onNavigateToTab('income_log')}
              className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              + Record Income
            </button>
          )}
        </div>
      </div>

      {/* Transfer Funds Drawer (To Account automatically excludes selected From Account) */}
      {isTransferOpen && accounts.length >= 2 && (() => {
        const sourceAcc = accounts.find((a) => a.id === transferSourceId);
        const destAcc = accounts.find((a) => a.id === effectiveTransferDestId);
        const sourceSummary = summaries.find((s) => s.account.id === transferSourceId);
        const sourceCurr = getAccountCurrency(sourceAcc, currency);
        const destCurr = getAccountCurrency(destAcc, currency);
        const rawTransferVal = parseFloat(transferAmount) || 0;
        const effectiveOutflowVal = transferToSavingsVaults
          ? roundTo2Decimals(
              selectedTransferVaultShares.reduce((s, x) => s + x.sourceAmount, 0)
            )
          : rawTransferVal;
        const destConv = convertWithManualOrAutoRate(
          rawTransferVal,
          sourceCurr,
          destCurr,
          fxSnapshot,
          transferRateMode,
          transferCustomRate
        );
        const baseConv =
          destCurr === currency
            ? destConv
            : convertWithManualOrAutoRate(
                rawTransferVal,
                sourceCurr,
                currency,
                fxSnapshot,
                sourceCurr === destCurr ? transferRateMode : 'auto',
                sourceCurr === destCurr ? transferCustomRate : undefined
              );
        const currentSourceBal = sourceSummary
          ? sourceSummary.nativeCurrentCashBalance ?? sourceSummary.currentCashBalance
          : 0;
        const projectedSourceBal = Math.round((currentSourceBal - effectiveOutflowVal) * 100) / 100;
        const isSourceOverdrawn = effectiveOutflowVal > 0 && projectedSourceBal < 0;
        const isSourceWarning =
          !isSourceOverdrawn &&
          effectiveOutflowVal > 0 &&
          currentSourceBal > 0 &&
          effectiveOutflowVal / currentSourceBal >= 0.8;

        return (
          <form
            onSubmit={handleCreateTransfer}
            className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Transfer Funds
              </h3>
              <button
                type="button"
                onClick={() => setIsTransferOpen(false)}
                className="text-xs text-slate-400 hover:text-slate-700"
              >
                Cancel
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  From Account
                </label>
                <select
                  value={transferSourceId}
                  onChange={(e) => {
                    const nextFromId = e.target.value;
                    setTransferSourceId(nextFromId);
                    if (transferDestId === nextFromId || !transferDestId) {
                      const nextValidTo = accounts.find((a) => a.id !== nextFromId);
                      setTransferDestId(nextValidTo?.id || '');
                    }
                  }}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                >
                  {accounts.map((a) => {
                    const aCurr = getAccountCurrency(a, currency);
                    return (
                      <option key={a.id} value={a.id}>
                        {a.name} ({aCurr})
                      </option>
                    );
                  })}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  To Account
                </label>
                {transferToSavingsVaults ? (
                  <div className="w-full rounded-lg border border-emerald-300 bg-emerald-50/70 px-3 py-2 text-xs font-semibold text-emerald-800 truncate">
                    Savings Vaults ({selectedTransferVaultShares.length})
                  </div>
                ) : (
                  <select
                    value={effectiveTransferDestId}
                    onChange={(e) => setTransferDestId(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  >
                    {availableDestinationAccounts.map((a) => {
                      const aCurr = getAccountCurrency(a, currency);
                      return (
                        <option key={a.id} value={a.id}>
                          {a.name} ({aCurr})
                        </option>
                      );
                    })}
                  </select>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Amount ({sourceCurr})
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={transferAmount}
                  onChange={(e) => setTransferAmount(e.target.value)}
                  placeholder="0.00"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Date
                </label>
                <input
                  type="date"
                  required
                  value={transferDate}
                  onChange={(e) => setTransferDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Note
                </label>
                <input
                  type="text"
                  value={transferDesc}
                  onChange={(e) => setTransferDesc(e.target.value)}
                  placeholder="Reason for transfer"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>
            </div>

            {/* Checkbox directly beneath Amount asking if transfer is to Savings Vaults */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 space-y-3">
              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={transferToSavingsVaults}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setTransferToSavingsVaults(checked);
                    if (checked) {
                      setExcludedTransferDistVaultIds([]);
                      setExcludedTransferDebitVaultIds([]);
                    }
                  }}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900 shrink-0"
                />
                <div className="min-w-0">
                  <span className="block text-xs font-semibold text-slate-900">
                    Transfer to Savings Vaults
                  </span>
                  <span className="block text-[11px] text-slate-500">
                    Distribute across each vault rate and apply vault debits
                  </span>
                </div>
              </label>

              {transferToSavingsVaults && transferVaultShares.length > 0 && (
                <div className="space-y-2.5 pt-2.5 border-t border-slate-200/80">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-slate-600">
                    <span>
                      Vault Rate Distribution ({selectedTransferVaultShares.length}/{transferVaultShares.length})
                    </span>
                    <span className="font-mono font-semibold text-slate-900 tabular-nums">
                      Total: {formatAmount(effectiveOutflowVal, sourceCurr)}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {transferVaultShares.map((share) => {
                      const isDistIncluded = !excludedTransferDistVaultIds.includes(
                        share.vaultAccountId
                      );
                      const edit = transferDebitEdits[share.vaultAccountId];
                      const hasDebitOption = Boolean(
                        share.debitPlan || edit?.enabledCustom
                      );
                      const isDebitIncluded =
                        isDistIncluded &&
                        applyTransferVaultDebits &&
                        hasDebitOption &&
                        !excludedTransferDebitVaultIds.includes(share.vaultAccountId);
                      const isEditing =
                        editingTransferVaultDebitId === share.vaultAccountId;

                      const effRecipient =
                        edit?.recipient !== undefined
                          ? edit.recipient
                          : share.debitPlan?.recipient || share.vaultAccountName;
                      const effCategory =
                        edit?.category !== undefined
                          ? edit.category
                          : share.debitPlan?.category || 'Savings Allocation';
                      const effSubcategory =
                        edit?.subcategory !== undefined
                          ? edit.subcategory
                          : share.debitPlan?.subcategory || '';
                      const effNotes =
                        edit?.notes !== undefined
                          ? edit.notes
                          : share.debitPlan?.notes || '';
                      const effDebitAmt =
                        edit?.amountStr !== undefined
                          ? parseFloat(edit.amountStr) || 0
                          : share.destinationAmount;

                      return (
                        <div
                          key={share.vaultAccountId}
                          className={`rounded-lg border px-3 py-2 text-xs space-y-1.5 ${
                            isDistIncluded
                              ? 'border-slate-200 bg-white'
                              : 'border-slate-200/60 bg-slate-100/60 opacity-65'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <label className="flex items-center gap-2 min-w-0 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={isDistIncluded}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  setExcludedTransferDistVaultIds((prev) =>
                                    checked
                                      ? prev.filter((id) => id !== share.vaultAccountId)
                                      : [...prev, share.vaultAccountId]
                                  );
                                }}
                                className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 shrink-0"
                              />
                              <span className="font-semibold text-slate-900 truncate">
                                {share.vaultAccountName}
                              </span>
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-600 shrink-0">
                                {share.vaultPercentage}%
                              </span>
                            </label>
                            <span className="font-mono font-semibold text-emerald-700 tabular-nums shrink-0">
                              +{formatAmount(share.sourceAmount, sourceCurr)}
                              {share.vaultCurrency !== sourceCurr && (
                                <span className="text-slate-500 font-normal">
                                  {' '}({formatAmount(share.destinationAmount, share.vaultCurrency)})
                                </span>
                              )}
                            </span>
                          </div>

                          {isDistIncluded && applyTransferVaultDebits && (
                            <div className="pl-5 pt-1 border-t border-slate-100 space-y-1.5 text-[11px]">
                              {hasDebitOption ? (
                                <div className="flex items-center justify-between gap-2">
                                  <label className="flex items-center gap-1.5 min-w-0 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={isDebitIncluded}
                                      onChange={(e) => {
                                        const checked = e.target.checked;
                                        setExcludedTransferDebitVaultIds((prev) =>
                                          checked
                                            ? prev.filter((id) => id !== share.vaultAccountId)
                                            : [...prev, share.vaultAccountId]
                                        );
                                      }}
                                      className="h-3 w-3 rounded border-slate-300 text-rose-600 shrink-0"
                                    />
                                    <span className="text-slate-700 truncate">
                                      Debit: <strong className="text-slate-900">{effRecipient}</strong>
                                      {effSubcategory || effCategory
                                        ? ` · ${effSubcategory || effCategory}`
                                        : ''}
                                    </span>
                                  </label>
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    <span className="font-mono font-semibold text-rose-700 tabular-nums">
                                      -{formatAmount(effDebitAmt, share.vaultCurrency)}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setEditingTransferVaultDebitId(
                                          isEditing ? null : share.vaultAccountId
                                        )
                                      }
                                      className="rounded border border-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-100"
                                    >
                                      {isEditing ? 'Done' : 'Edit'}
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500">
                                  <span>No prior vault debit matched</span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setTransferDebitEdits((prev) => ({
                                        ...prev,
                                        [share.vaultAccountId]: {
                                          enabledCustom: true,
                                          recipient: share.vaultAccountName,
                                          category: 'Savings Allocation',
                                          subcategory: '',
                                          amountStr: String(share.destinationAmount),
                                          notes: '',
                                        },
                                      }));
                                      setEditingTransferVaultDebitId(share.vaultAccountId);
                                    }}
                                    className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
                                  >
                                    + Set Debit
                                  </button>
                                </div>
                              )}

                              {isEditing && (
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 rounded border border-slate-200 bg-slate-50 p-2">
                                  <input
                                    type="text"
                                    placeholder="To / Cause"
                                    value={effRecipient}
                                    onChange={(e) =>
                                      setTransferDebitEdits((prev) => ({
                                        ...prev,
                                        [share.vaultAccountId]: {
                                          ...prev[share.vaultAccountId],
                                          recipient: e.target.value,
                                        },
                                      }))
                                    }
                                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-900"
                                  />
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    placeholder={`Amount (${share.vaultCurrency})`}
                                    value={
                                      edit?.amountStr !== undefined
                                        ? edit.amountStr
                                        : String(share.destinationAmount)
                                    }
                                    onChange={(e) =>
                                      setTransferDebitEdits((prev) => ({
                                        ...prev,
                                        [share.vaultAccountId]: {
                                          ...prev[share.vaultAccountId],
                                          amountStr: e.target.value,
                                        },
                                      }))
                                    }
                                    className="rounded border border-slate-300 bg-white px-2 py-1 font-mono text-[11px] text-slate-900"
                                  />
                                  <input
                                    type="text"
                                    placeholder="Category"
                                    value={effCategory}
                                    onChange={(e) =>
                                      setTransferDebitEdits((prev) => ({
                                        ...prev,
                                        [share.vaultAccountId]: {
                                          ...prev[share.vaultAccountId],
                                          category: e.target.value,
                                        },
                                      }))
                                    }
                                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-900"
                                  />
                                  <input
                                    type="text"
                                    placeholder="Subcategory"
                                    value={effSubcategory}
                                    onChange={(e) =>
                                      setTransferDebitEdits((prev) => ({
                                        ...prev,
                                        [share.vaultAccountId]: {
                                          ...prev[share.vaultAccountId],
                                          subcategory: e.target.value,
                                        },
                                      }))
                                    }
                                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-900"
                                  />
                                  <input
                                    type="text"
                                    placeholder="Notes (optional)"
                                    value={effNotes}
                                    onChange={(e) =>
                                      setTransferDebitEdits((prev) => ({
                                        ...prev,
                                        [share.vaultAccountId]: {
                                          ...prev[share.vaultAccountId],
                                          notes: e.target.value,
                                        },
                                      }))
                                    }
                                    className="sm:col-span-2 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-900"
                                  />
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <label className="flex items-center gap-2 pt-2 border-t border-slate-200/80 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={applyTransferVaultDebits}
                      onChange={(e) => setApplyTransferVaultDebits(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 shrink-0"
                    />
                    <span className="text-xs font-semibold text-slate-800">
                      Apply automated vault debit for each vault
                    </span>
                  </label>
                </div>
              )}
            </div>

            {effectiveOutflowVal > 0 && sourceAcc && (
              <div
                className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                  isSourceOverdrawn
                    ? 'border-rose-300 bg-rose-50/90 text-rose-800'
                    : isSourceWarning
                    ? 'border-amber-200 bg-amber-50/80 text-amber-800'
                    : 'border-emerald-200/80 bg-emerald-50/60 text-emerald-800'
                }`}
              >
                <span className="font-semibold">
                  {sourceAcc.name} Balance Check:{' '}
                  {isSourceOverdrawn
                    ? 'Exceeds Available Balance'
                    : isSourceWarning
                    ? 'Near Balance Limit'
                    : 'Sufficient Balance'}
                </span>
                <span className="font-mono font-bold tabular-nums">
                  Available: {formatAmount(currentSourceBal, sourceCurr)} → After:{' '}
                  {formatAmount(projectedSourceBal, sourceCurr)}
                </span>
              </div>
            )}

            {!transferToSavingsVaults && (sourceCurr !== destCurr || sourceCurr !== currency) && (
              <div className="space-y-2">
                <FxRateSelector
                  fromCurrency={sourceCurr}
                  toCurrency={sourceCurr !== destCurr ? destCurr : currency}
                  amount={rawTransferVal}
                  fxSnapshot={fxSnapshot}
                  fxRateSource={settings.fxRateSource}
                  rateMode={transferRateMode}
                  customRate={transferCustomRate}
                  onRateModeChange={setTransferRateMode}
                  onCustomRateChange={setTransferCustomRate}
                  compact
                />
                {rawTransferVal > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                    <span className="text-slate-600 font-mono tabular-nums">
                      Applied Rate: 1 {sourceCurr} = {format2PointFloat(destConv.exchangeRate2dp)} {destCurr}
                    </span>
                    <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                      {destAcc?.name || 'To Account'} receives {formatAmount(destConv.convertedAmount, destCurr)}
                      {destCurr !== currency && sourceCurr !== currency
                        ? ` (${formatAmount(baseConv.convertedAmount, currency)})`
                        : ''}
                    </span>
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={
                  isSubmittingTransfer ||
                  (transferToSavingsVaults && selectedTransferVaultShares.length === 0)
                }
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {isSubmittingTransfer
                  ? 'Processing...'
                  : transferToSavingsVaults
                  ? 'Complete Transfer & Automate Vaults'
                  : 'Complete Transfer'}
              </button>
            </div>
          </form>
        );
      })()}

      {/* Main Flowing Workspace: Collapsible Create Account + Accounts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* LEFT COLUMN: Collapsible Create Account Form */}
        <div
          className={`${
            isCreateAccountCollapsed ? 'lg:col-span-12' : 'lg:col-span-4'
          } rounded-xl border border-slate-200/90 bg-white p-5 sm:p-6 transition-all`}
        >
          <div
            onClick={() => setIsCreateAccountCollapsed((prev) => !prev)}
            className={`flex items-center justify-between gap-3 cursor-pointer select-none ${
              isCreateAccountCollapsed ? '' : 'border-b border-slate-100 pb-3.5 mb-4'
            }`}
          >
            <h2 className="font-display text-base font-semibold text-slate-900">
              Create Account
            </h2>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsCreateAccountCollapsed((prev) => !prev);
              }}
              className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 shrink-0"
            >
              <span>{isCreateAccountCollapsed ? 'Expand' : 'Collapse'}</span>
              <svg
                className={`h-3.5 w-3.5 text-slate-500 transition-transform ${
                  isCreateAccountCollapsed ? '' : 'rotate-180'
                }`}
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
              </svg>
            </button>
          </div>

          {!isCreateAccountCollapsed && (
            <form onSubmit={handleCreateAccount} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Account Name
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Ecobank Main, Stanbic Checking, MTN MoMo"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Financial Institution / Provider
                </label>
                <input
                  type="text"
                  value={institution}
                  onChange={(e) => setInstitution(e.target.value)}
                  placeholder="e.g. Ecobank, Stanbic, Commercial Bank"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div className="space-y-3">
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-medium text-slate-700">
                      Account Type
                    </label>
                    <button
                      type="button"
                      onClick={() => setIsAddingCreateType(!isAddingCreateType)}
                      className="text-[11px] font-medium text-slate-600 hover:text-slate-900"
                    >
                      {isAddingCreateType ? 'Cancel' : '+ Add New Type'}
                    </button>
                  </div>

                  <select
                    value={isAddingCreateType ? ADD_NEW_TYPE_VALUE : type}
                    onChange={(e) => {
                      if (e.target.value === ADD_NEW_TYPE_VALUE) {
                        setIsAddingCreateType(true);
                      } else {
                        setIsAddingCreateType(false);
                        setType(e.target.value);
                      }
                    }}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  >
                    <option value="">Select Account Type...</option>
                    {accountTypeOptions.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                    <option value={ADD_NEW_TYPE_VALUE}>+ Add New Account Type...</option>
                  </select>

                  {isAddingCreateType && (
                    <div className="mt-2 flex items-center gap-2">
                      <input
                        type="text"
                        value={newCreateTypeInput}
                        onChange={(e) => setNewCreateTypeInput(e.target.value)}
                        placeholder="Enter new account type..."
                        className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:bg-white focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={handleSaveNewCreateType}
                        disabled={!newCreateTypeInput.trim()}
                        className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 shrink-0"
                      >
                        Save Option
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Currency
                    </label>
                    <select
                      value={accountCurrency}
                      onChange={(e) => setAccountCurrency(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-xs font-semibold text-slate-900 focus:border-slate-900 focus:outline-none"
                    >
                      {SUPPORTED_CURRENCIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Initial Balance ({accountCurrency})
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      value={initialBalance}
                      onChange={(e) => setInitialBalance(e.target.value)}
                      placeholder="0.00 (negative allowed)"
                      className={`w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs tabular-nums focus:border-slate-900 focus:outline-none ${
                        (parseFloat(initialBalance) || 0) < 0
                          ? 'text-rose-600 font-semibold'
                          : 'text-slate-900'
                      }`}
                    />
                  </div>
                </div>

                {accountCurrency !== currency && (
                  <FxRateSelector
                    fromCurrency={accountCurrency}
                    toCurrency={currency}
                    amount={parseFloat(initialBalance) || 0}
                    fxSnapshot={fxSnapshot}
                    fxRateSource={settings.fxRateSource}
                    rateMode={createRateMode}
                    customRate={createCustomRate}
                    onRateModeChange={setCreateRateMode}
                    onCustomRateChange={setCreateCustomRate}
                    compact
                  />
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Description (Optional)
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Purpose of this account"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Accent Color
                </label>
                <div className="flex items-center gap-2">
                  {accountColorSwatches.map((c) => (
                    <button
                      key={c.value}
                      type="button"
                      onClick={() => setColor(c.value)}
                      className={`h-6 w-6 rounded-full border-2 transition-transform ${
                        color === c.value
                          ? 'scale-110 border-slate-900'
                          : 'border-transparent opacity-70 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: c.value }}
                      title={c.label}
                    />
                  ))}
                </div>
              </div>

              {/* Virtual Account Checkbox & Attached Main Account Selector */}
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
                <label className="flex items-start gap-2.5 text-xs text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isVirtual}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setIsVirtual(checked);
                      if (checked && !attachedMainAccountId) {
                        setAttachedMainAccountId(
                          nonVirtualMainAccounts[0]?.id || ''
                        );
                      }
                    }}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                  />
                  <div>
                    <div className="font-semibold text-slate-900">
                      Virtual account for fund management
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Attach to a main account so transfers and spending reflect in both while totals come from the main account.
                    </div>
                  </div>
                </label>

                {isVirtual && nonVirtualMainAccounts.length > 0 && (
                  <div className="pt-1">
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Attached Main Account
                    </label>
                    <select
                      value={
                        attachedMainAccountId || nonVirtualMainAccounts[0]?.id || ''
                      }
                      onChange={(e) => setAttachedMainAccountId(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                    >
                      {nonVirtualMainAccounts.map((mainAcc) => (
                        <option key={mainAcc.id} value={mainAcc.id}>
                          {mainAcc.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              <label className="flex items-center gap-2.5 pt-1 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isDefaultDeposit}
                  onChange={(e) => setIsDefaultDeposit(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                <span>Set as default account for new income transactions</span>
              </label>

              <button
                type="submit"
                disabled={isSubmittingAccount || !name.trim()}
                className="w-full rounded-lg bg-slate-900 py-2.5 px-4 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50 transition-colors"
              >
                {isSubmittingAccount ? 'Creating Account...' : 'Create Account'}
              </button>
            </form>
          )}
        </div>

        {/* RIGHT COLUMN: Accounts Grid */}
        <div
          className={`${
            isCreateAccountCollapsed ? 'lg:col-span-12' : 'lg:col-span-8'
          } space-y-6`}
        >
          {/* Section 1: Operating Accounts (Collapsible, Collapsed by Default, Name & Amount Only on Card) */}
          <div className="rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5">
            <div
              onClick={() => setIsOperatingAccountsCollapsed((prev) => !prev)}
              className={`flex items-center justify-between gap-3 cursor-pointer select-none ${
                isOperatingAccountsCollapsed ? '' : 'border-b border-slate-100 pb-3.5 mb-4'
              }`}
            >
              <h2 className="font-display text-sm sm:text-base font-semibold text-slate-900">
                Operating Accounts ({operatingSummaries.length})
              </h2>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setIsOperatingAccountsCollapsed((prev) => !prev);
                }}
                className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 shrink-0"
              >
                <span>{isOperatingAccountsCollapsed ? 'Expand' : 'Collapse'}</span>
                <svg
                  className={`h-3.5 w-3.5 text-slate-500 transition-transform ${
                    isOperatingAccountsCollapsed ? '' : 'rotate-180'
                  }`}
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              </button>
            </div>

            {!isOperatingAccountsCollapsed && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {operatingSummaries.map((s) => {
                  const cardDisplay = formatAccountCardBalanceByMode(
                    s,
                    settings,
                    fxSnapshot
                  );
                  return (
                    <div
                      key={s.account.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => setHistoryModalAccountId(s.account.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setHistoryModalAccountId(s.account.id);
                        }
                      }}
                      className="cursor-pointer touch-manipulation select-none rounded-xl border border-slate-200/90 bg-white px-4 py-3.5 hover:border-slate-400 hover:shadow-xs active:scale-[0.985] active:bg-slate-50/90 transition-all flex items-center justify-between gap-3"
                    >
                      <h3 className="font-display text-sm font-semibold text-slate-900 break-words min-w-0">
                        {s.account.name}
                      </h3>
                      <div className="text-right shrink-0">
                        <div
                          className={`font-mono text-base font-semibold tabular-nums ${
                            cardDisplay.isNegative
                              ? 'text-rose-600'
                              : 'text-emerald-700'
                          }`}
                        >
                          {cardDisplay.primaryText}
                        </div>
                        {cardDisplay.secondaryText && (
                          <div className="font-mono text-[10px] text-slate-400 tabular-nums">
                            {cardDisplay.secondaryText}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Section 2: Savings Vaults (Collapsible, Collapsed by Default, Clean Name & Amount Only on Card) */}
          <div className="rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5">
            <div
              onClick={() => setIsSavingsVaultsCollapsed((prev) => !prev)}
              className={`flex flex-wrap items-center justify-between gap-2.5 cursor-pointer select-none ${
                isSavingsVaultsCollapsed ? '' : 'border-b border-slate-100 pb-3.5 mb-4'
              }`}
            >
              <h2 className="font-display text-sm sm:text-base font-semibold text-slate-900">
                Savings Vaults ({savingsSummaries.length})
              </h2>
              <div className="flex items-center gap-2 shrink-0">
                {savingsSummaries.length > 0 && onAddExpenses && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleOpenMultiVaultBatch();
                    }}
                    className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                  >
                    Group Credit and Debit
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsSavingsVaultsCollapsed((prev) => !prev);
                  }}
                  className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 shrink-0"
                >
                  <span>{isSavingsVaultsCollapsed ? 'Expand' : 'Collapse'}</span>
                  <svg
                    className={`h-3.5 w-3.5 text-slate-500 transition-transform ${
                      isSavingsVaultsCollapsed ? '' : 'rotate-180'
                    }`}
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                  </svg>
                </button>
              </div>
            </div>

            {!isSavingsVaultsCollapsed && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {savingsSummaries.map((s) => {
                  const cardDisplay = formatAccountCardBalanceByMode(
                    s,
                    settings,
                    fxSnapshot
                  );
                  return (
                    <div
                      key={s.account.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => setHistoryModalAccountId(s.account.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setHistoryModalAccountId(s.account.id);
                        }
                      }}
                      className="cursor-pointer touch-manipulation select-none rounded-xl border border-slate-200/90 bg-white px-4 py-3.5 hover:border-slate-400 hover:shadow-xs active:scale-[0.985] active:bg-slate-50/90 transition-all flex items-center justify-between gap-3"
                    >
                      <h3 className="font-display text-sm font-semibold text-slate-900 break-words min-w-0">
                        {getVaultCleanName(s.account.name)}
                      </h3>
                      <div className="text-right shrink-0">
                        <div
                          className={`font-mono text-base font-semibold tabular-nums ${
                            cardDisplay.isNegative
                              ? 'text-rose-600'
                              : 'text-emerald-700'
                          }`}
                        >
                          {cardDisplay.primaryText}
                        </div>
                        {cardDisplay.secondaryText && (
                          <div className="font-mono text-[10px] text-slate-400 tabular-nums">
                            {cardDisplay.secondaryText}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Pop-Up Modal: Debit or Credit Savings Vault (Mobile-First Bottom Sheet) */}
      {creditVaultAccount && (
        <ModalPortal
          onClose={() => setCreditVaultAccount(null)}
          align="sheet"
          zIndexClass="z-[65]"
          backdropClassName="bg-slate-900/45 backdrop-blur-xs"
          ariaLabel={
            vaultModalMode === 'debit'
              ? 'Debit Savings Vault'
              : 'Credit Savings Vault'
          }
        >
          <div
            className="w-full sm:max-w-lg max-h-[92dvh] sm:max-h-[90vh] flex flex-col rounded-t-2xl sm:rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Sticky Header */}
            <div className="shrink-0 border-b border-slate-100 px-4 sm:px-5 pt-2.5 sm:pt-4 pb-3 bg-white">
              <div className="w-10 h-1 rounded-full bg-slate-200 mx-auto mb-2.5 sm:hidden" />
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="font-display text-base font-semibold text-slate-900">
                    {vaultModalMode === 'debit'
                      ? 'Debit Savings Vault'
                      : 'Credit Savings Vault'}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {vaultModalMode === 'debit'
                      ? `Deduct from ${getVaultCleanName(creditVaultAccount.name)} and its attached main account`
                      : `Credit principal and income earnings to ${getVaultCleanName(creditVaultAccount.name)}`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCreditVaultAccount(null)}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 shrink-0"
                >
                  Close
                </button>
              </div>

              {/* Mode Switcher: Debit vs Credit */}
              <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-slate-100 p-1 mt-3">
                <button
                  type="button"
                  onClick={() => {
                    setVaultModalMode('debit');
                    setSelectedDebitInstanceId('');
                    setSelectedGroupDebitIds([]);
                    setHasCauseEarnings(false);
                    setCauseEarningsAmount('');
                    setCauseCategory(defaultDebitCategoryName);
                    setCauseSubcategory(defaultDebitSubcategoryName);
                  }}
                  className={`rounded-md py-2 px-2.5 text-xs font-semibold transition-colors ${
                    vaultModalMode === 'debit'
                      ? 'bg-rose-600 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Debit Vault (Outflow)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setVaultModalMode('credit');
                    setCauseCategory(incomeCategoryOptions[0] || 'Financial Earnings');
                    setCauseSubcategory(incomeSubcategoryOptions[0] || '');
                    if (activeVaultDebitEntries.length > 1) {
                      const allIds = activeVaultDebitEntries.map((i) => i.expense.id);
                      setCreditScopeMode('group');
                      setSelectedGroupDebitIds(allIds);
                      syncGroupSelectionFields(allIds, activeVaultDebitEntries, causeCurrency);
                    } else if (activeVaultDebitEntries.length === 1) {
                      setCreditScopeMode('single');
                      handleSelectDebitInstanceToCredit(activeVaultDebitEntries[0].expense.id);
                    }
                  }}
                  className={`rounded-md py-2 px-2.5 text-xs font-semibold transition-colors ${
                    vaultModalMode === 'credit'
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Credit Vault (Inflow)
                </button>
              </div>
            </div>

            <form
              id="vault-cause-modal-form"
              onSubmit={handleSubmitCreditCause}
              className="flex-1 overflow-y-auto overscroll-contain px-4 sm:px-5 py-4 space-y-3.5"
            >
              {/* When in Credit Mode and active debits exist: Single vs Group Credit */}
              {vaultModalMode === 'credit' &&
                activeVaultDebitEntries.length > 0 && (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-emerald-950">
                        Committed Debits ({activeVaultDebitEntries.length})
                      </span>
                      <div className="inline-flex rounded-md border border-emerald-200 bg-white p-0.5 text-[11px] font-semibold">
                        <button
                          type="button"
                          onClick={() => {
                            setCreditScopeMode('group');
                            const nextIds =
                              selectedGroupDebitIds.length > 0
                                ? selectedGroupDebitIds
                                : activeVaultDebitEntries.map((i) => i.expense.id);
                            setSelectedGroupDebitIds(nextIds);
                            syncGroupSelectionFields(nextIds, activeVaultDebitEntries, causeCurrency);
                          }}
                          className={`rounded px-2 py-0.5 transition-colors ${
                            creditScopeMode === 'group'
                              ? 'bg-emerald-600 text-white'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          Group Credit
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCreditScopeMode('single');
                            if (!selectedDebitInstanceId && activeVaultDebitEntries[0]) {
                              handleSelectDebitInstanceToCredit(
                                activeVaultDebitEntries[0].expense.id
                              );
                            }
                          }}
                          className={`rounded px-2 py-0.5 transition-colors ${
                            creditScopeMode === 'single'
                              ? 'bg-emerald-600 text-white'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          Single Debit
                        </button>
                      </div>
                    </div>

                    {creditScopeMode === 'group' ? (
                      <div className="space-y-2">
                        {/* Quick Cause Group Chips & Select All / Clear */}
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <div className="flex flex-wrap items-center gap-1">
                            {distinctActiveCauseNames.length > 1 &&
                              distinctActiveCauseNames.map((grp) => {
                                const allGrpSelected = grp.ids.every((id) =>
                                  selectedGroupDebitIds.includes(id)
                                );
                                return (
                                  <button
                                    key={grp.label}
                                    type="button"
                                    onClick={() => {
                                      setSelectedGroupDebitIds(grp.ids);
                                      syncGroupSelectionFields(
                                        grp.ids,
                                        activeVaultDebitEntries,
                                        causeCurrency
                                      );
                                    }}
                                    className={`rounded border px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                                      allGrpSelected &&
                                      selectedGroupDebitIds.length === grp.ids.length
                                        ? 'border-emerald-600 bg-emerald-600 text-white'
                                        : 'border-emerald-200 bg-white text-emerald-900 hover:bg-emerald-100'
                                    }`}
                                  >
                                    {grp.label} ({grp.ids.length})
                                  </button>
                                );
                              })}
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              const allIds = activeVaultDebitEntries.map(
                                (i) => i.expense.id
                              );
                              const nextIds =
                                selectedGroupDebitIds.length === allIds.length
                                  ? []
                                  : allIds;
                              setSelectedGroupDebitIds(nextIds);
                              syncGroupSelectionFields(
                                nextIds,
                                activeVaultDebitEntries,
                                causeCurrency
                              );
                            }}
                            className="text-[11px] font-semibold text-emerald-800 hover:text-emerald-950 underline underline-offset-2 shrink-0"
                          >
                            {selectedGroupDebitIds.length ===
                            activeVaultDebitEntries.length
                              ? 'Clear All'
                              : 'Select All'}
                          </button>
                        </div>

                        <div className="max-h-36 overflow-y-auto space-y-1 pr-0.5">
                          {activeVaultDebitEntries.map((item) => {
                            const isSelected = selectedGroupDebitIds.includes(
                              item.expense.id
                            );
                            return (
                              <label
                                key={item.expense.id}
                                className="flex items-center justify-between gap-2 rounded-md border border-emerald-200/80 bg-white px-2.5 py-1.5 text-[11px] cursor-pointer hover:border-emerald-400"
                              >
                                <span className="flex items-center gap-2 min-w-0">
                                  <input
                                    type="checkbox"
                                    checked={isSelected}
                                    onChange={(e) => {
                                      const checked = e.target.checked;
                                      const nextIds = checked
                                        ? [...selectedGroupDebitIds, item.expense.id]
                                        : selectedGroupDebitIds.filter(
                                            (id) => id !== item.expense.id
                                          );
                                      setSelectedGroupDebitIds(nextIds);
                                      syncGroupSelectionFields(
                                        nextIds,
                                        activeVaultDebitEntries,
                                        causeCurrency
                                      );
                                    }}
                                    className="h-3.5 w-3.5 rounded border-slate-300 text-emerald-600 shrink-0"
                                  />
                                  <span className="min-w-0 truncate">
                                    <span className="font-semibold text-slate-900">
                                      {item.causeLabel}
                                    </span>{' '}
                                    <span className="text-slate-500">
                                      ({formatDateDDMMYYYY(item.expense.date)})
                                    </span>
                                  </span>
                                </span>
                                <span className="font-mono font-semibold text-slate-900 tabular-nums shrink-0">
                                  {formatAmount(
                                    item.remainingCommitted,
                                    item.vaultCurr
                                  )}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      <select
                        value={selectedDebitInstanceId}
                        onChange={(e) =>
                          handleSelectDebitInstanceToCredit(e.target.value)
                        }
                        className="w-full rounded-lg border border-emerald-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:outline-none"
                      >
                        <option value="">Custom / General Credit...</option>
                        {activeVaultDebitEntries.map((item) => (
                          <option key={item.expense.id} value={item.expense.id}>
                            {item.causeLabel} —{' '}
                            {formatAmount(item.remainingCommitted, item.vaultCurr)}{' '}
                            ({formatDateDDMMYYYY(item.expense.date)})
                          </option>
                        ))}
                      </select>
                    )}

                    {/* Exact Amount Committed Indicator */}
                    {selectedCommittedTotalInCauseCurr > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-300/80 bg-white px-2.5 py-1.5 text-xs">
                        <span className="font-medium text-emerald-900">
                          Exact Amount Committed ({selectedActiveVaultDebits.length}{' '}
                          {selectedActiveVaultDebits.length === 1 ? 'debit' : 'debits'})
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-mono font-bold text-emerald-800 tabular-nums">
                            {formatAmount(
                              selectedCommittedTotalInCauseCurr,
                              causeCurrency
                            )}
                          </span>
                          {Math.abs(
                            (parseFloat(causeAmount) || 0) -
                              selectedCommittedTotalInCauseCurr
                          ) > 0.009 && (
                            <button
                              type="button"
                              onClick={() =>
                                setCauseAmount(
                                  String(selectedCommittedTotalInCauseCurr)
                                )
                              }
                              className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800 hover:bg-emerald-100"
                            >
                              Use Exact
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Cause / Description
                </label>
                <input
                  type="text"
                  required
                  value={causeRecipient}
                  onChange={(e) => setCauseRecipient(e.target.value)}
                  placeholder="e.g. Treasury Bond, Mutual Funds, Buying of Lands"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none"
                />
                {vaultModalMode === 'debit' && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {CAUSE_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setCauseRecipient(preset)}
                        className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Date
                  </label>
                  <input
                    type="date"
                    required
                    value={causeDate}
                    onChange={(e) => setCauseDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Currency
                  </label>
                  <select
                    value={causeCurrency}
                    onChange={(e) => setCauseCurrency(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-xs font-semibold text-slate-900 focus:outline-none"
                  >
                    {SUPPORTED_CURRENCIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {vaultModalMode === 'credit'
                      ? `Credit Principal (${causeCurrency})`
                      : `Amount (${causeCurrency})`}
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    required={vaultModalMode === 'debit' || !hasCauseEarnings}
                    value={causeAmount}
                    onChange={(e) => setCauseAmount(e.target.value)}
                    placeholder="0.00"
                    className={`w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs font-semibold text-right tabular-nums focus:outline-none ${
                      vaultModalMode === 'credit'
                        ? 'text-emerald-700'
                        : 'text-rose-600'
                    }`}
                  />
                </div>
              </div>

              {/* Optional Earnings Input in Credit Mode */}
              {vaultModalMode === 'credit' && (
                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
                  <label className="flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={hasCauseEarnings}
                      onChange={(e) => {
                        setHasCauseEarnings(e.target.checked);
                        if (!e.target.checked) setCauseEarningsAmount('');
                      }}
                      className="h-3.5 w-3.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
                    />
                    <span className="text-xs font-semibold text-slate-800">
                      Were there earnings from this commitment?
                    </span>
                  </label>

                  {hasCauseEarnings && (
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Earnings / Returns ({causeCurrency})
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={causeEarningsAmount}
                        onChange={(e) => setCauseEarningsAmount(e.target.value)}
                        placeholder="0.00"
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs font-semibold text-right text-emerald-700 tabular-nums focus:border-emerald-600 focus:outline-none"
                      />
                    </div>
                  )}

                  {(() => {
                    const pAmt = roundTo2Decimals(
                      Math.max(0, parseFloat(causeAmount) || 0)
                    );
                    const eAmt = hasCauseEarnings
                      ? roundTo2Decimals(
                          Math.max(0, parseFloat(causeEarningsAmount) || 0)
                        )
                      : 0;
                    const totalInflow = roundTo2Decimals(pAmt + eAmt);
                    if (totalInflow <= 0) return null;
                    return (
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 pt-2 text-[11px]">
                        <span className="text-slate-600">
                          Principal {formatAmount(pAmt, causeCurrency)}
                          {eAmt > 0
                            ? ` + Earnings ${formatAmount(eAmt, causeCurrency)}`
                            : ''}
                        </span>
                        <span className="font-mono font-bold text-emerald-700 tabular-nums">
                          Total Credit: +{formatAmount(totalInflow, causeCurrency)}
                        </span>
                      </div>
                    );
                  })()}
                </div>
              )}

              {(() => {
                const vaultNativeCurr = getAccountCurrency(creditVaultAccount, currency);
                const rawCauseAmt = roundTo2Decimals(
                  Math.max(0, parseFloat(causeAmount) || 0) +
                    (vaultModalMode === 'credit' && hasCauseEarnings
                      ? Math.max(0, parseFloat(causeEarningsAmount) || 0)
                      : 0)
                );
                if (causeCurrency === vaultNativeCurr && causeCurrency === currency) {
                  return null;
                }
                const targetFxCurr = causeCurrency !== currency ? currency : vaultNativeCurr;
                const baseConv = convertWithManualOrAutoRate(
                  rawCauseAmt,
                  causeCurrency,
                  currency,
                  fxSnapshot,
                  causeRateMode,
                  causeCustomRate
                );
                const vaultConv =
                  vaultNativeCurr === currency
                    ? baseConv
                    : convertWithManualOrAutoRate(
                        rawCauseAmt,
                        causeCurrency,
                        vaultNativeCurr,
                        fxSnapshot,
                        targetFxCurr === vaultNativeCurr ? causeRateMode : 'auto',
                        targetFxCurr === vaultNativeCurr ? causeCustomRate : undefined
                      );
                return (
                  <div className="space-y-1.5">
                    <FxRateSelector
                      fromCurrency={causeCurrency}
                      toCurrency={targetFxCurr}
                      amount={rawCauseAmt}
                      fxSnapshot={fxSnapshot}
                      fxRateSource={settings.fxRateSource}
                      rateMode={causeRateMode}
                      customRate={causeCustomRate}
                      onRateModeChange={setCauseRateMode}
                      onCustomRateChange={setCauseCustomRate}
                      compact
                    />
                    {rawCauseAmt > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                        <span className="text-slate-600 font-mono tabular-nums">
                          Applied Rate: 1 {causeCurrency} = {format2PointFloat(vaultConv.exchangeRate2dp)} {vaultNativeCurr}
                        </span>
                        <span className={`font-mono font-semibold tabular-nums ${vaultModalMode === 'credit' ? 'text-emerald-700' : 'text-rose-600'}`}>
                          {formatAmount(vaultConv.convertedAmount, vaultNativeCurr)}
                          {vaultNativeCurr !== currency ? ` (${formatAmount(baseConv.convertedAmount, currency)})` : ''}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })()}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {vaultModalMode === 'credit'
                      ? 'Category (Income Source)'
                      : 'Category'}
                  </label>
                  {vaultModalMode === 'credit' ? (
                    <select
                      value={
                        incomeCategoryOptions.includes(causeCategory)
                          ? causeCategory
                          : incomeCategoryOptions[0] || 'Financial Earnings'
                      }
                      onChange={(e) => setCauseCategory(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 sm:py-2 text-xs text-slate-900 focus:outline-none"
                    >
                      {incomeCategoryOptions.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                  ) : categoryPreferences.length > 0 ? (
                    <select
                      value={causeCategory}
                      onChange={(e) => {
                        const nextCat = e.target.value;
                        setCauseCategory(nextCat);
                        const matched = categoryPreferences.find(
                          (c) => c.name === nextCat
                        );
                        setCauseSubcategory(matched?.subcategories?.[0] || '');
                      }}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 sm:py-2 text-xs text-slate-900 focus:outline-none"
                    >
                      <option value="">Select Category</option>
                      {!categoryPreferences.some(
                        (cat) => cat.name === defaultDebitCategoryName
                      ) && (
                        <option value={defaultDebitCategoryName}>
                          {defaultDebitCategoryName}
                        </option>
                      )}
                      {categoryPreferences.map((cat) => (
                        <option key={cat.id} value={cat.name}>
                          {cat.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={causeCategory}
                      onChange={(e) => setCauseCategory(e.target.value)}
                      placeholder="Investment and Savings Plans"
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 sm:py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none"
                    />
                  )}
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {vaultModalMode === 'credit'
                      ? 'Subcategory (Source / Origin)'
                      : 'Subcategory'}
                  </label>
                  {vaultModalMode === 'credit' ? (
                    <select
                      value={
                        incomeSubcategoryOptions.includes(causeSubcategory)
                          ? causeSubcategory
                          : incomeSubcategoryOptions[0] || ''
                      }
                      onChange={(e) => setCauseSubcategory(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 sm:py-2 text-xs text-slate-900 focus:outline-none"
                    >
                      {incomeSubcategoryOptions.map((sub) => (
                        <option key={sub} value={sub}>
                          {sub}
                        </option>
                      ))}
                    </select>
                  ) : (() => {
                    const matched = categoryPreferences.find(
                      (c) => c.name === causeCategory
                    );
                    const subs = matched?.subcategories || [];
                    return subs.length > 0 ? (
                      <select
                        value={causeSubcategory}
                        onChange={(e) => setCauseSubcategory(e.target.value)}
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 sm:py-2 text-xs text-slate-900 focus:outline-none"
                      >
                        <option value="">None</option>
                        {subs.map((sub) => (
                          <option key={sub} value={sub}>
                            {sub}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        value={causeSubcategory}
                        onChange={(e) => setCauseSubcategory(e.target.value)}
                        placeholder="Optional subcategory"
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 sm:py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none"
                      />
                    );
                  })()}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Notes
                </label>
                <input
                  type="text"
                  value={causeNotes}
                  onChange={(e) => setCauseNotes(e.target.value)}
                  placeholder="Certificate / reference notes"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 sm:py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none"
                />
              </div>
            </form>

            {/* Sticky Footer */}
            <div className="shrink-0 flex items-center justify-end gap-2 border-t border-slate-100 bg-white px-4 sm:px-5 py-3">
              <button
                type="button"
                onClick={() => setCreditVaultAccount(null)}
                className="flex-1 sm:flex-none rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 sm:py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                form="vault-cause-modal-form"
                disabled={
                  isSubmittingCause ||
                  !causeRecipient.trim() ||
                  (vaultModalMode === 'debit'
                    ? (parseFloat(causeAmount) || 0) <= 0
                    : (parseFloat(causeAmount) || 0) <= 0 &&
                      (!hasCauseEarnings ||
                        (parseFloat(causeEarningsAmount) || 0) <= 0))
                }
                className={`flex-1 sm:flex-none rounded-lg px-4 py-2.5 sm:py-2 text-xs font-semibold text-white disabled:opacity-40 ${
                  vaultModalMode === 'credit'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-rose-600 hover:bg-rose-700'
                }`}
              >
                {isSubmittingCause
                  ? 'Saving...'
                  : vaultModalMode === 'credit'
                  ? creditScopeMode === 'group' &&
                    selectedActiveVaultDebits.length > 1
                    ? `Group Credit (${selectedActiveVaultDebits.length})`
                    : 'Credit Vault'
                  : 'Debit Vault'}
              </button>
            </div>
          </div>
        </ModalPortal>
      )}

      {/* Multi-Vault Group Credit, Interest Earnings, and Debit Modal */}
      {isMultiVaultBatchOpen && (
        <ModalPortal
          onClose={() => setIsMultiVaultBatchOpen(false)}
          align="sheet"
          zIndexClass="z-[65]"
          backdropClassName="bg-slate-900/45 backdrop-blur-xs"
          ariaLabel="Group Credit, Interest Earnings, and Debit"
        >
          <div
            className="w-full sm:max-w-2xl max-h-[92dvh] sm:max-h-[90vh] flex flex-col rounded-t-2xl sm:rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="shrink-0 border-b border-slate-100 px-4 sm:px-5 pt-2.5 sm:pt-4 pb-3 bg-white">
              <div className="w-10 h-1 rounded-full bg-slate-200 mx-auto mb-2.5 sm:hidden" />
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="font-display text-base font-semibold text-slate-900">
                    Group Credit, Interest Earnings, and Debit
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Indicate principal credit, interest earnings, or debit across your savings vaults in one fast save
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsMultiVaultBatchOpen(false)}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 shrink-0"
                >
                  Close
                </button>
              </div>

              <div className="mt-3 space-y-2.5">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    Transaction Date
                  </label>
                  <input
                    type="date"
                    value={multiVaultBatchDate}
                    onChange={(e) => setMultiVaultBatchDate(e.target.value)}
                    className="w-full sm:w-52 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 focus:outline-none"
                  />
                </div>

                {/* Dedicated Categorization for Both Credit (Income) and Debit (Expense) */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/40 p-2.5 space-y-2">
                    <div className="text-[11px] font-semibold text-emerald-800">
                      Credit and Earnings Categorization
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10px] font-medium text-slate-600 mb-0.5">
                          Income Source
                        </label>
                        <select
                          value={multiVaultBatchIncomeCat}
                          onChange={(e) => setMultiVaultBatchIncomeCat(e.target.value)}
                          className="w-full rounded-lg border border-emerald-200 bg-white px-2 py-1.5 text-[11px] text-slate-900 focus:outline-none"
                        >
                          {incomeCategoryOptions.map((cat) => (
                            <option key={cat} value={cat}>
                              {cat}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[10px] font-medium text-slate-600 mb-0.5">
                          Source / Origin
                        </label>
                        <select
                          value={multiVaultBatchIncomeSub}
                          onChange={(e) => setMultiVaultBatchIncomeSub(e.target.value)}
                          className="w-full rounded-lg border border-emerald-200 bg-white px-2 py-1.5 text-[11px] text-slate-900 focus:outline-none"
                        >
                          <option value="">Default</option>
                          {incomeSubcategoryOptions.map((orig) => (
                            <option key={orig} value={orig}>
                              {orig}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-xl border border-rose-200/80 bg-rose-50/40 p-2.5 space-y-2">
                    <div className="text-[11px] font-semibold text-rose-800">
                      Debit Outflow Categorization
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10px] font-medium text-slate-600 mb-0.5">
                          Expense Category
                        </label>
                        <select
                          value={multiVaultBatchDebitCat}
                          onChange={(e) => {
                            const nextCat = e.target.value;
                            setMultiVaultBatchDebitCat(nextCat);
                            const matched = categoryPreferences.find(
                              (c) => c.name === nextCat
                            );
                            setMultiVaultBatchDebitSub(
                              matched?.subcategories?.[0] || ''
                            );
                          }}
                          className="w-full rounded-lg border border-rose-200 bg-white px-2 py-1.5 text-[11px] text-slate-900 focus:outline-none"
                        >
                          {(categoryPreferences.length > 0
                            ? categoryPreferences.map((c) => c.name)
                            : [defaultDebitCategoryName]
                          ).map((cat) => (
                            <option key={cat} value={cat}>
                              {cat}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[10px] font-medium text-slate-600 mb-0.5">
                          Subcategory
                        </label>
                        <select
                          value={multiVaultBatchDebitSub}
                          onChange={(e) => setMultiVaultBatchDebitSub(e.target.value)}
                          className="w-full rounded-lg border border-rose-200 bg-white px-2 py-1.5 text-[11px] text-slate-900 focus:outline-none"
                        >
                          <option value="">Default</option>
                          {(
                            categoryPreferences.find(
                              (c) => c.name === multiVaultBatchDebitCat
                            )?.subcategories || []
                          ).map((sub) => (
                            <option key={sub} value={sub}>
                              {sub}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <form
              id="multi-vault-batch-form"
              onSubmit={handleSubmitMultiVaultBatch}
              className="flex-1 overflow-y-auto overscroll-contain px-4 sm:px-5 py-3.5 space-y-3 bg-slate-50/50"
            >
              {savingsSummaries.map((s) => {
                const draft = multiVaultBatchDrafts[s.account.id] || {
                  selected: false,
                  creditAmount: '',
                  earningsAmount: '',
                  debitAmount: '',
                  note: '',
                };
                const vaultCurr = getAccountCurrency(s.account, currency);
                const cleanName = getVaultCleanName(s.account.name);
                const activeDebitsForVault = getActiveVaultDebitsForAccount(s.account);
                const deployedInVaultCurr = roundTo2Decimals(
                  activeDebitsForVault.reduce(
                    (sum, item) => sum + (item.remainingCommitted || 0),
                    0
                  )
                );
                const vaultAvailBal =
                  s.nativeCurrentCashBalance ?? s.currentCashBalance;
                return (
                  <div
                    key={s.account.id}
                    className={`rounded-xl border p-3.5 space-y-2.5 transition-colors ${
                      draft.selected
                        ? 'border-slate-300 bg-white'
                        : 'border-slate-200/70 bg-slate-50 opacity-60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <label className="flex items-center gap-2.5 min-w-0 cursor-pointer pt-0.5">
                        <input
                          type="checkbox"
                          checked={draft.selected}
                          onChange={(e) =>
                            setMultiVaultBatchDrafts((prev) => ({
                              ...prev,
                              [s.account.id]: {
                                ...draft,
                                selected: e.target.checked,
                              },
                            }))
                          }
                          className="h-4 w-4 rounded border-slate-300 text-emerald-600 shrink-0"
                        />
                        <span className="font-display text-xs font-semibold text-slate-900 truncate">
                          {cleanName}
                        </span>
                      </label>
                      <div className="text-right font-mono shrink-0 leading-tight">
                        <div className="text-xs font-bold text-rose-600 tabular-nums">
                          Deployed: {formatAmount(deployedInVaultCurr, vaultCurr)}
                        </div>
                        <div className="text-[10px] font-medium text-slate-500 tabular-nums mt-0.5">
                          Vault: {formatAmount(vaultAvailBal, vaultCurr)}
                        </div>
                      </div>
                    </div>

                    {draft.selected && (
                      <div className="space-y-2">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <div>
                            <label className="block text-[10px] font-medium text-emerald-800 mb-0.5">
                              Credit Principal ({vaultCurr})
                            </label>
                            <input
                              type="number"
                              inputMode="decimal"
                              min="0"
                              step="0.01"
                              value={draft.creditAmount}
                              onChange={(e) =>
                                setMultiVaultBatchDrafts((prev) => ({
                                  ...prev,
                                  [s.account.id]: {
                                    ...draft,
                                    creditAmount: e.target.value,
                                  },
                                }))
                              }
                              placeholder="0.00"
                              className="w-full rounded-lg border border-emerald-200 bg-white px-2.5 py-2 font-mono text-xs text-right text-emerald-700 focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-medium text-emerald-800 mb-0.5">
                              Interest / Earnings ({vaultCurr})
                            </label>
                            <input
                              type="number"
                              inputMode="decimal"
                              min="0"
                              step="0.01"
                              value={draft.earningsAmount}
                              onChange={(e) =>
                                setMultiVaultBatchDrafts((prev) => ({
                                  ...prev,
                                  [s.account.id]: {
                                    ...draft,
                                    earningsAmount: e.target.value,
                                  },
                                }))
                              }
                              placeholder="0.00"
                              className="w-full rounded-lg border border-emerald-200 bg-white px-2.5 py-2 font-mono text-xs text-right text-emerald-700 focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-medium text-rose-700 mb-0.5">
                              Debit Outflow ({vaultCurr})
                            </label>
                            <input
                              type="number"
                              inputMode="decimal"
                              min="0"
                              step="0.01"
                              value={draft.debitAmount}
                              onChange={(e) =>
                                setMultiVaultBatchDrafts((prev) => ({
                                  ...prev,
                                  [s.account.id]: {
                                    ...draft,
                                    debitAmount: e.target.value,
                                  },
                                }))
                              }
                              placeholder="0.00"
                              className="w-full rounded-lg border border-rose-200 bg-white px-2.5 py-2 font-mono text-xs text-right text-rose-600 focus:outline-none"
                            />
                          </div>
                        </div>

                        <input
                          type="text"
                          value={draft.note}
                          onChange={(e) =>
                            setMultiVaultBatchDrafts((prev) => ({
                              ...prev,
                              [s.account.id]: {
                                ...draft,
                                note: e.target.value,
                              },
                            }))
                          }
                          placeholder="Optional cause or reference note"
                          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none"
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </form>

            <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-white px-4 sm:px-5 py-3">
              {(() => {
                let totalCredit = 0;
                let totalEarn = 0;
                let totalDebit = 0;
                for (const s of savingsSummaries) {
                  const d = multiVaultBatchDrafts[s.account.id];
                  if (!d || !d.selected) continue;
                  const vCurr = getAccountCurrency(s.account, currency);
                  const c = Math.max(0, parseFloat(d.creditAmount) || 0);
                  const e = Math.max(0, parseFloat(d.earningsAmount) || 0);
                  const db = Math.max(0, parseFloat(d.debitAmount) || 0);
                  if (c > 0) totalCredit += convertCurrency2dp(c, vCurr, currency, fxSnapshot).convertedAmount;
                  if (e > 0) totalEarn += convertCurrency2dp(e, vCurr, currency, fxSnapshot).convertedAmount;
                  if (db > 0) totalDebit += convertCurrency2dp(db, vCurr, currency, fxSnapshot).convertedAmount;
                }
                const hasAny = totalCredit > 0 || totalEarn > 0 || totalDebit > 0;
                return (
                  <>
                    <div className="text-[11px] font-mono text-slate-600">
                      {hasAny ? (
                        <span>
                          {totalCredit > 0 ? `Credit +${formatAmount(totalCredit, currency)} ` : ''}
                          {totalEarn > 0 ? `· Earned +${formatAmount(totalEarn, currency)} ` : ''}
                          {totalDebit > 0 ? `· Debit -${formatAmount(totalDebit, currency)}` : ''}
                        </span>
                      ) : (
                        <span>Enter amounts on any selected vault</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 w-full sm:w-auto">
                      <button
                        type="button"
                        onClick={() => setIsMultiVaultBatchOpen(false)}
                        className="flex-1 sm:flex-none rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 sm:py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        form="multi-vault-batch-form"
                        disabled={isSubmittingMultiVaultBatch || !hasAny}
                        className="flex-1 sm:flex-none rounded-lg bg-slate-900 px-4 py-2.5 sm:py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
                      >
                        {isSubmittingMultiVaultBatch ? 'Saving...' : 'Save Batch'}
                      </button>
                    </div>
                  </>
                );
              })()}
            </div>
          </div>
        </ModalPortal>
      )}

      {/* Pop-Up Account History Modal (Mobile-First Bottom Sheet) */}
      {selectedHistorySummary && (
        <ModalPortal
          onClose={() => setHistoryModalAccountId(null)}
          align="sheet"
          zIndexClass="z-[60]"
          backdropClassName="bg-slate-900/45 backdrop-blur-xs"
          ariaLabel="Account history"
        >
          <div
            className="w-full sm:max-w-2xl max-h-[92dvh] sm:max-h-[90vh] flex flex-col rounded-t-2xl sm:rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header with Always-Visible Top-Right Close Button on Mobile and Desktop */}
            <div className="border-b border-slate-100 px-4 sm:px-6 pt-2.5 sm:pt-5 pb-3.5 sm:pb-5 shrink-0 bg-white space-y-3">
              <div className="w-10 h-1 rounded-full bg-slate-200 mx-auto sm:hidden" />
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="h-3 w-3 rounded-full shrink-0"
                      style={{
                        backgroundColor: themeConfig.primary,
                      }}
                    />
                    <h2 className="font-display text-base sm:text-lg font-bold text-slate-900 break-words">
                      {isSavingsVaultAccount(selectedHistorySummary.account, settings)
                        ? getVaultCleanName(selectedHistorySummary.account.name)
                        : selectedHistorySummary.account.name}
                    </h2>
                    {isAccountVirtual(selectedHistorySummary.account, settings) ? (
                      <span className="rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                        Virtual Account
                      </span>
                    ) : (
                      <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                        Main Account
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 mt-1">
                    <span className="break-words">
                      {selectedHistorySummary.account.institution || 'Financial Institution'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="break-words">{selectedHistorySummary.account.type}</span>
                    {selectedHistorySummary.account.isDefaultDeposit &&
                      !isSavingsVaultAccount(selectedHistorySummary.account, settings) && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-medium text-slate-800">Default</span>
                        </>
                      )}
                    {isSavingsVaultAccount(selectedHistorySummary.account, settings) && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono font-semibold text-emerald-700">
                          Rate:{' '}
                          {effectivePillars.find(
                            (p) => p.accountId === selectedHistorySummary.account.id
                          )?.percentage ?? 0}
                          %
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  aria-label="Close"
                  onClick={() => setHistoryModalAccountId(null)}
                  className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-slate-50 min-h-[36px] min-w-[36px] px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 hover:text-slate-900 shrink-0"
                >
                  <svg
                    className="h-4 w-4"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2.25}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M6 18L18 6M6 6l12 12"
                    />
                  </svg>
                  <span className="hidden sm:inline">Close</span>
                </button>
              </div>

              <div>

                {/* Virtual Account & Attached Main Account Controls */}
                {isSavingsVaultAccount(selectedHistorySummary.account, settings) ? (
                  <div className="mt-2.5 flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs">
                    <label className="inline-flex items-center gap-1.5 text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isAccountVirtual(
                          selectedHistorySummary.account,
                          settings
                        )}
                        onChange={(e) =>
                          handleToggleVaultVirtual(
                            selectedHistorySummary.account,
                            e.target.checked
                          )
                        }
                        className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900"
                      />
                      <span className="font-medium">Virtual Vault</span>
                    </label>

                    {isAccountVirtual(
                      selectedHistorySummary.account,
                      settings
                    ) && (
                      <div className="inline-flex items-center gap-1.5">
                        <span className="text-slate-500">Attached to Main:</span>
                        <select
                          value={getVaultCustodianAccountId(
                            selectedHistorySummary.account
                          )}
                          onChange={(e) =>
                            handleAssignVaultCustodian(
                              selectedHistorySummary.account.id,
                              e.target.value
                            )
                          }
                          className="bg-transparent font-semibold text-slate-800 focus:outline-none cursor-pointer"
                        >
                          {nonVirtualMainAccounts.map((op) => (
                            <option key={op.id} value={op.id}>
                              {op.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                ) : isAccountVirtual(
                    selectedHistorySummary.account,
                    settings
                  ) ? (
                  <div className="mt-2.5 inline-flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs">
                    <span className="text-slate-500">Attached to Main Account:</span>
                    <span className="font-semibold text-slate-800">
                      {accounts.find(
                        (a) =>
                          a.id ===
                          resolveAttachedMainAccountId(
                            selectedHistorySummary.account,
                            accounts,
                            settings
                          )
                      )?.name || 'Unassigned'}
                    </span>
                  </div>
                ) : (
                  selectedHistorySummary.attachedAccountsCount > 0 && (
                    <div className="mt-2.5 inline-flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-600">
                      <span>
                        Direct Balance:{' '}
                        <strong
                          className={`font-mono tabular-nums ${
                            selectedHistorySummary.standaloneCashBalance < 0
                              ? 'text-rose-600'
                              : 'text-emerald-700'
                          }`}
                        >
                          {formatAmount(
                            selectedHistorySummary.standaloneCashBalance,
                            currency
                          )}
                        </strong>
                      </span>
                      <span>·</span>
                      <span>
                        Attached Virtual & Vaults (
                        {selectedHistorySummary.attachedAccountsCount}):{' '}
                        <strong
                          className={`font-mono tabular-nums ${
                            selectedHistorySummary.attachedVirtualBalance < 0
                              ? 'text-rose-600'
                              : 'text-emerald-700'
                          }`}
                        >
                          {formatAmount(
                            selectedHistorySummary.attachedVirtualBalance,
                            currency
                          )}
                        </strong>
                      </span>
                    </div>
                  )
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {isSavingsVaultAccount(selectedHistorySummary.account, settings) ? (
                  <>
                    {onAddExpenses && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            const acc = selectedHistorySummary.account;
                            setHistoryModalAccountId(null);
                            openVaultCauseModal(acc, 'debit');
                          }}
                          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                        >
                          Debit Vault
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const acc = selectedHistorySummary.account;
                            setHistoryModalAccountId(null);
                            openVaultCauseModal(acc, 'credit', undefined, 'single');
                          }}
                          className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                        >
                          Credit Vault
                        </button>
                        {(() => {
                          const activeCount = getActiveVaultDebitsForAccount(
                            selectedHistorySummary.account
                          ).length;
                          if (activeCount === 0) return null;
                          return (
                            <button
                              type="button"
                              onClick={() => {
                                const acc = selectedHistorySummary.account;
                                setHistoryModalAccountId(null);
                                openVaultCauseModal(acc, 'credit', undefined, 'group');
                              }}
                              className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                            >
                              Group Credit ({activeCount})
                            </button>
                          );
                        })()}
                      </>
                    )}
                    {onNavigateToTab && (
                      <button
                        type="button"
                        onClick={() => {
                          setHistoryModalAccountId(null);
                          onNavigateToTab('settings');
                        }}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Modify Vault in Settings
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const accToEdit = selectedHistorySummary.account;
                        setHistoryModalAccountId(null);
                        openEditAccountModal(accToEdit);
                      }}
                      className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Edit Account
                    </button>
                    {operatingSummaries.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          const accToDel = selectedHistorySummary.account;
                          setHistoryModalAccountId(null);
                          setPendingConfirm({
                            title: 'Delete Account?',
                            message: `Delete account "${accToDel.name}"?`,
                            confirmLabel: 'Yes, Delete Account',
                            onConfirmAction: () => onDeleteAccount(accToDel.id),
                          });
                        }}
                        className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                      >
                        Delete Account
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            {/* Balance & Flow Summary Strip (Displayed in Account's Indicated Currency) */}
            {(() => {
              const accCurr = getAccountCurrency(selectedHistorySummary.account, currency);
              const nativeAvail =
                selectedHistorySummary.nativeCurrentCashBalance ??
                convertBaseToAccountCurrency(
                  selectedHistorySummary.currentCashBalance,
                  selectedHistorySummary.account,
                  currency,
                  fxSnapshot
                );
              const nativeInit =
                selectedHistorySummary.nativeInitialBalance ??
                (accCurr !== currency &&
                selectedHistorySummary.account.originalInitialBalance !== undefined
                  ? selectedHistorySummary.account.originalInitialBalance
                  : convertBaseToAccountCurrency(
                      selectedHistorySummary.account.initialBalance,
                      selectedHistorySummary.account,
                      currency,
                      fxSnapshot
                    ));
              const nativeInflow = isSavingsVaultAccount(
                selectedHistorySummary.account,
                settings
              )
                ? convertBaseToAccountCurrency(
                    selectedHistorySummary.vaultCreditsIn,
                    selectedHistorySummary.account,
                    currency,
                    fxSnapshot
                  )
                : selectedHistorySummary.nativeGrossDeposited ??
                  convertBaseToAccountCurrency(
                    selectedHistorySummary.grossDeposited,
                    selectedHistorySummary.account,
                    currency,
                    fxSnapshot
                  );
              const nativeTransfersIn =
                selectedHistorySummary.nativeTransfersIn ??
                convertBaseToAccountCurrency(
                  selectedHistorySummary.transfersIn,
                  selectedHistorySummary.account,
                  currency,
                  fxSnapshot
                );
              const nativeOutflow =
                selectedHistorySummary.nativeExpensesPaid !== undefined &&
                selectedHistorySummary.nativeTransfersOut !== undefined
                  ? roundTo2Decimals(
                      selectedHistorySummary.nativeExpensesPaid +
                        selectedHistorySummary.nativeTransfersOut
                    )
                  : convertBaseToAccountCurrency(
                      selectedHistorySummary.expensesPaid +
                        selectedHistorySummary.transfersOut,
                      selectedHistorySummary.account,
                      currency,
                      fxSnapshot
                    );

              return (
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 bg-slate-50/80 border-b border-slate-100 px-5 py-3.5 sm:px-6 shrink-0">
                  <div>
                    <div className="text-[11px] text-slate-500">
                      Available Balance ({accCurr})
                    </div>
                    <div
                      className={`font-mono text-sm font-semibold tabular-nums mt-0.5 break-words ${
                        nativeAvail < 0 ? 'text-rose-600' : 'text-emerald-700'
                      }`}
                    >
                      {formatAmount(nativeAvail, accCurr)}
                    </div>
                    {accCurr !== currency && (
                      <div className="font-mono text-[10px] text-slate-400 tabular-nums mt-0.5">
                        {formatAmount(selectedHistorySummary.currentCashBalance, currency)}
                      </div>
                    )}
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Initial Balance</div>
                    <div
                      className={`font-mono text-sm font-medium tabular-nums mt-0.5 break-words ${
                        nativeInit < 0 ? 'text-rose-600' : 'text-emerald-700'
                      }`}
                    >
                      {formatAmount(nativeInit, accCurr)}
                    </div>
                    {accCurr !== currency && (
                      <div className="font-mono text-[10px] text-slate-400 tabular-nums mt-0.5">
                        {formatAmount(selectedHistorySummary.account.initialBalance, currency)}
                      </div>
                    )}
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">
                      {isSavingsVaultAccount(selectedHistorySummary.account, settings)
                        ? 'Vault Credits In'
                        : `Total Income In (${selectedHistorySummary.incomeCount})`}
                    </div>
                    <div className="font-mono text-sm font-medium text-emerald-700 tabular-nums mt-0.5 break-words">
                      +{formatAmount(nativeInflow, accCurr)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">Transfers In</div>
                    <div className="font-mono text-sm font-medium text-emerald-700 tabular-nums mt-0.5 break-words">
                      +{formatAmount(nativeTransfersIn, accCurr)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">
                      {isSavingsVaultAccount(selectedHistorySummary.account, settings)
                        ? 'Debited for Causes & Out'
                        : 'Expenses & Transfers Out'}
                    </div>
                    <div className="font-mono text-sm font-medium text-rose-600 tabular-nums mt-0.5 break-words">
                      -{formatAmount(nativeOutflow, accCurr)}
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Scrollable Ledger History Content */}
            <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
              {/* Attached Virtual Accounts & Savings Vaults Breakdown for Main Account */}
              {attachedSummariesForSelectedMain.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between text-xs font-semibold text-slate-800">
                    <span>
                      Attached Virtual Accounts & Savings Vaults (
                      {attachedSummariesForSelectedMain.length})
                    </span>
                    <span
                      className={`font-mono tabular-nums ${
                        selectedHistorySummary.attachedVirtualBalance < 0
                          ? 'text-rose-600'
                          : 'text-emerald-700'
                      }`}
                    >
                      {formatAmount(
                        convertBaseToAccountCurrency(
                          selectedHistorySummary.attachedVirtualBalance,
                          selectedHistorySummary.account,
                          currency,
                          fxSnapshot
                        ),
                        getAccountCurrency(selectedHistorySummary.account, currency)
                      )}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {attachedSummariesForSelectedMain.map((vs) => {
                      const vsNative = getAccountNativeBalance(
                        vs.standaloneCashBalance,
                        vs.account,
                        currency,
                        fxSnapshot
                      );
                      return (
                        <div
                          key={vs.account.id}
                          onClick={() => setHistoryModalAccountId(vs.account.id)}
                          className="cursor-pointer rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 hover:border-slate-300 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 break-words">
                              {isSavingsVaultAccount(vs.account, settings)
                                ? getVaultCleanName(vs.account.name)
                                : vs.account.name}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {isSavingsVaultAccount(vs.account, settings)
                                ? 'Savings Vault'
                                : 'Virtual Account'}
                            </div>
                          </div>
                          <span
                            className={`font-mono font-semibold tabular-nums shrink-0 ${
                              vsNative.amount < 0
                                ? 'text-rose-600'
                                : 'text-emerald-700'
                            }`}
                          >
                            {formatAmount(vsNative.amount, vsNative.currency)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {selectedAccountIncomes.length === 0 &&
              incomingRoutedDeductions.length === 0 &&
              selectedAccountTransfers.length === 0 &&
              selectedAccountExpenses.length === 0 &&
              attachedSummariesForSelectedMain.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-400">
                  No activity recorded for {selectedHistorySummary.account.name} yet.
                </div>
              ) : (
                <>
                  {/* Filter, Search, Date Scope, and Grouping Bar inside Account History */}
                  <div className="rounded-xl border border-slate-200 bg-slate-50/90 p-3 space-y-2.5">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                      <div className="relative flex-1 min-w-0">
                        <input
                          type="text"
                          value={historySearchTerm}
                          onChange={(e) => setHistorySearchTerm(e.target.value)}
                          placeholder="Search by source, recipient, category, note, or amount..."
                          className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                        />
                        {historySearchTerm && (
                          <button
                            type="button"
                            onClick={() => setHistorySearchTerm('')}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-slate-400 hover:text-slate-700"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <select
                          aria-label="Filter account history by date"
                          value={historyDatePreset}
                          onChange={(e) =>
                            setHistoryDatePreset(e.target.value as TimeRangePreset)
                          }
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 focus:outline-none"
                        >
                          <option value="all">All Dates</option>
                          <option value="today">Today</option>
                          <option value="this_week">This Week</option>
                          <option value="this_month">This Month</option>
                          <option value="this_quarter">This Quarter</option>
                          <option value="this_year">This Year</option>
                        </select>
                        <div className="inline-flex items-center rounded-lg bg-white border border-slate-200 p-0.5">
                          {(
                            [
                              { id: 'none', label: 'Flat' },
                              { id: 'week', label: 'Wk' },
                              { id: 'month', label: 'Mo' },
                              { id: 'year', label: 'Yr' },
                            ] as { id: RecordGroupPeriod; label: string }[]
                          ).map((g) => (
                            <button
                              key={g.id}
                              type="button"
                              onClick={() => setHistoryGroupBy(g.id)}
                              className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors ${
                                historyGroupBy === g.id
                                  ? 'bg-slate-900 text-white'
                                  : 'text-slate-600 hover:text-slate-900'
                              }`}
                            >
                              {g.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Transaction Type Filter Pills */}
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                      {(
                        isSavingsVaultAccount(selectedHistorySummary.account, settings)
                          ? [
                              {
                                id: 'all' as const,
                                label: `All (${
                                  selectedAccountIncomes.length +
                                  selectedAccountExpenses.length +
                                  selectedAccountTransfers.length
                                })`,
                              },
                              {
                                id: 'debits' as const,
                                label: `Vault Debits (${
                                  selectedAccountExpenses.filter(
                                    (e) => e.vaultAction !== 'credit'
                                  ).length
                                })`,
                              },
                              {
                                id: 'credits' as const,
                                label: `Credits and Earnings (${
                                  selectedAccountExpenses.filter(
                                    (e) => e.vaultAction === 'credit'
                                  ).length
                                })`,
                              },
                              {
                                id: 'transfers' as const,
                                label: `Transfers (${selectedAccountTransfers.length})`,
                              },
                            ]
                          : [
                              {
                                id: 'all' as const,
                                label: `All (${
                                  selectedAccountIncomes.length +
                                  selectedAccountExpenses.length +
                                  selectedAccountTransfers.length
                                })`,
                              },
                              {
                                id: 'income' as const,
                                label: `Income (${selectedAccountIncomes.length})`,
                              },
                              {
                                id: 'expenses' as const,
                                label: `Expenses (${selectedAccountExpenses.length})`,
                              },
                              {
                                id: 'transfers' as const,
                                label: `Transfers (${selectedAccountTransfers.length})`,
                              },
                            ]
                      ).map((pill) => (
                        <button
                          key={pill.id}
                          type="button"
                          onClick={() => setHistoryTypeFilter(pill.id)}
                          className={`rounded-full px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap shrink-0 transition-colors border ${
                            historyTypeFilter === pill.id
                              ? 'border-slate-900 bg-slate-900 text-white'
                              : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900'
                          }`}
                        >
                          {pill.label}
                        </button>
                      ))}
                      {(historyTypeFilter !== 'all' ||
                        historyDatePreset !== 'all' ||
                        historySearchTerm.trim() !== '') && (
                        <button
                          type="button"
                          onClick={() => {
                            setHistoryTypeFilter('all');
                            setHistoryDatePreset('all');
                            setHistorySearchTerm('');
                          }}
                          className="ml-auto text-[11px] font-semibold text-rose-600 hover:underline whitespace-nowrap shrink-0"
                        >
                          Reset
                        </button>
                      )}
                    </div>
                  </div>

                  {filteredHistoryIncomes.length === 0 &&
                    filteredHistoryExpenses.length === 0 &&
                    filteredHistoryTransfers.length === 0 && (
                      <div className="rounded-xl border border-dashed border-slate-200 py-8 text-center text-xs text-slate-500">
                        No transactions match your active filter or search.
                      </div>
                    )}

                  {/* 1. Direct Income Deposits */}
                  {filteredHistoryIncomes.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="text-xs font-semibold text-slate-800">
                        Income Transactions Deposited ({filteredHistoryIncomes.length})
                      </div>
                      <div className="space-y-3">
                        {groupedHistoryIncomes.map((group) => (
                          <div key={group.key} className="space-y-2">
                            {historyGroupBy !== 'none' && (
                              <div className="rounded bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-700">
                                {group.label} ({group.items.length})
                              </div>
                            )}
                            {group.items.map((inc) => {
                              const {
                                nativeGross: incNativeGross,
                                currency: incRecordCurr,
                              } = getIncomeNativeGross(inc, settings, accounts);
                              const depAccId = resolveValidAccountId(
                                inc.accountId,
                                accounts,
                                settings
                              );
                              const depAcc = accountByIdMap.get(depAccId);
                              const subLabel =
                                inc.clientOrSource?.trim() || 'Income';
                              return (
                                <RecordCard
                                  key={inc.id}
                                  topLeftSubcategory={subLabel}
                                  subcategoryColor="#059669"
                                  bottomLeftAccount={
                                    depAcc?.name ||
                                    selectedHistorySummary.account.name
                                  }
                                  topRightAmount={`+${formatAmount(
                                    incNativeGross,
                                    incRecordCurr
                                  )}`}
                                  recordType="income"
                                  bottomRightDate={formatDateDDMMYYYY(inc.date)}
                                  onClick={() => setSelectedPopupIncome(inc)}
                                />
                              );
                            })}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* 2. Expenses, Vault Debits and Vault Credits */}
                  {filteredHistoryExpenses.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="text-xs font-semibold text-slate-800">
                        {isSavingsVaultAccount(selectedHistorySummary.account, settings)
                          ? `Vault Cause Debits and Credits (${filteredHistoryExpenses.length})`
                          : `Expenses Deducted (${filteredHistoryExpenses.length})`}
                      </div>
                      <div className="space-y-2.5">
                        {groupedHistoryExpenses.map((group) => (
                          <div key={group.key} className="space-y-1.5">
                            {historyGroupBy !== 'none' && (
                              <div className="rounded bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-700">
                                {group.label} ({group.items.length})
                              </div>
                            )}
                            <div className="space-y-2">
                              {group.items.map((exp) => {
                                const isCredit = exp.vaultAction === 'credit';
                                const expAccId = resolveValidAccountId(
                                  exp.accountId,
                                  accounts,
                                  settings
                                );
                                const expAcc = accountByIdMap.get(expAccId);
                                const subLabel =
                                  exp.subcategory?.trim() ||
                                  exp.category?.trim() ||
                                  'Expense';
                                const subColor =
                                  historySubcategoryColorMap.get(
                                    `${exp.category || ''}::${subLabel}`
                                  ) || '#e11d48';
                                const expRecordCurr = (
                                  exp.currency || currency
                                ).toUpperCase();
                                const expNativeAmt =
                                  exp.originalAmount !== undefined &&
                                  exp.originalAmount > 0
                                    ? exp.originalAmount
                                    : exp.amount;

                                return (
                                  <RecordCard
                                    key={exp.id}
                                    topLeftSubcategory={subLabel}
                                    subcategoryColor={subColor}
                                    bottomLeftAccount={
                                      expAcc?.name ||
                                      selectedHistorySummary.account.name
                                    }
                                    topRightAmount={`${
                                      isCredit ? '+' : '-'
                                    }${formatAmount(
                                      expNativeAmt,
                                      expRecordCurr
                                    )}`}
                                    recordType={isCredit ? 'income' : 'expense'}
                                    bottomRightDate={formatDateDDMMYYYY(
                                      exp.date
                                    )}
                                    onClick={() => setSelectedPopupExpense(exp)}
                                  />
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* 3. Account, Net Income and Savings Split Transfers */}
                  {filteredHistoryTransfers.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="text-xs font-semibold text-slate-800">
                        Savings Split, Net Income and Account Transfers ({filteredHistoryTransfers.length})
                      </div>
                      <div className="space-y-2.5">
                        {groupedHistoryTransfers.map((group) => (
                          <div key={group.key} className="space-y-1.5">
                            {historyGroupBy !== 'none' && (
                              <div className="rounded bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-700">
                                {group.label} ({group.items.length})
                              </div>
                            )}
                            <div className="space-y-2">
                              {group.items.map((t) => {
                                const isOut =
                                  t.sourceAccountId === historyModalAccountId;
                                const isSavingsSplitTransfer =
                                  t.id.startsWith('trans_sav_');
                                const isNetIncomeTransfer =
                                  t.id.startsWith('trans_net_');
                                const sourceAcc = accountByIdMap.get(
                                  t.sourceAccountId
                                );
                                const destAcc = accountByIdMap.get(
                                  t.destinationAccountId
                                );
                                const transferSubLabel = isSavingsSplitTransfer
                                  ? 'Savings Allocation'
                                  : isNetIncomeTransfer
                                  ? 'Net Income Transfer'
                                  : 'Fund Transfer';

                                return (
                                  <RecordCard
                                    key={t.id}
                                    topLeftSubcategory={transferSubLabel}
                                    subcategoryColor="#2563EB"
                                    bottomLeftAccount={`${
                                      sourceAcc?.name || 'Source'
                                    } → ${destAcc?.name || 'Destination'}`}
                                    topRightAmount={`${
                                      isOut ? '-' : '+'
                                    }${formatAmount(t.amount, currency)}`}
                                    recordType="transfer"
                                    bottomRightDate={formatDateDDMMYYYY(t.date)}
                                    onClick={() => setSelectedPopupTransfer(t)}
                                  />
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {(filteredHistoryIncomes.length > historyVisibleLimit ||
                    filteredHistoryExpenses.length > historyVisibleLimit ||
                    filteredHistoryTransfers.length > historyVisibleLimit) && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
                      <span className="font-mono text-slate-600 tabular-nums">
                        Showing up to {historyVisibleLimit} records per section
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setHistoryVisibleLimit((prev) => prev + 40)}
                          className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
                        >
                          Load 40 More
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setHistoryVisibleLimit(
                              Math.max(
                                filteredHistoryIncomes.length,
                                filteredHistoryExpenses.length,
                                filteredHistoryTransfers.length
                              )
                            )
                          }
                          className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                        >
                          Show All
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </ModalPortal>
      )}

      {/* Pop-Up Edit Account Modal */}
      {editingAccount && (
        <ModalPortal
          onClose={() => setEditingAccount(null)}
          align="sheet"
          zIndexClass="z-[65]"
          backdropClassName="bg-slate-900/40 backdrop-blur-xs"
          ariaLabel="Edit Account"
        >
          <div
            className="w-full sm:max-w-md max-h-[90dvh] sm:max-h-[90vh] overflow-y-auto overflow-x-hidden overscroll-contain touch-pan-y rounded-t-2xl sm:rounded-xl border border-slate-200 bg-white p-5 sm:p-6 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full bg-slate-200 mx-auto mb-3 sm:hidden" />
            <div className="flex items-center justify-between border-b border-slate-100 pb-3.5 mb-4">
              <h2 className="font-display text-base font-semibold text-slate-900">
                Edit Account
              </h2>
              <button
                type="button"
                onClick={() => setEditingAccount(null)}
                className="text-xs text-slate-400 hover:text-slate-700"
              >
                Close
              </button>
            </div>

            <form onSubmit={handleSaveEditAccount} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Account Name
                </label>
                <input
                  type="text"
                  required
                  value={editingAccount.name}
                  onChange={(e) =>
                    setEditingAccount({ ...editingAccount, name: e.target.value })
                  }
                  placeholder="e.g. Ecobank Main, Stanbic Checking, MTN MoMo"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Financial Institution / Provider
                </label>
                <input
                  type="text"
                  value={editingAccount.institution || ''}
                  onChange={(e) =>
                    setEditingAccount({ ...editingAccount, institution: e.target.value })
                  }
                  placeholder="e.g. Ecobank, Stanbic, Commercial Bank"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div className="space-y-3">
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-medium text-slate-700">
                      Account Type
                    </label>
                    <button
                      type="button"
                      onClick={() => setIsAddingEditType(!isAddingEditType)}
                      className="text-[11px] font-medium text-slate-600 hover:text-slate-900"
                    >
                      {isAddingEditType ? 'Cancel' : '+ Add New Type'}
                    </button>
                  </div>

                  <select
                    value={
                      isAddingEditType
                        ? ADD_NEW_TYPE_VALUE
                        : editingAccount.type || 'Operating Account'
                    }
                    onChange={(e) => {
                      if (e.target.value === ADD_NEW_TYPE_VALUE) {
                        setIsAddingEditType(true);
                      } else {
                        setIsAddingEditType(false);
                        setEditingAccount({ ...editingAccount, type: e.target.value });
                      }
                    }}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  >
                    {accountTypeOptions.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                    <option value={ADD_NEW_TYPE_VALUE}>+ Add New Account Type...</option>
                  </select>

                  {isAddingEditType && (
                    <div className="mt-2 flex items-center gap-2">
                      <input
                        type="text"
                        value={newEditTypeInput}
                        onChange={(e) => setNewEditTypeInput(e.target.value)}
                        placeholder="Enter new account type..."
                        className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:bg-white focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={handleSaveNewEditType}
                        disabled={!newEditTypeInput.trim()}
                        className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 shrink-0"
                      >
                        Save Option
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Currency
                    </label>
                    <select
                      value={editAccountCurrency}
                      onChange={(e) => setEditAccountCurrency(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-xs font-semibold text-slate-900 focus:border-slate-900 focus:outline-none"
                    >
                      {SUPPORTED_CURRENCIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Initial Balance ({editAccountCurrency})
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      value={editInitialBalanceStr}
                      onChange={(e) => setEditInitialBalanceStr(e.target.value)}
                      placeholder="0.00 (negative allowed)"
                      className={`w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 font-mono text-xs tabular-nums focus:border-slate-900 focus:outline-none ${
                        (parseFloat(editInitialBalanceStr) || 0) < 0
                          ? 'text-rose-600 font-semibold'
                          : 'text-slate-900'
                      }`}
                    />
                  </div>
                </div>

                {editAccountCurrency !== currency && (
                  <FxRateSelector
                    fromCurrency={editAccountCurrency}
                    toCurrency={currency}
                    amount={parseFloat(editInitialBalanceStr) || 0}
                    fxSnapshot={fxSnapshot}
                    fxRateSource={settings.fxRateSource}
                    rateMode={editRateMode}
                    customRate={editCustomRate}
                    onRateModeChange={setEditRateMode}
                    onCustomRateChange={setEditCustomRate}
                    compact
                  />
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Description (Optional)
                </label>
                <input
                  type="text"
                  value={editingAccount.description || ''}
                  onChange={(e) =>
                    setEditingAccount({ ...editingAccount, description: e.target.value })
                  }
                  placeholder="Purpose of this account"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Accent Color
                </label>
                <div className="flex items-center gap-2">
                  {accountColorSwatches.map((c) => (
                    <button
                      key={c.value}
                      type="button"
                      onClick={() =>
                        setEditingAccount({ ...editingAccount, color: c.value })
                      }
                      className={`h-6 w-6 rounded-full border-2 transition-transform ${
                        (editingAccount.color || themeConfig.primary) === c.value
                          ? 'scale-110 border-slate-900'
                          : 'border-transparent opacity-70 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: c.value }}
                      title={c.label}
                    />
                  ))}
                </div>
              </div>

              {/* Virtual Account Checkbox & Attached Main Account Selector */}
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-2.5">
                <label className="flex items-start gap-2.5 text-xs text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(editingAccount.isVirtual)}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      const validMain = nonVirtualMainAccounts.filter(
                        (m) => m.id !== editingAccount.id
                      );
                      setEditingAccount({
                        ...editingAccount,
                        isVirtual: checked,
                        custodianAccountId: checked
                          ? editingAccount.custodianAccountId ||
                            validMain[0]?.id ||
                            undefined
                          : undefined,
                      });
                    }}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                  />
                  <div>
                    <div className="font-semibold text-slate-900">
                      Virtual account for fund management
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Attach to a main account so transfers and spending reflect in both while totals come from the main account.
                    </div>
                  </div>
                </label>

                {Boolean(editingAccount.isVirtual) && (
                  <div className="pt-1">
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Attached Main Account
                    </label>
                    <select
                      value={
                        editingAccount.custodianAccountId ||
                        nonVirtualMainAccounts.find(
                          (m) => m.id !== editingAccount.id
                        )?.id ||
                        ''
                      }
                      onChange={(e) =>
                        setEditingAccount({
                          ...editingAccount,
                          custodianAccountId: e.target.value,
                        })
                      }
                      className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                    >
                      {nonVirtualMainAccounts
                        .filter((m) => m.id !== editingAccount.id)
                        .map((mainAcc) => (
                          <option key={mainAcc.id} value={mainAcc.id}>
                            {mainAcc.name}
                          </option>
                        ))}
                    </select>
                  </div>
                )}
              </div>

              <label className="flex items-center gap-2.5 pt-1 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(editingAccount.isDefaultDeposit)}
                  onChange={(e) =>
                    setEditingAccount({
                      ...editingAccount,
                      isDefaultDeposit: e.target.checked,
                    })
                  }
                  className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
                />
                <span>Set as default account for new income transactions</span>
              </label>

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingAccount(null)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingEdit || !editingAccount.name.trim()}
                  className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {isSavingEdit ? 'Saving...' : 'Save Account'}
                </button>
              </div>
            </form>
          </div>
        </ModalPortal>
      )}

      {/* Record Detail Pop-Up Modals */}
      <IncomeDetailPopupModal
        income={selectedPopupIncome}
        accounts={accounts}
        settings={settings}
        currency={currency}
        onClose={() => setSelectedPopupIncome(null)}
      />

      <ExpenseDetailPopupModal
        expense={selectedPopupExpense}
        accounts={accounts}
        settings={settings}
        currency={currency}
        onClose={() => setSelectedPopupExpense(null)}
        onEditExpense={onEditExpense}
        onDeleteExpense={onDeleteExpense}
        onCreditVaultInstance={
          selectedPopupExpense &&
          selectedHistorySummary &&
          isSavingsVaultAccount(selectedHistorySummary.account, settings) &&
          selectedPopupExpense.vaultAction !== 'credit' &&
          !selectedPopupExpense.id.startsWith('exp_ded_') &&
          !expenses.some(
            (e) =>
              e.vaultAction === 'credit' &&
              e.linkedExpenseId === selectedPopupExpense.id
          ) &&
          onAddExpenses
            ? (exp) => {
                const acc = selectedHistorySummary.account;
                setHistoryModalAccountId(null);
                openVaultCauseModal(acc, 'credit', exp);
              }
            : undefined
        }
      />

      <TransferDetailPopupModal
        transfer={selectedPopupTransfer}
        accounts={accounts}
        currency={currency}
        onClose={() => setSelectedPopupTransfer(null)}
        onDeleteTransfer={
          selectedPopupTransfer &&
          !selectedPopupTransfer.id.startsWith('trans_sav_') &&
          !selectedPopupTransfer.id.startsWith('trans_net_')
            ? (id) => {
                setPendingConfirm({
                  title: 'Revert Account Transfer?',
                  message: `Revert transfer of ${formatAmount(
                    selectedPopupTransfer.amount,
                    currency
                  )}?`,
                  confirmLabel: 'Yes, Revert Transfer',
                  onConfirmAction: () => onDeleteTransfer(id),
                });
              }
            : selectedPopupTransfer &&
              selectedPopupTransfer.id.startsWith('trans_net_') &&
              onUpdateIncome &&
              selectedPopupTransfer.linkedIncomeId
            ? () => {
                const linkedInc = incomes.find(
                  (i) => i.id === selectedPopupTransfer.linkedIncomeId
                );
                if (!linkedInc) return;
                setPendingConfirm({
                  title: 'Revert Net Income Transfer?',
                  message: `Keep Net Income (${formatAmount(
                    selectedPopupTransfer.amount,
                    currency
                  )}) in the receiving account?`,
                  confirmLabel: 'Yes, Keep in Receiving Account',
                  onConfirmAction: () =>
                    onUpdateIncome({
                      ...linkedInc,
                      netTransferredToAccountId: '__KEEP__',
                      updatedAt: new Date().toISOString(),
                    }),
                });
              }
            : undefined
        }
      />

      {/* Confirmation Check Modal */}
      <ConfirmDeleteModal
        isOpen={Boolean(pendingConfirm)}
        title={pendingConfirm?.title || 'Confirm Delete'}
        message={
          pendingConfirm?.message ||
          'Are you sure you want to delete this item?'
        }
        confirmLabel={pendingConfirm?.confirmLabel || 'Yes, Delete'}
        onCancel={() => setPendingConfirm(null)}
        onConfirm={() => {
          if (pendingConfirm) {
            pendingConfirm.onConfirmAction();
            setPendingConfirm(null);
          }
        }}
      />
    </div>
  );
};
