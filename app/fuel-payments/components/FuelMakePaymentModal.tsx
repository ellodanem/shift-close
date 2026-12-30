'use client'

import { useEffect, useRef, useState } from 'react'
import { businessTodayYmd } from '@/lib/datetime-policy'
import { proposedPaymentBalances } from '@/lib/fuelBalance'
import { formatAmount } from '@/lib/fuelPayments'
import { formatInvoiceDate, getDueDateStatus } from '@/lib/invoiceHelpers'
import { canWritePngToClipboard, copyPngAndOpenWhatsAppWeb } from '@/lib/whatsapp-web-share'
import html2canvas from 'html2canvas'
import {
  FuelQuickEditInvoiceModal,
  type FuelQuickEditInvoice
} from './FuelQuickEditInvoiceModal'

interface Invoice {
  id: string
  invoiceNumber: string
  amount: number
  type: string
  invoiceDate: string
  dueDate: string
  status: string
  notes?: string | null
}

interface Simulation {
  id: string
  simulationDate: string
  transferDescription: string
  invoices: Invoice[]
  totalAmount: number
}

const isMobileDevice = () =>
  /Android|iPhone|iPad|iPod/i.test(typeof navigator !== 'undefined' ? navigator.userAgent : '')

function ProposedBalanceCards({
  balance
}: {
  balance: ReturnType<typeof proposedPaymentBalances>
}) {
  return (
    <div>
      <div>Balance Before (Available): {formatAmount(balance.westlineBefore)}</div>
      <div>Balance After (Available - Planned): {formatAmount(balance.westlineAfter)}</div>
    </div>
  )
}

function calculateDaysPastDue(dueDate: string): number {
  const due = new Date(dueDate)
  const now = new Date()
  now.setHours(0, 0, 0, 0)
  due.setHours(0, 0, 0, 0)
  const diffTime = now.getTime() - due.getTime()
  return Math.floor(diffTime / (1000 * 60 * 60 * 24))
}

export function FuelMakePaymentModal({
  open,
  initialSelectedCsv,
  onClose,
  onSuccess
}: {
  open: boolean
  initialSelectedCsv: string
  onClose: () => void
  onSuccess: (batchId: string) => void
}) {
  const [invoices, setInvoices] = useState<Invoice[]>([])
  const [selectedInvoiceIds, setSelectedInvoiceIds] = useState<Set<string>>(new Set())
  const [paymentDate, setPaymentDate] = useState('')
  const [bankRef, setBankRef] = useState('')
  const [transferDescription, setTransferDescription] = useState('')
  const [addToCashbook, setAddToCashbook] = useState(true)
  const [loading, setLoading] = useState(false)
  const [processing, setProcessing] = useState(false)
  const [simulating, setSimulating] = useState(false)
  const [simulation, setSimulation] = useState<Simulation | null>(null)
  const [simulatedKey, setSimulatedKey] = useState('')
  const imageRef = useRef<HTMLDivElement>(null)
  const holdOutImageRef = useRef<HTMLDivElement>(null)
  const [balance, setBalance] = useState<ReturnType<typeof proposedPaymentBalances> | null>(null)
  const [otherUnpaidInvoices, setOtherUnpaidInvoices] = useState<Invoice[]>([])
  const [hiddenFromImageIds, setHiddenFromImageIds] = useState<Set<string>>(new Set())
  const [editingInvoice, setEditingInvoice] = useState<FuelQuickEditInvoice | null>(null)

  const fetchInvoices = async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/fuel-payments/invoices?status=pending')
      if (res.ok) {
        const data: Invoice[] = await res.json()
        setInvoices(data)
        if (initialSelectedCsv.trim()) {
          const wanted = new Set(
            initialSelectedCsv
              .split(',')
              .map((id) => id.trim())
              .filter(Boolean)
          )
          const next = new Set<string>(
            data.filter((inv) => wanted.has(inv.id)).map((inv) => inv.id)
          )
          setSelectedInvoiceIds(next)
        } else {
          setSelectedInvoiceIds(new Set())
        }
      }
    } catch (error) {
      console.error('Error fetching invoices:', error)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    setPaymentDate(businessTodayYmd())
    setBankRef('')
    setTransferDescription('')
    setAddToCashbook(true)
    setProcessing(false)
    setSimulation(null)
    setSimulatedKey('')
    setHiddenFromImageIds(new Set())
    setEditingInvoice(null)
    void fetchInvoices()
  }, [open, initialSelectedCsv])

  useEffect(() => {
    const selectedInvoices = invoices
      .filter((inv) => selectedInvoiceIds.has(inv.id))
      .sort((a, b) => a.invoiceNumber.localeCompare(b.invoiceNumber))

    if (selectedInvoices.length === 0) {
      setTransferDescription('')
      return
    }

    setTransferDescription(`Westline ${selectedInvoices.map((inv) => inv.invoiceNumber).join(' ')}`)
  }, [invoices, selectedInvoiceIds])

  useEffect(() => {
    const selectionKey = `${paymentDate}|${Array.from(selectedInvoiceIds).sort().join(',')}`
    if (!selectionKey || selectedInvoiceIds.size === 0) {
      if (simulation) setSimulation(null)
      if (simulatedKey) setSimulatedKey('')
      return
    }
    if (simulation && selectionKey !== simulatedKey) {
      setSimulation(null)
    }
  }, [paymentDate, selectedInvoiceIds, simulatedKey, simulation])

  const handleToggleInvoice = (invoiceId: string) => {
    const next = new Set(selectedInvoiceIds)
    if (next.has(invoiceId)) next.delete(invoiceId)
    else next.add(invoiceId)
    setSelectedInvoiceIds(next)
  }

  const handleToggleHiddenFromImage = (invoiceId: string) => {
    setHiddenFromImageIds((prev) => {
      const next = new Set(prev)
      if (next.has(invoiceId)) next.delete(invoiceId)
      else next.add(invoiceId)
      return next
    })
  }

  const handleQuickEditSaved = (updated: FuelQuickEditInvoice) => {
    setInvoices((prev) =>
      prev.map((inv) =>
        inv.id === updated.id
          ? {
              ...inv,
              invoiceNumber: updated.invoiceNumber,
              amount: updated.amount,
              type: updated.type,
              invoiceDate: updated.invoiceDate,
              dueDate: updated.dueDate,
              notes: updated.notes
            }
          : inv
      )
    )
    // Force simulation refresh — same IDs can still have new amounts/numbers
    setSimulation(null)
    setSimulatedKey('')
    setEditingInvoice(null)
  }

  const handleSelectAll = () => {
    if (selectedInvoiceIds.size === invoices.length) {
      setSelectedInvoiceIds(new Set())
    } else {
      setSelectedInvoiceIds(new Set(invoices.map((inv) => inv.id)))
    }
  }

  const handleMakePayment = async () => {
    if (selectedInvoiceIds.size === 0) {
      alert('Please select at least one invoice')
      return
    }
    if (!bankRef.trim()) {
      alert('Please enter a bank reference number')
      return
    }

    const confirmed = window.confirm(
      `Mark ${selectedInvoiceIds.size} invoice${selectedInvoiceIds.size !== 1 ? 's' : ''} as paid?\n\nPayment Date: ${formatInvoiceDate(paymentDate)}\nBank Ref: ${bankRef.trim()}${addToCashbook ? '\n\nAdd to Cashbook as expense: Yes' : ''}`
    )
    if (!confirmed) return

    setProcessing(true)
    try {
      const res = await fetch('/api/fuel-payments/make-payment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paymentDate,
          bankRef: bankRef.trim(),
          selectedInvoiceIds: Array.from(selectedInvoiceIds),
          transferDescription: transferDescription.trim() || undefined,
          addToCashbook
        })
      })
      if (res.ok) {
        const data = await res.json()
        onSuccess(data.batch.id)
      } else {
        const err = await res.json().catch(() => ({}))
        alert(err.error || 'Failed to make payment')
      }
    } catch (error) {
      console.error('Error making payment:', error)
      alert('Failed to make payment')
    } finally {
      setProcessing(false)
    }
  }

  const handleCopyDescription = async () => {
    if (!transferDescription.trim()) return
    try {
      await navigator.clipboard.writeText(transferDescription)
    } catch (error) {
      console.error('Failed to copy transfer description:', error)
      alert('Failed to copy transfer description')
    }
  }

  const ensureSimulation = async (selectedIds: string[], date: string) => {
    if (selectedIds.length === 0 || !date) return
    setSimulating(true)
    try {
      const res = await fetch('/api/fuel-payments/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          simulationDate: date,
          selectedInvoiceIds: selectedIds
        })
      })

      if (!res.ok) {
        console.error('Failed to generate simulation data')
        return
      }

      const data: Simulation = await res.json()
      setSimulation(data)
      setSimulatedKey(`${date}|${selectedIds.sort().join(',')}`)
    } catch (error) {
      console.error('Error simulating payment:', error)
    } finally {
      setSimulating(false)
    }
  }

  useEffect(() => {
    const selectedIds = Array.from(selectedInvoiceIds)
    if (selectedIds.length === 0 || !paymentDate) return

    const selectionKey = `${paymentDate}|${selectedIds.slice().sort().join(',')}`
    if (selectionKey === simulatedKey || simulating) return

    void ensureSimulation(selectedIds, paymentDate)
  }, [paymentDate, selectedInvoiceIds, simulatedKey, simulating])

  const handleClose = async () => {
    if (simulation?.id) {
      try {
        await fetch(`/api/fuel-payments/simulate/${simulation.id}`, { method: 'DELETE' })
      } catch (error) {
        console.error('Error deleting payment simulation:', error)
      }
    }
    onClose()
  }

  useEffect(() => {
    if (!simulation) {
      setOtherUnpaidInvoices([])
      setBalance(null)
      return
    }

    const fetchAvailable = async () => {
      try {
        const res = await fetch('/api/fuel-payments/balance')
        if (res.ok) {
          const data = await res.json()
          setBalance(proposedPaymentBalances(data.availableFunds, simulation.totalAmount))
        }
      } catch (error) {
        console.error('Error fetching balance:', error)
      }
    }

    const fetchOtherUnpaid = async () => {
      try {
        const res = await fetch('/api/fuel-payments/invoices?status=pending')
        if (!res.ok) return
        const allPending: Invoice[] = await res.json()
        const simulationInvoiceIds = new Set(simulation.invoices.map((inv) => inv.id))
        setOtherUnpaidInvoices(allPending.filter((inv) => !simulationInvoiceIds.has(inv.id)))
      } catch (error) {
        console.error('Error fetching other unpaid invoices:', error)
      }
    }

    void fetchAvailable()
    void fetchOtherUnpaid()
  }, [simulation])

  const generateImage = async (): Promise<string> => {
    if (!imageRef.current || !simulation) throw new Error('Cannot generate image')
    const canvas = await html2canvas(imageRef.current, {
      backgroundColor: '#ffffff',
      scale: 2,
      logging: false
    })
    return canvas.toDataURL('image/png')
  }

  const generatePngBlob = async (): Promise<Blob> => {
    const dataUrl = await generateImage()
    const blob = await (await fetch(dataUrl)).blob()
    return blob.type === 'image/png' ? blob : new Blob([blob], { type: 'image/png' })
  }

  const handleCopyPNG = async () => {
    try {
      const dataUrl = await generateImage()
      const blob = await (await fetch(dataUrl)).blob()
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    } catch (error) {
      console.error('Error copying PNG:', error)
      alert('Failed to copy PNG')
    }
  }

  const handleHoldOut = async () => {
    if (!bankRef.trim()) {
      alert('Please enter a bank reference number for the Hold Out image')
      return
    }
    if (!holdOutImageRef.current || !simulation) return

    try {
      const canvas = await html2canvas(holdOutImageRef.current, {
        backgroundColor: '#ffffff',
        scale: 2,
        logging: false
      })
      const blob = await (await fetch(canvas.toDataURL('image/png'))).blob()
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      alert('Hold Out image copied. No invoices were marked as paid.')
    } catch (error) {
      console.error('Error copying Hold Out PNG:', error)
      alert('Failed to copy Hold Out PNG')
    }
  }

  const handleWhatsApp = () => {
    if (isMobileDevice() && navigator.share) {
      void (async () => {
        try {
          const blob = await generatePngBlob()
          const file = new File([blob], 'proposed-payment.png', { type: 'image/png' })
          if (navigator.canShare?.({ files: [file] })) {
            await navigator.share({ files: [file], title: 'Proposed Payment' })
            return
          }
          alert('Your browser cannot share images directly to WhatsApp Web.')
        } catch (error) {
          console.error('Error sharing via WhatsApp:', error)
          alert('Failed to share via WhatsApp Web')
        }
      })()
      return
    }

    if (!canWritePngToClipboard()) {
      alert('Your browser cannot share images directly to WhatsApp Web.')
      return
    }

    try {
      const { opened, copied } = copyPngAndOpenWhatsAppWeb(generatePngBlob())
      void copied
        .then(() => {
          alert(
            opened
              ? 'PNG copied. Paste in WhatsApp Web with Ctrl+V.'
              : 'PNG copied. Allow pop-ups for this site, then open WhatsApp Web and paste with Ctrl+V.'
          )
        })
        .catch((error) => {
          console.error('Error sharing via WhatsApp:', error)
          alert('Failed to share via WhatsApp Web')
        })
    } catch (error) {
      console.error('Error sharing via WhatsApp:', error)
      alert('Failed to share via WhatsApp Web')
    }
  }

  const selectedTotal = invoices
    .filter((inv) => selectedInvoiceIds.has(inv.id))
    .reduce((sum, inv) => sum + inv.amount, 0)

  const visibleOtherUnpaid = otherUnpaidInvoices.filter((inv) => !hiddenFromImageIds.has(inv.id))
  const omittedFromImageCount = otherUnpaidInvoices.length - visibleOtherUnpaid.length
  const pdfHref = simulation
    ? (() => {
        const omitIds = otherUnpaidInvoices
          .filter((inv) => hiddenFromImageIds.has(inv.id))
          .map((inv) => inv.id)
        const base = `/api/fuel-payments/simulate/${simulation.id}/pdf`
        return omitIds.length > 0 ? `${base}?omit=${encodeURIComponent(omitIds.join(','))}` : base
      })()
    : ''

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4"
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="fuel-make-payment-title"
        className="max-h-[92vh] w-full max-w-5xl overflow-y-auto rounded-lg bg-white p-6 shadow-xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="mb-6 flex items-start justify-between gap-4">
          <div>
            <h2 id="fuel-make-payment-title" className="text-2xl font-bold text-gray-900">
              Mark selected as paid
            </h2>
            <p className="mt-1 text-sm text-gray-600">
              Confirm payment details and mark pending invoices as paid.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {simulating && selectedInvoiceIds.size > 0 && (
              <span className="text-sm text-gray-500">Preparing simulation...</span>
            )}
            {simulation && selectedInvoiceIds.size > 0 && (
              <>
                {omittedFromImageCount > 0 && (
                  <span className="text-sm text-gray-500">
                    {omittedFromImageCount} left off the image
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => void handleCopyPNG()}
                  className="rounded bg-gray-600 px-4 py-2 font-semibold text-white hover:bg-gray-700"
                >
                  Copy PNG
                </button>
                <button
                  type="button"
                  onClick={() => void handleHoldOut()}
                  disabled={!bankRef.trim()}
                  title={!bankRef.trim() ? 'Enter a bank reference first' : 'Copy a paid-looking PNG without changing invoice status'}
                  className="rounded bg-amber-600 px-4 py-2 font-semibold text-white hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Hold Out
                </button>
                <button
                  type="button"
                  onClick={() => void handleWhatsApp()}
                  className="rounded bg-green-600 px-4 py-2 font-semibold text-white hover:bg-green-700"
                >
                  WhatsApp Web
                </button>
                <a
                  href={pdfHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded bg-gray-600 px-4 py-2 font-semibold text-white hover:bg-gray-700"
                >
                  PDF
                </a>
              </>
            )}
          </div>
        </div>

        <div className="mb-4 rounded-lg border border-gray-200 p-4">
          <h3 className="mb-3 text-sm font-semibold text-gray-900">Payment details</h3>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">
                Payment date
              </label>
              <input
                type="date"
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                className="w-full rounded-md border border-gray-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-gray-700">
                Bank ref (numbers only)
              </label>
              <input
                type="text"
                value={bankRef}
                onChange={(e) => setBankRef(e.target.value.replace(/\D/g, ''))}
                placeholder="e.g., 18921926"
                className="w-full rounded-md border border-gray-300 px-3 py-2 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div className="md:col-span-2">
              <label className="mb-1 block text-sm font-medium text-gray-700">
                Transfer description (optional)
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={transferDescription}
                  onChange={(e) => setTransferDescription(e.target.value)}
                  placeholder="e.g., Westline INV001 INV002"
                  className="w-full rounded-md border border-gray-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <button
                  type="button"
                  onClick={() => void handleCopyDescription()}
                  disabled={!transferDescription.trim()}
                  className="rounded border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                  Copy
                </button>
              </div>
            </div>
            <div className="md:col-span-2 flex items-center gap-2">
              <input
                type="checkbox"
                id="fuelAddToCashbook"
                checked={addToCashbook}
                onChange={(e) => setAddToCashbook(e.target.checked)}
                className="rounded border-gray-300"
              />
              <label htmlFor="fuelAddToCashbook" className="text-sm text-gray-700">
                Add to Cashbook as expense
              </label>
            </div>
          </div>
        </div>

        {balance && simulation && (
          <div className="mb-4">
            <ProposedBalanceCards balance={balance} />
          </div>
        )}

        <div className="rounded-lg border border-gray-200 p-4">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-gray-900">
                Pending invoices ({invoices.length})
              </h3>
              <p className="mt-1 text-xs text-gray-500">
                Unchecked invoices are listed under Other Unpaid on the image. Hide any you want left off. They stay unpaid.
              </p>
            </div>
            {invoices.length > 0 && (
              <button
                type="button"
                onClick={handleSelectAll}
                className="text-sm text-blue-600 hover:text-blue-800"
              >
                {selectedInvoiceIds.size === invoices.length ? 'Deselect all' : 'Select all'}
              </button>
            )}
          </div>

          {loading ? (
            <p className="text-sm text-gray-600 py-8 text-center">Loading invoices...</p>
          ) : invoices.length === 0 ? (
            <p className="text-sm text-gray-500 text-center py-8">No pending invoices available.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left">
                      <input
                        type="checkbox"
                        checked={selectedInvoiceIds.size === invoices.length && invoices.length > 0}
                        onChange={handleSelectAll}
                        className="rounded border-gray-300"
                        aria-label="Select all"
                      />
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Invoice #
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Date
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Due date
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Amount
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Type
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      On image
                    </th>
                    <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Edit
                    </th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-gray-200">
                  {invoices.map((invoice) => {
                    const dueStatus = getDueDateStatus(invoice.dueDate)
                    const selected = selectedInvoiceIds.has(invoice.id)
                    const hiddenFromImage = !selected && hiddenFromImageIds.has(invoice.id)
                    return (
                      <tr
                        key={invoice.id}
                        className={hiddenFromImage ? 'bg-amber-50/70' : 'hover:bg-gray-50'}
                      >
                        <td className="px-4 py-4">
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() => handleToggleInvoice(invoice.id)}
                            className="rounded border-gray-300"
                          />
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm font-mono text-gray-900">
                          {invoice.invoiceNumber}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-600">
                          {formatInvoiceDate(invoice.invoiceDate)}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <span
                            className={`px-2 py-1 rounded text-xs font-semibold border ${dueStatus.className}`}
                          >
                            {formatInvoiceDate(invoice.dueDate)}
                          </span>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm font-semibold text-gray-900">
                          {formatAmount(invoice.amount)}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-600">
                          {invoice.type}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm">
                          {selected ? (
                            <span className="text-gray-400">In payment</span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleToggleHiddenFromImage(invoice.id)}
                              className={
                                hiddenFromImage
                                  ? 'font-medium text-amber-800 hover:text-amber-950'
                                  : 'font-medium text-gray-600 hover:text-gray-900'
                              }
                            >
                              {hiddenFromImage ? 'Hidden · Show' : 'Hide'}
                            </button>
                          )}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-right">
                          <button
                            type="button"
                            onClick={() =>
                              setEditingInvoice({
                                id: invoice.id,
                                invoiceNumber: invoice.invoiceNumber,
                                amount: invoice.amount,
                                type: invoice.type,
                                invoiceDate: invoice.invoiceDate,
                                dueDate: invoice.dueDate,
                                notes: invoice.notes
                              })
                            }
                            disabled={processing}
                            className="text-sm font-medium text-blue-600 hover:text-blue-800 disabled:opacity-50"
                          >
                            Edit
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 pt-4">
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm text-gray-700">
            <span>{selectedInvoiceIds.size} selected</span>
            <span className="font-semibold text-gray-800">Total:</span>
            <span className="text-lg font-bold text-gray-950">{formatAmount(selectedTotal)}</span>
          </span>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => void handleClose()}
              disabled={processing}
              className="rounded bg-gray-500 px-4 py-2 font-semibold text-white hover:bg-gray-600 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleMakePayment()}
              disabled={processing || selectedInvoiceIds.size === 0 || !bankRef.trim()}
              className="rounded bg-blue-600 px-4 py-2 font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {processing ? 'Processing...' : 'Make payment'}
            </button>
          </div>
        </div>
        {simulation && (
          <div
            ref={imageRef}
            className="fixed -left-[9999px] top-0 w-[800px] bg-white p-8"
            style={{
              fontFamily: 'monospace, Courier, monospace',
              fontSize: '14px',
              lineHeight: '1.5',
              color: '#000000'
            }}
          >
            <div style={{ marginBottom: '12px' }}>
              <div style={{ fontWeight: 'bold', fontSize: '16px', marginBottom: '16px' }}>
                Proposed Payment - {formatInvoiceDate(simulation.simulationDate)}
              </div>

              {simulation.invoices.map((inv) => {
                const daysPastDue = calculateDaysPastDue(inv.dueDate)
                const dpdText = daysPastDue > 0 ? `${daysPastDue} dpd` : ''
                return (
                  <div key={inv.id} style={{ marginBottom: '4px' }}>
                    <span
                      style={{
                        fontWeight: 'bold',
                        display: 'inline-block',
                        width: '70px'
                      }}
                    >
                      {inv.invoiceNumber}
                    </span>
                    <span
                      style={{
                        display: 'inline-block',
                        width: '100px',
                        textAlign: 'right'
                      }}
                    >
                      {formatAmount(inv.amount)}
                    </span>
                    <span
                      style={{
                        display: 'inline-block',
                        width: '140px',
                        marginLeft: '20px'
                      }}
                    >
                      {`Due ${formatInvoiceDate(inv.dueDate)}`}
                    </span>
                    <span
                      style={{
                        display: 'inline-block',
                        width: '80px',
                        marginLeft: '20px'
                      }}
                    >
                      {inv.type}
                    </span>
                    {dpdText && (
                      <span
                        style={{
                          display: 'inline-block',
                          width: '80px',
                          marginLeft: '20px',
                          color: '#666'
                        }}
                      >
                        {dpdText}
                      </span>
                    )}
                  </div>
                )
              })}

              <div style={{ marginTop: '4px', marginBottom: '4px' }}>
                <span style={{ display: 'inline-block', width: '70px' }} />
                <span
                  style={{
                    display: 'inline-block',
                    width: '100px',
                    textAlign: 'right',
                    fontWeight: 'bold'
                  }}
                >
                  {formatAmount(simulation.totalAmount)}
                </span>
                <span
                  style={{
                    display: 'inline-block',
                    width: '140px',
                    marginLeft: '20px'
                  }}
                />
                <span
                  style={{
                    display: 'inline-block',
                    width: '80px',
                    marginLeft: '20px'
                  }}
                />
                <span
                  style={{
                    display: 'inline-block',
                    width: '80px',
                    marginLeft: '20px'
                  }}
                />
              </div>
              <div
                style={{
                  fontSize: '12px',
                  color: '#666',
                  marginTop: '4px',
                  fontWeight: 'bold',
                  marginLeft: '190px'
                }}
              >
                planned {formatInvoiceDate(simulation.simulationDate)}
              </div>
              <div
                style={{
                  fontSize: '12px',
                  color: '#666',
                  fontWeight: 'bold',
                  marginLeft: '190px'
                }}
              >
                Ref pending
              </div>
            </div>

            {balance && (
              <div style={{ marginBottom: '24px' }}>
                <div style={{ fontWeight: 'bold', fontSize: '16px', marginBottom: '8px' }}>
                  Balance Information
                </div>
                <ProposedBalanceCards balance={balance} />
              </div>
            )}

            {visibleOtherUnpaid.length > 0 && (
              <div>
                <div style={{ fontWeight: 'bold', fontSize: '16px', marginBottom: '8px' }}>
                  Other Unpaid Invoices
                </div>
                {visibleOtherUnpaid.map((inv) => {
                  const daysPastDue = calculateDaysPastDue(inv.dueDate)
                  const dpdText = daysPastDue > 0 ? `${daysPastDue} dpd` : ''
                  return (
                    <div key={inv.id} style={{ marginBottom: '4px' }}>
                      <span
                        style={{
                          fontWeight: 'bold',
                          display: 'inline-block',
                          width: '70px'
                        }}
                      >
                        {inv.invoiceNumber}
                      </span>
                      <span
                        style={{
                          display: 'inline-block',
                          width: '100px',
                          textAlign: 'right'
                        }}
                      >
                        {formatAmount(inv.amount)}
                      </span>
                      <span
                        style={{
                          display: 'inline-block',
                          width: '140px',
                          marginLeft: '20px'
                        }}
                      >
                        {`Due ${formatInvoiceDate(inv.dueDate)}`}
                      </span>
                      <span
                        style={{
                          display: 'inline-block',
                          width: '80px',
                          marginLeft: '20px'
                        }}
                      >
                        {inv.type}
                      </span>
                      {dpdText && (
                        <span
                          style={{
                            display: 'inline-block',
                            width: '80px',
                            marginLeft: '20px',
                            color: '#666'
                          }}
                        >
                          {dpdText}
                        </span>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
        {simulation && balance && (
          <div
            ref={holdOutImageRef}
            className="fixed -left-[9999px] top-0 w-[800px] bg-white p-8"
            style={{
              fontFamily: 'monospace, Courier, monospace',
              fontSize: '14px',
              lineHeight: '1.5',
              color: '#000000'
            }}
          >
            <div style={{ marginBottom: '12px' }}>
              <div style={{ fontWeight: 'bold', fontSize: '16px', marginBottom: '8px' }}>
                Fuel Payment - {formatInvoiceDate(simulation.simulationDate)}
              </div>
              {simulation.invoices.map((inv) => (
                <div key={inv.id} style={{ marginBottom: '4px' }}>
                  <span style={{ fontWeight: 'bold', display: 'inline-block', width: '70px' }}>
                    {inv.invoiceNumber}
                  </span>
                  <span style={{ display: 'inline-block', width: '100px', textAlign: 'right' }}>
                    {formatAmount(inv.amount)}
                  </span>
                  <span style={{ display: 'inline-block', width: '80px', marginLeft: '20px' }}>
                    {inv.type}
                  </span>
                </div>
              ))}
              <div style={{ marginTop: '4px', marginBottom: '4px' }}>
                <span style={{ display: 'inline-block', width: '70px' }} />
                <span style={{ display: 'inline-block', width: '100px', textAlign: 'right', fontWeight: 'bold' }}>
                  {formatAmount(simulation.totalAmount)}
                </span>
              </div>
              <div style={{ fontSize: '12px', color: '#666', marginTop: '4px', fontWeight: 'bold', marginLeft: '190px' }}>
                paid {formatInvoiceDate(simulation.simulationDate)}
              </div>
              <div style={{ fontSize: '12px', color: '#666', fontWeight: 'bold', marginLeft: '190px' }}>
                Ref <span style={{ color: '#1d4ed8' }}>{bankRef.trim()}</span>
              </div>
            </div>
            <div>
              <div style={{ fontWeight: 'bold', fontSize: '16px', marginBottom: '8px' }}>
                Balance Information
              </div>
              <div>Balance Before (Available): {formatAmount(balance.westlineBefore)}</div>
              <div>Balance After (Available - Paid): {formatAmount(balance.westlineAfter)}</div>
            </div>
          </div>
        )}
      </div>

      <FuelQuickEditInvoiceModal
        open={editingInvoice != null}
        invoice={editingInvoice}
        onClose={() => setEditingInvoice(null)}
        onSaved={handleQuickEditSaved}
      />
    </div>
  )
}
