import React from 'react';
import { FxRateSource } from '../types/finance.ts';
import {
  MarketFxSnapshot,
  convertWithManualOrAutoRate,
  getExchangeRate,
  getFxSourceLabel,
  format2PointFloat,
} from '../lib/currencyService.ts';

export interface FxRateSelectorProps {
  fromCurrency: string;
  toCurrency: string;
  amount: number;
  fxSnapshot?: MarketFxSnapshot | null;
  fxRateSource?: FxRateSource;
  rateMode: 'auto' | 'custom';
  customRate: string;
  onRateModeChange: (mode: 'auto' | 'custom') => void;
  onCustomRateChange: (val: string) => void;
  compact?: boolean;
  label?: string;
}

/**
 * Reusable FX Conversion Rate Selector shown whenever a transaction or account currency
 * differs from the target or base currency (foreign to base or base to foreign).
 */
export const FxRateSelector: React.FC<FxRateSelectorProps> = ({
  fromCurrency,
  toCurrency,
  amount,
  fxSnapshot,
  fxRateSource = 'market',
  rateMode,
  customRate,
  onRateModeChange,
  onCustomRateChange,
  compact = false,
  label,
}) => {
  const from = (fromCurrency || 'USD').trim().toUpperCase();
  const to = (toCurrency || 'USD').trim().toUpperCase();

  if (!from || !to || from === to) {
    return null;
  }

  const autoRateInfo = getExchangeRate(from, to, fxSnapshot);
  const effectiveConversion = convertWithManualOrAutoRate(
    Number.isFinite(amount) && amount > 0 ? amount : 0,
    from,
    to,
    fxSnapshot,
    rateMode,
    customRate
  );
  const sourceLabel =
    fxSnapshot?.sourceLabel || getFxSourceLabel(fxRateSource);
  const parsedCustom = parseFloat(customRate);
  const isCustomInvalid =
    rateMode === 'custom' &&
    customRate.trim() !== '' &&
    (!Number.isFinite(parsedCustom) || parsedCustom <= 0);

  return (
    <div
      className={`rounded-xl border border-slate-200 bg-slate-50/90 ${
        compact ? 'p-2.5 space-y-2' : 'p-3 space-y-2.5'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold text-slate-700">
            {label || `Conversion Rate (${from} to ${to})`}
          </div>
          <div className="text-[10px] text-slate-500">
            {rateMode === 'custom'
              ? 'Using your custom forex dealing rate'
              : `Auto rate via ${sourceLabel}`}
          </div>
        </div>
        <div className="inline-flex rounded-lg bg-slate-200/80 p-0.5 shrink-0">
          <button
            type="button"
            onClick={() => onRateModeChange('auto')}
            className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors ${
              rateMode === 'auto'
                ? 'bg-slate-900 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Auto ({fxRateSource === 'bog' ? 'BoG' : 'Market'})
          </button>
          <button
            type="button"
            onClick={() => {
              onRateModeChange('custom');
              if (!customRate.trim()) {
                onCustomRateChange(String(autoRateInfo.rate2dp));
              }
            }}
            className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors ${
              rateMode === 'custom'
                ? 'bg-slate-900 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Custom Rate
          </button>
        </div>
      </div>

      {rateMode === 'custom' ? (
        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
          <div className="flex items-center gap-1.5 flex-1 min-w-0">
            <span className="text-[11px] font-semibold text-slate-600 whitespace-nowrap">
              1 {from} =
            </span>
            <input
              type="text"
              inputMode="decimal"
              value={customRate}
              onChange={(e) => {
                const cleaned = e.target.value.replace(/[^0-9.]/g, '');
                onCustomRateChange(cleaned);
              }}
              placeholder={String(autoRateInfo.rate2dp)}
              className="w-full min-w-[84px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-900 focus:border-slate-900 focus:outline-none"
            />
            <span className="text-[11px] font-semibold text-slate-600 whitespace-nowrap">
              {to}
            </span>
          </div>
          {amount > 0 && !isCustomInvalid && (
            <div className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1 whitespace-nowrap">
              {from} {format2PointFloat(amount)} = {to}{' '}
              {format2PointFloat(effectiveConversion.convertedAmount)}
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span className="text-slate-600">
            1 {from} ={' '}
            <strong className="text-slate-900">
              {autoRateInfo.rate2dp} {to}
            </strong>{' '}
            <span className="text-slate-400">({sourceLabel})</span>
          </span>
          {amount > 0 && (
            <span className="font-semibold text-slate-800">
              ≈ {to} {format2PointFloat(effectiveConversion.convertedAmount)}
            </span>
          )}
        </div>
      )}

      {isCustomInvalid && (
        <p className="text-[10px] font-medium text-rose-600">
          Enter a positive rate. Falling back to {sourceLabel} rate (
          {autoRateInfo.rate2dp}) until valid.
        </p>
      )}
    </div>
  );
};
