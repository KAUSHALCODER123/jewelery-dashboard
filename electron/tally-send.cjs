'use strict'

// Sends vouchers straight into a running TallyPrime over its XML port.
const http = require('node:http')
const { envelope } = require('./tax-export.cjs')

const COMPANY_REQUEST = '<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>Parivar Open Companies</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT></STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME="Parivar Open Companies" ISMODIFY="No"><TYPE>Company</TYPE><FETCH>NAME</FETCH></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>'

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const decode = text => text.replace(/&(?:#(\d+)|#x([\da-f]+)|(amp|lt|gt|quot|apos));/gi, (_all, dec, hex, name) =>
  name ? ENTITIES[name.toLowerCase()] : String.fromCodePoint(parseInt(dec ?? hex, dec ? 10 : 16))).trim()

class TallyUnreachable extends Error {}

// One connection per request: Tally drops idle sockets, and a dropped reused
// socket would look like a failed voucher.
function post({ host, port }, xml, timeout = 60000) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(xml, 'utf8')
    const unreachable = () => reject(new TallyUnreachable(
      `Tally did not answer at ${host}:${port}. Open Tally with your company, and in F1 > Settings > Connectivity set it to act as "Both" on port ${port}.`))
    const request = http.request({ host, port, method: 'POST', path: '/', agent: false, timeout,
      headers: { 'Content-Type': 'text/xml; charset=utf-8', 'Content-Length': body.length } }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('error', unreachable)
      response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    })
    request.on('timeout', () => request.destroy(new Error('timeout')))
    request.on('error', unreachable)
    request.end(body)
  })
}

async function openCompanies(connection) {
  const reply = await post(connection, COMPANY_REQUEST, 15000)
  return [...new Set([...reply.matchAll(/<COMPANY\b[^>]*\bNAME="([^"]*)"/gi)].map(m => decode(m[1])).filter(Boolean))]
}

function readReply(reply) {
  const count = name => Number(new RegExp(`<${name}>\\s*(\\d+)\\s*</${name}>`, 'i').exec(reply)?.[1] ?? 0)
  return {
    saved: count('CREATED') + count('ALTERED'),
    rejected: count('ERRORS') + count('EXCEPTIONS'),
    messages: [...reply.matchAll(/<LINEERROR>([\s\S]*?)<\/LINEERROR>/gi)].map(m => decode(m[1])),
  }
}

/**
 * Send an export built by buildTallyExport. Vouchers go one at a time so a
 * refusal names its own bill and never holds back the others. Each carries a
 * stable REMOTEID, so sending the same dates again updates instead of doubling.
 */
async function sendToTally(connection, { company, masterXml, messages }) {
  const companies = await openCompanies(connection)
  if (!companies.length) throw new Error('Tally is running but no company is open in it. Open your company and try again.')
  const target = companies.find(name => name.toLowerCase() === company.trim().toLowerCase())
  if (!target) throw new Error(`"${company}" is not open in Tally. Choose one of the open companies: ${companies.join(', ')}.`)

  const failed = []
  const result = { company: target, total: messages.length, sent: 0, failed, stopped: '' }
  try {
    if (masterXml) {
      const ledgers = readReply(await post(connection, envelope('All Masters', target, masterXml)))
      if (ledgers.rejected || ledgers.messages.length) {
        failed.push({ document: 'Ledgers', message: ledgers.messages.join(' ') || 'Tally refused some ledgers.' })
      }
    }
    for (const { type, number, date, xml } of messages) {
      const reply = readReply(await post(connection, envelope('Vouchers', target, xml)))
      if (reply.saved && !reply.rejected && !reply.messages.length) result.sent++
      else failed.push({ document: `${type} ${number} (${date})`, message: reply.messages.join(' ') || 'Tally did not accept this voucher.' })
    }
  } catch (error) {
    if (!(error instanceof TallyUnreachable)) throw error
    result.stopped = error.message
  }
  return result
}

module.exports = { openCompanies, sendToTally }
