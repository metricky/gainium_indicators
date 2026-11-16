import { describe, it } from 'mocha'
import { expect } from 'chai'
import { CMF, resolveCMFLength } from '../src/CMF/CMF'
import { CHOP, resolveChopLength } from '../src/CHOP/CHOP'
import { createIndicator, feedCandle, getWarmupCandles } from '../src/factory'
import { IndicatorEnum } from '../src/types/config'
import { PercentileResult } from '../src/types/result'
import { OHLCV } from '../src/types/candles'

function walk(count: number, seed = 192837465): OHLCV[] {
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
  const out: OHLCV[] = []
  let price = 100
  for (let i = 0; i < count; i++) {
    const open = price
    price = Math.max(1, price * (1 + (rand() - 0.5) * 0.02))
    const close = price
    const high = Math.max(open, close) + rand() * 0.8
    const low = Math.min(open, close) - rand() * 0.8
    out.push({ open, high, low, close, volume: rand() * 1000 })
  }
  return out
}

const k = (high: number, low: number, close: number, volume = 1): OHLCV => ({
  open: close,
  high,
  low,
  close,
  volume,
})

function referenceCmf(c: OHLCV[], n: number): Array<number | null> {
  return c.map((_, i) => {
    if (i < n - 1) return null
    let mfv = 0
    let vol = 0
    for (let j = i - n + 1; j <= i; j++) {
      const r = c[j].high - c[j].low
      mfv +=
        (r === 0 ? 0 : (2 * c[j].close - c[j].low - c[j].high) / r) *
        c[j].volume
      vol += c[j].volume
    }
    return vol === 0 ? 0 : mfv / vol
  })
}

function referenceChop(c: OHLCV[], n: number): Array<number | null> {
  return c.map((_, i) => {
    if (i < n) return null
    let atr = 0
    let hh = -Infinity
    let ll = Infinity
    for (let j = i - n + 1; j <= i; j++) {
      const pc = c[j - 1].close
      atr += Math.max(
        c[j].high - c[j].low,
        Math.abs(c[j].high - pc),
        Math.abs(c[j].low - pc),
      )
      hh = Math.max(hh, c[j].high)
      ll = Math.min(ll, c[j].low)
    }
    return hh === ll ? 100 : (100 * Math.log10(atr / (hh - ll))) / Math.log10(n)
  })
}

describe('Chaikin Money Flow', () => {
  it('hand-traced: multiplier, high == low, zero volume', () => {
    const cmf = new CMF(2)
    const got = [
      k(10, 8, 9.5, 100), // mult 0.5 → mfv 50
      k(12, 10, 10, 200), // mult −1 → mfv −200
      k(5, 5, 5, 300), // high == low → 0
      k(10, 8, 9, 0), // zero volume
      k(10, 8, 10, 0), // zero volume: Σ volume = 0
    ].map((c) => cmf.next(c))
    expect(got[0]).to.equal(null)
    expect(got[1]!.value).to.be.closeTo(-150 / 300, 1e-12)
    expect(got[2]!.value).to.be.closeTo(-200 / 500, 1e-12)
    expect(got[3]!.value).to.equal(0)
    expect(got[4]).to.deep.equal({ value: 0 })
  })

  it('a run of zero volume gives exactly 0 after volume left the window', () => {
    const cmf = new CMF(3)
    ;[k(10, 8, 9.7, 0.1), k(10, 8, 8.3, 0.2), k(10, 8, 9.1, 0.7)].forEach((c) =>
      cmf.next(c),
    )
    let last: PercentileResult | null = null
    for (let i = 0; i < 3; i++) last = cmf.next(k(10, 8, 9.9, 0))
    expect(last).to.deep.equal({ value: 0 })
  })

  it('matches a from-scratch CMF on a random walk and stays in −1…+1', () => {
    const candles = walk(500)
    for (const n of [1, 5, 20, 50]) {
      const cmf = new CMF(n)
      const ref = referenceCmf(candles, n)
      candles.forEach((c, i) => {
        const r = cmf.next(c)
        if (ref[i] === null) {
          expect(r, `CMF(${n}) #${i}`).to.equal(null)
        } else {
          expect(r!.value, `CMF(${n}) #${i}`).to.be.closeTo(
            ref[i] as number,
            1e-12,
          )
          expect(Math.abs(r!.value)).to.be.at.most(1)
        }
      })
    }
  })

  it('export / restore round trip continues identically', () => {
    const candles = walk(120)
    const whole = new CMF(20)
    const expected = candles.map((c) => whole.next(c))
    for (const cut of [1, 19, 20, 70]) {
      const first = new CMF(20)
      const got = candles.slice(0, cut).map((c) => first.next(c))
      const second = new CMF(20)
      second.restoreState(first.exportState())
      candles.slice(cut).forEach((c) => got.push(second.next(c)))
      expect(got, `cut ${cut}`).to.deep.equal(expected)
    }
  })

  it('is built, warmed up and fed through the factory', () => {
    expect(resolveCMFLength()).to.equal(20)
    expect(resolveCMFLength(0)).to.equal(null)
    expect(resolveCMFLength(1001)).to.equal(null)
    const config = { type: IndicatorEnum.cmf } as const
    const ind = createIndicator(config)
    expect(ind).to.be.instanceOf(CMF)
    expect(ind.interval).to.equal(20)
    expect(getWarmupCandles(config)).to.equal(20)
    expect(
      getWarmupCandles({ type: IndicatorEnum.cmf, cmfLength: 7 }),
    ).to.equal(7)
    expect(createIndicator({ type: IndicatorEnum.cmf, cmfLength: 0 })).to.equal(
      null,
    )
    const direct = new CMF(20)
    const candles = walk(60)
    candles.forEach((c, i) => {
      feedCandle(ind, {
        o: c.open,
        h: c.high,
        l: c.low,
        c: c.close,
        v: c.volume,
      })
      direct.next(c)
      if (i === 18) expect(ind.result).to.equal(null)
      if (i === 19) expect(ind.result).to.not.equal(null)
    })
    expect(ind.result).to.deep.equal(direct.result)
  })
})

describe('Choppiness Index', () => {
  it('hand-traced values', () => {
    const chop = new CHOP(2)
    const got = [
      k(10, 8, 9),
      k(11, 9, 10), // TR 2
      k(12, 10, 11), // TR 2; window high 12 low 9
      k(11.5, 9.5, 10), // TR 2; window high 12 low 9.5
    ].map((c) => chop.next(c))
    expect(got[0]).to.equal(null)
    expect(got[1]).to.equal(null)
    expect(got[2]!.value).to.be.closeTo(
      (100 * Math.log10(4 / 3)) / Math.log10(2),
      1e-12,
    )
    expect(got[3]!.value).to.be.closeTo(
      (100 * Math.log10(4 / 2.5)) / Math.log10(2),
      1e-12,
    )
  })

  it('a dead market (zero range) is 100', () => {
    const chop = new CHOP(3)
    let r: PercentileResult | null = null
    for (let i = 0; i < 5; i++) r = chop.next(k(5, 5, 5))
    expect(r).to.deep.equal({ value: 100 })
  })

  it('matches a from-scratch CHOP on a random walk', () => {
    const candles = walk(500, 55555)
    for (const n of [2, 14, 50]) {
      const chop = new CHOP(n)
      const ref = referenceChop(candles, n)
      candles.forEach((c, i) => {
        const r = chop.next(c)
        if (ref[i] === null) {
          expect(r, `CHOP(${n}) #${i}`).to.equal(null)
        } else {
          expect(r!.value, `CHOP(${n}) #${i}`).to.be.closeTo(
            ref[i] as number,
            1e-9,
          )
        }
      })
    }
  })

  it('refuses a length below 2', () => {
    expect(() => new CHOP(1)).to.throw()
    expect(resolveChopLength()).to.equal(14)
    expect(resolveChopLength(1)).to.equal(null)
    expect(resolveChopLength(2.5)).to.equal(null)
    expect(
      createIndicator({ type: IndicatorEnum.chop, chopLength: 1 }),
    ).to.equal(null)
  })

  it('export / restore round trip continues identically', () => {
    const candles = walk(120, 777)
    const whole = new CHOP(14)
    const expected = candles.map((c) => whole.next(c))
    for (const cut of [1, 2, 14, 15, 70]) {
      const first = new CHOP(14)
      const got = candles.slice(0, cut).map((c) => first.next(c))
      const second = new CHOP(14)
      second.restoreState(first.exportState())
      candles.slice(cut).forEach((c) => got.push(second.next(c)))
      expect(got, `cut ${cut}`).to.deep.equal(expected)
    }
  })

  it('is built, warmed up and fed through the factory', () => {
    const config = { type: IndicatorEnum.chop } as const
    const ind = createIndicator(config)
    expect(ind).to.be.instanceOf(CHOP)
    expect(ind.interval).to.equal(14)
    expect(getWarmupCandles(config)).to.equal(15)
    expect(
      getWarmupCandles({ type: IndicatorEnum.chop, chopLength: 30 }),
    ).to.equal(31)
    const direct = new CHOP(14)
    walk(40).forEach((c, i) => {
      feedCandle(ind, {
        o: c.open,
        h: c.high,
        l: c.low,
        c: c.close,
        v: c.volume,
      })
      direct.next(c)
      if (i === 13) expect(ind.result).to.equal(null)
      if (i === 14) expect(ind.result).to.not.equal(null)
    })
    expect(ind.result).to.deep.equal(direct.result)
  })
})
