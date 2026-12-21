/**
 * Security & Permissions Runtime Verification Harness (Agent 09 - SEC)
 *
 * Runs unmodified production electron/main.cjs IPC handlers against a throwaway
 * temp database in os.tmpdir(). Never touches %APPDATA% or production data.
 */
const electron = require('electron')
const { app, ipcMain, shell } = electron
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const http = require('node:http')

const repoRoot = path.resolve(__dirname, '..', '..')
const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'parivar-sec-audit-'))
app.setPath('userData', tmpUserData)
process.env.NODE_ENV = 'production'

// Capture every real IPC handler registered by electron/main.cjs
const handlers = new Map()
const origHandle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, fn) => {
  handlers.set(channel, fn)
  return origHandle(channel, fn)
}

// Prevent shell.openExternal from actually launching OS apps during automated test
const externalCalls = []
shell.openExternal = async (url) => {
  externalCalls.push(url)
  return true
}

// Load real electron/main.cjs
require(path.join(repoRoot, 'electron', 'main.cjs'))

function httpReq(port, method, urlPath, { body, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: urlPath,
        headers: {
          ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
        },
      },
      (res) => {
        let buf = ''
        res.on('data', (c) => (buf += c))
        res.on('end', () => {
          let json = null
          try { json = JSON.parse(buf) } catch {}
          const sc = res.headers['set-cookie']?.[0]
          resolve({ status: res.statusCode, json, headers: res.headers, cookie: sc ? sc.split(';')[0] : null })
        })
      }
    )
    req.on('error', reject)
    if (data) req.write(data)
    req.end()
  })
}

async function invoke(channel, payload) {
  const fn = handlers.get(channel)
  if (!fn) return { ok: false, error: `NO_HANDLER:${channel}` }
  try {
    return await fn({}, payload)
  } catch (err) {
    return { ok: false, error: err.message || String(err), threw: true }
  }
}

app.whenReady().then(async () => {
  // Wait a tick for main.cjs app.whenReady().then(...) to finish registerIpc()
  await new Promise((r) => setTimeout(r, 300))

  const results = {
    tmpUserData,
    totalHandlers: handlers.size,
    channelList: [...handlers.keys()],
    tests: [],
  }
  const record = (id, label, outcome, detail) => {
    results.tests.push({ id, label, outcome, detail })
    console.log(`[${id}] ${label} => ${outcome} | ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`)
  }

  try {
    const { auth, session } = require(path.join(repoRoot, 'electron', 'auth.cjs'))
    const db = require(path.join(repoRoot, 'electron', 'db.cjs'))
    const mob = require(path.join(repoRoot, 'electron', 'mobile.cjs'))
    const today = new Date().toISOString().slice(0, 10)

    // ── 1. Unauthenticated checks ──────────────────────────────────────
    const st = await invoke('auth:status')
    record('PRE-1', 'auth:status before login reveals userCount & defaultPassword',
      st.ok ? 'ALLOWED' : 'DENIED', st.data)

    const appInfo = await invoke('app:info')
    record('PRE-2', 'app:info before login (no guard)',
      appInfo.version ? 'ALLOWED' : 'DENIED', appInfo)

    // Create a dummy file in tmpUserData to test send:whatsappFile path check
    const dummySecret = path.join(tmpUserData, 'sensitive-test.txt')
    fs.writeFileSync(dummySecret, 'secret-data', 'utf8')
    // Note: send:whatsappFile tries clipboard + openExternal; call send:whatsapp and send:email too
    const waPre = await invoke('send:whatsapp', { mobile: '9876543210', text: 'hi' })
    record('PRE-3', 'send:whatsapp before login (no session.require)',
      waPre.ok ? 'ALLOWED' : 'DENIED', { res: waPre, opened: externalCalls.slice(-1)[0] })

    const emailPre = await invoke('send:email', {
      email: 'a@b.com?cc=evil@x.com&body=injected',
      subject: 'test',
      text: 'body',
    })
    record('PRE-4', 'send:email before login + unencoded email parameter',
      emailPre.ok ? 'ALLOWED' : 'DENIED', { res: emailPre, opened: externalCalls.slice(-1)[0] })

    const salePre = await invoke('sale:list', {})
    record('PRE-5', 'sale:list before login (guarded by daily)',
      salePre.ok ? 'ALLOWED' : 'DENIED', salePre)

    // ── 2. Bootstrap, default creds, desktop brute force, seed data ────
    const loginAdmin = await invoke('auth:login', { username: 'admin', password: 'admin' })
    record('AUTH-1', 'Fresh DB default admin/admin login',
      loginAdmin.ok ? 'ALLOWED' : 'DENIED', loginAdmin.data)

    // Attempt 10 wrong passwords on desktop auth:login (test lockout)
    await invoke('auth:logout')
    let lockedOut = false
    for (let i = 0; i < 10; i++) {
      const bad = await invoke('auth:login', { username: 'admin', password: `wrong${i}` })
      if (bad.error && /too many|locked|wait/i.test(bad.error)) lockedOut = true
    }
    const afterBad = await invoke('auth:login', { username: 'admin', password: 'admin' })
    record('AUTH-2', 'Desktop auth:login after 10 wrong attempts (no lockout)',
      afterBad.ok && !lockedOut ? 'NO_LOCKOUT' : 'LOCKED_OUT', { lockedOut, loginAfter10Fails: afterBad.ok })

    // Seed shop data as owner
    const g22 = (await invoke('itemGroup:list')).data.find((g) => /22K/.test(g.name)) || (await invoke('itemGroup:list')).data[0]
    const itemRes = await invoke('item:save', {
      name: 'Gold Ring', item_type_id: g22.item_type_id, item_group_id: g22.id,
      design_id: null, weight_mode: 'WEIGHT', uom: 'GRAM', hsn: '7113', image: '',
    })
    const itemId = itemRes.data
    const looseRes = await invoke('item:save', {
      name: 'Beads Mani', item_type_id: g22.item_type_id, item_group_id: g22.id,
      design_id: null, weight_mode: 'WEIGHT', stock_mode: 'LOOSE_WT', uom: 'GRAM', hsn: '7113', image: '',
    })
    const looseId = looseRes.data
    await invoke('looseItem:opening', { item_id: looseId, gross_wt: 100, rate: 50, entry_date: today })

    const custId = (await invoke('party:save', {
      party_type: 'CUSTOMER', name: 'Test Customer', mobile: '9000000001',
      state: 'Maharashtra', opening_balance: 0, opening_dr_cr: 'Dr', metals: [],
    })).data
    const tagIds = (await invoke('tagStock:saveBatch', {
      itemId,
      rows: [
        { gross_wt: 10, stone_wt: 0, net_wt: 10, purity: 91.6, mkg_per_gm: 500, purchase_rate: 6000, entry_date: today },
        { gross_wt: 12, stone_wt: 0, net_wt: 12, purity: 91.6, mkg_per_gm: 500, purchase_rate: 6000, entry_date: today },
      ],
    })).data
    const tags = (await invoke('tagStock:list', { status: 'IN_STOCK' })).data
    const tag1 = tags[0], tag2 = tags[1]

    const sale1 = (await invoke('sale:save', {
      head: {
        prefix: 'COM', bill_date: today, party_id: custId, party_name: 'Test Customer',
        state: 'Maharashtra', is_credit: 0, payment_mode: 'Cash', gst_pct: 3,
        bill_discount: 0, making_discount: 0, other_amount: 0, manual_urd_amount: 0,
        tcs_pct: 0, amount_received: 70000,
      },
      items: [{
        tag: tag1.tag, tag_stock_id: tag1.id, item_id: itemId, item_name: 'Gold Ring', hsn: '7113',
        qty: 1, gross_wt: 10, purity: 91.6, stone_wt: 0, net_wt: 10,
        rate_per_gm: 6500, mkg_per_gm: 500, hallmark_charges: 45,
      }],
    })).data

    // Create staff and manager accounts (note: 4-char password allowed)
    const staffUser = (await invoke('auth:addUser', {
      username: 'staff1', name: 'Staff One', role: 'staff', password: '1234',
    })).data
    const mgrUser = (await invoke('auth:addUser', {
      username: 'mgr1', name: 'Manager One', role: 'manager', password: '1234',
    })).data
    record('AUTH-3', '4-character password accepted for staff & manager',
      staffUser?.id && mgrUser?.id ? 'ALLOWED' : 'DENIED', { staffRole: staffUser?.role, mgrRole: mgrUser?.role })

    // Save dummy gdrive client_id + secret to check settings:all exposure
    await invoke('settings:set', { key: 'gdrive_client_id', value: 'test-client.apps.googleusercontent.com' })
    await invoke('settings:set', { key: 'loyalty_earn_pct', value: '2' })

    // Create an approval request by staff1, later test if staff1 can cancel it
    await invoke('auth:logout')
    await invoke('auth:login', { username: 'staff1', password: '1234' })

    // ── 3. Low-privilege STAFF session tests ───────────────────────────
    const staffTests = [
      // Sensitive channels that SHOULD BE DENIED (explicitly gated):
      ['STAFF-DENY-1', 'auth:addUser', { username: 'rogue', name: 'Rogue', role: 'owner', password: 'abcd' }],
      ['STAFF-DENY-2', 'auth:setRole', { id: staffUser.id, role: 'owner' }],
      ['STAFF-DENY-3', 'auth:resetPassword', { id: 1, newPassword: 'hack' }],
      ['STAFF-DENY-4', 'sale:remove', { id: sale1.id }],
      ['STAFF-DENY-5', 'tagStock:remove', { id: tag2.id }],
      ['STAFF-DENY-6', 'settings:set', { key: 'loyalty_earn_pct', value: '50' }],
      ['STAFF-DENY-7', 'settings:set', { key: 'mobile_enabled', value: '1' }],
      ['STAFF-DENY-8', 'company:save', { name: 'Hacked Shop' }],
      ['STAFF-DENY-9', 'backup:restore', { filePath: '' }],
      ['STAFF-DENY-10', 'backup:clearEntries', { confirm: 'DELETE' }],
      ['STAFF-DENY-11', 'mobile:setEnabled', { enabled: true }],
      ['STAFF-DENY-12', 'gdrive:backupNow', {}],
      ['STAFF-DENY-13', 'approvals:decide', { id: 1, approve: true }],
      ['STAFF-DENY-14', 'closing:approve', { id: 1 }],
      ['STAFF-DENY-15', 'looseItem:clearMovement', { id: 1 }],
    ]
    for (const [id, ch, pl] of staffTests) {
      const r = await invoke(ch, pl)
      record(id, `Staff calls ${ch}`, r.ok ? 'ALLOWED' : 'DENIED', r.ok ? r.data : r.error)
    }

    // Sensitive channels that FALL THROUGH TO DEFAULT 'daily' (or bypass):
    // 3a. Staff reads settings:all (exposes all shop config + Drive keys/tokens)
    const sAll = await invoke('settings:all')
    record('STAFF-ALLOW-1', 'Staff reads settings:all (incl. gdrive_client_id, loyalty, etc.)',
      sAll.ok ? 'ALLOWED' : 'DENIED', sAll.data)

    // 3b. Staff writes rateMaster:save (making/wastage rates)
    const rmRes = await invoke('rateMaster:save', {
      kind: 'MAKING', scope: 'ITEM', ref_id: itemId, per_gram: 0, flat: 0,
    })
    record('STAFF-ALLOW-2', 'Staff edits rateMaster:save (sets making rate to ₹0)',
      rmRes.ok ? 'ALLOWED' : 'DENIED', rmRes)

    // 3c. Staff edits itemGroup purity (itemGroup:save)
    const igRes = await invoke('itemGroup:save', { ...g22, purity: 50.0 })
    record('STAFF-ALLOW-3', 'Staff edits itemGroup:save (changes 22K purity to 50.0%)',
      igRes.ok ? 'ALLOWED' : 'DENIED', igRes)
    // restore purity
    await invoke('itemGroup:save', { ...g22 })

    // 3d. Staff edits existing same-day sale bill (applies 90% discount, changes rate, no audit_event)
    const origSale = (await invoke('sale:read', { id: sale1.id })).data
    const editSale = await invoke('sale:save', {
      head: {
        ...origSale,
        bill_discount: 50000,
        amount_received: 15000,
        is_credit: 1,
      },
      items: origSale.items,
      urds: [],
      metals: [],
      payments: [],
    })
    const auditAfterEdit = db.get().prepare(`SELECT COUNT(*) c FROM audit_event WHERE entity='sale' OR operation LIKE '%SALE%'`).get().c
    record('STAFF-ALLOW-4', 'Staff edits existing sale:save (adds ₹50,000 discount) + audit_event count',
      editSale.ok ? 'ALLOWED' : 'DENIED', { editSale, auditRowsForSale: auditAfterEdit })

    // 3e. Staff edits tagStock:updateRows (changes purity, net_wt, mkg_per_gm, purchase_rate)
    const updTag = await invoke('tagStock:updateRows', {
      rows: [{ id: tag2.id, purity: 75, mkg_per_gm: 10, purchase_rate: 100 }],
    })
    record('STAFF-ALLOW-5', 'Staff edits tagStock:updateRows (alters purity/making/cost)',
      updTag.ok ? 'ALLOWED' : 'DENIED', updTag)

    // 3f. Staff clears barcode printed flag (tagStock:clearPrinted)
    await invoke('tagStock:markPrinted', { ids: [tag2.id], copies: 1 })
    const clrPrint = await invoke('tagStock:clearPrinted', { ids: [tag2.id] })
    record('STAFF-ALLOW-6', 'Staff calls tagStock:clearPrinted (resets barcode reprint lock)',
      clrPrint.ok ? 'ALLOWED' : 'DENIED', clrPrint)

    // 3g. Staff adjusts loose stock (looseItem:adjust & looseItem:opening & looseStock:opening)
    const adjLoose = await invoke('looseItem:adjust', { item_id: looseId, gross_wt: -50, remark: 'staff shrink' })
    record('STAFF-ALLOW-7', 'Staff calls looseItem:adjust (-50g stock adjustment)',
      adjLoose.ok ? 'ALLOWED' : 'DENIED', adjLoose)

    const openMetal = await invoke('looseStock:opening', { metal: 'Gold', gross_wt: 500, net_wt: 500, fine_wt: 458 })
    record('STAFF-ALLOW-8', 'Staff calls looseStock:opening (overwrites opening gold stock)',
      openMetal.ok ? 'ALLOWED' : 'DENIED', openMetal)

    // 3h. Staff saves voucher (cash/bank payment out!)
    const payVch = await invoke('voucher:save', {
      kind: 'PAYMENT', voucher_date: today, party_id: custId, account_id: 1,
      amount: 25000, payment_type: 'Cash', narration: 'staff cash payout',
    })
    record('STAFF-ALLOW-9', 'Staff calls voucher:save (creates ₹25,000 cash payment voucher)',
      payVch.ok ? 'ALLOWED' : 'DENIED', payVch)

    // 3i. Staff calls stockTransfer:save and branch:save
    const brRes = await invoke('branch:save', { name: 'Popup Branch' })
    const trRes = await invoke('stockTransfer:save', {
      from_branch: 'Shop', to_branch: 'Popup Branch', tags: [tag2.tag], transfer_date: today,
    })
    record('STAFF-ALLOW-10', 'Staff calls branch:save + stockTransfer:save (moves tag to new branch)',
      trRes.ok ? 'ALLOWED' : 'DENIED', { brRes, trRes })

    // 3j. Staff calls gdrive:maybeAutoBackup (missing from CHANNEL_PERMISSION!)
    const gdriveAuto = await invoke('gdrive:maybeAutoBackup', {})
    record('STAFF-ALLOW-11', 'Staff calls gdrive:maybeAutoBackup (omitted from CHANNEL_PERMISSION)',
      gdriveAuto.ok ? 'ALLOWED' : 'DENIED', gdriveAuto)

    // 3k. Staff creates & approves/cancels approvals, or creates stockCount, or sweeps reservations
    const req1 = await invoke('approvals:request', {
      action: 'DISCOUNT_OVERRIDE', entity: 'sale', entity_id: sale1.id,
      payload: { bill_discount: 50000 }, requester: 'admin', actor: 'admin',
    })
    // Check if staff1 could spoof requester/actor
    record('SPOOF-1', 'stampIdentity overrides actor & requester on approvals:request',
      req1.ok && req1.data.requester === 'staff1' ? 'OVERRIDDEN' : 'SPOOFED',
      { sentRequester: 'admin', storedRequester: req1.data?.requester })

    // Now test approvals:cancel by staff1 on an owner's request
    await invoke('auth:logout')
    await invoke('auth:login', { username: 'admin', password: 'admin' })
    const reqAdmin = (await invoke('approvals:request', {
      action: 'VOID_SALE', entity: 'sale', entity_id: sale1.id, payload: { reason: 'owner' },
    })).data
    await invoke('auth:logout')
    await invoke('auth:login', { username: 'staff1', password: '1234' })
    const cancelByStaff = await invoke('approvals:cancel', { id: reqAdmin.id })
    record('STAFF-ALLOW-12', 'Staff calls approvals:cancel on owner approval request',
      cancelByStaff.ok ? 'ALLOWED' : 'DENIED', cancelByStaff)

    // ── 4. Identity spoofing checks (secondary identity fields) ────────
    // 4a. parked:park has `owner` column in parked_bill: owner || actor || ''
    const parked = (await invoke('parked:park', {
      owner: 'admin',
      draft: { head: { party_name: 'Walk-in' }, items: [] },
    })).data
    record('SPOOF-2', 'parked:park accepts spoofed owner field in payload (owner: "admin" while signed in as staff1)',
      parked?.owner === 'admin' ? 'SPOOFED' : 'OVERRIDDEN', { storedOwner: parked?.owner, sessionUser: 'staff1' })

    // 4b. sale:save accepts spoofed head.salesman
    const saleSpoof = await invoke('sale:save', {
      head: {
        prefix: 'COM', bill_date: today, party_id: custId, party_name: 'Test Customer',
        state: 'Maharashtra', is_credit: 0, payment_mode: 'Cash', gst_pct: 3,
        salesman: 'admin', amount_received: 0,
      },
      items: [],
    })
    const saleSpoofRow = saleSpoof.ok ? (await invoke('sale:read', { id: saleSpoof.data.id })).data : null
    record('SPOOF-3', 'sale:save accepts arbitrary head.salesman ("admin" when signed in as staff1)',
      saleSpoofRow?.salesman === 'admin' ? 'SPOOFED' : 'OVERRIDDEN', { storedSalesman: saleSpoofRow?.salesman })

    // 4c. memos:issue accepts arbitrary custodian
    const memoRes = await invoke('auth:logout')
    await invoke('auth:login', { username: 'mgr1', password: '1234' })
    const memo = await invoke('memos:issue', {
      direction: 'IN', counterparty: 'Supplier X', custodian: 'admin',
    })
    record('SPOOF-4', 'memos:issue accepts arbitrary custodian field while signed in as mgr1',
      memo.ok && memo.data?.custodian === 'admin' ? 'SPOOFED' : 'OVERRIDDEN', { storedCustodian: memo.data?.custodian })

    // 4d. doclock same-day enforcement on earlier-day sale edited by staff1
    await invoke('auth:logout')
    await invoke('auth:login', { username: 'admin', password: 'admin' })
    const oldDate = '2026-01-15'
    const oldSale = (await invoke('sale:save', {
      head: {
        prefix: 'COM', bill_date: oldDate, party_id: custId, party_name: 'Test Customer',
        state: 'Maharashtra', is_credit: 0, payment_mode: 'Cash', gst_pct: 3,
        amount_received: 1000,
      },
      items: [],
    })).data
    await invoke('auth:logout')
    await invoke('auth:login', { username: 'staff1', password: '1234' })
    const editOld = await invoke('sale:save', {
      head: { ...(await invoke('sale:read', { id: oldSale.id })).data, bill_discount: 100 },
      items: [],
    })
    record('DOCLOCK-1', 'doclock blocks staff1 from editing an earlier-day sale (2026-01-15)',
      editOld.ok ? 'ALLOWED' : 'DENIED', editOld)

    // ── 5. Mobile LAN server runtime checks ────────────────────────────
    await invoke('auth:logout')
    await invoke('auth:login', { username: 'admin', password: 'admin' })
    const mobPort = 18991
    await invoke('mobile:setPort', { port: mobPort })
    const mobStart = await invoke('mobile:setEnabled', { enabled: true })
    // Login as low-privilege staff1 on mobile server
    const mobStaffLogin = await httpReq(mobPort, 'POST', '/api/login', {
      body: { username: 'staff1', password: '1234' },
    })
    const mobDaybook = await httpReq(mobPort, 'GET', `/api/daybook?from=${today}`, { cookie: mobStaffLogin.cookie })
    const mobOut = await httpReq(mobPort, 'GET', '/api/outstanding', { cookie: mobStaffLogin.cookie })
    // Change staff1 password on desktop — does existing mobile cookie remain valid?
    await invoke('auth:resetPassword', { id: staffUser.id, newPassword: 'newpassword123' })
    const mobAfterPwReset = await httpReq(mobPort, 'GET', '/api/dashboard', { cookie: mobStaffLogin.cookie })
    // Check CORS header on preflight/GET
    record('MOBILE-1', 'Mobile LAN server allows staff1 to read owner daybook & outstanding over HTTP',
      mobDaybook.status === 200 && mobOut.status === 200 ? 'ALLOWED' : 'DENIED',
      { bindNote: mobStart.data?.primaryUrl, daybookStatus: mobDaybook.status, outstandingStatus: mobOut.status, corsHeader: mobDaybook.headers['access-control-allow-origin'] || null })
    record('MOBILE-2', 'Mobile token survives password reset until 12h expiry',
      mobAfterPwReset.status === 200 ? 'STILL_VALID' : 'REVOKED', { statusAfterReset: mobAfterPwReset.status })
    await invoke('mobile:setEnabled', { enabled: false })
    await mob.stop()

    // ── 6. Backup & audit_event tamperability ──────────────────────────
    const dbFile = path.join(tmpUserData, 'data', 'parivar.db')
    const headerStr = fs.readFileSync(dbFile).subarray(0, 16).toString('utf8')
    record('CRYPTO-1', 'Live DB & backups are unencrypted SQLite ("SQLite format 3")',
      headerStr.startsWith('SQLite format 3') ? 'PLAINTEXT_SQLITE' : 'ENCRYPTED', { header: headerStr.replace(/\0/g, '\\0') })

    // Check if audit_event can be deleted/modified by DB writer (no triggers preventing DELETE/UPDATE)
    const triggers = db.get().prepare(`SELECT name, tbl_name FROM sqlite_master WHERE type='trigger'`).all()
    record('AUDIT-1', 'SQLite triggers protecting audit_event from DELETE/UPDATE',
      triggers.length === 0 ? 'NONE' : 'PRESENT', { triggers })

  } catch (err) {
    console.error('HARNESS_ERROR', err)
    results.fatal = err.stack || err.message
  }

  const outPath = path.join(__dirname, 'SEC-runtime-output.json')
  fs.writeFileSync(outPath, JSON.stringify(results, null, 2), 'utf8')
  console.log('\nWrote evidence to:', outPath)
  process.exit(0)
})
