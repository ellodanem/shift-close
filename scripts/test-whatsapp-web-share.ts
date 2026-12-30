import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { copyPngAndOpenWhatsAppWeb, WHATSAPP_WEB_SEND_URL } from '../lib/whatsapp-web-share'

describe('copyPngAndOpenWhatsAppWeb', () => {
  it('opens WhatsApp Web in the same turn as the clipboard write starts', async () => {
    const calls: string[] = []
    let finishWrite: (() => void) | undefined
    const writeStarted = new Promise<void>((resolve) => {
      finishWrite = resolve
    })

    const originalClipboardItem = globalThis.ClipboardItem
    const originalNavigator = globalThis.navigator
    const originalWindow = globalThis.window

    class FakeClipboardItem {
      items: Record<string, Blob | Promise<Blob>>
      constructor(items: Record<string, Blob | Promise<Blob>>) {
        this.items = items
      }
    }

    Object.defineProperty(globalThis, 'ClipboardItem', {
      configurable: true,
      value: FakeClipboardItem
    })
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          write: () => {
            calls.push('write')
            return writeStarted
          }
        }
      }
    })
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        open: (url: string, target: string) => {
          calls.push(`open:${url}:${target}`)
          return { closed: false }
        }
      }
    })

    try {
      const png = new Blob(['png'], { type: 'image/png' })
      const result = copyPngAndOpenWhatsAppWeb(png)
      assert.deepEqual(calls, ['write', `open:${WHATSAPP_WEB_SEND_URL}:_blank`])
      assert.equal(result.opened?.closed, false)
      finishWrite?.()
      await result.copied
    } finally {
      Object.defineProperty(globalThis, 'ClipboardItem', {
        configurable: true,
        value: originalClipboardItem
      })
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: originalNavigator
      })
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: originalWindow
      })
    }
  })
})
