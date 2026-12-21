# Sellers' Goods — design (approved 2026-12-22)

**Why.** Other jewellers take pieces from the shop, sell them in their own shops
and return what does not sell. The shop must always know who holds what, and
nothing may be lost or left unbilled.

**Approaches.**
1. *Own slip with many pieces, settled by the sales bill* — picked. One signed slip
   per hand-over, and "sold" is a fact taken from a saved bill.
2. Extend the one-piece approval memo. Its "Sold" only closes the memo and puts the
   piece back on sale; one memo per piece and a typed name give no account.
3. Treat each seller as a branch. Stock transfers have no price, dues or return date.

**Rules.**
- A slip is for a saved party, with many tagged pieces and an optional return date.
  Weights are copied onto the slip, since that is what the seller signs.
- A piece on a slip stays the shop's stock (`IN_STOCK`) under a `SELLER` hold.
- Each piece is `OUT`, `RETURNED` or `SOLD`. Only saving a sales bill to the same
  seller sets `SOLD`. Editing the piece off that bill, or deleting the bill, puts it
  back to `OUT`. A bill to anyone else is refused.
- Price is settled when the seller reports the sale: the bill opens with that day's rate.
- Money due is the party's normal khata balance.
- A stock count does not expect pieces that are out with a seller.

**Not included.** Loose items sold by weight, goods the shop takes from other sellers,
and any change to existing memos.

**Test.** `test/seller-goods.cjs` (rules) and `test/seller-goods-ui.cjs` (screens).
