import assert from 'node:assert/strict'
import { formatAmountCompact } from '../src/utils/money.ts'

const cases = [
  [99900, '¥999'],
  [100000, '¥1千'],
  [123400, '¥1.23千'],
  [999999, '¥1万'],
  [2000000, '¥2万'],
  [1234500, '¥1.23万'],
  [-150000, '-¥1.5千'],
]

for (const [fen, expected] of cases) {
  assert.equal(formatAmountCompact(fen), expected, `${fen} 分应展示为 ${expected}`)
}

console.log(`[PASS] 金额动态单位 ${cases.length} 项`)
