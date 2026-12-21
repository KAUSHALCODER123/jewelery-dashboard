const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const run = promisify(execFile)
const mmToDots = (mm, dpi) => Math.round(mm * (Number(dpi) === 300 ? 11.8 : 8))
const ascii = (value) => String(value ?? '').replace(/[^\x20-\x7e]/g, '').trim()
const quoted = (value) => value.replace(/"/g, '\\["]')
const grams = (value) => (Number(value) || 0).toFixed(3)

function readNumber(value, fallback, min, max, whole = false) {
  const n = value == null || value === '' ? fallback : Number(value)
  if (!Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n))) {
    throw new Error('Check the tag size, offsets, gap, and density in Settings')
  }
  return Math.round(n * 100) / 100
}

function buildTspl(tags, settings, copies = 1, brand = '') {
  const dpi = settings.tspl_dpi || '203'
  const code = settings.tspl_code || '128'
  if (!['203', '300'].includes(String(dpi)) || !['128', 'QR'].includes(code)) {
    throw new Error('Choose a supported printer resolution and barcode type in Settings')
  }
  const width = readNumber(settings.tspl_width_mm, 100, 25, 110)
  const height = readNumber(settings.tspl_height_mm, 15, 12, 100)
  const gap = readNumber(settings.tspl_gap_mm, 2, 0, 20)
  const ox = readNumber(settings.tspl_offset_x_mm, 0, -10, 10)
  const oy = readNumber(settings.tspl_offset_y_mm, 0, -10, 10)
  const density = readNumber(settings.tspl_density, 8, 0, 15, true)
  if (!Number.isInteger(copies) || copies < 1 || copies > 100) {
    throw new Error('Enter between 1 and 100 copies per tag')
  }
  const dots = (mm) => mmToDots(mm, dpi)
  const x = Math.max(0, dots(1 + ox))
  const y = Math.max(0, dots(0.5 + oy))
  // Long, narrow stock has a printable flag before the tail. Rectangle stock
  // uses the full width. TSPL font 1 uses 8 × 12 dots per character.
  const printable = dots(width >= 90 && height <= 15 ? width / 2 : width) - x
  const chars = Math.floor(printable / 8)
  const bottom = dots(height) - 2
  const pitch = 14
  const commands = [
    `SIZE ${width} mm,${height} mm`, `GAP ${gap} mm,0 mm`, 'DIRECTION 1', `DENSITY ${density}`,
  ]
  for (const row of tags) {
    const tag = String(row.tag ?? '')
    if (!tag || ascii(tag) !== tag) throw new Error('This tag number contains characters the printer cannot scan')
    const first = [tag, ascii(row.item_name)].filter(Boolean).join(' ')
    const weight = `G:${grams(row.gross_wt)} N:${grams(row.net_wt)}${row.purity ? ` P:${row.purity}%` : ''}`
    const details = [row.huid && `HUID:${row.huid}`, row.size && `Size:${row.size}`].filter(Boolean).join(' ')
    const lines = [first, weight, ascii(details), ascii(brand)].filter(Boolean)
    const codeY = y + (code === 'QR' ? 8 : lines.length * pitch)
    const barHeight = Math.min(dots(6), bottom - codeY)
    // Code 128 can use at most eleven modules per character, plus start,
    // checksum and stop. Reserve ten modules of quiet zone on each side.
    const barWidth = 11 * tag.length + 55
    const narrow = barWidth * 2 <= printable ? 2 : 1
    const qrVersion = [17, 32, 53, 78, 106, 134, 154, 192, 230, 271].findIndex(capacity => tag.length <= capacity) + 1
    const qrDots = (17 + 4 * qrVersion + 8) * 3
    if (chars < tag.length || (code === 'QR'
      ? !qrVersion || codeY + qrDots - 12 > bottom || qrDots > printable
      : barHeight < 16 || narrow * barWidth > printable)) {
      throw new Error(`Tag ${tag} does not fit. Check tag size, offsets, or barcode type in Settings`)
    }
    commands.push('CLS')
    const text = (value, tx, ty, max = chars) =>
      commands.push(`TEXT ${tx},${ty},"1",0,1,1,"${quoted(ascii(value).slice(0, max))}"`)
    if (code === 'QR') {
      // Put the detail lines beside the QR so both fit on the short tag.
      const textX = x + qrDots + 6
      const remaining = Math.floor((printable - qrDots - 6) / 8)
      if (remaining < Math.max(tag.length, weight.length) || y + (lines.length - 1) * pitch + 12 > bottom) {
        throw new Error(`Tag ${tag} does not fit beside its QR. Check tag size or offsets in Settings`)
      }
      lines.forEach((value, i) => text(value, textX, y + i * pitch, remaining))
      commands.push(`QRCODE ${x + 12},${codeY},L,3,A,0,"${quoted(tag)}"`)
    } else {
      lines.forEach((value, i) => text(value, x, y + i * pitch))
      commands.push(`BARCODE ${x + 10 * narrow},${codeY},"128",${barHeight},0,0,${narrow},${narrow * 2},"${quoted(tag)}"`)
    }
    commands.push(`PRINT 1,${copies}`)
  }
  return commands.join('\r\n') + '\r\n'
}

async function sendToWindows(printer, bytes) {
  if (process.platform !== 'win32') throw new Error('Direct tag printing needs Windows')
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'parivar-raw-print-'))
  const script = path.join(temp, 'raw-print.ps1')
  const file = path.join(temp, 'tags.tspl')
  const printerFile = path.join(temp, 'printer.txt')
  try {
    // PowerShell needs a real path, including when Electron runs from an asar.
    await fs.copyFile(path.join(__dirname, 'raw-print.ps1'), script)
    await fs.writeFile(file, bytes)
    // Pass the name as UTF-8 data so punctuation and leading dashes in queue
    // names are preserved by PowerShell's command-line parameter binder.
    await fs.writeFile(printerFile, printer, 'utf8')
    await run('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', script, '-BytesPath', file, '-PrinterNamePath', printerFile,
    ], { windowsHide: true, timeout: 30000 })
  } catch (error) {
    console.error('[raw print]', error.message)
    throw new Error('Windows could not queue the tag job. Check the printer queue before trying again.')
  } finally {
    await Promise.allSettled([fs.unlink(script), fs.unlink(file), fs.unlink(printerFile)])
    await fs.rmdir(temp).catch(() => {})
  }
}

function createRawPrint({ api, getPrinters, send = sendToWindows }) {
  const printers = async () => (await getPrinters()).map(p => p.name)
  async function queue(tags, settings, copies) {
    const printer = settings.tspl_printer
    if (!printer || !(await printers()).includes(printer)) {
      throw new Error('Select an installed tag printer in Settings')
    }
    const job = buildTspl(tags, settings, copies, api.company.read()?.name)
    await send(printer, Buffer.from(job, 'ascii'))
  }

  return {
    printers,
    tags: async ({ tagIds, copies = 1 }) => {
      const settings = api.settings.all()
      if (settings.tag_print_mode !== 'tspl') throw new Error('Direct tag printing is off in Settings')
      if (!Array.isArray(tagIds) || !tagIds.length || tagIds.length > 2000 ||
          tagIds.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error('Select up to 2,000 saved tags to print')
      const ids = [...new Set(tagIds)]
      const rows = api.tagStock.list({ ids })
      if (rows.length !== ids.length) throw new Error('Some of the selected tags are no longer available')
      await queue(rows, settings, copies)
      return api.tagStock.markPrinted({ ids, copies })
    },
    testTag: (settings) => queue([{
      tag: 'TEST001', item_name: 'Test ring', gross_wt: 1.125, net_wt: 1.011,
      purity: 91.6, huid: 'ABC123', size: '12',
    }], settings, 1),
  }
}

module.exports = { createRawPrint, buildTspl, mmToDots }
