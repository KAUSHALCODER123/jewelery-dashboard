// Stock movement readers expose only physical and document fields to staff.
const fields = new Set('id item_id metal gross_wt net_wt fine_wt qty doc_type doc_id doc_no direction remark entry_date is_urd is_tagged balance_wt balance_qty removable'.split(' '))
module.exports = rows => rows.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => fields.has(key))))
