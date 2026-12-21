# RFID alongside barcodes — design (approved 2026-12-22)

**Why:** count a tray in seconds instead of scanning each piece. Barcodes and labels stay as they are.

**Approach picked:** link each chip's own number to a piece; accept readers that type like a keyboard, and files saved by handhelds.
Considered: direct links to fixed/tray readers (fastest, but per-brand work and no hardware to test on); writing tag numbers onto chips (needs a writer and per-brand support).

**Rules**
- Settings → RFID switch (`rfid_enabled`), off by default. Off = no visible or lookup change anywhere.
- A chip is linked to at most one piece (`tag_stock.rfid`). It may move to another piece only once the old one is SOLD or MELTED.
- A barcode tag number is refused as a chip number. Replacing or unlinking a chip needs `edit_saved`; every link change is audited.
- Wherever a tag number is looked up, a linked chip number finds the same piece. The barcode always wins.
- Stock count: many codes at once, barcode and RFID mixed. Repeats are ignored, unknown chips listed once.
- A missing piece without a chip is marked "No RFID", so nobody takes it for lost.

**Not included:** door gates, writing chips, printing RFID labels, direct fixed-reader connection.
**Left to the shop:** a trial with a real reader, set to press Enter after each tag.
