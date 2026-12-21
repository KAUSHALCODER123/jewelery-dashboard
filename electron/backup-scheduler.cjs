const fs = require('node:fs')
const path = require('node:path')
const { snapshot, inspect, exclusive } = require('./backup.cjs')
const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

function createBackupScheduler({ userData, db, gdrive, clock = () => new Date(), logger = console }) {
  const dir = path.join(userData, 'backups')
  const statusFile = path.join(dir, 'status.json')
  let state = {}
  try { state = JSON.parse(fs.readFileSync(statusFile, 'utf8')) } catch { /* first run */ }
  let running = null, timer
  const save = () => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(statusFile, JSON.stringify(state)) }
  const run = () => {
    if (running) return running
    running = (async () => {
      await exclusive(async () => {
      try {
        fs.mkdirSync(dir, { recursive: true })
        const file = path.join(dir, `auto-${localDay(clock())}.db`)
        let valid = false
        try { inspect(file); valid = true } catch { /* create a fresh snapshot */ }
        if (!valid) {
          await snapshot(db.get(), file)
          state.localAt = clock().toISOString(); state.localPath = file; save()
        } else if (!state.localAt || state.localPath !== file) {
          state.localAt = fs.statSync(file).mtime.toISOString(); state.localPath = file; save()
        }
        const names = fs.readdirSync(dir).filter(n => /^auto-\d{4}-\d{2}-\d{2}\.db$/.test(n) && path.join(dir, n) !== file)
          .sort ( (a, b) => fs.statSync(path.join(dir, b)).mtimeMs - fs.statSync(path.join(dir, a)).mtimeMs )
        for (const name of names.slice(13)) fs.unlinkSync(path.join(dir, name))
        state.localError = ''; save()
      } catch (error) {
        state.localError = error.message || 'Local backup failed.'
        try { save() } catch {}
        logger.error('Local backup failed:', state.localError)
      }
      })
      try {
        const drive = gdrive.status()
        if (drive.connected && drive.autoDaily) {
          const result = await gdrive.maybeAutoBackup()
          if (!result?.skipped) { state.driveError = ''; save() }
        }
      } catch (error) {
        state.driveError = error.message || 'Google Drive backup failed.'
        try { save() } catch { /* logging is still useful */ }
        logger.error('Google Drive backup failed:', state.driveError)
      }
    })().finally(() => { running = null })
    return running
  }
  return {
    run,
    status: () => ({ localAt: state.localAt || '', localPath: state.localPath && fs.existsSync(state.localPath) ? state.localPath : '', localError: state.localError || (state.localPath && !fs.existsSync(state.localPath) ? 'Local backup file is missing.' : ''), driveAt: gdrive.status().lastBackupAt || '', driveError: state.driveError || '' }),
    markManualBackup: (filePath, at = clock().toISOString()) => {
      state.localAt = at
      state.localPath = filePath
      state.localError = ''
      save()
    },
    start: () => { void run(); timer = setInterval(run, 6 * 60 * 60 * 1000) },
    stop: () => clearInterval(timer),
  }
}
module.exports = { createBackupScheduler, localDay }
