# Torn Faction Dashboard

A static, browser-only faction dashboard for Torn. It combines attack-history and official-report payout calculators, an attack breakdown and diagnostics, charts, armory deductions, and an armory/activity/active-loan tracker.

## Features

- Calculate payouts from imported or fetched attack history, with configurable rates, pool splits, and armory deductions.
- Verify official ranked-war and chain report counts against faction attack history, including successful-only filtering and the opt-in dual-pay setting.
- Inspect individual attacks and export payout, chain-diagnostic, ranked-war, activity, and loan CSVs.
- Scan drug/alcohol usage, recent successful chain hits, and active faction armory loans.
- Load synthetic demo data locally; it makes no API requests and can be exited to restore the previous page state.

## Privacy

The Torn API key remains in the password field and page memory, is sent directly to Torn, and is cleared from the field when the page is closed. It is not saved in browser storage or sent to Netlify. Non-secret payout preferences may be saved locally. The app has no analytics, external fonts, or third-party scripts.

## Deploy to Netlify

Import this repository into Netlify with no build command. [`netlify.toml`](./netlify.toml) publishes the repository root, and Netlify serves [`index.html`](./index.html) at `/`. The page calls Torn's API directly from each visitor's browser; no serverless functions or environment variables are needed.

[`torn-war-payout.html`](./torn-war-payout.html) is a separate single-purpose calculator. Its official-report ledger uses Torn's aggregate counts; use the integrated dashboard for outcome verification against attack history.
