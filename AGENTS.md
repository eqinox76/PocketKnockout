# AGENTS.md

## Project & Target

- **PocketKnockout:** Highly individualised Android app to find and evaluate financial certificates (knockouts and warrants), licensed under **AGPL-3.0**.
- **Single User & Device:** Tailored for a single user and a single target device (**Google Pixel 9a**, Android 15+ / API 35+, `arm64-v8a`, English-only).

## Stack

- **Web:** Vite, Preact, TypeScript
- **Native Shell:** Capacitor (Android) for CORS-free direct market data fetching
- **Charting:** TradingView Lightweight Charts (`lightweight-charts`) rendering fast, hardware-accelerated candlesticks with native pinch-to-zoom, kinetic panning, press-and-hold crosshairs, SMAs, horizontal structural support / KO barrier lines, and upward-sloping financing drift for KOs and warrants across major underlyings (indices, equities, currencies)

## Core Priorities

- **Minimalism:** No unnecessary abstractions, fallback paths, unused dependencies, or non-target device/locale support. Keep the app lightweight (~4–8 MB APK).
- **Performance:** Keep chart interactions fast and responsive, and fetch market data directly via Capacitor without unnecessary middle layers.
- **Dependencies:** Keep packages minimal and AGPL-3.0 compatible.

## UI Conventions

- **Direction colors:** Long is always green (`#2ea043`), Short is always red (`#f85149`).
- **Direction layout:** When displayed side-by-side, Short is on the left and Long is on the right.

## Branching & Commit Rules

- **Work on `main` only.** Do not create or work on separate feature branches or PRs unless asked.
- **One commit, one feature.** Keep every commit atomic and scoped to a single feature, fix, or change.

## Pre-Push Review & Approval Workflow

Before pushing any work to `origin/main`, follow these steps in order:

1. **Review** uncommitted changes for:
   - **Minimalism** — no unnecessary abstractions, fallback paths, unused dependencies, or non-target device/locale support.
   - **Correctness** — logic, edge cases, build configuration, and verification match intent.
   - **Cleanliness** — no dead code, unused imports, debug leftovers, or stale comments.
2. **Apply** every improvement from the review. If substantive changes were made, run a follow-up review pass until clean.
3. **Verify** TypeScript checks, tests, and the Vite build succeed locally once the project is scaffolded.
4. **Commit** the verified changes on `main` (`one commit, one feature`).
5. **Ask before pushing.** Present a concise summary of the commit and review findings to the user and wait for explicit approval before executing `git push`.
