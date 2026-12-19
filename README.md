# PocketKnockout

Highly individualised Android app to find and evaluate financial certificates such as knockouts and warrants.

## Stack

- **UI:** Vite, Preact, TypeScript
- **Native Shell:** Capacitor (Android, ~4–8 MB) for CORS-free direct market data fetching
- **Charting:** TradingView Lightweight Charts (~45 KB) for fast, hardware-accelerated candlesticks

## Charting & Features

- Knockouts (KOs) and warrants on major underlyings (indices, equities, currencies)
- Native pinch-to-zoom, kinetic panning, and press-and-hold crosshairs on a single interactive chart
- Candlesticks and SMAs
- Horizontal structural support and knockout (KO) barrier lines
- Upward-sloping financing drift
- Estimated `1Y` / `1Q` / `1M` ±2σ volatility bands with a `2% p.a.` upward drift for inflation (`spot * exp(drift ± 2σ√N)` where `drift = ln(1.02) * (N / 252)`)
- Prediction fan (`6M` / `126` trading days, `1000` runs, `5`-day moving-block bootstrap of historical daily log returns) rendered as a median line (`p50`) with spreading shaded percentile bands (`p25`–`p75` inner, `p05`–`p95` outer), cached in `localStorage` (`pk.fan.v1.<SYMBOL>`) and regenerated when new EOD data arrives (~52 ms benchmarked in Node 22; ~50–120 ms on Pixel 9a)

## UI Conventions

- **Direction colors:** Long is always green (`#2ea043`), Short is always red (`#f85149`).
- **Direction layout:** When displayed side-by-side, Short is on the left and Long is on the right.

## Target

- **Device:** Google Pixel 9a (Android 15+ / API 35+, `arm64-v8a`)

## License

[AGPL-3.0](LICENSE)
