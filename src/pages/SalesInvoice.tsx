import { PhotoThumb } from '../lib/photo'
import { nextRate } from '../lib/ratePrefill'
import { RateStrip, type RateBoard } from '../lib/RateStrip'
import calc from '../../electron/calc.cjs'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../lib/icons'
import {
  Autocomplete, Check, Confirm, Field, Input, Modal, Segmented, Select,
  useAction, useAsync,
} from '../lib/ui'
import { allocateDirectTotal, num, saleTotals } from '../lib/calc'
import { drcr, money, todayISO, wt } from '../lib/format'
import { pdfInvoice, printInvoice, shareInvoice } from '../lib/printing'
import { ShareHint, useBillShare } from '../lib/share'
import { GridSettingsButton, Rate10Cell, useGridCols, type GridCol } from '../lib/grid'
import { Pagination } from '../lib/inventory'
import { ScaleButton, scaleWeightProps } from '../lib/scale'
import { Rows } from '../lib/rows'

const OVER_SETTLED = 'Settling more metal than is owed — check the Balance Weight rows.'

const blankItem = () => ({
  tag: '', tag_stock_id: null as number | null, item_id: null as number | null,
  // Set when the line is a loose weight-wise item (mani, fuli). Such a line is
  // priced in rupees per gram and settles no metal, so the totals treat it like
  // a stone rather than like gold.
  is_loose: 0,
  // An untagged line can say which purchase invoice it was sold out of, so
  // the weight comes off that invoice's labels tally. '' = Loose gold: the
  // oldest purchase with metal left (see oldestOpenPurchase in electron/db.cjs).
  purchase_id: '' as any,
  item_name: '', hsn: '', qty: '', gross_wt: '', purity: '', stone_wt: '',
  stone_rate: '', diamond_wt: '', diamond_rate: '',
  net_wt: '', rate_per_gm: '', mkg_per_gm: '', mkg_pct: '', hallmark_charges: '', huid: '',
  entered_amount: '',
})

const blankUrd = () => ({
  name: 'Old Gold', description: '', gross_wt: '', net_wt: '',
  purity: '', rate: '',
})

const blankHead = () => ({
  id: null as number | null,
  prefix: 'Service', bill_no: '', manual_no: '',
  bill_date: todayISO(), due_date: '',
  party_id: null as number | null, party_name: '', address: '', mobile: '', area: '',
  state: 'Maharashtra', salesman: '',
  is_credit: 0, payment_mode: 'Cash',
  gst_not_required: 0, weightwise: 0, direct_amount: 0, hide_item_amounts: 0,
  gst_pct: 3, bill_discount: 0, making_discount: 0, other_amount: 0,
  manual_urd_amount: 0, tcs_pct: 0, amount_received: 0, loyalty_redeem: 0,
  gss_id: '', gss_rate: '', gss_redeem: '', gss_return: '',
  making_disc_pct: '',
})

const PAY_MODES = ['Cash', 'UPI', 'Card', 'NEFT', 'Cheque', 'Bank']

/* The billing grid's columns, in their shipped order. A shop that never sells
   diamonds can hide those two and get a narrower bill; the tag and item columns
   stay, because without them a line identifies nothing. */
const ITEM_COLS: GridCol[] = [
  { key: 'tag', label: 'Tag', width: 100, fixed: true },
  { key: 'item_name', label: 'Item', width: 180, fixed: true },
  // Only meaningful on a hand-typed (untagged) metal line: which purchase it
  // was sold out of. A tagged piece already knows its purchase.
  { key: 'purchase_id', label: 'From Purchase', width: 150 },
  { key: 'qty', label: 'Qty', width: 54 },
  { key: 'gross_wt', label: 'Gross Wt', width: 98 },
  { key: 'purity', label: 'Purity', width: 66 },
  { key: 'stone_wt', label: 'Stone Wt', width: 70 },
  { key: 'stone_rate', label: 'Stone Rate', width: 74 },
  // Diamond is not typed on the bill. A tagged piece still carries its own
  // diamond weight and rate, still deducted from the net weight and charged on
  // top of the metal — the counter just does not key it in, so the columns are
  // gone rather than merely hidden.
  { key: 'net_wt', label: 'Net Wt', width: 78 },
  // Rates are quoted per ten grams at the counter, so that is what gets typed.
  // The figure is divided by ten before it reaches the line — everything stored,
  // printed and reported stays per gram.
  { key: 'rate_per_gm', label: 'Rate/10Gm', width: 92, lockLabel: true },
  // Making is quoted as a percentage of the metal value at the counter. A piece
  // tagged with a per-gram making figure still charges on it when no percentage
  // is entered — that figure is set on the tag, not on the bill.
  { key: 'mkg_pct', label: 'Mkg %', width: 66 },
  { key: 'mkg_amount', label: 'Mkg Amt', width: 86 },
  { key: 'total_amount', label: 'Amount', width: 96 },
  { key: 'item_total', label: 'Line Total', width: 96 },
]

export default function SalesInvoice({ go, saleId, partyId, tags, openParked }: {
  go: (n: string, p?: any) => void; saleId?: number; partyId?: number; tags?: string[]; openParked?: boolean
}) {
  const run = useAction()
  const { share: shareShare, busy: sharing, ask: shareAsk, setAsk: setShareAsk } = useBillShare()
  const grid = useGridCols('sale.items', ITEM_COLS)
  const cols = grid.cols
  const [head, setHead] = useState<any>(blankHead())
  const [rateBoard, setRateBoard] = useState<RateBoard | null>(null)
  const [rateItems, setRateItems] = useState<any[]>([])
  useEffect(() => { window.api.item.list().then(setRateItems).catch(() => {}) }, [])

  const [items, setItems] = useState<any[]>([blankItem()])
  const [urds, setUrds] = useState<any[]>([])
  // Weightwise settlement, keyed by metal. Only what the user typed lives here;
  // the weights are always derived from the lines.
  const [metals, setMetals] = useState<any[]>([])
  // Empty = the bill was settled a single way, on head.payment_mode.
  const [payments, setPayments] = useState<any[]>([])
  const [busy, setBusy] = useState(false)
  const saveBusy = useRef(false)
  const draftKey = useRef(crypto.randomUUID())
  const committed = useRef<{ id: number; bill_no?: string; snapshot: string } | null>(null)
  const [companyState, setCompanyState] = useState('')
  useEffect(() => { window.api.company.read().then((c: any) => setCompanyState(c?.state || '')) }, [])
  const [confirmDel, setConfirmDel] = useState(false)
  const [custQuery, setCustQuery] = useState('')
  const [custBalance, setCustBalance] = useState<number | null>(null)
  const [loyalty, setLoyalty] = useState<{ balance: number; enabled: boolean } | null>(null)
  const [redeemValue, setRedeemValue] = useState(1)
  // The customer's open saving schemes, and the balance on the one being spent.
  const [schemes, setSchemes] = useState<any[]>([])
  const [gssBal, setGssBal] = useState<any>(null)
  // The bank's card-swipe rates, if an account is marked as the card account.
  const [cardAcc, setCardAcc] = useState<any>(null)
  const [showUrd, setShowUrd] = useState(false)
  const [newCust, setNewCust] = useState<any>(null)
  // T06 — parked bills. `parked` is the draft this screen was resumed from;
  // saving bills it through parked.finalize so it can only become one sale.
  const [parked, setParked] = useState<{ id: number; revision: number } | null>(null)
  const [parkedOpen, setParkedOpen] = useState(!!openParked)
  const [parkedCount, setParkedCount] = useState(0)
  const [resumeAsk, setResumeAsk] = useState<any>(null)
  // Reverse calculation: the figure the customer named, and what the fit did.
  const [targetAmount, setTargetAmount] = useState('')
  const [fitNote, setFitNote] = useState('')
  // One negotiated amount for a basket of pieces. Applying it fills the
  // per-line direct amounts so returns and reports remain itemized.
  const [itemsTotal, setItemsTotal] = useState('')
  const [itemsTotalNote, setItemsTotalNote] = useState('')

  const series = useAsync(() => window.api.series.list({ docType: 'SALE' }), [])
  // Purchases with metal still unlabelled — what an untagged line can be sold
  // out of. Reloaded after a save, since the bill just took some of it.
  const openPurchases = useAsync(() => window.api.purchase.openForTagging(), [])

  // Load an existing bill, or reserve the next number for a fresh one.
  useEffect(() => {
    let alive = true
    if (saleId) {
      window.api.sale.read({ id: saleId }).then((s: any) => {
        if (!alive || !s) return
        // Re-open with the points this bill already spent, so editing it does not
        // silently drop the redemption.
        setHead({
          ...blankHead(), ...s, loyalty_redeem: s.loyalty_redeemed || 0,
          // Re-open with what this bill already took from the scheme, so editing
          // it does not silently drop the redemption either.
          gss_redeem: s.gss_amount || '',
          // The saved making_discount already includes the percentage (and any
          // scheme waiver). Putting it back in the rupee box added the
          // percentage again on every re-save, so each edit cut the bill further.
          // Bills from before the typed figure was kept: take the percentage out.
          making_discount: s.making_disc_rs != null
            ? s.making_disc_rs
            : Math.max(0, Math.round((num(s.making_discount)
              - num(s.making_amount) * num(s.making_disc_pct) / 100) * 100) / 100),
        })
        setItems(s.items?.length ? s.items : [blankItem()])
        setUrds(s.urds || [])
        setMetals(s.metals || [])
        setPayments(s.payments || [])
        setShowUrd((s.urds || []).length > 0)
        setCustQuery(s.party_name || '')
        if (s.party_id) {
          window.api.party.balance({ id: s.party_id }).then((b) => alive && setCustBalance(b.balance))
          window.api.party.loyaltyBalance({ id: s.party_id }).then((l) => alive && setLoyalty(l))
          window.api.gss.accounts({ party_id: s.party_id, closed: 0 })
            .then((a) => alive && setSchemes(a))
        }
      })
    } else {
      window.api.series.peek({ docType: 'SALE', prefix: head.prefix }).then((n) => {
        if (alive) setHead((h: any) => ({ ...h, bill_no: n }))
      })
    }
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saleId, head.prefix])

  // One point is worth `redeemValue` rupees; the shop sets that in Settings.
  useEffect(() => {
    window.api.settings.all().then((s: any) =>
      setRedeemValue(Number(s?.loyalty_redeem_value) || 1))
    window.api.account.list().then((as: any[]) =>
      setCardAcc(as.find((a) => a.is_card_swap) || null))
  }, [])

  // Points the customer is spending, capped at their balance; the rupee value of
  // those points is fed to the totals as a discount (the backend re-checks it).
  const redeemPts = Math.max(0, Math.min(num(head.loyalty_redeem), loyalty?.balance ?? 0))
  const loyaltyDiscount = redeemPts * redeemValue

  // What the chosen scheme is worth, valued at the rate typed on the bill.
  useEffect(() => {
    let alive = true
    if (!head.gss_id) { setGssBal(null); return }
    window.api.gss
      .balance({
        id: Number(head.gss_id), as_of: head.bill_date,
        rate: num(head.gss_rate), exclude_sale_id: head.id ?? null,
      })
      .then((b) => alive && setGssBal(b))
    return () => { alive = false }
  }, [head.gss_id, head.gss_rate, head.bill_date, head.id])

  // Staff change a bill only on its own day, and nobody changes a day locked in
  // Daily Closing. The main process enforces both; this only says so up front.
  const [lockReason, setLockReason] = useState('')
  useEffect(() => {
    let alive = true
    if (!head.id) { setLockReason(''); return }
    window.api.locks.check({ kind: 'sale', id: head.id })
      .then((r) => alive && setLockReason(r.editable ? '' : r.reason))
      .catch(() => alive && setLockReason(''))
    return () => { alive = false }
  }, [head.id])

  // ── how the money was tendered ──
  // Declared above the totals because the card leg of a split decides the swipe
  // fee, which is part of what the bill comes to.
  const splitOn = payments.length > 0
  const splitTotal = payments.reduce((s, p) => s + num(p.amount), 0)
  // Rounded before comparing: two legs of 1/3 each can never foot to the paisa.
  const splitDiff = Math.round((splitTotal - num(head.amount_received)) * 100) / 100
  const cardSwiped = payments
    .filter((p) => p.mode === 'Card')
    .reduce((s, p) => s + Math.max(0, num(p.amount)), 0)
  const setPayRow = (i: number, patch: any) =>
    setPayments((rows) => rows.map((r, ix) => (ix === i ? { ...r, ...patch } : r)))

  // Mirrors the engine: an 'On Making' waiver is a discount and goes in before
  // tax, while the scheme's balance settles the bill after it. Both are re-derived
  // on save — this is only so the summary agrees with what will be stored.
  const computeWith = useCallback((rows: any[]) => {
    const base = { ...head, loyalty_discount: loyaltyDiscount, gss_amount: 0 }
    if (gssBal?.making_disc_pct > 0) {
      const mk = saleTotals({ ...base, making_discount: 0 }, rows, urds, metals).totals.making_amount
      base.making_discount = Math.min(mk, num(head.making_discount) + mk * gssBal.making_disc_pct / 100)
    }
    const t0 = saleTotals(base, rows, urds, metals).totals
    let gss_amount = 0
    if (head.gss_id && gssBal) {
      const payable = Math.max(0, t0.total_amount - t0.urd_amount - t0.amount_received)
      const asked = head.gss_redeem === '' || head.gss_redeem == null
        ? gssBal.redeem_value : num(head.gss_redeem)
      gss_amount = Math.max(0, Math.min(asked, gssBal.redeem_value, payable))
    }
    // Mirrors the engine's card-fee rule: the bank charges on what actually goes
    // through the terminal, and the customer's share is added to the bill.
    // On a split bill only the card leg is swiped, so only that leg is charged.
    let card_charge_customer = 0
    if (cardSwiped > 0 && cardAcc) {
      card_charge_customer = cardSwiped * num(cardAcc.card_pct_customer) / 100
    } else if (!splitOn && head.payment_mode === 'Card' && cardAcc) {
      const swiped = num(head.amount_received) > 0
        ? num(head.amount_received)
        : Math.max(0, t0.total_amount - t0.urd_amount - gss_amount)
      card_charge_customer = swiped * num(cardAcc.card_pct_customer) / 100
    }
    return saleTotals({ ...base, gss_amount, card_charge_customer }, rows, urds, metals)
  }, [head, urds, metals, loyaltyDiscount, gssBal, cardAcc, splitOn, cardSwiped])

  const computed = useMemo(() => computeWith(items), [computeWith, items])
  const t = computed.totals
  // Shown so the customer's share of the swipe fee is visible before saving; the
  // engine re-derives both shares from the account when the bill is written.
  const cardPct = (splitOn ? cardSwiped > 0 : head.payment_mode === 'Card')
    ? num(cardAcc?.card_pct_customer) : 0
  const cardFee = t.card_charge_customer
  // Same half-and-half the printed invoice uses.
  const halfPct = (num(t.gst_pct) / 2).toFixed(2).replace(/\.?0+$/, '')
  const intra = calc.isIntraState(head.state, companyState)
  const gst = calc.gstSplit(t.gst_amount, intra)
  const gssReturn = Math.max(0, Math.min(
    num(head.gss_return), (gssBal?.redeem_value ?? 0) - t.gss_amount))

  // Settling more metal than is owed would post a negative debt to the gold
  // khata, which is meaningless — block the save rather than write it.
  const overSettled = !!head.weightwise && computed.metals.some((m: any) => m.pending_wt < 0)

  const metalRow = (metal: string) => metals.find((m) => m.metal === metal) || {}
  const setMetalRow = (metal: string, patch: any) =>
    setMetals((rows) =>
      rows.some((r) => r.metal === metal)
        ? rows.map((r) => (r.metal === metal ? { ...r, ...patch } : r))
        : [...rows, { metal, ...patch }]
    )

  const setItem = (i: number, patch: any) => {
    setItems((rows) => {
      const next = rows.map((r, ix) => {
        if (ix !== i) return r
        const merged = { ...r, ...patch }
        if (Object.prototype.hasOwnProperty.call(patch, 'rate_per_gm')) { merged._todayRate = false; merged._rateTouched = true }
        else if (patch.item_id !== undefined || patch.purity !== undefined || patch.tag_stock_id !== undefined) {
          const item = rateItems.find(x => x.id === merged.item_id)
          const group = rateBoard?.rates.find(x => x.item_group_id === item?.item_group_id)
          const result = nextRate({ current: r.rate_per_gm, isManual: !!r._rateTouched || (!!r.rate_per_gm && r._todayRate === undefined), purity: merged.purity, metal: group?.metal || item?.type_name, board: rateBoard?.rates || [], groupId: item?.item_group_id })
          merged.rate_per_gm = result.rate
          merged._todayRate = !!result.rate && !result.isManual
          merged._carryRate = false
          if (result.isManual) merged._rateTouched = true
          if (!result.isManual && !result.rate && !r._todayRate && patch.tag_stock_id) {
            const same = rows.slice(0, i).reverse().find(x => num(x.rate_per_gm) > 0 && num(x.purity) === num(merged.purity))
            if (same) { merged.rate_per_gm = same.rate_per_gm; merged._carryRate = true }
          }
        }
        return merged
      })
      const last = next[next.length - 1]
      if (last && (last.item_name || num(last.gross_wt) > 0)) next.push(blankItem())
      return next
    })
  }

  useEffect(() => {
    if (!rateBoard) return
    setItems(rows => rows.map(r => {
      const item = rateItems.find(x => x.id === r.item_id)
      const group = rateBoard.rates.find(x => x.item_group_id === item?.item_group_id)
      const result = nextRate({ current: r.rate_per_gm, isManual: !!r._rateTouched || (!!r.rate_per_gm && r._todayRate === undefined), purity: r.purity, metal: group?.metal || item?.type_name, board: rateBoard.rates, groupId: item?.item_group_id })
      return { ...r, rate_per_gm: !result.rate && r._carryRate ? r.rate_per_gm : result.rate, _carryRate: !result.rate && r._carryRate, _rateTouched: result.isManual, _todayRate: !!result.rate && !result.isManual }
    }))
    setUrds(rows => rows.map(r => {
      const result = nextRate({ current: r.rate, isManual: !!r._rateTouched || (!!r.rate && r._todayRate === undefined), purity: r.purity, metal: 'Gold', board: rateBoard.rates })
      return { ...r, rate: result.rate, _rateTouched: result.isManual, _todayRate: !!result.rate && !result.isManual }
    }))
  }, [rateBoard, rateItems])

  const applyItemsTotal = () => run(async () => {
    const target = num(itemsTotal)
    if (!(target > 0)) throw new Error('Enter the total amount for all items')
    const indexes = items
      .map((r, i) => ({ r, i }))
      .filter(({ r }) => r.item_name)
    if (!indexes.length) throw new Error('Add at least one item before applying the total')
    const allocated = allocateDirectTotal(indexes.map(({ r }) => r), target)
    setItems((rows) => rows.map((r, i) => {
      const at = indexes.findIndex((x) => x.i === i)
      return at >= 0 ? { ...r, entered_amount: allocated[at].entered_amount } : r
    }))
    setHead((h: any) => ({ ...h, direct_amount: 1, weightwise: 0 }))
    setItemsTotalNote(
      `₹${money(target)} split across ${allocated.length} item${allocated.length === 1 ? '' : 's'}; ` +
      'you can still adjust any line amount.'
    )
  }, 'Items total applied')

  const setUrdRow = (i: number, patch: any) => {
    setUrds((rows) => {
      const next = rows.map((r, ix) => {
        if (ix !== i) return r
        const merged = { ...r, ...patch }
        if (Object.prototype.hasOwnProperty.call(patch, 'rate')) { merged._todayRate = false; merged._rateTouched = true }
        else if (patch.purity !== undefined) {
          const result = nextRate({ current: r.rate, isManual: !!r._rateTouched || (!!r.rate && r._todayRate === undefined), purity: merged.purity, metal: 'Gold', board: rateBoard?.rates || [] })
          merged.rate = result.rate
          merged._todayRate = !!result.rate && !result.isManual
        }
        return merged
      })
      const last = next[next.length - 1]
      if (last && (num(last.gross_wt) > 0)) next.push(blankUrd())
      return next
    })
  }

  /** Fill a line from a scanned/selected stock tag. */
  const applyTag = (i: number, ts: any) => {
    setItem(i, {
      tag: ts.tag, tag_stock_id: ts.id, item_id: ts.item_id, purchase_id: '',
      item_name: ts.item_name, hsn: ts.hsn || '',
      gross_wt: ts.gross_wt, stone_wt: ts.stone_wt, net_wt: ts.net_wt,
      stone_rate: ts.stone_rate || '', diamond_wt: ts.diamond_wt || '',
      diamond_rate: ts.diamond_rate || '',
      purity: ts.purity, mkg_per_gm: ts.mkg_per_gm,
      hallmark_charges: ts.hallmark_charges, huid: ts.huid, qty: ts.qty || 0,
    })
    // The piece's own making rate is the truth — it was set when the piece was
    // tagged and priced. Only fall back to the Making Master when the tag has
    // none, which is the case for goods tagged before the master existed.
    if (!num(ts.mkg_per_gm) && ts.item_id) {
      window.api.rateMaster.resolve({ itemId: ts.item_id }).then((m: any) => {
        if (num(m?.making_per_gram) > 0) setItem(i, { mkg_per_gm: m.making_per_gram })
      })
    }
  }

  // Opened from Sellers' Goods: the bill starts with the pieces that seller sold.
  // The lines go through the current render's applyTag, so they get today's rate
  // whether the rate board loaded before the pieces or after them.
  const fillTag = useRef(applyTag)
  fillTag.current = applyTag
  useEffect(() => {
    if (!tags?.length || saleId) return
    let alive = true
    run(() => Promise.all(tags.map((tag) => window.api.tagStock.findByTag({ tag })))).then((found) => {
      if (alive) found?.filter(Boolean).forEach((ts: any, i: number) => fillTag.current(i, ts))
    })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tags, saleId])

  /**
   * Fill a line from a loose weight-wise item. There is no piece to scan — the
   * shopkeeper types how many grams of the lot the customer is taking, so only
   * the identity and the rate come from the master and the weight stays blank.
   */
  const applyLoose = (i: number, it: any) => {
    setItem(i, {
      tag: '', tag_stock_id: null, item_id: it.id, is_loose: 1, purchase_id: '',
      item_name: it.name, hsn: it.hsn || '',
      gross_wt: '', stone_wt: '', diamond_wt: '', net_wt: '',
      // Weight-only lots such as beads carry no purity. Counted lots such as
      // coins retain their group's purity and are part of metal settlement.
      purity: it.stock_mode === 'LOOSE_WT' ? 0 : (it.group_purity || 0),
      mkg_per_gm: '', mkg_pct: '', hallmark_charges: '', huid: '', qty: '',
    })
  }

  const pickCustomer = async (p: any) => {
    setHead((h: any) => ({
      ...h, party_id: p.id, party_name: p.name,
      address: p.address || '', mobile: p.mobile || p.whatsapp || '',
      area: p.area || '', state: p.state || h.state,
    }))
    setCustQuery(p.name)
    const b = await window.api.party.balance({ id: p.id })
    setCustBalance(b.balance)
    const l = await window.api.party.loyaltyBalance({ id: p.id })
    setLoyalty(l)
    const s = await window.api.gss.accounts({ party_id: p.id, closed: 0 })
    setSchemes(s)
    // A scheme belongs to one customer, so changing customer clears the choice.
    setHead((h: any) => ({ ...h, loyalty_redeem: 0, gss_id: '', gss_redeem: '', gss_return: '' }))
  }

  // Opened from a customer's row: the bill starts with that customer picked.
  useEffect(() => {
    if (!partyId || saleId) return
    window.api.party.read({ id: partyId }).then((p: any) => { if (p) pickCustomer(p) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [partyId, saleId])

  /**
   * Reverse calculation — the counter quotes a round figure and works backwards.
   *
   * "Make it ₹1,50,000" with the rate already on the line leaves exactly one
   * thing free: the making. So solve for the making percentage that lands the
   * bill total on the asked figure, and write it onto every priced line.
   *
   * The total is linear in that percentage, so two probes fix the line and a
   * third absorbs the paisa rounding along the way. Any per-line making already
   * keyed in rupees is cleared — it takes precedence over the percentage in the
   * engine, and leaving it would make the fitted figure a lie.
   */
  const fitMakingToTarget = () => run(async () => {
    setFitNote('')
    const target = num(targetAmount)
    if (!(target > 0)) throw new Error('Enter the amount the bill must come to')
    const priced = items.filter((r) => r.item_name && (num(r.gross_wt) > 0 || num(r.qty) > 0))
    if (!priced.length) throw new Error('Add at least one item before fitting the making')

    const trial = (pct: number) =>
      items.map((r) => ({ ...r, mkg_pct: pct, mkg_amount: '' }))
    const totalAt = (pct: number) => computeWith(trial(pct)).totals.total_amount

    const at0 = totalAt(0)
    if (at0 > target + 0.005) {
      throw new Error(
        `Metal, stones and tax alone come to ₹${money(at0)}. ` +
        `₹${money(target)} cannot be reached by making charges — lower the rate or give a discount.`
      )
    }
    const at100 = totalAt(100)
    if (at100 <= at0 + 0.005) {
      throw new Error('These lines carry no metal value, so a making percentage changes nothing')
    }
    let pct = (target - at0) / (at100 - at0) * 100
    // Two secant steps: enough for the rounding the engine does per line.
    for (let i = 0; i < 2; i++) {
      const here = totalAt(pct)
      if (Math.abs(here - target) < 0.005) break
      const nudge = pct + 1
      const slope = totalAt(nudge) - here
      if (Math.abs(slope) < 1e-9) break
      pct += (target - here) / slope
    }
    // Six decimals, not three: the engine rounds each line's making to the
    // paisa, and on a lakh-rupee bill a thousandth of a percent is worth more
    // than that — round the percentage prettily and the total misses the figure
    // the customer was quoted. The tidy number goes in the note instead.
    pct = Math.max(0, Math.round(pct * 1e6) / 1e6)
    const landed = totalAt(pct)
    setItems(trial(pct))
    setFitNote(
      `Making set to ${(Math.round(pct * 100) / 100).toFixed(2)}% — ` +
      `the bill comes to ₹${money(landed)}`
    )
  })

  // T06 — parked bills: set a half-made bill aside, serve the next customer,
  // come back to it later. Parking takes no bill number and holds no stock.
  const refreshParkedCount = useCallback(() => {
    window.api.parked.list({ pageSize: 10 }).then((r: any) => setParkedCount(r.total || 0)).catch(() => {})
  }, [])
  useEffect(() => { refreshParkedCount() }, [refreshParkedCount])

  const hasWork = items.some((r) => r.item_name) || urds.some((u) => num(u.gross_wt) > 0)

  const parkCurrent = async () => {
    const filled = items.filter((r) => r.item_name)
    if (!filled.length) {
      await run(async () => { throw new Error('Nothing to park — add at least one item') })
      return
    }
    const draft = {
      head: { ...head, party_name: head.party_name || custQuery },
      items: filled, urds, metals, payments, showUrd,
    }
    const res = await run(() => window.api.parked.park({ id: parked?.id, revision: parked?.revision, draft }), 'Bill parked')
    // A fresh route remounts the page: blank bill for the next customer.
    if (res) go('sales.new', { fresh: Date.now() })
  }

  const resumeParked = async (row: any) => {
    const p = await run(() => window.api.parked.read({ id: row.id }))
    if (!p) return
    if (p.status !== 'PARKED') { refreshParkedCount(); return run(async () => { throw new Error(`That bill was already ${p.status.toLowerCase()}`) }) }
    draftKey.current = crypto.randomUUID()
    committed.current = null
    const d = p.draft || {}
    // A draft parked on a series that has since been retired (COM) goes onto
    // the default series rather than one the picker no longer offers.
    const wanted = d.head?.prefix ?? head.prefix
    const live = !series.data || series.data.some((s: any) => s.prefix === wanted)
    const prefix = live ? wanted : blankHead().prefix
    // Keep this screen's reserved number; a different series re-reserves its own.
    setHead({ ...blankHead(), ...(d.head || {}), id: undefined, prefix,
      bill_no: prefix === head.prefix ? head.bill_no : '' })
    setItems(Array.isArray(d.items) && d.items.length ? d.items : [blankItem()])
    setUrds(Array.isArray(d.urds) ? d.urds : [])
    setMetals(Array.isArray(d.metals) ? d.metals : [])
    setPayments(Array.isArray(d.payments) ? d.payments : [])
    setShowUrd(!!d.showUrd || (Array.isArray(d.urds) && d.urds.length > 0))
    setCustQuery(d.head?.party_name || '')
    setCustBalance(null); setLoyalty(null); setSchemes([])
    if (d.head?.party_id) {
      const id = d.head.party_id
      window.api.party.balance({ id }).then((b: any) => setCustBalance(b.balance)).catch(() => {})
      window.api.party.loyaltyBalance({ id }).then(setLoyalty).catch(() => {})
      window.api.gss.accounts({ party_id: id, closed: 0 }).then(setSchemes).catch(() => {})
    }
    setParked({ id: p.id, revision: p.revision })
    setParkedOpen(false); setResumeAsk(null)
  }
  const askResume = (row: any) => (hasWork && !parked ? setResumeAsk(row) : resumeParked(row))

  const validate = () => {
    const filled = items.filter((r) => r.item_name && (num(r.gross_wt) > 0 || num(r.qty) > 0 ||
      (head.direct_amount && num(r.entered_amount) > 0)))
    if (!filled.length) throw new Error('Add at least one item to the bill')
    // With Direct amount on, the rate only prints: a piece whose amount is left
    // blank would go on the bill at ₹0.
    if (head.direct_amount) {
      const i = filled.findIndex((r) => !(num(r.entered_amount) > 0))
      if (i >= 0) {
        throw new Error(
          `Line ${i + 1} (${filled[i].item_name}): Direct amount is on, so type the amount ` +
          'this piece sells for — a blank amount would bill it at ₹0.'
        )
      }
    }
    if (head.is_credit && !head.party_id) throw new Error('A credit bill needs a customer')
    // A counter bill with the received box left blank is taken as paid in full
    // when it is saved. One with a SHORT amount typed in (or a split that comes
    // to less), or an exchange that leaves the shop owing, has nobody to owe it.
    const counterPaidInFull = !head.is_credit && !(num(head.amount_received) > 0) && !splitOn
    if (!head.party_id && !(counterPaidInFull && num(t.net_balance) > 0) &&
        Math.abs(num(t.net_balance)) >= 0.005) {
      throw new Error(
        `This bill leaves ₹${money(t.net_balance)} unsettled. Select a customer to put it ` +
        'on their khata, or enter the full amount received.'
      )
    }
    if (splitOn && splitDiff !== 0) {
      throw new Error(
        `The payment split comes to ₹${money(splitTotal)} but the bill shows ` +
        `₹${money(num(head.amount_received))} received. Make the two agree before saving.`
      )
    }
    return filled
  }

  // Ignore the server-assigned identity when comparing the draft after creation.
  const { id: _id, bill_no: _billNo, ...draftHead } = head
  const snapshot = JSON.stringify({ head: draftHead, items, urds, metals, payments, custQuery })
  const committedClean = !!committed.current && committed.current.snapshot === snapshot
  const doSave = async () => {
    if (committedClean) return committed.current
    if (lockReason) return
    const res = await run(async () => {
      const filled = validate()
      const sale = {
        head: {
          ...head, client_key: draftKey.current, party_name: head.party_name || custQuery,
          gss_id: head.gss_id ? Number(head.gss_id) : null,
        },
        items: filled,
        urds: urds.filter((u) => num(u.gross_wt) > 0),
        metals: head.weightwise ? computed.metals : [],
        payments: payments.filter((p) => num(p.amount) > 0),
      }
      // A resumed parked bill is billed once: pressing Save again, or saving it
      // from a second counter, returns the same bill instead of a second one.
      if (parked && !head.id) {
        const r = await window.api.parked.finalize({ id: parked.id, revision: parked.revision, sale })
        setParked(null)
        return r
      }
      return window.api.sale.save(sale)
    }, 'Bill saved')
    if (res) {
      committed.current = { id: res.id, bill_no: res.bill_no, snapshot }
      if (!head.id) setHead((h: any) => ({ ...h, id: res.id, bill_no: res.bill_no || h.bill_no }))
    }
    return res
  }

  const withSaveGuard = async (action: () => Promise<void>) => {
    if (saveBusy.current) return
    saveBusy.current = true
    setBusy(true)
    try { await action() } finally { saveBusy.current = false; setBusy(false) }
  }

  const saveOnly = () => withSaveGuard(async () => {
    const res = await doSave()
    if (res) go('sales.new', { id: res.id })
  })

  /** Save and clear the screen for the next customer. */
  const saveNew = () => withSaveGuard(async () => {
    const res = await doSave()
    // A fresh route remounts the page: blank bill, next number reserved.
    if (res) go('sales.new', { fresh: Date.now() })
  })

  const savePrint = () => withSaveGuard(async () => {
    const res = await doSave()
    if (!res) return
    await print(res.id)
    if (!head.id) go('sales.new', { id: res.id })
  })

  const print = async (id: number) => { await printInvoice(id) }

  /**
   * Open WhatsApp on this bill's chat with the bill's own PDF ready to attach.
   * An unsaved bill is saved first, so the customer gets the real bill number
   * rather than a draft.
   */
  const whatsapp = () => withSaveGuard(async () => {
    const id = head.id ?? (await doSave())?.id
    if (!id) return
    await shareShare(() => shareInvoice(id))
  })

  const savePdf = () => withSaveGuard(async () => {
    const res = head.id ? { id: head.id } : await doSave()
    if (!res) return
    await pdfInvoice(res.id)
  })

  const remove = async () => {
    setConfirmDel(false)
    const ok = await run(() => window.api.sale.remove({ id: head.id }), 'Bill deleted')
    if (ok !== undefined) go('sales')
  }

  const reset = () => {
    committed.current = null
    draftKey.current = crypto.randomUUID()
    setHead(blankHead()); setItems([blankItem()]); setUrds([]); setMetals([])
    setPayments([]); setShowUrd(false)
    setCustQuery(''); setCustBalance(null); setLoyalty(null); go('sales.new')
  }

  // Ctrl+S saves, Ctrl+P saves and prints — from any field on the bill.
  const keys = useRef({ saveOnly, savePrint, blocked: false })
  keys.current = { saveOnly, savePrint, blocked: busy || overSettled || (!!lockReason && !committedClean) }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || document.querySelector('.modal')) return
      const k = e.key.toLowerCase()
      if (k !== 's' && k !== 'p') return
      e.preventDefault()
      if (keys.current.blocked) return
      if (k === 's') keys.current.saveOnly()
      else keys.current.savePrint()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const bal = custBalance != null ? drcr(custBalance) : null

  return (
    <div>
      <RateStrip onRates={setRateBoard} />
      {/* ── Customer & bill header ─────────────────────────── */}
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-body">
          <div className="form-grid cols-4">
            <Field label="Customer" className="span-2"
              hint={head.party_id ? undefined : 'Leave blank for a cash counter sale'}>
              <div className="row" style={{ gap: 6 }}>
                <Autocomplete
                  className="grow"
                  value={custQuery}
                  placeholder="Type a name to search…"
                  onText={(s) => {
                    setCustQuery(s)
                    setHead((h: any) => ({ ...h, party_name: s, party_id: null }))
                    setCustBalance(null)
                  }}
                  onPick={pickCustomer}
                  fetch={(q) => window.api.party.list({ type: 'CUSTOMER', search: q })}
                  render={(p: any) => (
                    <span>
                      <b>{p.name}</b>
                      {p.mobile ? <span className="muted"> · {p.mobile}</span> : null}
                      {p.area ? <span className="muted"> · {p.area}</span> : null}
                    </span>
                  )}
                />
                <button className="btn btn-icon" title="New customer"
                  onClick={() => setNewCust({ name: custQuery, mobile: '', area: '', address: '' })}>
                  <Icon.plus />
                </button>
              </div>
            </Field>

            <Field label="Mobile">
              <Input value={head.mobile} inputMode="numeric"
                onChange={(e) => setHead({ ...head, mobile: e.target.value })} />
            </Field>

            <Field label="Area">
              <Input value={head.area} onChange={(e) => setHead({ ...head, area: e.target.value })} />
            </Field>

            <Field label="Series">
              <Select value={head.prefix} disabled={!!head.id}
                // An estimate is a quotation, not a tax invoice, so it carries no
                // GST by default, and it is written as a typed amount rather than
                // weight x rate + making. The boxes below stay editable for the odd case.
                onChange={(v) => {
                  const s = (series.data || []).find((x: any) => x.prefix === v)
                  const estimate = /estimate/i.test(`${v} ${s?.label || ''}`)
                  setHead({
                    ...head, prefix: v, gst_not_required: estimate ? 1 : 0,
                    direct_amount: estimate ? 1 : head.direct_amount,
                  })
                }}
                options={(series.data || []).map((s: any) => ({ value: s.prefix, label: `${s.prefix} — ${s.label}` }))} />
            </Field>

            <Field label="Bill No">
              <Input readOnly value={head.bill_no} className="mono" />
            </Field>

            <Field label="Bill Date">
              <Input type="date" value={head.bill_date}
                onChange={(e) => setHead({ ...head, bill_date: e.target.value })} />
            </Field>

            <Field label="Payment">
              <Segmented value={head.is_credit ? 'credit' : 'cash'}
                onChange={(v) => setHead({ ...head, is_credit: v === 'credit' ? 1 : 0 })}
                options={[{ value: 'cash', label: 'Cash' }, { value: 'credit', label: 'Credit' }]} />
            </Field>
          </div>

          {(bal && bal.side) || head.party_id ? (
            <div className="row" style={{ marginTop: 12, gap: 10 }}>
              {bal && bal.side && (
                <span className={`balance-flag ${bal.cls}`}>
                  Previous balance ₹{bal.text} {bal.side}
                </span>
              )}
              {head.party_id && (
                <button className="btn btn-ghost btn-sm" onClick={() => go('ledger', { partyId: head.party_id })}>
                  <Icon.ledger /> View khata
                </button>
              )}
            </div>
          ) : null}
        </div>
      </div>

      {/* ── Items ──────────────────────────────────────────── */}
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-head">
          <span className="card-title">Items</span>
          {items.some(r => r._todayRate) && <span className="small muted">Today's rate applied</span>}
          <span className="hint" style={{ marginLeft: 'auto', marginRight: 8 }}>
            Scan or type a tag / item name — weights fill in automatically
          </span>
          <GridSettingsButton onClick={grid.open} />
        </div>
        {grid.settings}
        <div className="card-body flush">
          <div className="table-wrap" style={{ maxHeight: 330 }}>
            <table className="grid-edit">
              <thead>
                <tr>
                  <th style={{ width: 28 }}></th>
                  {cols.map((c) => (
                    <th key={c.key}
                      style={{
                        width: c.width || undefined,
                        textAlign: c.key === 'tag' || c.key === 'item_name' ? 'left' : 'right',
                      }}>{c.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {computed.items.map((r: any, i: number) => (
                  <tr key={i}>
                    <td className="cell-del"
                      onClick={() => setItems((rs) => (rs.length > 1 ? rs.filter((_, ix) => ix !== i) : [blankItem()]))}>
                      <Icon.close width={13} height={13} />
                    </td>
                    {cols.map((c) => {
                      switch (c.key) {
                        case 'tag': return (
                          <td key={c.key}>
                            <input className="mono" value={r.tag} placeholder="scan" data-tag-row={i}
                              onChange={(e) => setItem(i, { tag: e.target.value })}
                              onKeyDown={async (e) => {
                                if (e.key !== 'Enter') return
                                const typed = (e.target as HTMLInputElement).value.trim()
                                if (!typed) return
                                const found = await window.api.tagStock.findByTag({ tag: typed })
                                // Say why a scan did nothing, instead of leaving the
                                // counter guessing.
                                const why = !found ? `Tag ${typed} not found`
                                  : found.status !== 'IN_STOCK' ? `Tag ${found.tag} is ${String(found.status).toLowerCase().replace('_', ' ')}, not in stock`
                                  : items.some((x, ix) => ix !== i && x.tag_stock_id === found.id) ? `Tag ${found.tag} is already on this bill`
                                  : ''
                                if (why) { run(async () => { throw new Error(why) }); return }
                                applyTag(i, found)
                                // Ready for the next scan straight away.
                                setTimeout(() => {
                                  document.querySelector<HTMLInputElement>(`input[data-tag-row="${i + 1}"]`)?.focus()
                                }, 50)
                              }} />
                          </td>
                        )
                        // Which purchase an untagged line came out of. Blank on a
                        // tagged piece (it already belongs to its purchase) and on
                        // a loose lot (beads never wait for a label).
                        case 'purchase_id': return (
                          <td key={c.key}>
                            {r.tag_stock_id || r.is_loose ? (
                              <input readOnly value={r.tag_stock_id ? 'tagged' : ''} />
                            ) : (
                              <select value={r.purchase_id || ''}
                                title="Loose gold: the grams come off the oldest purchase that still has metal left"
                                onChange={(e) => setItem(i, { purchase_id: e.target.value })}>
                                <option value="">Loose gold</option>
                                {(openPurchases.data || []).map((p: any) => (
                                  <option key={p.id} value={String(p.id)}>
                                    {p.invoice_no} · {wt(p.pending_net)} g left · {p.metal}
                                  </option>
                                ))}
                              </select>
                            )}
                          </td>
                        )
                        case 'item_name': return (
                          <td key={c.key} style={{ position: 'relative' }}>
                            {r.tag_stock_id && <PhotoThumb ownerType="tag" ownerId={r.tag_stock_id} />}
                            <ItemCell row={r} onPick={(ts) => applyTag(i, ts)}
                              onPickLoose={(it) => applyLoose(i, it)}
                              // Typing over a picked item unpicks it. item_id has
                              // to go with the tag: a stale one left behind still
                              // points at a real piece or lot.
                              onText={(s) => setItem(i, {
                                item_name: s, tag: '', tag_stock_id: null,
                                item_id: null, is_loose: 0,
                              })} />
                          </td>
                        )
                        // Weight changes invalidate the net weight so it re-derives.
                        case 'gross_wt': return (
                          <NumCell key={c.key} v={r.gross_wt}
                            on={(v) => setItem(i, { gross_wt: v, net_wt: '' })}
                            onScale={!r.tag_stock_id ? (g) => setItem(i, { gross_wt: String(g), net_wt: '' }) : undefined} />
                        )
                        case 'stone_wt': case 'diamond_wt': return (
                          <NumCell key={c.key} v={r[c.key]} on={(v) => setItem(i, { [c.key]: v, net_wt: '' })} />
                        )
                        // Rate is typed per ten grams; the line keeps per gram.
                        case 'rate_per_gm': return (
                          <Rate10Cell key={c.key} v={r.rate_per_gm}
                            on={(v) => setItem(i, { rate_per_gm: v })} />
                        )
                        // A percentage overrides whatever per-gram making the
                        // tag carried — the two must never both be charged.
                        // A direct-amount bill charges no making: it is inside the typed amount.
                        case 'mkg_pct': if (head.direct_amount) return <td key={c.key}><input readOnly disabled /></td>
                        return (
                          <NumCell key={c.key} v={r.mkg_pct}
                            on={(v) => setItem(i, { mkg_pct: v, mkg_per_gm: '', mkg_amount: '' })} />
                        )
                        // Direct amount: the amount is typed, GST included on a GST bill.
                        // The raw text is bound (not the computed figure) so '2000.' can
                        // be typed on the way to '2000.50'.
                        case 'total_amount': case 'item_total': if (head.direct_amount) return head.hide_item_amounts
                          ? <td key={c.key} className="r muted small">Hidden</td>
                          : <NumCell key={c.key} v={items[i]?.entered_amount}
                              on={(v) => setItem(i, { entered_amount: v })} />
                        // falls through
                        case 'mkg_amount': return (
                          <td key={c.key}>
                            <input className="right" readOnly
                              style={c.key === 'item_total' ? { fontWeight: 600 } : undefined}
                              value={r[c.key] && !head.direct_amount ? money(r[c.key]) : ''} />
                          </td>
                        )
                        default: return (
                          <NumCell key={c.key} v={r[c.key]} on={(v) => setItem(i, { [c.key]: v })} />
                        )
                      }
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Weight totals, styled like the purchase bill's strip */}
          <div className="row wrap" style={{ gap: 22, padding: '12px 16px', borderTop: '1px solid var(--line-soft)' }}>
            <W label="Total — Gross" v={t.total_gross_wt} />
            <W label="Total — Net" v={t.total_net_wt} />
          </div>
        </div>
      </div>

      {/* ── Old gold (URD) ─────────────────────────────────── */}
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-head">
          <span className="card-title">Old Gold Received (URD)</span>
          {urds.some(r => r._todayRate) && <span className="small muted">Today's rate applied </span>}
          {t.urd_amount > 0 && <span className="badge badge-gold">₹{money(t.urd_amount)}</span>}
          <button className="btn btn-ghost btn-sm" style={{ marginLeft: 'auto' }}
            onClick={() => { setShowUrd((v) => !v); if (!urds.length) setUrds([blankUrd()]) }}>
            {showUrd ? 'Hide' : 'Add old gold'}
          </button>
        </div>
        {showUrd && (
          <div className="card-body flush">
            <div className="table-wrap">
              <table className="grid-edit">
                <thead>
                  <tr>
                    <th style={{ width: 28 }}></th>
                    <th style={{ width: 130 }}>Name</th>
                    <th style={{ minWidth: 150 }}>Description</th>
                    <th style={{ width: 100, textAlign: 'right' }}>Gross Wt</th>
                    <th style={{ width: 84, textAlign: 'right' }}>Net Wt</th>
                    <th style={{ width: 76, textAlign: 'right' }}>Purity %</th>
                    <th style={{ width: 88, textAlign: 'right' }}>Rate</th>
                    <th style={{ width: 104, textAlign: 'right' }}>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {computed.urds.map((u: any, i: number) => (
                    <tr key={i}>
                      <td className="cell-del" onClick={() => setUrds((rs) => rs.filter((_, ix) => ix !== i))}>
                        <Icon.close width={13} height={13} />
                      </td>
                      <td><input value={u.name} onChange={(e) => setUrdRow(i, { name: e.target.value })} /></td>
                      <td><input value={u.description} onChange={(e) => setUrdRow(i, { description: e.target.value })} /></td>
                      <NumCell v={u.gross_wt} on={(v) => setUrdRow(i, { gross_wt: v, net_wt: v })}
                        onScale={(g) => setUrdRow(i, { gross_wt: String(g), net_wt: String(g) })} />
                      <NumCell v={u.net_wt} on={(v) => setUrdRow(i, { net_wt: v })} />
                      <NumCell v={u.purity} on={(v) => setUrdRow(i, { purity: v })} />
                      {/* Fine weight is still what the old gold is priced, stocked
                          and posted to the metal khata on — it is just not shown. */}
                      <NumCell v={u.rate} on={(v) => setUrdRow(i, { rate: v })} />
                      <td><input className="right" readOnly style={{ fontWeight: 600 }}
                        value={u.amount ? money(u.amount) : ''} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* ── Balance Weight (weight-wise bills only) ─────────── */}
      {!!head.weightwise && (
        <div className="card" style={{ marginBottom: 14 }}>
          <div className="card-head">
            <span className="card-title">Balance Weight</span>
            {t.pending_wt > 0 && (
              <span className="badge badge-gold">{wt(t.pending_wt)} g still owed</span>
            )}
          </div>
          <div className="card-body flush">
            <p className="small muted" style={{ padding: '10px 14px 0' }}>
              The metal sold, less the old gold taken in, is owed as fine weight. Enter how
              much of it is being settled in cash now — the rest stays owed as metal and
              shows on the customer's gold khata.
            </p>
            <div className="table-wrap">
              <table className="grid-edit">
                <thead>
                  <tr>
                    <th style={{ width: 90 }}>Metal</th>
                    <th style={{ width: 92, textAlign: 'right' }}>Fine Sold</th>
                    <th style={{ width: 92, textAlign: 'right' }}>Old Gold</th>
                    <th style={{ width: 96, textAlign: 'right' }}>Metal Owed</th>
                    <th style={{ width: 100, textAlign: 'right' }}>Settle Now</th>
                    <th style={{ width: 96, textAlign: 'right' }}>Rate/Gm</th>
                    <th style={{ width: 112, textAlign: 'right' }}>Amount</th>
                    <th style={{ width: 100, textAlign: 'right' }}>Pending Wt</th>
                  </tr>
                </thead>
                <tbody>
                  {computed.metals.map((m: any) => (
                    <tr key={m.metal}>
                      <td><input readOnly value={m.metal} /></td>
                      <td><input className="right" readOnly value={wt(m.fine_sold)} /></td>
                      <td><input className="right" readOnly value={wt(m.fine_urd)} /></td>
                      <td><input className="right" readOnly style={{ fontWeight: 600 }}
                        value={wt(m.fine_wt)} /></td>
                      <NumCell v={metalRow(m.metal).balance_wt ?? ''}
                        on={(v) => setMetalRow(m.metal, { balance_wt: v })} />
                      <NumCell v={metalRow(m.metal).rate_per_gm ?? ''}
                        on={(v) => setMetalRow(m.metal, { rate_per_gm: v })} />
                      <td><input className="right" readOnly style={{ fontWeight: 600 }}
                        value={m.amount ? money(m.amount) : ''} /></td>
                      <td><input className="right" readOnly
                        style={{ fontWeight: 600, color: m.pending_wt > 0 ? 'var(--gold-ink)' : undefined }}
                        value={wt(m.pending_wt)} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {t.pending_wt < 0 && (
              <p className="small" style={{ padding: '8px 14px', color: 'var(--danger)' }}>
                Settling more than is owed. Reduce “Settle Now” to {wt(computed.metals[0]?.fine_wt)} g or less.
              </p>
            )}
          </div>
        </div>
      )}

      {/* ── Payment & totals ───────────────────────────────── */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 380px', gap: 14, alignItems: 'start' }}>
        <div className="card">
          <div className="card-head"><span className="card-title">Payment & Adjustments</span></div>
          <div className="card-body">
            <div className="form-grid cols-2">
              <Field label="Amount Received (₹)">
                <Input className="right" inputMode="decimal" value={head.amount_received || ''}
                  onChange={(e) => setHead({ ...head, amount_received: e.target.value })} />
              </Field>
              <Field label="Payment Mode"
                hint={splitOn ? 'Set by the largest leg of the split' : undefined}>
                <Select value={head.payment_mode} disabled={splitOn}
                  onChange={(v) => setHead({ ...head, payment_mode: v })}
                  options={PAY_MODES.map((m) => ({ value: m, label: m }))} />
              </Field>

              {/* ── Split payment ───────────────────────────────────
                  Half in UPI and half in cash is an ordinary counter event, and
                  booking the lot against one mode leaves the drawer wrong. The
                  legs must add up to what the bill says was received. */}
              <div className="span-2">
                <label className="row" style={{ gap: 8, alignItems: 'center', cursor: 'pointer' }}>
                  <input type="checkbox" checked={splitOn}
                    onChange={(e) => setPayments(e.target.checked
                      ? [{ mode: head.payment_mode || 'Cash', amount: head.amount_received || '', ref: '' }]
                      : [])} />
                  <span className="small">Split this payment across modes</span>
                </label>
              </div>
              {splitOn && (
                <div className="span-2">
                  <table className="grid-edit">
                    <thead>
                      <tr>
                        <th style={{ width: 28 }}></th>
                        <th style={{ width: 110 }}>Mode</th>
                        <th style={{ width: 110, textAlign: 'right' }}>Amount</th>
                        <th>Reference</th>
                      </tr>
                    </thead>
                    <tbody>
                      {payments.map((p, i) => (
                        <tr key={i}>
                          <td className="cell-del"
                            onClick={() => setPayments((rs) => rs.filter((_, ix) => ix !== i))}>
                            <Icon.close width={13} height={13} />
                          </td>
                          <td>
                            <Select value={p.mode || 'Cash'}
                              onChange={(v) => setPayRow(i, { mode: v })}
                              options={PAY_MODES.map((m) => ({ value: m, label: m }))} />
                          </td>
                          <NumCell v={p.amount} on={(v) => setPayRow(i, { amount: v })} />
                          <td>
                            <input value={p.ref || ''} placeholder="UPI ref / cheque no."
                              onChange={(e) => setPayRow(i, { ref: e.target.value })} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="row" style={{ justifyContent: 'space-between', padding: '8px 2px' }}>
                    <button type="button" className="btn btn-ghost btn-sm"
                      onClick={() => setPayments((rs) => [...rs, { mode: 'Cash', amount: '', ref: '' }])}>
                      Add a mode
                    </button>
                    <span className={`small ${splitDiff === 0 ? 'muted' : 'strong debit'}`}>
                      {splitDiff === 0
                        ? `Tendered ₹${money(splitTotal)} — agrees with the bill`
                        : `Tendered ₹${money(splitTotal)} against ₹${money(num(head.amount_received))} received — ` +
                          `₹${money(Math.abs(splitDiff))} ${splitDiff > 0 ? 'over' : 'short'}`}
                    </span>
                  </div>
                </div>
              )}
              {/* ── Reverse calculation ─────────────────────────────
                  "Make it ₹1,50,000." Weight and rate are already on the line,
                  so the making is the only thing left to move — fit it, and the
                  bill lands on the figure with GST and everything else intact.
                  A direct-amount bill has no making to move — the amount is typed. */}
              {!head.direct_amount && <div className="span-2">
                <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
                  <Field label="Bill Should Come To (₹)" className="grow"
                    hint="Fits the making so the total lands on this figure">
                    <Input className="right" inputMode="decimal" value={targetAmount}
                      placeholder="e.g. 150000"
                      onChange={(e) => { setTargetAmount(e.target.value); setFitNote('') }} />
                  </Field>
                  <button type="button" className="btn" style={{ marginBottom: 2 }}
                    onClick={fitMakingToTarget} disabled={!(num(targetAmount) > 0)}>
                    <Icon.balance /> Fit Making
                  </button>
                </div>
                {fitNote && <p className="small ok" style={{ margin: '2px 2px 6px' }}>{fitNote}</p>}
              </div>}
              <div className="span-2">
                <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
                  <Field label="One Total for All Items (₹)" className="grow"
                    hint="GST-inclusive; safely fills each item's amount for the invoice">
                    <Input className="right" inputMode="decimal" value={itemsTotal}
                      placeholder="e.g. 200000"
                      onChange={(e) => { setItemsTotal(e.target.value); setItemsTotalNote('') }} />
                  </Field>
                  <button type="button" className="btn" style={{ marginBottom: 2 }}
                    onClick={applyItemsTotal} disabled={!(num(itemsTotal) > 0)}>
                    <Icon.balance /> Apply Total
                  </button>
                </div>
                {itemsTotalNote && (
                  <p className="small ok" style={{ margin: '2px 2px 6px' }}>{itemsTotalNote}</p>
                )}
              </div>
              <Field label="Bill Discount (₹)">
                <Input className="right" inputMode="decimal" value={head.bill_discount || ''}
                  onChange={(e) => setHead({ ...head, bill_discount: e.target.value })} />
              </Field>
              <Field label="Making Discount (₹)">
                <Input className="right" inputMode="decimal" value={head.making_discount || ''}
                  onChange={(e) => setHead({ ...head, making_discount: e.target.value })} />
              </Field>
              <Field label="Making Discount (%)" hint="Of the making charged; adds to the rupee figure">
                <Input className="right" inputMode="decimal" value={head.making_disc_pct || ''}
                  onChange={(e) => setHead({ ...head, making_disc_pct: e.target.value })} />
              </Field>
              {loyalty?.enabled && (
                <Field label="Redeem Points"
                  hint={`${loyalty.balance} available · ₹${redeemValue} each${redeemPts > 0 ? ` → ₹${money(loyaltyDiscount)} off` : ''}`}>
                  <Input className="right" inputMode="decimal" value={head.loyalty_redeem || ''}
                    onChange={(e) => setHead({ ...head, loyalty_redeem: e.target.value })} />
                </Field>
              )}
              <Field label="Other Charges (₹)">
                <Input className="right" inputMode="decimal" value={head.other_amount || ''}
                  onChange={(e) => setHead({ ...head, other_amount: e.target.value })} />
              </Field>

              {/* ── Gold Saving Scheme ──────────────────────────────
                  Scheme money is a deposit the shop already holds, so it comes
                  off after GST — unlike loyalty points, which discount the bill. */}
              {schemes.length > 0 && (
                <>
                  <Field label="Saving Scheme" className="span-2"
                    hint={gssBal
                      ? gssBal.weighted
                        ? `${gssBal.balance_weight.toFixed(3)} g ${gssBal.metal}${
                            num(head.gss_rate) > 0 ? ` · worth ₹${money(gssBal.redeem_value)}` : ' · enter a rate'}`
                        : `₹${money(gssBal.balance_amount)} available${
                            gssBal.making_disc_pct > 0 ? ` · ${gssBal.making_disc_pct}% making waived` : ''}`
                      : 'Spend a matured scheme on this bill'}>
                    <Select value={head.gss_id || ''} placeholder="No scheme"
                      onChange={(v) => setHead({ ...head, gss_id: v, gss_redeem: '', gss_return: '' })}
                      options={[{ value: '', label: 'No scheme' }].concat(
                        schemes.map((s: any) => ({
                          value: String(s.id),
                          label: `${s.gs_no} — ${s.scheme_name} (${s.scheme_type})`,
                        }))
                      )} />
                  </Field>
                  {head.gss_id && gssBal?.weighted && (
                    <Field label={`${gssBal.metal} Rate (₹/g)`} required
                      hint="Values the grams on the account today">
                      <Input className="right" inputMode="decimal" value={head.gss_rate || ''}
                        onChange={(e) => setHead({ ...head, gss_rate: e.target.value })} />
                    </Field>
                  )}
                  {head.gss_id && (
                    <Field label="Scheme Amount (₹)" hint="Blank spends as much as the bill allows">
                      <Input className="right" inputMode="decimal" value={head.gss_redeem ?? ''}
                        onChange={(e) => setHead({ ...head, gss_redeem: e.target.value })} />
                    </Field>
                  )}
                  {head.gss_id && gssBal && gssBal.redeem_value - t.gss_amount > 0.005 && (
                    <Field label="Return in Cash (₹)" className="span-2"
                      hint={`₹${money(gssBal.redeem_value - t.gss_amount)} would otherwise stay on the account`}>
                      <Input className="right" inputMode="decimal" value={head.gss_return || ''}
                        onChange={(e) => setHead({ ...head, gss_return: e.target.value })} />
                    </Field>
                  )}
                </>
              )}
              <Field label="GST %">
                <Input className="right" inputMode="decimal" value={head.gst_pct}
                  disabled={!!head.gst_not_required}
                  onChange={(e) => setHead({ ...head, gst_pct: e.target.value })} />
              </Field>
              <Field label="Salesman">
                <Input value={head.salesman} onChange={(e) => setHead({ ...head, salesman: e.target.value })} />
              </Field>
              <Field label="Manual Bill No">
                <Input value={head.manual_no} onChange={(e) => setHead({ ...head, manual_no: e.target.value })} />
              </Field>
              <div className="span-2 row wrap" style={{ gap: 16 }}>
                <Check label="GST not required" checked={!!head.gst_not_required}
                  onChange={(b) => setHead({ ...head, gst_not_required: b ? 1 : 0 })} />
                {!head.direct_amount && (
                  <Check label="Weight-wise bill" checked={!!head.weightwise}
                    onChange={(b) => setHead({ ...head, weightwise: b ? 1 : 0 })} />
                )}
                <Check label="Direct amount (type the amount; rate only prints)" checked={!!head.direct_amount}
                  onChange={(b) => setHead({ ...head, direct_amount: b ? 1 : 0,
                    ...(b ? { weightwise: 0 } : { hide_item_amounts: 0 }) })} />
                {!!head.direct_amount && (
                  <Check label="Show only final total (hide item amounts)"
                    checked={!!head.hide_item_amounts}
                    onChange={(b) => setHead({ ...head, hide_item_amounts: b ? 1 : 0 })} />
                )}
              </div>
              {!!head.direct_amount && !!head.hide_item_amounts && (
                <p className="span-2 small muted" style={{ margin: '-4px 0 0' }}>
                  Item amounts stay saved for calculation, but are hidden on screen, print, PDF and WhatsApp invoices.
                </p>
              )}
            </div>
          </div>
        </div>

        <div className="card" style={{ position: 'sticky', top: 0 }}>
          <div className="card-head"><span className="card-title">Bill Summary</span></div>
          <div className="card-body">
            <div className="totals">
              <Row k="Goods Amount" v={money(t.goods_amount)} />
              {t.stone_amount > 0 && <Row k="Stone Amount" v={money(t.stone_amount)} />}
              {t.diamond_amount > 0 && <Row k="Diamond Amount" v={money(t.diamond_amount)} />}
              {t.loyalty_discount > 0 && (
                <Row k={`Loyalty Discount (${redeemPts} pts)`} v={`− ${money(t.loyalty_discount)}`} />
              )}
              {!head.direct_amount && <Row k="Making Amount" v={money(t.making_amount)} />}
              {t.hallmark_amount > 0 && <Row k="Hallmark" v={money(t.hallmark_amount)} />}
              <Row k={head.direct_amount && t.gst_amount > 0 ? 'Taxable Amount' : 'Bill Amount'}
                v={money(t.bill_amount)} cls="sep" />
              {(t.bill_discount > 0 || t.making_discount > 0) &&
                <Row k="Discount" v={`− ${money(t.bill_discount + t.making_discount)}`} />}
              {t.gst_amount > 0 && (intra ? <>
                <Row k={`CGST @ ${halfPct}%`} v={money(gst.cgst)} />
                <Row k={`SGST @ ${halfPct}%`} v={money(gst.sgst)} />
              </> : <Row k={`IGST @ ${num(t.gst_pct)}%`} v={money(t.gst_amount)} />)}
              {t.other_amount > 0 && <Row k="Other" v={money(t.other_amount)} />}
              {cardPct > 0 && (
                <Row k={`Card Charges (${cardPct}%${splitOn ? ` on ${money(cardSwiped)} swiped` : ''})`}
                  v={money(cardFee)} />
              )}
              <Row k="Total" v={`₹${money(t.total_amount)}`} cls="grand" />
              {t.urd_amount > 0 && <Row k="Less: Old Gold" v={`− ${money(t.urd_amount)}`} cls="credit" />}
              {t.amount_received > 0 && <Row k="Received" v={`− ${money(t.amount_received)}`} cls="credit" />}
              {t.gss_amount > 0 && (
                <Row
                  k={gssBal?.weighted
                    ? `GSS Amount (${(t.gss_amount / num(head.gss_rate)).toFixed(3)} g)`
                    : 'GSS Amount'}
                  v={`− ${money(t.gss_amount)}`} cls="credit" />
              )}
              <Row k="Balance Due" v={`₹${money(t.net_balance)}`} cls="grand debit" />
              {gssReturn > 0 && (
                <Row k="Extra GSS Return" v={`₹${money(gssReturn)}`} cls="credit" />
              )}
            </div>

            <div className="divider" />
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">Total weight</span>
              <span className="small strong num">{wt(t.total_net_wt)} g net</span>
            </div>
          </div>
        </div>
      </div>

      {/* ── Actions ────────────────────────────────────────── */}
      <div className="sticky-actions">
        {head.id && <span className="badge badge-info">Editing {head.bill_no}</span>}
        {lockReason && <span className="badge badge-warn" title={lockReason}>{lockReason}</span>}
        {parked && <span className="badge badge-gold">Resumed parked bill #{parked.id}</span>}
        <button className="btn" onClick={reset}><Icon.plus /> New Bill</button>
        {!head.id && (
          <button className="btn" onClick={parkCurrent} disabled={busy || !hasWork}
            title="Set this bill aside and serve the next customer">
            <Icon.bookmark /> Park
          </button>
        )}
        {!head.id && (
          <button className="btn" onClick={() => setParkedOpen(true)}>
            <Icon.history /> Parked{parkedCount ? ` (${parkedCount})` : ''}
          </button>
        )}
        <span className="spacer" />
        {head.id && !lockReason && (
          <button className="btn btn-danger" onClick={() => setConfirmDel(true)}>
            <Icon.trash /> Delete
          </button>
        )}
        <button className="btn" onClick={whatsapp} disabled={sharing || busy}
          title="Open WhatsApp on this bill's chat, with the bill PDF ready to attach">
          {sharing ? <span className="spinner" /> : <Icon.whatsapp />} WhatsApp
        </button>
        <button className="btn" onClick={savePdf} disabled={busy || (!head.id && (!!lockReason || overSettled))}><Icon.download /> PDF</button>
        <button className="btn" onClick={saveOnly} disabled={busy || overSettled || (!!lockReason && !committedClean)}
          title={lockReason || (overSettled ? OVER_SETTLED : 'Save (Ctrl+S)')}>
          {busy ? <span className="spinner" /> : <Icon.save />} Save
        </button>
        <button className="btn" onClick={saveNew} disabled={busy || overSettled || (!!lockReason && !committedClean)}
          title={lockReason || (overSettled ? OVER_SETTLED : 'Save this bill and start a fresh one')}>
          <Icon.plus /> Save & New
        </button>
        <button className="btn btn-primary" onClick={savePrint} disabled={busy || overSettled || (!!lockReason && !committedClean)}
          title={overSettled ? OVER_SETTLED : 'Save & Print (Ctrl+P)'}>
          <Icon.print /> Save & Print
        </button>
      </div>

      <ShareHint ask={shareAsk} onClose={() => setShareAsk(null)} />

      {parkedOpen && (
        <ParkedBills onClose={() => setParkedOpen(false)} onResume={askResume}
          onChanged={refreshParkedCount} current={parked?.id} />
      )}

      {resumeAsk && (
        <Confirm title="Resume the parked bill?" confirmLabel="Resume" danger={false}
          message="The bill on screen has not been saved. Park it first if you want to keep it — resuming replaces it."
          onConfirm={() => resumeParked(resumeAsk)} onCancel={() => setResumeAsk(null)} />
      )}

      {confirmDel && (
        <Confirm title="Delete this bill?"
          message="Sold tags will return to stock and all ledger postings will be reversed."
          onConfirm={remove} onCancel={() => setConfirmDel(false)} />
      )}

      {newCust && (
        <QuickCustomer draft={newCust} onClose={() => setNewCust(null)}
          onSaved={async (id, name) => {
            setNewCust(null)
            const p = await window.api.party.read({ id })
            await pickCustomer(p)
          }} />
      )}
    </div>
  )
}

/* ── small pieces ─────────────────────────────────────────── */

/** Bills set aside at the counter, newest first. */
function ParkedBills({ onClose, onResume, onChanged, current }: {
  onClose: () => void; onResume: (row: any) => void; onChanged: () => void; current?: number
}) {
  const run = useAction()
  const [page, setPage] = useState(1)
  const [nonce, setNonce] = useState(0)
  const [discard, setDiscard] = useState<any>(null)
  const list = useAsync(() => window.api.parked.list({ page, pageSize: 20 }), [page, nonce])
  const rows = list.data?.rows || []
  return (
    <Modal title="Parked bills" wide onClose={onClose}
      footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Close</button></>}>
      {list.error && <div className="note" role="alert">{list.error}</div>}
      <table className="data">
        <thead><tr><th>#</th><th>Parked</th><th>Customer</th><th>Items</th><th className="r">Gross Wt</th><th>By</th><th /></tr></thead>
        <tbody>
          <Rows of={rows}>{(r: any) => (
            <tr key={r.id}>
              <td className="mono">{r.id}</td>
              <td className="small">{String(r.updated_at || '').slice(0, 16)}</td>
              <td>{r.party_name || <span className="muted">Walk-in</span>}</td>
              <td className="small">{r.lines} · {r.item_names}</td>
              <td className="r num">{wt(r.gross_wt)}</td>
              <td className="small muted">{r.owner}</td>
              <td className="r" style={{ whiteSpace: 'nowrap' }}>
                <button className="btn btn-sm btn-primary" disabled={r.id === current} onClick={() => onResume(r)}>
                  {r.id === current ? 'On screen' : 'Resume'}
                </button>
                <button className="btn btn-sm btn-ghost" disabled={r.id === current} onClick={() => setDiscard(r)}>Discard</button>
              </td>
            </tr>
          )}</Rows>
          {!list.loading && !rows.length && <tr><td colSpan={7} className="muted">No parked bills.</td></tr>}
        </tbody>
      </table>
      <Pagination data={list.data} onPage={setPage} disabled={list.loading} />
      {discard && (
        <Confirm title="Discard this parked bill?" confirmLabel="Discard"
          message="Nothing was billed or taken from stock, so nothing else changes."
          onCancel={() => setDiscard(null)}
          onConfirm={async () => {
            const ok = await run(() => window.api.parked.discard({ id: discard.id }), 'Parked bill discarded')
            setDiscard(null)
            if (ok !== undefined) { setNonce((n) => n + 1); onChanged() }
          }} />
      )}
    </Modal>
  )
}

function Row({ k, v, cls = '' }: { k: string; v: string; cls?: string }) {
  return (
    <div className={`total-row ${cls}`}>
      <span className="k">{k}</span>
      <span className="v num">{v}</span>
    </div>
  )
}

/** One weight figure in the totals strip under the items — as on the purchase bill. */
function W({ label, v }: { label: string; v: any }) {
  return (
    <div>
      <div className="small muted">{label}</div>
      <div className="num" style={{ fontSize: 14 }}>{wt(v)} g</div>
    </div>
  )
}

function NumCell({ v, on, onScale }: { v: any; on: (v: string) => void; onScale?: (g: number) => void }) {
  if (onScale) {
    return (
      <td>
        <div className="row" style={{ gap: 2 }}>
          <input className="right" inputMode="decimal" value={v ?? ''}
            style={{ minWidth: 0, flex: 1 }}
            onChange={(e) => {
              const t = e.target.value
              if (t !== '' && !/^\d*\.?\d*$/.test(t)) return
              on(t)
            }}
            {...scaleWeightProps(onScale, (e) => e.target.select())} />
          <ScaleButton compact onWeight={onScale} />
        </div>
      </td>
    )
  }
  return (
    <td>
      <input className="right" inputMode="decimal" value={v ?? ''}
        onChange={(e) => {
          const t = e.target.value
          if (t !== '' && !/^\d*\.?\d*$/.test(t)) return
          on(t)
        }}
        onFocus={(e) => e.target.select()} />
    </td>
  )
}

/** Item name cell with stock-aware type-ahead. */
function ItemCell({ row, onPick, onPickLoose, onText }: {
  row: any; onPick: (ts: any) => void; onPickLoose: (it: any) => void; onText: (s: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [list, setList] = useState<any[]>([])
  const [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null)

  // Two kinds of thing can go on a line: a tagged piece, which is one physical
  // ornament, and a loose item like mani, which is a lot the customer buys a few
  // grams out of. They come from different tables but the shopkeeper types one
  // name, so both are offered in the same list and tagged with `loose`.
  useEffect(() => {
    if (!open) return
    let alive = true
    setLoading(true);setList([])
    const t = setTimeout(() => {
      const q = row.item_name || ''
      Promise.all([
        window.api.tagStock.page({ search:q, status:'IN_STOCK',page,pageSize:50 }).catch(() => ({rows:[],total:0})),
        window.api.looseItem.balances({ search: q }).catch(() => []),
      ]).then(([tags, loose]) => {
        if (!alive) return
        setList([
          ...(page===1 ? loose || [] : []).map((it: any) => ({ ...it, loose: true })),
          ...(tags.rows || []),
        ])
        setActive(0);setTotal(tags.total);setLoading(false)
      })
    }, 160)
    return () => { alive = false; clearTimeout(t) }
  }, [row.item_name, open, page])

  useEffect(() => {
    const h = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])

  return (
    <div ref={box} style={{ position: 'relative' }}>
      <input
        value={row.item_name}
        placeholder="Item, tag or HUID…"
        onChange={(e) => { onText(e.target.value); setPage(1); setOpen(true) }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (!open || !list.length) return
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, list.length - 1)) }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)) }
          if (e.key === 'Enter') {
            e.preventDefault()
            const hit = list[active]
            if (hit) (hit.loose ? onPickLoose : onPick)(hit)
            setOpen(false)
          }
          if (e.key === 'Escape') setOpen(false)
        }}
      />
      {open && (
        <div className="ac-list">
          {loading && <div className="ac-empty">Searching…</div>}
          {!loading && !list.length && <div className="ac-empty">No matching stock</div>}
          {list.map((ts, i) => (
            <button key={`${ts.loose ? 'L' : 'T'}${ts.id}`} type="button" className="ac-item"
              data-active={i === active} onMouseEnter={() => setActive(i)}
              onClick={() => { (ts.loose ? onPickLoose : onPick)(ts); setOpen(false) }}>
              {ts.loose ? (
                <>
                  <b>{ts.name}</b>
                  <span className="muted"> · {ts.group_name}</span>
                  <span className="badge badge-mute"> loose </span>
                  <span className="muted"> · {wt(ts.balance_wt)}g{ts.stock_mode === 'LOOSE_QTY_WT' ? ` · ${ts.balance_qty} pcs` : ''} in stock</span>
                </>
              ) : (
                <>
                  <b>{ts.item_name}</b>
                  <span className="muted"> · {ts.group_name}</span>
                  <span className="mono"> · {ts.tag}</span>
                  <span className="muted"> · {wt(ts.gross_wt)}g gross / {wt(ts.net_wt)}g net · {ts.purity}%</span>
                </>
              )}
            </button>
          ))}
          {total>50 && <div className="row" style={{padding:8,gap:8}}>
            <button type="button" className="btn btn-sm" disabled={loading||page===1} onClick={()=>setPage(p=>p-1)}>Previous</button>
            <span className="small">Tagged pieces: page {page} of {Math.ceil(total/50)}</span>
            <button type="button" className="btn btn-sm" disabled={loading||page*50>=total} onClick={()=>setPage(p=>p+1)}>Next</button>
          </div>}
        </div>
      )}
    </div>
  )
}

/** Minimal inline customer create, so billing never stalls. */
export function QuickCustomer({ draft, onClose, onSaved }: {
  draft: any; onClose: () => void; onSaved: (id: number, name: string) => void
}) {
  const [f, setF] = useState(draft)
  const run = useAction()
  const save = async () => {
    if (!f.name.trim()) return run(async () => { throw new Error('Name is required') })
    const id = await run(
      () => window.api.party.save({
        party_type: 'CUSTOMER', name: f.name, mobile: f.mobile, whatsapp: f.mobile,
        area: f.area, address: f.address, state: 'Maharashtra',
        opening_balance: 0, opening_dr_cr: 'Dr', metals: [],
      }),
      'Customer created'
    )
    if (id) onSaved(Number(id), f.name)
  }
  return (
    <Modal title="New Customer" onClose={onClose}
      footer={<><span className="spacer" /><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={save}><Icon.save /> Save & use</button></>}>
      <div className="form-grid cols-2">
        <Field label="Name" required className="span-2">
          <Input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <Field label="Mobile"><Input value={f.mobile} inputMode="numeric"
          onChange={(e) => setF({ ...f, mobile: e.target.value })} /></Field>
        <Field label="Area"><Input value={f.area} onChange={(e) => setF({ ...f, area: e.target.value })} /></Field>
        <Field label="Address" className="span-2"><Input value={f.address}
          onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
      </div>
    </Modal>
  )
}
