# 18 — Workflow simplification

Agent 16 · Source audit · 2026-11-30. Read `audit/00-app-map.md`, `audit/05-ux-quick-wins.md` and shared rules. No runtime test or database access. The app is Electron, React and SQLite. This audit favors fewer handoffs, not visual redesign.

## Counting method

One interaction is a button/Enter activation, a completed field value, or an autocomplete selection; query plus selection counts two. A scan including its terminating Enter counts one. Navigation to the named starting page, individual characters, Tab movements, reading and OS print dialogs are excluded. Counts are for the explicitly described example, with existing masters and successful saves; defaults do not count as edits. Screen/modal transitions are noted. Proposed counts are targets, not measurements. A count marked **Blocked** could not be established reliably from the inspected source and requires runtime validation; it is not a zero. Permission checks, separate approvals, physical counts and custody confirmation must remain.

## SIMP-01 — Carry transaction context across sale and purchase

**Agent:** 16. **Module:** Sales, Purchase, Returns. **Roles:** counter and purchasing. **Severity:** P2. **Status:** Verified-source for cited controls; proposed flows Recommendation. **Description / actual:** Invoice, URD, purchase and return forms contain existing defaults and linked actions, but context is not uniformly carried between tasks. **Repro:** follow the named example paths below. **Expected:** source document and validated defaults follow the action. **Evidence and root cause:** separate forms and state, cited below. **Impact:** repeated lookup and risk of selecting a different item or rate. **Fix:** contextual actions with source IDs and a review before posting. **Simpler alternative:** deep-link into the existing form. **Effort:** M–L. **Dependencies:** UX-01/UX-02 rate labels and rate board, UX-04 payment clarification. **Regression:** compare stock, GST, ledger, URD, payments and partial-return results; prevent duplicate posting.

| Workflow / example | Current steps (n) | Proposed (n) | Reduction | file:line | effort | risk |
|---|---|---|---|---|---|---|
| Counter sale with one tag, saved customer, one old-gold line; enter name, gross, net, purity, rate and payment | 10: customer query and pick (2), scan (1), five URD fields (5), payment (1), save (1); one screen | 8: propose net=gross only when no deductions; suggest reviewed daily rate | 2 / 20% | `src/pages/SalesInvoice.tsx:643`, `:878`, `:887`, `:990`, `:1281` | M | High: confirm assay, actual net and rate. Rate-board work is UX-02. |
| Loose item sale | **Blocked:** fields and defaults depend on stock mode and picker behavior | Target: select loose item, enter weight and quantity where required, review price, save | Blocked | `src/pages/SalesInvoice.tsx:743`, `:1480`; `src/pages/Items.tsx:211` | M | High: quantity and weight availability must both be correct. |
| Supplier purchase, one line: supplier and item query/pick, gross, purity, rate, save | 8: 2+2+1+1+1+1; New from register adds one | 7 if group purity is suggested and reviewed | 1 / 12.5% | `src/pages/Purchase.tsx:108`, `:482`, `:561`, `:567`, `:572`, `:917`; `src/pages/Items.tsx:197` | M | High: supplier purity can differ. Existing Save & Tag is at `Purchase.tsx:913`. |
| Return/exchange against an original bill | **Blocked:** selectable lines and refund conditions vary; Sales Register already links return | Target: return from bill with party and selected original lines; offer a separate linked new sale after return | Blocked | `src/pages/SalesList.tsx:98`; `src/pages/Returns.tsx:211`, `:219`, `:239`, `:256`, `:309` | M | High: partial return, tax, refund and stock re-entry; do not assume atomic exchange. |

## SIMP-02 — Link workshop and order handoffs

**Agent:** 16. **Module:** Job Work and Orders. **Roles:** counter, workshop, inventory. **Severity:** P2. **Status:** Verified-source; targets Recommendation. **Description / actual:** Issue and receive use separate forms after karigar selection; order status actions are in the editor. **Repro:** issue metal and later receive it; book an order with advance and progress its status. **Expected:** start receipt from its issue and delivery from its order. **Evidence:** `src/pages/JobWork.tsx:61`, `:115`, `:274`; `src/pages/Orders.tsx:374`, `:389`, `:395`. **Root cause:** separate form state. **Impact:** re-identification of jobs and possible wrong attribution. **Fix:** issue-row Receive with source ID; order-row next action carrying advance. **Alternative:** deep-link existing forms. **Effort:** M–L. **Dependencies:** verify partial-receipt linking and UX-10 karigar picker. **Regression:** multiple partial receives, similar issues, wastage, TDS, advance ledger and conversion idempotency.

| Workflow / example | Current steps (n) | Proposed (n) | Reduction | file:line | effort | risk |
|---|---|---|---|---|---|---|
| Issue then receive, selected karigar; each form enters item, gross, purity and saves | 10: each modal open + item + gross + purity + save = 5 | 9: issue 5; receive from issue row + gross + purity + save = 4 | 1 / 10% | `src/pages/JobWork.tsx:61`, `:115`, `:274`, `:288`, `:300` | M | High: never default actual received weight to issued weight; support split jobs. |
| Order with advance through delivery | **Blocked:** exact status and conversion interactions depend on persisted status; source inspection alone did not establish full count | Target: book customer/item/due date/advance; row next action; convert to reviewed invoice carrying advance | Blocked | `src/pages/Orders.tsx:235`, `:254`, `:279`, `:374`, `:389`, `:395` | L | High: advance, stock and status cannot post twice. |

## SIMP-03 — Act from account tables

**Agent:** 16. **Module:** Receipts, schemes, gold loans. **Roles:** cashier and loan officer. **Severity:** P2. **Status:** Verified-source; renewal Blocked. **Description / actual:** Receipt needs party lookup, GSS instalment is reached from member detail, and loan repayment and release are separate actions. **Repro:** select an account in each register and perform its action. **Expected:** selected account follows the action. **Evidence:** `src/pages/Receipts.tsx:183`, `:209`; `src/pages/Schemes.tsx:539`, `:591`; `src/pages/GoldLoans.tsx:52`, `:111`. **Root cause:** dialogs are entered without row context. **Impact:** extra lookup and possible account-selection error. **Fix:** row actions, retaining payment review and separate custody confirmation. **Alternative:** preselect account in existing modal. **Effort:** M. **Dependencies:** UX-01/02 for rate units and rate board; quote and permissions. **Regression:** correct account and due period, payment reference, backdated interest, partial settlement, packet identity and authorization.

| Workflow / example | Current steps (n) | Proposed (n) | Reduction | file:line | effort | risk |
|---|---|---|---|---|---|---|
| Cash receipt for known customer from receipt register | 5: New, customer query + pick, amount, Save; modal | 3 from customer/ledger row: Receive, amount, Save | 2 / 40% | `src/pages/Receipts.tsx:62`, `:209`, `:230`, `:237`, `:184` | M | Medium: preserve party, account and payment allocation. |
| Cash GSS instalment for known member, default amount/date/mode | 3: open member, Receive on due row, confirm; detail + modal | 2: member-row Receive, confirm prefilled amount and period | 1 / 33% | `src/pages/Schemes.tsx:161`, `:539`, `:591`, `:620` | M | High: weighted scheme additionally needs confirmed daily rate. |
| Open loan for saved customer; enter packet, articles, KYC ref, gross, purity, market rate and principal | 11: New, customer query/pick, seven values, Create | 10 if reviewed daily rate is supplied | 1 / 9.1% | `src/pages/GoldLoans.tsx:41`, `:69`, `:72`, `:81`, `:85`, `:89`, `:94` | M | High: preserve valuation, LTV, KYC and rate units; net and maturity already calculated. |
| Renew loan | **Blocked:** no renewal action found in `GoldLoans.tsx`; no current count | Define renewal and backend support before designing shortcut | Blocked | `src/pages/GoldLoans.tsx:107` | L | High: interest accrual, custody and linked contract. |
| Fully repay then release, cash, default full amount and recipient | 5: open row, repayment, confirm, release, confirm hand-over; detail + two modals | 4: repayment row action, confirm, then separate release confirmation | 1 / 20% | `src/pages/GoldLoans.tsx:52`, `:111`, `:126`, `:138` | M | High: never automatically release; retain identity and settlement checks. |

## SIMP-04 — Shorten handoffs around controlled work

**Agent:** 16. **Module:** stock verification, closing, item/tagging, backup. **Roles:** stock staff, owner, admin. **Severity:** P2. **Status:** Verified-source; targets Recommendation. **Description / actual:** Controls already include staged approvals and useful defaults. **Repro:** perform each example below. **Expected:** retain context without bypassing checks. **Evidence:** cited by row. **Root cause:** separate screens and staged actions. **Impact:** navigation and context re-entry. **Fix:** focused row actions and Save & next; preserve all checkpoints. **Alternative:** preselect values in existing page. **Effort:** M–L. **Dependencies:** UX-13 item field overlap, UX-25 keyboard, UX-18 tag default reset; permissions and backup policy. **Regression:** variance and stale close, separate approver, stock modes, HUID, throwaway-database backup restore, interrupted save.

| Workflow / example | Current steps (n) | Proposed (n) | Reduction | file:line | effort | risk |
|---|---|---|---|---|---|---|
| Stock verification, all stock, one tag, submit, approve, close | 5: Start, scan+Enter, Submit, Approve, Close | 5: same controls; remember scope only after explicit selection | 0 / 0% | `src/pages/StockCheck.tsx:95`, `:99`, `:219`, `:227`, `:239`, `:241` | S | High: separate control states are intentional. |
| Daily closing, one denomination count, no settlement matching | 5: Open Day, denomination, Save Count, Submit, approve confirmation | 4: Open, denomination, Save & Submit, separate approval | 1 / 20% | `src/pages/DailyClosing.tsx:55`, `:144`, `:151`, `:198`, `:205`, `:315` | M | High: save must succeed and stale checks pass before submit. |
| New tagged item then one tag | **Blocked:** stock mode, source, defaults and row validation change count | Target: Save & Tag passes item ID into existing tag page; retain source and HUID | Blocked | `src/pages/Items.tsx:181`, `:211`, `:236`; `src/pages/TagStock.tsx:399`, `:409`, `:563`, `:624` | M | High: wrong source or stale cost/purity; see UX-18. |
| Local backup | **Blocked:** destination and OS dialog interactions vary | Target: Create backup with configured destination and visible success/location; retain Save As and restore inspection | Blocked | `src/pages/Settings.tsx:511`, `:524`, `:603` | M | High: report success only after durable file; avoid overwrite. |

## SIMP-05 — Consolidate entry points, preserve distinct records

**Agent:** 16. **Module:** navigation and packaging. **Roles:** all users and maintainers. **Severity:** P3. **Status:** Verified-source. **Repro:** inspect the routes and each module. **Expected:** a discoverable task home with distinct accounting and custody states. **Actual / evidence:**

- Dashboard uses `Dashboard` at `src/App.tsx:334`; DashboardV2 is imported but not rendered. UX-03 and UX-21 already document defects. Maintain one after its data, routes and crash are fixed and validated; do not switch blindly.
- Catalogue manages categories, aliases and item merges (`src/pages/Catalogue.tsx:130`, `:184`, `:247`); Reservations/Memos manage holds and custody with fulfil, return, sold and acquired actions (`src/pages/ReservationsMemos.tsx:131`, `:170`, `:191`, `:233`). Group links near stock; do not merge their data models. Postpone prominent catalogue cleanup for shops that do not need it while keeping records accessible.
- Refining records refinery, direction, weight and charges (`src/pages/Refining.tsx:198`, `:243`, `:308`); Old Gold records customer purchases and payment (`src/pages/OldGold.tsx:393`, `:455`, `:499`). Link a selected old-gold batch to refining only after traceability is verified; do not merge or remove either.
- `package.json:6` selects `electron/main.cjs`; a root `main.cjs` also exists. Mark the root copy obsolete and remove only after checking scripts, documentation and external packaging. This is maintenance, not an interaction saving.

**Root cause:** historical surfaces and task-specific records. **Business/user impact:** more places to search; premature deletion can lose essential workflows. **Fix / alternative:** group links and add contextual actions; postpone deletion pending dependency evidence. **Effort:** M. **Dependencies:** UX-03/21, custody and refinery rules. **Regression:** route smoke test, packaged launch, aliases, hold/custody transitions and refining reconciliation.

## Downstream-field check and defaults

Search for `manual_no` and `narration` in `electron/api.cjs` shows they are saved; `manual_no` is also posted to ledger entries (`electron/api.cjs:1553`, `:2531`, `:2842`, `:2882`, `:3175`). HSN is described as printed on the invoice (`src/pages/Items.tsx:236`). Optional remarks, UTR, HUID, tax and identity can matter for reconciliation or compliance. No field is proposed for schema deletion without a complete downstream read, print, export and migration audit. Place infrequent fields in discoverable optional details while preserving values.

Next numbers already appear read-only on purchase and order (`src/pages/Purchase.tsx:498`, `src/pages/Orders.tsx:249`), so do not count that as a new saving. Item group supplies default purity (`src/pages/Items.tsx:197`); tagging already shows a making-master source (`src/pages/TagStock.tsx:567`). Extend only where missing, show the source and allow intentional override. Suggest HSN only from a verified mapping. Derive GST state from verified company and customer records, surface missing/conflicting state and test intra/inter-state GST. Remember benign filters and printer choices per user; never silently reuse customer, weight, HUID, rate or payment. Keyboard work depends on UX-25 and must avoid existing Tab interception.

## Severity-sorted summary

| ID | Severity | Status | Finding | Effort |
|---|---|---|---|---|
| SIMP-01 | P2 | Verified-source / Recommendation | Preserve transaction context across sales, purchasing and returns | M–L |
| SIMP-02 | P2 | Verified-source / Recommendation | Link issue to receipt and order to delivery | M–L |
| SIMP-03 | P2 | Verified-source; renewal Blocked | Act from account rows while preserving controls | M |
| SIMP-04 | P2 | Verified-source; some counts Blocked | Streamline stock, close, tagging and backup handoffs | M–L |
| SIMP-05 | P3 | Verified-source | Consolidate entry points while preserving distinct records | M |
