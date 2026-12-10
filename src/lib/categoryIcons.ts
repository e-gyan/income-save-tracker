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

export interface CategoryIconOption {
  key: string;
  label: string;
  component: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
}

export const CATEGORY_ICON_OPTIONS: CategoryIconOption[] = [
  { key: 'tag', label: 'Tag', component: Tag },
  { key: 'wallet', label: 'Wallet', component: Wallet },
  { key: 'briefcase', label: 'Salary', component: Briefcase },
  { key: 'trending-up', label: 'Investment', component: TrendingUp },
  { key: 'piggy-bank', label: 'Savings', component: PiggyBank },
  { key: 'landmark', label: 'Bank', component: Landmark },
  { key: 'banknote', label: 'Cash', component: Banknote },
  { key: 'coins', label: 'Earnings', component: Coins },
  { key: 'credit-card', label: 'Card', component: CreditCard },
  { key: 'heart-handshake', label: 'Giving', component: HeartHandshake },
  { key: 'gift', label: 'Gift', component: Gift },
  { key: 'home', label: 'Home', component: Home },
  { key: 'building-2', label: 'Business', component: Building2 },
  { key: 'car', label: 'Transport', component: Car },
  { key: 'utensils', label: 'Food', component: Utensils },
  { key: 'shopping-bag', label: 'Shopping', component: ShoppingBag },
  { key: 'zap', label: 'Utilities', component: Zap },
  { key: 'wifi', label: 'Internet', component: Wifi },
  { key: 'smartphone', label: 'Mobile', component: Smartphone },
  { key: 'graduation-cap', label: 'Education', component: GraduationCap },
  { key: 'book-open', label: 'Learning', component: BookOpen },
  { key: 'stethoscope', label: 'Health', component: Stethoscope },
  { key: 'plane', label: 'Travel', component: Plane },
  { key: 'music', label: 'Media', component: Music },
  { key: 'shield', label: 'Insurance', component: Shield },
  { key: 'repeat', label: 'Recurring', component: Repeat },
  { key: 'receipt', label: 'Bills', component: Receipt },
  { key: 'globe', label: 'Global', component: Globe },
  { key: 'users', label: 'Clients', component: Users },
  { key: 'wrench', label: 'Maintenance', component: Wrench },
  { key: 'sparkles', label: 'Bonus', component: Sparkles },
  { key: 'layers', label: 'General', component: Layers },
];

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

export const CategoryIcon: React.FC<{
  iconKey?: string;
  className?: string;
  style?: React.CSSProperties;
}> = ({ iconKey, className = 'h-3.5 w-3.5', style }) => {
  const opt = (iconKey && ICON_BY_KEY.get(iconKey)) || ICON_BY_KEY.get('tag')!;
  return React.createElement(opt.component, { className, style });
};
