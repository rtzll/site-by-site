import { describe, expect, it } from 'vite-plus/test'

import { updateElo } from './elo.ts'

describe('Elo updates', () => {
  it('moves new equally-rated sites by twenty points', () => {
    expect(updateElo(1500, 1500, 0, 0)).toEqual({ winner: 1520, loser: 1480 })
  })

  it('reduces volatility after enough comparisons', () => {
    const early = updateElo(1500, 1500, 1, 1)
    const established = updateElo(1500, 1500, 20, 20)
    expect(early.winner - 1500).toBeGreaterThan(established.winner - 1500)
  })
})
