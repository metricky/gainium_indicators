import { HLC } from '../types/candles'
import { PercentileResult } from '../types/result'
import { Float64CircularArray, hlcValue, lastIndexOfEnum } from '../util'
import { LightIndicator, LightIndicatorState } from '../util/indicator'

enum CHOPState {
  PREV_CLOSE = 0,
}

/** Default Choppiness Index length. */
export const CHOP_DEFAULT_LENGTH = 14
/** Longest Choppiness Index length accepted. */
export const CHOP_MAX_LENGTH = 1000

/**
 * Choppiness length with the default applied (missing / null / '' = 14);
 * `null` when present but not an integer in 2…1000 (log10(1) = 0).
 */
export function resolveChopLength(
  length?: number | string | null,
): number | null {
  const n =
    length === undefined || length === null || length === ''
      ? CHOP_DEFAULT_LENGTH
      : +length
  return Number.isInteger(n) && n >= 2 && n <= CHOP_MAX_LENGTH ? n : null
}

/**
 * Choppiness Index (CHOP)
 * Type: Trend/Range Regime Indicator, 0…100
 *
 * E. W. Dreiss's index, as TradingView's built-in:
 * `100 × log10(Σ ATR(1), n / (highest(n) − lowest(n))) / log10(n)` — ATR(1) is
 * the bar's true range. High values: price wanders back and forth inside its
 * range (choppy, conventionally above 61.8); low values: it travels (trend,
 * below 38.2).
 *
 * - When the n-bar range is 0 (a dead market) the value is 100: nothing is
 *   trending. (TradingView shows no value there.)
 * - Every true range in the window has a previous close, so the first value
 *   arrives on candle n + 1. (TradingView also shows one on candle n, using
 *   high − low for its very first bar; that value depends on where the
 *   chart starts, so it is not produced here.)
 *
 * The result is `{ value }`, the shape of MFI's, so the engine's generic value
 * comparison reads it the same way.
 *
 * Candle Input Type: HLC
 *
 * @see https://www.tradingview.com/support/solutions/43000501980-choppiness-index-chop/
 */
export class CHOP extends LightIndicator<PercentileResult, HLC> {
  private readonly tr: Float64CircularArray
  private readonly highs: Float64CircularArray
  private readonly lows: Float64CircularArray
  private readonly logN: number

  /** @param interval Length n, ≥ 2 (default 14). */
  constructor(public readonly interval: number = CHOP_DEFAULT_LENGTH) {
    super(1, hlcValue, lastIndexOfEnum(CHOPState), NaN)
    if (!(interval >= 2)) {
      throw new Error(`CHOP: length must be at least 2, got ${interval}`)
    }
    this.tr = new Float64CircularArray(interval)
    this.highs = new Float64CircularArray(interval)
    this.lows = new Float64CircularArray(interval)
    this.logN = Math.log10(interval)
  }

  protected calculate(): PercentileResult | null {
    const s = this._state
    const l = this._history.last
    const prevClose = s[CHOPState.PREV_CLOSE]
    s[CHOPState.PREV_CLOSE] = l.close
    if (isNaN(prevClose)) {
      return null
    }
    const tr = Math.max(
      l.high - l.low,
      Math.abs(l.high - prevClose),
      Math.abs(l.low - prevClose),
    )
    this.tr.add(tr)
    this.highs.add(l.high)
    if (!this.lows.add(l.low)) {
      return null
    }
    let sumTr = 0
    let highest = -Infinity
    let lowest = Infinity
    for (let i = 0; i < this.interval; i++) {
      sumTr += this.tr.array[i]
      if (this.highs.array[i] > highest) highest = this.highs.array[i]
      if (this.lows.array[i] < lowest) lowest = this.lows.array[i]
    }
    const range = highest - lowest
    if (range === 0) {
      return { value: 100 }
    }
    return { value: (100 * Math.log10(sumTr / range)) / this.logN }
  }

  exportState(): LightIndicatorState {
    return {
      bin: [],
      circ: [
        this.tr.exportState(),
        this.highs.exportState(),
        this.lows.exportState(),
      ],
      child: [],
      parent: super.exportState(),
    }
  }

  restoreState(state: LightIndicatorState): void {
    if (!state.parent) {
      throw new Error('Invalid state: parent state is missing')
    }
    if (!state.circ || state.circ.length < 3) {
      throw new Error('Invalid state: circular buffer states are missing')
    }
    this.tr.restoreState(state.circ[0])
    this.highs.restoreState(state.circ[1])
    this.lows.restoreState(state.circ[2])
    super.restoreState(state.parent)
  }
}
