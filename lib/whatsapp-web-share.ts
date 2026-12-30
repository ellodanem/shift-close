export const WHATSAPP_WEB_SEND_URL = 'https://web.whatsapp.com/send'

export function canWritePngToClipboard(): boolean {
  return Boolean(
    typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.write === 'function' &&
      typeof ClipboardItem !== 'undefined'
  )
}

/**
 * Copy a PNG and open WhatsApp Web during the same click.
 * Call this synchronously from the click handler. Awaiting first lets the
 * browser treat window.open as a popup and block the WhatsApp tab.
 */
export function copyPngAndOpenWhatsAppWeb(png: Blob | Promise<Blob>): {
  opened: Window | null
  copied: Promise<void>
} {
  const copied = navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
  const opened = window.open(WHATSAPP_WEB_SEND_URL, '_blank')
  return { opened, copied }
}
