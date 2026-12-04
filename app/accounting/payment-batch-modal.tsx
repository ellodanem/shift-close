'use client'

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import html2canvas from 'html2canvas'
import type { PaidBill } from '@/lib/accounting-types'
import { formatAccountingDate } from '@/lib/accounting-date-format'
import { formatAmount } from '@/lib/fuelPayments'

const money = formatAmount

async function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (blob) return blob
  const dataUrl = canvas.toDataURL('image/png')
  if (!dataUrl.startsWith('data:image/png')) throw new Error('Could not create the image.')
  return await (await fetch(dataUrl)).blob()
}

type BatchLine = { number: string; date: string; type?: string; amount: number }
type BatchDetail = {
  payee: string
  date: string
  ref: string
  method?: string
  total: number
  balanceBefore?: string
  balanceAfter?: string
  lines: BatchLine[]
}

export function PaymentBatchModal({ batch, onClose }: { batch: PaidBill | null; onClose: () => void }) {
  const [detail, setDetail] = useState<BatchDetail | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'copy-simple' | 'copy-detailed' | 'share' | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const summaryRef = useRef<HTMLDivElement>(null)
  const simpleRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const outside = (event: MouseEvent) => { if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false) }
    document.addEventListener('mousedown', outside)
    return () => document.removeEventListener('mousedown', outside)
  }, [menuOpen])

  useEffect(() => {
    if (!batch) return
    let cancelled = false
    setDetail(null)
    setError('')
    const url = batch.kind === 'fuel' ? `/api/fuel-payments/batches/${batch.id}` : `/api/vendor-payments/batches/${batch.id}`
    void fetch(url).then(async (res) => {
      if (!res.ok) throw new Error('Could not load this payment batch.')
      const data = await res.json()
      if (cancelled) return
      if (batch.kind === 'fuel') {
        const summary = data.summary ?? data
        setDetail({
          payee: batch.name, date: summary.datePaid ?? data.paymentDate, ref: summary.referenceNumber ?? data.bankRef,
          total: Number(data.totalAmount ?? String(summary.totalPaid).replace(/[^0-9.-]/g, '')),
          balanceBefore: summary.balanceBefore, balanceAfter: summary.balanceAfter,
          lines: (summary.invoices ?? data.invoices ?? []).map((line: Record<string, unknown>) => ({
            number: String(line.invoiceNumber ?? ''), date: String(line.invoiceDate ?? ''), type: String(line.type ?? ''),
            amount: Number(String(line.amount ?? 0).replace(/[^0-9.-]/g, ''))
          }))
        })
      } else {
        setDetail({
          payee: data.vendor?.name ?? batch.name, date: data.paymentDate, ref: data.bankRef,
          method: data.paymentMethod, total: Number(data.totalAmount), balanceBefore: data.balanceBeforeFormatted,
          balanceAfter: data.balanceAfterFormatted,
          lines: (data.invoices ?? []).map((line: Record<string, unknown>) => ({
            number: String(line.invoiceNumber ?? ''), date: String(line.invoiceDate ?? ''),
            amount: Number(line.amount ?? 0) + Number(line.vat ?? 0)
          }))
        })
      }
    }).catch((err: unknown) => { if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load this payment batch.') })
    return () => { cancelled = true }
  }, [batch])

  useEffect(() => {
    if (!batch) return
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [batch, onClose])

  if (!batch) return null

  async function imageFile(kind: 'simple' | 'detailed' | 'share') {
    const live = kind === 'simple' ? simpleRef.current : summaryRef.current
    if (!live || !detail) throw new Error('The payment is still loading.')
    // Copy onto the document body at a real size. Capturing the card in place fails:
    // the simple layout used to sit at left:-10000, which is also where html2canvas
    // parks its frame, and the payment page clips that area down to an empty canvas.
    const node = live.cloneNode(true) as HTMLElement
    if (kind === 'share') node.querySelectorAll('[data-hide-in-share="true"]').forEach((el) => el.remove())
    const measured = Math.ceil(live.offsetWidth)
    const lockedWidth = measured >= 2 ? measured : kind === 'simple' ? 520 : 720
    node.style.boxSizing = 'border-box'
    node.style.width = `${lockedWidth}px`
    node.style.maxWidth = `${lockedWidth}px`
    const host = document.createElement('div')
    host.setAttribute('aria-hidden', 'true')
    host.style.cssText = `position:fixed;left:0;top:0;z-index:-1;pointer-events:none;background:#ffffff;width:${lockedWidth}px`
    host.appendChild(node)
    document.body.appendChild(host)
    try {
      const width = Math.ceil(Math.max(node.scrollWidth, node.offsetWidth, lockedWidth))
      const height = Math.ceil(Math.max(node.scrollHeight, node.offsetHeight))
      if (width < 2 || height < 2) throw new Error('Could not create the image.')
      const canvas = await html2canvas(node, {
        backgroundColor: '#ffffff', scale: 2, logging: false,
        width, height, windowWidth: width, windowHeight: height
      })
      if (canvas.width < 2 || canvas.height < 2) throw new Error('Could not create the image.')
      const blob = await canvasToPngBlob(canvas)
      return new File([blob], `payment-${detail.ref}${kind === 'simple' ? '-simple' : ''}.png`, { type: 'image/png' })
    } finally {
      host.remove()
    }
  }

  async function copyImage(kind: 'simple' | 'detailed') {
    setMenuOpen(false)
    setBusy(kind === 'simple' ? 'copy-simple' : 'copy-detailed')
    try {
      const file = await imageFile(kind)
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': file })])
      alert(`Payment image (${kind}) copied to the clipboard.`)
    } catch (err) { alert(err instanceof Error ? err.message : 'Could not copy the image.') }
    finally { setBusy(null) }
  }

  async function shareImage() {
    setMenuOpen(false)
    setBusy('share')
    try {
      const file = await imageFile('share')
      if (navigator.share && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
        await navigator.share({ title: `Payment ${detail?.ref}`, files: [file] })
      } else {
        const url = URL.createObjectURL(file)
        const link = document.createElement('a'); link.href = url; link.download = file.name; link.click()
        URL.revokeObjectURL(url)
        alert('Sharing is not available in this browser, so the PNG was downloaded.')
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) alert(err instanceof Error ? err.message : 'Could not share the image.')
    } finally { setBusy(null) }
  }

  const displayDate = (value: string) => value?.includes('T') ? formatAccountingDate(value.slice(0, 10)) : formatAccountingDate(value)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 print:static print:block print:bg-white print:p-0" role="dialog" aria-modal="true" aria-labelledby="batch-view-title" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="max-h-[94vh] w-full max-w-3xl overflow-y-auto rounded-lg bg-white shadow-xl print:max-h-none print:max-w-none print:overflow-visible print:rounded-none print:shadow-none">
        <div className="flex items-start justify-between border-b border-gray-200 px-5 py-4 print:hidden">
          <div><h2 id="batch-view-title" className="text-xl font-bold text-gray-900">Payment batch</h2><p className="text-sm text-gray-500">View, print, copy, or share this payment.</p></div>
          <button type="button" onClick={onClose} className="rounded px-2 py-1 text-2xl leading-none text-gray-500 hover:bg-gray-100" aria-label="Close">×</button>
        </div>
        <div className="p-5 sm:p-6">
          {error ? <p className="rounded bg-red-50 p-3 text-sm text-red-700">{error}</p> : !detail ? <p className="py-10 text-center text-sm text-gray-500">Loading payment details…</p> : (
            <div ref={summaryRef} className="batch-print-area bg-white p-1 text-left text-gray-900">
              <div className="mb-5 flex items-start justify-between gap-4 border-b-2 border-gray-900 pb-4">
                <div><p className="text-xs font-semibold uppercase tracking-widest text-gray-500">Payment summary</p><h3 className="mt-1 text-2xl font-bold">{detail.payee}</h3></div>
                <div className="text-right text-sm"><p className="text-gray-500">Date paid</p><p className="font-semibold">{displayDate(detail.date)}</p></div>
              </div>
              <div className="mb-5 grid grid-cols-2 gap-4 rounded-lg bg-gray-50 p-4 text-sm sm:grid-cols-4">
                <div><p className="text-gray-500">Reference</p><p className="font-semibold">{detail.ref}</p></div>
                {detail.method ? <div><p className="text-gray-500">Method</p><p className="font-semibold capitalize">{detail.method.replace('_', ' ')}</p></div> : null}
                <div><p className="text-gray-500">Invoices</p><p className="font-semibold">{detail.lines.length}</p></div>
                <div><p className="text-gray-500">Total paid</p><p className="font-bold">{money(detail.total)}</p></div>
              </div>
              <table className="w-full table-fixed text-sm"><colgroup><col className="w-[25%]" /><col className="w-[25%]" /><col className="w-[25%]" /><col className="w-[25%]" /></colgroup><thead><tr className="border-b border-gray-300 text-left text-xs uppercase text-gray-500"><th className="py-2 pr-2">Invoice</th><th className="py-2 pr-2">Date</th><th className="py-2 pr-2">Type</th><th className="py-2 text-right">Amount</th></tr></thead>
                <tbody>{detail.lines.map((line, index) => <tr key={`${line.number}:${index}`} className="border-b border-gray-100"><td className="py-2 pr-2 font-medium">{line.number}</td><td className="py-2 pr-2">{displayDate(line.date)}</td><td className="py-2 pr-2">{line.type || '—'}</td><td className="py-2 text-right tabular-nums">{money(line.amount)}</td></tr>)}</tbody>
                <tfoot><tr className="font-bold"><td colSpan={3} className="pt-3 pr-2 text-right">Total</td><td className="pt-3 text-right tabular-nums">{money(detail.total)}</td></tr></tfoot>
              </table>
              {(detail.balanceBefore || detail.balanceAfter) && <div data-hide-in-share="true" className="mt-6 flex flex-wrap justify-end gap-x-8 gap-y-2 border-t border-gray-200 pt-3 text-xs text-gray-600"><span>Balance before: <strong className="text-gray-900">{detail.balanceBefore ?? '—'}</strong></span><span>Balance after: <strong className="text-gray-900">{detail.balanceAfter ?? '—'}</strong></span></div>}
            </div>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2 border-t border-gray-200 px-5 py-4 print:hidden">
          <button type="button" onClick={onClose} className="rounded border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-700">Close</button>
          <button type="button" disabled={!detail} onClick={() => window.print()} className="rounded border border-indigo-300 px-4 py-2 text-sm font-semibold text-indigo-700 disabled:opacity-50">Print</button>
          <div ref={menuRef} className="relative">
            <button type="button" aria-haspopup="menu" aria-expanded={menuOpen} disabled={!detail || !!busy} onClick={() => setMenuOpen((open) => !open)} className="rounded bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
              {busy === 'share' ? 'Sharing…' : busy ? 'Copying…' : 'Share ▾'}
            </button>
            {menuOpen && (
              <div role="menu" className="absolute bottom-full right-0 z-10 mb-2 w-60 overflow-hidden rounded-md border border-gray-200 bg-white py-1 text-left shadow-lg">
                <button type="button" role="menuitem" onClick={() => void copyImage('simple')} className="block w-full px-4 py-2 text-left text-sm text-gray-800 hover:bg-indigo-50">Copy PNG (simple)</button>
                <button type="button" role="menuitem" onClick={() => void copyImage('detailed')} className="block w-full px-4 py-2 text-left text-sm text-gray-800 hover:bg-indigo-50">Copy PNG (detailed)</button>
                <button type="button" role="menuitem" onClick={() => void shareImage()} className="block w-full px-4 py-2 text-left text-sm text-gray-800 hover:bg-indigo-50">Share <span className="text-xs text-gray-500">(detailed, no balance)</span></button>
              </div>
            )}
          </div>
        </div>
        {detail && createPortal(
          <div aria-hidden="true" style={{ position: 'fixed', left: 0, top: 0, zIndex: -1, opacity: 0, pointerEvents: 'none', width: 520 }} className="print:hidden">
            <div ref={simpleRef} style={{ width: 520, padding: '32px 40px', background: '#ffffff', color: '#111827', fontFamily: 'Consolas, "Courier New", monospace', fontSize: 15, lineHeight: 1.5 }}>
              <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 12 }}>{detail.payee} Payment - {displayDate(detail.date)}</div>
              {detail.lines.map((line, index) => (
                <div key={`${line.number}:${index}`} style={{ display: 'grid', gridTemplateColumns: '90px 110px 1fr', columnGap: 16, marginBottom: 4 }}>
                  <span style={{ fontWeight: 700 }}>{line.number}</span>
                  <span style={{ textAlign: 'right' }}>{money(line.amount)}</span>
                  <span>{line.type || ''}</span>
                </div>
              ))}
              <div style={{ display: 'grid', gridTemplateColumns: '90px 110px 1fr', columnGap: 16, marginTop: 4 }}>
                <span />
                <span style={{ textAlign: 'right', fontWeight: 700 }}>{money(detail.total)}</span>
                <span />
              </div>
              <div style={{ marginLeft: 106, marginTop: 4, fontSize: 13, fontWeight: 700, color: '#6b7280' }}>
                <div>paid {displayDate(detail.date)}</div>
                <div>Ref <span style={{ color: '#1d4ed8' }}>{detail.ref}</span></div>
              </div>
              {(detail.balanceBefore || detail.balanceAfter) && (
                <div style={{ marginTop: 24 }}>
                  <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>Balance Information</div>
                  <div>Balance Before (Available): {detail.balanceBefore ?? '—'}</div>
                  <div>Balance After (Available - Paid): {detail.balanceAfter ?? '—'}</div>
                </div>
              )}
            </div>
          </div>,
          document.body
        )}
      </div>
      <style jsx global>{`@media print { body * { visibility: hidden !important; } .batch-print-area, .batch-print-area * { visibility: visible !important; } .batch-print-area { position: absolute; inset: 0; width: 100%; padding: 24px !important; } }`}</style>
    </div>
  )
}
