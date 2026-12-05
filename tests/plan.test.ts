import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ALL_CLIP_CHOICES,
  FREE_CAPTION_STYLE_IDS,
  FREE_CLIP_CHOICES,
  PRO_CLIP_CHOICES,
  isCaptionStyleAllowed,
  isClipChoiceAllowed,
  orderStyleIds,
} from '../src/engine/account/plan.ts'
import { CAPITE_STYLE_IDS } from '../src/engine/captions/capiteStyles.ts'

test('Free allows only 3 or 5 clips while Pro allows 3, 5, 8 or 10', () => {
  assert.deepEqual(FREE_CLIP_CHOICES, [3, 5])
  assert.deepEqual(PRO_CLIP_CHOICES, [3, 5, 8, 10])
  assert.deepEqual(ALL_CLIP_CHOICES, [3, 5, 8, 10])
  for (const count of [3, 5]) {
    assert.equal(isClipChoiceAllowed('free', count), true)
    assert.equal(isClipChoiceAllowed('pro', count), true)
  }
  for (const count of [8, 10]) {
    assert.equal(isClipChoiceAllowed('free', count), false)
    assert.equal(isClipChoiceAllowed('pro', count), true)
  }
})

test('Free caption styles are exactly Hormozi, Creator Pop and TikTok Hype', () => {
  assert.deepEqual([...FREE_CAPTION_STYLE_IDS], ['hormozi', 'creator-pop', 'tiktok-hype'])
  for (const style of CAPITE_STYLE_IDS) {
    assert.equal(
      isCaptionStyleAllowed('free', style),
      (FREE_CAPTION_STYLE_IDS as readonly string[]).includes(style),
    )
    assert.equal(isCaptionStyleAllowed('pro', style), true)
  }
})

test('the gallery puts the three Free styles first and keeps every style', () => {
  const ordered = orderStyleIds(CAPITE_STYLE_IDS, FREE_CAPTION_STYLE_IDS)
  assert.deepEqual(ordered.slice(0, 3), ['hormozi', 'creator-pop', 'tiktok-hype'])
  assert.equal(ordered.length, CAPITE_STYLE_IDS.length)
  assert.deepEqual(new Set(ordered), new Set(CAPITE_STYLE_IDS))
  // Pro keeps the catalogue order.
  assert.deepEqual(orderStyleIds(CAPITE_STYLE_IDS), CAPITE_STYLE_IDS)
})

test('unknown allowed ids never create styles or duplicates', () => {
  const ordered = orderStyleIds(['a', 'b'], ['b', 'missing'])
  assert.deepEqual(ordered, ['b', 'a'])
})
