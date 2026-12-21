/** Short, silent how-to: buy one mixed metal lot, then split it into actual tags. */
const b = (at, cap, js) => ({ at, cap, js })

function seedMore(api, _S, ids) {
  const group = api.itemGroup.list().find((g) => g.id === ids.g22Id)
  const pendantId = api.item.save({
    name: 'Mixed Lot Pendant', tag_prefix: 'MLP',
    item_type_id: group.item_type_id, item_group_id: group.id,
    design_id: null, weight_mode: 'WEIGHT', stock_mode: 'TAG',
    uom: 'GRAM', hsn: '7113', image: '',
  })
  return { pendantId }
}

const scenes = [{
  id: 'mixed-purchase', num: 'Quick Guide', title: 'Mixed Metal Purchase',
  sub: 'Buy one assorted lot now — divide it into actual items later', hold: 6,
  beats: [
    b(0, ['Step 1', 'Open Purchase and create one supplier invoice for the whole assorted lot.'],
      `__t.nav('Purchase')`),
    b(3, null, `__t.click('New Purchase')`),
    b(5, ['Step 1', 'Choose the supplier and confirm the metal.'],
      `await __t.pickAuto('supplier', 'Mahavir')`),
    b(9, ['Step 2', 'Click “Mixed / Misc. Metal” — no fake item master is needed.'],
      `__t.click('Mixed / Misc. Metal')`),
    b(13, ['Step 2', 'The “Mixed · tag later” badge confirms this lot will be divided later.'],
      `__t.glow('.grid-edit tbody tr:first-child')`),
    b(17, ['Step 2', 'Enter the lot total: 10 pieces, 100 grams, purity and purchase rate.'],
      `const row=__t.gridRow(0,0); const ins=row.querySelectorAll('input'); await __t.typeInto(ins[1],'10',100); await __t.typeInto(ins[2],'100',90); await __t.typeInto(ins[6],'91.6',90); await __t.typeInto(ins[9],'62000',75)`),
    b(26, ['Step 3', 'Save & Make Labels sends this exact purchase to Tag & Barcode.'],
      `__t.scrollTo(1); __t.highlight('.sticky-actions button')`),
    b(29, null, `__t.click('Save & Make Labels')`),
    b(34, ['Step 4', 'Choose the first actual item — here, Ring — from the same mixed purchase.'],
      `__t.selectLabel('Select Item','%RING%')`),
    b(39, ['Step 4', 'Enter the first piece weight. The purchase shows what will remain.'],
      `const row=__t.gridRow(0,0); const ins=row.querySelectorAll('input'); await __t.typeInto(ins[0],'40',100); __t.glow('[aria-label$="loose metal balance"], .card-body > .row.wrap')`),
    b(45, ['Step 4', 'Convert the first 40 grams into a Ring tag.'],
      `__t.click('Convert 1 tag')`),
    b(50, ['Step 5', 'Select another real item from the same purchase — a Pendant.'],
      `__t.selectLabel('Select Item','%PENDANT%')`),
    b(55, ['Step 5', 'Enter the remaining 60 grams and convert it too.'],
      `const row=__t.gridRow(0,0); const ins=row.querySelectorAll('input'); await __t.typeInto(ins[0],'60',100)`),
    b(60, null, `__t.click('Convert 1 tag')`),
    b(65, ['Done', 'The 100-gram mixed purchase is now split into Ring and Pendant tags and shows fully tallied.'],
      `__t.into('.card-body'); __t.highlight('.card-body > .row.wrap')`),
  ],
}]

module.exports = { scenes, parts: { 1: ['mixed-purchase'] }, seedMore, printPreview: false }
