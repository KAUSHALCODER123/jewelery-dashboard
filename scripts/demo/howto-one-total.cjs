/** Short, silent how-to: apply one negotiated total across several sale items. */
const b = (at, cap, js) => ({ at, cap, js })

function seedMore(api, _S, ids) {
  const group = api.itemGroup.list().find((g) => g.id === ids.g22Id)
  ;[
    ['Demo Ring A', 'DMA', 4.2],
    ['Demo Ring B', 'DMB', 6.5],
    ['Demo Ring C', 'DMC', 8.3],
  ].forEach(([name, tag_prefix, gross_wt]) => {
    const itemId = api.item.save({
      name, tag_prefix, item_type_id: group.item_type_id, item_group_id: group.id,
      design_id: null, weight_mode: 'WEIGHT', stock_mode: 'TAG', uom: 'GRAM',
      hsn: '7113', image: '',
    })
    api.tagStock.saveBatch({ itemId, rows: [
      { gross_wt, purity: 91.6, mkg_per_gm: 300, hallmark_charges: 45 },
    ] })
  })
  return {}
}

const scenes = [{
  id: 'one-total', num: 'Quick Guide', title: 'One Total for All Items',
  sub: 'Enter one combined price — the app fills every item amount', hold: 5,
  beats: [
    b(0, ['Step 1', 'Open Sales Invoice and add every item normally.'],
      `__t.nav('Sales Invoice')`),
    b(3, ['Step 1', 'Add the first ring.'], `await __t.pickTag(0, 'Demo Ring A')`),
    b(7, ['Step 1', 'Add the second ring.'], `await __t.pickTag(1, 'Demo Ring B')`),
    b(11, ['Step 1', 'Add the third ring.'], `await __t.pickTag(2, 'Demo Ring C')`),
    b(15, ['Step 2', 'Scroll down to One Total for All Items.'],
      `const e=__t.byLabel('One Total for All Items'); __t.into(e); e?.closest('.field')?.classList.add('__fieldFocus'); __t.glow('.__fieldFocus'); __t.cursorAt(e)`),
    b(18, ['Step 2', 'Type the agreed combined price — here, ₹1,50,000.'],
      `await __t.typeLabel('One Total for All Items', '150000')`),
    b(23, ['Step 3', 'Click Apply Total.'], `__t.click('Apply Total')`),
    b(26, ['Done', 'The app switches on Direct Amount and divides ₹1,50,000 across all three rings.'],
      `__t.into('.grid-edit'); __t.glow('.grid-edit tbody tr')`),
    b(32, ['Ready to save', 'Review the filled line amounts, then save or print the invoice normally.'],
      `__t.scrollTo(1); __t.highlight('.total-row.grand, .sticky-actions button')`),
  ],
}]

module.exports = { scenes, parts: { 1: ['one-total'] }, seedMore, printPreview: false }
