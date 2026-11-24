/** 导出下载：把二维数据转 CSV 并触发浏览器下载（Mock 环境使用） */

export function downloadCsv(filename: string, header: string[], rows: (string | number)[][]): void {
  const escape = (v: string | number) => {
    let s = String(v ?? '')
    // 防 CSV 公式注入：以 = + - @ 或制表/回车开头的值会被 Excel/WPS 当公式执行，
    // 前置单引号使其降级为文本（数字型保持原样，避免破坏金额/数量列）。
    if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) {
      s = `'${s}`
    }
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const lines = [header.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))]
  // 加 BOM，避免 Excel 打开中文乱码
  const content = `\uFEFF${lines.join('\r\n')}`
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

export function timestampSuffix(): string {
  const d = new Date()
  const p = (n: number) => (n < 10 ? `0${n}` : String(n))
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}
