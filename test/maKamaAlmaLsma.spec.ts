import { describe, it } from 'mocha'
import { expect } from 'chai'
import { KAMA } from '../src/KAMA/KAMA'
import { ALMA } from '../src/ALMA/ALMA'
import { LSMA } from '../src/LSMA/LSMA'
import { MAR } from '../src/MAR/MAR'
import { MATrendFilter } from '../src/MATrend/MATrend'
import { createIndicator, feedCandle, getWarmupCandles } from '../src/factory'
import { IndicatorEnum, MAEnum } from '../src/types/config'
import {
  isSmoothableIndicator,
  resolveSmoothing,
} from '../src/Smoothing/Smoothing'

function walk(count: number, seed = 314159265): number[] {
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
  const out: number[] = []
  let price = 100
  for (let i = 0; i < count; i++) {
    price = Math.max(1, price * (1 + (rand() - 0.49) * 0.03))
    out.push(price)
  }
  return out
}

/** The classic Pine KAMA: er over n, α = (er·(2/3 − 2/31) + 2/31)², seed nz(kama[1], src). */
function referenceKama(v: number[], n: number): Array<number | null> {
  const fast = 2 / 3
  const slow = 2 / 31
  const out: Array<number | null> = []
  let kama: number | null = null
  for (let i = 0; i < v.length; i++) {
    if (i < n) {
      out.push(null)
      continue
    }
    const mom = Math.abs(v[i] - v[i - n])
    let vol = 0
    for (let j = i - n + 1; j <= i; j++) vol += Math.abs(v[j] - v[j - 1])
    const er = vol !== 0 ? mom / vol : 0
    const alpha = Math.pow(er * (fast - slow) + slow, 2)
    kama = alpha * v[i] + (1 - alpha) * (kama === null ? v[i] : kama)
    out.push(kama)
  }
  return out
}

/** ta.alma: m = 0.85(n−1), s = n/6, weight i on series[n − i − 1]. */
function referenceAlma(v: number[], n: number): Array<number | null> {
  const m = 0.85 * (n - 1)
  const s = n / 6
  return v.map((_, idx) => {
    if (idx < n - 1) return null
    let norm = 0
    let sum = 0
    for (let i = 0; i < n; i++) {
      const w = Math.exp(-Math.pow(i - m, 2) / (2 * s * s))
      norm += w
      sum += v[idx - (n - i - 1)] * w
    }
    return sum / norm
  })
}

/** ta.linreg(src, n, 0) via the centred least-squares fit. */
function referenceLsma(v: number[], n: number): Array<number | null> {
  return v.map((_, idx) => {
    if (idx < n - 1) return null
    const ys = v.slice(idx - n + 1, idx + 1)
    if (n === 1) return ys[0]
    const xm = (n - 1) / 2
    const ym = ys.reduce((a, b) => a + b, 0) / n
    let sxy = 0
    let sxx = 0
    ys.forEach((y, x) => {
      sxy += (x - xm) * (y - ym)
      sxx += (x - xm) * (x - xm)
    })
    return ym + (sxy / sxx) * (n - 1 - xm)
  })
}

const cases = [
  {
    name: 'KAMA',
    make: (n: number) => new KAMA(n),
    ref: referenceKama,
    type: MAEnum.kama,
  },
  {
    name: 'ALMA',
    make: (n: number) => new ALMA(n),
    ref: referenceAlma,
    type: MAEnum.alma,
  },
  {
    name: 'LSMA',
    make: (n: number) => new LSMA(n),
    ref: referenceLsma,
    type: MAEnum.lsma,
  },
] as const

describe('MA types KAMA / ALMA / LSMA', () => {
  for (const c of cases) {
    it(`${c.name} matches its TradingView definition on a random walk`, () => {
      const values = walk(600)
      for (const n of [1, 2, 9, 14, 50]) {
        const ma = c.make(n)
        const ref = c.ref(values, n)
        values.forEach((v, i) => {
          const got = ma.next(v)
          if (ref[i] === null) {
            expect(got, `${c.name}(${n}) #${i}`).to.equal(null)
          } else {
            expect(got, `${c.name}(${n}) #${i}`).to.be.closeTo(
              ref[i] as number,
              1e-9,
            )
          }
        })
      }
    })

    it(`${c.name} export / restore round trip continues identically`, () => {
      const values = walk(200, 99)
      const whole = c.make(14)
      const expected = values.map((v) => whole.next(v))
      for (const cut of [1, 14, 15, 120]) {
        const first = c.make(14)
        const got = values.slice(0, cut).map((v) => first.next(v))
        const second = c.make(14)
        second.restoreState(first.exportState())
        values.slice(cut).forEach((v) => got.push(second.next(v)))
        expect(got, `cut ${cut}`).to.deep.equal(expected)
      }
    })

    it(`${c.name} is the MA indicator's maType through the factory`, () => {
      const config = {
        type: IndicatorEnum.ma,
        maType: c.type,
        interval: 14,
      } as const
      const ind = createIndicator(config)
      expect(ind.constructor.name).to.equal(c.name)
      const direct = c.make(14)
      for (const v of walk(100, 7)) {
        feedCandle(ind, { o: v, h: v, l: v, c: v, v: 1 })
        direct.next(v)
      }
      expect(ind.result).to.not.equal(null)
      expect(ind.result).to.equal(direct.result)
      const filtered = createIndicator({
        ...config,
        trendFilter: true,
        trendFilterLookback: 3,
        trendFilterValue: 1,
      })
      expect(filtered).to.be.instanceOf(MATrendFilter)
    })

    it(`${c.name} is accepted by MA Ratio legs, in either case`, () => {
      const values = walk(200, 31)
      const ref = c.make(10)
      const mar = new MAR(c.type, 10, 'price', 0)
      const marUpper = new MAR(c.type.toUpperCase(), 10, 'price', 0)
      values.forEach((v) => {
        const candle = { open: v, high: v, low: v, close: v, volume: 1 }
        const r = mar.next(candle)
        marUpper.next(candle)
        const m = ref.next(v)
        if (m !== null) {
          expect(r!.value).to.be.closeTo(v / m, 1e-12)
        }
      })
      expect(marUpper.result).to.deep.equal(mar.result)
    })
  }

  it('KAMA is the input itself when the window has not moved (er 0, flat price)', () => {
    const k = new KAMA(3)
    expect([5, 5, 5, 5, 5].map((v) => k.next(v))).to.deep.equal([
      null,
      null,
      null,
      5,
      5,
    ])
  })

  it('KAMA follows a clean trend at the fast speed', () => {
    const k = new KAMA(3)
    ;[1, 2, 3, 4].forEach((v) => k.next(v)) // seed = 4
    // er = 1 → α = (2/3)²
    expect(k.next(5)).to.be.closeTo((4 / 9) * 5 + (5 / 9) * 4, 1e-12)
  })

  it('LSMA equals 3·WMA − 2·SMA', () => {
    const values = walk(100, 2718)
    const n = 7
    const l = new LSMA(n)
    values.forEach((_, i) => {
      const got = l.next(values[i])
      if (i < n - 1) return
      const w = values.slice(i - n + 1, i + 1)
      const sma = w.reduce((a, b) => a + b, 0) / n
      const wma =
        w.reduce((a, b, j) => a + b * (j + 1), 0) / ((n * (n + 1)) / 2)
      expect(got).to.be.closeTo(3 * wma - 2 * sma, 1e-9)
    })
  })

  it('ALMA weights a constant series to itself', () => {
    const a = new ALMA(9)
    let r: number | null = null
    for (let i = 0; i < 9; i++) r = a.next(42)
    expect(r).to.be.closeTo(42, 1e-12)
  })

  it('warmup: interval + 300 as the other single averages, KAMA + 1000', () => {
    const w = (maType: MAEnum, interval: number) =>
      getWarmupCandles({ type: IndicatorEnum.ma, maType, interval })
    expect(w(MAEnum.alma, 20)).to.equal(320)
    expect(w(MAEnum.lsma, 25)).to.equal(325)
    expect(w(MAEnum.kama, 14)).to.equal(1014)
    expect(
      getWarmupCandles({
        type: IndicatorEnum.ma,
        maType: MAEnum.kama,
        interval: 14,
        trendFilter: true,
        trendFilterLookback: 5,
      }),
    ).to.equal(1019)
  })

  it('like McGinley, they are not smoothing types', () => {
    expect(isSmoothableIndicator(IndicatorEnum.ma)).to.equal(false)
    for (const t of ['kama', 'alma', 'lsma', 'mcginley']) {
      expect(resolveSmoothing(t, 10), t).to.equal(null)
    }
  })
})
