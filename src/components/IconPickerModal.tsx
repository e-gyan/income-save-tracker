import React, { useState, useMemo } from 'react';
import {
  CATEGORY_ICON_GROUPS,
  CategoryIcon,
} from '../lib/categoryIcons.ts';
import { ModalPortal } from './ModalPortal.tsx';

interface IconPickerModalProps {
  isOpen: boolean;
  title: string;
  subtitle?: string;
  selectedIconKey: string;
  accentColor?: string;
  onSelect: (iconKey: string) => void;
  onClose: () => void;
}

export const IconPickerModal: React.FC<IconPickerModalProps> = ({
  isOpen,
  title,
  subtitle,
  selectedIconKey,
  accentColor = '#059669',
  onSelect,
  onClose,
}) => {
  const [searchTerm, setSearchTerm] = useState('');

  const filteredGroups = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return CATEGORY_ICON_GROUPS;
    return CATEGORY_ICON_GROUPS.map((g) => ({
      ...g,
      icons: g.icons.filter(
        (icon) =>
          icon.label.toLowerCase().includes(q) ||
          icon.key.toLowerCase().includes(q) ||
          g.group.toLowerCase().includes(q)
      ),
    })).filter((g) => g.icons.length > 0);
  }, [searchTerm]);

  if (!isOpen) return null;

  const safeColor =
    accentColor && accentColor.startsWith('#') && accentColor.length === 7
      ? accentColor
      : '#059669';

  return (
    <ModalPortal
      isOpen={isOpen}
      onClose={onClose}
      align="sheet"
      zIndexClass="z-[75]"
      backdropClassName="bg-slate-900/45 backdrop-blur-xs"
      ariaLabel={title}
    >
      <div
        className="w-full sm:max-w-lg max-h-[86dvh] sm:max-h-[84vh] flex flex-col rounded-t-2xl sm:rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky Header */}
        <div className="shrink-0 border-b border-slate-100 px-4 sm:px-5 pt-2.5 sm:pt-4 pb-3 bg-white space-y-2.5">
          <div className="w-10 h-1 rounded-full bg-slate-200 mx-auto sm:hidden" />
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border"
                style={{
                  backgroundColor: `${safeColor}16`,
                  borderColor: `${safeColor}40`,
                  color: safeColor,
                }}
              >
                <CategoryIcon iconKey={selectedIconKey} className="h-4.5 w-4.5" />
              </span>
              <div className="min-w-0">
                <h3 className="font-display text-sm sm:text-base font-semibold text-slate-900 truncate">
                  {title}
                </h3>
                {subtitle && (
                  <p className="text-[11px] text-slate-500 truncate">
                    {subtitle}
                  </p>
                )}
              </div>
            </div>

            <button
              type="button"
              aria-label="Close"
              onClick={onClose}
              className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 bg-slate-50 min-h-[36px] min-w-[36px] px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 shrink-0"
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

          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search icons by name or category..."
            className="w-full rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:bg-white focus:outline-none"
          />
        </div>

        {/* Categorized Icon Grid Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 sm:px-5 py-3.5 space-y-4">
          {filteredGroups.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
              No matching icons found.
            </div>
          ) : (
            filteredGroups.map((group) => (
              <div key={group.group} className="space-y-2">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  {group.group}
                </div>
                <div className="grid grid-cols-4 sm:grid-cols-5 gap-2">
                  {group.icons.map((opt) => {
                    const isSelected = selectedIconKey === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => {
                          onSelect(opt.key);
                          onClose();
                        }}
                        style={
                          isSelected
                            ? {
                                backgroundColor: `${safeColor}1A`,
                                borderColor: safeColor,
                                color: safeColor,
                              }
                            : undefined
                        }
                        className={`flex flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2.5 text-center transition-all ${
                          isSelected
                            ? 'font-semibold shadow-2xs'
                            : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <CategoryIcon
                          iconKey={opt.key}
                          className="h-4.5 w-4.5 shrink-0"
                          style={{ color: isSelected ? safeColor : `${safeColor}CC` }}
                        />
                        <span className="text-[10px] leading-tight truncate max-w-full">
                          {opt.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </ModalPortal>
  );
};
