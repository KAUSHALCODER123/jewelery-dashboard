const { app, ipcMain } = require('electron')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'pa-rate-profile-')))
app.whenReady().then(async () => {
  const dbm = require('../electron/db.cjs'); dbm.open(fs.mkdtempSync(path.join(os.tmpdir(), 'pa-rate-db-')))
  const { bootstrap, session, auth } = require('../electron/auth.cjs'); bootstrap()
  const ready = app.whenReady; app.whenReady = () => new Promise(() => {})
  const handlers = new Map(), handle = ipcMain.handle; ipcMain.handle = (c, f) => handlers.set(c, f)
  require('../electron/main.cjs').registerIpc(); ipcMain.handle = handle; app.whenReady = ready
  let pass = 0, fail = 0
  const check = (s, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${s}`); ok ? pass++ : fail++ }
  const invoke = async (c, p = {}) => { try { return await handlers.get(c)({}, p) } catch (e) { return { ok:false, error:e.message } } }
  await invoke('auth:login', { username:'admin', password:'admin' }); await invoke('auth:changePassword', { currentPassword:'admin', newPassword:'admin123' })
  const db = dbm.get(), group = db.prepare('SELECT id FROM item_group LIMIT 1').get().id
  session.set({ username:'staff', role:'staff' })
  check('staff denied', !(await invoke('metalRate:save', { rates:[{ item_group_id:group, rate_per_gm:100 }] })).ok)
  session.set({ username:'admin', role:'owner' })
  const save = r => invoke('metalRate:save', { rates:[{ item_group_id:group, rate_per_gm:r }] })
  check('owner save', (await save(100)).ok)
  check('upsert', (await save(200)).ok && db.prepare('SELECT count(*) n FROM metal_rate WHERE item_group_id=?').get(group).n === 1)
  const current = await invoke('metalRate:today')
  check('today', current.ok && current.data.rates.some(r => r.item_group_id === group && r.rate_per_gm === 200))
  const history = await invoke('metalRate:history', { item_group_id:group })
  check('history', history.ok && history.data.some(r => r.rate_per_gm === 200))
  for (const value of [0, -1, 1000001, 'abc']) check(`invalid ${value}`, !(await save(value)).ok)
  db.exec("CREATE TRIGGER fail_rate_audit BEFORE INSERT ON audit_event BEGIN SELECT RAISE(ABORT, 'audit failed'); END")
  check('audit failure rolls back', !(await save(300)).ok && db.prepare('SELECT rate_per_gm FROM metal_rate WHERE item_group_id=?').get(group).rate_per_gm === 200)
  db.exec('DROP TRIGGER fail_rate_audit')
  check('audit', !!db.prepare("SELECT id FROM audit_event WHERE entity='metal_rate' AND actor='admin'").get())
  process.env.TZ = 'Asia/Kolkata'
  check('local 00:30 IST', require('../electron/calc.cjs').localISODate(new Date('2025-01-01T19:00:00Z')) === '2025-01-02')
  console.log(`${pass} passed, ${fail} failed`); app.exit(fail ? 1 : 0)
}).catch(e => { console.error(e); app.exit(1) })
