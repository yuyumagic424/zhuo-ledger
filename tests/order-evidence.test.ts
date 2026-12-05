import { expect, it } from 'vitest'
import { draftsToRecords, parseVisionResponse } from '../src/core/ai/vision'

it('retains independent order and payment dates and does not confuse receipt IDs with order IDs', () => {
  const parsed = parseVisionResponse(JSON.stringify({ t: [
    { kind: 'order', platform: '抖音', orderId: 'DOUYIN-1', orderedAt: '2026-01-31', t: '2026-02-03', m: '测试商家', a: '90' },
    { kind: 'payment', platform: '抖音', orderId: 'DOUYIN-1', paidAt: '2026-02-03', t: '2026-02-03', m: '测试商家', a: '90' },
    { kind: 'payment', platform: '淘宝', id: 'PAYMENT-222', orderedAt: '01-31', t: '2026-02-03', m: '测试商家', a: '12.88' },
  ] }), { today: '2026-02-04' })
  expect(parsed.drafts.map((d) => d.date)).toEqual(['2026-01-31', '2026-02-03', '2026-02-03'])
  const records = draftsToRecords(parsed.drafts)
  expect(records.map((r) => r.fields['购物凭据类型'])).toEqual(['order', 'payment', 'payment'])
  expect(records.map((r) => r.fields['平台订单号'])).toEqual(['DOUYIN-1', 'DOUYIN-1', undefined])
  expect(records[2]?.fields['下单时间']).toBeUndefined()
})
