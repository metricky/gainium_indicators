import { LightIndicator } from '../util/indicator'

/**
 * Least Squares Moving Average (LSMA)
 * Type: Regression/Low-Lag Smoothing Indicator
 *
 * The least-squares line fitted through the last n inputs, read at the
 * newest bar minus `offset` — TradingView's `ta.linreg(source, n, offset)`:
 *
 * - x = 0 (oldest) … n − 1 (newest); slope and intercept by least squares
 * - LSMA = intercept + slope × (n − 1 − offset)
 *
 * Offset 0 (the built-in LSMA's default) is the regression's endpoint. With
 * n = 1 the line is the input itself. First value on the n-th input; a
 * non-finite input in the window gives NaN.
 *
 * Candle Input Type: Numeric (typically Close price)
 */
export class LSMA extends LightIndicator {
  private readonly interval: number
  private readonly offset: number
  private readonly sumX: number
  private readonly denominator: number

  /**
   * @param interval Regression length n.
   * @param offset Bars back from the newest to read the line at (default 0).
   */
  constructor(interval: number, offset: number = 0) {
    super(interval, 0, 0)
    this.interval = interval
    this.offset = offset
    const n = interval
    this.sumX = (n * (n - 1)) / 2
    const sumX2 = ((n - 1) * n * (2 * n - 1)) / 6
    this.denominator = n * sumX2 - this.sumX * this.sumX
  }

  protected calculate(): number | null {
    const h = this._history
    if (!h.isFilled) {
      return null
    }
    const n = this.interval
    if (n === 1) {
      return h.last
    }
    const arr = h.array
    const start = h.index // oldest entry once the buffer is full
    let sumY = 0
    let sumXY = 0
    for (let i = 0; i < n; i++) {
      const y = arr[(start + i) % n]
      sumY += y
      sumXY += i * y
    }
    const slope = (n * sumXY - this.sumX * sumY) / this.denominator
    const intercept = (sumY - slope * this.sumX) / n
    return intercept + slope * (n - 1 - this.offset)
  }
}
