import fs from 'fs'
import path from 'path'
import JSZip from 'jszip'
import { MONTH_NAMES, WET_STOCK_ATTACHMENT, type WetDay, type WetProduct } from '@/lib/wet-stock'

export { WET_STOCK_ATTACHMENT }

export function wetStockTemplatePath(product: WetProduct): string {
  const file = product === 'gasoline' ? 'gasoline.xlsx' : 'diesel.xlsx'
  return path.join(process.cwd(), 'templates', 'wet-stock', file)
}

function formatNum(n: number): string {
  const s = n.toFixed(6).replace(/\.?0+$/, '')
  return s === '-0' ? '0' : s
}

/**
 * Write one input cell. Formula cells are left alone. A null value clears the cached number
 * and leaves the styled cell blank, which is how an unentered stick is stored.
 */
export function setWetStockCell(xml: string, ref: string, value: number | null): string {
  const re = new RegExp(`<c r="${ref}"([^>/]*)(?:/>|>([\\s\\S]*?)</c>)`)
  const match = xml.match(re)
  if (!match) throw new Error(`Wet stock sheet has no cell ${ref}`)
  const inner = match[2]
  if (inner && /<f[\s>]/.test(inner)) throw new Error(`Refusing to overwrite formula ${ref}`)
  const attrs = match[1] ?? ''
  const next =
    value == null
      ? `<c r="${ref}"${attrs}/>`
      : `<c r="${ref}"${attrs}><v>${formatNum(value)}</v></c>`
  return xml.replace(match[0], next)
}

function xmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** Recap comment sits in column H. January is row 10. */
export function setWetStockComment(xml: string, month: number, comment: string): string {
  const ref = `H${9 + month}`
  const text = comment.trim()
  const re = new RegExp(`<c r="${ref}"([^>/]*)(?:/>|>([\\s\\S]*?)</c>)`)
  const match = xml.match(re)
  if (!match) throw new Error(`Recap has no comment cell ${ref}`)
  if (match[2] && /<f[\s>]/.test(match[2])) throw new Error(`Refusing to overwrite formula ${ref}`)
  const style = (match[1] ?? '').match(/\ss="[^"]*"/)?.[0] ?? ''
  const next = text
    ? `<c r="${ref}"${style} t="inlineStr"><is><t>${xmlText(text)}</t></is></c>`
    : `<c r="${ref}"${style}/>`
  return xml.replace(match[0], next)
}

/** Day 1 is row 6. Writes opening (day 1 only), deliveries, sales, and the stick. */
export function fillWetStockMonthSheet(xml: string, days: WetDay[]): string {
  let next = xml
  for (const day of days) {
    const row = 5 + day.day
    if (day.day === 1) next = setWetStockCell(next, `D${row}`, day.open)
    next = setWetStockCell(next, `E${row}`, day.delivery)
    next = setWetStockCell(next, `F${row}`, day.sales)
    next = setWetStockCell(next, `H${row}`, day.physical)
  }
  return next
}

function sheetPath(workbookXml: string, relsXml: string, monthName: string): string {
  const sheet = workbookXml.match(new RegExp(`<sheet name="${monthName}"[^>]*r:id="(rId\\d+)"`))
  if (!sheet) throw new Error(`Workbook has no ${monthName} sheet`)
  const rel = relsXml.match(new RegExp(`Id="${sheet[1]}"[^>]*Target="([^"]+)"`))
  if (!rel) throw new Error(`Workbook relationship missing for ${monthName}`)
  const target = rel[1].replace(/^\//, '')
  return target.startsWith('xl/') ? target : `xl/${target}`
}

/**
 * Copy Rubis's workbook and fill the given months. January through October in the template
 * are left as they are. Charts, formulas, and the Recap stay. Excel recalculates on open.
 */
export async function buildWetStockWorkbook(
  product: WetProduct,
  months: Array<{ month: number; days: WetDay[]; comment: string }>
): Promise<Buffer> {
  const template = fs.readFileSync(wetStockTemplatePath(product))
  const zip = await JSZip.loadAsync(template)
  const workbookFile = zip.file('xl/workbook.xml')
  const relsFile = zip.file('xl/_rels/workbook.xml.rels')
  if (!workbookFile || !relsFile) throw new Error('Wet stock template is missing its workbook')
  let workbookXml = await workbookFile.async('string')
  const relsXml = await relsFile.async('string')

  const recapPath = sheetPath(workbookXml, relsXml, 'Recap')
  const recapFile = zip.file(recapPath)
  if (!recapFile) throw new Error('Wet stock template is missing Recap')
  let recapXml = await recapFile.async('string')

  for (const month of months) {
    const name = MONTH_NAMES[month.month - 1]
    const filePath = sheetPath(workbookXml, relsXml, name)
    const sheetFile = zip.file(filePath)
    if (!sheetFile) throw new Error(`Wet stock template is missing ${name}`)
    const xml = await sheetFile.async('string')
    zip.file(filePath, fillWetStockMonthSheet(xml, month.days))
    recapXml = setWetStockComment(recapXml, month.month, month.comment)
  }
  zip.file(recapPath, recapXml)

  workbookXml = workbookXml.replace(/<calcPr\b([^>]*)\/>/, (_all, attrs: string) => {
    const without = String(attrs)
      .replace(/\s*calcId="[^"]*"/, '')
      .replace(/\s*fullCalcOnLoad="[^"]*"/, '')
    return `<calcPr${without} calcId="191029" fullCalcOnLoad="1"/>`
  })
  zip.file('xl/workbook.xml', workbookXml)

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}
