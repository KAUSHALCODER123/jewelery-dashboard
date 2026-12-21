import React, { useState } from 'react'
import { Icon } from './icons'
import { useToast } from './ui'

/**
 * Sharing a bill on WhatsApp, with the bill's own PDF attached.
 *
 * The app cannot send anything itself — it holds no WhatsApp account and no
 * credentials. So the flow is: save the bill as a PDF, put that file on the
 * clipboard, open WhatsApp on the chat, and let the shopkeeper attach the file
 * and press send. The one thing this has to get right is telling them so, in
 * words that match what actually happened, rather than a toast that says
 * "sent" when the file is sitting in a folder and the clipboard never took it.
 *
 * `share` returns what the main process did, so this can say whether the
 * clipboard took the PDF and offer the saved copy when it did not.
 */
export function useBillShare() {
  const { push } = useToast()
  const [busy, setBusy] = useState(false)
  const [ask, setAsk] = useState<null | { filePath: string; fileName: string; reason: string }>(null)

  /**
   * Render the bill, put it on the clipboard and open WhatsApp on the chat.
   *
   * Failures are reported here rather than left to the caller, so no screen can
   * end up with a rejected promise and a button that looks like it did nothing —
   * a bill with no number on file is the common case, and it has to say so.
   */
  const share = async (
    fn: () => Promise<{ filePath: string; fileName: string; attached: boolean; pasted?: boolean; attachError?: string }>
  ) => {
    if (busy) return
    setBusy(true)
    try {
      const r = await fn()
      setAsk({
        filePath: r.filePath,
        fileName: r.fileName,
        // The wording has to match what actually happened: promising a Ctrl+V
        // when the clipboard never took the file would leave the shopkeeper
        // pressing it and sending a message with no bill on it.
        reason: window.api.cloud
          ? `WhatsApp is open with the bill summary typed in. To send ${r.fileName} too, save it with the PDF button and attach it there.`
          : r.pasted
          ? `Automatic paste was sent to WhatsApp. Check that ${r.fileName} appears with your message, then press send.`
          : r.attached
            ? `WhatsApp is open on the chat. Press Ctrl+V in the message box to attach ${r.fileName}, then press send.`
          : `WhatsApp is open on the chat, but the clipboard would not take the file. Attach ${r.fileName} with the paperclip, then press send.`,
      })
    } catch (e: any) {
      push('error', e?.message || 'Could not send this bill on WhatsApp')
    } finally {
      setBusy(false)
    }
  }

  return { share, busy, ask, setAsk }
}

/**
 * The panel that stays up after WhatsApp opens. It has to survive the shopkeeper
 * switching away to WhatsApp and back, so the reason is on screen rather than in
 * a toast that has long since faded.
 */
export function ShareHint({ ask, onClose }: {
  ask: null | { filePath: string; fileName: string; reason: string }
  onClose: () => void
}) {
  if (!ask) return null
  return (
    <div className="share-hint" role="status">
      <Icon.whatsapp />
      <div className="share-hint-text">
        <div className="share-hint-title">Send the bill on WhatsApp</div>
        <div>{ask.reason}</div>
      </div>
      {!window.api.cloud && <button className="btn btn-sm" title="Open the folder in case you would rather pick the file"
        onClick={() => window.api.file.reveal({ filePath: ask.filePath }).catch(() => {})}>
        <Icon.folder /> Open folder
      </button>}
      <button className="btn btn-sm" onClick={onClose}>Got it</button>
    </div>
  )
}
