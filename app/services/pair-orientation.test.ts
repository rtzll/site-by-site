import { describe, expect, it } from 'vite-plus/test'

import type { ComparisonPair } from '../data/local-library.ts'
import { orientPair, translateVisibleChoice } from './pair-orientation.ts'

const pair: ComparisonPair = {
  id: 'pair-1',
  left: { id: 'site-a', url: 'https://a.example', domain: 'a.example', title: null },
  right: { id: 'site-b', url: 'https://b.example', domain: 'b.example', title: null },
}

describe('pair orientation', () => {
  it('swaps the visible sides without changing the pair', () => {
    expect(orientPair(pair, true)).toEqual({
      ...pair,
      left: pair.right,
      right: pair.left,
    })
    expect(orientPair(pair, false)).toBe(pair)
  })

  it('translates visible choices back to their stored sides', () => {
    expect(translateVisibleChoice('left', true)).toBe('right')
    expect(translateVisibleChoice('right', true)).toBe('left')
    expect(translateVisibleChoice('skip', true)).toBe('skip')
    expect(translateVisibleChoice('left', false)).toBe('left')
  })
})
