import React, { useState, useEffect, useMemo } from 'react';
import {
  UserSettings,
  CustomDeduction,
  SavingsBucket,
  FinancialAccount,
  FlexibleExpense,
  IncomeReceipt,
  AccountTransfer,
  ThemeMode,
  TotalsCurrencyMode,
  FxRateSource,
  AppColorTheme,
  ExpenseCategoryPreference,
} from '../types/finance.ts';
import {
  formatAmount,
  DEFAULT_SAVINGS_BUCKETS,
  isSavingsVaultAccount,
  getNonVirtualOperatingAccounts,
  getVaultCleanName,
  LEGACY_SEEDED_CUT_IDS,
  getEffectiveSavingsPillars,
  formatSavingsCutRatesSummary,
  getEffectiveExpenseCategoryPreferences,
  resolveDeductionExpenseMapping,
  EXPENSE_SUBCATEGORY_COLOR_PALETTE,
  resolveIntuitiveSubcategoryColor,
  getSubcategoryBadgeStyle,
  APP_VERSION,
  VERSION_RELEASE_LOG,
} from '../lib/calculations.ts';
import {
  APP_COLOR_THEMES,
  getColorThemeConfig,
  ACCOUNTING_POSITIVE_COLORS,
  ACCOUNTING_NEGATIVE_COLORS,
  applyAccountingFigureColorsToDocument,
} from '../lib/colorThemes.ts';
import { User } from '../lib/firebase.ts';
import { WrapSelect } from './WrapSelect.tsx';
import {
  CATEGORY_ICON_OPTIONS,
  CategoryIcon,
  resolveCategoryIconKey,
  suggestIconKeyForLabel,
} from '../lib/categoryIcons.ts';
import { IconPickerModal } from './IconPickerModal.tsx';
import {
  BiometricSupportInfo,
  BiometricDeviceState,
  checkBiometricSupport,
  getBiometricDeviceState,
  saveBiometricDeviceState,
  enrollPlatformBiometric,
  setBackupPasscode,
  clearBackupPasscode,
  disableBiometricDeviceLock,
} from '../lib/biometricAuth.ts';
import { DriveAlignmentModal } from './DriveAlignmentModal.tsx';
import {
  DEFAULT_DRIVE_ALIGNMENT_URL,
  DriveAlignmentApprovalPayload,
  resolveCategoryFromSubcategory,
} from '../lib/driveAlignment.ts';
import { formatDateDDMMYYYY } from '../lib/dateFilters.ts';
import {
  loadWorkflowState,
  saveWorkflowState,
  clearWorkflowState,
} from '../lib/appStateRestore.ts';
import {
  Nov24ImportedSummary,
  RESTORE_TARGET_DATE_LABEL,
  IMPORT_PURGE_DATE_LABEL,
  findNov24ImportedTransactions,
} from '../lib/nov24Restore.ts';

interface ParsedImportPayload {
  incomes: Omit<IncomeReceipt, 'id' | 'createdAt' | 'updatedAt' | 'userId'>[];
  expenses: Omit<FlexibleExpense, 'id' | 'createdAt' | 'userId'>[];
  accounts: Omit<FinancialAccount, 'id' | 'createdAt' | 'updatedAt'>[];
  transfers: Omit<AccountTransfer, 'id' | 'createdAt'>[];
}

interface SettingsViewProps {
  settings: UserSettings;
  accounts: FinancialAccount[];
  incomes?: IncomeReceipt[];
  expenses?: FlexibleExpense[];
  transfers?: AccountTransfer[];
  currentUser: User | null;
  onSaveSettings: (settings: UserSettings) => Promise<void>;
  isSaving: boolean;
  onAddSavingsStructure?: (
    structureData: Omit<SavingsBucket, 'id'>,
    accountDetails?: { institution?: string; color?: string; initialBalance?: number }
  ) => Promise<void>;
  onImportRecords?: (payload: ParsedImportPayload) => Promise<void>;
  onApplyDriveAlignment?: (
    payload: DriveAlignmentApprovalPayload
  ) => Promise<{ addedCount: number; updatedCount: number }>;
  onMoveSubcategory?: (
    subcategory: string,
    fromCategory: string,
    toCategory: string
  ) => Promise<void>;
  onEditCategoryOrSubcategory?: (payload: {
    categoryId?: string;
    oldCategoryName: string;
    newCategoryName?: string;
    oldSubcategoryName?: string;
    newSubcategoryName?: string;
    subcategoryRenames?: { oldName: string; newName: string }[];
  }) => Promise<{
    settings: UserSettings;
    summary: {
      expensesUpdated: number;
      incomesUpdated: number;
      budgetsUpdated: number;
      deductionRulesUpdated: number;
      totalRecordsUpdated: number;
    };
  } | void>;
  onUpdateSavingsVaultRates?: (
    nextBuckets: SavingsBucket[],
    nextCustodians?: Record<string, string>
  ) => Promise<{
    settings: UserSettings;
    summary: {
      totalRatePercent: number;
      preservedIncomesCount: number;
      totalExistingIncomes: number;
    };
  }>;
  onLockAppNow?: () => void;
  isDriveAlignmentOpen?: boolean;
  onDriveAlignmentOpenChange?: (open: boolean) => void;
  nov24Imported?: Nov24ImportedSummary;
  onRestoreToNov23?: () => Promise<{
    removedIncomes: number;
    removedExpenses: number;
    removedTransfers: number;
    totalRemoved: number;
  }>;
}

interface PersistedSettingsImportSession {
  driveAlignmentUrl: string;
  importFileName: string;
  parsedImport: ParsedImportPayload | null;
}

const CURRENCIES = ['USD', 'EUR', 'GBP', 'GHS', 'NGN', 'KES', 'ZAR', 'CAD', 'AUD'];

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  accounts,
  incomes = [],
  expenses = [],
  transfers = [],
  currentUser,
  onSaveSettings,
  isSaving,
  onImportRecords,
  onApplyDriveAlignment,
  onMoveSubcategory,
  onEditCategoryOrSubcategory,
  onUpdateSavingsVaultRates,
  onLockAppNow,
  isDriveAlignmentOpen: controlledDriveOpen,
  onDriveAlignmentOpenChange,
  nov24Imported: propNov24Imported,
  onRestoreToNov23,
}) => {
  const workflowUserId = currentUser?.uid || 'guest_user';
  const savedImportSession = useMemo(
    () =>
      loadWorkflowState<PersistedSettingsImportSession>(
        'settings_import',
        workflowUserId
      ),
    [workflowUserId]
  );

  const [driveAlignmentUrl, setDriveAlignmentUrl] = useState(
    () => savedImportSession?.driveAlignmentUrl || DEFAULT_DRIVE_ALIGNMENT_URL
  );
  const [internalDriveAlignmentOpen, setInternalDriveAlignmentOpen] =
    useState(false);
  const [isConfirmingNov23Restore, setIsConfirmingNov23Restore] = useState(false);
  const [isExecutingNov23Restore, setIsExecutingNov23Restore] = useState(false);
  const [showNov24Preview, setShowNov24Preview] = useState(false);
  const [nov23RestoreStatus, setNov23RestoreStatus] = useState<string | null>(null);

  const nov24Detected = useMemo(
    () =>
      propNov24Imported ||
      findNov24ImportedTransactions({ incomes, expenses, transfers }),
    [propNov24Imported, incomes, expenses, transfers]
  );

  const isDriveAlignmentOpen =
    controlledDriveOpen !== undefined
      ? controlledDriveOpen
      : internalDriveAlignmentOpen;
  const setIsDriveAlignmentOpen = (open: boolean) => {
    setInternalDriveAlignmentOpen(open);
    onDriveAlignmentOpenChange?.(open);
  };
  const [currency, setCurrency] = useState(settings.currency || 'USD');
  const [totalsCurrencyMode, setTotalsCurrencyMode] =
    useState<TotalsCurrencyMode>(settings.totalsCurrencyMode || 'base');
  const [fxRateSource, setFxRateSource] = useState<FxRateSource>(
    settings.fxRateSource === 'bog' ? 'bog' : 'market'
  );
  const [themeMode, setThemeMode] = useState<ThemeMode>(settings.themeMode || 'light');
  const [colorTheme, setColorTheme] = useState<AppColorTheme>(
    settings.colorTheme || 'emerald'
  );
  const [accountingFiguresEnabled, setAccountingFiguresEnabled] = useState<boolean>(
    settings.accountingFigureColorsEnabled !== false
  );
  const [positiveFigureColor, setPositiveFigureColor] = useState<string>(
    settings.positiveFigureColor || '#059669'
  );
  const [negativeFigureColor, setNegativeFigureColor] = useState<string>(
    settings.negativeFigureColor || '#e11d48'
  );
  const [customCuts, setCustomCuts] = useState<CustomDeduction[]>(
    (settings.customCuts || []).filter((c) => !LEGACY_SEEDED_CUT_IDS.has(c.id))
  );
  const [expensePrefs, setExpensePrefs] = useState<ExpenseCategoryPreference[]>(() =>
    getEffectiveExpenseCategoryPreferences(settings, expenses)
  );
  const [incomeSources, setIncomeSources] = useState<string[]>(
    settings.incomeSources || []
  );
  const [incomeOrigins, setIncomeOrigins] = useState<string[]>(
    settings.incomeOrigins || []
  );
  const [incomeSourceIcons, setIncomeSourceIcons] = useState<Record<string, string>>(
    settings.incomeSourceIcons || {}
  );
  const [incomeOriginIcons, setIncomeOriginIcons] = useState<Record<string, string>>(
    settings.incomeOriginIcons || {}
  );
  const [newIncomeSourceIcon, setNewIncomeSourceIcon] = useState<string>('');
  const [newIncomeOriginIcon, setNewIncomeOriginIcon] = useState<string>('');
  const [iconPickerModal, setIconPickerModal] = useState<{
    title: string;
    subtitle: string;
    selectedIconKey: string;
    accentColor: string;
    onSelect: (iconKey: string) => void;
  } | null>(null);
  const [accountTypes, setAccountTypes] = useState<string[]>(
    settings.accountTypes || []
  );
  const [vaultCustodians, setVaultCustodians] = useState<Record<string, string>>(
    settings.vaultCustodianAccounts || {}
  );
  const [savingsBuckets, setSavingsBuckets] = useState<SavingsBucket[]>(
    settings.savingsBuckets && Array.isArray(settings.savingsBuckets)
      ? settings.savingsBuckets
      : DEFAULT_SAVINGS_BUCKETS
  );
  const [askNetIncomeTransfer, setAskNetIncomeTransfer] = useState<boolean>(
    settings.askNetIncomeTransfer !== false
  );
  const [defaultNetIncomeAccountId, setDefaultNetIncomeAccountId] = useState<string>(
    settings.defaultNetIncomeAccountId || ''
  );
  const [autoDebitSavingsVaults, setAutoDebitSavingsVaults] = useState<boolean>(
    Boolean(settings.autoDebitSavingsVaults)
  );

  // All expandable forms and sections start collapsed by default
  const [isColorsCollapsed, setIsColorsCollapsed] = useState(true);
  const [isExpensePrefsCollapsed, setIsExpensePrefsCollapsed] = useState(true);
  const [isSourcesAndTypesCollapsed, setIsSourcesAndTypesCollapsed] = useState(true);
  const [isVaultCustodianCollapsed, setIsVaultCustodianCollapsed] = useState(true);
  const [isNetRoutingCollapsed, setIsNetRoutingCollapsed] = useState(true);
  const [isNewRuleCollapsed, setIsNewRuleCollapsed] = useState(true);
  const [isRulesListCollapsed, setIsRulesListCollapsed] = useState(true);
  const [isImportCollapsed, setIsImportCollapsed] = useState(true);
  const [isSecurityCollapsed, setIsSecurityCollapsed] = useState(true);
  const [isVersionLogCollapsed, setIsVersionLogCollapsed] = useState(true);

  // Biometric App Lock (PWA / Android BiometricPrompt) State
  const [biometricSupport, setBiometricSupport] =
    useState<BiometricSupportInfo | null>(null);
  const [biometricDevice, setBiometricDevice] = useState<BiometricDeviceState>(() =>
    getBiometricDeviceState()
  );
  const [biometricLockOnResume, setBiometricLockOnResume] = useState<boolean>(
    settings.biometricLockOnResume !== false
  );
  const [isEnrollingBiometric, setIsEnrollingBiometric] = useState(false);
  const [biometricNotice, setBiometricNotice] = useState<string | null>(null);
  const [biometricError, setBiometricError] = useState<string | null>(null);
  const [showPinSetup, setShowPinSetup] = useState(false);
  const [backupPinInput, setBackupPinInput] = useState('');
  const [backupPinConfirm, setBackupPinConfirm] = useState('');
  const [isSavingPin, setIsSavingPin] = useState(false);

  // Backend File Import State (persisted so returning to Settings restores parsed preview & removals)
  const [importFileName, setImportFileName] = useState(
    () => savedImportSession?.importFileName || ''
  );
  const [isParsingImport, setIsParsingImport] = useState(false);
  const [isSavingImport, setIsSavingImport] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSuccessMsg, setImportSuccessMsg] = useState<string | null>(null);
  const [parsedImport, setParsedImport] = useState<ParsedImportPayload | null>(
    () => savedImportSession?.parsedImport || null
  );

  useEffect(() => {
    saveWorkflowState<PersistedSettingsImportSession>(
      'settings_import',
      workflowUserId,
      {
        driveAlignmentUrl,
        importFileName,
        parsedImport,
      }
    );
  }, [workflowUserId, driveAlignmentUrl, importFileName, parsedImport]);

  // New Savings Vault Form State (Settings is the exclusive place to add/modify vaults & rates)
  const [newVaultName, setNewVaultName] = useState('');
  const [newVaultRate, setNewVaultRate] = useState('');
  const [newVaultIsVirtual, setNewVaultIsVirtual] = useState(true);
  const [newVaultCustodianId, setNewVaultCustodianId] = useState('');
  const [confirmDeleteVaultId, setConfirmDeleteVaultId] = useState<string | null>(null);
  const [vaultDraftNames, setVaultDraftNames] = useState<Record<string, string>>({});
  const [vaultDraftRates, setVaultDraftRates] = useState<Record<string, string>>({});
  const [vaultRatesNotice, setVaultRatesNotice] = useState<string | null>(null);
  const [isSavingVaultRates, setIsSavingVaultRates] = useState(false);

  // Expense Category & Subcategory state
  const [newCategoryName, setNewCategoryName] = useState('');
  const [newSubcategoryMap, setNewSubcategoryMap] = useState<Record<string, string>>({});
  const [newSubcategoryColorMap, setNewSubcategoryColorMap] = useState<Record<string, string>>({});
  const [newSubcategoryIconMap, setNewSubcategoryIconMap] = useState<Record<string, string>>({});
  const [activeSubColorPicker, setActiveSubColorPicker] = useState<{
    catId: string;
    subName: string;
  } | null>(null);
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editingCatName, setEditingCatName] = useState('');
  const [editingCatSubDrafts, setEditingCatSubDrafts] = useState<Record<string, string>>({});
  const [confirmDeleteCatId, setConfirmDeleteCatId] = useState<string | null>(null);
  const [editingSubKey, setEditingSubKey] = useState<string | null>(null);
  const [editingSubName, setEditingSubName] = useState('');
  const [confirmDeleteSubKey, setConfirmDeleteSubKey] = useState<string | null>(null);
  const [isSavingCategoryEdit, setIsSavingCategoryEdit] = useState(false);
  const [categoryEditNotice, setCategoryEditNotice] = useState<string | null>(null);

  // Move Subcategory State
  const [moveSubSourceKey, setMoveSubSourceKey] = useState('');
  const [moveSubTargetCategory, setMoveSubTargetCategory] = useState('');
  const [isMovingSubcategory, setIsMovingSubcategory] = useState(false);

  // New Income Source / Origin / Account Type inputs & inline edit/delete states
  const [newIncomeSourceInput, setNewIncomeSourceInput] = useState('');
  const [newIncomeOriginInput, setNewIncomeOriginInput] = useState('');
  const [newAccountTypeInput, setNewAccountTypeInput] = useState('');
  const [editingTagKey, setEditingTagKey] = useState<string | null>(null);
  const [editingTagValue, setEditingTagValue] = useState('');
  const [confirmDeleteTagKey, setConfirmDeleteTagKey] = useState<string | null>(null);

  // New Deduction Rule Form State
  const [newCutName, setNewCutName] = useState('');
  const [newCutType, setNewCutType] = useState<'percentage' | 'fixed'>('percentage');
  const [newCutAmount, setNewCutAmount] = useState('');
  const [newCutQ1, setNewCutQ1] = useState('10');
  const [newCutQ2, setNewCutQ2] = useState('15');
  const [newCutQ3, setNewCutQ3] = useState('20');
  const [newCutQ4, setNewCutQ4] = useState('25');
  const [newCutRouteMode, setNewCutRouteMode] = useState<'expense' | 'savings_split'>(
    'expense'
  );
  const [newCutExpenseCategory, setNewCutExpenseCategory] = useState('');
  const [newCutExpenseSubcategory, setNewCutExpenseSubcategory] = useState('');
  const [hasSelectedNewCutSubcategory, setHasSelectedNewCutSubcategory] = useState(false);

  // Inline Edit Deduction Rule State
  const [editingCutId, setEditingCutId] = useState<string | null>(null);
  const [editCutName, setEditCutName] = useState('');
  const [editCutType, setEditCutType] = useState<'percentage' | 'fixed'>('percentage');
  const [editCutAmount, setEditCutAmount] = useState('');
  const [editCutQ1, setEditCutQ1] = useState('10');
  const [editCutQ2, setEditCutQ2] = useState('15');
  const [editCutQ3, setEditCutQ3] = useState('20');
  const [editCutQ4, setEditCutQ4] = useState('25');
  const [editCutRouteMode, setEditCutRouteMode] = useState<'expense' | 'savings_split'>(
    'expense'
  );
  const [editCutExpenseCategory, setEditCutExpenseCategory] = useState('');
  const [editCutExpenseSubcategory, setEditCutExpenseSubcategory] = useState('');
  const [confirmDeleteCutId, setConfirmDeleteCutId] = useState<string | null>(null);

  const [savedNotice, setSavedNotice] = useState(false);

  // Effective Expense Categories (including learned categories from expenses & "Giving and Speaking" -> "Givings")
  const effectiveExpensePrefs = useMemo(
    () =>
      getEffectiveExpenseCategoryPreferences(
        {
          ...settings,
          expenseCategoryPreferences: expensePrefs,
        },
        expenses
      ),
    [settings, expensePrefs, expenses]
  );

  useEffect(() => {
    let active = true;
    checkBiometricSupport().then((info) => {
      if (active) setBiometricSupport(info);
    });
    return () => {
      active = false;
    };
  }, []);

  // Sync local state when settings change without overwriting active textbox drafts
  useEffect(() => {
    setCurrency(settings.currency || 'USD');
    setTotalsCurrencyMode(settings.totalsCurrencyMode || 'base');
    setFxRateSource(settings.fxRateSource === 'bog' ? 'bog' : 'market');
    setThemeMode(settings.themeMode || 'light');
    setColorTheme(settings.colorTheme || 'emerald');
    setAccountingFiguresEnabled(settings.accountingFigureColorsEnabled !== false);
    setPositiveFigureColor(settings.positiveFigureColor || '#059669');
    setNegativeFigureColor(settings.negativeFigureColor || '#e11d48');
    setBiometricLockOnResume(settings.biometricLockOnResume !== false);
    if (!editingCutId) {
      setCustomCuts(
        (settings.customCuts || []).filter((c) => !LEGACY_SEEDED_CUT_IDS.has(c.id))
      );
    }
    if (!editingCatId && !editingSubKey) {
      setExpensePrefs(getEffectiveExpenseCategoryPreferences(settings, expenses));
    }
    if (!editingTagKey) {
      setIncomeSources(settings.incomeSources || []);
      setIncomeOrigins(settings.incomeOrigins || []);
      setIncomeSourceIcons(settings.incomeSourceIcons || {});
      setIncomeOriginIcons(settings.incomeOriginIcons || {});
      setAccountTypes(settings.accountTypes || []);
    }
    setVaultCustodians(settings.vaultCustodianAccounts || {});
    if (
      Object.keys(vaultDraftNames).length === 0 &&
      Object.keys(vaultDraftRates).length === 0
    ) {
      setSavingsBuckets(
        settings.savingsBuckets && Array.isArray(settings.savingsBuckets)
          ? settings.savingsBuckets
          : DEFAULT_SAVINGS_BUCKETS
      );
    }
    setAskNetIncomeTransfer(settings.askNetIncomeTransfer !== false);
    setDefaultNetIncomeAccountId(settings.defaultNetIncomeAccountId || '');
    setAutoDebitSavingsVaults(Boolean(settings.autoDebitSavingsVaults));
  }, [settings, expenses]);

  const effectiveSavingsPillars = useMemo(
    () =>
      getEffectiveSavingsPillars({
        ...settings,
        savingsBuckets,
      }),
    [settings, savingsBuckets]
  );

  const totalVaultRateSum = useMemo(
    () =>
      Math.round(
        effectiveSavingsPillars.reduce((sum, p) => sum + p.percentage, 0) * 100
      ) / 100,
    [effectiveSavingsPillars]
  );

  // Update deduction name without overwriting user's selected category/subcategory
  const handleNewCutNameChange = (val: string) => {
    setNewCutName(val);
    const lower = val.trim().toLowerCase();
    if (lower === 'savings' || lower.includes('saving')) {
      setNewCutRouteMode('savings_split');
    }
  };

  const operatingAccounts = accounts.filter(
    (a) => !isSavingsVaultAccount(a, { ...settings, savingsBuckets })
  );

  const nonVirtualMainAccounts = useMemo(
    () => getNonVirtualOperatingAccounts(accounts, { ...settings, savingsBuckets }),
    [accounts, settings, savingsBuckets]
  );

  const syncSettingsModifyWithBackend = async (
    currentSettings: UserSettings,
    modification?: Record<string, unknown>
  ): Promise<UserSettings> => {
    try {
      const res = await fetch('/api/settings/modify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: currentSettings,
          modification,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.settings) {
          return data.settings as UserSettings;
        }
      }
    } catch {
      // Fallback to local state when offline
    }
    return currentSettings;
  };

  const persistUpdates = async (
    overrides: Partial<UserSettings>,
    modification?: Record<string, unknown>
  ) => {
    const rawSettings: UserSettings = {
      ...settings,
      currency,
      totalsCurrencyMode,
      fxRateSource,
      themeMode,
      colorTheme,
      accountingFigureColorsEnabled: accountingFiguresEnabled,
      positiveFigureColor,
      negativeFigureColor,
      customCuts,
      savingsBuckets,
      expenseCategoryPreferences: expensePrefs,
      incomeSources,
      incomeOrigins,
      incomeSourceIcons,
      incomeOriginIcons,
      accountTypes,
      vaultCustodianAccounts: vaultCustodians,
      askNetIncomeTransfer,
      defaultNetIncomeAccountId,
      autoDebitSavingsVaults,
      ...overrides,
      updatedAt: new Date().toISOString(),
    };
    const nextSettings = await syncSettingsModifyWithBackend(
      rawSettings,
      modification
    );
    await onSaveSettings(nextSettings);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  const handleThemeChange = async (nextMode: ThemeMode) => {
    setThemeMode(nextMode);
    await persistUpdates({ themeMode: nextMode });
  };

  const handleColorThemeSelect = async (nextColor: AppColorTheme) => {
    setColorTheme(nextColor);
    await persistUpdates({ colorTheme: nextColor });
  };

  const handleAccountingFiguresToggle = async (nextEnabled: boolean) => {
    setAccountingFiguresEnabled(nextEnabled);
    applyAccountingFigureColorsToDocument({
      enabled: nextEnabled,
      positiveColor: positiveFigureColor,
      negativeColor: negativeFigureColor,
    });
    await persistUpdates({ accountingFigureColorsEnabled: nextEnabled });
  };

  const handlePositiveFigureColorSelect = async (nextHex: string) => {
    setPositiveFigureColor(nextHex);
    applyAccountingFigureColorsToDocument({
      enabled: accountingFiguresEnabled,
      positiveColor: nextHex,
      negativeColor: negativeFigureColor,
    });
    await persistUpdates({ positiveFigureColor: nextHex });
  };

  const handleNegativeFigureColorSelect = async (nextHex: string) => {
    setNegativeFigureColor(nextHex);
    applyAccountingFigureColorsToDocument({
      enabled: accountingFiguresEnabled,
      positiveColor: positiveFigureColor,
      negativeColor: nextHex,
    });
    await persistUpdates({ negativeFigureColor: nextHex });
  };

  const handleCurrencySelect = async (nextCurr: string) => {
    setCurrency(nextCurr);
    await persistUpdates({ currency: nextCurr });
  };

  const handleTotalsCurrencyModeChange = async (nextMode: TotalsCurrencyMode) => {
    setTotalsCurrencyMode(nextMode);
    await persistUpdates({ totalsCurrencyMode: nextMode });
  };

  const handleFxRateSourceChange = async (nextSource: FxRateSource) => {
    setFxRateSource(nextSource);
    await persistUpdates({ fxRateSource: nextSource });
  };

  const handleDownloadSampleCsv = () => {
    const sampleCsv = [
      'type,date,source_or_recipient,category,subcategory,currency,amount,account,notes',
      `income,${new Date().toISOString().slice(0, 10)},Monthly Salary,Salary,,${currency},5000,${operatingAccounts[0]?.name || 'Main Operating Account'},Primary Employer`,
      `expense,${new Date().toISOString().slice(0, 10)},Electricity Grid,Utilities,Electricity,${currency},250,${operatingAccounts[0]?.name || 'Main Operating Account'},Monthly bill`,
      `account,${new Date().toISOString().slice(0, 10)},USD Treasury Account,Operating Account,,USD,1200,Ecobank,Foreign currency account`,
    ].join('\n');

    const blob = new Blob([sampleCsv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', 'SaveNKnow_Import_Template.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleFileImportSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportFileName(file.name);
    setImportError(null);
    setImportSuccessMsg(null);
    setIsParsingImport(true);

    try {
      const lowerName = file.name.toLowerCase();
      let content = '';
      let base64Data = '';

      if (lowerName.endsWith('.pdf') || file.type === 'application/pdf') {
        const arrayBuf = await file.arrayBuffer();
        const bytes = new Uint8Array(arrayBuf);
        let binary = '';
        for (let i = 0; i < bytes.byteLength; i++) {
          binary += String.fromCharCode(bytes[i]);
        }
        base64Data = btoa(binary);
      } else if (lowerName.endsWith('.bak')) {
        content = await file.text();
        const arrayBuf = await file.arrayBuffer();
        const bytes = new Uint8Array(arrayBuf);
        let binary = '';
        for (let i = 0; i < bytes.byteLength; i++) {
          binary += String.fromCharCode(bytes[i]);
        }
        base64Data = btoa(binary);
      } else {
        content = await file.text();
      }

      const response = await fetch('/api/import/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: file.name,
          mimeType: file.type || 'text/plain',
          content,
          base64Data: base64Data || undefined,
          isBase64: Boolean(base64Data),
          baseCurrency: currency,
          accounts: accounts.map((a) => ({
            id: a.id,
            name: a.name,
            currency: a.currency || currency,
          })),
          expenseCategoryPreferences: expensePrefs,
        }),
      });

      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.error || 'Failed to parse file on backend');
      }

      const data = await response.json();
      const defaultAccId =
        operatingAccounts.find((a) => a.isDefaultDeposit)?.id ||
        operatingAccounts[0]?.id ||
        accounts[0]?.id ||
        'acc-main-op';

      const mappedIncomes: Omit<
        IncomeReceipt,
        'id' | 'createdAt' | 'updatedAt' | 'userId'
      >[] = (data.incomes || []).map((inc: Record<string, unknown>) => ({
        date: String(inc.date || new Date().toISOString().slice(0, 10)),
        quarter: (inc.quarter as IncomeReceipt['quarter']) || 'Q1',
        clientOrSource: String(inc.clientOrSource || 'Imported Income'),
        category: String(inc.category || 'General'),
        accountId: String(inc.accountId || defaultAccId),
        currency: String(inc.currency || currency).toUpperCase(),
        originalGrossAmount: Number(inc.originalGrossAmount ?? inc.grossAmount ?? 0),
        exchangeRate: Number(inc.exchangeRate ?? 1),
        grossAmount: Number(inc.grossAmount ?? 0),
        savingsRate: Number(inc.savingsRate ?? 0),
        receiptId: String(
          inc.receiptId || `IMP-${Date.now().toString().slice(-5)}`
        ),
        notes: String(inc.notes || ''),
      }));

      const mappedExpenses: Omit<
        FlexibleExpense,
        'id' | 'createdAt' | 'userId'
      >[] = (data.expenses || []).map((exp: Record<string, unknown>) => {
        const rawCat = String(exp.category || 'General');
        const rawSub = exp.subcategory ? String(exp.subcategory) : undefined;
        const resolved = resolveCategoryFromSubcategory(
          rawCat,
          rawSub,
          expensePrefs
        );
        return {
          date: String(exp.date || new Date().toISOString().slice(0, 10)),
          accountId: String(exp.accountId || defaultAccId),
          recipient: exp.recipient ? String(exp.recipient) : undefined,
          category: resolved.category || rawCat || 'General',
          subcategory: resolved.subcategory || rawSub || undefined,
          notes: exp.notes ? String(exp.notes) : undefined,
          description: String(
            exp.description ||
              exp.recipient ||
              resolved.category ||
              rawCat ||
              'Imported Expense'
          ),
          currency: String(exp.currency || currency).toUpperCase(),
          originalAmount: Number(exp.originalAmount ?? exp.amount ?? 0),
          exchangeRate: Number(exp.exchangeRate ?? 1),
          amount: Number(exp.amount ?? 0),
        };
      });

      const mappedAccounts: Omit<
        FinancialAccount,
        'id' | 'createdAt' | 'updatedAt'
      >[] = (data.accounts || []).map((acc: Record<string, unknown>) => ({
        name: String(acc.name || 'Imported Account'),
        institution: String(acc.institution || 'Financial Institution'),
        type: String(acc.type || 'Operating Account'),
        currency: String(acc.currency || currency).toUpperCase(),
        originalInitialBalance: Number(
          acc.originalInitialBalance ?? acc.initialBalance ?? 0
        ),
        exchangeRate: Number(acc.exchangeRate ?? 1),
        initialBalance: Number(acc.initialBalance ?? 0),
        description: String(acc.description || 'Imported account'),
        color: '#059669',
        isDefaultDeposit: false,
        isVirtual: Boolean(acc.isVirtual),
      }));

      const mappedTransfers: Omit<AccountTransfer, 'id' | 'createdAt'>[] = (
        data.transfers || []
      ).map((tr: Record<string, unknown>) => ({
        date: String(tr.date || new Date().toISOString().slice(0, 10)),
        sourceAccountId: String(tr.sourceAccountId || defaultAccId),
        destinationAccountId: String(
          tr.destinationAccountId ||
            accounts.find((a) => a.id !== defaultAccId)?.id ||
            defaultAccId
        ),
        sourceCurrency: String(tr.sourceCurrency || currency).toUpperCase(),
        sourceAmount: Number(tr.sourceAmount ?? tr.amount ?? 0),
        destinationCurrency: String(
          tr.destinationCurrency || currency
        ).toUpperCase(),
        destinationAmount: Number(tr.destinationAmount ?? tr.amount ?? 0),
        exchangeRate: Number(tr.exchangeRate ?? 1),
        amount: Number(tr.amount ?? 0),
        transferType: 'general',
        description: String(tr.description || 'Imported transfer'),
      }));

      const totalFound =
        mappedIncomes.length +
        mappedExpenses.length +
        mappedAccounts.length +
        mappedTransfers.length;

      if (totalFound === 0) {
        setImportError(
          'No valid transactions found. Check the file format or download the sample template.'
        );
        setParsedImport(null);
      } else {
        setParsedImport({
          incomes: mappedIncomes,
          expenses: mappedExpenses,
          accounts: mappedAccounts,
          transfers: mappedTransfers,
        });
      }
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : 'Unable to parse selected file'
      );
      setParsedImport(null);
    } finally {
      setIsParsingImport(false);
      e.target.value = '';
    }
  };

  const handleConfirmSaveImport = async () => {
    if (!parsedImport || !onImportRecords) return;
    setIsSavingImport(true);
    setImportError(null);
    try {
      await onImportRecords(parsedImport);
      const count =
        parsedImport.incomes.length +
        parsedImport.expenses.length +
        parsedImport.accounts.length +
        parsedImport.transfers.length;
      setImportSuccessMsg(
        `Saved ${count} imported ${count === 1 ? 'transaction' : 'transactions'} to database.`
      );
      setParsedImport(null);
      setImportFileName('');
      clearWorkflowState('settings_import', workflowUserId);
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : 'Failed to save imported transactions'
      );
    } finally {
      setIsSavingImport(false);
    }
  };

  // Expense Category & Subcategory Handlers
  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newCategoryName.trim();
    if (!trimmed) return;
    if (expensePrefs.some((c) => c.name.toLowerCase() === trimmed.toLowerCase())) {
      setNewCategoryName('');
      return;
    }
    const nextPrefs: ExpenseCategoryPreference[] = [
      ...expensePrefs,
      {
        id: `exp_cat_${Date.now()}`,
        name: trimmed,
        subcategories: [],
      },
    ];
    setExpensePrefs(nextPrefs);
    setNewCategoryName('');
    await persistUpdates({
      expenseCategoryPreferences: nextPrefs,
      expenseCategories: nextPrefs.map((c) => c.name),
    });
  };

  const showCategoryEditNotice = (message: string) => {
    setCategoryEditNotice(message);
    setTimeout(() => {
      setCategoryEditNotice((prev) => (prev === message ? null : prev));
    }, 4500);
  };

  const handleSaveRenameCategory = async (catId: string) => {
    const trimmed = editingCatName.trim();
    if (!trimmed || isSavingCategoryEdit) return;
    const targetCat = expensePrefs.find((c) => c.id === catId);
    const oldCatName = targetCat?.name || '';
    const subRenames: { oldName: string; newName: string }[] = [];
    for (const oldSub of targetCat?.subcategories || []) {
      const draftVal = (editingCatSubDrafts[oldSub] ?? oldSub).trim();
      if (draftVal && draftVal !== oldSub) {
        subRenames.push({ oldName: oldSub, newName: draftVal });
      }
    }

    const catChanged = Boolean(oldCatName) && trimmed !== oldCatName;
    if (!catChanged && subRenames.length === 0) {
      setEditingCatId(null);
      setEditingCatName('');
      setEditingCatSubDrafts({});
      return;
    }

    setIsSavingCategoryEdit(true);
    try {
      if (onEditCategoryOrSubcategory) {
        const result = await onEditCategoryOrSubcategory({
          categoryId: catId,
          oldCategoryName: oldCatName,
          newCategoryName: trimmed,
          subcategoryRenames: subRenames,
        });
        if (result?.settings) {
          setExpensePrefs(
            result.settings.expenseCategoryPreferences || expensePrefs
          );
          setCustomCuts(
            (result.settings.customCuts || []).filter(
              (c) => !LEGACY_SEEDED_CUT_IDS.has(c.id)
            )
          );
        }
        const total = result?.summary?.totalRecordsUpdated || 0;
        const recordText =
          total > 0
            ? ` and updated ${total} ${total === 1 ? 'record' : 'records'}`
            : '';
        if (catChanged && subRenames.length > 0) {
          showCategoryEditNotice(
            `Updated "${oldCatName}" → "${trimmed}" and ${subRenames.length} ${subRenames.length === 1 ? 'subcategory' : 'subcategories'}${recordText}.`
          );
        } else if (catChanged) {
          showCategoryEditNotice(
            `Updated "${oldCatName}" → "${trimmed}"${recordText}.`
          );
        } else {
          showCategoryEditNotice(
            `Updated ${subRenames.length} ${subRenames.length === 1 ? 'subcategory' : 'subcategories'} in "${trimmed}"${recordText}.`
          );
        }
        setSavedNotice(true);
        setTimeout(() => setSavedNotice(false), 1800);
      } else {
        const nextPrefs = expensePrefs.map((c) => {
          if (c.id !== catId) return c;
          const renameMap = new Map(
            subRenames.map((r) => [r.oldName.toLowerCase(), r.newName])
          );
          const nextSubs = Array.from(
            new Set(
              c.subcategories.map(
                (s) => renameMap.get(s.toLowerCase()) || s
              )
            )
          );
          return { ...c, name: trimmed, subcategories: nextSubs };
        });
        const nextCuts = oldCatName
          ? customCuts.map((cut) =>
              (cut.expenseCategory || '').trim().toLowerCase() ===
              oldCatName.trim().toLowerCase()
                ? { ...cut, expenseCategory: trimmed }
                : cut
            )
          : customCuts;
        setExpensePrefs(nextPrefs);
        setCustomCuts(nextCuts);
        await persistUpdates(
          {
            expenseCategoryPreferences: nextPrefs,
            expenseCategories: nextPrefs.map((c) => c.name),
            customCuts: nextCuts,
          },
          {
            type: 'rename_category',
            categoryId: catId,
            oldName: oldCatName,
            newName: trimmed,
          }
        );
      }
      setEditingCatId(null);
      setEditingCatName('');
      setEditingCatSubDrafts({});
    } finally {
      setIsSavingCategoryEdit(false);
    }
  };

  const handleDeleteCategory = async (catId: string) => {
    const nextPrefs = expensePrefs.filter((c) => c.id !== catId);
    setExpensePrefs(nextPrefs);
    setConfirmDeleteCatId(null);
    await persistUpdates({
      expenseCategoryPreferences: nextPrefs,
      expenseCategories: nextPrefs.map((c) => c.name),
    });
  };

  const handleAddSubcategory = async (catId: string) => {
    const raw = (newSubcategoryMap[catId] || '').trim();
    if (!raw) return;
    const nextPrefs = expensePrefs.map((c) => {
      if (c.id !== catId) return c;
      if (c.subcategories.some((s) => s.toLowerCase() === raw.toLowerCase())) return c;
      const resolvedColor =
        newSubcategoryColorMap[catId] ||
        resolveIntuitiveSubcategoryColor(raw, c.name, settings, expenses);
      const resolvedIcon =
        newSubcategoryIconMap[catId] ||
        suggestIconKeyForLabel(raw, 'expense_subcategory');
      return {
        ...c,
        subcategories: [...c.subcategories, raw],
        subcategoryColors: {
          ...(c.subcategoryColors || {}),
          [raw]: resolvedColor,
        },
        subcategoryIcons: {
          ...(c.subcategoryIcons || {}),
          [raw]: resolvedIcon,
        },
      };
    });
    setExpensePrefs(nextPrefs);
    setNewSubcategoryMap((prev) => ({ ...prev, [catId]: '' }));
    setNewSubcategoryColorMap((prev) => {
      const next = { ...prev };
      delete next[catId];
      return next;
    });
    setNewSubcategoryIconMap((prev) => {
      const next = { ...prev };
      delete next[catId];
      return next;
    });
    await persistUpdates({ expenseCategoryPreferences: nextPrefs });
  };

  const handleUpdateSubcategoryColor = async (
    catId: string,
    subName: string,
    hexColor: string
  ) => {
    const nextPrefs = expensePrefs.map((c) => {
      if (c.id !== catId) return c;
      return {
        ...c,
        subcategoryColors: {
          ...(c.subcategoryColors || {}),
          [subName]: hexColor,
        },
      };
    });
    setExpensePrefs(nextPrefs);
    await persistUpdates({ expenseCategoryPreferences: nextPrefs });
  };

  const handleUpdateSubcategoryIcon = async (
    catId: string,
    subName: string,
    iconKey: string
  ) => {
    const nextPrefs = expensePrefs.map((c) => {
      if (c.id !== catId) return c;
      return {
        ...c,
        subcategoryIcons: {
          ...(c.subcategoryIcons || {}),
          [subName]: iconKey,
        },
      };
    });
    setExpensePrefs(nextPrefs);
    await persistUpdates({ expenseCategoryPreferences: nextPrefs });
  };

  const handleSaveRenameSubcategory = async (catId: string, oldSubName: string) => {
    const trimmed = editingSubName.trim();
    if (!trimmed || trimmed === oldSubName || isSavingCategoryEdit) {
      setEditingSubKey(null);
      setEditingSubName('');
      return;
    }
    const targetCatName = expensePrefs.find((c) => c.id === catId)?.name || '';
    setIsSavingCategoryEdit(true);
    try {
      if (onEditCategoryOrSubcategory) {
        const result = await onEditCategoryOrSubcategory({
          categoryId: catId,
          oldCategoryName: targetCatName,
          newCategoryName: targetCatName,
          oldSubcategoryName: oldSubName,
          newSubcategoryName: trimmed,
        });
        if (result?.settings) {
          setExpensePrefs(
            result.settings.expenseCategoryPreferences || expensePrefs
          );
          setCustomCuts(
            (result.settings.customCuts || []).filter(
              (c) => !LEGACY_SEEDED_CUT_IDS.has(c.id)
            )
          );
        }
        const total = result?.summary?.totalRecordsUpdated || 0;
        const recordText =
          total > 0
            ? ` across ${total} ${total === 1 ? 'record' : 'records'}`
            : '';
        showCategoryEditNotice(
          `Updated "${oldSubName}" → "${trimmed}"${recordText}.`
        );
        setSavedNotice(true);
        setTimeout(() => setSavedNotice(false), 1800);
      } else {
        const nextPrefs = expensePrefs.map((c) => {
          if (c.id !== catId) return c;
          const nextSubs = c.subcategories.map((s) =>
            s === oldSubName ? trimmed : s
          );
          const nextColors = { ...(c.subcategoryColors || {}) };
          if (nextColors[oldSubName] && oldSubName !== trimmed) {
            nextColors[trimmed] = nextColors[oldSubName];
            delete nextColors[oldSubName];
          }
          return {
            ...c,
            subcategories: Array.from(new Set(nextSubs)),
            subcategoryColors: nextColors,
          };
        });
        const nextCuts = customCuts.map((cut) => {
          const sameCat =
            !targetCatName ||
            (cut.expenseCategory || '').trim().toLowerCase() ===
              targetCatName.trim().toLowerCase();
          const sameSub =
            (cut.expenseSubcategory || '').trim().toLowerCase() ===
            oldSubName.trim().toLowerCase();
          return sameCat && sameSub
            ? { ...cut, expenseSubcategory: trimmed }
            : cut;
        });
        setExpensePrefs(nextPrefs);
        setCustomCuts(nextCuts);
        await persistUpdates(
          { expenseCategoryPreferences: nextPrefs, customCuts: nextCuts },
          {
            type: 'rename_subcategory',
            categoryId: catId,
            oldName: oldSubName,
            newName: trimmed,
          }
        );
      }
      setEditingSubKey(null);
      setEditingSubName('');
    } finally {
      setIsSavingCategoryEdit(false);
    }
  };

  const handleRemoveSubcategory = async (catId: string, subName: string) => {
    const nextPrefs = expensePrefs.map((c) => {
      if (c.id !== catId) return c;
      const nextColors = { ...(c.subcategoryColors || {}) };
      delete nextColors[subName];
      return {
        ...c,
        subcategories: c.subcategories.filter((s) => s !== subName),
        subcategoryColors: nextColors,
      };
    });
    setExpensePrefs(nextPrefs);
    setConfirmDeleteSubKey(null);
    if (
      activeSubColorPicker?.catId === catId &&
      activeSubColorPicker?.subName === subName
    ) {
      setActiveSubColorPicker(null);
    }
    await persistUpdates({ expenseCategoryPreferences: nextPrefs });
  };

  const handleExecuteMoveSubcategory = async (
    subName: string,
    fromCatName: string,
    toCatName: string
  ) => {
    const subTrimmed = subName.trim();
    const fromTrimmed = fromCatName.trim();
    const toTrimmed = toCatName.trim();
    if (
      !subTrimmed ||
      !fromTrimmed ||
      !toTrimmed ||
      fromTrimmed.toLowerCase() === toTrimmed.toLowerCase()
    ) {
      return;
    }

    setIsMovingSubcategory(true);
    try {
      if (onMoveSubcategory) {
        await onMoveSubcategory(subTrimmed, fromTrimmed, toTrimmed);
      } else {
        let movedColor: string | undefined;
        const nextPrefs = expensePrefs.map((c) => {
          if (c.name.trim().toLowerCase() === fromTrimmed.toLowerCase()) {
            const nextColors = { ...(c.subcategoryColors || {}) };
            if (nextColors[subTrimmed]) {
              movedColor = nextColors[subTrimmed];
              delete nextColors[subTrimmed];
            }
            return {
              ...c,
              subcategories: c.subcategories.filter(
                (s) => s.trim().toLowerCase() !== subTrimmed.toLowerCase()
              ),
              subcategoryColors: nextColors,
            };
          }
          return c;
        });

        const finalPrefs = nextPrefs.map((c) => {
          if (c.name.trim().toLowerCase() === toTrimmed.toLowerCase()) {
            const hasSub = c.subcategories.some(
              (s) => s.trim().toLowerCase() === subTrimmed.toLowerCase()
            );
            const nextColors = { ...(c.subcategoryColors || {}) };
            if (movedColor && !nextColors[subTrimmed]) {
              nextColors[subTrimmed] = movedColor;
            }
            return {
              ...c,
              subcategories: hasSub
                ? c.subcategories
                : [...c.subcategories, subTrimmed],
              subcategoryColors: nextColors,
            };
          }
          return c;
        });
        setExpensePrefs(finalPrefs);
        await persistUpdates({ expenseCategoryPreferences: finalPrefs });
      }
      setActiveSubColorPicker(null);
      setMoveSubSourceKey('');
      setMoveSubTargetCategory('');
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 1800);
    } finally {
      setIsMovingSubcategory(false);
    }
  };

  const allSubcategoryMoveOptions = useMemo(() => {
    const items: { key: string; subName: string; catName: string }[] = [];
    for (const cat of expensePrefs) {
      for (const sub of cat.subcategories || []) {
        items.push({
          key: `${cat.name}:::${sub}`,
          subName: sub,
          catName: cat.name,
        });
      }
    }
    return items;
  }, [expensePrefs]);

  // Vault Custodian Account & Savings Vault CRUD Handlers (Add, Rename, Rate, Virtual, Delete)
  const handleVaultCustodianChange = async (
    vaultAccountId: string,
    custodianAccountId: string
  ) => {
    const nextMap = { ...vaultCustodians };
    if (custodianAccountId) {
      nextMap[vaultAccountId] = custodianAccountId;
    } else {
      delete nextMap[vaultAccountId];
    }
    const nextBuckets = savingsBuckets.map((b) =>
      b.accountId === vaultAccountId
        ? { ...b, custodianAccountId: custodianAccountId || undefined }
        : b
    );
    setVaultCustodians(nextMap);
    setSavingsBuckets(nextBuckets);
    await persistUpdates({
      savingsBuckets: nextBuckets,
      vaultCustodianAccounts: nextMap,
    });
  };

  const handleVaultVirtualToggle = async (
    bucketId: string,
    vaultAccountId: string,
    nextIsVirtual: boolean
  ) => {
    const defaultMainId =
      vaultCustodians[vaultAccountId] ||
      nonVirtualMainAccounts[0]?.id ||
      operatingAccounts[0]?.id ||
      '';
    const nextMap = { ...vaultCustodians };
    if (nextIsVirtual && defaultMainId) {
      nextMap[vaultAccountId] = defaultMainId;
    } else if (!nextIsVirtual) {
      delete nextMap[vaultAccountId];
    }
    const nextBuckets = savingsBuckets.map((b) =>
      b.id === bucketId || b.accountId === vaultAccountId
        ? {
            ...b,
            isVirtual: nextIsVirtual,
            custodianAccountId: nextIsVirtual ? defaultMainId : undefined,
          }
        : b
    );
    setVaultCustodians(nextMap);
    setSavingsBuckets(nextBuckets);
    await persistUpdates({
      savingsBuckets: nextBuckets,
      vaultCustodianAccounts: nextMap,
    });
  };

  const handleVaultNameChange = (bucketId: string, rawName: string) => {
    setVaultDraftNames((prev) => ({ ...prev, [bucketId]: rawName }));
    const cleaned = rawName.replace(/\(\s*\d+(?:\.\d+)?%\s*\)/g, '');
    const nextBuckets: SavingsBucket[] = savingsBuckets.map((b) => {
      if (b.id !== bucketId) return b;
      const pct = typeof b.percentage === 'number' ? b.percentage : 0;
      const label = cleaned.trim() || getVaultCleanName(b.name) || 'Savings Vault';
      return {
        ...b,
        name: `${label} (${pct}%)`,
      };
    });
    setSavingsBuckets(nextBuckets);
  };

  const handleVaultRateChange = (bucketId: string, rawVal: string) => {
    setVaultDraftRates((prev) => ({ ...prev, [bucketId]: rawVal }));
    const parsed = parseFloat(rawVal);
    const cleanPct =
      rawVal.trim() === '' || isNaN(parsed)
        ? 0
        : Math.max(0, Math.min(100, Math.round(parsed * 100) / 100));

    const nextBuckets: SavingsBucket[] = savingsBuckets.map((b) => {
      if (b.id !== bucketId) return b;
      const draftBase = vaultDraftNames[bucketId]?.trim();
      const baseName = draftBase || getVaultCleanName(b.name) || 'Savings Vault';
      return {
        ...b,
        name: `${baseName} (${cleanPct}%)`,
        percentage: cleanPct,
        description: `${cleanPct}% savings share`,
      };
    });

    setSavingsBuckets(nextBuckets);
  };

  const showVaultRatesNotice = (message: string) => {
    setVaultRatesNotice(message);
    setTimeout(() => {
      setVaultRatesNotice((prev) => (prev === message ? null : prev));
    }, 4500);
  };

  const persistVaultRateUpdate = async (
    nextBuckets: SavingsBucket[],
    nextCustodians?: Record<string, string>
  ) => {
    setIsSavingVaultRates(true);
    try {
      if (onUpdateSavingsVaultRates) {
        const result = await onUpdateSavingsVaultRates(nextBuckets, nextCustodians);
        if (result?.settings?.savingsBuckets) {
          setSavingsBuckets(result.settings.savingsBuckets);
        }
        const preserved = result?.summary?.preservedIncomesCount || 0;
        const msg =
          preserved > 0
            ? `Vault rates updated for new incomes. ${preserved} existing ${
                preserved === 1 ? 'record' : 'records'
              } locked at prior rates.`
            : 'Vault rates updated. New percentages apply only to new income records.';
        showVaultRatesNotice(msg);
        setSavedNotice(true);
        setTimeout(() => setSavedNotice(false), 1800);
      } else {
        await persistUpdates({
          savingsBuckets: nextBuckets,
          ...(nextCustodians !== undefined
            ? { vaultCustodianAccounts: nextCustodians }
            : {}),
        });
        showVaultRatesNotice(
          'Vault rates updated. New percentages apply only to new income records.'
        );
      }
    } finally {
      setIsSavingVaultRates(false);
    }
  };

  const handleAddVault = async (e: React.FormEvent) => {
    e.preventDefault();
    const baseName = getVaultCleanName(newVaultName);
    if (!baseName) return;
    const parsedRate = parseFloat(newVaultRate);
    const cleanPct =
      newVaultRate.trim() === '' || isNaN(parsedRate)
        ? 0
        : Math.max(0, Math.min(100, Math.round(parsedRate * 100) / 100));

    const nowId = Date.now();
    const bucketId = `bucket_${nowId}`;
    const accountId = `acc_sav_${nowId}`;
    const resolvedCustodianId = newVaultIsVirtual
      ? newVaultCustodianId ||
        nonVirtualMainAccounts[0]?.id ||
        operatingAccounts[0]?.id ||
        ''
      : '';

    const newBucket: SavingsBucket = {
      id: bucketId,
      accountId,
      name: `${baseName} (${cleanPct}%)`,
      percentage: cleanPct,
      description: `${cleanPct}% savings share`,
      isVirtual: newVaultIsVirtual,
      custodianAccountId: resolvedCustodianId || undefined,
    };

    const nextBuckets = [...savingsBuckets, newBucket];
    const nextCustodians = { ...vaultCustodians };
    if (newVaultIsVirtual && resolvedCustodianId) {
      nextCustodians[accountId] = resolvedCustodianId;
    }

    setSavingsBuckets(nextBuckets);
    setVaultCustodians(nextCustodians);
    setNewVaultName('');
    setNewVaultRate('');
    setNewVaultIsVirtual(true);
    setNewVaultCustodianId('');
    await persistVaultRateUpdate(nextBuckets, nextCustodians);
  };

  const handleDeleteVault = async (bucketId: string, accountId: string) => {
    const nextBuckets = savingsBuckets.filter(
      (b) => b.id !== bucketId && b.accountId !== accountId
    );
    const nextCustodians = { ...vaultCustodians };
    delete nextCustodians[accountId];
    setSavingsBuckets(nextBuckets);
    setVaultCustodians(nextCustodians);
    setConfirmDeleteVaultId(null);
    await persistVaultRateUpdate(nextBuckets, nextCustodians);
  };

  const handleSaveVaultRates = async () => {
    const normalizedBuckets = savingsBuckets.map((b) => {
      const draftName = vaultDraftNames[b.id];
      const baseName =
        (draftName !== undefined ? getVaultCleanName(draftName) : '') ||
        getVaultCleanName(b.name) ||
        'Savings Vault';
      const draftRate = vaultDraftRates[b.id];
      const parsedRate =
        draftRate !== undefined ? parseFloat(draftRate) : b.percentage;
      const pct =
        typeof parsedRate === 'number' && !isNaN(parsedRate)
          ? Math.max(0, Math.min(100, Math.round(parsedRate * 100) / 100))
          : typeof b.percentage === 'number'
          ? b.percentage
          : 0;
      return {
        ...b,
        name: `${baseName} (${pct}%)`,
        percentage: pct,
        description: `${pct}% savings share`,
      };
    });

    const currentSaved =
      settings.savingsBuckets && settings.savingsBuckets.length > 0
        ? settings.savingsBuckets
        : DEFAULT_SAVINGS_BUCKETS;
    const isUnchanged =
      normalizedBuckets.length === currentSaved.length &&
      normalizedBuckets.every(
        (b, idx) =>
          b.id === currentSaved[idx]?.id &&
          b.name === currentSaved[idx]?.name &&
          Number(b.percentage) === Number(currentSaved[idx]?.percentage)
      );

    setSavingsBuckets(normalizedBuckets);
    setVaultDraftNames({});
    setVaultDraftRates({});
    if (isUnchanged) return;

    await persistVaultRateUpdate(normalizedBuckets);
  };

  const handleResetDefaultVaultRates = async () => {
    setSavingsBuckets(DEFAULT_SAVINGS_BUCKETS);
    setVaultDraftNames({});
    setVaultDraftRates({});
    await persistVaultRateUpdate(DEFAULT_SAVINGS_BUCKETS);
  };

  // Biometric App Lock Handlers (PWA / Android BiometricPrompt)
  const isBiometricLockActive = Boolean(
    biometricDevice.enabled &&
      (biometricDevice.credentialId || biometricDevice.passcodeHash)
  );

  const handleToggleBiometricLock = async () => {
    setBiometricError(null);
    setBiometricNotice(null);

    if (isBiometricLockActive) {
      disableBiometricDeviceLock();
      setBiometricDevice(getBiometricDeviceState());
      await persistUpdates({ biometricLockEnabled: false });
      setBiometricNotice('Biometric app lock turned off for this device.');
      return;
    }

    // If a credential or passcode already exists on this device, reactivate immediately
    if (biometricDevice.credentialId || biometricDevice.passcodeHash) {
      const updated = saveBiometricDeviceState({
        enabled: true,
        lockOnResume: biometricLockOnResume,
      });
      setBiometricDevice(updated);
      await persistUpdates({
        biometricLockEnabled: true,
        biometricLockOnResume,
      });
      setBiometricNotice('App lock enabled on this device.');
      return;
    }

    // Enroll device platform biometrics (Android BiometricPrompt / Face ID / Touch ID / Windows Hello)
    setIsEnrollingBiometric(true);
    try {
      const userLabel =
        currentUser?.displayName || currentUser?.email || 'Save N Know User';
      const userId = currentUser?.uid || settings.userId || 'snk_user';
      const result = await enrollPlatformBiometric(userLabel, userId);

      if (result.success) {
        const updated = saveBiometricDeviceState({
          enabled: true,
          lockOnResume: biometricLockOnResume,
        });
        setBiometricDevice(updated);
        await persistUpdates({
          biometricLockEnabled: true,
          biometricLockOnResume,
        });
        setBiometricNotice(
          'Biometric lock enabled. Your device will verify you before opening the app.'
        );
      } else {
        setBiometricError(
          result.error || 'Unable to enroll device biometrics.'
        );
        if (result.blockedByEnvironment) {
          setShowPinSetup(true);
        }
      }
    } finally {
      setIsEnrollingBiometric(false);
    }
  };

  const handleReEnrollBiometric = async () => {
    setBiometricError(null);
    setBiometricNotice(null);
    setIsEnrollingBiometric(true);
    try {
      const userLabel =
        currentUser?.displayName || currentUser?.email || 'Save N Know User';
      const userId = currentUser?.uid || settings.userId || 'snk_user';
      const result = await enrollPlatformBiometric(userLabel, userId);
      if (result.success) {
        const updated = saveBiometricDeviceState({
          enabled: true,
          lockOnResume: biometricLockOnResume,
        });
        setBiometricDevice(updated);
        await persistUpdates({
          biometricLockEnabled: true,
          biometricLockOnResume,
        });
        setBiometricNotice('Device biometrics updated and active.');
      } else {
        setBiometricError(
          result.error || 'Unable to verify device biometrics.'
        );
      }
    } finally {
      setIsEnrollingBiometric(false);
    }
  };

  const handleToggleLockOnResume = async () => {
    const nextVal = !biometricLockOnResume;
    setBiometricLockOnResume(nextVal);
    const updated = saveBiometricDeviceState({ lockOnResume: nextVal });
    setBiometricDevice(updated);
    await persistUpdates({ biometricLockOnResume: nextVal });
  };

  const handleSaveBackupPasscode = async (e: React.FormEvent) => {
    e.preventDefault();
    setBiometricError(null);
    setBiometricNotice(null);

    const cleanPin = backupPinInput.replace(/\D/g, '');
    const cleanConfirm = backupPinConfirm.replace(/\D/g, '');
    if (cleanPin.length < 4 || cleanPin.length > 6) {
      setBiometricError('Passcode must be 4 to 6 digits.');
      return;
    }
    if (cleanPin !== cleanConfirm) {
      setBiometricError('Passcodes do not match.');
      return;
    }

    setIsSavingPin(true);
    try {
      const saved = await setBackupPasscode(cleanPin);
      if (!saved) {
        setBiometricError('Unable to save passcode. Enter 4 to 6 digits.');
        return;
      }
      const updated = saveBiometricDeviceState({
        enabled: true,
        lockOnResume: biometricLockOnResume,
      });
      setBiometricDevice(updated);
      setBackupPinInput('');
      setBackupPinConfirm('');
      setShowPinSetup(false);
      await persistUpdates({
        biometricLockEnabled: true,
        biometricLockOnResume,
      });
      setBiometricNotice('Backup passcode saved and app lock enabled.');
    } finally {
      setIsSavingPin(false);
    }
  };

  const handleRemoveBackupPasscode = async () => {
    clearBackupPasscode();
    const afterClear = getBiometricDeviceState();
    const stillHasBio = Boolean(afterClear.credentialId);
    const updated = saveBiometricDeviceState({
      enabled: stillHasBio ? afterClear.enabled : false,
    });
    setBiometricDevice(updated);
    if (!stillHasBio) {
      await persistUpdates({ biometricLockEnabled: false });
    }
    setBiometricNotice('Backup passcode removed.');
  };

  // Helper: invoke backend /api/settings/deductions/define with exact user-selected fields
  const syncDefinedDeductionWithBackend = async (params: {
    mode: 'create' | 'edit';
    cutId?: string;
    name: string;
    type: 'percentage' | 'fixed';
    amount: number;
    quarterlyRates?: { Q1: number; Q2: number; Q3: number; Q4: number };
    routeMode: 'expense' | 'savings_split';
    expenseCategory: string;
    expenseSubcategory: string;
    enabled: boolean;
    baseSettings: UserSettings;
  }): Promise<UserSettings | null> => {
    try {
      const resp = await fetch('/api/settings/deductions/define', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: params.mode,
          cutId: params.cutId,
          name: params.name,
          type: params.type,
          amount: params.amount,
          quarterlyRates: params.quarterlyRates,
          routeMode: params.routeMode,
          expenseCategory: params.expenseCategory,
          expenseSubcategory: params.expenseSubcategory,
          enabled: params.enabled,
          settings: params.baseSettings,
        }),
      });
      const data = await resp.json().catch(() => null);
      if (resp.ok && data?.success && data?.settings) {
        return data.settings as UserSettings;
      }
    } catch {
      // Offline fallback handled smoothly by caller
    }
    return null;
  };

  const selectedNewPref =
    effectiveExpensePrefs.find(
      (p) =>
        newCutExpenseCategory.trim() &&
        p.name.trim().toLowerCase() === newCutExpenseCategory.trim().toLowerCase()
    ) || effectiveExpensePrefs[0];

  const effectiveNewCutCategory =
    newCutExpenseCategory.trim() || selectedNewPref?.name || '';

  const effectiveNewCutSubcategory = hasSelectedNewCutSubcategory
    ? newCutExpenseSubcategory
    : newCutExpenseSubcategory || selectedNewPref?.subcategories[0] || '';

  const selectedEditPref =
    effectiveExpensePrefs.find(
      (p) =>
        editCutExpenseCategory.trim() &&
        p.name.trim().toLowerCase() === editCutExpenseCategory.trim().toLowerCase()
    ) || effectiveExpensePrefs[0];

  const effectiveEditCutCategory =
    editCutExpenseCategory.trim() || selectedEditPref?.name || '';

  // Deduction Rule Handlers
  const handleAddCut = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCutName.trim()) return;

    const isSavings =
      newCutRouteMode === 'savings_split' ||
      newCutName.trim().toLowerCase() === 'savings' ||
      newCutName.trim().toLowerCase().includes('saving');

    let baseAmount = parseFloat(newCutAmount);
    let quarterlyRatesObj:
      | { Q1: number; Q2: number; Q3: number; Q4: number }
      | undefined;

    if (isSavings) {
      const q1 = Math.max(0.01, parseFloat(newCutQ1) || parseFloat(newCutAmount) || 10);
      const q2 = Math.max(0.01, parseFloat(newCutQ2) || q1);
      const q3 = Math.max(0.01, parseFloat(newCutQ3) || q2);
      const q4 = Math.max(0.01, parseFloat(newCutQ4) || q3);
      baseAmount = q1;
      quarterlyRatesObj = { Q1: q1, Q2: q2, Q3: q3, Q4: q4 };
    } else {
      if (isNaN(baseAmount) || baseAmount <= 0) return;
    }

    const chosenCategory = effectiveNewCutCategory.trim();
    const chosenSubcategory = effectiveNewCutSubcategory.trim();

    const baseSnapshotSettings: UserSettings = {
      ...settings,
      currency,
      totalsCurrencyMode,
      fxRateSource,
      themeMode,
      colorTheme,
      accountingFigureColorsEnabled: accountingFiguresEnabled,
      positiveFigureColor,
      negativeFigureColor,
      customCuts,
      savingsBuckets,
      expenseCategoryPreferences: expensePrefs,
      incomeSources,
      incomeOrigins,
      incomeSourceIcons,
      incomeOriginIcons,
      accountTypes,
      vaultCustodianAccounts: vaultCustodians,
      askNetIncomeTransfer,
      defaultNetIncomeAccountId,
      autoDebitSavingsVaults,
      updatedAt: new Date().toISOString(),
    };

    const backendSettings = await syncDefinedDeductionWithBackend({
      mode: 'create',
      name: newCutName.trim(),
      type: newCutType,
      amount: baseAmount,
      quarterlyRates: quarterlyRatesObj,
      routeMode: isSavings ? 'savings_split' : 'expense',
      expenseCategory: isSavings ? '' : chosenCategory,
      expenseSubcategory: isSavings ? '' : chosenSubcategory,
      enabled: true,
      baseSettings: baseSnapshotSettings,
    });

    if (backendSettings) {
      const updatedCuts = (backendSettings.customCuts || []).filter(
        (c) => !LEGACY_SEEDED_CUT_IDS.has(c.id)
      );
      const updatedPrefs = getEffectiveExpenseCategoryPreferences(
        backendSettings,
        expenses
      );
      setCustomCuts(updatedCuts);
      setExpensePrefs(updatedPrefs);
      await onSaveSettings(backendSettings);
    } else {
      const newCut: CustomDeduction = {
        id: `cut_${Date.now()}`,
        name: newCutName.trim(),
        type: newCutType,
        amount: baseAmount,
        quarterlyRates: quarterlyRatesObj,
        enabled: true,
        isSavingsSplit: isSavings,
        ...(isSavings
          ? {}
          : {
              expenseCategory: chosenCategory || 'General',
              expenseSubcategory: chosenSubcategory,
            }),
      };

      const nextCuts = [...customCuts, newCut];
      setCustomCuts(nextCuts);
      await persistUpdates({ customCuts: nextCuts });
    }

    setNewCutName('');
    setNewCutAmount('');
    setNewCutQ1('10');
    setNewCutQ2('15');
    setNewCutQ3('20');
    setNewCutQ4('25');
    setNewCutRouteMode('expense');
    setNewCutExpenseCategory('');
    setNewCutExpenseSubcategory('');
    setHasSelectedNewCutSubcategory(false);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  const handleStartEditCut = (cut: CustomDeduction) => {
    setEditingCutId(cut.id);
    setEditCutName(cut.name);
    setEditCutType(cut.type);
    setEditCutAmount(String(cut.amount));
    const isSav =
      Boolean(cut.isSavingsSplit) ||
      cut.name.trim().toLowerCase() === 'savings' ||
      cut.name.trim().toLowerCase().includes('saving');
    setEditCutRouteMode(isSav ? 'savings_split' : 'expense');
    setEditCutQ1(String(cut.quarterlyRates?.Q1 ?? cut.amount ?? 10));
    setEditCutQ2(String(cut.quarterlyRates?.Q2 ?? cut.amount ?? 15));
    setEditCutQ3(String(cut.quarterlyRates?.Q3 ?? cut.amount ?? 20));
    setEditCutQ4(String(cut.quarterlyRates?.Q4 ?? cut.amount ?? 25));

    if (isSav) {
      setEditCutExpenseCategory('');
      setEditCutExpenseSubcategory('');
    } else if (cut.expenseCategory && cut.expenseCategory.trim()) {
      setEditCutExpenseCategory(cut.expenseCategory.trim());
      setEditCutExpenseSubcategory((cut.expenseSubcategory ?? '').trim());
    } else {
      const resolved = resolveDeductionExpenseMapping(
        cut,
        {
          ...settings,
          expenseCategoryPreferences: expensePrefs,
        },
        expenses
      );
      setEditCutExpenseCategory(resolved.category);
      setEditCutExpenseSubcategory(resolved.subcategory);
    }
  };

  const handleSaveEditCut = async (cutId: string) => {
    if (!editCutName.trim()) return;

    const isSavings =
      editCutRouteMode === 'savings_split' ||
      editCutName.trim().toLowerCase() === 'savings' ||
      editCutName.trim().toLowerCase().includes('saving');

    let baseAmount = parseFloat(editCutAmount);
    let quarterlyRatesObj:
      | { Q1: number; Q2: number; Q3: number; Q4: number }
      | undefined;

    if (isSavings) {
      const q1 = Math.max(0.01, parseFloat(editCutQ1) || parseFloat(editCutAmount) || 10);
      const q2 = Math.max(0.01, parseFloat(editCutQ2) || q1);
      const q3 = Math.max(0.01, parseFloat(editCutQ3) || q2);
      const q4 = Math.max(0.01, parseFloat(editCutQ4) || q3);
      baseAmount = q1;
      quarterlyRatesObj = { Q1: q1, Q2: q2, Q3: q3, Q4: q4 };
    } else {
      if (isNaN(baseAmount) || baseAmount <= 0) return;
    }

    const chosenCategory = effectiveEditCutCategory.trim();
    const chosenSubcategory = editCutExpenseSubcategory.trim();
    const existingCut = customCuts.find((c) => c.id === cutId);

    const baseSnapshotSettings: UserSettings = {
      ...settings,
      currency,
      totalsCurrencyMode,
      fxRateSource,
      themeMode,
      colorTheme,
      accountingFigureColorsEnabled: accountingFiguresEnabled,
      positiveFigureColor,
      negativeFigureColor,
      customCuts,
      savingsBuckets,
      expenseCategoryPreferences: expensePrefs,
      incomeSources,
      incomeOrigins,
      incomeSourceIcons,
      incomeOriginIcons,
      accountTypes,
      vaultCustodianAccounts: vaultCustodians,
      askNetIncomeTransfer,
      defaultNetIncomeAccountId,
      autoDebitSavingsVaults,
      updatedAt: new Date().toISOString(),
    };

    const backendSettings = await syncDefinedDeductionWithBackend({
      mode: 'edit',
      cutId,
      name: editCutName.trim(),
      type: editCutType,
      amount: baseAmount,
      quarterlyRates: quarterlyRatesObj,
      routeMode: isSavings ? 'savings_split' : 'expense',
      expenseCategory: isSavings ? '' : chosenCategory,
      expenseSubcategory: isSavings ? '' : chosenSubcategory,
      enabled: existingCut?.enabled !== false,
      baseSettings: baseSnapshotSettings,
    });

    if (backendSettings) {
      const updatedCuts = (backendSettings.customCuts || []).filter(
        (c) => !LEGACY_SEEDED_CUT_IDS.has(c.id)
      );
      const updatedPrefs = getEffectiveExpenseCategoryPreferences(
        backendSettings,
        expenses
      );
      setCustomCuts(updatedCuts);
      setExpensePrefs(updatedPrefs);
      await onSaveSettings(backendSettings);
    } else {
      const nextCuts = customCuts.map((c) =>
        c.id === cutId
          ? {
              ...c,
              name: editCutName.trim(),
              type: editCutType,
              amount: baseAmount,
              quarterlyRates: quarterlyRatesObj,
              isSavingsSplit: isSavings,
              destinationAccountId: undefined,
              expenseCategory: isSavings ? undefined : chosenCategory || 'General',
              expenseSubcategory: isSavings ? undefined : chosenSubcategory,
            }
          : c
      );
      setCustomCuts(nextCuts);
      await persistUpdates({ customCuts: nextCuts });
    }

    setEditingCutId(null);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 1800);
  };

  const handleToggleCut = async (cutId: string) => {
    const nextCuts = customCuts.map((c) =>
      c.id === cutId ? { ...c, enabled: !c.enabled } : c
    );
    setCustomCuts(nextCuts);
    await persistUpdates({ customCuts: nextCuts });
  };

  const handleDeleteCut = async (cutId: string) => {
    const nextCuts = customCuts.filter((c) => c.id !== cutId);
    setCustomCuts(nextCuts);
    setConfirmDeleteCutId(null);
    await persistUpdates({ customCuts: nextCuts });
  };

  const activeColorConfig = getColorThemeConfig(colorTheme);

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 pb-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-slate-900 break-words">
              Settings
            </h1>
            <span className="rounded-md border border-slate-200 bg-slate-100 px-2.5 py-0.5 font-mono text-xs font-semibold text-slate-700">
              Save N Know · v{APP_VERSION}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5 break-words">
            {currentUser?.email
              ? `Synced to ${currentUser.email}`
              : 'Preferences and defined deductions'}
          </p>
        </div>

        {savedNotice && (
          <span
            className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-semibold text-white shrink-0"
            style={{ backgroundColor: activeColorConfig.primary }}
          >
            ✓ Saved
          </span>
        )}
      </div>

      {/* Appearance & Currency Bar */}
      <div className="rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5 space-y-5">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          {/* Theme Mode */}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Theme Mode
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 rounded-lg bg-slate-100 p-1">
              {(
                [
                  { id: 'light', label: 'Light' },
                  { id: 'dark', label: 'Dark' },
                  { id: 'schedule', label: '6:45 AM/PM' },
                  { id: 'system', label: 'Auto' },
                ] as { id: ThemeMode; label: string }[]
              ).map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => handleThemeChange(mode.id)}
                  className={`rounded-md py-1.5 px-2 text-xs font-semibold transition-colors ${
                    themeMode === mode.id
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {mode.label}
                </button>
              ))}
            </div>
          </div>

          {/* System Base Currency */}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              System Base Currency
            </label>
            <WrapSelect
              value={currency}
              onChange={(val) => handleCurrencySelect(val)}
              options={CURRENCIES.map((c) => ({ value: c, label: c }))}
            />
          </div>

          {/* Global Totals Currency Toggle */}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              View Totals In
            </label>
            <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => handleTotalsCurrencyModeChange('base')}
                className={`rounded-md py-1.5 px-2.5 text-xs font-semibold transition-colors ${
                  totalsCurrencyMode === 'base'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Base ({currency})
              </button>
              <button
                type="button"
                onClick={() => handleTotalsCurrencyModeChange('original')}
                className={`rounded-md py-1.5 px-2.5 text-xs font-semibold transition-colors ${
                  totalsCurrencyMode === 'original'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Account Currency
              </button>
            </div>
            <p className="mt-1 text-[11px] text-slate-500">
              {totalsCurrencyMode === 'original'
                ? 'Shows totals in each account’s original currency with live rate conversion.'
                : `Consolidates all totals into ${currency} using your active FX rate source.`}
            </p>
          </div>

          {/* Automatic FX Rate Provider */}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Automatic FX Rate Source
            </label>
            <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => handleFxRateSourceChange('market')}
                className={`rounded-md py-1.5 px-2.5 text-xs font-semibold transition-colors ${
                  fxRateSource === 'market'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Live Market
              </button>
              <button
                type="button"
                onClick={() => handleFxRateSourceChange('bog')}
                className={`rounded-md py-1.5 px-2.5 text-xs font-semibold transition-colors ${
                  fxRateSource === 'bog'
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Bank of Ghana
              </button>
            </div>
            <p className="mt-1 text-[11px] text-slate-500">
              {fxRateSource === 'bog'
                ? 'Defaults foreign currency conversions to Bank of Ghana reference rates. You can still enter a custom rate on any forex transaction.'
                : 'Defaults foreign currency conversions to global live market rates. You can still enter a custom rate on any forex transaction.'}
            </p>
          </div>
        </div>

        {/* Collapsible App Color Options */}
        <div className="border-t border-slate-100 pt-4">
          <div
            onClick={() => setIsColorsCollapsed((prev) => !prev)}
            className="flex items-center justify-between gap-3 cursor-pointer select-none"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className="h-3.5 w-3.5 rounded-full shrink-0"
                style={{ backgroundColor: activeColorConfig.primary }}
              />
              <div className="min-w-0">
                <div className="font-display text-sm font-semibold text-slate-900 break-words">
                  App Color Palette
                </div>
                <div className="text-xs text-slate-500 break-words">
                  {activeColorConfig.name}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsColorsCollapsed((prev) => !prev);
              }}
              className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 shrink-0"
            >
              <span>{isColorsCollapsed ? 'Expand' : 'Collapse'}</span>
              <svg
                className={`h-3.5 w-3.5 text-slate-500 transition-transform ${
                  isColorsCollapsed ? '' : 'rotate-180'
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

          {!isColorsCollapsed && (
            <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
              {APP_COLOR_THEMES.map((theme) => {
                const isSelected = theme.id === colorTheme;
                return (
                  <button
                    key={theme.id}
                    type="button"
                    onClick={() => handleColorThemeSelect(theme.id)}
                    className={`flex items-center gap-2.5 rounded-xl border p-3 text-left transition-all ${
                      isSelected
                        ? 'border-slate-900 bg-slate-50 ring-1 ring-slate-900/10'
                        : 'border-slate-200/80 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <span
                      className="h-5 w-5 rounded-full shrink-0 flex items-center justify-center text-[10px] font-bold text-white"
                      style={{ backgroundColor: theme.primary }}
                    >
                      {isSelected ? '✓' : ''}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="font-display text-xs font-semibold text-slate-900 break-words">
                        {theme.name}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Accounting Figure Colors Override (Positives = Emerald/Green, Negatives = Red) */}
        <div className="border-t border-slate-100 pt-4 space-y-3.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-display text-sm font-semibold text-slate-900">
                  Accounting Figure Colors
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] font-semibold">
                  <span style={{ color: positiveFigureColor }}>+1,250.00</span>
                  <span className="text-slate-300">/</span>
                  <span style={{ color: negativeFigureColor }}>-450.00</span>
                </span>
              </div>
              <p className="text-xs text-slate-500">
                Override app theme color on figures: positives in emerald/green and negatives in red.
              </p>
            </div>

            <label className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={accountingFiguresEnabled}
                onChange={(e) => handleAccountingFiguresToggle(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300"
              />
              <span>{accountingFiguresEnabled ? 'Override Active' : 'Use Theme Color'}</span>
            </label>
          </div>

          {accountingFiguresEnabled && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-slate-200/80 bg-slate-50/50 p-3.5">
              {/* Positive Figure Color (Emerald / Green) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-800">
                    Positive Figures (Emerald / Green)
                  </span>
                  <span
                    className="font-mono text-xs font-bold tabular-nums"
                    style={{ color: positiveFigureColor }}
                  >
                    +{currency} 1,000.00
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {ACCOUNTING_POSITIVE_COLORS.map((preset) => {
                    const isSelected =
                      positiveFigureColor.toLowerCase() === preset.lightHex.toLowerCase();
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => handlePositiveFigureColorSelect(preset.lightHex)}
                        className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors ${
                          isSelected
                            ? 'border-slate-900 bg-white font-bold text-slate-900 shadow-xs'
                            : 'border-slate-200 bg-white/80 font-medium text-slate-700 hover:bg-white'
                        }`}
                      >
                        <span
                          className="h-3.5 w-3.5 rounded-full shrink-0"
                          style={{ backgroundColor: preset.lightHex }}
                        />
                        <span className="truncate">{preset.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Negative Figure Color (Red) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-800">
                    Negative Figures (Red)
                  </span>
                  <span
                    className="font-mono text-xs font-bold tabular-nums"
                    style={{ color: negativeFigureColor }}
                  >
                    -{currency} 450.00
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {ACCOUNTING_NEGATIVE_COLORS.map((preset) => {
                    const isSelected =
                      negativeFigureColor.toLowerCase() === preset.lightHex.toLowerCase();
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => handleNegativeFigureColorSelect(preset.lightHex)}
                        className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors ${
                          isSelected
                            ? 'border-slate-900 bg-white font-bold text-slate-900 shadow-xs'
                            : 'border-slate-200 bg-white/80 font-medium text-slate-700 hover:bg-white'
                        }`}
                      >
                        <span
                          className="h-3.5 w-3.5 rounded-full shrink-0"
                          style={{ backgroundColor: preset.lightHex }}
                        />
                        <span className="truncate">{preset.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Expense Categories & Subcategories Preference (Collapsible) */}
      <div className="rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5">
        <div
          onClick={() => setIsExpensePrefsCollapsed((prev) => !prev)}
          className={`flex items-center justify-between gap-3 cursor-pointer select-none ${
            isExpensePrefsCollapsed ? '' : 'border-b border-slate-100 pb-3.5 mb-4'
          }`}
        >
          <div className="min-w-0">
            <h2 className="font-display text-base font-semibold text-slate-900 break-words">
              Expense Categories and Subcategories ({expensePrefs.length})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 break-words">
              Define categories and subcategories used by Expenses and Income Deduction Expenses
            </p>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsExpensePrefsCollapsed((prev) => !prev);
            }}
            className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 shrink-0"
          >
            <span>{isExpensePrefsCollapsed ? 'Expand' : 'Collapse'}</span>
            <svg
              className={`h-3.5 w-3.5 text-slate-500 transition-transform ${
                isExpensePrefsCollapsed ? '' : 'rotate-180'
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

        {!isExpensePrefsCollapsed && (
          <div className="space-y-4">
            <form onSubmit={handleAddCategory} className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <input
                type="text"
                value={newCategoryName}
                onChange={(e) => setNewCategoryName(e.target.value)}
                placeholder="New expense category name (e.g. Giving and Speaking)..."
                className="w-full sm:flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
              />
              <button
                type="submit"
                disabled={isSaving || !newCategoryName.trim()}
                className="w-full sm:w-auto rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 shrink-0"
              >
                + Add Category
              </button>
            </form>

            {categoryEditNotice && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
                {categoryEditNotice}
              </div>
            )}

            {expensePrefs.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                No custom expense categories defined yet. Add your categories above.
              </div>
            ) : (
              <div className="space-y-3">
                {expensePrefs.map((cat) => {
                  const isEditingCat = editingCatId === cat.id;
                  const isConfirmingDel = confirmDeleteCatId === cat.id;

                  return (
                    <div
                      key={cat.id}
                      className="rounded-lg border border-slate-200/80 bg-slate-50/50 p-3.5 space-y-2.5"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        {isEditingCat ? (
                          <div className="w-full space-y-2.5">
                            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-1.5 w-full">
                              <input
                                type="text"
                                value={editingCatName}
                                onChange={(e) => setEditingCatName(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    handleSaveRenameCategory(cat.id);
                                  } else if (e.key === 'Escape') {
                                    setEditingCatId(null);
                                    setEditingCatName('');
                                    setEditingCatSubDrafts({});
                                  }
                                }}
                                placeholder="Category name"
                                className="w-full sm:flex-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 sm:py-1 text-xs font-medium text-slate-900 focus:border-slate-900 focus:outline-none"
                                autoFocus
                              />
                              <div className="flex items-center gap-1.5 justify-end shrink-0">
                                <button
                                  type="button"
                                  disabled={isSavingCategoryEdit || !editingCatName.trim()}
                                  onClick={() => handleSaveRenameCategory(cat.id)}
                                  className="rounded-md bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white disabled:opacity-50"
                                >
                                  {isSavingCategoryEdit ? 'Saving...' : 'Save'}
                                </button>
                                <button
                                  type="button"
                                  disabled={isSavingCategoryEdit}
                                  onClick={() => {
                                    setEditingCatId(null);
                                    setEditingCatName('');
                                    setEditingCatSubDrafts({});
                                  }}
                                  className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>

                            {cat.subcategories.length > 0 && (
                              <div className="space-y-1.5 rounded-md border border-slate-200/80 bg-white/80 p-2.5">
                                <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500">
                                  Subcategories
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                  {cat.subcategories.map((sub) => (
                                    <input
                                      key={sub}
                                      type="text"
                                      value={editingCatSubDrafts[sub] ?? sub}
                                      onChange={(e) =>
                                        setEditingCatSubDrafts((prev) => ({
                                          ...prev,
                                          [sub]: e.target.value,
                                        }))
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          handleSaveRenameCategory(cat.id);
                                        } else if (e.key === 'Escape') {
                                          setEditingCatId(null);
                                          setEditingCatName('');
                                          setEditingCatSubDrafts({});
                                        }
                                      }}
                                      placeholder={sub}
                                      className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                                    />
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <span className="font-display text-xs font-semibold text-slate-900 break-words">
                              {cat.name}
                            </span>
                            <span className="rounded bg-slate-200/70 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 shrink-0">
                              {cat.subcategories.length} subcategories
                            </span>
                          </div>
                        )}

                        {!isEditingCat && (
                          <div className="flex items-center gap-1.5 shrink-0">
                            {isConfirmingDel ? (
                              <div className="flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5">
                                <span className="text-[11px] font-medium text-rose-800">
                                  Delete?
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteCategory(cat.id)}
                                  className="rounded bg-rose-600 px-2 py-0.5 text-[11px] font-semibold text-white"
                                >
                                  Yes
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteCatId(null)}
                                  className="rounded bg-white px-2 py-0.5 text-[11px] text-slate-600"
                                >
                                  No
                                </button>
                              </div>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingSubKey(null);
                                    setEditingSubName('');
                                    setEditingCatId(cat.id);
                                    setEditingCatName(cat.name);
                                    const initialDrafts: Record<string, string> = {};
                                    cat.subcategories.forEach((s) => {
                                      initialDrafts[s] = s;
                                    });
                                    setEditingCatSubDrafts(initialDrafts);
                                  }}
                                  className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteCatId(cat.id)}
                                  className="rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-100"
                                >
                                  Delete
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>

                      {!isEditingCat && cat.subcategories.length > 0 && (
                        <div className="space-y-2">
                          <div className="flex flex-wrap gap-1.5">
                            {cat.subcategories.map((sub) => {
                              const subKey = `${cat.id}:::${sub}`;
                              const isEditingSub = editingSubKey === subKey;
                              const isConfirmingSubDel = confirmDeleteSubKey === subKey;
                              const resolvedHex = resolveIntuitiveSubcategoryColor(
                                sub,
                                cat.name,
                                { expenseCategoryPreferences: expensePrefs },
                                expenses
                              );
                              const badgeStyle = getSubcategoryBadgeStyle(resolvedHex);
                              const isPickerOpen =
                                activeSubColorPicker?.catId === cat.id &&
                                activeSubColorPicker?.subName === sub;

                              if (isEditingSub) {
                                return (
                                  <span
                                    key={sub}
                                    className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-0.5 text-[11px]"
                                  >
                                    <input
                                      type="text"
                                      value={editingSubName}
                                      onChange={(e) => setEditingSubName(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          handleSaveRenameSubcategory(cat.id, sub);
                                        } else if (e.key === 'Escape') {
                                          setEditingSubKey(null);
                                          setEditingSubName('');
                                        }
                                      }}
                                      className="w-32 rounded border border-slate-200 px-1.5 py-0.5 text-[11px] text-slate-900 focus:border-slate-900 focus:outline-none"
                                      autoFocus
                                    />
                                    <button
                                      type="button"
                                      disabled={isSavingCategoryEdit || !editingSubName.trim()}
                                      onClick={() => handleSaveRenameSubcategory(cat.id, sub)}
                                      className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-white disabled:opacity-50"
                                    >
                                      {isSavingCategoryEdit ? 'Saving...' : 'Save'}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isSavingCategoryEdit}
                                      onClick={() => {
                                        setEditingSubKey(null);
                                        setEditingSubName('');
                                      }}
                                      className="text-[10px] text-slate-500 hover:text-slate-800"
                                    >
                                      Cancel
                                    </button>
                                  </span>
                                );
                              }

                              if (isConfirmingSubDel) {
                                return (
                                  <span
                                    key={sub}
                                    className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px]"
                                  >
                                    <span className="font-semibold text-rose-800">
                                      Delete "{sub}"?
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleRemoveSubcategory(cat.id, sub)}
                                      className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-semibold text-white"
                                    >
                                      Yes
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteSubKey(null)}
                                      className="rounded bg-white px-1.5 py-0.5 text-[10px] text-slate-600"
                                    >
                                      No
                                    </button>
                                  </span>
                                );
                              }

                              return (
                                <span
                                  key={sub}
                                  style={{
                                    backgroundColor: badgeStyle.backgroundColor,
                                    borderColor: badgeStyle.borderColor,
                                    color: badgeStyle.color,
                                  }}
                                  className="inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium break-words"
                                >
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setActiveSubColorPicker(
                                        isPickerOpen
                                          ? null
                                          : { catId: cat.id, subName: sub }
                                      )
                                    }
                                    title="Customize subcategory color and icon"
                                    className="inline-flex items-center gap-1 shrink-0 hover:scale-105 transition-transform"
                                  >
                                    <span
                                      className="h-2.5 w-2.5 rounded-full shrink-0 ring-1 ring-black/15"
                                      style={{ backgroundColor: resolvedHex }}
                                    />
                                    <CategoryIcon
                                      iconKey={resolveCategoryIconKey(
                                        sub,
                                        cat.subcategoryIcons,
                                        'expense_subcategory'
                                      )}
                                      className="h-3 w-3 shrink-0"
                                      style={{ color: resolvedHex }}
                                    />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingSubKey(subKey);
                                      setEditingSubName(sub);
                                    }}
                                    title="Click to edit subcategory name"
                                    className="hover:underline text-left"
                                  >
                                    {sub}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteSubKey(subKey)}
                                    className="opacity-60 hover:opacity-100 hover:text-rose-600"
                                    title="Remove Subcategory"
                                  >
                                    ×
                                  </button>
                                </span>
                              );
                            })}
                          </div>

                          {activeSubColorPicker?.catId === cat.id && (
                            <div className="rounded-lg border border-slate-200 bg-white p-2.5 space-y-2.5">
                              <div className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="font-semibold text-slate-700">
                                  Customize "{activeSubColorPicker.subName}"
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setActiveSubColorPicker(null)}
                                  className="text-slate-400 hover:text-slate-700"
                                >
                                  Close
                                </button>
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                {EXPENSE_SUBCATEGORY_COLOR_PALETTE.map((swatch) => {
                                  const currentHex = resolveIntuitiveSubcategoryColor(
                                    activeSubColorPicker.subName,
                                    cat.name,
                                    { expenseCategoryPreferences: expensePrefs },
                                    expenses
                                  );
                                  const isSelected =
                                    currentHex.toLowerCase() === swatch.hex.toLowerCase();
                                  return (
                                    <button
                                      key={swatch.id}
                                      type="button"
                                      onClick={() =>
                                        handleUpdateSubcategoryColor(
                                          cat.id,
                                          activeSubColorPicker.subName,
                                          swatch.hex
                                        )
                                      }
                                      title={swatch.label}
                                      className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-medium transition-all ${
                                        isSelected
                                          ? 'border-slate-900 bg-slate-900 text-white'
                                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                                      }`}
                                    >
                                      <span
                                        className="h-2.5 w-2.5 rounded-full shrink-0"
                                        style={{ backgroundColor: swatch.hex }}
                                      />
                                      <span>{swatch.label}</span>
                                    </button>
                                  );
                                })}
                              </div>

                              {/* Categorized Pop-Up Icon Picker Trigger for Subcategory */}
                              <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-2">
                                <span className="text-[11px] font-medium text-slate-600">
                                  Subcategory Icon
                                </span>
                                {(() => {
                                  const subHex = resolveIntuitiveSubcategoryColor(
                                    activeSubColorPicker.subName,
                                    cat.name,
                                    { expenseCategoryPreferences: expensePrefs },
                                    expenses
                                  );
                                  const currentIcon = resolveCategoryIconKey(
                                    activeSubColorPicker.subName,
                                    cat.subcategoryIcons,
                                    'expense_subcategory'
                                  );
                                  return (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setIconPickerModal({
                                          title: `Icon for "${activeSubColorPicker.subName}"`,
                                          subtitle: cat.name,
                                          selectedIconKey: currentIcon,
                                          accentColor: subHex,
                                          onSelect: (iconKey) => {
                                            void handleUpdateSubcategoryIcon(
                                              cat.id,
                                              activeSubColorPicker.subName,
                                              iconKey
                                            );
                                          },
                                        })
                                      }
                                      style={{
                                        backgroundColor: `${subHex}14`,
                                        borderColor: `${subHex}45`,
                                        color: subHex,
                                      }}
                                      className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold hover:opacity-90"
                                    >
                                      <CategoryIcon
                                        iconKey={currentIcon}
                                        className="h-3.5 w-3.5"
                                      />
                                      <span>Choose Icon</span>
                                    </button>
                                  );
                                })()}
                              </div>

                              {/* Inline Move Subcategory to Another Category */}
                              {expensePrefs.filter((c) => c.id !== cat.id).length > 0 && (
                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-t border-slate-100 pt-2">
                                  <span className="text-[11px] font-medium text-slate-600">
                                    Move "{activeSubColorPicker.subName}" to another category:
                                  </span>
                                  <div className="flex items-center gap-1.5">
                                    <WrapSelect
                                      value=""
                                      onChange={(targetCat) => {
                                        if (targetCat) {
                                          handleExecuteMoveSubcategory(
                                            activeSubColorPicker.subName,
                                            cat.name,
                                            targetCat
                                          );
                                        }
                                      }}
                                      placeholder="Select target category..."
                                      className="w-44"
                                      triggerClassName="py-1 px-2 text-[11px]"
                                      options={[
                                        { value: '', label: 'Select category...' },
                                        ...expensePrefs
                                          .filter((c) => c.id !== cat.id)
                                          .map((c) => ({
                                            value: c.name,
                                            label: `Move to ${c.name}`,
                                          })),
                                      ]}
                                    />
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-1.5">
                        <div className="flex items-center gap-1.5 flex-1 min-w-0">
                          {(() => {
                            const draftSub = (newSubcategoryMap[cat.id] || '').trim();
                            const previewColor =
                              newSubcategoryColorMap[cat.id] ||
                              resolveIntuitiveSubcategoryColor(
                                draftSub || cat.name,
                                cat.name,
                                { expenseCategoryPreferences: expensePrefs },
                                expenses
                              );
                            const previewIcon =
                              newSubcategoryIconMap[cat.id] ||
                              suggestIconKeyForLabel(
                                draftSub || cat.name,
                                'expense_subcategory'
                              );
                            return (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const curIdx = EXPENSE_SUBCATEGORY_COLOR_PALETTE.findIndex(
                                      (p) =>
                                        p.hex.toLowerCase() === previewColor.toLowerCase()
                                    );
                                    const nextSwatch =
                                      EXPENSE_SUBCATEGORY_COLOR_PALETTE[
                                        (curIdx + 1) %
                                          EXPENSE_SUBCATEGORY_COLOR_PALETTE.length
                                      ];
                                    setNewSubcategoryColorMap((prev) => ({
                                      ...prev,
                                      [cat.id]: nextSwatch.hex,
                                    }));
                                  }}
                                  title="Proposed subcategory color (tap to cycle)"
                                  className="flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-lg border border-slate-200 bg-white shrink-0 hover:bg-slate-50"
                                >
                                  <span
                                    className="h-3.5 w-3.5 rounded-full"
                                    style={{ backgroundColor: previewColor }}
                                  />
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setIconPickerModal({
                                      title: `Icon for "${draftSub || 'New Subcategory'}"`,
                                      subtitle: cat.name,
                                      selectedIconKey: previewIcon,
                                      accentColor: previewColor,
                                      onSelect: (iconKey) =>
                                        setNewSubcategoryIconMap((prev) => ({
                                          ...prev,
                                          [cat.id]: iconKey,
                                        })),
                                    })
                                  }
                                  title="Proposed subcategory icon (tap to choose)"
                                  style={{
                                    backgroundColor: `${previewColor}14`,
                                    borderColor: `${previewColor}40`,
                                    color: previewColor,
                                  }}
                                  className="flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-lg border shrink-0 hover:opacity-90"
                                >
                                  <CategoryIcon
                                    iconKey={previewIcon}
                                    className="h-3.5 w-3.5"
                                  />
                                </button>
                              </>
                            );
                          })()}
                          <input
                            type="text"
                            value={newSubcategoryMap[cat.id] || ''}
                            onChange={(e) =>
                              setNewSubcategoryMap((prev) => ({
                                ...prev,
                                [cat.id]: e.target.value,
                              }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleAddSubcategory(cat.id);
                              }
                            }}
                            placeholder={`Add subcategory to ${cat.name}...`}
                            className="flex-1 min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => handleAddSubcategory(cat.id)}
                          className="w-full sm:w-auto rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 shrink-0 text-center"
                        >
                          + Subcategory
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Move Existing Subcategory to Another Category Bar */}
            {allSubcategoryMoveOptions.length > 0 && expensePrefs.length > 1 && (
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5">
                <div>
                  <div className="text-xs font-semibold text-slate-900">
                    Move Subcategory to Another Category
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Moves the subcategory and updates matching expenses, deductions, and budgets.
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <div className="sm:col-span-5">
                    <WrapSelect
                      value={moveSubSourceKey}
                      onChange={(val) => {
                        setMoveSubSourceKey(val);
                        const [fromCat] = val.split(':::');
                        const firstOther = expensePrefs.find(
                          (c) => c.name !== fromCat
                        );
                        setMoveSubTargetCategory(firstOther?.name || '');
                      }}
                      placeholder="Select subcategory to move..."
                      options={[
                        { value: '', label: 'Select subcategory...' },
                        ...allSubcategoryMoveOptions.map((opt) => ({
                          value: opt.key,
                          label: `${opt.subName} (in ${opt.catName})`,
                        })),
                      ]}
                    />
                  </div>
                  <div className="sm:col-span-5">
                    <WrapSelect
                      value={moveSubTargetCategory}
                      onChange={(val) => setMoveSubTargetCategory(val)}
                      placeholder="Target category..."
                      options={[
                        { value: '', label: 'Select target category...' },
                        ...expensePrefs
                          .filter((c) => {
                            const [fromCat] = (moveSubSourceKey || '').split(':::');
                            return !fromCat || c.name !== fromCat;
                          })
                          .map((c) => ({
                            value: c.name,
                            label: c.name,
                          })),
                      ]}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <button
                      type="button"
                      disabled={
                        isMovingSubcategory ||
                        !moveSubSourceKey ||
                        !moveSubTargetCategory
                      }
                      onClick={() => {
                        const [fromCat, subName] = moveSubSourceKey.split(':::');
                        if (fromCat && subName && moveSubTargetCategory) {
                          handleExecuteMoveSubcategory(
                            subName,
                            fromCat,
                            moveSubTargetCategory
                          );
                        }
                      }}
                      className="w-full rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      {isMovingSubcategory ? 'Moving...' : 'Move'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Income Sources, Sources (Origins) & Account Types (Collapsible) */}
      <div className="rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5">
        <div
          onClick={() => setIsSourcesAndTypesCollapsed((prev) => !prev)}
          className={`flex items-center justify-between gap-3 cursor-pointer select-none ${
            isSourcesAndTypesCollapsed ? '' : 'border-b border-slate-100 pb-3.5 mb-4'
          }`}
        >
          <div className="min-w-0">
            <h2 className="font-display text-base font-semibold text-slate-900 break-words">
              Income Sources, Origins & Account Types (
              {incomeSources.length + incomeOrigins.length + accountTypes.length})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 break-words">
              Manage custom Income Sources, Sources (Origins), and Account Types shared with Quick Record
            </p>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsSourcesAndTypesCollapsed((prev) => !prev);
            }}
            className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 shrink-0"
          >
            <span>{isSourcesAndTypesCollapsed ? 'Expand' : 'Collapse'}</span>
            <svg
              className={`h-3.5 w-3.5 text-slate-500 transition-transform ${
                isSourcesAndTypesCollapsed ? '' : 'rotate-180'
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

        {!isSourcesAndTypesCollapsed && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Income Sources */}
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3.5 space-y-2.5">
              <div className="text-xs font-semibold text-slate-900">
                Income Sources ({incomeSources.length})
              </div>
              <div className="flex items-center gap-1.5">
                {(() => {
                  const previewSrcIcon =
                    newIncomeSourceIcon ||
                    suggestIconKeyForLabel(newIncomeSourceInput, 'income_source');
                  return (
                    <button
                      type="button"
                      onClick={() =>
                        setIconPickerModal({
                          title: `Icon for "${newIncomeSourceInput.trim() || 'New Income Source'}"`,
                          subtitle: 'Income Sources',
                          selectedIconKey: previewSrcIcon,
                          accentColor: activeColorConfig.primary,
                          onSelect: (iconKey) => setNewIncomeSourceIcon(iconKey),
                        })
                      }
                      title="Proposed income source icon (tap to choose)"
                      style={{
                        backgroundColor: `${activeColorConfig.primary}14`,
                        borderColor: `${activeColorConfig.primary}40`,
                        color: activeColorConfig.primary,
                      }}
                      className="flex h-7 w-7 items-center justify-center rounded-lg border shrink-0 hover:opacity-90"
                    >
                      <CategoryIcon iconKey={previewSrcIcon} className="h-3.5 w-3.5" />
                    </button>
                  );
                })()}
                <input
                  type="text"
                  value={newIncomeSourceInput}
                  onChange={(e) => setNewIncomeSourceInput(e.target.value)}
                  onKeyDown={async (e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const trimmed = newIncomeSourceInput.trim();
                      if (!trimmed) return;
                      if (
                        incomeSources.some(
                          (s) => s.toLowerCase() === trimmed.toLowerCase()
                        )
                      ) {
                        setNewIncomeSourceInput('');
                        setNewIncomeSourceIcon('');
                        return;
                      }
                      const next = [...incomeSources, trimmed];
                      const chosenIcon =
                        newIncomeSourceIcon ||
                        suggestIconKeyForLabel(trimmed, 'income_source');
                      const nextIcons = {
                        ...incomeSourceIcons,
                        [trimmed]: chosenIcon,
                      };
                      setIncomeSources(next);
                      setIncomeSourceIcons(nextIcons);
                      setNewIncomeSourceInput('');
                      setNewIncomeSourceIcon('');
                      await persistUpdates({
                        incomeSources: next,
                        incomeSourceIcons: nextIcons,
                      });
                    }
                  }}
                  placeholder="Add income source..."
                  className="flex-1 min-w-0 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const trimmed = newIncomeSourceInput.trim();
                    if (!trimmed) return;
                    if (
                      incomeSources.some(
                        (s) => s.toLowerCase() === trimmed.toLowerCase()
                      )
                    ) {
                      setNewIncomeSourceInput('');
                      setNewIncomeSourceIcon('');
                      return;
                    }
                    const next = [...incomeSources, trimmed];
                    const chosenIcon =
                      newIncomeSourceIcon ||
                      suggestIconKeyForLabel(trimmed, 'income_source');
                    const nextIcons = {
                      ...incomeSourceIcons,
                      [trimmed]: chosenIcon,
                    };
                    setIncomeSources(next);
                    setIncomeSourceIcons(nextIcons);
                    setNewIncomeSourceInput('');
                    setNewIncomeSourceIcon('');
                    await persistUpdates({
                      incomeSources: next,
                      incomeSourceIcons: nextIcons,
                    });
                  }}
                  className="rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white shrink-0"
                >
                  + Add
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {incomeSources.map((src) => {
                  const tagKey = `src:::${src}`;
                  const isEditingTag = editingTagKey === tagKey;
                  const isConfirmingTagDel = confirmDeleteTagKey === tagKey;

                  if (isEditingTag) {
                    return (
                      <span
                        key={src}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-0.5 text-[11px]"
                      >
                        <input
                          type="text"
                          value={editingTagValue}
                          onChange={(e) => setEditingTagValue(e.target.value)}
                          onKeyDown={async (e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              const trimmed = editingTagValue.trim();
                              if (trimmed) {
                                const next = incomeSources.map((s) =>
                                  s === src ? trimmed : s
                                );
                                setIncomeSources(next);
                                setEditingTagKey(null);
                                setEditingTagValue('');
                                await persistUpdates({ incomeSources: next });
                              }
                            }
                          }}
                          className="w-28 rounded border border-slate-200 px-1.5 py-0.5 text-[11px] text-slate-900 focus:border-slate-900 focus:outline-none"
                          autoFocus
                        />
                        <button
                          type="button"
                          onClick={async () => {
                            const trimmed = editingTagValue.trim();
                            if (trimmed) {
                              const next = incomeSources.map((s) =>
                                s === src ? trimmed : s
                              );
                              setIncomeSources(next);
                              setEditingTagKey(null);
                              setEditingTagValue('');
                              await persistUpdates({ incomeSources: next });
                            }
                          }}
                          className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-white"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingTagKey(null);
                            setEditingTagValue('');
                          }}
                          className="text-[10px] text-slate-500"
                        >
                          Cancel
                        </button>
                      </span>
                    );
                  }

                  if (isConfirmingTagDel) {
                    return (
                      <span
                        key={src}
                        className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px]"
                      >
                        <span className="font-semibold text-rose-800">
                          Delete "{src}"?
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            const next = incomeSources.filter((s) => s !== src);
                            setIncomeSources(next);
                            setConfirmDeleteTagKey(null);
                            await persistUpdates({ incomeSources: next });
                          }}
                          className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-semibold text-white"
                        >
                          Yes
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteTagKey(null)}
                          className="rounded bg-white px-1.5 py-0.5 text-[10px] text-slate-600"
                        >
                          No
                        </button>
                      </span>
                    );
                  }

                  const srcIconKey = resolveCategoryIconKey(
                    src,
                    incomeSourceIcons,
                    'income_source'
                  );

                  return (
                    <span
                      key={src}
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setIconPickerModal({
                            title: `Icon for "${src}"`,
                            subtitle: 'Income Source',
                            selectedIconKey: srcIconKey,
                            accentColor: activeColorConfig.primary,
                            onSelect: (iconKey) => {
                              const nextIcons = {
                                ...incomeSourceIcons,
                                [src]: iconKey,
                              };
                              setIncomeSourceIcons(nextIcons);
                              void persistUpdates({ incomeSourceIcons: nextIcons });
                            },
                          })
                        }
                        title="Change icon"
                        style={{ color: activeColorConfig.primary }}
                        className="hover:opacity-80 shrink-0"
                      >
                        <CategoryIcon iconKey={srcIconKey} className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingTagKey(tagKey);
                          setEditingTagValue(src);
                        }}
                        title="Click to edit income source"
                        className="hover:underline text-left"
                      >
                        {src}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteTagKey(tagKey)}
                        className="text-slate-400 hover:text-rose-600"
                        title="Delete income source"
                      >
                        ×
                      </button>
                    </span>
                  );
                })}
              </div>
            </div>

            {/* Sources (Origins) */}
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3.5 space-y-2.5">
              <div className="text-xs font-semibold text-slate-900">
                Sources / Origins ({incomeOrigins.length})
              </div>
              <div className="flex items-center gap-1.5">
                {(() => {
                  const previewOrigIcon =
                    newIncomeOriginIcon ||
                    suggestIconKeyForLabel(newIncomeOriginInput, 'income_origin');
                  return (
                    <button
                      type="button"
                      onClick={() =>
                        setIconPickerModal({
                          title: `Icon for "${newIncomeOriginInput.trim() || 'New Source / Origin'}"`,
                          subtitle: 'Sources / Origins',
                          selectedIconKey: previewOrigIcon,
                          accentColor: activeColorConfig.primary,
                          onSelect: (iconKey) => setNewIncomeOriginIcon(iconKey),
                        })
                      }
                      title="Proposed origin icon (tap to choose)"
                      style={{
                        backgroundColor: `${activeColorConfig.primary}14`,
                        borderColor: `${activeColorConfig.primary}40`,
                        color: activeColorConfig.primary,
                      }}
                      className="flex h-7 w-7 items-center justify-center rounded-lg border shrink-0 hover:opacity-90"
                    >
                      <CategoryIcon iconKey={previewOrigIcon} className="h-3.5 w-3.5" />
                    </button>
                  );
                })()}
                <input
                  type="text"
                  value={newIncomeOriginInput}
                  onChange={(e) => setNewIncomeOriginInput(e.target.value)}
                  onKeyDown={async (e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const trimmed = newIncomeOriginInput.trim();
                      if (!trimmed) return;
                      if (
                        incomeOrigins.some(
                          (s) => s.toLowerCase() === trimmed.toLowerCase()
                        )
                      ) {
                        setNewIncomeOriginInput('');
                        setNewIncomeOriginIcon('');
                        return;
                      }
                      const next = [...incomeOrigins, trimmed];
                      const chosenIcon =
                        newIncomeOriginIcon ||
                        suggestIconKeyForLabel(trimmed, 'income_origin');
                      const nextIcons = {
                        ...incomeOriginIcons,
                        [trimmed]: chosenIcon,
                      };
                      setIncomeOrigins(next);
                      setIncomeOriginIcons(nextIcons);
                      setNewIncomeOriginInput('');
                      setNewIncomeOriginIcon('');
                      await persistUpdates({
                        incomeOrigins: next,
                        incomeOriginIcons: nextIcons,
                      });
                    }
                  }}
                  placeholder="Add source..."
                  className="flex-1 min-w-0 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const trimmed = newIncomeOriginInput.trim();
                    if (!trimmed) return;
                    if (
                      incomeOrigins.some(
                        (s) => s.toLowerCase() === trimmed.toLowerCase()
                      )
                    ) {
                      setNewIncomeOriginInput('');
                      setNewIncomeOriginIcon('');
                      return;
                    }
                    const next = [...incomeOrigins, trimmed];
                    const chosenIcon =
                      newIncomeOriginIcon ||
                      suggestIconKeyForLabel(trimmed, 'income_origin');
                    const nextIcons = {
                      ...incomeOriginIcons,
                      [trimmed]: chosenIcon,
                    };
                    setIncomeOrigins(next);
                    setIncomeOriginIcons(nextIcons);
                    setNewIncomeOriginInput('');
                    setNewIncomeOriginIcon('');
                    await persistUpdates({
                      incomeOrigins: next,
                      incomeOriginIcons: nextIcons,
                    });
                  }}
                  className="rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white shrink-0"
                >
                  + Add
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {incomeOrigins.map((orig) => {
                  const tagKey = `orig:::${orig}`;
                  const isEditingTag = editingTagKey === tagKey;
                  const isConfirmingTagDel = confirmDeleteTagKey === tagKey;

                  if (isEditingTag) {
                    return (
                      <span
                        key={orig}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-0.5 text-[11px]"
                      >
                        <input
                          type="text"
                          value={editingTagValue}
                          onChange={(e) => setEditingTagValue(e.target.value)}
                          onKeyDown={async (e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              const trimmed = editingTagValue.trim();
                              if (trimmed) {
                                const next = incomeOrigins.map((s) =>
                                  s === orig ? trimmed : s
                                );
                                setIncomeOrigins(next);
                                setEditingTagKey(null);
                                setEditingTagValue('');
                                await persistUpdates({ incomeOrigins: next });
                              }
                            }
                          }}
                          className="w-28 rounded border border-slate-200 px-1.5 py-0.5 text-[11px] text-slate-900 focus:border-slate-900 focus:outline-none"
                          autoFocus
                        />
                        <button
                          type="button"
                          onClick={async () => {
                            const trimmed = editingTagValue.trim();
                            if (trimmed) {
                              const next = incomeOrigins.map((s) =>
                                s === orig ? trimmed : s
                              );
                              setIncomeOrigins(next);
                              setEditingTagKey(null);
                              setEditingTagValue('');
                              await persistUpdates({ incomeOrigins: next });
                            }
                          }}
                          className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-white"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingTagKey(null);
                            setEditingTagValue('');
                          }}
                          className="text-[10px] text-slate-500"
                        >
                          Cancel
                        </button>
                      </span>
                    );
                  }

                  if (isConfirmingTagDel) {
                    return (
                      <span
                        key={orig}
                        className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px]"
                      >
                        <span className="font-semibold text-rose-800">
                          Delete "{orig}"?
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            const next = incomeOrigins.filter((s) => s !== orig);
                            setIncomeOrigins(next);
                            setConfirmDeleteTagKey(null);
                            await persistUpdates({ incomeOrigins: next });
                          }}
                          className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-semibold text-white"
                        >
                          Yes
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteTagKey(null)}
                          className="rounded bg-white px-1.5 py-0.5 text-[10px] text-slate-600"
                        >
                          No
                        </button>
                      </span>
                    );
                  }

                  const origIconKey = resolveCategoryIconKey(
                    orig,
                    incomeOriginIcons,
                    'income_origin'
                  );

                  return (
                    <span
                      key={orig}
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setIconPickerModal({
                            title: `Icon for "${orig}"`,
                            subtitle: 'Source / Origin',
                            selectedIconKey: origIconKey,
                            accentColor: activeColorConfig.primary,
                            onSelect: (iconKey) => {
                              const nextIcons = {
                                ...incomeOriginIcons,
                                [orig]: iconKey,
                              };
                              setIncomeOriginIcons(nextIcons);
                              void persistUpdates({ incomeOriginIcons: nextIcons });
                            },
                          })
                        }
                        title="Change icon"
                        style={{ color: activeColorConfig.primary }}
                        className="hover:opacity-80 shrink-0"
                      >
                        <CategoryIcon iconKey={origIconKey} className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingTagKey(tagKey);
                          setEditingTagValue(orig);
                        }}
                        title="Click to edit source / origin"
                        className="hover:underline text-left"
                      >
                        {orig}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteTagKey(tagKey)}
                        className="text-slate-400 hover:text-rose-600"
                        title="Delete source / origin"
                      >
                        ×
                      </button>
                    </span>
                  );
                })}
              </div>
            </div>

            {/* Account Types */}
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3.5 space-y-2.5">
              <div className="text-xs font-semibold text-slate-900">
                Account Types ({accountTypes.length})
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={newAccountTypeInput}
                  onChange={(e) => setNewAccountTypeInput(e.target.value)}
                  onKeyDown={async (e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const trimmed = newAccountTypeInput.trim();
                      if (!trimmed) return;
                      if (
                        accountTypes.some(
                          (s) => s.toLowerCase() === trimmed.toLowerCase()
                        )
                      ) {
                        setNewAccountTypeInput('');
                        return;
                      }
                      const next = [...accountTypes, trimmed];
                      setAccountTypes(next);
                      setNewAccountTypeInput('');
                      await persistUpdates({ accountTypes: next });
                    }
                  }}
                  placeholder="Add account type..."
                  className="flex-1 min-w-0 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const trimmed = newAccountTypeInput.trim();
                    if (!trimmed) return;
                    if (
                      accountTypes.some(
                        (s) => s.toLowerCase() === trimmed.toLowerCase()
                      )
                    ) {
                      setNewAccountTypeInput('');
                      return;
                    }
                    const next = [...accountTypes, trimmed];
                    setAccountTypes(next);
                    setNewAccountTypeInput('');
                    await persistUpdates({ accountTypes: next });
                  }}
                  className="rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white shrink-0"
                >
                  + Add
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {accountTypes.map((t) => {
                  const tagKey = `acct:::${t}`;
                  const isEditingTag = editingTagKey === tagKey;
                  const isConfirmingTagDel = confirmDeleteTagKey === tagKey;

                  if (isEditingTag) {
                    return (
                      <span
                        key={t}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-0.5 text-[11px]"
                      >
                        <input
                          type="text"
                          value={editingTagValue}
                          onChange={(e) => setEditingTagValue(e.target.value)}
                          onKeyDown={async (e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              const trimmed = editingTagValue.trim();
                              if (trimmed) {
                                const next = accountTypes.map((s) =>
                                  s === t ? trimmed : s
                                );
                                setAccountTypes(next);
                                setEditingTagKey(null);
                                setEditingTagValue('');
                                await persistUpdates({ accountTypes: next });
                              }
                            }
                          }}
                          className="w-28 rounded border border-slate-200 px-1.5 py-0.5 text-[11px] text-slate-900 focus:border-slate-900 focus:outline-none"
                          autoFocus
                        />
                        <button
                          type="button"
                          onClick={async () => {
                            const trimmed = editingTagValue.trim();
                            if (trimmed) {
                              const next = accountTypes.map((s) =>
                                s === t ? trimmed : s
                              );
                              setAccountTypes(next);
                              setEditingTagKey(null);
                              setEditingTagValue('');
                              await persistUpdates({ accountTypes: next });
                            }
                          }}
                          className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-white"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingTagKey(null);
                            setEditingTagValue('');
                          }}
                          className="text-[10px] text-slate-500"
                        >
                          Cancel
                        </button>
                      </span>
                    );
                  }

                  if (isConfirmingTagDel) {
                    return (
                      <span
                        key={t}
                        className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px]"
                      >
                        <span className="font-semibold text-rose-800">
                          Delete "{t}"?
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            const next = accountTypes.filter((s) => s !== t);
                            setAccountTypes(next);
                            setConfirmDeleteTagKey(null);
                            await persistUpdates({ accountTypes: next });
                          }}
                          className="rounded bg-rose-600 px-1.5 py-0.5 text-[10px] font-semibold text-white"
                        >
                          Yes
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteTagKey(null)}
                          className="rounded bg-white px-1.5 py-0.5 text-[10px] text-slate-600"
                        >
                          No
                        </button>
                      </span>
                    );
                  }

                  return (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setEditingTagKey(tagKey);
                          setEditingTagValue(t);
                        }}
                        title="Click to edit account type"
                        className="hover:underline text-left"
                      >
                        {t}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteTagKey(tagKey)}
                        className="text-slate-400 hover:text-rose-600"
                        title="Delete account type"
                      >
                        ×
                      </button>
                    </span>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Savings Vaults & Rates (Collapsible — Exclusive Management in Settings) */}
      <div className="rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5">
        <div
          onClick={() => setIsVaultCustodianCollapsed((prev) => !prev)}
          className={`flex flex-wrap items-start justify-between gap-3 cursor-pointer select-none ${
            isVaultCustodianCollapsed ? '' : 'border-b border-slate-100 pb-3.5 mb-4'
          }`}
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-base font-semibold text-slate-900 break-words">
                Savings Vaults & Rates
              </h2>
              <span className="font-mono text-xs text-slate-500 tabular-nums break-words">
                {effectiveSavingsPillars.length} Vaults
              </span>
            </div>
            <p className="text-xs text-slate-500 break-words leading-relaxed">
              Add new savings vaults, rename vaults, edit rates (%), assign holding accounts, or remove vaults
            </p>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsVaultCustodianCollapsed((prev) => !prev);
            }}
            className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 shrink-0"
          >
            <span>{isVaultCustodianCollapsed ? 'Expand' : 'Collapse'}</span>
            <svg
              className={`h-3.5 w-3.5 text-slate-500 transition-transform ${
                isVaultCustodianCollapsed ? '' : 'rotate-180'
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

        {!isVaultCustodianCollapsed && (
          <div className="space-y-4">
            {/* Add New Savings Vault Form */}
            <form
              onSubmit={handleAddVault}
              className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-3.5"
            >
              <div className="text-xs font-semibold text-slate-900">
                Add New Savings Vault
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Vault Name
                  </label>
                  <input
                    type="text"
                    required
                    value={newVaultName}
                    onChange={(e) => setNewVaultName(e.target.value)}
                    placeholder="e.g. Education Vault, Real Estate"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Allocation Rate (%)
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max="100"
                    required
                    value={newVaultRate}
                    onChange={(e) => setNewVaultRate(e.target.value)}
                    placeholder="10"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs font-semibold text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700 mb-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newVaultIsVirtual}
                      onChange={(e) => setNewVaultIsVirtual(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900"
                    />
                    <span>Virtual Vault (Attached to Main Account)</span>
                  </label>
                  {newVaultIsVirtual ? (
                    <WrapSelect
                      value={
                        newVaultCustodianId ||
                        nonVirtualMainAccounts[0]?.id ||
                        operatingAccounts[0]?.id ||
                        ''
                      }
                      onChange={(val) => setNewVaultCustodianId(val)}
                      options={(nonVirtualMainAccounts.length > 0
                        ? nonVirtualMainAccounts
                        : operatingAccounts
                      ).map((op) => ({
                        value: op.id,
                        label: `Attached to Main: ${op.name}`,
                      }))}
                    />
                  ) : (
                    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-500">
                      Standalone non-virtual savings vault
                    </div>
                  )}
                </div>

                <div className="flex items-end">
                  <button
                    type="submit"
                    disabled={isSaving || !newVaultName.trim()}
                    className="w-full rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    + Add Vault
                  </button>
                </div>
              </div>
            </form>

            {/* Total Allocation Bar & Actions */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-xl border border-slate-200/80 bg-slate-50 px-3.5 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-slate-700">
                  Total Vault Allocation:
                </span>
                <span
                  className={`font-mono font-bold tabular-nums ${
                    Math.abs(totalVaultRateSum - 100) < 0.01
                      ? 'text-emerald-700'
                      : 'text-amber-600'
                  }`}
                >
                  {totalVaultRateSum}%
                </span>
                {Math.abs(totalVaultRateSum - 100) >= 0.01 && (
                  <span className="text-[11px] text-amber-600">
                    (Standard total is 100%)
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={handleResetDefaultVaultRates}
                  disabled={isSaving || isSavingVaultRates}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50 text-center"
                >
                  Reset Defaults
                </button>
                <button
                  type="button"
                  onClick={handleSaveVaultRates}
                  disabled={isSaving || isSavingVaultRates}
                  className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 text-center"
                >
                  {isSavingVaultRates ? 'Saving...' : 'Save Vault Changes'}
                </button>
              </div>
            </div>

            {vaultRatesNotice && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-medium text-emerald-800">
                {vaultRatesNotice}
              </div>
            )}

            <p className="text-[11px] text-slate-500">
              Percentage updates apply strictly to new income records. Past transactions stay locked at their recorded vault splits.
            </p>

            {/* Existing Savings Vaults Grid — Clean 2-Column Stacked Layout Without Overlap */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {effectiveSavingsPillars.map((pillar, index) => {
                const isConfirmingDelete = confirmDeleteVaultId === pillar.bucketId;
                return (
                  <div
                    key={pillar.bucketId}
                    className="rounded-xl border border-slate-200 bg-white p-4 space-y-3.5"
                  >
                    {/* Card Top Header: Title + Rate Summary + Delete */}
                    <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="font-display text-sm font-semibold text-slate-900 break-words leading-snug">
                          {String(index + 1).padStart(2, '0')}. {pillar.baseName || 'Savings Vault'}
                        </div>
                        <div className="font-mono text-xs text-slate-500 tabular-nums mt-0.5">
                          Allocation share: {pillar.percentage}%
                        </div>
                      </div>

                      {isConfirmingDelete ? (
                        <div className="flex items-center gap-1.5 shrink-0 text-xs">
                          <button
                            type="button"
                            onClick={() =>
                              handleDeleteVault(pillar.bucketId, pillar.accountId)
                            }
                            className="rounded-md bg-slate-900 px-2.5 py-1 font-semibold text-white hover:bg-slate-800"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteVaultId(null)}
                            className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-slate-600 hover:bg-slate-100"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteVaultId(pillar.bucketId)}
                          className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 shrink-0"
                          title="Delete Savings Vault"
                        >
                          Delete
                        </button>
                      )}
                    </div>

                    {/* Row 1: Vault Name & Rate (%) */}
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                      <div className="sm:col-span-8">
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          Vault Name
                        </label>
                        <input
                          type="text"
                          value={
                            vaultDraftNames[pillar.bucketId] !== undefined
                              ? vaultDraftNames[pillar.bucketId]
                              : pillar.baseName
                          }
                          onChange={(e) =>
                            handleVaultNameChange(pillar.bucketId, e.target.value)
                          }
                          onBlur={handleSaveVaultRates}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleSaveVaultRates();
                            }
                          }}
                          placeholder="Vault Name"
                          aria-label="Savings vault name"
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-900 focus:border-slate-900 focus:outline-none"
                        />
                      </div>

                      <div className="sm:col-span-4">
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          Rate (%)
                        </label>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            step="0.1"
                            min="0"
                            max="100"
                            value={
                              vaultDraftRates[pillar.bucketId] !== undefined
                                ? vaultDraftRates[pillar.bucketId]
                                : String(pillar.percentage)
                            }
                            onChange={(e) =>
                              handleVaultRateChange(pillar.bucketId, e.target.value)
                            }
                            onBlur={handleSaveVaultRates}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleSaveVaultRates();
                              }
                            }}
                            aria-label={`${pillar.baseName} rate percentage`}
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
                          />
                          <span className="font-mono text-xs font-semibold text-slate-500 shrink-0">
                            %
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Row 2: Virtual Vault Checkbox & Attached Main Account */}
                    <div className="space-y-2 rounded-lg border border-slate-200/80 bg-slate-50/60 p-2.5">
                      <label className="flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={pillar.isVirtual !== false}
                          onChange={(e) =>
                            handleVaultVirtualToggle(
                              pillar.bucketId,
                              pillar.accountId,
                              e.target.checked
                            )
                          }
                          className="h-3.5 w-3.5 rounded border-slate-300 text-slate-900"
                        />
                        <span>Virtual Vault (Attached to Main Account)</span>
                      </label>

                      {pillar.isVirtual !== false && (
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            Attached Main Account
                          </label>
                          <WrapSelect
                            value={
                              vaultCustodians[pillar.accountId] ||
                              pillar.custodianAccountId ||
                              nonVirtualMainAccounts[0]?.id ||
                              operatingAccounts[0]?.id ||
                              ''
                            }
                            onChange={(val) =>
                              handleVaultCustodianChange(pillar.accountId, val)
                            }
                            options={[
                              { value: '', label: 'Select Main Account...' },
                              ...(nonVirtualMainAccounts.length > 0
                                ? nonVirtualMainAccounts
                                : operatingAccounts
                              ).map((op) => ({
                                value: op.id,
                                label: `Attached to Main: ${op.name}`,
                              })),
                            ]}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Defined Deductions Section */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT: Add New Deduction Rule (Collapsible) */}
        <div className="lg:col-span-5 rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5">
          <div
            onClick={() => setIsNewRuleCollapsed((prev) => !prev)}
            className={`flex items-center justify-between gap-3 cursor-pointer select-none ${
              isNewRuleCollapsed ? '' : 'border-b border-slate-100 pb-3.5 mb-4'
            }`}
          >
            <div className="min-w-0">
              <h2 className="font-display text-base font-semibold text-slate-900 break-words">
                New Deduction Rule
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 break-words">
                Define expenses or savings transfers for income transactions
              </p>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsNewRuleCollapsed((prev) => !prev);
              }}
              className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 shrink-0"
            >
              <span>{isNewRuleCollapsed ? 'Expand' : 'Collapse'}</span>
              <svg
                className={`h-3.5 w-3.5 text-slate-500 transition-transform ${
                  isNewRuleCollapsed ? '' : 'rotate-180'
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

          {!isNewRuleCollapsed && (
            <form onSubmit={handleAddCut} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Deduction Name
                </label>
                <input
                  type="text"
                  required
                  value={newCutName}
                  onChange={(e) => handleNewCutNameChange(e.target.value)}
                  placeholder="e.g. Others to support, Savings, Operations"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Designation
                </label>
                <WrapSelect
                  value={newCutRouteMode}
                  onChange={(val) =>
                    setNewCutRouteMode(val as 'expense' | 'savings_split')
                  }
                  options={[
                    {
                      value: 'expense',
                      label: 'Expense (Deducted from Account)',
                    },
                    {
                      value: 'savings_split',
                      label: 'Transfer → Savings Splits',
                    },
                  ]}
                />
              </div>

              {newCutRouteMode === 'savings_split' ||
              newCutName.trim().toLowerCase() === 'savings' ||
              newCutName.trim().toLowerCase().includes('saving') ? (
                <div className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800">
                      Quarterly Savings Rates (Auto-applied by Income Date)
                    </span>
                    <WrapSelect
                      value={newCutType}
                      onChange={(val) =>
                        setNewCutType(val as 'percentage' | 'fixed')
                      }
                      className="w-full sm:w-40"
                      triggerClassName="py-1.5 sm:py-1 px-2.5 text-[11px]"
                      options={[
                        { value: 'percentage', label: 'Percentage (%)' },
                        { value: 'fixed', label: `Fixed (${currency})` },
                      ]}
                    />
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        1st Quarter (Q1)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        required
                        value={newCutQ1}
                        onChange={(e) => setNewCutQ1(e.target.value)}
                        placeholder="10"
                        className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        2nd Quarter (Q2)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        required
                        value={newCutQ2}
                        onChange={(e) => setNewCutQ2(e.target.value)}
                        placeholder="15"
                        className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        3rd Quarter (Q3)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        required
                        value={newCutQ3}
                        onChange={(e) => setNewCutQ3(e.target.value)}
                        placeholder="20"
                        className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        4th Quarter (Q4)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        required
                        value={newCutQ4}
                        onChange={(e) => setNewCutQ4(e.target.value)}
                        placeholder="25"
                        className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums focus:border-slate-900 focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Type
                      </label>
                      <WrapSelect
                        value={newCutType}
                        onChange={(val) =>
                          setNewCutType(val as 'percentage' | 'fixed')
                        }
                        options={[
                          { value: 'percentage', label: 'Percentage (%)' },
                          { value: 'fixed', label: `Fixed (${currency})` },
                        ]}
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        {newCutType === 'percentage' ? 'Rate (%)' : `Amount (${currency})`}
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0.01"
                        required
                        value={newCutAmount}
                        onChange={(e) => setNewCutAmount(e.target.value)}
                        placeholder={newCutType === 'percentage' ? '10' : '100'}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Expense Category
                      </label>
                      <WrapSelect
                        value={effectiveNewCutCategory}
                        onChange={(cat) => {
                          setNewCutExpenseCategory(cat);
                          const pref = effectiveExpensePrefs.find(
                            (p) =>
                              p.name.trim().toLowerCase() ===
                              cat.trim().toLowerCase()
                          );
                          setNewCutExpenseSubcategory(
                            pref?.subcategories[0] || ''
                          );
                          setHasSelectedNewCutSubcategory(false);
                        }}
                        options={effectiveExpensePrefs.map((pref) => ({
                          value: pref.name,
                          label: pref.name,
                        }))}
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Subcategory
                      </label>
                      {(selectedNewPref?.subcategories || []).length > 0 ? (
                        <WrapSelect
                          value={effectiveNewCutSubcategory}
                          onChange={(val) => {
                            setHasSelectedNewCutSubcategory(true);
                            setNewCutExpenseSubcategory(val);
                          }}
                          options={[
                            ...(selectedNewPref?.subcategories || []).map(
                              (sub) => ({
                                value: sub,
                                label: sub,
                              })
                            ),
                            { value: '', label: 'None' },
                          ]}
                        />
                      ) : (
                        <input
                          type="text"
                          value={newCutExpenseSubcategory}
                          onChange={(e) => {
                            setHasSelectedNewCutSubcategory(true);
                            setNewCutExpenseSubcategory(e.target.value);
                          }}
                          placeholder="Subcategory"
                          className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900 focus:border-slate-900 focus:outline-none"
                        />
                      )}
                    </div>
                  </div>
                </>
              )}

              <button
                type="submit"
                disabled={isSaving}
                className="w-full rounded-lg bg-slate-900 py-2.5 px-4 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                + Add Defined Deduction
              </button>
            </form>
          )}
        </div>

        {/* RIGHT: Defined Deductions List (Collapsible) */}
        <div className="lg:col-span-7 rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5">
          <div
            onClick={() => setIsRulesListCollapsed((prev) => !prev)}
            className={`flex items-center justify-between gap-3 cursor-pointer select-none ${
              isRulesListCollapsed ? '' : 'border-b border-slate-100 pb-3.5 mb-4'
            }`}
          >
            <div className="min-w-0">
              <h2 className="font-display text-base font-semibold text-slate-900 break-words">
                Defined Deductions ({customCuts.length})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 break-words">
                Only deductions defined here are presented on Income & Deductions
              </p>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsRulesListCollapsed((prev) => !prev);
              }}
              className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 shrink-0"
            >
              <span>{isRulesListCollapsed ? 'Expand' : 'Collapse'}</span>
              <svg
                className={`h-3.5 w-3.5 text-slate-500 transition-transform ${
                  isRulesListCollapsed ? '' : 'rotate-180'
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

          {!isRulesListCollapsed && (
            <>
              {customCuts.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-200 p-8 text-center text-xs text-slate-500">
                  No deductions defined yet. Add a deduction rule to use it on Income & Deductions.
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {customCuts.map((cut) => {
                    const isSavings =
                      Boolean(cut.isSavingsSplit) ||
                      cut.name.trim().toLowerCase() === 'savings' ||
                      cut.name.trim().toLowerCase().includes('saving');
                    const isEditing = editingCutId === cut.id;
                    const isConfirmingDel = confirmDeleteCutId === cut.id;
                    const resolvedExp = !isSavings
                      ? resolveDeductionExpenseMapping(
                          cut,
                          {
                            ...settings,
                            expenseCategoryPreferences: expensePrefs,
                          },
                          expenses
                        )
                      : undefined;

                    const isEditSavings =
                      editCutRouteMode === 'savings_split' ||
                      editCutName.trim().toLowerCase() === 'savings' ||
                      editCutName.trim().toLowerCase().includes('saving');

                    return (
                      <div key={cut.id} className="py-3 first:pt-0 last:pb-0">
                        {isEditing ? (
                          <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <div>
                                <label className="block text-[10px] font-medium text-slate-500 mb-0.5">
                                  Deduction Name
                                </label>
                                <input
                                  type="text"
                                  value={editCutName}
                                  onChange={(e) => setEditCutName(e.target.value)}
                                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                                />
                              </div>
                              <div>
                                <label className="block text-[10px] font-medium text-slate-500 mb-0.5">
                                  Type
                                </label>
                                <WrapSelect
                                  value={editCutType}
                                  onChange={(val) =>
                                    setEditCutType(val as 'percentage' | 'fixed')
                                  }
                                  triggerClassName="py-1.5 px-2.5 text-xs"
                                  options={[
                                    { value: 'percentage', label: 'Percentage (%)' },
                                    { value: 'fixed', label: `Fixed (${currency})` },
                                  ]}
                                />
                              </div>
                            </div>

                            {isEditSavings ? (
                              <div className="space-y-1.5 rounded-md border border-slate-200 bg-white p-2.5">
                                <div className="text-[11px] font-semibold text-slate-800">
                                  Quarterly Savings Rates (Auto-applied by Income Date)
                                </div>
                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                                  <div>
                                    <label className="block text-[10px] font-medium text-slate-500 mb-0.5">
                                      1st Quarter (Q1)
                                    </label>
                                    <input
                                      type="number"
                                      step="0.01"
                                      min="0.01"
                                      value={editCutQ1}
                                      onChange={(e) => setEditCutQ1(e.target.value)}
                                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 tabular-nums"
                                    />
                                  </div>
                                  <div>
                                    <label className="block text-[10px] font-medium text-slate-500 mb-0.5">
                                      2nd Quarter (Q2)
                                    </label>
                                    <input
                                      type="number"
                                      step="0.01"
                                      min="0.01"
                                      value={editCutQ2}
                                      onChange={(e) => setEditCutQ2(e.target.value)}
                                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 tabular-nums"
                                    />
                                  </div>
                                  <div>
                                    <label className="block text-[10px] font-medium text-slate-500 mb-0.5">
                                      3rd Quarter (Q3)
                                    </label>
                                    <input
                                      type="number"
                                      step="0.01"
                                      min="0.01"
                                      value={editCutQ3}
                                      onChange={(e) => setEditCutQ3(e.target.value)}
                                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 tabular-nums"
                                    />
                                  </div>
                                  <div>
                                    <label className="block text-[10px] font-medium text-slate-500 mb-0.5">
                                      4th Quarter (Q4)
                                    </label>
                                    <input
                                      type="number"
                                      step="0.01"
                                      min="0.01"
                                      value={editCutQ4}
                                      onChange={(e) => setEditCutQ4(e.target.value)}
                                      className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs text-slate-900 tabular-nums"
                                    />
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <>
                                <div>
                                  <label className="block text-[10px] font-medium text-slate-500 mb-0.5">
                                    {editCutType === 'percentage'
                                      ? 'Rate (%)'
                                      : `Amount (${currency})`}
                                  </label>
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0.01"
                                    value={editCutAmount}
                                    onChange={(e) => setEditCutAmount(e.target.value)}
                                    className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900"
                                  />
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                  <div>
                                    <label className="block text-[10px] font-medium text-slate-500 mb-0.5">
                                      Expense Category
                                    </label>
                                    <WrapSelect
                                      value={effectiveEditCutCategory}
                                      onChange={(cat) => {
                                        setEditCutExpenseCategory(cat);
                                        const pref = effectiveExpensePrefs.find(
                                          (p) =>
                                            p.name.trim().toLowerCase() ===
                                            cat.trim().toLowerCase()
                                        );
                                        setEditCutExpenseSubcategory(
                                          pref?.subcategories[0] || ''
                                        );
                                      }}
                                      triggerClassName="py-1.5 px-2.5 text-xs"
                                      options={effectiveExpensePrefs.map((pref) => ({
                                        value: pref.name,
                                        label: pref.name,
                                      }))}
                                    />
                                  </div>

                                  <div>
                                    <label className="block text-[10px] font-medium text-slate-500 mb-0.5">
                                      Subcategory
                                    </label>
                                    {(selectedEditPref?.subcategories || []).length >
                                    0 ? (
                                      <WrapSelect
                                        value={editCutExpenseSubcategory}
                                        onChange={(val) =>
                                          setEditCutExpenseSubcategory(val)
                                        }
                                        triggerClassName="py-1.5 px-2.5 text-xs"
                                        options={[
                                          ...(selectedEditPref?.subcategories || []).map(
                                            (sub) => ({
                                              value: sub,
                                              label: sub,
                                            })
                                          ),
                                          { value: '', label: 'None' },
                                        ]}
                                      />
                                    ) : (
                                      <input
                                        type="text"
                                        value={editCutExpenseSubcategory}
                                        onChange={(e) =>
                                          setEditCutExpenseSubcategory(
                                            e.target.value
                                          )
                                        }
                                        placeholder="Subcategory"
                                        className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                                      />
                                    )}
                                  </div>
                                </div>
                              </>
                            )}

                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <WrapSelect
                                value={editCutRouteMode}
                                onChange={(val) =>
                                  setEditCutRouteMode(
                                    val as 'expense' | 'savings_split'
                                  )
                                }
                                className="flex-1 min-w-[200px]"
                                triggerClassName="py-1.5 px-2.5 text-xs"
                                options={[
                                  {
                                    value: 'expense',
                                    label: 'Expense (Deducted from Account)',
                                  },
                                  {
                                    value: 'savings_split',
                                    label: 'Transfer → Savings Splits',
                                  },
                                ]}
                              />

                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleSaveEditCut(cut.id)}
                                  className="rounded bg-slate-900 px-2.5 py-1 text-xs font-medium text-white"
                                >
                                  Save
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingCutId(null)}
                                  className="rounded border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-600"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                            <div className="flex items-start gap-2.5 min-w-0 flex-1">
                              <input
                                type="checkbox"
                                checked={cut.enabled}
                                onChange={() => handleToggleCut(cut.id)}
                                className="mt-0.5 h-4 w-4 rounded border-slate-300 shrink-0"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-display text-sm font-semibold text-slate-900 break-words">
                                    {cut.name}
                                  </span>
                                  {isSavings ? (
                                    <span className="rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 text-[10px] font-medium break-words">
                                      Transfer → Savings Splits
                                    </span>
                                  ) : (
                                    (() => {
                                      const catText =
                                        resolvedExp?.category ||
                                        cut.expenseCategory ||
                                        'General';
                                      const subText =
                                        resolvedExp?.subcategory || '';
                                      const subLabel = subText
                                        ? `${catText} → ${subText}`
                                        : catText;
                                      const subColor =
                                        resolveIntuitiveSubcategoryColor(
                                          subText,
                                          catText,
                                          {
                                            expenseCategoryPreferences:
                                              expensePrefs,
                                          },
                                          expenses
                                        );
                                      const badgeStyle =
                                        getSubcategoryBadgeStyle(subColor);
                                      return (
                                        <span
                                          style={badgeStyle}
                                          className="inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[10px] font-semibold break-words"
                                        >
                                          <span
                                            className="h-2 w-2 rounded-full shrink-0"
                                            style={{ backgroundColor: subColor }}
                                          />
                                          {subLabel}
                                        </span>
                                      );
                                    })()
                                  )}
                                </div>
                              </div>
                            </div>

                            <div className="pl-6 sm:pl-0 flex flex-wrap items-center justify-between sm:justify-end gap-2 shrink-0">
                              <span className="rounded-md bg-slate-100 px-2.5 py-1 font-mono text-xs font-semibold text-slate-900 tabular-nums break-words">
                                {isSavings
                                  ? formatSavingsCutRatesSummary(cut, currency)
                                  : cut.type === 'percentage'
                                  ? `${cut.amount}%`
                                  : formatAmount(cut.amount, currency)}
                              </span>

                              <div className="flex items-center gap-1.5">
                                {isConfirmingDel ? (
                                  <div className="flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5">
                                    <span className="text-[11px] font-medium text-rose-800">
                                      Delete?
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteCut(cut.id)}
                                      className="rounded bg-rose-600 px-2 py-0.5 text-[11px] font-semibold text-white"
                                    >
                                      Yes
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteCutId(null)}
                                      className="rounded bg-white px-2 py-0.5 text-[11px] text-slate-600"
                                    >
                                      No
                                    </button>
                                  </div>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleStartEditCut(cut)}
                                      className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                                    >
                                      Edit
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteCutId(cut.id)}
                                      className="rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-100"
                                    >
                                      Delete
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              <p className="mt-2.5 text-[11px] text-slate-500">
                Changes to quarterly savings rates apply to subsequent income transactions and do not alter past transactions.
              </p>
            </>
          )}
        </div>
      </div>

      {/* Collapsible Net Income After Deductions Routing */}
      <div className="rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5">
        <div
          onClick={() => setIsNetRoutingCollapsed((prev) => !prev)}
          className={`flex items-center justify-between gap-3 cursor-pointer select-none ${
            isNetRoutingCollapsed ? '' : 'border-b border-slate-100 pb-3.5 mb-4'
          }`}
        >
          <div className="space-y-0.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-base font-semibold text-slate-900 break-words">
                Net Income After Deductions Routing
              </h2>
              <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700 shrink-0">
                {askNetIncomeTransfer ? 'Ask on Record' : 'Auto Route'}
              </span>
            </div>
            <p className="text-xs text-slate-500 break-words">
              Choose whether to ask where Net Income should be transferred after deductions and set a default destination account.
            </p>
          </div>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsNetRoutingCollapsed((prev) => !prev);
            }}
            className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 shrink-0"
          >
            <span>{isNetRoutingCollapsed ? 'Expand' : 'Collapse'}</span>
            <svg
              className={`h-3.5 w-3.5 text-slate-500 transition-transform ${
                isNetRoutingCollapsed ? '' : 'rotate-180'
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

        {!isNetRoutingCollapsed && (
          <div className="space-y-4">
            <label className="flex items-start justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 cursor-pointer">
              <div className="space-y-0.5 min-w-0">
                <span className="block font-display text-xs font-semibold text-slate-900">
                  Ask where to transfer Net Income after deductions
                </span>
                <span className="block text-xs text-slate-500 break-words">
                  When recording income, prompt to choose which account receives the Net Income remaining after deductions.
                </span>
              </div>
              <input
                type="checkbox"
                checked={askNetIncomeTransfer}
                onChange={async (e) => {
                  const nextVal = e.target.checked;
                  setAskNetIncomeTransfer(nextVal);
                  await persistUpdates({ askNetIncomeTransfer: nextVal });
                }}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 shrink-0"
              />
            </label>

            <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2">
              <label className="block text-xs font-semibold text-slate-800">
                Default Net Income Destination Account
              </label>
              <p className="text-xs text-slate-500">
                Pre-selected account for Net Income after deductions (you can still change this per income record).
              </p>
              <WrapSelect
                ariaLabel="Default Net Income Destination Account"
                value={defaultNetIncomeAccountId}
                onChange={async (nextAccId) => {
                  setDefaultNetIncomeAccountId(nextAccId);
                  await persistUpdates({ defaultNetIncomeAccountId: nextAccId });
                }}
                options={[
                  {
                    value: '',
                    label: 'Keep in Receiving Account (No extra transfer)',
                  },
                  ...operatingAccounts.map((acc) => ({
                    value: acc.id,
                    label: `${acc.name}${acc.institution ? ` (${acc.institution})` : ''}`,
                    group: 'Operating Accounts',
                  })),
                  ...effectiveSavingsPillars.map((pillar) => ({
                    value: pillar.accountId,
                    label: `${pillar.baseName} (${pillar.percentage}%)`,
                    group: 'Savings Vaults',
                  })),
                ]}
              />
            </div>

            <label className="flex items-start justify-between gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 cursor-pointer">
              <div className="space-y-0.5 min-w-0">
                <span className="block font-display text-xs font-semibold text-slate-900">
                  Automate vault debit from respective savings vaults by default
                </span>
                <span className="block text-xs text-slate-500 break-words">
                  Pre-selects automated vault debit expenses matched from past vault debits when deducting saving rates on income.
                </span>
              </div>
              <input
                type="checkbox"
                checked={autoDebitSavingsVaults}
                onChange={async (e) => {
                  const nextVal = e.target.checked;
                  setAutoDebitSavingsVaults(nextVal);
                  await persistUpdates({ autoDebitSavingsVaults: nextVal });
                }}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 shrink-0"
              />
            </label>
          </div>
        )}
      </div>

      {/* Collapsible Backend File Import Section */}
      <div className="rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5">
        <div
          onClick={() => setIsImportCollapsed((prev) => !prev)}
          className={`flex items-center justify-between gap-3 cursor-pointer select-none ${
            isImportCollapsed ? '' : 'border-b border-slate-100 pb-3.5 mb-4'
          }`}
        >
          <div className="space-y-0.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-base font-semibold text-slate-900 break-words">
                Import Transactions & Files
              </h2>
              <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700 shrink-0">
                CSV · JSON · TXT · PDF · BAK
              </span>
            </div>
            <p className="text-xs text-slate-500 break-words">
              Upload files to parse incomes, expenses, accounts, and transfers with automatic 2-point floating currency conversion and save to your database.
            </p>
          </div>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsImportCollapsed((prev) => !prev);
            }}
            className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 shrink-0"
          >
            <span>{isImportCollapsed ? 'Expand' : 'Collapse'}</span>
            <svg
              className={`h-3.5 w-3.5 text-slate-500 transition-transform ${
                isImportCollapsed ? '' : 'rotate-180'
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

        {!isImportCollapsed && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
              {/* Local File Import Card */}
              <div className="flex flex-col justify-between gap-3 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-4">
                <div className="space-y-1 min-w-0">
                  <div className="text-xs font-semibold text-slate-800">
                    Select File to Parse & Import
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Supports .csv, .tsv, .json, .txt, .md, .pdf, and .bak files. Foreign currencies convert automatically to {currency}.
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto shrink-0">
                  <button
                    type="button"
                    onClick={handleDownloadSampleCsv}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-2 sm:py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 text-center"
                  >
                    CSV Template
                  </button>
                  <label className="cursor-pointer rounded-lg bg-slate-900 px-3.5 py-2 sm:py-1.5 text-xs font-semibold text-white hover:bg-slate-800 text-center">
                    <span>{isParsingImport ? 'Parsing File...' : 'Choose File'}</span>
                    <input
                      type="file"
                      accept=".csv,.tsv,.json,.txt,.md,.pdf,.bak"
                      onChange={handleFileImportSelect}
                      disabled={isParsingImport || isSavingImport}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>

              {/* Google Drive Spreadsheet Alignment Card */}
              <div className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                <div className="space-y-2 min-w-0">
                  <div className="space-y-0.5">
                    <div className="text-xs font-semibold text-slate-800">
                      Google Drive Record Alignment
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Read-only · Excel, CSV, Google Sheets · Match existing, flag differences, add missing
                    </div>
                  </div>
                  <input
                    type="text"
                    value={driveAlignmentUrl}
                    onChange={(e) => setDriveAlignmentUrl(e.target.value)}
                    placeholder="Google Drive spreadsheet link"
                    aria-label="Google Drive spreadsheet link"
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-mono text-slate-700 focus:border-slate-900 focus:outline-none"
                  />
                </div>

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setIsDriveAlignmentOpen(true)}
                    style={{ backgroundColor: 'var(--app-accent)' }}
                    className="w-full sm:w-auto rounded-lg px-3.5 py-2 sm:py-1.5 text-xs font-semibold text-white hover:opacity-90 text-center whitespace-nowrap"
                  >
                    Align from Google Drive
                  </button>
                </div>
              </div>
            </div>

            {/* Restore Transactions to 23/11/2026 (Remove ONLY 24/11/2026 Imported Records) */}
            {onRestoreToNov23 && (
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-0.5 min-w-0">
                    <div className="text-xs font-semibold text-slate-900">
                      Restore Transactions to {RESTORE_TARGET_DATE_LABEL}
                    </div>
                    <p className="text-[11px] text-slate-600">
                      Removes only transactions imported on {IMPORT_PURGE_DATE_LABEL} (Google Drive Alignment or File Import). Manual entries and records from {RESTORE_TARGET_DATE_LABEL} or earlier remain untouched.
                    </p>
                  </div>

                  {nov24Detected.totalCount > 0 ? (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setShowNov24Preview((prev) => !prev)}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                      >
                        {showNov24Preview
                          ? 'Hide Records'
                          : `Review (${nov24Detected.totalCount})`}
                      </button>

                      {isConfirmingNov23Restore ? (
                        <>
                          <button
                            type="button"
                            disabled={isExecutingNov23Restore}
                            onClick={async () => {
                              setIsExecutingNov23Restore(true);
                              try {
                                const res = await onRestoreToNov23();
                                setNov23RestoreStatus(
                                  `Removed ${res.totalRemoved} imported ${
                                    res.totalRemoved === 1 ? 'record' : 'records'
                                  } (${res.removedIncomes} income, ${res.removedExpenses} expenses, ${res.removedTransfers} transfers). Ledger restored to ${RESTORE_TARGET_DATE_LABEL}.`
                                );
                                setIsConfirmingNov23Restore(false);
                                setShowNov24Preview(false);
                              } finally {
                                setIsExecutingNov23Restore(false);
                              }
                            }}
                            className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50 whitespace-nowrap"
                          >
                            {isExecutingNov23Restore
                              ? 'Restoring...'
                              : 'Confirm Restore'}
                          </button>
                          <button
                            type="button"
                            disabled={isExecutingNov23Restore}
                            onClick={() => setIsConfirmingNov23Restore(false)}
                            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setIsConfirmingNov23Restore(true)}
                          className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
                        >
                          Restore to {RESTORE_TARGET_DATE_LABEL}
                        </button>
                      )}
                    </div>
                  ) : (
                    <span className="font-mono text-[11px] font-semibold text-emerald-700 shrink-0">
                      0 records imported on {IMPORT_PURGE_DATE_LABEL}
                    </span>
                  )}
                </div>

                {nov24Detected.totalCount > 0 && (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-slate-600 tabular-nums">
                    <span>Incomes: {nov24Detected.incomeIds.length}</span>
                    <span>Expenses: {nov24Detected.expenseIds.length}</span>
                    <span>Transfers: {nov24Detected.transferIds.length}</span>
                    <span>
                      Sources: {nov24Detected.driveCount} Drive ·{' '}
                      {nov24Detected.fileCount} File Import
                    </span>
                  </div>
                )}

                {nov23RestoreStatus && (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">
                    {nov23RestoreStatus}
                  </div>
                )}

                {showNov24Preview && nov24Detected.totalCount > 0 && (
                  <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-200 bg-white divide-y divide-slate-100 text-xs">
                    {nov24Detected.incomes.slice(0, 25).map((inc) => (
                      <div
                        key={inc.id}
                        className="flex items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <span className="font-semibold text-slate-900">
                            {inc.clientOrSource || 'Income'}
                          </span>
                          <span className="ml-2 text-[11px] text-slate-500">
                            Income · {formatDateDDMMYYYY(inc.date)}
                          </span>
                        </div>
                        <span className="font-mono font-semibold text-emerald-700 tabular-nums shrink-0">
                          +{formatAmount(inc.grossAmount, inc.currency || currency)}
                        </span>
                      </div>
                    ))}
                    {nov24Detected.expenses.slice(0, 40).map((exp) => (
                      <div
                        key={exp.id}
                        className="flex items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <span className="font-semibold text-slate-900">
                            {exp.subcategory || exp.category || 'Expense'}
                          </span>
                          <span className="ml-2 text-[11px] text-slate-500">
                            Expense · {formatDateDDMMYYYY(exp.date)}
                          </span>
                        </div>
                        <span className="font-mono font-semibold text-rose-600 tabular-nums shrink-0">
                          -{formatAmount(exp.originalAmount || exp.amount, exp.currency || currency)}
                        </span>
                      </div>
                    ))}
                    {nov24Detected.transfers.slice(0, 25).map((tr) => (
                      <div
                        key={tr.id}
                        className="flex items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <span className="font-semibold text-slate-900">
                            {tr.description || 'Transfer'}
                          </span>
                          <span className="ml-2 text-[11px] text-slate-500">
                            Transfer · {formatDateDDMMYYYY(tr.date)}
                          </span>
                        </div>
                        <span className="font-mono font-semibold text-blue-600 tabular-nums shrink-0">
                          {formatAmount(tr.amount, currency)}
                        </span>
                      </div>
                    ))}
                    {nov24Detected.totalCount > 90 && (
                      <div className="px-3 py-2 text-[11px] text-slate-500">
                        Showing first 90 of {nov24Detected.totalCount} records imported on{' '}
                        {IMPORT_PURGE_DATE_LABEL}.
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {onApplyDriveAlignment && (
              <DriveAlignmentModal
                isOpen={isDriveAlignmentOpen}
                initialUrl={driveAlignmentUrl}
                userId={workflowUserId}
                onClose={() => setIsDriveAlignmentOpen(false)}
                settings={settings}
                accounts={accounts}
                incomes={incomes}
                expenses={expenses}
                transfers={transfers}
                onApplyAlignment={onApplyDriveAlignment}
              />
            )}

            {importError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
                {importError}
              </div>
            )}

            {importSuccessMsg && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800">
                {importSuccessMsg}
              </div>
            )}

            {parsedImport && (
              <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border-b border-slate-100 pb-3">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 break-words">
                      Parsed Preview {importFileName ? `(${importFileName})` : ''}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Review extracted transactions before saving to your database
                    </div>
                  </div>
                  <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto">
                    <button
                      type="button"
                      onClick={() => {
                        setParsedImport(null);
                        setImportFileName('');
                      }}
                      className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 text-center"
                    >
                      Discard
                    </button>
                    <button
                      type="button"
                      onClick={handleConfirmSaveImport}
                      disabled={isSavingImport}
                      className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 text-center"
                    >
                      {isSavingImport
                        ? 'Saving...'
                        : 'Save All to Database'}
                    </button>
                  </div>
                </div>

                {/* Parsed Incomes */}
                {parsedImport.incomes.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-slate-800">
                      Incomes ({parsedImport.incomes.length})
                    </div>
                    <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                      {parsedImport.incomes.map((inc, idx) => (
                        <div
                          key={idx}
                          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <span className="font-semibold text-slate-900">
                              {inc.clientOrSource}
                            </span>{' '}
                            <span className="font-mono text-[11px] text-slate-500">
                              · {formatDateDDMMYYYY(inc.date)} ({inc.quarter})
                            </span>
                            {inc.notes && (
                              <span className="text-[11px] text-slate-500">
                                {' '}
                                · {inc.notes}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2.5 shrink-0">
                            {inc.currency &&
                              inc.currency !== currency &&
                              inc.originalGrossAmount !== undefined && (
                                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                                  {formatAmount(inc.originalGrossAmount, inc.currency)} →
                                </span>
                              )}
                            <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                              +{formatAmount(inc.grossAmount, currency)}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setParsedImport((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        incomes: prev.incomes.filter(
                                          (_, i) => i !== idx
                                        ),
                                      }
                                    : null
                                )
                              }
                              className="text-[11px] text-slate-400 hover:text-rose-600"
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Parsed Expenses */}
                {parsedImport.expenses.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-slate-800">
                      Expenses ({parsedImport.expenses.length})
                    </div>
                    <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                      {parsedImport.expenses.map((exp, idx) => (
                        <div
                          key={idx}
                          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <span className="font-semibold text-slate-900">
                              {exp.recipient || exp.description}
                            </span>{' '}
                            <span className="text-[11px] text-slate-500">
                              · {exp.category}
                              {exp.subcategory ? ` / ${exp.subcategory}` : ''} ·{' '}
                              <span className="font-mono">
                                {formatDateDDMMYYYY(exp.date)}
                              </span>
                            </span>
                          </div>
                          <div className="flex items-center gap-2.5 shrink-0">
                            {exp.currency &&
                              exp.currency !== currency &&
                              exp.originalAmount !== undefined && (
                                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                                  {formatAmount(exp.originalAmount, exp.currency)} →
                                </span>
                              )}
                            <span className="font-mono font-semibold text-rose-600 tabular-nums">
                              -{formatAmount(exp.amount, currency)}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setParsedImport((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        expenses: prev.expenses.filter(
                                          (_, i) => i !== idx
                                        ),
                                      }
                                    : null
                                )
                              }
                              className="text-[11px] text-slate-400 hover:text-rose-600"
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Parsed Accounts */}
                {parsedImport.accounts.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-slate-800">
                      Accounts ({parsedImport.accounts.length})
                    </div>
                    <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                      {parsedImport.accounts.map((acc, idx) => (
                        <div
                          key={idx}
                          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <span className="font-semibold text-slate-900">
                              {acc.name}
                            </span>{' '}
                            <span className="text-[11px] text-slate-500">
                              · {acc.institution} ({acc.type})
                            </span>
                          </div>
                          <div className="flex items-center gap-2.5 shrink-0">
                            <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                              {formatAmount(
                                acc.originalInitialBalance ?? acc.initialBalance,
                                acc.currency || currency
                              )}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setParsedImport((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        accounts: prev.accounts.filter(
                                          (_, i) => i !== idx
                                        ),
                                      }
                                    : null
                                )
                              }
                              className="text-[11px] text-slate-400 hover:text-rose-600"
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Parsed Transfers */}
                {parsedImport.transfers.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-slate-800">
                      Transfers ({parsedImport.transfers.length})
                    </div>
                    <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                      {parsedImport.transfers.map((tr, idx) => (
                        <div
                          key={idx}
                          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <span className="font-semibold text-slate-900">
                              {tr.description || 'Transfer'}
                            </span>{' '}
                            <span className="font-mono text-[11px] text-slate-500">
                              · {formatDateDDMMYYYY(tr.date)}
                            </span>
                          </div>
                          <div className="flex items-center gap-2.5 shrink-0">
                            <span className="font-mono font-semibold text-slate-900 tabular-nums">
                              {formatAmount(tr.amount, currency)}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setParsedImport((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        transfers: prev.transfers.filter(
                                          (_, i) => i !== idx
                                        ),
                                      }
                                    : null
                                )
                              }
                              className="text-[11px] text-slate-400 hover:text-rose-600"
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Collapsible App Security & Biometric Lock (Android / PWA) */}
      <div className="rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5">
        <div
          onClick={() => setIsSecurityCollapsed((prev) => !prev)}
          className={`flex items-center justify-between gap-3 cursor-pointer select-none ${
            isSecurityCollapsed ? '' : 'border-b border-slate-100 pb-3.5 mb-4'
          }`}
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-base font-semibold text-slate-900 break-words">
                App Security & Biometric Lock
              </h2>
              <span
                className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold ${
                  isBiometricLockActive
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : 'bg-slate-100 text-slate-500 border border-slate-200'
                }`}
              >
                {isBiometricLockActive ? 'Enabled' : 'Off'}
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Require device fingerprint, face unlock, or backup passcode before accessing app content.
            </p>
          </div>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsSecurityCollapsed((prev) => !prev);
            }}
            className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 shrink-0"
          >
            <span>{isSecurityCollapsed ? 'Expand' : 'Collapse'}</span>
            <svg
              className={`h-3.5 w-3.5 text-slate-500 transition-transform ${
                isSecurityCollapsed ? '' : 'rotate-180'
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

        {!isSecurityCollapsed && (
          <div className="space-y-4">
            {/* Primary Biometric Toggle Row */}
            <div className="flex items-center justify-between gap-4 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5">
              <div className="min-w-0 space-y-0.5">
                <div className="text-sm font-semibold text-slate-900">
                  Biometric App Lock
                </div>
                <p className="text-xs text-slate-500">
                  {biometricSupport?.platformAvailable
                    ? biometricSupport.isAndroid
                      ? 'Android biometrics detected (Fingerprint / Face Unlock).'
                      : 'Device biometric authenticator detected.'
                    : biometricSupport?.isInIframe
                    ? 'Install or open the PWA directly on your device for native biometrics, or set a backup passcode.'
                    : 'Use native device biometrics where supported, or protect access with a backup passcode.'}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={isBiometricLockActive}
                disabled={isEnrollingBiometric || isSaving}
                onClick={handleToggleBiometricLock}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none disabled:opacity-50 ${
                  isBiometricLockActive ? '' : 'bg-slate-300'
                }`}
                style={
                  isBiometricLockActive
                    ? { backgroundColor: 'var(--app-accent)' }
                    : undefined
                }
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                    isBiometricLockActive ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {biometricNotice && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-medium text-emerald-800">
                {biometricNotice}
              </div>
            )}

            {biometricError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-medium text-rose-700">
                {biometricError}
              </div>
            )}

            {/* Lock On Resume Toggle */}
            <div className="flex items-center justify-between gap-4 rounded-xl border border-slate-200/80 bg-white px-3.5 py-3">
              <div className="min-w-0 space-y-0.5">
                <div className="text-xs font-semibold text-slate-900">
                  Lock when returning to app
                </div>
                <p className="text-[11px] text-slate-500">
                  Re-lock automatically after switching away from the PWA.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={biometricLockOnResume}
                disabled={isSaving}
                onClick={handleToggleLockOnResume}
                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none ${
                  biometricLockOnResume ? '' : 'bg-slate-300'
                }`}
                style={
                  biometricLockOnResume
                    ? { backgroundColor: 'var(--app-accent)' }
                    : undefined
                }
              >
                <span
                  className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${
                    biometricLockOnResume ? 'translate-x-4' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {/* Credential Actions & Backup Passcode */}
            <div className="flex flex-wrap items-center gap-2">
              {biometricDevice.credentialId && (
                <button
                  type="button"
                  disabled={isEnrollingBiometric}
                  onClick={handleReEnrollBiometric}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  {isEnrollingBiometric ? 'Verifying...' : 'Re-verify Biometrics'}
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setShowPinSetup((prev) => !prev);
                  setBiometricError(null);
                }}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                {biometricDevice.passcodeHash
                  ? 'Change Backup Passcode'
                  : 'Set Backup Passcode'}
              </button>

              {biometricDevice.passcodeHash && (
                <button
                  type="button"
                  onClick={handleRemoveBackupPasscode}
                  className="rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50"
                >
                  Remove Passcode
                </button>
              )}

              {isBiometricLockActive && onLockAppNow && (
                <button
                  type="button"
                  onClick={onLockAppNow}
                  className="ml-auto rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  Lock App Now
                </button>
              )}
            </div>

            {showPinSetup && (
              <form
                onSubmit={handleSaveBackupPasscode}
                className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-3"
              >
                <div className="text-xs font-semibold text-slate-900">
                  Backup Passcode (4–6 digits)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="password"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength={6}
                    value={backupPinInput}
                    onChange={(e) =>
                      setBackupPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))
                    }
                    placeholder="Enter 4–6 digit passcode"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-500 focus:outline-none"
                  />
                  <input
                    type="password"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength={6}
                    value={backupPinConfirm}
                    onChange={(e) =>
                      setBackupPinConfirm(e.target.value.replace(/\D/g, '').slice(0, 6))
                    }
                    placeholder="Confirm passcode"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-slate-500 focus:outline-none"
                  />
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowPinSetup(false);
                      setBackupPinInput('');
                      setBackupPinConfirm('');
                    }}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingPin || backupPinInput.length < 4}
                    className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {isSavingPin ? 'Saving...' : 'Save Passcode'}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>

      {/* Collapsible Version Control Release Log */}
      <div className="rounded-xl border border-slate-200/90 bg-white p-4 sm:p-5">
        <div
          onClick={() => setIsVersionLogCollapsed((prev) => !prev)}
          className={`flex items-center justify-between gap-3 cursor-pointer select-none ${
            isVersionLogCollapsed ? '' : 'border-b border-slate-100 pb-3.5 mb-4'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <h2 className="font-display text-base font-semibold text-slate-900 break-words">
              Version Control
            </h2>
            <span className="rounded-md bg-slate-900 px-2 py-0.5 font-mono text-xs font-semibold text-white shrink-0">
              v{APP_VERSION}
            </span>
          </div>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setIsVersionLogCollapsed((prev) => !prev);
            }}
            className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 shrink-0"
          >
            <span>{isVersionLogCollapsed ? 'Expand' : 'Collapse'}</span>
            <svg
              className={`h-3.5 w-3.5 text-slate-500 transition-transform ${
                isVersionLogCollapsed ? '' : 'rotate-180'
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

        {!isVersionLogCollapsed && (
          <div className="divide-y divide-slate-100">
            {VERSION_RELEASE_LOG.map((entry, idx) => (
              <div key={entry.version} className="py-2.5 first:pt-0 last:pb-0 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold text-slate-900">
                      v{entry.version}
                    </span>
                    {idx === 0 && (
                      <span
                        className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
                        style={{
                          backgroundColor: 'var(--app-accent-soft)',
                          color: 'var(--app-accent-text)',
                        }}
                      >
                        Current Release
                      </span>
                    )}
                  </div>
                  <span className="font-mono text-[11px] text-slate-400">
                    {formatDateDDMMYYYY(entry.date)}
                  </span>
                </div>
                <p className="text-xs text-slate-600 break-words">{entry.summary}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Categorized Mobile-Friendly Icon Picker Pop-Up */}
      {iconPickerModal && (
        <IconPickerModal
          isOpen={Boolean(iconPickerModal)}
          title={iconPickerModal.title}
          subtitle={iconPickerModal.subtitle}
          selectedIconKey={iconPickerModal.selectedIconKey}
          accentColor={iconPickerModal.accentColor}
          onSelect={iconPickerModal.onSelect}
          onClose={() => setIconPickerModal(null)}
        />
      )}
    </div>
  );
};
