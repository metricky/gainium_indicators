import { describe, it } from 'mocha'
import { expect } from 'chai'
import {
  OBV,
  OBV_MA_TYPES,
  obvCondition,
  obvWarmup,
  resolveOBVSettings,
} from '../src/OBV/OBV'
import { DIV } from '../src/DIV/DIV'
import { createIndicator, feedCandle, getWarmupCandles } from '../src/factory'
import { IndicatorEnum, MAEnum } from '../src/types/config'
import { OBVResult } from '../src/types/result'
import { OHLCV } from '../src/types/candles'

/** A deterministic random walk with volume; closes on a 0.01 tick, so equal closes occur. */
function walk(count: number, seed = 246813579): OHLCV[] {
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
  const out: OHLCV[] = []
  let price = 100
  for (let i = 0; i < count; i++) {
    const open = price
    price = Math.max(
      1,
      Math.round(price * (1 + (rand() - 0.5) * 0.004) * 100) / 100,
    )
    const close = price
    const high = Math.max(open, close) + rand() * 0.3
    const low = Math.min(open, close) - rand() * 0.3
    out.push({
      open,
      high,
      low,
      close,
      volume: Math.round(rand() * 100000) / 100,
    })
  }
  return out
}

const c = (close: number, volume: number): OHLCV => ({
  open: close,
  high: close,
  low: close,
  close,
  volume,
})

/** OBV from scratch: 0 on the first candle, ± volume by the close's direction. */
function referenceObv(candles: OHLCV[]): number[] {
  const out: number[] = []
  let obv = 0
  candles.forEach((k, i) => {
    if (i > 0) {
      if (k.close > candles[i - 1].close) obv += k.volume
      else if (k.close < candles[i - 1].close) obv -= k.volume
    }
    out.push(obv)
  })
  return out
}

function referenceSma(v: number[], n: number): Array<number | null> {
  return v.map((_, i) =>
    i < n - 1 ? null : v.slice(i - n + 1, i + 1).reduce((a, b) => a + b, 0) / n,
  )
}

function referenceEma(v: number[], n: number): Array<number | null> {
  const a = 2 / (n + 1)
  const out: Array<number | null> = []
  let e = NaN
  v.forEach((x, i) => {
    if (i < n - 1) {
      out.push(null)
      return
    }
    e =
      i === n - 1
        ? v.slice(0, n).reduce((p, q) => p + q, 0) / n
        : a * x + (1 - a) * e
    out.push(e)
  })
  return out
}

describe('On-Balance Volume', () => {
  it('hand-traced: adds on up closes, subtracts on down, holds on equal', () => {
    const obv = new OBV(MAEnum.sma, 2)
    const got = [c(10, 100), c(11, 200), c(11, 300), c(9, 400), c(12, 500)].map(
      (k) => obv.next(k),
    )
    expect(got).to.deep.equal([
      null,
      { obv: 200, ma: 100 },
      { obv: 200, ma: 200 },
      { obv: -200, ma: 0 },
      { obv: 300, ma: 50 },
    ])
  })

  it('matches a from-scratch OBV + SMA / EMA on a random walk', () => {
    const candles = walk(600)
    const line = referenceObv(candles)
    for (const [type, ref] of [
      [MAEnum.sma, referenceSma],
      [MAEnum.ema, referenceEma],
    ] as const) {
      for (const n of [1, 5, 20]) {
        const obv = new OBV(type, n)
        const ma = ref(line, n)
        candles.forEach((k, i) => {
          const r = obv.next(k)
          if (ma[i] === null) {
            expect(r, `${type}${n} #${i}`).to.equal(null)
          } else {
            expect(r!.obv, `${type}${n} obv #${i}`).to.be.closeTo(line[i], 1e-6)
            expect(r!.ma, `${type}${n} ma #${i}`).to.be.closeTo(
              ma[i] as number,
              1e-6,
            )
          }
        })
      }
    }
  })

  it('every accepted MA type builds and produces values', () => {
    const candles = walk(300)
    for (const t of OBV_MA_TYPES) {
      const obv = new OBV(t, 10)
      candles.forEach((k) => obv.next(k))
      expect(obv.result, t).to.not.equal(null)
      expect(isFinite(obv.result!.ma), t).to.equal(true)
    }
  })

  it('resolves settings: defaults, case, refusals', () => {
    expect(resolveOBVSettings()).to.deep.equal({
      maType: MAEnum.sma,
      maLength: 20,
    })
    expect(resolveOBVSettings(null, null)).to.deep.equal({
      maType: MAEnum.sma,
      maLength: 20,
    })
    expect(resolveOBVSettings('EMA', '14')).to.deep.equal({
      maType: MAEnum.ema,
      maLength: 14,
    })
    for (const t of ['vwma', 'price', 'mcginley', 'nope']) {
      expect(resolveOBVSettings(t, 20), t).to.equal(null)
    }
    for (const n of [0, -1, 1.5, 1001, 'x']) {
      expect(resolveOBVSettings('sma', n as number), String(n)).to.equal(null)
    }
    expect(() => new OBV('vwma', 20)).to.throw()
  })

  it('export / restore round trip continues identically', () => {
    const candles = walk(200)
    for (const t of [MAEnum.sma, MAEnum.ema, MAEnum.kama]) {
      const whole = new OBV(t, 10)
      const expected = candles.map((k) => whole.next(k))
      for (const cut of [1, 9, 10, 77]) {
        const first = new OBV(t, 10)
        const got: Array<OBVResult | null> = []
        candles.slice(0, cut).forEach((k) => got.push(first.next(k)))
        const second = new OBV(t, 10)
        second.restoreState(first.exportState())
        candles.slice(cut).forEach((k) => got.push(second.next(k)))
        expect(got, `${t} cut ${cut}`).to.deep.equal(expected)
      }
    }
  })

  it('is built, warmed up and fed through the factory', () => {
    const config = { type: IndicatorEnum.obv } as const
    const ind = createIndicator(config)
    expect(ind).to.be.instanceOf(OBV)
    expect([ind.maType, ind.maLength]).to.deep.equal([MAEnum.sma, 20])
    expect(getWarmupCandles(config)).to.equal(21)
    expect(
      getWarmupCandles({
        type: IndicatorEnum.obv,
        obvMaType: MAEnum.ema,
        obvMaLength: 20,
      }),
    ).to.equal(211)
    expect(
      getWarmupCandles({
        type: IndicatorEnum.obv,
        obvMaType: MAEnum.hma,
        obvMaLength: 16,
      }),
    ).to.equal(28)
    expect(
      getWarmupCandles({
        type: IndicatorEnum.obv,
        obvMaType: MAEnum.rma,
        obvMaLength: 14,
      }),
    ).to.equal(281)
    expect(
      createIndicator({ type: IndicatorEnum.obv, obvMaType: 'vwma' }),
    ).to.equal(null)
    expect(
      createIndicator({ type: IndicatorEnum.obv, obvMaLength: 0 }),
    ).to.equal(null)
    const direct = new OBV()
    for (const k of walk(100)) {
      feedCandle(ind, {
        o: k.open,
        h: k.high,
        l: k.low,
        c: k.close,
        v: k.volume,
      })
      direct.next(k)
    }
    expect(ind.result).to.not.equal(null)
    expect(ind.result).to.deep.equal(direct.result)
  })
})

describe('obvCondition', () => {
  const r = (obv: number, ma: number): OBVResult => ({ obv, ma })

  it('gt / lt: OBV above / below its MA', () => {
    expect(obvCondition(r(5, 3), null, { condition: 'gt' })).to.equal(true)
    expect(obvCondition(r(3, 5), null, { condition: 'gt' })).to.equal(false)
    expect(obvCondition(r(3, 5), null, { condition: 'lt' })).to.equal(true)
    expect(obvCondition(r(5, 5), null, { condition: 'lt' })).to.equal(false)
    expect(obvCondition(r(5, 5), null, { condition: 'gt' })).to.equal(false)
  })

  it('cu / cd: crossing, touching counts on the previous bar', () => {
    expect(obvCondition(r(6, 5), r(4, 5), { condition: 'cu' })).to.equal(true)
    expect(obvCondition(r(6, 5), r(5, 5), { condition: 'cu' })).to.equal(true)
    expect(obvCondition(r(6, 5), r(5.5, 5), { condition: 'cu' })).to.equal(
      false,
    )
    expect(obvCondition(r(5, 5), r(4, 5), { condition: 'cu' })).to.equal(false)
    expect(obvCondition(r(4, 5), r(6, 5), { condition: 'cd' })).to.equal(true)
    expect(obvCondition(r(4, 5), r(5, 5), { condition: 'cd' })).to.equal(true)
    expect(obvCondition(r(4, 5), r(4.5, 5), { condition: 'cd' })).to.equal(
      false,
    )
  })

  it('hand-traced bars of the OBV(sma 2) scenario', () => {
    const obv = new OBV(MAEnum.sma, 2)
    const res = [c(10, 100), c(11, 200), c(11, 300), c(9, 400), c(12, 500)].map(
      (k) => obv.next(k),
    )
    expect(obvCondition(res[1], res[0], { condition: 'gt' })).to.equal(true)
    expect(obvCondition(res[2], res[1], { condition: 'gt' })).to.equal(false)
    expect(obvCondition(res[3], res[2], { condition: 'cd' })).to.equal(true)
    expect(obvCondition(res[4], res[3], { condition: 'cu' })).to.equal(true)
    expect(obvCondition(res[4], res[3], { condition: 'cd' })).to.equal(false)
  })

  it('missing data, JSON nulls and unknown conditions are false', () => {
    expect(obvCondition(null, null, { condition: 'gt' })).to.equal(false)
    expect(obvCondition(undefined, r(1, 2), { condition: 'cu' })).to.equal(
      false,
    )
    expect(obvCondition(r(6, 5), null, { condition: 'cu' })).to.equal(false)
    expect(
      obvCondition({ obv: null, ma: 3 } as unknown as OBVResult, null, {
        condition: 'gt',
      }),
    ).to.equal(false)
    expect(obvCondition(r(6, 5), r(4, 5), { condition: 'bw' })).to.equal(false)
    expect(obvCondition(r(6, 5), r(4, 5))).to.equal(false)
  })

  it('a gap within 1e-9 of the level counts as equal', () => {
    expect(
      obvCondition(r(1e6 + 1e-6, 1e6), null, { condition: 'gt' }),
    ).to.equal(false)
    expect(obvCondition(r(1e6 + 1, 1e6), null, { condition: 'gt' })).to.equal(
      true,
    )
  })

  it('does not depend on the candle OBV started at', () => {
    const candles = walk(4000, 13579)
    const offset = 337
    const conditions = ['gt', 'lt', 'cu', 'cd']
    for (const t of OBV_MA_TYPES) {
      for (const n of [5, 20, 50]) {
        const warmup = obvWarmup(t, n)
        expect(warmup, `${t}${n} warmup`).to.equal(
          getWarmupCandles({
            type: IndicatorEnum.obv,
            obvMaType: t,
            obvMaLength: n,
          }),
        )
        const a = new OBV(t, n)
        const b = new OBV(t, n)
        const ra = candles.map((k) => a.next(k))
        const rb: Array<OBVResult | null> = candles.map((k, i) =>
          i >= offset ? b.next(k) : null,
        )
        let compared = 0
        let fired = 0
        for (let i = offset + warmup - 1; i < candles.length; i++) {
          for (const condition of conditions) {
            const da = obvCondition(ra[i], ra[i - 1], { condition })
            const db = obvCondition(rb[i], rb[i - 1], { condition })
            expect(db, `${t}${n} ${condition} bar ${i}`).to.equal(da)
            compared++
            if (da) fired++
          }
        }
        expect(compared, `${t}${n}`).to.be.greaterThan(1000)
        expect(fired, `${t}${n}`).to.be.greaterThan(0)
        // the levels themselves differ: only the decision is start-independent
        expect(ra[candles.length - 1]!.obv).to.not.equal(
          rb[candles.length - 1]!.obv,
        )
      }
    }
  })
})

describe('Divergence on OBV', () => {
  it('finds OBV / CMF divergences and keeps its state through export / restore', () => {
    const candles = walk(600, 424242)
    const whole = new DIV(['obv', 'cmf'], 3, 1, 1, 60)
    const expected = candles.map((k) => whole.next(k))
    const total = expected.reduce(
      (s, r) =>
        s +
        (r
          ? r.posdivergence +
            r.negdivergence +
            r.posdivergencehidden +
            r.negdivergencehidden
          : 0),
      0,
    )
    expect(total).to.be.greaterThan(0)
    // DIV restores its own last export (the preview pattern): run on, rewind,
    // run the same candles again
    const div = new DIV(['obv', 'cmf'], 3, 1, 1, 60)
    candles.slice(0, 300).forEach((k) => div.next(k))
    const state = div.exportState()
    const once = candles.slice(300).map((k) => div.next(k))
    div.restoreState(state)
    const again = candles.slice(300).map((k) => div.next(k))
    expect(again).to.deep.equal(once)
    expect(once).to.deep.equal(expected.slice(300))
  })

  it('OBV divergences do not depend on the start candle', () => {
    const candles = walk(1500, 8642)
    const offset = 211
    const a = new DIV(['obv'], 3, 1, 1, 60)
    const b = new DIV(['obv'], 3, 1, 1, 60)
    const ra = candles.map((k) => a.next(k))
    const rb = candles.map((k, i) => (i >= offset ? b.next(k) : null))
    // after DIV's own warmup (200) the pivots both runs see are the same
    for (let i = offset + 200; i < candles.length; i++) {
      expect(rb[i], `bar ${i}`).to.deep.equal(ra[i])
    }
  })

  it('reaches DIV through the factory with the enum values', () => {
    const div = createIndicator({
      type: IndicatorEnum.div,
      oscillators: [IndicatorEnum.obv, IndicatorEnum.cmf],
    })
    expect(div).to.be.instanceOf(DIV)
    feedCandle(div, { o: 1, h: 1, l: 1, c: 1, v: 1 })
    expect(div.result).to.not.equal(null)
  })
})
