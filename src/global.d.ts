declare global {
  type DashboardRole = 'owner' | 'manager' | 'staff'
  interface TallyConnection { host: string; port: number | string; company: string }
  interface TallyExportOptions {
    from: string; to: string; include?: string[]; ledgerMap?: Record<string, string>
    connection?: Partial<TallyConnection>; openingBalances?: boolean
  }
  interface DashboardRate { item_group_id: number; group_name: string; purity: number; metal: string; rate_per_gm: number | null; latest_rate?: number | null; latest_date?: string | null }
  interface DashboardRates { date: string; rates: DashboardRate[]; missing: boolean }
  interface DashboardSummary {
    date: string; role: DashboardRole
    sales: { today: { gross: number; returns: number; net: number; bills: number; estimates: number }; month: { gross: number; returns: number; net: number; bills: number } }
    collected: { cash: number; upi: number; card: number; cheque: number; neft: number; other: number; total: number; orderAdvance: number }
    oldGold: { fineToday: number; amountToday: number }
    stock: { metal: string; pieces: number; grossWt: number; fineWt: number; heldPieces: number; heldFineWt: number; looseFineWt: number; costValue?: number; bhavValue?: number | null }[]
    rates: DashboardRates
    health: { lastLocalBackup: string | null; lastDriveBackup: string | null; defaultPassword: boolean; unclosedDays: number } | null
  }
  interface DashboardAttention { items: { key: string; label: string; count: number; route: string; params: Record<string, unknown> }[] }
  interface DashboardLeakage {
    date: string; edits: { at: string; user: string; doc: string; before: unknown; after: unknown }[]
    deletes: { at: string; user: string; doc: string; before: unknown; after: unknown }[]
    bigDiscounts: { bill_no: string; user: string; discount: number; pct: number }[]
    returns: { count: number; amount: number; unlinked: number }; refunds: number; cashVariance: number | null
  }
  interface DashboardAgeing { buckets: { label: string; pieces: number; fineWt: number; costValue: number }[]; oldest: { tag: string; item_name: string; days: number; fineWt: number; costValue: number }[] }

  type WaAudience = 'ALL' | 'AREA' | 'BIRTHDAY_MONTH' | 'ANNIV_MONTH' | 'PICK'
  interface WaFilter { audience: WaAudience; area?: string; partyIds?: number[] }
  interface WaSettings { configured: boolean; phoneNumberId: string; templateName: string; lang: string; apiVersion: string; tokenSaved: boolean }
  interface WaImage { path: string; name: string; dataUrl: string }
  interface WaStatus { id: number; status: 'SENDING' | 'DONE' | 'STOPPED' | 'PAUSED' | 'ARCHIVED'; total: number; sent: number; failed: number; pending: number; unknown: number; skipped: number; error?: string; recipients: { id: number; name: string; phone: string; status: 'PENDING' | 'SENDING' | 'ACCEPTED' | 'FAILED' | 'UNKNOWN' | 'SKIPPED' | 'OPTED_OUT'; error?: string; next?: string }[] }
  interface WaHistory { id: number; created_at: string; message: string; image_name: string; total: number; sent: number; failed: number; status: string }
  interface Window {
    api: {
      /** Set only in the hosted app. */
      cloud?: true
      /** Hosted app only: bills sent from tablets to the counter's printer. */
      counter: {
        send(p: { title: string; html: string }): Promise<{ id: number }>
        take(p: { station: string }): Promise<{ id: number; title: string; html: string; sent_by: string } | null>
        done(p: { id: number }): Promise<boolean>
        again(p: { id: number }): Promise<boolean>
        list(): Promise<{ id: number; title: string; sent_by: string; sent_at: string; state: 'WAITING' | 'PRINTING' | 'PRINTED'; can_print: number; stuck: number }[]>
      }
      photo: {
        add(p: { ownerType: string; ownerId: number; source: 'file' | 'camera'; dataUrl?: string }): Promise<number | null>
        list(p: { ownerType: string; ownerId: number }): Promise<{ id: number; thumb: string }[]>
        firstThumbs(p: { ownerType: string; ownerIds: number[] }): Promise<{ ownerId: number; id: number; thumb: string }[]>
        get(p: { id: number }): Promise<string>
        remove(p: { id: number }): Promise<number>
      }
      waBroadcast?: {
        ready(): Promise<{ configured: boolean }>
        settings(): Promise<WaSettings>
        saveSettings(p: { phoneNumberId: string; templateName: string; lang: string; apiVersion: string; token?: string }): Promise<WaSettings>
        test(p: { mobile: string; imagePath: string; message: string }): Promise<{ ok: true; messageId: string }>
        preview(p: WaFilter): Promise<{ count: number; customers: { id: number; name: string; phone: string }[]; skippedNoConsent: number; skippedNoPhone: number; skippedDuplicate: number }>
        setConsent(p: { partyIds: number[]; value: 0 | 1 }): Promise<{ updated: number }>
        start(p: { imagePath: string; message: string; recipients: { id: number; phone: string }[]; clientKey: string }): Promise<{ broadcastId: number }>
        status(p: { broadcastId: number }): Promise<WaStatus>
        retryFailed(p: { broadcastId: number }): Promise<{ broadcastId: number }>
        resendUnknown(p: { broadcastId: number; recipientIds: number[] }): Promise<{ broadcastId: number }>
        resume(p: { broadcastId: number }): Promise<{ broadcastId: number }>
        list(): Promise<WaHistory[]>
        pickImage(): Promise<WaImage | null>
      }
      dashboard: {
        summary(): Promise<DashboardSummary>
        attention(): Promise<DashboardAttention>
        leakage(): Promise<DashboardLeakage>
        ageing(): Promise<DashboardAgeing>
      }
      metalRate: {
        today(): Promise<DashboardRates>
        save(p: { date?: string; rates: { item_group_id: number; rate_per_gm: number }[] }): Promise<unknown>
        history(p: { item_group_id: number; days?: number }): Promise<DashboardRate[]>
      }
      auth: {
        status(): Promise<{ user: any; userCount: number; defaultPassword: boolean }>
        login(p: { shop?: string; username: string; password: string }): Promise<any>
        logout(): Promise<boolean>
        list(): Promise<any[]>
        addUser(p: any): Promise<any>
        setActive(p: any): Promise<boolean>
        setRole(p: any): Promise<boolean>
        changePassword(p: any): Promise<boolean>
        resetPassword(p: any): Promise<boolean>
        removeUser(p: any): Promise<boolean>
        permissions(): Promise<Record<string, boolean> & { role: string | null }>
      }
      company: { read(): Promise<any>; save(p: any): Promise<any> }
      settings: {
        all(): Promise<Record<string, string>>
        set(p: any): Promise<boolean>
        savePrint(p: Record<string, string>): Promise<boolean>
      }
      taxExport: {
        tallyConfig(): Promise<{ fields: { id: string; label: string }[]; ledgerMap: Record<string, string>; connection: TallyConnection }>
        tally(p: TallyExportOptions): Promise<{ saved: boolean; count?: number }>
        tallyCompanies(p: { connection: Partial<TallyConnection> }): Promise<string[]>
        tallySend(p: TallyExportOptions): Promise<{
          company: string; total: number; sent: number; stopped: string
          failed: { document: string; message: string }[]
        }>
        gstr1Preview(p: { month: number; year: number }): Promise<{
          review: string
          problems: { code: string; document?: string; message: string; blocking: boolean }[]
        }>
        gstr1(p: { month: number; year: number; review: string }): Promise<{ saved: boolean }>
      }

      itemType: { list(): Promise<any[]>; save(p: any): Promise<any>; remove(p: any): Promise<any> }
      itemGroup: { list(): Promise<any[]>; save(p: any): Promise<any>; remove(p: any): Promise<any> }
      design: { list(): Promise<any[]>; save(p: any): Promise<any>; remove(p: any): Promise<any> }
      item: {
        page(p?: any): Promise<any>
        list(p?: any): Promise<any[]>
        save(p: any): Promise<any>
        remove(p: any): Promise<any>
        blockers(p: any): Promise<{ id: number; name: string; blocked: boolean; message: string }>
      }
      rateMaster: {
        list(p?: any): Promise<any[]>
        save(p: any): Promise<any>
        remove(p: any): Promise<any>
        resolve(p: any): Promise<any>
      }
      gridPref: {
        read(p: any): Promise<any[]>
        save(p: any): Promise<any>
        reset(p: any): Promise<any>
        all(): Promise<any[]>
      }
      branch: {
        list(): Promise<any[]>
        save(p: any): Promise<any>
        remove(p: any): Promise<any>
        stock(): Promise<any[]>
      }
      stockTransfer: {
        list(p?: any): Promise<any[]>
        read(p: any): Promise<any>
        save(p: any): Promise<any>
        remove(p: any): Promise<any>
      }

      tagStock: {
        page(p?: any): Promise<any>
        facets(keys?: string[]): Promise<Record<string, string[]>>
        list(p?: any): Promise<any[]>
        nextTag(p: any): Promise<string>
        saveBatch(p: any): Promise<any>
        updateRows(p: any): Promise<any>
        remove(p: any): Promise<any>
        findByTag(p: any): Promise<any>
        search(p: any): Promise<any[]>
        searchPaged(p: any): Promise<any>
        exact(p: any): Promise<any[]>
        markPrinted(p: any): Promise<any>
        clearPrinted(p: any): Promise<any>
        rfidCheck(p: any): Promise<{ code: string; valid: boolean; piece: any }>
        linkRfid(p: any): Promise<{ id: number; tag: string; rfid: string }>
        unlinkRfid(p: any): Promise<any>
      }
      looseStock: {
        summary(p?: any): Promise<any>
        ledger(p?: any): Promise<any[]>
        convert(p: any): Promise<any>
        opening(p: any): Promise<any>
        openingBalances(): Promise<any[]>
      }
      looseItem: {
        balances(p?: any): Promise<any[]>
        ledger(p: any): Promise<any[]>
        opening(p: any): Promise<any>
        adjust(p: any): Promise<any>
        clearMovement(p: any): Promise<any>
      }
      party: {
        list(p?: any): Promise<any[]>
        read(p: any): Promise<any>
        balance(p: any): Promise<{ balance: number }>
        metalBalance(p: any): Promise<{ balance: number; metal: string }>
        loyaltyBalance(p: any): Promise<{ balance: number; enabled: boolean }>
        save(p: any): Promise<any>
        remove(p: any): Promise<any>
      }
      account: { list(): Promise<any[]>; save(p: any): Promise<any>; nextCode(): Promise<string> }
      series: { list(p?: any): Promise<any[]>; peek(p: any): Promise<string>; save(p: any): Promise<any> }
      locks: { check(p: { kind: string; id: number }): Promise<{ editable: boolean; reason: string }> }

      sale: {
        list(p?: any): Promise<any[]>
        page(p?: any): Promise<any>
        read(p: any): Promise<any>
        save(p: any): Promise<any>
        remove(p: any): Promise<any>
        forPrint(p: any): Promise<any>
      }
      urd: {
        list(p?: any): Promise<any[]>
        page(p?: any): Promise<any>
        read(p: any): Promise<any>
        save(p: any): Promise<any>
        remove(p: any): Promise<any>
        forPrint(p: any): Promise<any>
      }
      purchase: {
        list(p?: any): Promise<any[]>
        page(p?: any): Promise<any>
        read(p: any): Promise<any>
        save(p: any): Promise<any>
        remove(p: any): Promise<any>
        tally(p: any): Promise<any>
        openForTagging(p?: any): Promise<any[]>
        markTallied(p: { id: number; tallied?: boolean }): Promise<any>
        /** Everything the purchase-bill print template needs, from the saved row. */
        forPrint(p: { id: number }): Promise<any>
      }
      refinery: {
        list(p?: any): Promise<any[]>
        page(p?: any): Promise<any>
        read(p: any): Promise<any>
        save(p: any): Promise<any>
        remove(p: any): Promise<any>
      }
      order: {
        list(p?: any): Promise<any[]>
        page(p?: any): Promise<any>
        read(p: any): Promise<any>
        save(p: any): Promise<any>
        setStatus(p: any): Promise<any>
        remove(p: any): Promise<any>
        toInvoice(p: any): Promise<any>
      }
      voucher: { list(p?: any): Promise<any[]>; page(p?: any): Promise<any>; save(p: any): Promise<any>; remove(p: any): Promise<any>; forPrint(p: { id: number }): Promise<any> }
      rawPrint: {
        printers(): Promise<string[]>
        tags(p: { tagIds: number[]; copies: number }): Promise<{ marked: number; at: string }>
        testTag(p: Record<string, string>): Promise<void>
      }
      karagir: {
        ledger(p?: any): Promise<any>
        issue(p: any): Promise<any>
        receive(p: any): Promise<any>
        removeIssue(p: any): Promise<any>
        removeReceive(p: any): Promise<any>
      }
      saleReturn: {
        list(p?: any): Promise<any[]>
        page(p?: any): Promise<any>
        read(p: any): Promise<any>
        quote(p: any): Promise<any>
        save(p: any): Promise<any>
        remove(p: any): Promise<any>
      }
      purchaseReturn: {
        list(p?: any): Promise<any[]>
        page(p?: any): Promise<any>
        read(p: any): Promise<any>
        quote(p: any): Promise<any>
        save(p: any): Promise<any>
        reconcilePlan(p: any): Promise<any>
        reconcile(p: any): Promise<any>
        remove(p: any): Promise<any>
      }
      stockSettlement: {
        list(p?: any): Promise<any[]>
        page(p?: any): Promise<any>
        read(p: any): Promise<any>
        save(p: any): Promise<any>
        remove(p: any): Promise<any>
      }

      gss: {
        schemes(): Promise<any[]>
        saveScheme(p: any): Promise<any>
        removeScheme(p: any): Promise<any>
        types(): Promise<string[]>
        merge(p: any): Promise<any>
        accounts(p?: any): Promise<any[]>
        readAccount(p: any): Promise<any>
        assign(p: any): Promise<any>
        balance(p: any): Promise<any>
        receive(p: any): Promise<any>
        unreceive(p: any): Promise<any>
        closeAccount(p: any): Promise<any>
        removeAccount(p: any): Promise<any>
      }
      goldLoans: {
        list(p?: any): Promise<any[]>
        read(p: { id: number; as_of?: string }): Promise<any>
        create(p: any): Promise<{ id: number; loan_no: string }>
        quote(p: { id: number; as_of?: string }): Promise<any>
        receive(p: any): Promise<any>
        close(p: any): Promise<boolean>
      }
      staff: {
        list(p?: any): Promise<any[]>
        save(p: any): Promise<{ id: number; staff_code: string }>
        attendanceDay(p: { date: string }): Promise<any[]>
        markAttendance(p: any): Promise<boolean>
        payrollPreview(p: { month: string }): Promise<any[]>
        savePayroll(p: any): Promise<any>
        payPayroll(p: any): Promise<any>
      }
      reports: {
        stock(p?: any): Promise<any>
        ledger(p: any): Promise<any>
        metalLedger(p: any): Promise<any>
        accountCumStock(p: any): Promise<any>
        orderTracking(p?: any): Promise<any[]>
        metalOutstanding(p?: any): Promise<any[]>
        dayBook(p: any): Promise<any>
        oldGold(p?: any): Promise<any>
        outstanding(p?: any): Promise<any[]>
        outstandingList(p?: any): Promise<any>
        reorder(): Promise<any[]>
        gstRegister(p: any): Promise<any[]>
        dashboard(): Promise<any>
        dashboardV2(p?: any): Promise<any>
        trialBalance(p?: any): Promise<any>
        profitAndLoss(p?: any): Promise<any>
        balanceSheet(p?: any): Promise<any>
        cashBook(p?: any): Promise<any>
        journal(p?: any): Promise<any>
        register(p?: any): Promise<any>
        gstReturn(p?: any): Promise<any>
        gstSummary(p?: any): Promise<any>
        hsnSummary(p?: any): Promise<any>
        tcsTds(p?: any): Promise<any>
        schemeReport(p?: any): Promise<any>
        mis(p?: any): Promise<any>
        reconcile(p?: any): Promise<any>
      }
      calc: {
        saleTotals(p: any): Promise<any>
        urdTotals(p: any): Promise<any>
        amountInWords(p: any): Promise<string>
      }

      print: {
        html(p: { html: string; silent?: boolean }): Promise<any>
        pdf(p: { html: string; suggestedName?: string }): Promise<any>
        /** The same PDF, written to the app's bills folder without asking where. */
        pdfFile(p: { html: string; fileName?: string }): Promise<{ ok: boolean; filePath?: string; error?: string }>
      }
      file: {
        saveText(p: any): Promise<any>
        /** Show a file the app wrote, in Explorer. Only its own bills folder. */
        reveal(p: { filePath: string }): Promise<{ ok: boolean; error?: string }>
      }
      backup: {
        status(): Promise<{ localAt: string; localPath: string; localError: string; driveAt: string; driveError: string }>
        create(): Promise<any>
        inspect(): Promise<any>
        restore(p: { filePath: string }): Promise<any>
        current(): Promise<any>
        clearEntries(p: { confirm: string }): Promise<any>
      }
      mobile: {
        status(): Promise<any>
        qr(): Promise<string | null>
        setEnabled(p: { enabled: boolean }): Promise<any>
        setPort(p: { port: number }): Promise<any>
      }
      audit: {
        list(p?: any): Promise<any>
        facets?(): Promise<{ actors: string[]; operations: string[]; entities: string[] }>
      }
      preorders: {
        list(p?: { status?: string; search?: string }): Promise<any[]>
        read(p: { id: number }): Promise<any>
        save(p: any): Promise<{ id: number; order_no: string }>
        setStatus(p: { id: number; status: 'BOOKED' | 'RECEIVED' | 'CANCELLED' }): Promise<any>
        toInvoice(p: { id: number; bill_date?: string }): Promise<any>
        message(p: { id: number; stage?: string; lang?: 'en' | 'hi' }): Promise<{ stage: 'reminder' | 'ready' | 'due' | 'rate'; text: string; phone: string }>
        logFollowup(p: { id: number; stage: string; message: string }): Promise<{ ok: boolean }>
      }
      followups?: {
        list(p?: { window?: 'today' | 'week'; asOf?: string }): Promise<{
          window: 'today' | 'week'
          asOf: string
          cutoff: string
          canViewFinancials: boolean
          counts: Record<string, number>
          total: number
          defaultLang: 'en' | 'hi'
          items: {
            kind: 'payment_due' | 'birthday' | 'anniversary' | 'scheme' | 'order' | 'repair' | 'memo'
            ref_id: number
            party_id: number | null
            period_key: string
            name: string
            phone: string
            reason: string
            amount: number | null
            order_no: string
            due_date: string
          }[]
        }>
        summary(p?: { asOf?: string }): Promise<{ today: number; counts: Record<string, number> }>
        markDone(p: { kind: string; ref_id: number; period_key: string }): Promise<{ ok: boolean }>
        templates(): Promise<{
          dueDays: number
          memoDays: number
          defaultLang: 'en' | 'hi'
          templates: { en: Record<string, string>; hi: Record<string, string> }
        }>
        buildMessage(p: { item: any; lang?: 'en' | 'hi'; customText?: string }): Promise<{
          text: string; url: string; phone: string
        }>
      }
      approvals: {
        request(p: any): Promise<any>
        decide(p: any): Promise<any>
        cancel(p: any): Promise<any>
        list(p?: any): Promise<any>
      }
      holds: { place(p: any): Promise<any>; release(p: any): Promise<any>; sweep(): Promise<any> }
      parked: {
        list(p?: any): Promise<any>
        read(p: any): Promise<any>
        park(p: any): Promise<any>
        discard(p: any): Promise<any>
        finalize(p: any): Promise<any>
      }
      stockCount: {
        create(p: any): Promise<any>
        read(p: any): Promise<any>
        list(p?: any): Promise<any>
        scan(p: any): Promise<any>
        scanMany(p: any): Promise<{ results: any[]; repeats: number; skipped: number }>
        setStatus(p: any): Promise<any>
        discrepancies(p: any): Promise<any>
        sheet(p: any): Promise<any>
      }
      closing: {
        open(p: any): Promise<any>
        read(p: any): Promise<any>
        list(p?: any): Promise<any>
        saveCount(p: any): Promise<any>
        saveCounts(p: any): Promise<any>
        match(p: any): Promise<any>
        submit(p: any): Promise<any>
        approve(p: any): Promise<any>
        reopen(p: any): Promise<any>
      }
      repairs: {
        create(p: any): Promise<any>
        update(p: any): Promise<any>
        read(p: any): Promise<any>
        list(p?: any): Promise<any>
        transition(p: any): Promise<any>
        addAttachment(p: any): Promise<any>
      }
      reservations: {
        create(p: any): Promise<any>
        set(p: any): Promise<any>
        list(p?: any): Promise<any>
        sweep(): Promise<any>
      }
      sellerGoods: {
        issue(p: any): Promise<any>
        returnItems(p: any): Promise<any>
        read(p: { id: number }): Promise<any>
        list(p?: any): Promise<any>
        summary(): Promise<any[]>
      }
      memos: { issue(p: any): Promise<any>; close(p: any): Promise<any>; list(p?: any): Promise<any> }
      hallmark: {
        create(p: any): Promise<any>
        read(p: any): Promise<any>
        list(p?: any): Promise<any>
        dispatch(p: any): Promise<any>
        cancel(p: any): Promise<any>
        receive(p: any): Promise<any>
      }
      catalogue: {
        categories(p?: any): Promise<any[]>
        saveCategory(p: any): Promise<any>
        saveAlias(p: any): Promise<any>
        removeAlias(p: any): Promise<any>
        aliasSearch(p: any): Promise<any[]>
        previewCsv(p: any): Promise<any>
        commitCsv(p: any): Promise<any>
        mergeItems(p: any): Promise<any>
        unresolved(): Promise<any>
      }
      customer: { summary(p: any): Promise<any> }
      gdrive: {
        status(): Promise<any>
        saveCredentials(p: { clientId: string; clientSecret: string }): Promise<boolean>
        connect(): Promise<{ email: string }>
        disconnect(): Promise<boolean>
        setAutoDaily(p: { enabled: boolean }): Promise<boolean>
        backupNow(): Promise<any>
        listBackups(): Promise<any[]>
        openFolder(): Promise<boolean>
      }
      send: {
        whatsapp(p: { mobile?: string; text: string }): Promise<{ ok: boolean; error?: string }>
        /**
         * WhatsApp with the bill PDF attached. The file goes on the clipboard and
         * WhatsApp opens on the chat; the user pastes it or picks it from the
         * paperclip. `attached` is false when the clipboard would not take the
         * file, so the screen can point at the saved copy instead.
         */
        whatsappFile(p: { mobile?: string; text: string; filePath: string }): Promise<{
          ok: boolean; error?: string; filePath?: string
          inApp?: boolean; attached?: boolean; attachError?: string
          pasted?: boolean
        }>
        sms(p: { mobile?: string; text: string }): Promise<{ ok: boolean; error?: string }>
        email(p: { email?: string; subject?: string; text: string }): Promise<{ ok: boolean; error?: string }>
      }
      app: { info(): Promise<{ version: string; dataDir: string }>; edition(): Promise<{ edition: 'pro' | 'free' }> }
    }
  }
}

export {}
