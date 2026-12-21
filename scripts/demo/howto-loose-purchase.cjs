/** Short, silent how-to: buy a loose item and track both pieces and weight. */
const b = (at, cap, js) => ({ at, cap, js })

function seedMore(api, _S, ids) {
  const group = api.itemGroup.list().find((g) => g.id === ids.g22Id)
  const itemId = api.item.save({
    name: 'Gold Fuli (Loose)',
    item_type_id: group.item_type_id,
    item_group_id: group.id,
    design_id: null,
    weight_mode: 'WEIGHT',
    stock_mode: 'LOOSE_QTY_WT',
    uom: 'PCS',
    hsn: '7113',
    image: '',
  })
  return { itemId }
}

const scenes = [{
  id: 'loose-purchase', num: 'Quick Guide', title: 'Purchase Loose Items',
  sub: 'Add pieces and weight together — no barcode needed', hold: 5,
  beats: [
    b(0, ['Step 1', 'Open Item Creation. The loose item only needs to be configured once.'],
      `__t.nav('Item Creation')`),
    b(3, null, `await __t.search('Gold Fuli')`),
    b(6, ['Step 1', 'This item is stocked as “Loose — quantity + weight”.'],
      `__t.glowRow('Gold Fuli'); const tr=[...document.querySelectorAll('table.data tbody tr')].find(x=>x.textContent.includes('Gold Fuli')); const e=tr?.querySelector('button[aria-label="Edit"]'); if(e){__t.cursorAt(e);e.click()}`),
    b(10, ['Item setup', 'Quantity and weight are both tracked. The item does not need an individual barcode.'],
      `const e=__t.byLabel('Stocked As', document.querySelector('.modal')); if(e){__t.into(e);e.closest('.field')?.classList.add('__fieldFocus');__t.glow('.__fieldFocus');__t.cursorAt(e)}`),
    b(15, null, `__t.clickExact('Cancel', document.querySelector('.modal'))`),
    b(17, ['Step 2', 'Open Purchase and create a new supplier invoice.'],
      `__t.nav('Purchase')`),
    b(20, null, `__t.click('New Purchase')`),
    b(22, ['Step 2', 'Choose the supplier.'], `await __t.pickAuto('supplier', 'Mahavir')`),
    b(26, ['Step 3', 'Select the loose item. The “Loose qty+wt” badge confirms the correct stock treatment.'],
      `const row=__t.gridRow(0,0); const ins=row.querySelectorAll('input'); await __t.typeInto(ins[0], 'Gold Fuli (Loose)', 65); await __t.wait(700); __t.glow('.grid-edit tbody tr:first-child')`),
    b(31, ['Step 3', 'Enter 100 pieces and 50 grams on the same purchase line.'],
      `const row=__t.gridRow(0,0); const ins=row.querySelectorAll('input'); await __t.typeInto(ins[1], '100', 100); await __t.typeInto(ins[2], '50', 120)`),
    b(36, ['Step 3', 'Enter the purchase rate. Amount, net weight and fine weight calculate automatically.'],
      `const row=__t.gridRow(0,0); const ins=row.querySelectorAll('input'); await __t.typeInto(ins[9], '62000', 90)`),
    b(41, ['Step 4', 'Save the purchase. Both the quantity and weight will go into loose stock.'],
      `__t.scrollTo(1); __t.highlight('.sticky-actions .btn-primary')`),
    b(44, null, `__t.click('Save Purchase')`),
    b(48, ['Done', 'Back in Item Creation, stock now shows 50.000 g and 100 pcs together.'],
      `__t.nav('Item Creation'); await __t.wait(1200); await __t.search('Gold Fuli'); await __t.wait(700); __t.glowRow('Gold Fuli')`),
  ],
}]

module.exports = { scenes, parts: { 1: ['loose-purchase'] }, seedMore, printPreview: false }
