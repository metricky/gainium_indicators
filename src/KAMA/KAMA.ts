import { lastIndexOfEnum } from '../util'
import { LightIndicator } from '../util/indicator'

enum KAMAState {
  CURRENT = 0,
}

/**
 * Kaufman Adaptive Moving Average (KAMA)
 * Type: Adaptive Trend-Following/Smoothing Indicator
 *
 * Perry Kaufman's average moves fast when price trends cleanly and slows
 * down when price chops. The efficiency ratio ER = |net change over n| /
 * Σ|bar-to-bar change over n| (0 when nothing moved) picks a smoothing
 * constant between a fast and a slow EMA's, squared:
 *
 * - α = (ER × (2/(fast+1) − 2/(slow+1)) + 2/(slow+1))²
 * - KAMA = α × price + (1 − α) × KAMA[1]
 *
 * Seeded like the classic Pine script (`nz(kama[1], src)`): the first value
 * arrives on the (n+1)-th input, when the efficiency ratio first exists, and
 * equals that input. Fast 2 / slow 30 are Kaufman's (and TradingView's)
 * defaults.
 *
 * A non-finite input inside the window is a gap: the line restarts from the
 * first clean window afterwards (NaN on the gap bars once seeded, as EMA).
 *
 * Candle Input Type: Numeric (typically Close price)
 */
export class KAMA extends LightIndicator {
  private readonly interval: number
  private readonly fastAlpha: number
  private readonly slowAlpha: number

  /**
   * @param interval Efficiency-ratio length n (TradingView default 14).
   * @param fast Fast EMA length (default 2).
   * @param slow Slow EMA length (default 30).
   */
  constructor(interval: number, fast: number = 2, slow: number = 30) {
    super(interval + 1, 0, lastIndexOfEnum(KAMAState), NaN)
    this.interval = interval
    this.fastAlpha = 2 / (fast + 1)
    this.slowAlpha = 2 / (slow + 1)
  }

  protected calculate(): number | null {
    const s = this._state
    const h = this._history
    if (!h.isFilled) {
      return null
    }
    const size = this.interval + 1
    const arr = h.array
    const start = h.index // oldest entry once the buffer is full
    let volatility = 0
    let prevValue = arr[start]
    if (!isFinite(prevValue)) {
      return this.gap()
    }
    for (let i = 1; i < size; i++) {
      const v = arr[(start + i) % size]
      if (!isFinite(v)) {
        return this.gap()
      }
      volatility += Math.abs(v - prevValue)
      prevValue = v
    }
    const price = h.last
    const mom = Math.abs(price - arr[start])
    const er = volatility !== 0 ? mom / volatility : 0
    const alpha = Math.pow(
      er * (this.fastAlpha - this.slowAlpha) + this.slowAlpha,
      2,
    )
    const prev = isNaN(s[KAMAState.CURRENT]) ? price : s[KAMAState.CURRENT]
    s[KAMAState.CURRENT] = alpha * price + (1 - alpha) * prev
    return s[KAMAState.CURRENT]
  }

  private gap(): number | null {
    const seeded = !isNaN(this._state[KAMAState.CURRENT])
    this._state[KAMAState.CURRENT] = NaN
    return seeded ? NaN : null
  }
}
