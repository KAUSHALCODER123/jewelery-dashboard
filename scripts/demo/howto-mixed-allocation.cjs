const b = (at, cap, js) => ({ at, cap, js })
function seedMore(api, _S, ids) {
  const group = api.itemGroup.list().find(g => g.id === ids.g22Id)
  for (const name of ['Demo Mani', 'Demo Fuli']) api.item.save({
    name, item_type_id: group.item_type_id, item_group_id: group.id,
    design_id: null, weight_mode: 'WEIGHT', stock_mode: 'LOOSE_WT',
    uom: 'GRAM', hsn: '7113', image: '',
  })
  return {}
}
const scenes = [{ id: 'mixed-allocation', num: 'Quick Guide', title: 'Split a Mixed Purchase',
  sub: '500 g total → 100 g Mani + 100 g Fuli + 300 g for tagging', hold: 5,
  beats: [
    b(0, ['Step 1', 'Open Purchase and start a new supplier invoice.'], `__t.nav('Purchase')`),
    b(2, null, `__t.click('New Purchase')`),
    b(4, null, `await __t.pickAuto('supplier', 'Mahavir')`),
    b(7, ['Step 2', 'Choose Mixed / Misc. Metal and enter the full 500 gram lot.'], `__t.click('Mixed / Misc. Metal')`),
    b(10, null, `const ins=__t.gridRow(0,0).querySelectorAll('input'); await __t.typeInto(ins[2],'500',80); await __t.typeInto(ins[6],'91.6',65); await __t.typeInto(ins[9],'62000',65)`),
    b(16, ['Step 3', 'Under Split mixed metal into loose items, click Add loose item.'], `__t.click('Add loose item')`),
    b(19, ['Step 3', 'Select Mani and allocate 100 grams from the same lot.'], `const e=[...document.querySelectorAll('select')].find(s=>[...s.options].some(o=>o.textContent==='Demo Mani')); __t.into(e); __t.setSelect(e,[...e.options].find(o=>o.textContent==='Demo Mani').value); await __t.typeInto(e.parentElement.querySelector('input'),'100',90)`),
    b(24, ['Step 4', 'Add Fuli and allocate another 100 grams.'], `__t.click('Add loose item')`),
    b(27, null, `const ss=[...document.querySelectorAll('select')].filter(s=>[...s.options].some(o=>o.textContent==='Demo Fuli')); const e=ss[ss.length-1]; __t.into(e); __t.setSelect(e,[...e.options].find(o=>o.textContent==='Demo Fuli').value); await __t.typeInto(e.parentElement.querySelector('input'),'100',90)`),
    b(32, ['Check the split', '200 grams is allocated to loose items. 300 grams remains for tagging.'], `const e=[...document.querySelectorAll('div')].find(e=>e.textContent==='Split mixed metal into loose items'); __t.into(e)`),
    b(37, ['Step 5', 'Save Purchase to post the allocated grams to each item’s stock.'], `__t.scrollTo(1); __t.click('Save Purchase')`),
    b(42, ['Done', 'Item Creation shows the saved Mani and Fuli weight balances.'], `__t.nav('Item Creation'); await __t.search('Demo');`),
  ] }]
module.exports = { scenes, parts: { 1: ['mixed-allocation'] }, seedMore, printPreview: false }
