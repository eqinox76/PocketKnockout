import { useEffect, useRef, useState } from 'preact/hooks';
import { formatPrice, formatSignedPct, getSpotStats } from '../data/mock';
import type { KnockoutCert, Underlying } from '../types';
import { Chart } from './Chart';

interface AnalysisViewProps {
  underlying: Underlying;
  onBack: () => void;
}

export function AnalysisView({ underlying, onBack }: AnalysisViewProps) {
  const [copiedIsin, setCopiedIsin] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const { spot, changePct } = getSpotStats(underlying);
  const changeClass = changePct >= 0 ? 'pct-long' : 'pct-short';
  const shortKOs = underlying.knockouts.filter((k) => k.direction === 'short');
  const longKOs = underlying.knockouts.filter((k) => k.direction === 'long');

  async function handleCopyIsin(isin: string) {
    try {
      await navigator.clipboard.writeText(isin);
      setCopiedIsin(isin);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        setCopiedIsin(null);
        timerRef.current = null;
      }, 1500);
    } catch {
      // Clipboard write unavailable or denied
    }
  }

  function renderCard(cert: KnockoutCert) {
    const distPct = spot !== 0 ? ((cert.koBarrier - spot) / spot) * 100 : 0;
    const isCopied = copiedIsin === cert.isin;
    const dirClass = cert.direction === 'long' ? 'ko-card--long' : 'ko-card--short';
    const copiedClass = isCopied ? 'ko-card--copied' : '';

    return (
      <button
        key={cert.isin}
        type="button"
        class={`ko-card ${dirClass} ${copiedClass}`}
        onClick={() => void handleCopyIsin(cert.isin)}
      >
        <div class="ko-card-row">
          <span class="ko-leverage num">{cert.leverage.toFixed(1)}x</span>
          <span class="ko-spread num">Spr {cert.spreadPct.toFixed(2)}%</span>
        </div>
        <div class="ko-card-row">
          <span class="ko-barrier num">
            KO {formatPrice(cert.koBarrier, underlying.decimals)}
          </span>
          <span class="ko-distance num">{formatSignedPct(distPct)}</span>
        </div>
      </button>
    );
  }

  return (
    <div class="view">
      <header class="top-bar analysis-header">
        <div class="analysis-title-group">
          <button type="button" class="back-btn" aria-label="Back" onClick={onBack}>
            ←
          </button>
          <div class="analysis-names">
            <span class="analysis-symbol">{underlying.symbol}</span>
            <span class="analysis-name">{underlying.name}</span>
          </div>
        </div>
        <div class="analysis-quote num">
          <span class="analysis-price">{formatPrice(spot, underlying.decimals)}</span>
          <span class={`analysis-change ${changeClass}`}>{formatSignedPct(changePct)}</span>
        </div>
      </header>

      <section class="analysis-chart-pane">
        <Chart underlying={underlying} />
      </section>

      <section class="analysis-ko-pane">
        <div class="ko-columns">
          <div class="ko-column">
            <div class="ko-col-header ko-col-header--short">SHORT</div>
            <div class="ko-list">{shortKOs.map(renderCard)}</div>
          </div>
          <div class="ko-column">
            <div class="ko-col-header ko-col-header--long">LONG</div>
            <div class="ko-list">{longKOs.map(renderCard)}</div>
          </div>
        </div>

        {copiedIsin && (
          <div class="copy-toast num" role="status" aria-live="polite">
            Copied {copiedIsin}
          </div>
        )}
      </section>
    </div>
  );
}
