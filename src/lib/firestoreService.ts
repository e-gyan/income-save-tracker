/**
 * Firestore Data Access Layer with Real-Time Subscriptions,
 * Audit Revision Logging, and Error Handling.
 */

import {
  collection,
  doc,
  getDocs,
  getDoc,
  getDocFromServer,
  setDoc,
  deleteDoc,
  writeBatch,
  query,
  orderBy,
  onSnapshot,
  waitForPendingWrites,
} from 'firebase/firestore';
import { db, auth, handleFirestoreError, isFirestoreOffline, OperationType } from './firebase.ts';
import { maskAccountNumber } from './piiRedaction.ts';
import {
  UserSettings,
  IncomeReceipt,
  IncomeDeductionItem,
  FlexibleExpense,
  RevisionEntry,
  FinancialAccount,
  AccountTransfer,
  FinancialBudget,
} from '../types/finance.ts';
import {
  DEFAULT_USER_SETTINGS,
  DEFAULT_FINANCIAL_ACCOUNTS,
  LEGACY_SEEDED_CUT_IDS,
  LEGACY_PREDEFINED_ACCOUNT_TYPES,
  LEGACY_PREDEFINED_INCOME_SOURCES,
  LEGACY_PREDEFINED_INCOME_ORIGINS,
  LEGACY_PREDEFINED_INCOME_CATEGORIES,
  resolveIntuitiveSubcategoryColor,
} from './calculations.ts';
import {
  getPersistedColorTheme,
  setPersistedColorTheme,
  getPersistedThemeMode,
  setPersistedThemeMode,
  getPersistedAccountingFiguresEnabled,
  getPersistedPositiveFigureColor,
  getPersistedNegativeFigureColor,
  applyAccountingFigureColorsToDocument,
} from './colorThemes.ts';
import { sortRecordsByArrivalTime } from './dateFilters.ts';

function stripLegacyPredefinedList(
  rawList: unknown,
  legacySet: Set<string>
): string[] {
  if (!Array.isArray(rawList)) return [];
  const cleaned = rawList
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean);
  // If every item in the stored array came from the old predefined seed list, clear it
  if (cleaned.length > 0 && cleaned.every((item) => legacySet.has(item))) {
    return [];
  }
  return cleaned.filter((item) => !legacySet.has(item));
}

const LOCAL_STORAGE_KEY_PREFIX = 'iaft_local_';

/**
 * User-scoped storage helpers so signed-in user data remains attached to their authenticated UID
 * and is never mixed with unauthenticated guest/local ledger data.
 */
export function getLocalData<T>(key: string, defaultValue: T, userId = 'guest_user'): T {
  try {
    const scopedKey = `${LOCAL_STORAGE_KEY_PREFIX}${userId}_${key}`;
    const raw = localStorage.getItem(scopedKey);
    if (!raw) return defaultValue;
    return JSON.parse(raw);
  } catch {
    return defaultValue;
  }
}

const localWriteTimers = new Map<string, number>();
const pendingLocalPayloads = new Map<string, unknown>();

function flushSingleLocalWrite(scopedKey: string): void {
  const timer = localWriteTimers.get(scopedKey);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    localWriteTimers.delete(scopedKey);
  }
  if (!pendingLocalPayloads.has(scopedKey)) return;
  const payload = pendingLocalPayloads.get(scopedKey);
  pendingLocalPayloads.delete(scopedKey);
  try {
    localStorage.setItem(scopedKey, JSON.stringify(payload));
  } catch (err) {
    console.error('Local storage write failed:', err);
  }
}

export function flushPendingLocalWrites(): void {
  for (const key of Array.from(pendingLocalPayloads.keys())) {
    flushSingleLocalWrite(key);
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    flushPendingLocalWrites();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushPendingLocalWrites();
    }
  });
}

export function setLocalData<T>(key: string, value: T, userId = 'guest_user'): void {
  const scopedKey = `${LOCAL_STORAGE_KEY_PREFIX}${userId}_${key}`;
  if (typeof window === 'undefined') {
    try {
      localStorage.setItem(scopedKey, JSON.stringify(value));
    } catch (err) {
      console.error('Local storage write failed:', err);
    }
    return;
  }

  // Coalesce high-frequency writes for large datasets so main thread remains responsive
  pendingLocalPayloads.set(scopedKey, value);
  const existingTimer = localWriteTimers.get(scopedKey);
  if (existingTimer !== undefined) {
    window.clearTimeout(existingTimer);
  }
  const delay = Array.isArray(value) && value.length > 80 ? 180 : 40;
  const timerId = window.setTimeout(() => {
    flushSingleLocalWrite(scopedKey);
  }, delay);
  localWriteTimers.set(scopedKey, timerId);
}

export interface AuthenticatedCloudSnapshot {
  userId: string;
  settings?: UserSettings;
  accounts?: FinancialAccount[];
  incomes?: IncomeReceipt[];
  expenses?: FlexibleExpense[];
  transfers?: AccountTransfer[];
  budgets?: FinancialBudget[];
  revisions?: RevisionEntry[];
  updatedAt?: string;
}

const cloudSnapshotSyncTimers = new Map<string, number>();
const pendingCloudSnapshots = new Map<string, Partial<AuthenticatedCloudSnapshot>>();

async function getAuthenticatedRequestHeaders(
  baseHeaders: Record<string, string> = {}
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...baseHeaders };
  try {
    const user = auth.currentUser;
    if (user) {
      const idToken = await user.getIdToken();
      if (idToken) {
        headers.Authorization = `Bearer ${idToken}`;
      }
    }
  } catch {
    // Non-blocking fallback when token cannot be refreshed offline
  }
  return headers;
}

export async function syncAuthenticatedCloudSnapshotToBackend(
  userId: string,
  partialSnapshot: Partial<AuthenticatedCloudSnapshot>,
  immediate = false
): Promise<void> {
  if (!userId || userId === 'default_user' || userId === 'guest_user') return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;

  const merged: Partial<AuthenticatedCloudSnapshot> = {
    ...(pendingCloudSnapshots.get(userId) || {}),
    ...partialSnapshot,
  };
  pendingCloudSnapshots.set(userId, merged);

  const existingTimer = cloudSnapshotSyncTimers.get(userId);
  if (existingTimer !== undefined) {
    window.clearTimeout(existingTimer);
    cloudSnapshotSyncTimers.delete(userId);
  }

  const execute = async () => {
    const payload = pendingCloudSnapshots.get(userId);
    pendingCloudSnapshots.delete(userId);
    if (!payload) return;
    try {
      const headers = await getAuthenticatedRequestHeaders({
        'Content-Type': 'application/json',
      });
      if (!headers.Authorization) return;
      await fetch(`/api/session/cloud-snapshot/${encodeURIComponent(userId)}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
    } catch {
      // Non-blocking background sync
    }
  };

  if (immediate || typeof window === 'undefined') {
    await execute();
    return;
  }

  const timerId = window.setTimeout(() => {
    cloudSnapshotSyncTimers.delete(userId);
    void execute();
  }, 320);
  cloudSnapshotSyncTimers.set(userId, timerId);
}

export async function hydrateAuthenticatedCloudSnapshotFromBackend(
  userId: string
): Promise<AuthenticatedCloudSnapshot | null> {
  if (!userId || userId === 'default_user' || userId === 'guest_user') return null;
  try {
    const headers = await getAuthenticatedRequestHeaders({
      Accept: 'application/json',
    });
    if (!headers.Authorization) return null;
    const res = await fetch(
      `/api/session/cloud-snapshot/${encodeURIComponent(userId)}`,
      { headers }
    );
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.success && data?.snapshot) {
      return data.snapshot as AuthenticatedCloudSnapshot;
    }
  } catch {
    // Ignore when offline
  }
  return null;
}

/**
 * Clears guest / unscoped local data on sign-out so all records remain attached only to signed-in accounts.
 */
export function clearUnassignedLocalData(): void {
  try {
    const keysToRemove = [
      'incomes',
      'expenses',
      'transfers',
      'revisions',
      'accounts',
      'budgets',
      'settings',
    ];
    for (const k of keysToRemove) {
      localStorage.removeItem(`${LOCAL_STORAGE_KEY_PREFIX}${k}`);
      localStorage.removeItem(`${LOCAL_STORAGE_KEY_PREFIX}guest_user_${k}`);
      localStorage.removeItem(`${LOCAL_STORAGE_KEY_PREFIX}default_user_${k}`);
    }
  } catch {
    // ignore storage errors
  }
}

/**
 * Cancels pending local cache timers and wipes cached ledger PII from localStorage
 * and sessionStorage on sign-out so shared devices never retain plaintext records.
 */
export function clearAllSensitiveLocalCaches(): void {
  try {
    for (const timerId of localWriteTimers.values()) {
      if (typeof window !== 'undefined') window.clearTimeout(timerId);
    }
    localWriteTimers.clear();
    pendingLocalPayloads.clear();

    for (const timerId of cloudSnapshotSyncTimers.values()) {
      if (typeof window !== 'undefined') window.clearTimeout(timerId);
    }
    cloudSnapshotSyncTimers.clear();
    pendingCloudSnapshots.clear();

    if (typeof localStorage !== 'undefined') {
      const keysToDelete: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (
          key &&
          (key.startsWith(LOCAL_STORAGE_KEY_PREFIX) ||
            key.startsWith('savenknow_nav_state_') ||
            key.startsWith('savenknow_workflow_state_'))
        ) {
          keysToDelete.push(key);
        }
      }
      for (const key of keysToDelete) {
        localStorage.removeItem(key);
      }
    }

    if (typeof sessionStorage !== 'undefined') {
      const sessionKeys: string[] = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (key && key.startsWith('savenknow_')) {
          sessionKeys.push(key);
        }
      }
      for (const key of sessionKeys) {
        sessionStorage.removeItem(key);
      }
    }
  } catch {
    // ignore storage errors
  }
}

// ==================== SETTINGS ====================

function hydrateUserSettingsFromDocData(userId: string, data: Record<string, any>): UserSettings {
  const resolvedThemeMode = data.themeMode || getPersistedThemeMode();
  const resolvedColorTheme = data.colorTheme || getPersistedColorTheme();
  const resolvedAccountingEnabled =
    data.accountingFigureColorsEnabled !== undefined
      ? Boolean(data.accountingFigureColorsEnabled)
      : getPersistedAccountingFiguresEnabled();
  const resolvedPositiveColor =
    data.positiveFigureColor || getPersistedPositiveFigureColor();
  const resolvedNegativeColor =
    data.negativeFigureColor || getPersistedNegativeFigureColor();

  setPersistedThemeMode(resolvedThemeMode);
  setPersistedColorTheme(resolvedColorTheme);
  applyAccountingFigureColorsToDocument({
    enabled: resolvedAccountingEnabled,
    positiveColor: resolvedPositiveColor,
    negativeColor: resolvedNegativeColor,
  });

  const rawCuts = data.customCuts ? JSON.parse(data.customCuts) : [];
  const userDefinedCuts = Array.isArray(rawCuts)
    ? rawCuts.filter((c: any) => c && !LEGACY_SEEDED_CUT_IDS.has(c.id))
    : [];

  const parsedIncomeCategories = data.incomeCategories
    ? stripLegacyPredefinedList(
        JSON.parse(data.incomeCategories),
        LEGACY_PREDEFINED_INCOME_CATEGORIES
      )
    : [];
  const parsedIncomeSources = data.incomeSources
    ? stripLegacyPredefinedList(
        JSON.parse(data.incomeSources),
        LEGACY_PREDEFINED_INCOME_SOURCES
      )
    : [];
  const parsedIncomeOrigins = data.incomeOrigins
    ? stripLegacyPredefinedList(
        JSON.parse(data.incomeOrigins),
        LEGACY_PREDEFINED_INCOME_ORIGINS
      )
    : [];
  const parsedAccountTypes = data.accountTypes
    ? stripLegacyPredefinedList(
        JSON.parse(data.accountTypes),
        LEGACY_PREDEFINED_ACCOUNT_TYPES
      )
    : [];

  return {
    userId,
    currency: data.currency || 'GHS',
    totalsCurrencyMode: data.totalsCurrencyMode === 'original' ? 'original' : 'base',
    fxRateSource: data.fxRateSource === 'bog' ? 'bog' : 'market',
    themeMode: resolvedThemeMode,
    colorTheme: resolvedColorTheme,
    accountingFigureColorsEnabled: resolvedAccountingEnabled,
    positiveFigureColor: resolvedPositiveColor,
    negativeFigureColor: resolvedNegativeColor,
    subscriptionFee: Number(data.subscriptionFee ?? 0),
    dataBundleFee: Number(data.dataBundleFee ?? 0),
    projectBuildingsRate: Number(data.projectBuildingsRate ?? 0),
    customCuts: userDefinedCuts,
    savingsBuckets: data.savingsBuckets ? JSON.parse(data.savingsBuckets) : DEFAULT_USER_SETTINGS.savingsBuckets,
    quarterlyRates: data.quarterlyRates ? JSON.parse(data.quarterlyRates) : DEFAULT_USER_SETTINGS.quarterlyRates,
    incomeCategories: parsedIncomeCategories,
    incomeSources: parsedIncomeSources,
    incomeOrigins: parsedIncomeOrigins,
    incomeSourceIcons: data.incomeSourceIcons ? JSON.parse(data.incomeSourceIcons) : {},
    incomeOriginIcons: data.incomeOriginIcons ? JSON.parse(data.incomeOriginIcons) : {},
    expenseCategories: data.expenseCategories ? JSON.parse(data.expenseCategories) : [],
    expenseCategoryPreferences: data.expenseCategoryPreferences ? JSON.parse(data.expenseCategoryPreferences) : [],
    vaultCustodianAccounts: data.vaultCustodianAccounts ? JSON.parse(data.vaultCustodianAccounts) : {},
    accountTypes: parsedAccountTypes,
    defaultAccountId: data.defaultAccountId || DEFAULT_USER_SETTINGS.defaultAccountId,
    askNetIncomeTransfer:
      data.askNetIncomeTransfer !== undefined
        ? Boolean(data.askNetIncomeTransfer)
        : DEFAULT_USER_SETTINGS.askNetIncomeTransfer,
    defaultNetIncomeAccountId:
      data.defaultNetIncomeAccountId !== undefined
        ? String(data.defaultNetIncomeAccountId)
        : DEFAULT_USER_SETTINGS.defaultNetIncomeAccountId,
    autoDebitSavingsVaults:
      data.autoDebitSavingsVaults !== undefined
        ? Boolean(data.autoDebitSavingsVaults)
        : DEFAULT_USER_SETTINGS.autoDebitSavingsVaults,
    biometricLockEnabled: Boolean(data.biometricLockEnabled),
    biometricLockOnResume:
      data.biometricLockOnResume !== undefined
        ? Boolean(data.biometricLockOnResume)
        : true,
    updatedAt: data.updatedAt || new Date().toISOString(),
  };
}

/**
 * Real-time subscription to UserSettings so changes made on one device (categories, icons,
 * FX provider, vault rates, deductions, currency) reflect immediately on every signed-in device.
 */
export function subscribeToUserSettings(
  userId: string,
  onData: (settings: UserSettings) => void,
  onError?: (err: Error) => void
) {
  const path = `users/${userId}/settings/config`;
  const ref = doc(db, 'users', userId, 'settings', 'config');

  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) return;
      try {
        const hydrated = hydrateUserSettingsFromDocData(userId, snap.data());
        setLocalData('settings', hydrated, userId);
        onData(hydrated);
      } catch (err: any) {
        console.warn(`Error parsing live settings snapshot on ${path}:`, err?.message || err);
      }
    },
    (error) => {
      if (isFirestoreOffline(error)) {
        if (onError) onError(error);
        return;
      }
      if (onError) onError(error);
      handleFirestoreError(error, OperationType.GET, path);
    }
  );
}

/**
 * Forces a lightweight server-truth check when a device resumes from background or reconnects,
 * ensuring pending local writes flush and Firestore remains the single source of truth.
 */
export async function forceRefreshSettingsFromServer(
  userId: string
): Promise<UserSettings | null> {
  if (!userId || userId === 'guest_user' || userId === 'default_user') return null;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null;
  try {
    await Promise.race([
      waitForPendingWrites(db),
      new Promise<void>((resolve) => setTimeout(resolve, 2500)),
    ]);
    const snap = await getDocFromServer(doc(db, 'users', userId, 'settings', 'config'));
    if (snap.exists()) {
      const hydrated = hydrateUserSettingsFromDocData(userId, snap.data());
      setLocalData('settings', hydrated, userId);
      return hydrated;
    }
  } catch {
    // Non-blocking fallback when offline or behind restricted proxy
  }
  return null;
}

export async function fetchUserSettings(userId: string): Promise<UserSettings> {
  const path = `users/${userId}/settings/config`;
  try {
    const snap = await getDoc(doc(db, 'users', userId, 'settings', 'config'));
    if (snap.exists()) {
      const result = hydrateUserSettingsFromDocData(userId, snap.data());
      setLocalData('settings', result, userId);
      syncAuthenticatedCloudSnapshotToBackend(userId, { settings: result });
      return result;
    }
    const cachedForUser = getLocalData<UserSettings | null>('settings', null, userId);
    if (cachedForUser) {
      return cachedForUser;
    }
    return {
      ...DEFAULT_USER_SETTINGS,
      userId,
      themeMode: getPersistedThemeMode(),
      colorTheme: getPersistedColorTheme(),
      accountingFigureColorsEnabled: getPersistedAccountingFiguresEnabled(),
      positiveFigureColor: getPersistedPositiveFigureColor(),
      negativeFigureColor: getPersistedNegativeFigureColor(),
      customCuts: [],
    };
  } catch (error: any) {
    if (isFirestoreOffline(error)) {
      console.warn(`Firestore getDoc offline/unreachable on ${path}, using cached user cloud settings:`, error?.message || error);
      const local = getLocalData<UserSettings>(
        'settings',
        {
          ...DEFAULT_USER_SETTINGS,
          userId,
          themeMode: getPersistedThemeMode(),
          colorTheme: getPersistedColorTheme(),
          accountingFigureColorsEnabled: getPersistedAccountingFiguresEnabled(),
          positiveFigureColor: getPersistedPositiveFigureColor(),
          negativeFigureColor: getPersistedNegativeFigureColor(),
          customCuts: [],
        },
        userId
      );
      return {
        ...local,
        totalsCurrencyMode: local.totalsCurrencyMode === 'original' ? 'original' : 'base',
        fxRateSource: local.fxRateSource === 'bog' ? 'bog' : 'market',
        themeMode: local.themeMode || getPersistedThemeMode(),
        colorTheme: local.colorTheme || getPersistedColorTheme(),
        accountingFigureColorsEnabled:
          local.accountingFigureColorsEnabled !== undefined
            ? Boolean(local.accountingFigureColorsEnabled)
            : getPersistedAccountingFiguresEnabled(),
        positiveFigureColor:
          local.positiveFigureColor || getPersistedPositiveFigureColor(),
        negativeFigureColor:
          local.negativeFigureColor || getPersistedNegativeFigureColor(),
        incomeCategories: stripLegacyPredefinedList(
          local.incomeCategories,
          LEGACY_PREDEFINED_INCOME_CATEGORIES
        ),
        incomeSources: stripLegacyPredefinedList(
          local.incomeSources,
          LEGACY_PREDEFINED_INCOME_SOURCES
        ),
        incomeOrigins: stripLegacyPredefinedList(
          local.incomeOrigins,
          LEGACY_PREDEFINED_INCOME_ORIGINS
        ),
        accountTypes: stripLegacyPredefinedList(
          local.accountTypes,
          LEGACY_PREDEFINED_ACCOUNT_TYPES
        ),
        customCuts: (local.customCuts || []).filter(
          (c) => !LEGACY_SEEDED_CUT_IDS.has(c.id)
        ),
      };
    }
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveUserSettings(userId: string, settings: UserSettings): Promise<void> {
  const path = `users/${userId}/settings/config`;
  const resolvedThemeMode = settings.themeMode || getPersistedThemeMode();
  const resolvedColorTheme = settings.colorTheme || getPersistedColorTheme();
  const resolvedAccountingEnabled =
    settings.accountingFigureColorsEnabled !== undefined
      ? Boolean(settings.accountingFigureColorsEnabled)
      : getPersistedAccountingFiguresEnabled();
  const resolvedPositiveColor =
    settings.positiveFigureColor || getPersistedPositiveFigureColor();
  const resolvedNegativeColor =
    settings.negativeFigureColor || getPersistedNegativeFigureColor();

  setPersistedThemeMode(resolvedThemeMode);
  setPersistedColorTheme(resolvedColorTheme);
  applyAccountingFigureColorsToDocument({
    enabled: resolvedAccountingEnabled,
    positiveColor: resolvedPositiveColor,
    negativeColor: resolvedNegativeColor,
  });

  const cleanedCuts = (settings.customCuts || []).filter(
    (c) => !LEGACY_SEEDED_CUT_IDS.has(c.id)
  );

  setLocalData('settings', settings, userId);
  syncAuthenticatedCloudSnapshotToBackend(userId, { settings });

  try {
    const docData: any = {
      userId,
      currency: settings.currency,
      totalsCurrencyMode: settings.totalsCurrencyMode === 'original' ? 'original' : 'base',
      fxRateSource: settings.fxRateSource === 'bog' ? 'bog' : 'market',
      themeMode: resolvedThemeMode,
      colorTheme: resolvedColorTheme,
      accountingFigureColorsEnabled: resolvedAccountingEnabled,
      positiveFigureColor: resolvedPositiveColor,
      negativeFigureColor: resolvedNegativeColor,
      subscriptionFee: settings.subscriptionFee ?? 0,
      dataBundleFee: settings.dataBundleFee ?? 0,
      projectBuildingsRate: settings.projectBuildingsRate ?? 0,
      customCuts: JSON.stringify(cleanedCuts),
      savingsBuckets: JSON.stringify(settings.savingsBuckets || []),
      quarterlyRates: JSON.stringify(settings.quarterlyRates || {}),
      incomeCategories: JSON.stringify(settings.incomeCategories ?? DEFAULT_USER_SETTINGS.incomeCategories ?? []),
      incomeSources: JSON.stringify(settings.incomeSources ?? DEFAULT_USER_SETTINGS.incomeSources ?? []),
      incomeOrigins: JSON.stringify(settings.incomeOrigins ?? DEFAULT_USER_SETTINGS.incomeOrigins ?? []),
      incomeSourceIcons: JSON.stringify(settings.incomeSourceIcons ?? {}).slice(0, 4900),
      incomeOriginIcons: JSON.stringify(settings.incomeOriginIcons ?? {}).slice(0, 4900),
      expenseCategories: JSON.stringify(settings.expenseCategories ?? []),
      expenseCategoryPreferences: JSON.stringify(settings.expenseCategoryPreferences ?? []),
      vaultCustodianAccounts: JSON.stringify(settings.vaultCustodianAccounts ?? {}),
      accountTypes: JSON.stringify(settings.accountTypes ?? DEFAULT_USER_SETTINGS.accountTypes ?? []),
      askNetIncomeTransfer: settings.askNetIncomeTransfer !== false,
      defaultNetIncomeAccountId: String(settings.defaultNetIncomeAccountId || '').slice(0, 128),
      autoDebitSavingsVaults: Boolean(settings.autoDebitSavingsVaults),
      biometricLockEnabled: Boolean(settings.biometricLockEnabled),
      biometricLockOnResume: settings.biometricLockOnResume !== false,
      updatedAt: new Date().toISOString(),
    };
    if (settings.defaultAccountId) {
      docData.defaultAccountId = settings.defaultAccountId;
    }
    await setDoc(doc(db, 'users', userId, 'settings', 'config'), docData);
  } catch (error) {
    if (isFirestoreOffline(error)) {
      console.warn(`Firestore saveUserSettings offline on ${path}, queued in cloud cache:`, (error as any)?.message || error);
      return;
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// ==================== INCOMES ====================

export function subscribeToIncomes(
  userId: string,
  onData: (incomes: IncomeReceipt[]) => void,
  onError?: (err: Error) => void
) {
  const path = `users/${userId}/incomes`;
  const q = query(collection(db, 'users', userId, 'incomes'), orderBy('date', 'desc'));

  return onSnapshot(
    q,
    (snapshot) => {
      const items: IncomeReceipt[] = [];
      snapshot.forEach((d) => {
        const item = d.data();
        let parsedDeductions: IncomeDeductionItem[] | undefined = undefined;
        if (item.allocatedDeductionsJson) {
          try {
            parsedDeductions = JSON.parse(item.allocatedDeductionsJson);
          } catch {
            parsedDeductions = undefined;
          }
        }
        items.push({
          id: d.id,
          userId,
          date: item.date,
          clientOrSource: item.clientOrSource,
          category: item.category || 'General',
          currency: item.currency || undefined,
          originalGrossAmount:
            item.originalGrossAmount !== undefined
              ? Math.round(Number(item.originalGrossAmount || 0) * 100) / 100
              : undefined,
          exchangeRate:
            item.exchangeRate !== undefined
              ? Math.round(Number(item.exchangeRate || 1) * 100) / 100
              : undefined,
          grossAmount: Math.round(Number(item.grossAmount || 0) * 100) / 100,
          quarter: item.quarter || 'Q1',
          savingsRate: item.savingsRate !== undefined ? Number(item.savingsRate) : 0,
          accountId: item.accountId || '',
          netTransferredToAccountId: item.netTransferredToAccountId || undefined,
          receiptId: item.receiptId || '',
          notes: item.notes || '',
          allocatedDeductions: parsedDeductions,
          allowSubscription: item.allowSubscription !== undefined ? Boolean(item.allowSubscription) : false,
          allowData: item.allowData !== undefined ? Boolean(item.allowData) : false,
          allowProjects: item.allowProjects !== undefined ? Boolean(item.allowProjects) : false,
          allowPartnership: item.allowPartnership !== undefined ? Boolean(item.allowPartnership) : true,
          createdAt: item.createdAt || new Date().toISOString(),
          updatedAt: item.updatedAt || new Date().toISOString(),
        });
      });
      onData(sortRecordsByArrivalTime(items));
    },
    (error) => {
      if (isFirestoreOffline(error)) {
        console.warn(`Firestore subscription offline on ${path}:`, error?.message || error);
        if (onError) onError(error);
        return;
      }
      if (onError) onError(error);
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function saveIncomeReceipt(userId: string, receipt: IncomeReceipt): Promise<void> {
  const path = `users/${userId}/incomes/${receipt.id}`;
  try {
    const docData: any = {
      userId,
      date: String(receipt.date || '').slice(0, 30),
      clientOrSource: String(receipt.clientOrSource || '').slice(0, 200),
      category: String(receipt.category || 'General').slice(0, 100),
      grossAmount: Math.round(Number(receipt.grossAmount || 0) * 100) / 100,
      receiptId: String(receipt.receiptId || '').slice(0, 100),
      notes: String(receipt.notes || '').slice(0, 1000),
      quarter: String(receipt.quarter || 'Q1').slice(0, 10),
      savingsRate: Math.min(100, Math.max(0, Number(receipt.savingsRate ?? 0))),
      accountId: String(receipt.accountId || '').slice(0, 128),
      allocatedDeductionsJson: JSON.stringify(receipt.allocatedDeductions || []).slice(0, 49000),
      createdAt: receipt.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    if (receipt.currency) {
      docData.currency = String(receipt.currency).slice(0, 10);
    }
    if (receipt.originalGrossAmount !== undefined) {
      docData.originalGrossAmount =
        Math.round(Number(receipt.originalGrossAmount || 0) * 100) / 100;
    }
    if (receipt.exchangeRate !== undefined) {
      docData.exchangeRate =
        Math.round(Number(receipt.exchangeRate || 1) * 100) / 100;
    }
    if (receipt.netTransferredToAccountId) {
      docData.netTransferredToAccountId = String(receipt.netTransferredToAccountId).slice(0, 128);
    }

    await setDoc(doc(db, 'users', userId, 'incomes', receipt.id), docData);
  } catch (error) {
    if (isFirestoreOffline(error)) {
      console.warn(`Firestore write offline on ${path}:`, (error as any)?.message || error);
      return;
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteIncomeReceipt(userId: string, receiptId: string): Promise<void> {
  const path = `users/${userId}/incomes/${receiptId}`;
  try {
    await deleteDoc(doc(db, 'users', userId, 'incomes', receiptId));
  } catch (error) {
    if (isFirestoreOffline(error)) {
      console.warn(`Firestore delete offline on ${path}:`, (error as any)?.message || error);
      return;
    }
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ==================== FLEXIBLE EXPENSES ====================

export function subscribeToFlexibleExpenses(
  userId: string,
  onData: (expenses: FlexibleExpense[]) => void
) {
  const path = `users/${userId}/flexible_expenses`;
  const q = query(collection(db, 'users', userId, 'flexible_expenses'), orderBy('date', 'desc'));

  return onSnapshot(
    q,
    (snapshot) => {
      const items: FlexibleExpense[] = [];
      snapshot.forEach((d) => {
        const item = d.data();
        items.push({
          id: d.id,
          userId,
          date: item.date,
          batchId: item.batchId || undefined,
          incomeReceiptId: item.incomeReceiptId || '',
          accountId: item.accountId || '',
          recipient: item.recipient || '',
          category: item.category || 'Uncategorized',
          subcategory: item.subcategory || '',
          subcategoryColor:
            item.subcategoryColor ||
            resolveIntuitiveSubcategoryColor(item.subcategory, item.category),
          description: item.description || '',
          notes: item.notes || item.description || '',
          currency: item.currency || undefined,
          originalAmount:
            item.originalAmount !== undefined
              ? Math.round(Number(item.originalAmount || 0) * 100) / 100
              : undefined,
          exchangeRate:
            item.exchangeRate !== undefined
              ? Math.round(Number(item.exchangeRate || 1) * 100) / 100
              : undefined,
          amount: Math.round(Number(item.amount || 0) * 100) / 100,
          vaultAction:
            item.vaultAction === 'credit'
              ? 'credit'
              : item.vaultAction === 'debit'
              ? 'debit'
              : undefined,
          linkedExpenseId: item.linkedExpenseId || undefined,
          createdAt: item.createdAt || new Date().toISOString(),
        });
      });
      onData(sortRecordsByArrivalTime(items));
    },
    (error) => {
      if (isFirestoreOffline(error)) {
        console.warn(`Firestore subscription offline on ${path}:`, error?.message || error);
        return;
      }
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function saveFlexibleExpense(userId: string, expense: FlexibleExpense): Promise<void> {
  const path = `users/${userId}/flexible_expenses/${expense.id}`;
  try {
    const docData: any = {
      userId,
      date: String(expense.date || '').slice(0, 30),
      category: String(expense.category || 'Uncategorized').slice(0, 100),
      amount: Math.max(0, Number(expense.amount || 0)),
      createdAt: expense.createdAt || new Date().toISOString(),
    };
    const descVal = expense.notes || expense.description || expense.recipient || '';
    if (descVal) docData.description = String(descVal).slice(0, 250);
    if (expense.notes) docData.notes = String(expense.notes).slice(0, 250);
    if (expense.recipient) docData.recipient = String(expense.recipient).slice(0, 150);
    if (expense.subcategory) {
      docData.subcategory = String(expense.subcategory).slice(0, 100);
      const resolvedSubColor =
        expense.subcategoryColor ||
        resolveIntuitiveSubcategoryColor(expense.subcategory, expense.category);
      if (resolvedSubColor) {
        docData.subcategoryColor = String(resolvedSubColor).slice(0, 30);
      }
    } else if (expense.subcategoryColor) {
      docData.subcategoryColor = String(expense.subcategoryColor).slice(0, 30);
    }
    if (expense.currency) {
      docData.currency = String(expense.currency).slice(0, 10);
    }
    if (expense.originalAmount !== undefined) {
      docData.originalAmount =
        Math.round(Number(expense.originalAmount || 0) * 100) / 100;
    }
    if (expense.exchangeRate !== undefined) {
      docData.exchangeRate =
        Math.round(Number(expense.exchangeRate || 1) * 100) / 100;
    }
    if (expense.batchId) docData.batchId = String(expense.batchId).slice(0, 128);
    if (expense.incomeReceiptId) docData.incomeReceiptId = String(expense.incomeReceiptId).slice(0, 128);
    if (expense.accountId) docData.accountId = String(expense.accountId).slice(0, 128);
    if (expense.vaultAction === 'debit' || expense.vaultAction === 'credit') {
      docData.vaultAction = expense.vaultAction;
    }
    if (expense.linkedExpenseId) {
      docData.linkedExpenseId = String(expense.linkedExpenseId).slice(0, 128);
    }

    await setDoc(doc(db, 'users', userId, 'flexible_expenses', expense.id), docData);
  } catch (error) {
    if (isFirestoreOffline(error)) {
      console.warn(`Firestore write offline on ${path}:`, (error as any)?.message || error);
      return;
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteFlexibleExpense(userId: string, expenseId: string): Promise<void> {
  const path = `users/${userId}/flexible_expenses/${expenseId}`;
  try {
    await deleteDoc(doc(db, 'users', userId, 'flexible_expenses', expenseId));
  } catch (error) {
    if (isFirestoreOffline(error)) {
      console.warn(`Firestore delete offline on ${path}:`, (error as any)?.message || error);
      return;
    }
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ==================== FINANCIAL ACCOUNTS ====================

export function subscribeToAccounts(
  userId: string,
  onData: (accounts: FinancialAccount[]) => void
) {
  const path = `users/${userId}/accounts`;
  const q = query(collection(db, 'users', userId, 'accounts'));

  return onSnapshot(
    q,
    (snapshot) => {
      if (snapshot.empty) {
        onData(DEFAULT_FINANCIAL_ACCOUNTS);
        (async () => {
          try {
            for (const acc of DEFAULT_FINANCIAL_ACCOUNTS) {
              await saveFinancialAccount(userId, { ...acc, userId });
            }
          } catch (err) {
            console.warn('Initial accounts seeding note:', err);
          }
        })();
        return;
      }
      const items: FinancialAccount[] = [];
      snapshot.forEach((d) => {
        const item = d.data();
        items.push({
          id: d.id,
          userId,
          name: item.name,
          type: item.type,
          institution: item.institution || '',
          accountNumber: item.accountNumber || '',
          currency: item.currency || undefined,
          originalInitialBalance:
            item.originalInitialBalance !== undefined
              ? Math.round(Number(item.originalInitialBalance || 0) * 100) / 100
              : undefined,
          exchangeRate:
            item.exchangeRate !== undefined
              ? Math.round(Number(item.exchangeRate || 1) * 100) / 100
              : undefined,
          isDefaultDeposit: Boolean(item.isDefaultDeposit),
          isVirtual: item.isVirtual !== undefined ? Boolean(item.isVirtual) : undefined,
          initialBalance: Math.round(Number(item.initialBalance || 0) * 100) / 100,
          color: item.color || '#0f172a',
          description: item.description || '',
          linkedSavingsBucketId: item.linkedSavingsBucketId || undefined,
          custodianAccountId: item.custodianAccountId || undefined,
          createdAt: item.createdAt || new Date().toISOString(),
          updatedAt: item.updatedAt || new Date().toISOString(),
        });
      });
      onData(items);
    },
    (error) => {
      if (isFirestoreOffline(error)) {
        console.warn(`Firestore subscription offline on ${path}:`, error?.message || error);
        return;
      }
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function saveFinancialAccount(userId: string, account: FinancialAccount): Promise<void> {
  const path = `users/${userId}/accounts/${account.id}`;
  try {
    const docData: any = {
      userId,
      name: String(account.name || '').slice(0, 100),
      type: String(account.type || 'Operating').slice(0, 100),
      initialBalance: Math.round(Number(account.initialBalance || 0) * 100) / 100,
      createdAt: account.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    if (account.currency) docData.currency = String(account.currency).slice(0, 10);
    if (account.originalInitialBalance !== undefined) {
      docData.originalInitialBalance =
        Math.round(Number(account.originalInitialBalance || 0) * 100) / 100;
    }
    if (account.exchangeRate !== undefined) {
      docData.exchangeRate =
        Math.round(Number(account.exchangeRate || 1) * 100) / 100;
    }
    if (account.institution) docData.institution = String(account.institution).slice(0, 100);
    if (account.accountNumber) {
      const maskedAccNum = maskAccountNumber(account.accountNumber);
      if (maskedAccNum) docData.accountNumber = maskedAccNum.slice(0, 50);
    }
    if (account.isDefaultDeposit !== undefined) docData.isDefaultDeposit = Boolean(account.isDefaultDeposit);
    if (account.isVirtual !== undefined) docData.isVirtual = Boolean(account.isVirtual);
    if (account.color) docData.color = String(account.color).slice(0, 30);
    if (account.description) docData.description = String(account.description).slice(0, 500);
    if (account.linkedSavingsBucketId) docData.linkedSavingsBucketId = String(account.linkedSavingsBucketId).slice(0, 128);
    if (account.custodianAccountId) docData.custodianAccountId = String(account.custodianAccountId).slice(0, 128);

    await setDoc(doc(db, 'users', userId, 'accounts', account.id), docData);
  } catch (error) {
    if (isFirestoreOffline(error)) {
      console.warn(`Firestore write offline on ${path}:`, (error as any)?.message || error);
      return;
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteFinancialAccount(userId: string, accountId: string): Promise<void> {
  const path = `users/${userId}/accounts/${accountId}`;
  try {
    await deleteDoc(doc(db, 'users', userId, 'accounts', accountId));
  } catch (error) {
    if (isFirestoreOffline(error)) {
      console.warn(`Firestore delete offline on ${path}:`, (error as any)?.message || error);
      return;
    }
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ==================== ACCOUNT TRANSFERS ====================

export function subscribeToTransfers(
  userId: string,
  onData: (transfers: AccountTransfer[]) => void
) {
  const path = `users/${userId}/transfers`;
  const q = query(collection(db, 'users', userId, 'transfers'), orderBy('date', 'desc'));

  return onSnapshot(
    q,
    (snapshot) => {
      const items: AccountTransfer[] = [];
      snapshot.forEach((d) => {
        const item = d.data();
        items.push({
          id: d.id,
          userId,
          date: item.date,
          sourceAccountId: item.sourceAccountId,
          destinationAccountId: item.destinationAccountId,
          amount: Math.round(Number(item.amount || 0) * 100) / 100,
          sourceCurrency: item.sourceCurrency || undefined,
          sourceAmount:
            item.sourceAmount !== undefined
              ? Math.round(Number(item.sourceAmount || 0) * 100) / 100
              : undefined,
          destinationCurrency: item.destinationCurrency || undefined,
          destinationAmount:
            item.destinationAmount !== undefined
              ? Math.round(Number(item.destinationAmount || 0) * 100) / 100
              : undefined,
          exchangeRate:
            item.exchangeRate !== undefined
              ? Math.round(Number(item.exchangeRate || 1) * 100) / 100
              : undefined,
          description: item.description || '',
          transferType: item.transferType,
          linkedIncomeId: item.linkedIncomeId || undefined,
          linkedDeductionId: item.linkedDeductionId || undefined,
          createdAt: item.createdAt || new Date().toISOString(),
        });
      });
      onData(sortRecordsByArrivalTime(items));
    },
    (error) => {
      if (isFirestoreOffline(error)) {
        console.warn(`Firestore subscription offline on ${path}:`, error?.message || error);
        return;
      }
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function saveAccountTransfer(userId: string, transfer: AccountTransfer): Promise<void> {
  const path = `users/${userId}/transfers/${transfer.id}`;
  try {
    const docData: any = {
      userId,
      date: transfer.date,
      sourceAccountId: transfer.sourceAccountId,
      destinationAccountId: transfer.destinationAccountId,
      amount: Math.round(Number(transfer.amount || 0) * 100) / 100,
      transferType: transfer.transferType,
      createdAt: transfer.createdAt || new Date().toISOString(),
    };
    if (transfer.sourceCurrency) {
      docData.sourceCurrency = String(transfer.sourceCurrency).slice(0, 10);
    }
    if (transfer.sourceAmount !== undefined) {
      docData.sourceAmount = Math.round(Number(transfer.sourceAmount || 0) * 100) / 100;
    }
    if (transfer.destinationCurrency) {
      docData.destinationCurrency = String(transfer.destinationCurrency).slice(0, 10);
    }
    if (transfer.destinationAmount !== undefined) {
      docData.destinationAmount =
        Math.round(Number(transfer.destinationAmount || 0) * 100) / 100;
    }
    if (transfer.exchangeRate !== undefined) {
      docData.exchangeRate = Math.round(Number(transfer.exchangeRate || 1) * 100) / 100;
    }
    if (transfer.description) docData.description = String(transfer.description).slice(0, 250);
    if (transfer.linkedIncomeId) docData.linkedIncomeId = transfer.linkedIncomeId;
    if (transfer.linkedDeductionId) docData.linkedDeductionId = transfer.linkedDeductionId;

    await setDoc(doc(db, 'users', userId, 'transfers', transfer.id), docData);
  } catch (error) {
    if (isFirestoreOffline(error)) {
      console.warn(`Firestore write offline on ${path}:`, (error as any)?.message || error);
      return;
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteAccountTransfer(userId: string, transferId: string): Promise<void> {
  const path = `users/${userId}/transfers/${transferId}`;
  try {
    await deleteDoc(doc(db, 'users', userId, 'transfers', transferId));
  } catch (error) {
    if (isFirestoreOffline(error)) {
      console.warn(`Firestore delete offline on ${path}:`, (error as any)?.message || error);
      return;
    }
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ==================== REVISIONS (PROGRESSIVE VERSION CONTROL) ====================

export function subscribeToRevisions(
  userId: string,
  onData: (revisions: RevisionEntry[]) => void
) {
  const path = `users/${userId}/revisions`;
  const q = query(collection(db, 'users', userId, 'revisions'), orderBy('versionNumber', 'desc'));

  return onSnapshot(
    q,
    (snapshot) => {
      const items: RevisionEntry[] = [];
      snapshot.forEach((d) => {
        const item = d.data();
        let parsedSemver: string | undefined = item.semanticVersion;
        if (!parsedSemver && item.snapshotData) {
          try {
            const parsed = JSON.parse(item.snapshotData);
            if (parsed && typeof parsed.semanticVersion === 'string') {
              parsedSemver = parsed.semanticVersion;
            }
          } catch {
            // ignore non-json snapshotData
          }
        }
        items.push({
          id: d.id,
          userId,
          versionNumber: Number(item.versionNumber || 1),
          semanticVersion: parsedSemver,
          timestamp: item.timestamp || new Date().toISOString(),
          actionType: item.actionType,
          summary: item.summary,
          snapshotData: item.snapshotData,
        });
      });
      onData(items);
    },
    (error) => {
      if (isFirestoreOffline(error)) {
        console.warn(`Firestore subscription offline on ${path}:`, error?.message || error);
        return;
      }
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function recordRevision(userId: string, revision: RevisionEntry): Promise<void> {
  const path = `users/${userId}/revisions/${revision.id}`;
  try {
    const payloadSnapshot = revision.snapshotData || JSON.stringify({
      semanticVersion: revision.semanticVersion || `1.0.${Math.max(0, (revision.versionNumber || 1) - 1)}`,
    });
    const docData = {
      userId,
      versionNumber: Number(revision.versionNumber || 1),
      actionType: String(revision.actionType || 'update').slice(0, 50),
      summary: String(revision.summary || '').slice(0, 300),
      snapshotData: String(payloadSnapshot).slice(0, 490000),
      timestamp: revision.timestamp || new Date().toISOString(),
    };
    await setDoc(doc(db, 'users', userId, 'revisions', revision.id), docData);
  } catch (error) {
    if (isFirestoreOffline(error)) {
      console.warn(`Firestore write offline on ${path}:`, (error as any)?.message || error);
      return;
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// ==================== FINANCIAL BUDGETS ====================

export function subscribeToBudgets(
  userId: string,
  onData: (budgets: FinancialBudget[]) => void
) {
  const path = `users/${userId}/budgets`;
  const q = query(collection(db, 'users', userId, 'budgets'));

  return onSnapshot(
    q,
    (snapshot) => {
      const items: FinancialBudget[] = [];
      snapshot.forEach((d) => {
        const item = d.data();
        let parsedSubs: string[] = [];
        let parsedCats: string[] = [];
        if (item.subcategoriesJson) {
          try {
            const arr = JSON.parse(item.subcategoriesJson);
            if (Array.isArray(arr)) parsedSubs = arr.map(String).filter(Boolean);
          } catch {
            parsedSubs = [];
          }
        } else if (Array.isArray(item.subcategories)) {
          parsedSubs = item.subcategories.map(String).filter(Boolean);
        }
        if (item.categoriesJson) {
          try {
            const arr = JSON.parse(item.categoriesJson);
            if (Array.isArray(arr)) parsedCats = arr.map(String).filter(Boolean);
          } catch {
            parsedCats = [];
          }
        }
        items.push({
          id: d.id,
          userId,
          name: item.name || 'Budget',
          purposeType: item.purposeType === 'goal' ? 'goal' : 'budget',
          goalCause: item.goalCause || undefined,
          goalSourceType:
            item.goalSourceType === 'savings_only' ||
            item.goalSourceType === 'transfers_only'
              ? item.goalSourceType
              : 'savings_and_transfers',
          periodType:
            item.periodType === 'weekly' ||
            item.periodType === 'yearly' ||
            item.periodType === 'custom'
              ? item.periodType
              : 'monthly',
          customStartDate: item.customStartDate || undefined,
          customEndDate: item.customEndDate || undefined,
          activePeriodStart: item.activePeriodStart || undefined,
          activePeriodEnd: item.activePeriodEnd || undefined,
          autoRecreate:
            item.autoRecreate !== undefined
              ? Boolean(item.autoRecreate)
              : undefined,
          recreateDays:
            item.recreateDays !== undefined && Number.isFinite(Number(item.recreateDays))
              ? Math.max(0, Math.round(Number(item.recreateDays)))
              : undefined,
          parentRecurringBudgetId: item.parentRecurringBudgetId || undefined,
          isArchivedPeriod:
            item.isArchivedPeriod !== undefined
              ? Boolean(item.isArchivedPeriod)
              : undefined,
          isExpiredDisabled:
            item.isExpiredDisabled !== undefined
              ? Boolean(item.isExpiredDisabled)
              : undefined,
          scopeType: item.scopeType === 'multiple' ? 'multiple' : 'single',
          subcategories: parsedSubs,
          categories: parsedCats.length > 0 ? parsedCats : undefined,
          accountId: item.accountId || undefined,
          currency: item.currency || 'GHS',
          amount: Math.round(Number(item.amount || 0) * 100) / 100,
          alertThresholdPercent:
            item.alertThresholdPercent !== undefined
              ? Math.min(100, Math.max(1, Number(item.alertThresholdPercent)))
              : 80,
          color: item.color || undefined,
          notes: item.notes || undefined,
          createdAt: item.createdAt || new Date().toISOString(),
          updatedAt: item.updatedAt || new Date().toISOString(),
        });
      });
      onData(items);
    },
    (error) => {
      if (isFirestoreOffline(error)) {
        console.warn(`Firestore subscription offline on ${path}:`, error?.message || error);
        return;
      }
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function saveFinancialBudget(
  userId: string,
  budget: FinancialBudget
): Promise<void> {
  const path = `users/${userId}/budgets/${budget.id}`;
  try {
    const docData: any = {
      userId,
      name: String(budget.name || 'Budget').slice(0, 150),
      purposeType: budget.purposeType === 'goal' ? 'goal' : 'budget',
      periodType:
        budget.periodType === 'weekly' ||
        budget.periodType === 'yearly' ||
        budget.periodType === 'custom'
          ? budget.periodType
          : 'monthly',
      scopeType: budget.scopeType === 'multiple' ? 'multiple' : 'single',
      subcategoriesJson: JSON.stringify(budget.subcategories || []).slice(0, 9500),
      currency: String(budget.currency || 'GHS').slice(0, 10),
      amount: Math.max(0, Math.round(Number(budget.amount || 0) * 100) / 100),
      alertThresholdPercent: Math.min(
        100,
        Math.max(1, Number(budget.alertThresholdPercent ?? 80))
      ),
      createdAt: budget.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    if (budget.goalCause) {
      docData.goalCause = String(budget.goalCause).slice(0, 200);
    }
    if (budget.goalSourceType) {
      docData.goalSourceType = String(budget.goalSourceType).slice(0, 40);
    }
    if (budget.customStartDate) {
      docData.customStartDate = String(budget.customStartDate).slice(0, 30);
    }
    if (budget.customEndDate) {
      docData.customEndDate = String(budget.customEndDate).slice(0, 30);
    }
    if (budget.activePeriodStart) {
      docData.activePeriodStart = String(budget.activePeriodStart).slice(0, 30);
    }
    if (budget.activePeriodEnd) {
      docData.activePeriodEnd = String(budget.activePeriodEnd).slice(0, 30);
    }
    if (budget.autoRecreate !== undefined) {
      docData.autoRecreate = Boolean(budget.autoRecreate);
    }
    if (budget.recreateDays !== undefined && Number.isFinite(Number(budget.recreateDays))) {
      docData.recreateDays = Math.max(0, Math.round(Number(budget.recreateDays)));
    }
    if (budget.parentRecurringBudgetId) {
      docData.parentRecurringBudgetId = String(budget.parentRecurringBudgetId).slice(0, 128);
    }
    if (budget.isArchivedPeriod !== undefined) {
      docData.isArchivedPeriod = Boolean(budget.isArchivedPeriod);
    }
    if (budget.isExpiredDisabled !== undefined) {
      docData.isExpiredDisabled = Boolean(budget.isExpiredDisabled);
    }
    if (budget.categories && budget.categories.length > 0) {
      docData.categoriesJson = JSON.stringify(budget.categories).slice(0, 4800);
    }
    if (budget.accountId) {
      docData.accountId = String(budget.accountId).slice(0, 128);
    }
    if (budget.color) {
      docData.color = String(budget.color).slice(0, 30);
    }
    if (budget.notes) {
      docData.notes = String(budget.notes).slice(0, 500);
    }

    await setDoc(doc(db, 'users', userId, 'budgets', budget.id), docData);
  } catch (error) {
    if (isFirestoreOffline(error)) {
      console.warn(`Firestore write offline on ${path}:`, (error as any)?.message || error);
      return;
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteFinancialBudget(
  userId: string,
  budgetId: string
): Promise<void> {
  const path = `users/${userId}/budgets/${budgetId}`;
  try {
    await deleteDoc(doc(db, 'users', userId, 'budgets', budgetId));
  } catch (error) {
    if (isFirestoreOffline(error)) {
      console.warn(`Firestore delete offline on ${path}:`, (error as any)?.message || error);
      return;
    }
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ==================== BATCH TRANSACTION WRITES (ATOMIC AND FAST) ====================

export async function batchSaveIncomeReceipts(
  userId: string,
  receipts: IncomeReceipt[]
): Promise<void> {
  if (!userId || userId === 'guest_user' || receipts.length === 0) return;
  if (receipts.length === 1) {
    await saveIncomeReceipt(userId, receipts[0]);
    return;
  }
  const CHUNK_SIZE = 400;
  try {
    for (let i = 0; i < receipts.length; i += CHUNK_SIZE) {
      const chunk = receipts.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const receipt of chunk) {
        const docData: any = {
          userId,
          date: String(receipt.date || '').slice(0, 30),
          clientOrSource: String(receipt.clientOrSource || '').slice(0, 200),
          category: String(receipt.category || 'General').slice(0, 100),
          grossAmount: Math.max(0, Math.round(Number(receipt.grossAmount || 0) * 100) / 100),
          receiptId: String(receipt.receiptId || '').slice(0, 100),
          notes: String(receipt.notes || '').slice(0, 1000),
          quarter: String(receipt.quarter || 'Q1').slice(0, 10),
          savingsRate: Math.min(100, Math.max(0, Number(receipt.savingsRate ?? 0))),
          accountId: String(receipt.accountId || '').slice(0, 128),
          allocatedDeductionsJson: JSON.stringify(receipt.allocatedDeductions || []).slice(0, 49000),
          createdAt: receipt.createdAt || new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        if (receipt.currency) docData.currency = String(receipt.currency).slice(0, 10);
        if (receipt.originalGrossAmount !== undefined) {
          docData.originalGrossAmount = Math.max(
            0,
            Math.round(Number(receipt.originalGrossAmount || 0) * 100) / 100
          );
        }
        if (receipt.exchangeRate !== undefined) {
          docData.exchangeRate = Math.max(
            0,
            Math.round(Number(receipt.exchangeRate || 1) * 100) / 100
          );
        }
        if (receipt.netTransferredToAccountId) {
          docData.netTransferredToAccountId = String(receipt.netTransferredToAccountId).slice(0, 128);
        }
        batch.set(doc(db, 'users', userId, 'incomes', receipt.id), docData);
      }
      await batch.commit();
    }
  } catch (error) {
    if (isFirestoreOffline(error)) {
      console.warn('Firestore batch income save offline:', (error as any)?.message || error);
      return;
    }
    handleFirestoreError(error, OperationType.WRITE, `users/${userId}/incomes/batch`);
  }
}

export async function batchSaveFlexibleExpenses(
  userId: string,
  expensesList: FlexibleExpense[]
): Promise<void> {
  if (!userId || userId === 'guest_user' || expensesList.length === 0) return;
  if (expensesList.length === 1) {
    await saveFlexibleExpense(userId, expensesList[0]);
    return;
  }
  const CHUNK_SIZE = 400;
  try {
    for (let i = 0; i < expensesList.length; i += CHUNK_SIZE) {
      const chunk = expensesList.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const expense of chunk) {
        const docData: any = {
          userId,
          date: String(expense.date || '').slice(0, 30),
          category: String(expense.category || 'Uncategorized').slice(0, 100),
          amount: Math.max(0, Number(expense.amount || 0)),
          createdAt: expense.createdAt || new Date().toISOString(),
        };
        const descVal = expense.notes || expense.description || expense.recipient || '';
        if (descVal) docData.description = String(descVal).slice(0, 250);
        if (expense.notes) docData.notes = String(expense.notes).slice(0, 250);
        if (expense.recipient) docData.recipient = String(expense.recipient).slice(0, 150);
        if (expense.subcategory) {
          docData.subcategory = String(expense.subcategory).slice(0, 100);
          const resolvedSubColor =
            expense.subcategoryColor ||
            resolveIntuitiveSubcategoryColor(expense.subcategory, expense.category);
          if (resolvedSubColor) {
            docData.subcategoryColor = String(resolvedSubColor).slice(0, 30);
          }
        } else if (expense.subcategoryColor) {
          docData.subcategoryColor = String(expense.subcategoryColor).slice(0, 30);
        }
        if (expense.currency) docData.currency = String(expense.currency).slice(0, 10);
        if (expense.originalAmount !== undefined) {
          docData.originalAmount = Math.max(
            0,
            Math.round(Number(expense.originalAmount || 0) * 100) / 100
          );
        }
        if (expense.exchangeRate !== undefined) {
          docData.exchangeRate = Math.max(
            0,
            Math.round(Number(expense.exchangeRate || 1) * 100) / 100
          );
        }
        if (expense.batchId) docData.batchId = String(expense.batchId).slice(0, 128);
        if (expense.incomeReceiptId) {
          docData.incomeReceiptId = String(expense.incomeReceiptId).slice(0, 128);
        }
        if (expense.accountId) docData.accountId = String(expense.accountId).slice(0, 128);
        if (expense.vaultAction === 'debit' || expense.vaultAction === 'credit') {
          docData.vaultAction = expense.vaultAction;
        }
        if (expense.linkedExpenseId) {
          docData.linkedExpenseId = String(expense.linkedExpenseId).slice(0, 128);
        }
        batch.set(doc(db, 'users', userId, 'flexible_expenses', expense.id), docData);
      }
      await batch.commit();
    }
  } catch (error) {
    if (isFirestoreOffline(error)) {
      console.warn('Firestore batch expense save offline:', (error as any)?.message || error);
      return;
    }
    handleFirestoreError(error, OperationType.WRITE, `users/${userId}/flexible_expenses/batch`);
  }
}

export async function batchSaveAccountTransfers(
  userId: string,
  transfersList: AccountTransfer[]
): Promise<void> {
  if (!userId || userId === 'guest_user' || transfersList.length === 0) return;
  if (transfersList.length === 1) {
    await saveAccountTransfer(userId, transfersList[0]);
    return;
  }
  const CHUNK_SIZE = 400;
  try {
    for (let i = 0; i < transfersList.length; i += CHUNK_SIZE) {
      const chunk = transfersList.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const transfer of chunk) {
        const docData: any = {
          userId,
          date: String(transfer.date || '').slice(0, 30),
          sourceAccountId: String(transfer.sourceAccountId || '').slice(0, 128),
          destinationAccountId: String(transfer.destinationAccountId || '').slice(0, 128),
          amount: Math.max(0, Math.round(Number(transfer.amount || 0) * 100) / 100),
          transferType: String(transfer.transferType || 'general').slice(0, 50),
          createdAt: transfer.createdAt || new Date().toISOString(),
        };
        if (transfer.sourceCurrency) {
          docData.sourceCurrency = String(transfer.sourceCurrency).slice(0, 10);
        }
        if (transfer.sourceAmount !== undefined) {
          docData.sourceAmount = Math.max(
            0,
            Math.round(Number(transfer.sourceAmount || 0) * 100) / 100
          );
        }
        if (transfer.destinationCurrency) {
          docData.destinationCurrency = String(transfer.destinationCurrency).slice(0, 10);
        }
        if (transfer.destinationAmount !== undefined) {
          docData.destinationAmount = Math.max(
            0,
            Math.round(Number(transfer.destinationAmount || 0) * 100) / 100
          );
        }
        if (transfer.exchangeRate !== undefined) {
          docData.exchangeRate = Math.max(
            0,
            Math.round(Number(transfer.exchangeRate || 1) * 100) / 100
          );
        }
        if (transfer.description) docData.description = String(transfer.description).slice(0, 250);
        if (transfer.linkedIncomeId) docData.linkedIncomeId = String(transfer.linkedIncomeId).slice(0, 128);
        if (transfer.linkedDeductionId) docData.linkedDeductionId = String(transfer.linkedDeductionId).slice(0, 128);
        batch.set(doc(db, 'users', userId, 'transfers', transfer.id), docData);
      }
      await batch.commit();
    }
  } catch (error) {
    if (isFirestoreOffline(error)) {
      console.warn('Firestore batch transfer save offline:', (error as any)?.message || error);
      return;
    }
    handleFirestoreError(error, OperationType.WRITE, `users/${userId}/transfers/batch`);
  }
}

// ==================== BATCH TRANSACTION DELETE (SCALABLE) ====================

export async function batchDeleteTransactions(
  userId: string,
  targets: {
    incomeIds?: string[];
    expenseIds?: string[];
    transferIds?: string[];
  }
): Promise<number> {
  if (!userId || userId === 'guest_user') return 0;

  const refs: ReturnType<typeof doc>[] = [];
  for (const id of targets.incomeIds || []) {
    if (id) refs.push(doc(db, 'users', userId, 'incomes', id));
  }
  for (const id of targets.expenseIds || []) {
    if (id) refs.push(doc(db, 'users', userId, 'flexible_expenses', id));
  }
  for (const id of targets.transferIds || []) {
    if (id) refs.push(doc(db, 'users', userId, 'transfers', id));
  }

  if (refs.length === 0) return 0;

  const CHUNK_SIZE = 400;
  let deleted = 0;

  try {
    for (let i = 0; i < refs.length; i += CHUNK_SIZE) {
      const chunk = refs.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const ref of chunk) {
        batch.delete(ref);
      }
      await batch.commit();
      deleted += chunk.length;
    }
    return deleted;
  } catch (error) {
    if (isFirestoreOffline(error)) {
      console.warn('Firestore batch delete offline:', (error as any)?.message || error);
      return deleted;
    }
    handleFirestoreError(error, OperationType.DELETE, `users/${userId}/batch_delete`);
    return deleted;
  }
}

// ==================== CLEAN SHEET WIPE ====================

export async function clearAllTransactionsAndTransfers(userId: string): Promise<void> {
  setLocalData('incomes', [], userId);
  setLocalData('expenses', [], userId);
  setLocalData('transfers', [], userId);
  setLocalData('budgets', [], userId);
  setLocalData('revisions', [], userId);

  const localAccounts = getLocalData<FinancialAccount[]>('accounts', DEFAULT_FINANCIAL_ACCOUNTS, userId);
  const zeroedAccounts = localAccounts.map((a) => ({ ...a, initialBalance: 0 }));
  setLocalData('accounts', zeroedAccounts, userId);
  clearUnassignedLocalData();

  if (!userId || userId === 'guest_user') return;

  try {
    const incSnap = await getDocs(collection(db, 'users', userId, 'incomes'));
    for (const d of incSnap.docs) {
      await deleteDoc(d.ref).catch(() => {});
    }

    const expSnap = await getDocs(collection(db, 'users', userId, 'flexible_expenses'));
    for (const d of expSnap.docs) {
      await deleteDoc(d.ref).catch(() => {});
    }

    const transSnap = await getDocs(collection(db, 'users', userId, 'transfers'));
    for (const d of transSnap.docs) {
      await deleteDoc(d.ref).catch(() => {});
    }

    const budSnap = await getDocs(collection(db, 'users', userId, 'budgets'));
    for (const d of budSnap.docs) {
      await deleteDoc(d.ref).catch(() => {});
    }

    const accSnap = await getDocs(collection(db, 'users', userId, 'accounts'));
    for (const d of accSnap.docs) {
      const data = d.data();
      if (data.initialBalance !== 0) {
        await setDoc(
          d.ref,
          { ...data, initialBalance: 0, updatedAt: new Date().toISOString() },
          { merge: true }
        ).catch(() => {});
      }
    }

    const revSnap = await getDocs(collection(db, 'users', userId, 'revisions'));
    for (const d of revSnap.docs) {
      await deleteDoc(d.ref).catch(() => {});
    }
  } catch (error) {
    console.warn('Error during Firestore clean sheet wipe:', error);
  }
}
