import React from 'react';
import {
  Wallet,
  Briefcase,
  TrendingUp,
  PiggyBank,
  Landmark,
  Gift,
  HeartHandshake,
  Home,
  Car,
  Utensils,
  ShoppingBag,
  Zap,
  Wifi,
  Smartphone,
  GraduationCap,
  Stethoscope,
  Plane,
  Music,
  Shield,
  Building2,
  Coins,
  Banknote,
  CreditCard,
  Repeat,
  Receipt,
  Globe,
  Users,
  Sparkles,
  Layers,
  Tag,
  Wrench,
  BookOpen,
} from 'lucide-react';
import type { UserSettings } from '../types/finance.ts';

export type IconCategoryGroup =
  | 'Finance and Savings'
  | 'Income and Work'
  | 'Living and Bills'
  | 'Food and Lifestyle'
  | 'Transport and Travel'
  | 'Giving and Family'
  | 'General';

export interface CategoryIconOption {
  key: string;
  label: string;
  group: IconCategoryGroup;
  component: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
}

export const CATEGORY_ICON_OPTIONS: CategoryIconOption[] = [
  // Finance and Savings
  { key: 'trending-up', label: 'Investment', group: 'Finance and Savings', component: TrendingUp },
  { key: 'piggy-bank', label: 'Savings', group: 'Finance and Savings', component: PiggyBank },
  { key: 'landmark', label: 'Bank', group: 'Finance and Savings', component: Landmark },
  { key: 'wallet', label: 'Wallet', group: 'Finance and Savings', component: Wallet },
  { key: 'banknote', label: 'Cash', group: 'Finance and Savings', component: Banknote },
  { key: 'coins', label: 'Earnings', group: 'Finance and Savings', component: Coins },
  { key: 'credit-card', label: 'Card', group: 'Finance and Savings', component: CreditCard },
  { key: 'shield', label: 'Insurance', group: 'Finance and Savings', component: Shield },

  // Income and Work
  { key: 'briefcase', label: 'Salary', group: 'Income and Work', component: Briefcase },
  { key: 'building-2', label: 'Business', group: 'Income and Work', component: Building2 },
  { key: 'users', label: 'Clients', group: 'Income and Work', component: Users },
  { key: 'sparkles', label: 'Bonus', group: 'Income and Work', component: Sparkles },
  { key: 'globe', label: 'Global', group: 'Income and Work', component: Globe },

  // Living and Bills
  { key: 'home', label: 'Home', group: 'Living and Bills', component: Home },
  { key: 'zap', label: 'Utilities', group: 'Living and Bills', component: Zap },
  { key: 'wifi', label: 'Internet', group: 'Living and Bills', component: Wifi },
  { key: 'smartphone', label: 'Mobile', group: 'Living and Bills', component: Smartphone },
  { key: 'receipt', label: 'Bills', group: 'Living and Bills', component: Receipt },
  { key: 'repeat', label: 'Recurring', group: 'Living and Bills', component: Repeat },
  { key: 'wrench', label: 'Maintenance', group: 'Living and Bills', component: Wrench },

  // Food and Lifestyle
  { key: 'utensils', label: 'Food', group: 'Food and Lifestyle', component: Utensils },
  { key: 'shopping-bag', label: 'Shopping', group: 'Food and Lifestyle', component: ShoppingBag },
  { key: 'stethoscope', label: 'Health', group: 'Food and Lifestyle', component: Stethoscope },
  { key: 'music', label: 'Media', group: 'Food and Lifestyle', component: Music },
  { key: 'graduation-cap', label: 'Education', group: 'Food and Lifestyle', component: GraduationCap },
  { key: 'book-open', label: 'Learning', group: 'Food and Lifestyle', component: BookOpen },

  // Transport and Travel
  { key: 'car', label: 'Transport', group: 'Transport and Travel', component: Car },
  { key: 'plane', label: 'Travel', group: 'Transport and Travel', component: Plane },

  // Giving and Family
  { key: 'heart-handshake', label: 'Giving', group: 'Giving and Family', component: HeartHandshake },
  { key: 'gift', label: 'Gift', group: 'Giving and Family', component: Gift },

  // General
  { key: 'tag', label: 'Tag', group: 'General', component: Tag },
  { key: 'layers', label: 'General', group: 'General', component: Layers },
];

export const CATEGORY_ICON_GROUP_ORDER: IconCategoryGroup[] = [
  'Finance and Savings',
  'Income and Work',
  'Living and Bills',
  'Food and Lifestyle',
  'Transport and Travel',
  'Giving and Family',
  'General',
];

export const CATEGORY_ICON_GROUPS: {
  group: IconCategoryGroup;
  icons: CategoryIconOption[];
}[] = CATEGORY_ICON_GROUP_ORDER.map((group) => ({
  group,
  icons: CATEGORY_ICON_OPTIONS.filter((opt) => opt.group === group),
}));

const ICON_BY_KEY = new Map<string, CategoryIconOption>(
  CATEGORY_ICON_OPTIONS.map((opt) => [opt.key, opt])
);

export type IconDomainKind =
  | 'expense_subcategory'
  | 'income_source'
  | 'income_origin';

const KEYWORD_ICON_RULES: { keywords: string[]; icon: string }[] = [
  { keywords: ['giving', 'tithe', 'offering', 'charity', 'donate', 'support', 'church', 'seed'], icon: 'heart-handshake' },
  { keywords: ['gift', 'present', 'celebration'], icon: 'gift' },
  { keywords: ['salary', 'payroll', 'wage', 'stipend', 'retainer', 'job', 'work'], icon: 'briefcase' },
  { keywords: ['earning', 'interest', 'dividend', 'yield', 'return', 'stock', 'bond', 'treasury', 'mutual', 'invest', 'equity', 'fund', 'capital'], icon: 'trending-up' },
  { keywords: ['saving', 'vault', 'reserve', 'emergency', 'deposit'], icon: 'piggy-bank' },
  { keywords: ['bank', 'wire', 'transfer', 'branch', 'institution'], icon: 'landmark' },
  { keywords: ['cash', 'physical', 'hand'], icon: 'banknote' },
  { keywords: ['coin', 'crypto', 'fx', 'currency'], icon: 'coins' },
  { keywords: ['card', 'visa', 'mastercard', 'pos'], icon: 'credit-card' },
  { keywords: ['rent', 'house', 'housing', 'mortgage', 'home', 'apartment', 'local', 'domestic'], icon: 'home' },
  { keywords: ['office', 'company', 'employer', 'enterprise', 'corporate', 'property', 'land', 'building'], icon: 'building-2' },
  { keywords: ['uber', 'bolt', 'taxi', 'fuel', 'gas', 'petrol', 'transport', 'car', 'bus', 'commute', 'ride', 'parking'], icon: 'car' },
  { keywords: ['food', 'grocer', 'dining', 'restaurant', 'lunch', 'dinner', 'breakfast', 'meal', 'coffee', 'snack'], icon: 'utensils' },
  { keywords: ['shop', 'cloth', 'fashion', 'retail', 'sale', 'store', 'market', 'merch'], icon: 'shopping-bag' },
  { keywords: ['electric', 'power', 'water', 'utility', 'light', 'energy'], icon: 'zap' },
  { keywords: ['internet', 'wifi', 'data', 'bundle', 'fiber', 'broadband', 'online', 'digital', 'web'], icon: 'wifi' },
  { keywords: ['phone', 'mobile', 'momo', 'airtime', 'telecom', 'call'], icon: 'smartphone' },
  { keywords: ['school', 'tuition', 'college', 'university', 'course', 'degree', 'exam'], icon: 'graduation-cap' },
  { keywords: ['book', 'study', 'training', 'workshop', 'seminar', 'speaking'], icon: 'book-open' },
  { keywords: ['health', 'medical', 'hospital', 'doctor', 'pharmacy', 'clinic', 'dental', 'fitness', 'gym'], icon: 'stethoscope' },
  { keywords: ['flight', 'travel', 'hotel', 'trip', 'vacation', 'airline', 'visa'], icon: 'plane' },
  { keywords: ['music', 'movie', 'netflix', 'spotify', 'entertain', 'stream', 'media'], icon: 'music' },
  { keywords: ['insur', 'security', 'protect', 'tax', 'legal', 'compliance'], icon: 'shield' },
  { keywords: ['subscri', 'membership', 'monthly', 'recurring', 'plan'], icon: 'repeat' },
  { keywords: ['bill', 'invoice', 'fee', 'charge', 'receipt', 'service'], icon: 'receipt' },
  { keywords: ['international', 'foreign', 'global', 'overseas', 'abroad', 'export', 'remote'], icon: 'globe' },
  { keywords: ['client', 'consult', 'freelance', 'partner', 'advisory', 'family', 'friend', 'project'], icon: 'users' },
  { keywords: ['repair', 'maint', 'tool', 'hardware', 'fix'], icon: 'wrench' },
  { keywords: ['bonus', 'award', 'royalt', 'commission', 'grant'], icon: 'sparkles' },
];

// Synced global maps so RecordCard everywhere immediately reflects user-edited icons
let globalSubcategoryIconMap = new Map<string, string>();
let globalIncomeSourceIconMap = new Map<string, string>();
let globalIncomeOriginIconMap = new Map<string, string>();

export function syncGlobalIconPreferences(settings?: UserSettings | null): void {
  const nextSub = new Map<string, string>();
  const nextSrc = new Map<string, string>();
  const nextOrig = new Map<string, string>();

  if (settings) {
    for (const pref of settings.expenseCategoryPreferences || []) {
      for (const [k, v] of Object.entries(pref.subcategoryIcons || {})) {
        const cleanK = k.trim().toLowerCase();
        if (cleanK && ICON_BY_KEY.has(v)) {
          nextSub.set(cleanK, v);
        }
      }
    }
    for (const [k, v] of Object.entries(settings.incomeSourceIcons || {})) {
      const cleanK = k.trim().toLowerCase();
      if (cleanK && ICON_BY_KEY.has(v)) {
        nextSrc.set(cleanK, v);
      }
    }
    for (const [k, v] of Object.entries(settings.incomeOriginIcons || {})) {
      const cleanK = k.trim().toLowerCase();
      if (cleanK && ICON_BY_KEY.has(v)) {
        nextOrig.set(cleanK, v);
      }
    }
  }

  globalSubcategoryIconMap = nextSub;
  globalIncomeSourceIconMap = nextSrc;
  globalIncomeOriginIconMap = nextOrig;
}

/**
 * Proposes an intuitive icon key for an expense subcategory, income source, or income origin.
 */
export function suggestIconKeyForLabel(
  label?: string,
  kind: IconDomainKind = 'expense_subcategory'
): string {
  const norm = String(label || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (norm) {
    for (const rule of KEYWORD_ICON_RULES) {
      if (rule.keywords.some((kw) => norm.includes(kw))) {
        return rule.icon;
      }
    }
  }

  if (kind === 'income_source') return 'coins';
  if (kind === 'income_origin') return 'globe';
  return 'tag';
}

/**
 * Resolves the effective icon key by checking user-saved explicit mapping first,
 * then falling back to the intuitive label suggestion.
 */
export function resolveCategoryIconKey(
  label: string,
  explicitMap?: Record<string, string>,
  kind: IconDomainKind = 'expense_subcategory'
): string {
  const clean = (label || '').trim();
  if (clean && explicitMap) {
    if (explicitMap[clean] && ICON_BY_KEY.has(explicitMap[clean])) {
      return explicitMap[clean];
    }
    const lower = clean.toLowerCase();
    for (const [k, v] of Object.entries(explicitMap)) {
      if (k.trim().toLowerCase() === lower && ICON_BY_KEY.has(v)) {
        return v;
      }
    }
  }
  return suggestIconKeyForLabel(clean, kind);
}

/**
 * Resolves the icon key for any transaction RecordCard using synced user preferences
 * first, then falling back to semantic label matching.
 */
export function resolveIconKeyForRecord(
  label: string,
  recordType: 'income' | 'expense' | 'transfer',
  explicitIconKey?: string
): string {
  if (explicitIconKey && ICON_BY_KEY.has(explicitIconKey)) {
    return explicitIconKey;
  }
  const cleanLower = (label || '').trim().toLowerCase();
  if (recordType === 'transfer') {
    return 'repeat';
  }
  if (recordType === 'income') {
    if (cleanLower) {
      const fromSrc = globalIncomeSourceIconMap.get(cleanLower);
      if (fromSrc) return fromSrc;
      const fromOrig = globalIncomeOriginIconMap.get(cleanLower);
      if (fromOrig) return fromOrig;
    }
    return suggestIconKeyForLabel(label, 'income_source');
  }
  if (cleanLower) {
    const fromSub = globalSubcategoryIconMap.get(cleanLower);
    if (fromSub) return fromSub;
    const fromSrc = globalIncomeSourceIconMap.get(cleanLower);
    if (fromSrc) return fromSrc;
  }
  return suggestIconKeyForLabel(label, 'expense_subcategory');
}

export const CategoryIcon: React.FC<{
  iconKey?: string;
  className?: string;
  style?: React.CSSProperties;
}> = ({ iconKey, className = 'h-3.5 w-3.5', style }) => {
  const opt = (iconKey && ICON_BY_KEY.get(iconKey)) || ICON_BY_KEY.get('tag')!;
  return React.createElement(opt.component, { className, style });
};
