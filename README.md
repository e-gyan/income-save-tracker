# Save N Know: Financial Allocation and Multi-Account Ledger (`v4.29.4`)

**Save N Know** is an installable Progressive Web App (PWA) for personal and business capital allocation, multi-account ledger tracking, progressive budgeting and savings goals, flexible multi-currency FX management, Google Drive spreadsheet alignment and reconciliation, high-reasoning AI assistance, biometric security, and automated savings vaults. Built with React 19, TypeScript, Tailwind CSS v4, Express, and Firebase (Authentication and Cloud Firestore).

---

## 1. Core Features and Capabilities

- **Overview and Accurate Savings Accounting**:
  - Displays Total Balance across all accounts (independent of date filters), Total Income, Total Expenses, **Savings Accumulated** (computed from one canonical period engine shared across Overview, Expenses, and Analytics, including amount deployed for savings causes whether spent or returned plus positive interest earned), and Allocation Flow.
  - Excludes vault credits and interest earnings from Recent Expenses so positive returns are never shown as negative spend.
- **Income Logging and Automated Deductions**:
  - Supports single and batch income recording with customizable Income Sources, Sources / Origins, quarterly savings rate rules, and automated deduction splits across Savings Vaults.
  - Preserves each account's unfiltered live balance inside account selectors regardless of the active date filter.
- **Expenses, Cause Credits, and Category Synchronization**:
  - Supports multi-item batch expense recording with live deferred budget and balance spend checks, color-blended categorized icons on every transaction card, and net deployed vs. earned vault tracking.
  - Renaming or merging any expense category or subcategory cascades accurately across all expenses, income deductions, deduction rules, and budgets without creating duplicate categories.
- **Operating Accounts, Savings Vaults, and In-Modal Search**:
  - Manages Operating Accounts, Virtual Accounts, and Savings Vaults with custodian account links, fund transfers, and mobile bottom-sheet detail views with a sticky top-right Close control.
  - Account History modals include live search, date scope filters (`All Dates`, `Today`, `This Week`, `This Month`, `This Quarter`, `This Year`), grouping (`Flat`, `Week`, `Month`, `Year`), and transaction-type filter pills (`All`, `Income`, `Expenses`, `Transfers`, or `Vault Debits` and `Credits and Earnings`).
  - **Group Credit, Interest Earnings, and Debit** processes multiple savings vaults in one atomic save, displaying each vault's **Deployed** and **Vault** balances alongside independent **Credit and Earnings** (Income Sources and Sources / Origins) and **Debit Outflow** (Expense Category and Subcategory) categorization.
- **Multi-Currency FX Provider and Custom Dealing Rates**:
  - Lets users select their automatic FX rate provider in Settings (**Live Market** or **Bank of Ghana**).
  - Whenever an account or transaction currency differs from the target or base currency (foreign to base or base to foreign), users can choose between the automatic provider rate or entering a **Custom Rate** with live converted previews across Accounts, Transfers, Savings Vaults, Income, Expenses, and Quick Record.
- **Budgets, Savings Goals, and Progressive Auto-Recreation**:
  - Tracks spending budgets and savings goals across Weekly, Monthly, Yearly, and Custom periods with duplicate prevention, live utilization alerts, and in-modal transaction search and filtering.
  - Custom budgets with **Auto-Recreate** wait the user-specified number of days after the end date, then automatically recreate the exact same start-to-end period length progressively forward, with a live next-cycle date preview.
- **Collapsible Plain-Language Analytics Suite**:
  - Keeps all 14 analytical sections collapsed by default with live KPI preview pills, an **Expand All / Collapse All** toggle, an active FX provider indicator, and a one-tap Quick-Jump Module Bar.
  - Includes **Financial Summary**, **Key Financial Performance Metrics**, **Budgets and Goals Performance**, **Multi-Currency and FX Exposure**, **Where Your Income Went** (Simple View and Detailed View), **Account Money Flow** (Money In, Money Out, Net Change, and Balance), **Month-over-Month Category Spending**, **Expenses by Category and Subcategory**, **Causes and Recipients**, **Savings Split Transfers and Vaults**, **Income Sources**, **Recurring Occurrences and Patterns**, **Quarterly and Monthly Breakdown**, and **Expense Transactions**.
- **High-Reasoning App Assistant with Progressive On-Demand Skills**:
  - Powered by **Gemini 4 Carbon** (`High`, default) with **Gemini 4 Neon** (`Standard`), **Gemini 4 Hydrogen** (`Fast`), and an offline local skill engine fallback.
  - Activates only the 1 to 2 relevant skills on demand from 7 built-in skills (Affordability and Budget Guard, FX and Multi-Currency Advisor, Cash Flow and Runway Audit, Savings Vaults and Earnings, Spending and Recurring Optimizer, Record and Deduction Automation, and App Navigation and Workflows), showing active skill badges, actionable buttons, and strict out-of-context protection.
- **Real-Time Multi-Device Sync and Fluid Mobile Navigation**:
  - Uses Cloud Firestore as the single source of truth with real-time `onSnapshot` listeners across all 6 data paths (`settings`, `accounts`, `incomes`, `expenses`, `transfers`, and `budgets`), automatic resume/reconnect server checks, optimistic saves, and a Retry Save safeguard.
  - Delivers instant menu switching via lazy keep-alive tab panes (keeping visited tabs warm for sub-10ms switches while pausing renders on hidden tabs), immediate first-visit handoff with deduplicated FX caching, velocity-aware directional swipe navigation, root-portaled pop-up modals (`ModalPortal`) with smooth bottom-sheet and dialog entrance animations, sticky Close headers, tiered nested stacking, and full workspace scroll locking, `dd/mm/yyyy` date presets (including **Today** and **Custom Dates**), and session/Back-Forward state restoration.
- **Customization, Imports, Drive Alignment, and Enterprise Security**:
  - Mobile-friendly categorized **IconPickerModal** blended with subcategory and theme colors for editing and proposing icons across Expense Subcategories, Income Sources, and Sources / Origins, plus 11 app color palettes and light/dark/scheduled themes.
  - CSV/Excel file import, Google Drive side-by-side reconciliation with Auto-map subcategories, targeted batch restore, WebAuthn biometric lock with backup passcode, Firebase ID token verification, pre-AI PII redaction, last-4 account number masking, strict Firestore `hasOnly` security rules, and full local cache wipe on sign-out.

---

## 2. System Architecture

```text
├── public/
│   ├── icon.svg                        # Brand vector icon
│   ├── pwa-192x192.png                 # Android home screen icon (192x192)
│   ├── pwa-512x512.png                 # Android splash and launcher icon (512x512)
│   ├── pwa-maskable-512x512.png        # Android adaptive maskable icon (512x512)
│   └── apple-touch-icon.png            # iOS home screen touch icon (180x180)
├── src/
│   ├── index.css                       # Tailwind CSS v4 styles, theme variables, GPU slide animations, and input rules
│   ├── App.tsx                         # Root state orchestrator, real-time Firestore sync, category cascade persistence, and swipe navigation
│   ├── types/
│   │   └── finance.ts                  # TypeScript models (IncomeReceipt, FlexibleExpense, Accounts, Budgets, UserSettings)
│   ├── lib/
│   │   ├── calculations.ts             # Allocation engine, effective expense category resolution, snapshot-locked vault splits, 2dp FX, and account summaries
│   │   ├── firestoreService.ts         # Real-time Firestore subscriptions (including settings), chunked writeBatch operations, and server resume sync
│   │   ├── dateFilters.ts              # Calendar presets (including Today), CustomDateRange support, arrival sorting, and dd/mm/yyyy formatters
│   │   ├── appStateRestore.ts          # Navigation history snapshots, per-tab scroll persistence, and workflow restoration helpers
│   │   ├── firebase.ts                 # Firebase Auth (read-only Google Drive in-memory OAuth token) and persistent Firestore cache
│   │   ├── driveAlignment.ts           # Drive URL parser, subcategory-to-category resolver, reconciliation types, and diff engine
│   │   ├── biometricAuth.ts            # WebAuthn platform biometric enrollment, verification, and backup passcode
│   │   ├── colorThemes.ts              # 11 color palettes, blended light canvas tints, and schedule helper
│   │   ├── deductionIntelligence.ts    # Full-vault debit planning, expense learning, and deduction rule suggestions
│   │   ├── appAssistantIntelligence.ts # Live database snapshot, occurrence detection, proactive insights, and local App Assistant engine
│   │   ├── appAssistantSkills.ts       # 7-skill progressive on-demand skill registry and grounded metric builder for Gemini 4 Carbon
│   │   ├── piiRedaction.ts             # Pre-AI PII scrubber, sensitive key stripper, and last-4 bank account number masker
│   │   ├── budgetCalculations.ts       # Multi-purpose Budgets and Goals evaluation, FX conversion rates, and progressive recurring period creation
│   │   ├── categoryIcons.ts            # Categorized Lucide icon registry, semantic suggestions, and global card icon sync
│   │   ├── currencyService.ts          # Live Market and Bank of Ghana FX rate sync plus custom per-transaction conversion helpers
│   │   └── nov24Restore.ts             # Detector for 24/11/2026 Drive and File imported transactions
│   └── components/
│       ├── SettingsView.tsx            # Settings customization, FX Rate Source, Expense and Income Icon Pickers, File Import, Drive Alignment, and Biometric Lock
│       ├── FxRateSelector.tsx          # Reusable Auto (Bank of Ghana or Live Market) vs. Custom Rate forex control
│       ├── IconPickerModal.tsx         # Mobile-friendly categorized icon picker pop-up blended with subcategory and theme colors
│       ├── FlexibleExpensesView.tsx    # Paginated expenses feed with deferred search, Custom Dates trigger, and batch recording
│       ├── IncomeLogView.tsx           # Paginated income feed with deferred search, lazy deduction math, Custom Dates trigger, and batch queue
│       ├── DashboardView.tsx           # Overview with unified Savings Accumulated, vault interest accounting, and Allocation Flow
│       ├── AnalyticsView.tsx           # Collapsible plain-language analytics suite with Quick-Jump bar, Where Your Income Went, and Account Money Flow
│       ├── AccountsView.tsx            # Operating Accounts, Savings Vaults, Transfer Funds, Group Credit and Debit modal, and searchable Account History modal
│       ├── BudgetsView.tsx             # Multi-purpose Budgets and Goals view with progressive auto-recreate previews and searchable detail modals
│       ├── SavingsDetailView.tsx       # Savings pillars and sub-bucket distribution across deductions and manual vault transfers
│       ├── RecordCard.tsx              # Memoized transaction card rendering color-blended icons, dd/mm/yyyy dates, tactile tap feedback, and portaled detail sheets
│       ├── ModalPortal.tsx             # Shared React Portal overlay ensuring all pop-ups render cleanly on document.body with tiered z-index stacking and Escape dismissal
│       ├── EditExpenseModal.tsx        # Standalone expense editing modal
│       ├── FloatingQuickActions.tsx    # Quick-add modals (Transfer Fund, Income, Expense) with FX controls and App Assistant launcher
│       ├── DeductionAgentModal.tsx     # Minimalist App Assistant workspace (High / Standard / Fast Gemini 4 models, skill pills, Insights, and Actions)
│       ├── Header.tsx                  # Static top navigation bar with clickable Overview brand, active date label, and drawer trigger
│       ├── Navigation.tsx              # Mobile date presets, Custom Date Range Bar (dd/mm/yyyy), and responsive 5-item BottomMenuBar
│       ├── Sidebar.tsx                 # Collapsible top-right drawer with Date Filter, Display Mode, Color Themes, and navigation views
│       ├── ReconciliationTable.tsx     # Side-by-side Imported vs. Existing table with Auto-map subcategories toggle and batch approval
│       ├── DriveAlignmentModal.tsx     # Full-screen Google Drive alignment workspace with persisted session state and column mapper
│       ├── BiometricLockScreen.tsx     # Full-screen biometric and backup passcode unlock gate
│       └── RevisionHistoryView.tsx     # Semantic version log and rollback view
├── server.ts                           # Express server (port 3000) serving Vite middleware and API routes (/api/categories/*, /api/drive/*, /api/import/*, /api/fx/*, /api/ai/*)
├── firebase-blueprint.json             # Firestore entity blueprint schema
├── firestore.rules                     # Cloud Firestore security rules
└── README.md                           # Enterprise product documentation, architecture, and license
```

---

## 3. License

Proprietary License — All Rights Reserved

Copyright (c) 2026 Save N Know. All rights reserved.

This software and its associated source code, documentation, design assets, and architecture (the "Software") are proprietary and confidential property of Save N Know. Unauthorized copying, modification, distribution, sublicensing, reverse engineering, or commercial use of this Software, in whole or in part, via any medium, is strictly prohibited without prior written permission from the copyright holder.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, AND NONINFRINGEMENT.
