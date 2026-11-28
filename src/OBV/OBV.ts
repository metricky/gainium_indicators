import { OHLCV } from '../types/candles'
import { MAEnum } from '../types/config'
import { OBVResult } from '../types/result'
import { lastIndexOfEnum, ohlcvValue } from '../util'
import { lineCondition, resultNumber } from '../util/condition'
import { LightIndicator, LightIndicatorState } from '../util/indicator'
import { ALMA } from '../ALMA/ALMA'
import { DEMA } from '../DEMA/DEMA'
import { EMA } from '../EMA/EMA'
import { HMA } from '../HMA/HMA'
import { KAMA } from '../KAMA/KAMA'
import { LSMA } from '../LSMA/LSMA'
import { RMA } from '../RMA/RMA'
import { SMA } from '../SMA/SMA'
import { TEMA } from '../TEMA/TEMA'
import { WMA } from '../WMA/WMA'

enum OBVState {
  OBV = 0,
  PREV_CLOSE = 1,
}

/** Default MA of the OBV line. */
export const OBV_DEFAULT_MA_TYPE = MAEnum.sma
/** Default length of the OBV line's MA. */
export const OBV_DEFAULT_MA_LENGTH = 20
/** Longest MA length accepted for the OBV line. */
export const OBV_MAX_MA_LENGTH = 1000

/**
 * The MA types the OBV line can be averaged with: every single-series average.
 * Not `vwma` (needs volume of the series itself), not `price` (no average),
 * not `mcginley` (defined for a positive series only; OBV crosses zero).
 */
export const OBV_MA_TYPES: readonly MAEnum[] = [
  MAEnum.sma,
  MAEnum.ema,
  MAEnum.wma,
  MAEnum.dema,
  MAEnum.tema,
  MAEnum.hma,
  MAEnum.rma,
  MAEnum.kama,
  MAEnum.alma,
  MAEnum.lsma,
]

/**
 * OBV's MA settings with defaults applied: missing / null / '' type = sma,
 * missing / null / '' length = 20; the type in any case. `null` when a
 * setting is present but unusable (a type outside `OBV_MA_TYPES`, a length
 * that is not an integer in 1…1000) — the indicator cannot be built.
 */
export function resolveOBVSettings(
  maType?: MAEnum | string | null,
  maLength?: number | string | null,
): { maType: MAEnum; maLength: number } | null {
  const type =
    maType === undefined || maType === null || maType === ''
      ? OBV_DEFAULT_MA_TYPE
      : (String(maType).toLowerCase() as MAEnum)
  if (!OBV_MA_TYPES.includes(type)) {
    return null
  }
  const length =
    maLength === undefined || maLength === null || maLength === ''
      ? OBV_DEFAULT_MA_LENGTH
      : +maLength
  if (!Number.isInteger(length) || length < 1 || length > OBV_MAX_MA_LENGTH) {
    return null
  }
  return { maType: type, maLength: length }
}

/**
 * Candles OBV needs before `obvCondition` no longer depends on the candle the
 * indicator started at — on the newest bar AND the previous one, which the
 * crossings read.
 *
 * OBV from two start points differs by a constant. Every window average
 * passes a constant through unchanged (weights sum to 1), so once its window
 * is full the gap is identical: sma / wma / alma / lsma from `length`, hma
 * from its first value. The recursive ones keep a trace of their seed
 * that decays by (1 − α) a bar; they get enough bars for it to fall below
 * e⁻²⁰ (ema 10·(n+1), rma 20·n, plus the seed delay of dema / tema). KAMA's
 * α floor is (2/31)², too slow to bound the same way: it gets `length +
 * 1000`, after which a trace is left only through long flat stretches. Plus
 * one bar for the previous result.
 */
export function obvWarmup(maType: MAEnum, maLength: number): number {
  const n = maLength
  switch (maType) {
    case MAEnum.hma:
      // this package's HMA feeds its half-length WMA only once the full one
      // is ready: first value on candle n + ⌊n/2⌋ + ⌊√n⌋ − 2
      return n + Math.floor(n / 2) + Math.floor(Math.sqrt(n))
    case MAEnum.ema:
      return 10 * (n + 1) + 1
    case MAEnum.dema:
      return n + 10 * (n + 1) + 1
    case MAEnum.tema:
      return 2 * n + 10 * (n + 1) + 1
    case MAEnum.rma:
      return 20 * n + 1
    case MAEnum.kama:
      return n + 1000 + 1
    default:
      return n + 1
  }
}

type NumericMA = { next(v: number): number | null } & {
  exportState(): LightIndicatorState
  restoreState(s: LightIndicatorState): void
}

function createOBVMovingAverage(maType: MAEnum, length: number): NumericMA {
  switch (maType) {
    case MAEnum.ema:
      return new EMA(length)
    case MAEnum.wma:
      return new WMA(length)
    case MAEnum.dema:
      return new DEMA(length)
    case MAEnum.tema:
      return new TEMA(length)
    case MAEnum.hma:
      return new HMA(length)
    case MAEnum.rma:
      return new RMA(length)
    case MAEnum.kama:
      return new KAMA(length)
    case MAEnum.alma:
      return new ALMA(length)
    case MAEnum.lsma:
      return new LSMA(length)
    default:
      return new SMA(length)
  }
}

/**
 * On-Balance Volume (OBV)
 * Type: Cumulative Volume-Flow Indicator
 *
 * Joe Granville's running total of volume signed by the close's direction,
 * as TradingView's `ta.obv` (`ta.cum(math.sign(ta.change(close)) * volume)`):
 *
 * - first candle: OBV = 0
 * - close > previous close: OBV += volume; close < previous close: OBV −= volume
 * - equal closes: unchanged
 *
 * The result also carries a moving average of the OBV line (`ma`), because
 * OBV's own level only reflects where the indicator started counting: a bot
 * compares OBV with its average (`obvCondition`), never with a number. The
 * result is null until the average has its first value.
 *
 * A candle with a non-finite close is skipped (OBV unchanged, the previous
 * close kept); a non-finite volume counts as 0.
 *
 * Candle Input Type: OHLCV (close and volume)
 *
 * @see https://www.investopedia.com/terms/o/onbalancevolume.asp
 */
export class OBV extends LightIndicator<OBVResult, OHLCV> {
  private readonly ma: NumericMA
  public readonly maType: MAEnum
  public readonly maLength: number

  /**
   * @param maType MA of the OBV line, one of `OBV_MA_TYPES` (default sma).
   * @param maLength Its length, 1…1000 (default 20).
   * @throws on settings `resolveOBVSettings` refuses.
   */
  constructor(
    maType: MAEnum | string = OBV_DEFAULT_MA_TYPE,
    maLength: number = OBV_DEFAULT_MA_LENGTH,
  ) {
    super(1, ohlcvValue, lastIndexOfEnum(OBVState), NaN)
    const settings = resolveOBVSettings(maType, maLength)
    if (!settings) {
      throw new Error(`OBV: unusable MA settings ${maType} / ${maLength}`)
    }
    this.maType = settings.maType
    this.maLength = settings.maLength
    this.ma = createOBVMovingAverage(settings.maType, settings.maLength)
  }

  protected calculate(): OBVResult | null {
    const s = this._state
    const l = this._history.last
    const close = +l.close
    if (isNaN(s[OBVState.OBV])) {
      s[OBVState.OBV] = 0
    }
    if (isFinite(close)) {
      const prevClose = s[OBVState.PREV_CLOSE]
      const volume = isFinite(+l.volume) ? +l.volume : 0
      if (!isNaN(prevClose)) {
        if (close > prevClose) {
          s[OBVState.OBV] += volume
        } else if (close < prevClose) {
          s[OBVState.OBV] -= volume
        }
      }
      s[OBVState.PREV_CLOSE] = close
    }
    const obv = s[OBVState.OBV]
    const ma = this.ma.next(obv)
    if (ma === null || isNaN(ma)) {
      return null
    }
    return { obv, ma }
  }

  exportState(): LightIndicatorState {
    return {
      bin: [],
      circ: [],
      child: [this.ma.exportState()],
      parent: super.exportState(),
    }
  }

  restoreState(state: LightIndicatorState): void {
    if (!state.parent) {
      throw new Error('Invalid state: parent state is missing')
    }
    if (!state.child?.length) {
      throw new Error('Invalid state: MA state is missing')
    }
    this.ma.restoreState(state.child[0])
    super.restoreState(state.parent)
  }
}

/** Settings `obvCondition` reads (the bot's `indicatorCondition`). */
export type OBVConditionSettings = {
  /** 'gt' | 'lt' | 'cu' | 'cd'; anything else is false. */
  condition?: string | null
}

/**
 * Relative size under which OBV and its MA count as equal. The two come from
 * long floating-point sums whose rounding depends on where counting started;
 * snapping their gap to 0 at this scale keeps the decision start-independent.
 */
const OBV_EQUAL_TOLERANCE = 1e-9

const obvGap = (r: Partial<OBVResult> | null | undefined): number => {
  if (!r) {
    return NaN
  }
  const obv = resultNumber(r.obv)
  const ma = resultNumber(r.ma)
  const gap = obv - ma
  const scale = Math.max(Math.abs(obv), Math.abs(ma), 1)
  return Math.abs(gap) <= OBV_EQUAL_TOLERANCE * scale ? 0 : gap
}

/**
 * The OBV bot condition, shared by main-app and the backtester: OBV against
 * its own moving average, never against a level (OBV's level depends on the
 * first candle seen).
 *
 * - `gt` / `lt`: OBV above / below its MA on `last` (`prev` unused).
 * - `cu` / `cd`: OBV crosses up / down through its MA — above (below) now and
 *   at or below (at or above) on `prev`, the engine's `lineCondition` rule.
 *
 * OBV and MA within a relative 1e-9 of each other count as equal. A missing
 * result or value is false (JSON nulls accepted).
 */
export const obvCondition = (
  last: Partial<OBVResult> | null | undefined,
  prev: Partial<OBVResult> | null | undefined,
  settings: OBVConditionSettings = {},
): boolean =>
  lineCondition(settings.condition, obvGap(last), 0, obvGap(prev), 0)
