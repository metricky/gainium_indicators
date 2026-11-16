import { OHLCV } from '../types/candles'
import { PercentileResult } from '../types/result'
import { Float64CircularArray, ohlcvValue } from '../util'
import { LightIndicator, LightIndicatorState } from '../util/indicator'

/** Default CMF length. */
export const CMF_DEFAULT_LENGTH = 20
/** Longest CMF length accepted. */
export const CMF_MAX_LENGTH = 1000

/**
 * CMF length with the default applied (missing / null / '' = 20); `null`
 * when present but not an integer in 1…1000.
 */
export function resolveCMFLength(
  length?: number | string | null,
): number | null {
  const n =
    length === undefined || length === null || length === ''
      ? CMF_DEFAULT_LENGTH
      : +length
  return Number.isInteger(n) && n >= 1 && n <= CMF_MAX_LENGTH ? n : null
}

/**
 * Chaikin Money Flow (CMF)
 * Type: Volume-Weighted Money-Flow Oscillator, −1…+1
 *
 * As TradingView's built-in Chaikin Money Flow:
 *
 * - multiplier = ((close − low) − (high − close)) / (high − low), 0 when
 *   high == low
 * - money-flow volume = multiplier × volume
 * - CMF = Σ mfv(n) / Σ volume(n), 0 when Σ volume(n) is 0
 *
 * (TradingView shows no value when the volume sum is 0; a bot needs a
 * number, and 0 — no flow either way — is the honest one.)
 *
 * The result is `{ value }`, the shape of MFI's, so the engine's generic value
 * comparison reads it the same way. First value on the n-th candle. The sums
 * are taken over the window each bar (not kept running), so a run of zero
 * volume gives exactly 0.
 *
 * Candle Input Type: OHLCV
 *
 * @see https://school.stockcharts.com/doku.php?id=technical_indicators:chaikin_money_flow_cmf
 */
export class CMF extends LightIndicator<PercentileResult, OHLCV> {
  private readonly mfv: Float64CircularArray
  private readonly volume: Float64CircularArray

  /** @param interval Length n (default 20). */
  constructor(public readonly interval: number = CMF_DEFAULT_LENGTH) {
    super(1, ohlcvValue, 0)
    this.mfv = new Float64CircularArray(interval)
    this.volume = new Float64CircularArray(interval)
  }

  protected calculate(): PercentileResult | null {
    const l = this._history.last
    const range = l.high - l.low
    const multiplier =
      range === 0 ? 0 : (l.close - l.low - (l.high - l.close)) / range
    this.mfv.add(multiplier * l.volume)
    if (!this.volume.add(l.volume)) {
      return null
    }
    let sumMfv = 0
    let sumVolume = 0
    const n = this.interval
    for (let i = 0; i < n; i++) {
      sumMfv += this.mfv.array[i]
      sumVolume += this.volume.array[i]
    }
    return { value: sumVolume === 0 ? 0 : sumMfv / sumVolume }
  }

  exportState(): LightIndicatorState {
    return {
      bin: [],
      circ: [this.mfv.exportState(), this.volume.exportState()],
      child: [],
      parent: super.exportState(),
    }
  }

  restoreState(state: LightIndicatorState): void {
    if (!state.parent) {
      throw new Error('Invalid state: parent state is missing')
    }
    if (!state.circ || state.circ.length < 2) {
      throw new Error('Invalid state: circular buffer states are missing')
    }
    this.mfv.restoreState(state.circ[0])
    this.volume.restoreState(state.circ[1])
    super.restoreState(state.parent)
  }
}
