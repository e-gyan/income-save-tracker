import React, { useState, useMemo, useRef, useEffect, useDeferredValue } from 'react';
import {
  IncomeReceipt,
  IncomeDeductionItem,
  FlexibleExpense,
  FinancialAccount,
  AccountTransfer,
  UserSettings,
  FinancialBudget,
} from '../types/finance.ts';
import {
  checkSpendAgainstBudgetsAndAccount,
} from '../lib/budgetCalculations.ts';
import {
  formatAmount,
  getQuarterFromDate,
  buildDefaultDeductionsForIncome,
  computeDeductionAmount,
  isSavingsDeduction,
  getSavingsCutRateForDate,
  isSavingsVaultAccount,
  getEffectiveExpenseCategoryPreferences,
  resolveDeductionExpenseMapping,
  resolveIntuitiveSubcategoryColor,
  getSubcategoryBadgeStyle,
  DEFAULT_INCOME_SOURCES,
  DEFAULT_INCOME_ORIGINS,
} from '../lib/calculations.ts';
import {
  learnDeductionSuggestions,
  suggestionToIncomeDeductionItem,
  learnSavingsVaultDebitAccount,
  buildAutomatedSavingsVaultDebitPlan,
  plannedVaultDebitToExpensePayload,
  PlannedSavingsVaultDebit,
  learnTopFrequentExpenses,
  FrequentExpenseSuggestion,
  buildManualTransferSavingsVaultPlan,
  requestBackendManualTransferAutomation,
} from '../lib/deductionIntelligence.ts';
import { formatDateDDMMYYYY } from '../lib/dateFilters.ts';
import { ModalPortal } from './ModalPortal.tsx';
import {
  SUPPORTED_CURRENCIES,
  fetchMarketExchangeRates,
  getInitialFxSnapshot,
  getExchangeRate,
  convertCurrency2dp,
  convertWithManualOrAutoRate,
  roundTo2Decimals,
  format2PointFloat,
  getAccountCurrency,
  MarketFxSnapshot,
} from '../lib/currencyService.ts';
import { WrapSelect } from './WrapSelect.tsx';
import { ActiveTab } from './Navigation.tsx';
import { FxRateSelector } from './FxRateSelector.tsx';

interface FloatingQuickActionsProps {
  incomes: IncomeReceipt[];
  expenses: FlexibleExpense[];
  accounts: FinancialAccount[];
  transfers?: AccountTransfer[];
  budgets?: FinancialBudget[];
  settings: UserSettings;
  currency: string;
  onAddIncome: (
    receipt: Omit<IncomeReceipt, 'id' | 'createdAt' | 'updatedAt' | 'userId'>
  ) => Promise<IncomeReceipt | void>;
  onAddExpenses: (
    items: Omit<FlexibleExpense, 'id' | 'createdAt' | 'userId'>[]
  ) => Promise<void>;
  onAddTransfer: (
    transfer: Omit<AccountTransfer, 'id' | 'createdAt'>
  ) => Promise<void>;
  onAddTransfers?: (
    transfers: Omit<AccountTransfer, 'id' | 'createdAt'>[]
  ) => Promise<void>;
  onSaveSettings?: (settings: UserSettings) => Promise<void>;
  onOpenDeductionAgent: () => void;
  onNavigateToExpandedForm: (
    tab: ActiveTab,
    formType: 'income' | 'expense' | 'transfer'
  ) => void;
}

export const FloatingQuickActions: React.FC<FloatingQuickActionsProps> = ({
  incomes,
  expenses,
  accounts,
  transfers = [],
  budgets = [],
  settings,
  currency,
  onAddIncome,
  onAddExpenses,
  onAddTransfer,
  onAddTransfers,
  onSaveSettings,
  onOpenDeductionAgent,
  onNavigateToExpandedForm,
}) => {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [activeModal, setActiveModal] = useState<
    'transfer' | 'income' | 'expense' | null
  >(null);
  const menuContainerRef = useRef<HTMLDivElement>(null);

  const todayStr = new Date().toISOString().split('T')[0];

  const [fxSnapshot, setFxSnapshot] = useState<MarketFxSnapshot>(() =>
    getInitialFxSnapshot(currency, settings.fxRateSource)
  );
  const [transferRateMode, setTransferRateMode] = useState<'auto' | 'custom'>('auto');
  const [transferCustomRate, setTransferCustomRate] = useState('');
  const [incRateMode, setIncRateMode] = useState<'auto' | 'custom'>('auto');
  const [incCustomRate, setIncCustomRate] = useState('');
  const [expRateMode, setExpRateMode] = useState<'auto' | 'custom'>('auto');
  const [expCustomRate, setExpCustomRate] = useState('');

  useEffect(() => {
    let active = true;
    fetchMarketExchangeRates(currency, settings.fxRateSource).then((snap) => {
      if (active) setFxSnapshot(snap);
    });
    return () => {
      active = false;
    };
  }, [currency, settings.fxRateSource]);

  const operatingAccounts = useMemo(
    () => accounts.filter((a) => !isSavingsVaultAccount(a, settings)),
    [accounts, settings]
  );

  const defaultOperatingId =
    settings.defaultAccountId ||
    operatingAccounts.find((a) => a.isDefaultDeposit)?.id ||
    operatingAccounts[0]?.id ||
    accounts[0]?.id ||
    'acc-main-op';

  useEffect(() => {
    if (!isMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(e.target as Node)
      ) {
        setIsMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [isMenuOpen]);

  // --- 1. TRANSFER FUND MODAL STATE ---
  const [transferSourceId, setTransferSourceId] = useState(defaultOperatingId);
  const [transferDestId, setTransferDestId] = useState('');
  const [transferAmount, setTransferAmount] = useState('');
  const [transferDate, setTransferDate] = useState(todayStr);
  const [transferDesc, setTransferDesc] = useState('');
  const [isSubmittingTransfer, setIsSubmittingTransfer] = useState(false);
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

  const availableDestAccounts = useMemo(
    () => accounts.filter((a) => a.id !== transferSourceId),
    [accounts, transferSourceId]
  );

  const effectiveDestId = useMemo(() => {
    if (
      transferDestId &&
      transferDestId !== transferSourceId &&
      availableDestAccounts.some((a) => a.id === transferDestId)
    ) {
      return transferDestId;
    }
    return availableDestAccounts[0]?.id || '';
  }, [transferDestId, transferSourceId, availableDestAccounts]);

  const transferSourceAcc = useMemo(
    () => accounts.find((a) => a.id === transferSourceId),
    [accounts, transferSourceId]
  );
  const transferSourceCurr = getAccountCurrency(transferSourceAcc, currency);
  const numericTransferAmt = roundTo2Decimals(parseFloat(transferAmount) || 0);

  const transferVaultShares = useMemo(
    () =>
      activeModal !== 'transfer' || numericTransferAmt <= 0
        ? []
        : buildManualTransferSavingsVaultPlan({
            amountInSourceCurr: numericTransferAmt,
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
      activeModal,
      numericTransferAmt,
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

  const selectedTransferShares = useMemo(
    () =>
      transferVaultShares.filter(
        (s) => !excludedTransferDistVaultIds.includes(s.vaultAccountId)
      ),
    [transferVaultShares, excludedTransferDistVaultIds]
  );

  const handleOpenTransferModal = () => {
    setIsMenuOpen(false);
    setTransferSourceId(defaultOperatingId);
    setTransferDate(todayStr);
    setTransferAmount('');
    setTransferDesc('');
    setTransferToSavingsVaults(false);
    setApplyTransferVaultDebits(true);
    setExcludedTransferDistVaultIds([]);
    setExcludedTransferDebitVaultIds([]);
    setTransferDebitEdits({});
    setEditingTransferVaultDebitId(null);
    setActiveModal('transfer');
  };

  const handleSubmitTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    const rawAmt = roundTo2Decimals(parseFloat(transferAmount));
    if (isNaN(rawAmt) || rawAmt <= 0 || !transferSourceId) return;

    if (transferToSavingsVaults) {
      if (selectedTransferShares.length === 0) return;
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

        for (const share of selectedTransferShares) {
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
          // Deterministic client fallback if offline
          const cleanDesc = transferDesc.trim();
          const batchKey = `manual_vault_${Date.now()}`;
          transfersToSave = selectedTransferShares.map((share) => ({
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
            for (const share of selectedTransferShares) {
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
          await onAddTransfers(
            transfersToSave.map((t) => ({
              ...t,
              userId: settings.userId,
            }))
          );
        } else {
          for (const t of transfersToSave) {
            await onAddTransfer({
              ...t,
              userId: settings.userId,
            });
          }
        }

        if (applyTransferVaultDebits && debitsToSave && debitsToSave.length > 0) {
          await onAddExpenses(debitsToSave);
        }

        setActiveModal(null);
      } finally {
        setIsSubmittingTransfer(false);
      }
      return;
    }

    if (!effectiveDestId) return;
    setIsSubmittingTransfer(true);
    try {
      const sourceAcc = accounts.find((a) => a.id === transferSourceId);
      const destAcc = accounts.find((a) => a.id === effectiveDestId);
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
        userId: settings.userId,
        date: transferDate,
        sourceAccountId: transferSourceId,
        destinationAccountId: effectiveDestId,
        sourceCurrency: sourceCurr,
        sourceAmount: rawAmt,
        destinationCurrency: destCurr,
        destinationAmount: destConv.convertedAmount,
        exchangeRate: destConv.exchangeRate2dp,
        amount: baseConv.convertedAmount,
        transferType: 'general',
        description: transferDesc.trim() || 'Account transfer',
      });
      setActiveModal(null);
    } finally {
      setIsSubmittingTransfer(false);
    }
  };

  // --- 2. QUICK INCOME MODAL STATE ---
  const [localSavedSources, setLocalSavedSources] = useState<string[]>([]);
  const [localSavedOrigins, setLocalSavedOrigins] = useState<string[]>([]);

  const incomeSourceOptions = useMemo(() => {
    const set = new Set<string>(DEFAULT_INCOME_SOURCES);
    for (const s of settings.incomeSources || []) {
      if (s && s.trim()) set.add(s.trim());
    }
    for (const s of localSavedSources) {
      if (s && s.trim()) set.add(s.trim());
    }
    for (const i of incomes) {
      if (i.clientOrSource && i.clientOrSource.trim()) {
        set.add(i.clientOrSource.trim());
      }
    }
    return Array.from(set);
  }, [settings.incomeSources, localSavedSources, incomes]);

  const incomeOriginOptions = useMemo(() => {
    const set = new Set<string>(DEFAULT_INCOME_ORIGINS);
    for (const o of settings.incomeOrigins || []) {
      if (o && o.trim()) set.add(o.trim());
    }
    for (const o of localSavedOrigins) {
      if (o && o.trim()) set.add(o.trim());
    }
    for (const i of incomes) {
      if (i.notes && i.notes.trim()) set.add(i.notes.trim());
    }
    return Array.from(set);
  }, [settings.incomeOrigins, localSavedOrigins, incomes]);

  const persistQuickIncomeSource = (rawSource: string): string => {
    const trimmed = rawSource.trim();
    if (!trimmed) return '';
    if (!incomeSourceOptions.includes(trimmed)) {
      const nextSources = [...incomeSourceOptions, trimmed];
      setLocalSavedSources((prev) =>
        prev.includes(trimmed) ? prev : [...prev, trimmed]
      );
      if (onSaveSettings) {
        onSaveSettings({
          ...settings,
          incomeSources: nextSources,
          updatedAt: new Date().toISOString(),
        });
      }
    }
    return trimmed;
  };

  const persistQuickIncomeOrigin = (rawOrigin: string): string => {
    const trimmed = rawOrigin.trim();
    if (!trimmed) return '';
    if (!incomeOriginOptions.includes(trimmed)) {
      const nextOrigins = [...incomeOriginOptions, trimmed];
      setLocalSavedOrigins((prev) =>
        prev.includes(trimmed) ? prev : [...prev, trimmed]
      );
      if (onSaveSettings) {
        onSaveSettings({
          ...settings,
          incomeOrigins: nextOrigins,
          updatedAt: new Date().toISOString(),
        });
      }
    }
    return trimmed;
  };

  const [incDate, setIncDate] = useState(todayStr);
  // Income Source and Source start unselected until the user makes a selection
  const [incSource, setIncSource] = useState('');
  const [isCustomIncSource, setIsCustomIncSource] = useState(false);
  const [customIncSourceText, setCustomIncSourceText] = useState('');
  const [incOrigin, setIncOrigin] = useState('');
  const [isCustomIncOrigin, setIsCustomIncOrigin] = useState(false);
  const [customIncOriginText, setCustomIncOriginText] = useState('');
  const [incGross, setIncGross] = useState('');
  const [incCurrency, setIncCurrency] = useState(currency);
  const [incAccountId, setIncAccountId] = useState(defaultOperatingId);
  const [incNetTransferAccountId, setIncNetTransferAccountId] = useState(
    settings.defaultNetIncomeAccountId || ''
  );
  const [incDeductions, setIncDeductions] = useState<IncomeDeductionItem[]>([]);
  const [isSubmittingInc, setIsSubmittingInc] = useState(false);

  const rawIncGross = roundTo2Decimals(parseFloat(incGross) || 0);
  const incConv = convertWithManualOrAutoRate(
    rawIncGross,
    incCurrency,
    currency,
    fxSnapshot,
    incRateMode,
    incCustomRate
  );
  const incFxRate = incConv.exchangeRate2dp;
  const incConvertedToBase = incConv.convertedAmount;
  // Save & compute the income in the account's native currency without conversion
  const numericIncGross = rawIncGross;
  const activeIncQuarter = getQuarterFromDate(incDate);

  const learnedForIncome = useMemo(
    () =>
      learnDeductionSuggestions({
        incomes,
        expenses,
        settings,
        activeDate: incDate,
        activeSource: isCustomIncSource ? customIncSourceText : incSource,
        activeOrigin: isCustomIncOrigin ? customIncOriginText : incOrigin,
        grossAmount: numericIncGross,
        targetCurrency: incCurrency,
        fxSnapshot,
      }).filter((s) => s.isAlreadyDefinedCut),
    [
      incomes,
      expenses,
      settings,
      incDate,
      isCustomIncSource,
      customIncSourceText,
      incSource,
      isCustomIncOrigin,
      customIncOriginText,
      incOrigin,
      numericIncGross,
      incCurrency,
      fxSnapshot,
    ]
  );

  // Sync fixed-value deductions in Quick Record whenever selected currency or FX snapshot changes
  useEffect(() => {
    if (activeModal !== 'income') return;
    const g = roundTo2Decimals(parseFloat(incGross) || 0);
    const defaults = buildDefaultDeductionsForIncome(
      g,
      settings,
      expenses,
      incDate,
      incCurrency,
      fxSnapshot
    );
    setIncDeductions((prev) =>
      prev.map((existing) => {
        if (existing.isCustomRateOverride) {
          return {
            ...existing,
            amount: computeDeductionAmount(g, existing.type, existing.value),
          };
        }
        const matchedDef = defaults.find(
          (d) =>
            d.id === existing.id ||
            d.name.trim().toLowerCase() === existing.name.trim().toLowerCase()
        );
        if (matchedDef) return matchedDef;

        const matchedSug = learnedForIncome.find(
          (s) =>
            s.name.trim().toLowerCase() === existing.name.trim().toLowerCase()
        );
        if (matchedSug && existing.type === 'fixed') {
          return {
            ...existing,
            value: matchedSug.value,
            amount: computeDeductionAmount(g, existing.type, matchedSug.value),
          };
        }
        return existing;
      })
    );
  }, [incCurrency, fxSnapshot, activeModal]);

  const [quickAutomateVaultDebit, setQuickAutomateVaultDebit] = useState<boolean>(
    Boolean(settings.autoDebitSavingsVaults)
  );
  const [excludedQuickAutoVaultIds, setExcludedQuickAutoVaultIds] = useState<
    string[]
  >([]);
  const [quickVaultDebitEdits, setQuickVaultDebitEdits] = useState<
    Record<
      string,
      {
        recipient?: string;
        category?: string;
        subcategory?: string;
        amountStr?: string;
        notes?: string;
      }
    >
  >({});
  const [editingQuickVaultPlanId, setEditingQuickVaultPlanId] = useState<
    string | null
  >(null);
  const [quickDedValueDrafts, setQuickDedValueDrafts] = useState<
    Record<string, string>
  >({});

  const quickSavingsTotal = useMemo(
    () =>
      roundTo2Decimals(
        incDeductions
          .filter((d) => isSavingsDeduction(d))
          .reduce(
            (sum, d) =>
              sum + computeDeductionAmount(rawIncGross, d.type, d.value),
            0
          )
      ),
    [incDeductions, rawIncGross]
  );

  const quickPlannedVaultDebits = useMemo(
    () =>
      buildAutomatedSavingsVaultDebitPlan({
        savingsAmountInIncomeCurr: quickSavingsTotal,
        incomeCurrency: incCurrency || currency,
        incomeDate: incDate,
        incomeSource: isCustomIncSource ? customIncSourceText : incSource,
        expenses,
        accounts,
        settings,
        fxSnapshot,
      }),
    [
      quickSavingsTotal,
      incCurrency,
      currency,
      incDate,
      isCustomIncSource,
      customIncSourceText,
      incSource,
      expenses,
      accounts,
      settings,
      fxSnapshot,
    ]
  );

  const effectiveQuickPlannedVaultDebits: PlannedSavingsVaultDebit[] = useMemo(() => {
    const baseCurr = (currency || 'GHS').trim().toUpperCase();
    return quickPlannedVaultDebits.map((plan) => {
      const edit = quickVaultDebitEdits[plan.vaultAccountId];
      if (!edit) return plan;

      const nextRecipient =
        edit.recipient !== undefined ? edit.recipient : plan.recipient;
      const nextCategory =
        edit.category !== undefined ? edit.category : plan.category;
      const nextSubcategory =
        edit.subcategory !== undefined ? edit.subcategory : plan.subcategory;
      const nextNotes = edit.notes !== undefined ? edit.notes : plan.notes;

      let nextDebitInVault = plan.debitAmountInVaultCurr;
      let nextDebitInBase = plan.debitAmountInBaseCurr;
      if (edit.amountStr !== undefined) {
        const parsed = parseFloat(edit.amountStr);
        nextDebitInVault =
          !isNaN(parsed) && parsed >= 0 ? roundTo2Decimals(parsed) : 0;
        nextDebitInBase =
          plan.vaultCurrency === baseCurr
            ? nextDebitInVault
            : convertCurrency2dp(
                nextDebitInVault,
                plan.vaultCurrency,
                baseCurr,
                fxSnapshot
              ).convertedAmount;
      }

      return {
        ...plan,
        recipient: nextRecipient,
        category: nextCategory,
        subcategory: nextSubcategory || undefined,
        notes: nextNotes || undefined,
        debitAmountInVaultCurr: nextDebitInVault,
        debitAmountInBaseCurr: nextDebitInBase,
      };
    });
  }, [quickPlannedVaultDebits, quickVaultDebitEdits, currency, fxSnapshot]);

  const selectedQuickAutoVaultDebits = useMemo(
    () =>
      effectiveQuickPlannedVaultDebits.filter(
        (p) =>
          !excludedQuickAutoVaultIds.includes(p.vaultAccountId) &&
          p.debitAmountInVaultCurr > 0
      ),
    [effectiveQuickPlannedVaultDebits, excludedQuickAutoVaultIds]
  );

  const handleOpenIncomeModal = () => {
    setIsMenuOpen(false);
    setIncDate(todayStr);
    setIncSource('');
    setIsCustomIncSource(false);
    setCustomIncSourceText('');
    setIncOrigin('');
    setIsCustomIncOrigin(false);
    setCustomIncOriginText('');
    setIncGross('');
    setIncAccountId(defaultOperatingId);
    const defaultIncAcc = accounts.find((a) => a.id === defaultOperatingId);
    const defaultCurr = getAccountCurrency(defaultIncAcc, currency);
    setIncCurrency(defaultCurr);
    setIncNetTransferAccountId(settings.defaultNetIncomeAccountId || '');
    setQuickAutomateVaultDebit(Boolean(settings.autoDebitSavingsVaults));
    setExcludedQuickAutoVaultIds([]);
    setQuickVaultDebitEdits({});
    setEditingQuickVaultPlanId(null);
    setQuickDedValueDrafts({});
    setIncDeductions(
      buildDefaultDeductionsForIncome(
        0,
        settings,
        expenses,
        todayStr,
        defaultCurr,
        fxSnapshot
      )
    );
    setActiveModal('income');
  };

  const handleIncGrossOrDateChange = (
    nextGrossStr: string,
    nextDateStr: string,
    dateChanged = false
  ) => {
    const g = roundTo2Decimals(parseFloat(nextGrossStr) || 0);
    const baseCurr = (currency || 'GHS').toUpperCase();
    const activeCurr = (incCurrency || baseCurr).toUpperCase();
    setIncDeductions((prev) =>
      prev.map((d) => {
        if (dateChanged && isSavingsDeduction(d) && !d.isCustomRateOverride) {
          const matchedCut = (settings.customCuts || []).find(
            (c) =>
              `ded_${c.id}` === d.id ||
              c.name.trim().toLowerCase() === d.name.trim().toLowerCase()
          );
          if (matchedCut) {
            const rawVal = getSavingsCutRateForDate(
              matchedCut,
              nextDateStr
            ).rate;
            const nextVal =
              d.type === 'fixed' && activeCurr !== baseCurr
                ? convertCurrency2dp(rawVal, baseCurr, activeCurr, fxSnapshot)
                    .convertedAmount
                : rawVal;
            return {
              ...d,
              value: nextVal,
              amount: computeDeductionAmount(g, d.type, nextVal),
            };
          }
        }
        return {
          ...d,
          amount: computeDeductionAmount(g, d.type, d.value),
        };
      })
    );
  };

  const handleSubmitIncome = async (e: React.FormEvent) => {
    e.preventDefault();
    const finalSource = (
      isCustomIncSource ? customIncSourceText : incSource
    ).trim();
    const finalOrigin = (
      isCustomIncOrigin ? customIncOriginText : incOrigin
    ).trim();
    if (!finalSource || rawIncGross <= 0) return;

    setIsSubmittingInc(true);
    try {
      persistQuickIncomeSource(finalSource);
      if (finalOrigin) {
        persistQuickIncomeOrigin(finalOrigin);
      }

      const finalizedDeductions = incDeductions
        .filter((d) => d.name.trim() !== '' && d.value > 0)
        .map((d) => {
          const isSav = isSavingsDeduction(d);
          const mapped = !isSav
            ? resolveDeductionExpenseMapping(d, settings, expenses)
            : undefined;
          return {
            ...d,
            value: Number(d.value) || 0,
            amount: computeDeductionAmount(
              rawIncGross,
              d.type,
              Number(d.value) || 0
            ),
            isSavingsSplit: isSav,
            expenseCategory: mapped?.category,
            expenseSubcategory: mapped?.subcategory,
          };
        });
      const totalDedAmt = finalizedDeductions.reduce((s, d) => s + d.amount, 0);
      const totalDedRate =
        rawIncGross > 0
          ? Math.min(100, Math.round(((totalDedAmt / rawIncGross) * 100) * 10) / 10)
          : 0;
      const targetAcc = incAccountId || defaultOperatingId;
      let cleanNetTargetId: string | undefined;
      if (incNetTransferAccountId === '__KEEP__') {
        cleanNetTargetId = '__KEEP__';
      } else if (
        incNetTransferAccountId &&
        incNetTransferAccountId !== targetAcc
      ) {
        cleanNetTargetId = incNetTransferAccountId;
      } else if (
        !incNetTransferAccountId &&
        settings.defaultNetIncomeAccountId &&
        settings.defaultNetIncomeAccountId !== targetAcc
      ) {
        cleanNetTargetId = '__KEEP__';
      }

      const targetAccObj = accounts.find((a) => a.id === targetAcc);
      const activeCurr = (
        incCurrency || getAccountCurrency(targetAccObj, currency)
      ).toUpperCase();

      const createdReceipt = await onAddIncome({
        date: incDate,
        quarter: activeIncQuarter,
        clientOrSource: finalSource,
        category: 'General',
        grossAmount: rawIncGross,
        currency: activeCurr,
        originalGrossAmount: rawIncGross,
        exchangeRate: incFxRate,
        savingsRate: totalDedRate,
        receiptId: `INC-${Date.now().toString().slice(-6)}`,
        accountId: targetAcc,
        netTransferredToAccountId: cleanNetTargetId,
        allocatedDeductions: finalizedDeductions,
        notes: finalOrigin || undefined,
      });

      if (quickAutomateVaultDebit && selectedQuickAutoVaultDebits.length > 0) {
        const batchKey = `auto_vault_debit_${
          (createdReceipt && createdReceipt.id) || Date.now()
        }`;
        const autoDebitPayloads = selectedQuickAutoVaultDebits.map((plan) =>
          plannedVaultDebitToExpensePayload(plan, {
            date: incDate,
            batchId: batchKey,
            incomeSource: finalSource,
          })
        );
        await onAddExpenses(autoDebitPayloads);
      }

      setActiveModal(null);
    } finally {
      setIsSubmittingInc(false);
    }
  };

  // --- 3. QUICK EXPENSE MODAL STATE ---
  const expenseCategories = useMemo(
    () => getEffectiveExpenseCategoryPreferences(settings, expenses),
    [settings, expenses]
  );

  const [expDate, setExpDate] = useState(todayStr);
  const [expAccountId, setExpAccountId] = useState(defaultOperatingId);
  const [expRecipient, setExpRecipient] = useState('');
  const [expCategory, setExpCategory] = useState(
    expenseCategories[0]?.name || 'Utilities'
  );
  const [expSubcategory, setExpSubcategory] = useState(
    expenseCategories[0]?.subcategories?.[0] || ''
  );
  const [expCurrency, setExpCurrency] = useState(currency);
  const [expAmount, setExpAmount] = useState('');
  const [expNotes, setExpNotes] = useState('');
  const [expManualAccountOverride, setExpManualAccountOverride] = useState(false);
  const [isSubmittingExp, setIsSubmittingExp] = useState(false);

  const activeExpSubcategories = useMemo(() => {
    const matched = expenseCategories.find((c) => c.name === expCategory);
    return matched?.subcategories || [];
  }, [expenseCategories, expCategory]);

  const deferredExpAmount = useDeferredValue(expAmount);
  const deferredExpRecipient = useDeferredValue(expRecipient);

  const learnedExpVaultDebit = useMemo(
    () =>
      activeModal !== 'expense'
        ? null
        : learnSavingsVaultDebitAccount({
            expenses,
            accounts,
            settings,
            recipient: deferredExpRecipient,
            category: expCategory,
            subcategory: expSubcategory,
          }),
    [activeModal, expenses, accounts, settings, deferredExpRecipient, expCategory, expSubcategory]
  );

  const topFrequentExpenses = useMemo(
    () =>
      activeModal !== 'expense'
        ? []
        : learnTopFrequentExpenses({
            expenses,
            accounts,
            settings,
            currency,
            limit: 5,
          }),
    [activeModal, expenses, accounts, settings, currency]
  );

  const quickExpenseSpendEval = useMemo(() => {
    if (activeModal !== 'expense') return null;
    const rawExpAmt = parseFloat(deferredExpAmount) || 0;
    if (rawExpAmt <= 0) return null;
    return checkSpendAgainstBudgetsAndAccount({
      date: expDate,
      accountId: expAccountId,
      category: expCategory,
      subcategory: expSubcategory,
      amount: rawExpAmt,
      currency: expCurrency,
      budgets,
      expenses,
      incomes,
      accounts,
      transfers,
      settings,
      fxSnapshot,
    });
  }, [
    activeModal,
    deferredExpAmount,
    expDate,
    expAccountId,
    expCategory,
    expSubcategory,
    expCurrency,
    budgets,
    expenses,
    incomes,
    accounts,
    transfers,
    settings,
    fxSnapshot,
  ]);

  const handleApplyFrequentExpense = (sug: FrequentExpenseSuggestion) => {
    setExpManualAccountOverride(Boolean(sug.accountId));
    setExpAccountId(sug.accountId || defaultOperatingId);
    setExpCurrency(sug.currency || currency);
    setExpCategory(sug.category || expenseCategories[0]?.name || 'Utilities');
    setExpSubcategory(sug.subcategory || '');
    setExpRecipient('');
    setExpAmount(sug.typicalAmount > 0 ? String(sug.typicalAmount) : '');
    setExpNotes('');
  };

  // Auto-select learned Savings Vault debit account when matching past vault-debit expenses (unless user picked account)
  useEffect(() => {
    if (activeModal !== 'expense' || !learnedExpVaultDebit || expManualAccountOverride) return;
    setExpAccountId(learnedExpVaultDebit.vaultAccountId);
    setExpCurrency(learnedExpVaultDebit.vaultCurrency);
  }, [learnedExpVaultDebit, activeModal, expManualAccountOverride]);

  // Keep expAccountId synced to a valid account when accounts hydrate
  useEffect(() => {
    if (!defaultOperatingId) return;
    if (!expAccountId || !accounts.some((a) => a.id === expAccountId)) {
      setExpAccountId(defaultOperatingId);
    }
  }, [accounts, defaultOperatingId, expAccountId]);

  const handleOpenExpenseModal = () => {
    setIsMenuOpen(false);
    setExpManualAccountOverride(false);
    setExpDate(todayStr);
    setExpAccountId(defaultOperatingId);
    const defaultExpAcc = accounts.find((a) => a.id === defaultOperatingId);
    setExpCurrency(getAccountCurrency(defaultExpAcc, currency));
    setExpRecipient('');
    const firstCat = expenseCategories[0]?.name || 'Utilities';
    setExpCategory(firstCat);
    setExpSubcategory(expenseCategories[0]?.subcategories?.[0] || '');
    setExpAmount('');
    setExpNotes('');
    setActiveModal('expense');
  };

  const handleSubmitExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    const rawAmt = roundTo2Decimals(parseFloat(expAmount));
    if (isNaN(rawAmt) || rawAmt <= 0 || !expAccountId) return;
    setIsSubmittingExp(true);
    try {
      const selectedAcc = accounts.find((a) => a.id === expAccountId);
      const selectedCurr = (
        expCurrency || getAccountCurrency(selectedAcc, currency)
      ).toUpperCase();
      const { convertedAmount, exchangeRate2dp } = convertWithManualOrAutoRate(
        rawAmt,
        selectedCurr,
        currency,
        fxSnapshot,
        expRateMode,
        expCustomRate
      );
      const toLabel = expRecipient.trim();
      const noteLabel = expNotes.trim();
      const catLabel = expCategory || 'General';
      const subLabel = expSubcategory || undefined;
      const subColor = subLabel
        ? resolveIntuitiveSubcategoryColor(
            subLabel,
            catLabel,
            settings,
            expenses
          )
        : undefined;

      await onAddExpenses([
        {
          date: expDate,
          accountId: expAccountId,
          recipient: toLabel || undefined,
          category: catLabel,
          subcategory: subLabel,
          subcategoryColor: subColor,
          notes: noteLabel || undefined,
          description: subLabel || catLabel,
          currency: selectedCurr,
          originalAmount: rawAmt,
          exchangeRate: exchangeRate2dp,
          amount: convertedAmount,
        },
      ]);
      setActiveModal(null);
    } finally {
      setIsSubmittingExp(false);
    }
  };

  return (
    <>
      {/* Floating Bottom-Right + Button and Pop-Up Menu Right On Top */}
      <div
        ref={menuContainerRef}
        className="fixed bottom-20 right-4 sm:bottom-22 sm:right-6 z-40 flex flex-col items-end"
      >
        {isMenuOpen && (
          <div className="mb-3 w-64 rounded-2xl border-2 border-slate-200 bg-white p-2.5 shadow-2xl space-y-1.5">
            <div className="flex items-center justify-between px-3 py-1.5 border-b border-slate-100">
              <span className="font-display text-xs font-extrabold uppercase tracking-wider text-slate-900">
                Quick Record
              </span>
              
            </div>

            <button
              type="button"
              onClick={handleOpenTransferModal}
              className="w-full flex items-center justify-between gap-3 rounded-xl px-2.5 py-2.5 text-left hover:bg-slate-100 transition-colors group"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-slate-100 text-slate-900 group-hover:bg-slate-900 group-hover:text-white transition-colors">
                  <svg
                    className="h-4.5 w-4.5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2.75}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M7 16V4m0 0L3 8m4-4l4 4m6 0v12m0 0l4-4m-4 4l-4-4"
                    />
                  </svg>
                </span>
                <div className="min-w-0">
                  <div className="font-display text-sm font-extrabold text-slate-900 leading-tight">
                    Transfer Fund
                  </div>
                  
                </div>
              </div>
              <svg
                className="h-4 w-4 text-slate-400 group-hover:text-slate-900 shrink-0"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2.75}
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
              </svg>
            </button>

            <button
              type="button"
              onClick={handleOpenIncomeModal}
              className="w-full flex items-center justify-between gap-3 rounded-xl px-2.5 py-2.5 text-left hover:bg-emerald-50/80 transition-colors group"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-emerald-300 bg-emerald-50 text-emerald-700 group-hover:bg-emerald-600 group-hover:text-white transition-colors">
                  <svg
                    className="h-5 w-5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={3}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M12 5v14m-7-7h14"
                    />
                  </svg>
                </span>
                <div className="min-w-0">
                  <div className="font-display text-sm font-extrabold text-slate-900 leading-tight">
                    Income
                  </div>
                </div>
              </div>
              <svg
                className="h-4 w-4 text-slate-400 group-hover:text-emerald-700 shrink-0"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2.75}
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
              </svg>
            </button>

            <button
              type="button"
              onClick={handleOpenExpenseModal}
              className="w-full flex items-center justify-between gap-3 rounded-xl px-2.5 py-2.5 text-left hover:bg-rose-50/80 transition-colors group"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-rose-300 bg-rose-50 text-rose-700 group-hover:bg-rose-600 group-hover:text-white transition-colors">
                  <svg
                    className="h-5 w-5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={3}
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 12H5" />
                  </svg>
                </span>
                <div className="min-w-0">
                  <div className="font-display text-sm font-extrabold text-slate-900 leading-tight">
                    Expense
                  </div>
                </div>
              </div>
              <svg
                className="h-4 w-4 text-slate-400 group-hover:text-rose-700 shrink-0"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2.75}
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
              </svg>
            </button>

            <div className="border-t border-slate-100 my-1 pt-1">
              <button
                type="button"
                onClick={() => {
                  setIsMenuOpen(false);
                  onOpenDeductionAgent();
                }}
                className="w-full flex items-center justify-between gap-3 rounded-xl px-2.5 py-2.5 text-left hover:bg-slate-100 transition-colors group"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-slate-900 text-white">
                    <svg
                      className="h-4.5 w-4.5"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                      strokeWidth={2.5}
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M13 10V3L4 14h7v7l9-11h-7z"
                      />
                    </svg>
                  </span>
                  <div className="min-w-0">
                    <div className="font-display text-sm font-extrabold text-slate-900 leading-tight">
                      App Assistant
                    </div>
                  </div>
                </div>
                <span className="rounded-md bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] font-extrabold text-white shrink-0">
                  AI
                </span>
              </button>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={() => setIsMenuOpen((prev) => !prev)}
          aria-label="Quick Record Actions"
          aria-expanded={isMenuOpen}
          style={{ backgroundColor: 'var(--app-accent)' }}
          className="h-14 w-14 rounded-full text-white shadow-2xl ring-2 ring-white/90 hover:opacity-95 focus:outline-none flex items-center justify-center transition-transform duration-150 active:scale-95"
        >
          <svg
            className={`h-7 w-7 transition-transform duration-150 ${
              isMenuOpen ? 'rotate-45' : ''
            }`}
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={3.25}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 5v14m-7-7h14" />
          </svg>
        </button>
      </div>

      {/* 1. Transfer Fund Modal */}
      {activeModal === 'transfer' && (
        <ModalPortal
          onClose={() => setActiveModal(null)}
          align="sheet"
          zIndexClass="z-[65]"
          ariaLabel="Transfer Fund"
        >
          <div
            className="w-full sm:max-w-md max-h-[90dvh] sm:max-h-[90vh] overflow-y-auto overflow-x-hidden overscroll-contain touch-pan-y rounded-t-2xl sm:rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full bg-slate-200 mx-auto sm:hidden" />
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h3 className="font-display text-base font-extrabold text-slate-900">
                  Transfer Fund
                </h3>
                <p className="text-xs font-semibold text-slate-500">
                  Move funds between operating accounts and savings vaults
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setActiveModal(null);
                    onNavigateToExpandedForm('accounts', 'transfer');
                  }}
                  className="text-xs font-bold text-slate-600 hover:text-slate-900 underline"
                >
                  Full View
                </button>
                <button
                  type="button"
                  onClick={() => setActiveModal(null)}
                  className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  Close
                </button>
              </div>
            </div>

            <form onSubmit={handleSubmitTransfer} className="space-y-3.5">
            {(() => {
              const sourceAcc = accounts.find((a) => a.id === transferSourceId);
              const destAcc = accounts.find((a) => a.id === effectiveDestId);
              const sourceCurr = getAccountCurrency(sourceAcc, currency);
              const destCurr = getAccountCurrency(destAcc, currency);
              const rawAmt = parseFloat(transferAmount) || 0;
              const destConv = convertWithManualOrAutoRate(
                rawAmt,
                sourceCurr,
                destCurr,
                fxSnapshot,
                transferRateMode,
                transferCustomRate
              );
              return (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        From Account
                      </label>
                      <WrapSelect
                        value={transferSourceId}
                        onChange={(val) => setTransferSourceId(val)}
                        options={accounts.map((a) => ({
                          value: a.id,
                          label: `${a.name} (${getAccountCurrency(a, currency)})`,
                        }))}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        To Account
                      </label>
                      {transferToSavingsVaults ? (
                        <div className="w-full rounded-lg border border-emerald-300 bg-emerald-50/70 px-3 py-2 text-xs font-semibold text-emerald-800 truncate">
                          Savings Vaults ({selectedTransferShares.length})
                        </div>
                      ) : (
                        <WrapSelect
                          value={effectiveDestId}
                          onChange={(val) => setTransferDestId(val)}
                          options={availableDestAccounts.map((a) => ({
                            value: a.id,
                            label: `${a.name} (${getAccountCurrency(a, currency)})`,
                          }))}
                        />
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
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
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                    </div>
                  </div>

                  {/* Checkbox directly beneath Amount asking if transfer is to Savings Vaults */}
                  <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 space-y-2.5">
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
                      <div className="space-y-2 pt-2 border-t border-slate-200/80">
                        <div className="flex items-center justify-between text-[11px] font-medium text-slate-600">
                          <span>Vault Rate Distribution ({selectedTransferShares.length}/{transferVaultShares.length})</span>
                          <span className="font-mono font-semibold text-slate-900 tabular-nums">
                            {formatAmount(
                              roundTo2Decimals(
                                selectedTransferShares.reduce((s, x) => s + x.sourceAmount, 0)
                              ),
                              sourceCurr
                            )}
                          </span>
                        </div>

                        <div className="space-y-1.5 max-h-52 overflow-y-auto pr-0.5">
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
                                className={`rounded-lg border px-2.5 py-2 text-[11px] space-y-1.5 ${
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
                                  <div className="pl-5 pt-1 border-t border-slate-100 space-y-1.5">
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

                        <label className="flex items-center gap-2 pt-1.5 border-t border-slate-200/80 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={applyTransferVaultDebits}
                            onChange={(e) => setApplyTransferVaultDebits(e.target.checked)}
                            className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 shrink-0"
                          />
                          <span className="text-[11px] font-semibold text-slate-800">
                            Apply automated vault debit for each vault
                          </span>
                        </label>
                      </div>
                    )}
                  </div>

                  {!transferToSavingsVaults && (sourceCurr !== destCurr || sourceCurr !== currency) && (
                    <div className="space-y-1.5">
                      <FxRateSelector
                        fromCurrency={sourceCurr}
                        toCurrency={sourceCurr !== destCurr ? destCurr : currency}
                        amount={rawAmt}
                        fxSnapshot={fxSnapshot}
                        fxRateSource={settings.fxRateSource}
                        rateMode={transferRateMode}
                        customRate={transferCustomRate}
                        onRateModeChange={setTransferRateMode}
                        onCustomRateChange={setTransferCustomRate}
                        compact
                      />
                      {rawAmt > 0 && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                          <span className="font-mono text-slate-600 tabular-nums">
                            Applied Rate: 1 {sourceCurr} = {format2PointFloat(destConv.exchangeRate2dp)} {destCurr}
                          </span>
                          <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                            {destAcc?.name || 'To Account'} gets {formatAmount(destConv.convertedAmount, destCurr)}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </>
              );
            })()}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Note (Optional)
                </label>
                <input
                  type="text"
                  value={transferDesc}
                  onChange={(e) => setTransferDesc(e.target.value)}
                  placeholder="Purpose of transfer"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setActiveModal(null)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    isSubmittingTransfer ||
                    (transferToSavingsVaults && selectedTransferShares.length === 0)
                  }
                  className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-extrabold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {isSubmittingTransfer
                    ? 'Processing...'
                    : transferToSavingsVaults
                    ? 'Transfer and Automate Vaults'
                    : 'Record Transfer'}
                </button>
              </div>
            </form>
          </div>
        </ModalPortal>
      )}

      {/* 2. Quick Record Income Modal */}
      {activeModal === 'income' && (
        <ModalPortal
          onClose={() => setActiveModal(null)}
          align="sheet"
          zIndexClass="z-[65]"
          ariaLabel="Record Income"
        >
          <div
            className="w-full sm:max-w-xl max-h-[90dvh] sm:max-h-[90vh] overflow-y-auto overflow-x-hidden overscroll-contain touch-pan-y rounded-t-2xl sm:rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full bg-slate-200 mx-auto sm:hidden" />
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h3 className="font-display text-base font-extrabold text-slate-900">
                  Record Income ({activeIncQuarter})
                </h3>
                <p className="text-xs font-semibold text-slate-500">
                  Suggested deductions are matched to your history and {activeIncQuarter} rates
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setActiveModal(null);
                    onNavigateToExpandedForm('income_log', 'income');
                  }}
                  className="text-xs font-bold text-slate-600 hover:text-slate-900 underline"
                >
                  Full View
                </button>
                <button
                  type="button"
                  onClick={() => setActiveModal(null)}
                  className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  Close
                </button>
              </div>
            </div>

            <form onSubmit={handleSubmitIncome} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Date ({activeIncQuarter})
                  </label>
                  <input
                    type="date"
                    required
                    value={incDate}
                    onChange={(e) => {
                      const d = e.target.value;
                      setIncDate(d);
                      handleIncGrossOrDateChange(incGross, d, true);
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Receiving Account
                  </label>
                  <WrapSelect
                    value={incAccountId}
                    onChange={(val) => {
                      setIncAccountId(val);
                      const nextAcc = accounts.find((a) => a.id === val);
                      if (nextAcc) {
                        setIncCurrency(getAccountCurrency(nextAcc, currency));
                      }
                    }}
                    options={operatingAccounts.map((a) => ({
                      value: a.id,
                      label: `${a.name} (${getAccountCurrency(a, currency)})`,
                    }))}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-700">
                    Income Source
                  </label>
                  <WrapSelect
                    value={isCustomIncSource ? '__CUSTOM__' : incSource}
                    onChange={(val) => {
                      if (val === '__CUSTOM__') {
                        setIsCustomIncSource(true);
                        setCustomIncSourceText('');
                      } else {
                        setIsCustomIncSource(false);
                        setIncSource(val);
                      }
                    }}
                    options={[
                      { value: '', label: 'Select Income Source...' },
                      ...incomeSourceOptions.map((s) => ({ value: s, label: s })),
                      { value: '__CUSTOM__', label: '+ Add New Income Source...' },
                    ]}
                  />
                  {isCustomIncSource && (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        required
                        autoFocus
                        value={customIncSourceText}
                        onChange={(e) => setCustomIncSourceText(e.target.value)}
                        placeholder="Enter new income source..."
                        className="flex-1 min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={!customIncSourceText.trim()}
                        onClick={() => {
                          const saved = persistQuickIncomeSource(
                            customIncSourceText
                          );
                          if (saved) {
                            setIncSource(saved);
                            setIsCustomIncSource(false);
                            setCustomIncSourceText('');
                          }
                        }}
                        className="rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 shrink-0"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsCustomIncSource(false);
                          setCustomIncSourceText('');
                          setIncSource('');
                        }}
                        className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 shrink-0"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-700">
                    Source
                  </label>
                  <WrapSelect
                    value={isCustomIncOrigin ? '__CUSTOM__' : incOrigin}
                    onChange={(val) => {
                      if (val === '__CUSTOM__') {
                        setIsCustomIncOrigin(true);
                        setCustomIncOriginText('');
                      } else {
                        setIsCustomIncOrigin(false);
                        setIncOrigin(val);
                      }
                    }}
                    options={[
                      { value: '', label: 'Select Source...' },
                      ...incomeOriginOptions.map((o) => ({ value: o, label: o })),
                      { value: '__CUSTOM__', label: '+ Add New Source...' },
                    ]}
                  />
                  {isCustomIncOrigin && (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        autoFocus
                        value={customIncOriginText}
                        onChange={(e) => setCustomIncOriginText(e.target.value)}
                        placeholder="Enter new source..."
                        className="flex-1 min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={!customIncOriginText.trim()}
                        onClick={() => {
                          const saved = persistQuickIncomeOrigin(
                            customIncOriginText
                          );
                          if (saved) {
                            setIncOrigin(saved);
                            setIsCustomIncOrigin(false);
                            setCustomIncOriginText('');
                          }
                        }}
                        className="rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 shrink-0"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsCustomIncOrigin(false);
                          setCustomIncOriginText('');
                          setIncOrigin('');
                        }}
                        className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 shrink-0"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Currency
                  </label>
                  <WrapSelect
                    value={incCurrency}
                    onChange={(val) => {
                      setIncCurrency(val);
                      handleIncGrossOrDateChange(incGross, incDate, false);
                    }}
                    options={SUPPORTED_CURRENCIES.map((code) => ({
                      value: code,
                      label:
                        code === currency ? `${code} (App Base)` : code,
                    }))}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Total Income ({incCurrency})
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={incGross}
                    onChange={(e) => {
                      const g = e.target.value;
                      setIncGross(g);
                      handleIncGrossOrDateChange(g, incDate, false);
                    }}
                    placeholder="0.00"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm font-semibold text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
                  />
                  {incCurrency !== currency && (
                    <div className="mt-1.5">
                      <FxRateSelector
                        fromCurrency={incCurrency}
                        toCurrency={currency}
                        amount={rawIncGross}
                        fxSnapshot={fxSnapshot}
                        fxRateSource={settings.fxRateSource}
                        rateMode={incRateMode}
                        customRate={incCustomRate}
                        onRateModeChange={setIncRateMode}
                        onCustomRateChange={setIncCustomRate}
                        compact
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* Learned & Defined Deduction Suggestions */}
              {learnedForIncome.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800">
                      Defined Deductions (Tap to Toggle)
                    </span>
                    <span className="text-[11px] font-mono text-slate-500">
                      {incDeductions.length} selected
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {learnedForIncome.map((sug) => {
                      const isSelected = incDeductions.some(
                        (d) =>
                          d.name.trim().toLowerCase() ===
                          sug.name.trim().toLowerCase()
                      );
                      return (
                        <button
                          key={sug.id}
                          type="button"
                          onClick={() => {
                            if (isSelected) {
                              setIncDeductions((prev) =>
                                prev.filter(
                                  (d) =>
                                    d.name.trim().toLowerCase() !==
                                    sug.name.trim().toLowerCase()
                                )
                              );
                            } else {
                              setIncDeductions((prev) => [
                                ...prev,
                                suggestionToIncomeDeductionItem(
                                  sug,
                                  numericIncGross,
                                  incDate
                                ),
                              ]);
                            }
                          }}
                          className={`rounded-lg border px-2.5 py-1 text-left text-xs transition-colors ${
                            isSelected
                              ? 'border-slate-900 bg-slate-900 text-white font-medium'
                              : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                          }`}
                        >
                          {isSelected ? '✓ ' : '+ '}
                          {sug.name} (
                          {sug.type === 'percentage'
                            ? `${sug.value}%`
                            : formatAmount(sug.value, incCurrency)}
                          )
                        </button>
                      );
                    })}
                  </div>

                  {/* Editable Rates & Subcategory Color Badges for Selected Deductions */}
                  {incDeductions.length > 0 && (
                    <div className="space-y-1.5 pt-2 border-t border-slate-200/70">
                      {incDeductions.map((ded) => {
                        const isSav = isSavingsDeduction(ded);
                        const mapped = !isSav
                          ? resolveDeductionExpenseMapping(
                              ded,
                              settings,
                              expenses
                            )
                          : undefined;
                        const subLabel =
                          mapped?.subcategory ||
                          mapped?.category ||
                          ded.expenseSubcategory ||
                          ded.expenseCategory ||
                          'General';
                        const subColor = !isSav
                          ? resolveIntuitiveSubcategoryColor(
                              mapped?.subcategory || ded.expenseSubcategory,
                              mapped?.category || ded.expenseCategory,
                              settings,
                              expenses
                            )
                          : '#059669';
                        const badgeStyle = getSubcategoryBadgeStyle(subColor);

                        return (
                          <div
                            key={ded.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                          >
                            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                              <span className="font-semibold text-slate-900 break-words">
                                {ded.name}
                              </span>
                              {isSav ? (
                                <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium text-slate-700">
                                  Savings Splits
                                </span>
                              ) : (
                                <span
                                  style={badgeStyle}
                                  className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-semibold break-words"
                                >
                                  <span
                                    className="h-2 w-2 rounded-full shrink-0"
                                    style={{ backgroundColor: subColor }}
                                  />
                                  {subLabel}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                value={
                                  quickDedValueDrafts[ded.id] !== undefined
                                    ? quickDedValueDrafts[ded.id]
                                    : String(ded.value)
                                }
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  setQuickDedValueDrafts((prev) => ({
                                    ...prev,
                                    [ded.id]: raw,
                                  }));
                                  const nextVal =
                                    raw.trim() === ''
                                      ? 0
                                      : Math.max(0, parseFloat(raw) || 0);
                                  setIncDeductions((prev) =>
                                    prev.map((item) =>
                                      item.id === ded.id
                                        ? {
                                            ...item,
                                            value: nextVal,
                                            amount: computeDeductionAmount(
                                              numericIncGross,
                                              item.type,
                                              nextVal
                                            ),
                                            isCustomRateOverride: true,
                                          }
                                        : item
                                    )
                                  );
                                }}
                                onBlur={() =>
                                  setQuickDedValueDrafts((prev) => {
                                    const next = { ...prev };
                                    delete next[ded.id];
                                    return next;
                                  })
                                }
                                className="w-16 rounded border border-slate-300 px-2 py-0.5 font-mono text-xs text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
                              />
                              <span className="font-mono text-[11px] text-slate-500">
                                {ded.type === 'percentage' ? '%' : incCurrency}
                              </span>
                              <span className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                                -
                                {formatAmount(
                                  computeDeductionAmount(
                                    numericIncGross,
                                    ded.type,
                                    ded.value
                                  ),
                                  incCurrency
                                )}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Net Income After Deductions Destination Account & Live Summary */}
              {(() => {
                const totalQuickDed =
                  Math.round(
                    incDeductions.reduce(
                      (s, d) =>
                        s +
                        computeDeductionAmount(
                          numericIncGross,
                          d.type,
                          d.value
                        ),
                      0
                    ) * 100
                  ) / 100;
                const quickNet = Math.max(
                  0,
                  Math.round((numericIncGross - totalQuickDed) * 100) / 100
                );
                const receivingName =
                  accounts.find((a) => a.id === incAccountId)?.name ||
                  'Receiving Account';
                const destName =
                  incNetTransferAccountId &&
                  incNetTransferAccountId !== '__KEEP__' &&
                  incNetTransferAccountId !== incAccountId
                    ? accounts.find((a) => a.id === incNetTransferAccountId)
                        ?.name
                    : undefined;
                return (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-800">
                        Net Income After Deductions
                      </span>
                      <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                        {formatAmount(quickNet, incCurrency)}
                      </span>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Transfer Net Income After Deductions To
                      </label>
                      <WrapSelect
                        value={
                          incNetTransferAccountId === '__KEEP__'
                            ? ''
                            : incNetTransferAccountId
                        }
                        onChange={(val) =>
                          setIncNetTransferAccountId(val || '__KEEP__')
                        }
                        options={[
                          {
                            value: '',
                            label: `Keep in ${receivingName}`,
                          },
                          ...accounts
                            .filter((a) => a.id !== incAccountId)
                            .map((a) => ({
                              value: a.id,
                              label: `Transfer Net to ${a.name}`,
                            })),
                        ]}
                      />
                    </div>
                    {destName && (
                      <div className="text-[11px] text-emerald-700 font-medium">
                        {formatAmount(quickNet, incCurrency)} will be transferred from{' '}
                        {receivingName} to {destName}.
                      </div>
                    )}
                  </div>
                );
              })()}

              {quickSavingsTotal > 0 && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <label className="flex items-start gap-2.5 cursor-pointer select-none flex-1 min-w-0">
                      <input
                        type="checkbox"
                        checked={quickAutomateVaultDebit}
                        onChange={(e) =>
                          setQuickAutomateVaultDebit(e.target.checked)
                        }
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900 shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900">
                          Automate vault debit from respective savings vaults
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {effectiveQuickPlannedVaultDebits.length > 0
                            ? `${selectedQuickAutoVaultDebits.length} of ${effectiveQuickPlannedVaultDebits.length} active savings vaults selected.`
                            : 'No funded savings vaults available.'}
                        </div>
                      </div>
                    </label>
                    {quickAutomateVaultDebit && effectiveQuickPlannedVaultDebits.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          if (
                            selectedQuickAutoVaultDebits.length ===
                            effectiveQuickPlannedVaultDebits.length
                          ) {
                            setExcludedQuickAutoVaultIds(
                              effectiveQuickPlannedVaultDebits.map(
                                (p) => p.vaultAccountId
                              )
                            );
                          } else {
                            setExcludedQuickAutoVaultIds([]);
                          }
                        }}
                        className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-100 shrink-0"
                      >
                        {selectedQuickAutoVaultDebits.length ===
                        effectiveQuickPlannedVaultDebits.length
                          ? 'Clear All'
                          : 'Select All'}
                      </button>
                    )}
                  </div>

                  {quickAutomateVaultDebit &&
                    effectiveQuickPlannedVaultDebits.length > 0 && (
                      <div className="space-y-1.5 border-t border-slate-200/80 pt-2">
                        {effectiveQuickPlannedVaultDebits.map((plan) => {
                          const isChecked = !excludedQuickAutoVaultIds.includes(
                            plan.vaultAccountId
                          );
                          const isEditingThis =
                            editingQuickVaultPlanId === plan.vaultAccountId;
                          const editObj =
                            quickVaultDebitEdits[plan.vaultAccountId] || {};
                          const catPref = expenseCategories.find(
                            (p) => p.name === plan.category
                          );
                          const subOpts = catPref?.subcategories || [];

                          return (
                            <div
                              key={plan.vaultAccountId}
                              className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <label className="flex items-center gap-2 min-w-0 cursor-pointer flex-1">
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    onChange={(e) => {
                                      const next = e.target.checked;
                                      setExcludedQuickAutoVaultIds((prev) =>
                                        next
                                          ? prev.filter(
                                              (id) => id !== plan.vaultAccountId
                                            )
                                          : [...prev, plan.vaultAccountId]
                                      );
                                    }}
                                    className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900 focus:ring-slate-900 shrink-0"
                                  />
                                  <span className="font-semibold text-slate-800 truncate">
                                    {plan.vaultAccountName} → {plan.recipient}
                                  </span>
                                </label>
                                <div className="flex items-center gap-2 shrink-0">
                                  <span
                                    className={`font-mono font-semibold tabular-nums ${
                                      isChecked
                                        ? 'text-rose-600'
                                        : 'text-slate-400 line-through'
                                    }`}
                                  >
                                    -{formatAmount(
                                      plan.debitAmountInVaultCurr,
                                      plan.vaultCurrency
                                    )}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setEditingQuickVaultPlanId(
                                        isEditingThis ? null : plan.vaultAccountId
                                      )
                                    }
                                    className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
                                  >
                                    {isEditingThis ? 'Done' : 'Edit'}
                                  </button>
                                </div>
                              </div>

                              {isEditingThis && (
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 border-t border-slate-100 pt-1.5">
                                  <input
                                    type="text"
                                    value={
                                      editObj.recipient !== undefined
                                        ? editObj.recipient
                                        : plan.recipient
                                    }
                                    onChange={(e) =>
                                      setQuickVaultDebitEdits((prev) => ({
                                        ...prev,
                                        [plan.vaultAccountId]: {
                                          ...prev[plan.vaultAccountId],
                                          recipient: e.target.value,
                                        },
                                      }))
                                    }
                                    placeholder="To / Cause"
                                    className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-900 focus:border-slate-900 focus:outline-none"
                                  />
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    value={
                                      editObj.amountStr !== undefined
                                        ? editObj.amountStr
                                        : String(plan.debitAmountInVaultCurr)
                                    }
                                    onChange={(e) =>
                                      setQuickVaultDebitEdits((prev) => ({
                                        ...prev,
                                        [plan.vaultAccountId]: {
                                          ...prev[plan.vaultAccountId],
                                          amountStr: e.target.value,
                                        },
                                      }))
                                    }
                                    placeholder={`Amount (${plan.vaultCurrency})`}
                                    className="rounded border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
                                  />
                                  <select
                                    value={plan.category}
                                    onChange={(e) => {
                                      const nextCat = e.target.value;
                                      const nextPref = expenseCategories.find(
                                        (p) => p.name === nextCat
                                      );
                                      setQuickVaultDebitEdits((prev) => ({
                                        ...prev,
                                        [plan.vaultAccountId]: {
                                          ...prev[plan.vaultAccountId],
                                          category: nextCat,
                                          subcategory:
                                            nextPref?.subcategories?.[0] || '',
                                        },
                                      }));
                                    }}
                                    className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-900 focus:border-slate-900 focus:outline-none"
                                  >
                                    {expenseCategories.map((p) => (
                                      <option key={p.id} value={p.name}>
                                        {p.name}
                                      </option>
                                    ))}
                                  </select>
                                  {subOpts.length > 0 ? (
                                    <select
                                      value={plan.subcategory || ''}
                                      onChange={(e) =>
                                        setQuickVaultDebitEdits((prev) => ({
                                          ...prev,
                                          [plan.vaultAccountId]: {
                                            ...prev[plan.vaultAccountId],
                                            subcategory: e.target.value,
                                          },
                                        }))
                                      }
                                      className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-900 focus:border-slate-900 focus:outline-none"
                                    >
                                      <option value="">None</option>
                                      {subOpts.map((s) => (
                                        <option key={s} value={s}>
                                          {s}
                                        </option>
                                      ))}
                                    </select>
                                  ) : (
                                    <input
                                      type="text"
                                      value={
                                        editObj.subcategory !== undefined
                                          ? editObj.subcategory
                                          : plan.subcategory || ''
                                      }
                                      onChange={(e) =>
                                        setQuickVaultDebitEdits((prev) => ({
                                          ...prev,
                                          [plan.vaultAccountId]: {
                                            ...prev[plan.vaultAccountId],
                                            subcategory: e.target.value,
                                          },
                                        }))
                                      }
                                      placeholder="Subcategory"
                                      className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-900 focus:border-slate-900 focus:outline-none"
                                    />
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setActiveModal(null)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingInc}
                  className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-extrabold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {isSubmittingInc ? 'Recording...' : 'Record Income'}
                </button>
              </div>
            </form>
          </div>
        </ModalPortal>
      )}

      {/* 3. Quick Record Expense Modal */}
      {activeModal === 'expense' && (
        <ModalPortal
          onClose={() => setActiveModal(null)}
          align="sheet"
          zIndexClass="z-[65]"
          ariaLabel="Record Expense"
        >
          <div
            className="w-full sm:max-w-md max-h-[90dvh] sm:max-h-[90vh] overflow-y-auto overflow-x-hidden overscroll-contain touch-pan-y rounded-t-2xl sm:rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full bg-slate-200 mx-auto sm:hidden" />
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h3 className="font-display text-base font-extrabold text-slate-900">
                  Record Expense
                </h3>
                <p className="text-xs font-semibold text-slate-500">
                  Log an expense directly to your selected account and category
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setActiveModal(null);
                    onNavigateToExpandedForm('flexible_expenses', 'expense');
                  }}
                  className="text-xs font-bold text-slate-600 hover:text-slate-900 underline"
                >
                  Full View
                </button>
                <button
                  type="button"
                  onClick={() => setActiveModal(null)}
                  className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  Close
                </button>
              </div>
            </div>

            {learnedExpVaultDebit && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/80 px-3 py-2 text-xs">
                <span className="font-semibold text-emerald-900">
                  Auto Vault Debit: {learnedExpVaultDebit.vaultAccountName} (
                  {learnedExpVaultDebit.reason})
                </span>
                <span className="rounded bg-emerald-600 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white shrink-0">
                  DEBIT
                </span>
              </div>
            )}

            {topFrequentExpenses.length > 0 && (
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-700">
                  Suggested from Your History (Top {topFrequentExpenses.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {topFrequentExpenses.map((sug) => (
                    <button
                      key={sug.id}
                      type="button"
                      onClick={() => handleApplyFrequentExpense(sug)}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-left transition-colors hover:border-slate-400 hover:bg-slate-50 cursor-pointer"
                    >
                      <div className="text-[11px] font-semibold text-slate-900">
                        + {sug.label}
                      </div>
                      <div className="font-mono text-[10px] text-slate-500 tabular-nums">
                        {sug.subcategory || sug.category} ·{' '}
                        {formatAmount(sug.typicalAmount, sug.currency)} · {sug.count}×
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <form onSubmit={handleSubmitExpense} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="flex items-center justify-between text-xs font-medium text-slate-700 mb-1">
                    <span>Date</span>
                    <span className="font-mono text-[10px] text-slate-500">
                      {formatDateDDMMYYYY(expDate)}
                    </span>
                  </label>
                  <input
                    type="date"
                    required
                    value={expDate}
                    onChange={(e) => setExpDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Account
                  </label>
                  <WrapSelect
                    value={expAccountId}
                    onChange={(val) => {
                      setExpManualAccountOverride(true);
                      const prevAcc = accounts.find((a) => a.id === expAccountId);
                      const nextAcc = accounts.find((a) => a.id === val);
                      const prevCurr = getAccountCurrency(prevAcc, currency);
                      const nextCurr = getAccountCurrency(nextAcc, currency);
                      setExpAccountId(val);
                      if (!expCurrency || expCurrency === prevCurr) {
                        setExpCurrency(nextCurr);
                      }
                    }}
                    options={accounts.map((a) => ({
                      value: a.id,
                      label: `${a.name} (${getAccountCurrency(a, currency)})`,
                    }))}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Category
                  </label>
                  <WrapSelect
                    value={expCategory}
                    onChange={(val) => {
                      setExpCategory(val);
                      const matched = expenseCategories.find((c) => c.name === val);
                      setExpSubcategory(matched?.subcategories?.[0] || '');
                    }}
                    options={expenseCategories.map((c) => ({
                      value: c.name,
                      label: c.name,
                    }))}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Subcategory
                  </label>
                  <WrapSelect
                    value={expSubcategory}
                    onChange={(val) => setExpSubcategory(val)}
                    options={[
                      ...activeExpSubcategories.map((s) => ({ value: s, label: s })),
                      { value: '', label: 'None' },
                    ]}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Recipient / Purpose
                  </label>
                  <input
                    type="text"
                    value={expRecipient}
                    onChange={(e) => setExpRecipient(e.target.value)}
                    placeholder="e.g. Electricity, Support"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Amount ({expCurrency})
                  </label>
                  <div className="flex items-center gap-1.5">
                    <select
                      value={expCurrency}
                      onChange={(e) => setExpCurrency(e.target.value)}
                      className="rounded-lg border border-slate-300 bg-slate-50 px-2 py-2 font-mono text-xs font-semibold text-slate-800 focus:border-slate-900 focus:outline-none shrink-0"
                    >
                      {SUPPORTED_CURRENCIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      value={expAmount}
                      onChange={(e) => setExpAmount(e.target.value)}
                      placeholder="0.00"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs font-semibold text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
                    />
                  </div>
                </div>
              </div>

              {(() => {
                const selectedAcc = accounts.find((a) => a.id === expAccountId);
                const accCurr = getAccountCurrency(selectedAcc, currency);
                const rawExpAmt = parseFloat(expAmount) || 0;
                if (expCurrency === accCurr && expCurrency === currency) {
                  return null;
                }
                const targetFxCurr = expCurrency !== currency ? currency : accCurr;
                const accConv = convertWithManualOrAutoRate(
                  rawExpAmt,
                  expCurrency,
                  accCurr,
                  fxSnapshot,
                  targetFxCurr === accCurr ? expRateMode : 'auto',
                  targetFxCurr === accCurr ? expCustomRate : undefined
                );
                return (
                  <div className="space-y-1.5">
                    <FxRateSelector
                      fromCurrency={expCurrency}
                      toCurrency={targetFxCurr}
                      amount={rawExpAmt}
                      fxSnapshot={fxSnapshot}
                      fxRateSource={settings.fxRateSource}
                      rateMode={expRateMode}
                      customRate={expCustomRate}
                      onRateModeChange={setExpRateMode}
                      onCustomRateChange={setExpCustomRate}
                      compact
                    />
                    {rawExpAmt > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                        <span className="font-mono text-slate-600 tabular-nums">
                          Applied Rate: 1 {expCurrency} = {format2PointFloat(accConv.exchangeRate2dp)} {accCurr}
                        </span>
                        <span className="font-mono font-semibold text-rose-600 tabular-nums">
                          Deducts {formatAmount(accConv.convertedAmount, accCurr)} from {selectedAcc?.name || 'Account'}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Real-Time Budget and Account Spend Check in Quick Record */}
              {quickExpenseSpendEval &&
                (() => {
                  const spendEval = quickExpenseSpendEval;

                return (
                  <div className="space-y-2">
                    {spendEval.accountCheck && (
                      <div
                        className={`flex flex-wrap items-center justify-between gap-1.5 rounded-lg border px-3 py-2 text-xs ${
                          spendEval.accountCheck.status === 'overdrawn'
                            ? 'border-rose-300 bg-rose-50 text-rose-900'
                            : spendEval.accountCheck.status === 'low_balance'
                            ? 'border-amber-300 bg-amber-50 text-amber-900'
                            : 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
                        }`}
                      >
                        <span className="font-bold">
                          {spendEval.accountCheck.status === 'overdrawn'
                            ? `Account Alert: Overdraws ${spendEval.accountCheck.account.name}`
                            : spendEval.accountCheck.status === 'low_balance'
                            ? `Account Warning: ≥80% of ${spendEval.accountCheck.account.name}`
                            : `${spendEval.accountCheck.account.name} Balance OK`}
                        </span>
                        <span className="font-mono text-[11px] font-bold tabular-nums">
                          After:{' '}
                          {formatAmount(
                            spendEval.accountCheck.projectedBalance,
                            spendEval.accountCheck.accountCurrency
                          )}
                        </span>
                      </div>
                    )}

                    {spendEval.budgetChecks.map((bc) => {
                      const isOver = bc.projectedStatus === 'exceeded';
                      const isWarn =
                        bc.projectedStatus === 'warning' ||
                        bc.projectedStatus === 'at_limit';
                      const clampedPct = Math.min(
                        100,
                        Math.max(0, bc.projectedPercentage)
                      );
                      const residualPct = Math.max(
                        0,
                        roundTo2Decimals(100 - clampedPct)
                      );
                      return (
                        <div
                          key={bc.budget.id}
                          className={`rounded-lg border px-3 py-2 space-y-1 text-xs ${
                            isOver
                              ? 'border-rose-300 bg-rose-50 text-rose-900'
                              : isWarn
                              ? 'border-amber-300 bg-amber-50 text-amber-900'
                              : 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold truncate">
                              {isOver
                                ? `Exceeds "${bc.budget.name}"`
                                : isWarn
                                ? `Near "${bc.budget.name}" Limit`
                                : `Within "${bc.budget.name}"`}
                            </span>
                            <span className="font-mono text-[11px] font-bold shrink-0 tabular-nums">
                              {bc.projectedPercentage}% ·{' '}
                              {bc.projectedResidual < 0
                                ? `Over by ${formatAmount(
                                    Math.abs(bc.projectedResidual),
                                    bc.budget.currency
                                  )}`
                                : `Residual: ${formatAmount(
                                    bc.projectedResidual,
                                    bc.budget.currency
                                  )}`}
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/80 flex">
                            <div
                              style={{ width: `${clampedPct}%` }}
                              className={`h-full ${
                                isOver
                                  ? 'bg-rose-600'
                                  : isWarn
                                  ? 'bg-amber-500'
                                  : 'bg-emerald-600'
                              }`}
                            />
                            {residualPct > 0 && (
                              <div
                                style={{ width: `${residualPct}%` }}
                                className="h-full bg-emerald-100/70"
                              />
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Note (Optional)
                </label>
                <input
                  type="text"
                  value={expNotes}
                  onChange={(e) => setExpNotes(e.target.value)}
                  placeholder="Optional details"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setActiveModal(null)}
                  className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingExp}
                  className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-extrabold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {isSubmittingExp ? 'Recording...' : 'Record Expense'}
                </button>
              </div>
            </form>
          </div>
        </ModalPortal>
      )}
    </>
  );
};
