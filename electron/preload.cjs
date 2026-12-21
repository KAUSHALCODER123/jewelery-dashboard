const { contextBridge, ipcRenderer } = require('electron')

/**
 * Unwrap the { ok, data, error } envelope from main so callers can just `await`
 * a value and use try/catch for failures.
 */
async function call(channel, payload) {
  const res = await ipcRenderer.invoke(channel, payload)
  if (res && typeof res === 'object' && 'ok' in res) {
    if (!res.ok) throw new Error(res.error || 'Operation failed')
    return res.data
  }
  return res
}

const group = (name, methods) =>
  Object.fromEntries(methods.map((m) => [m, (payload) => call(`${name}:${m}`, payload)]))

contextBridge.exposeInMainWorld('api', {
  auth: group('auth', [
    'status', 'login', 'logout', 'list', 'addUser', 'setActive', 'setRole',
    'changePassword', 'resetPassword', 'removeUser', 'permissions',
  ]),

  waBroadcast: group('waBroadcast', ['ready', 'settings', 'saveSettings', 'test', 'preview', 'setConsent', 'start', 'status', 'retryFailed', 'resendUnknown', 'resume', 'list', 'pickImage']),
  photo: group('photo', ['add', 'list', 'firstThumbs', 'get', 'remove']),
  dashboard: group('dashboard', ['summary', 'attention', 'leakage', 'ageing']),
  company: group('company', ['read', 'save']),
  settings: group('settings', ['all', 'set', 'savePrint']),
  taxExport: group('taxExport', ['tallyConfig', 'tally', 'tallyCompanies', 'tallySend', 'gstr1Preview', 'gstr1']),

  itemType: group('itemType', ['list', 'save', 'remove']),
  itemGroup: group('itemGroup', ['list', 'save', 'remove']),
  design: group('design', ['list', 'save', 'remove']),
  item: group('item', ['page', 'list', 'save', 'remove', 'blockers']),
  metalRate: group('metalRate', ['today', 'save', 'history']),
  rateMaster: group('rateMaster', ['list', 'save', 'remove', 'resolve']),
  gridPref: group('gridPref', ['read', 'save', 'reset', 'all']),
  branch: group('branch', ['list', 'save', 'remove', 'stock']),
  stockTransfer: group('stockTransfer', ['list', 'read', 'save', 'remove']),

  tagStock: group('tagStock', [
    'page', 'facets', 'list', 'nextTag', 'saveBatch', 'updateRows', 'remove', 'findByTag', 'search',
    'searchPaged', 'exact', 'markPrinted', 'clearPrinted',
    'rfidCheck', 'linkRfid', 'unlinkRfid',
  ]),
  looseStock: group('looseStock', ['summary', 'ledger', 'convert', 'opening', 'openingBalances']),
  looseItem: group('looseItem', ['balances', 'ledger', 'opening', 'adjust', 'clearMovement']),
  party: group('party', ['list', 'read', 'balance', 'metalBalance', 'loyaltyBalance', 'save', 'remove']),
  account: group('account', ['list', 'save', 'nextCode']),
  series: group('series', ['list', 'peek', 'save']),
  locks: group('locks', ['check']),

  sale: group('sale', ['list', 'page', 'read', 'save', 'remove', 'forPrint']),
  urd: group('urd', ['list', 'page', 'read', 'save', 'remove', 'forPrint']),
  purchase: group('purchase', ['list', 'page', 'read', 'save', 'remove', 'tally', 'openForTagging', 'markTallied', 'forPrint']),
  refinery: group('refinery', ['list', 'page', 'read', 'save', 'remove']),
  order: group('order', ['list', 'page', 'read', 'save', 'setStatus', 'remove', 'toInvoice']),
  voucher: group('voucher', ['list', 'page', 'save', 'remove', 'forPrint']),
  rawPrint: group('rawPrint', ['printers', 'tags', 'testTag']),
  karagir: group('karagir', ['ledger', 'issue', 'receive', 'removeIssue', 'removeReceive']),
  saleReturn: group('saleReturn', ['list', 'page', 'read', 'quote', 'save', 'remove']),
  purchaseReturn: group('purchaseReturn', ['list', 'page', 'read', 'quote', 'save', 'reconcilePlan', 'reconcile', 'remove']),
  stockSettlement: group('stockSettlement', ['list', 'page', 'read', 'save', 'remove']),
  gss: group('gss', [
    'schemes', 'saveScheme', 'removeScheme', 'types', 'merge',
    'accounts', 'readAccount', 'assign', 'balance',
    'receive', 'unreceive', 'closeAccount', 'removeAccount',
  ]),
  goldLoans: group('goldLoans', ['list', 'read', 'create', 'quote', 'receive', 'close']),
  staff: group('staff', ['list', 'save', 'attendanceDay', 'markAttendance', 'payrollPreview', 'savePayroll', 'payPayroll']),

  reports: group('reports', [
    'stock', 'ledger', 'metalLedger', 'accountCumStock', 'metalOutstanding', 'orderTracking',
    'dayBook', 'oldGold', 'outstanding', 'outstandingList', 'reorder', 'gstRegister', 'dashboard',
    'dashboardV2',
    'trialBalance', 'profitAndLoss', 'balanceSheet',
    'cashBook', 'journal', 'register',
    'gstReturn', 'gstSummary', 'hsnSummary', 'tcsTds', 'schemeReport', 'mis', 'reconcile',
  ]),
  audit: group('audit', ['list', 'facets']),
  followups: group('followups', ['list', 'summary', 'markDone', 'templates', 'buildMessage']),
  preorders: group('preorders', ['list', 'read', 'save', 'setStatus', 'toInvoice', 'message', 'logFollowup']),
  approvals: group('approvals', ['request', 'decide', 'cancel', 'list']),
  holds: group('holds', ['place', 'release', 'sweep']),
  parked: group('parked', ['list', 'read', 'park', 'discard', 'finalize']),
  stockCount: group('stockCount', ['create', 'read', 'list', 'scan', 'scanMany', 'setStatus', 'discrepancies', 'sheet']),
  closing: group('closing', ['open', 'read', 'list', 'saveCount', 'saveCounts', 'match', 'submit', 'approve', 'reopen']),
  repairs: group('repairs', ['create', 'update', 'read', 'list', 'transition', 'addAttachment']),
  reservations: group('reservations', ['create', 'set', 'list', 'sweep']),
  memos: group('memos', ['issue', 'close', 'list']),
  sellerGoods: group('sellerGoods', ['issue', 'returnItems', 'read', 'list', 'summary']),
  hallmark: group('hallmark', ['create', 'read', 'list', 'dispatch', 'cancel', 'receive']),
  catalogue: group('catalogue', ['categories', 'saveCategory', 'saveAlias', 'removeAlias', 'aliasSearch', 'previewCsv', 'commitCsv', 'mergeItems', 'unresolved']),
  customer: group('customer', ['summary']),
  calc: group('calc', ['saleTotals', 'urdTotals', 'amountInWords']),

  print: {
    html: (payload) => ipcRenderer.invoke('print:html', payload),
    pdf: (payload) => ipcRenderer.invoke('print:pdf', payload),
    /** The same PDF, written into the app's bills folder with no dialog. */
    pdfFile: (payload) => ipcRenderer.invoke('print:pdfFile', payload),
  },
  file: {
    saveText: (payload) => ipcRenderer.invoke('file:saveText', payload),
    /** Show a file the app wrote in Explorer. Refuses any other path. */
    reveal: (payload) => ipcRenderer.invoke('file:reveal', payload),
  },
  backup: {
    status: () => ipcRenderer.invoke('backup:status'),
    create: () => ipcRenderer.invoke('backup:create'),
    /** Read a chosen backup and report what it holds. Changes nothing. */
    inspect: () => ipcRenderer.invoke('backup:inspect'),
    /** Replace the live books with that backup, then restart the app. */
    restore: (p) => ipcRenderer.invoke('backup:restore', p),
    /** Counts of what is in the books now. Changes nothing. */
    current: () => ipcRenderer.invoke('backup:current'),
    /** Delete every entry, keep the setup, then restart. Needs { confirm: 'DELETE' }. */
    clearEntries: (p) => ipcRenderer.invoke('backup:clearEntries', p),
  },
  gdrive: group('gdrive', [
    'status', 'saveCredentials', 'connect', 'disconnect',
    'setAutoDaily', 'backupNow', 'listBackups', 'openFolder',
  ]),
  /** Read-only phone view over the shop Wi-Fi. Owner only. */
  mobile: group('mobile', ['status', 'qr', 'setEnabled', 'setPort']),
  /** Hands a URL to the OS — used for WhatsApp / SMS / email. Nothing is sent by the app. */
  send: {
    whatsapp: (p) => ipcRenderer.invoke('send:whatsapp', p),
    /**
     * WhatsApp with the bill PDF attached: the file goes on the clipboard and
     * WhatsApp opens on the chat, so the user pastes or picks the paperclip.
     */
    whatsappFile: (p) => ipcRenderer.invoke('send:whatsappFile', p),
    sms: (p) => ipcRenderer.invoke('send:sms', p),
    email: (p) => ipcRenderer.invoke('send:email', p),
  },
  app: {
    info: () => ipcRenderer.invoke('app:info'),
    edition: () => ipcRenderer.invoke('app:edition'),
  },
})
