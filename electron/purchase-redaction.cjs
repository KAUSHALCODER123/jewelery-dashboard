// Staff receiving gets only physical and document-identification fields.
const fields = new Set(`id invoice_no invoice_date manual_no party_id party_name metal remark is_credit in_gross_wt in_net_wt in_fine_wt out_fine_wt tally items allocations line_no direction item_id item_name qty gross_wt black_beads stone_wt net_wt purity wastage_pct fine_plus_wastage huid is_loose is_counted_metal status bought_gross bought_net bought_fine tagged_pieces tagged_sold tagged_gross tagged_net tagged_fine last_tagged_date sold_loose_lines sold_loose_gross sold_loose_net sold_loose_fine pending_gross raw_pending_net tally_adjustment_net pending_net tags loose_sales tag entry_date bill_no bill_date page pageSize total rows`.split(' '))
function receiving(value) {
  if (Array.isArray(value)) return value.map(receiving)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => fields.has(key)).map(([key, v]) => [key, receiving(v)]))
}
module.exports = receiving
