import { LightIndicator } from '../util/indicator'

/**
 * Arnaud Legoux Moving Average (ALMA)
 * Type: Low-Lag Smoothing Indicator
 *
 * A Gaussian-weighted average over the window, with the bell's peak shifted
 * toward the newest bars by `offset`, as TradingView's `ta.alma` (floor off):
 *
 * - m = offset × (n − 1), s = n / sigma
 * - wᵢ = exp(−(i − m)² / (2s²)), i = 0 (oldest) … n − 1 (newest)
 * - ALMA = Σ wᵢ × priceᵢ / Σ wᵢ
 *
 * Defaults offset 0.85 / sigma 6 are TradingView's. First value on the n-th
 * input; a non-finite input in the window gives NaN.
 *
 * Candle Input Type: Numeric (typically Close price)
 */
export class ALMA extends LightIndicator {
  private readonly interval: number
  private readonly weights: Float64Array

  /**
   * @param interval Window length n.
   * @param offset Peak position, 0 (oldest) … 1 (newest). Default 0.85.
   * @param sigma Bell width: larger is sharper. Default 6.
   */
  constructor(interval: number, offset: number = 0.85, sigma: number = 6) {
    super(interval, 0, 0)
    this.interval = interval
    this.weights = new Float64Array(interval)
    const m = offset * (interval - 1)
    const sd = interval / sigma
    let norm = 0
    for (let i = 0; i < interval; i++) {
      const w = Math.exp(-Math.pow(i - m, 2) / (2 * sd * sd))
      this.weights[i] = w
      norm += w
    }
    for (let i = 0; i < interval; i++) {
      this.weights[i] /= norm
    }
  }

  protected calculate(): number | null {
    const h = this._history
    if (!h.isFilled) {
      return null
    }
    const arr = h.array
    const start = h.index // oldest entry once the buffer is full
    const n = this.interval
    let sum = 0
    for (let i = 0; i < n; i++) {
      sum += arr[(start + i) % n] * this.weights[i]
    }
    return sum
  }
}
