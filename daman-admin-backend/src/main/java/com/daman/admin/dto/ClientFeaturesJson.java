package com.daman.admin.dto;

import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import lombok.AllArgsConstructor;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * Persisted as JSON in {@code client_configs.features_json} and exported under {@code features} in client.config.json.
 */
@Data
@NoArgsConstructor
// Stored rows outlive the flags they were written with (cafeMode, retired 2026-12-12). A row that
// fails to parse is read as "everything off", so an old key must never be a reason to fail.
@JsonIgnoreProperties(ignoreUnknown = true)
public class ClientFeaturesJson {
    private boolean multiLanguage;
    private boolean barcode;
    private boolean reports;
    private boolean suppliers;
    private boolean seedDemoData;
    private boolean multiCurrency = true;
    private boolean shifts;
    private boolean clientLedger;
    private boolean supplierLedger;
    private boolean fractionalQuantity;
    /** Per-product pricing-currency override (e.g. fixed 2 500 SYP for MTN cards). Default: off — opt-in per client. */
    private boolean multiCurrencyPricing;
    /** Client/Supplier Account Statement report page (nav link + route). Default: off — opt-in per client. */
    private boolean accountStatement;
    /** Per-item Item Ledger report page (nav link + route). Default: off — opt-in per client. */
    private boolean itemLedger;
    /**
     * Batch stocktake / inventory reconciliation (تسوية الجرد المجمّعة).
     * Adds the bulk "actual qty vs system qty" reconciliation page and unlocks
     * the {@code MONTHLY_RECONCILIATION} stock-adjustment reason in P&amp;L
     * (wastage / inventory gain). Default: off — opt-in per client.
     */
    private boolean batchStocktake;
    /**
     * Bulk category price update (تعديل أسعار قسم بالكامل). Adds the bulk
     * repricing action on the Products page with per-currency adjustment inputs.
     * Default: off — opt-in per client.
     */
    private boolean bulkPriceUpdate;
    /**
     * BOM / recipe products for F&B (cafés, restaurants). Composite finished goods
     * backflush raw-material stock on sale. Default: off — opt-in per client.
     */
    private boolean productRecipes;
    /**
     * Manufacturing orders (batch / make-to-stock). Lets recipe products be
     * pre-produced to stock and sold from finished-good inventory. Default: off.
     */
    private boolean manufacturing;
    /** User & Permissions management in Settings (admin assigns per-user flags). Default: off — ultimate tier. */
    private boolean userManagement;
    /** Invoice Settings card in Settings (phones, address, tax number on invoice). Default: off — pro tier. */
    private boolean invoiceSettings;
    /** Quotations / price-quote workflow (عروض الأسعار). Default: off — pro tier. */
    private boolean quotation;
    /** Accounting module — double-entry bookkeeping, P&L, Balance Sheet, journal entries. Default: off — opt-in per client ($39 add-on). */
    private boolean accounting;
    /**
     * Vault currency exchange — record a physical cash exchange between
     * currencies (e.g. USD cash exchanged for SYP cash), posting a realized
     * FX gain/loss. Independent of {@code accounting}: the backend always
     * journalises regardless of that flag, so a client can get accurate
     * per-currency vault tracking from this feature without buying full
     * Accounting/ledger visibility. Default: off — opt-in per client ($10 add-on).
     */
    private boolean currencyExchange;
    /**
     * Kitchen printer (device selection + master on/off) in the Settings page —
     * gates both the printer-selection card (Electron-only) and the
     * enable/disable card that turns on Quick Sale's auto-print and Table
     * Orders' "Send to Kitchen" button. Default: off — opt-in per client ($10 add-on).
     */
    private boolean kitchenPrinter;
    /**
     * Variable-weight scale barcode support (CAS/Rongta/Aclas/Bizerba-style
     * EAN-13 with an embedded PLU + weight/price). Default: off — opt-in per
     * client, relevant mainly to grocery/nuts-dairy style stores with actual
     * scale hardware.
     */
    private boolean scaleBarcodes;
    /**
     * Automatic daily local backup of the desktop SQLite database (VACUUM INTO,
     * see DatabaseBackupService). Free — shown with a $0 badge like
     * invoiceSettings, not a paid tier. Default: ON (unlike every other flag in
     * this class) so existing clients don't silently lose backup protection the
     * moment this ships; the toggle exists mainly so it CAN be turned off (e.g.
     * a machine with very limited disk space), not as an opt-in gate.
     */
    private boolean autoBackup = true;
    /**
     * Multi-terminal POS mode — allows more than one cashier till per client
     * (each terminal identified via the X-Daman-Terminal header; enforced by
     * TerminalContextFilter in daman-backend, which rejects the header with
     * 403 when this is off). Default: off — opt-in per client, $29 add-on,
     * same tier as shifts.
     */
    private boolean posTerminals;
    /**
     * The phone till — a worker's own Android phone selling against the shop PC over the
     * local network. Independent of {@link #posTerminals}: neither implies the other, and
     * the backend refuses a mobile terminal without this flag even when posTerminals is on.
     * Default: off — opt-in per client, $25 add-on.
     */
    private boolean mobilePos;
    /**
     * Browser-only testing override — when a plain browser tab (ng serve, no
     * Electron) has no window.daman, getMode() falls back to this flag
     * instead of always returning 'full'. Never affects a real Electron
     * build in either direction (real window.daman.mode always wins).
     * Default: off — this is a developer convenience, not a client feature.
     */
    private boolean simulatePosMode;
    /** Cafe-style running tabs. Default: off — opt-in per client, cafe/restaurant-specific. */
    private boolean tableOrders;
    /** Tappable category-card item picker. Default: off — most clients have far more SKUs than fit a card grid. */
    private boolean quickPickCards;
    /**
     * Consignment / commission sales (الكمسيون) for wholesale produce markets —
     * lot intake, FIFO sale allocation against open lots, and supplier
     * settlement statements. Default: off — opt-in per client, $29 add-on.
     */
    private boolean consignment;
    /**
     * Shareholder / partner equity tracking — contributions, withdrawals,
     * and Period Close profit/loss split by ownership %. Independent of
     * {@code accounting}: like currencyExchange, the backend always
     * journalises regardless of that flag. Default: off — opt-in per
     * client ($20 add-on).
     */
    private boolean shareholders;
    /**
     * Fixed asset register — equipment/vehicles/furniture at original cost, straight-line
     * depreciation via an explicit "Run Depreciation" admin action, and disposal with gain/loss
     * posting. Independent of {@code accounting}: like currencyExchange/shareholders, the
     * backend always journalises regardless of that flag. Default: off — opt-in per client
     * ($20 add-on).
     */
    private boolean fixedAssets;
    /** Device Repair tickets — standalone repair/service ticket module. Default: off — opt-in per client ($20 add-on). */
    private boolean deviceRepair;
    /** Subscriptions / memberships (gym first): plans, renewals, freezes, check-ins. Default: off — paid add-on, the core feature of the gym store type. */
    private boolean subscriptions;
    /** Workers & commissions (barber salons first): a worker per sale line, payments, statements. Default: off — paid add-on, the core feature of the barber store type. */
    private boolean commissions;
    /** Google Drive backup — daily backup also uploaded to the client's own Drive. Default: off — opt-in per client ($10 add-on). */
    private boolean googleDriveBackup;

    // Explicitly disabled as a Jackson creator: Jackson 3's implicit-constructor
    // detection (with -parameters compiled classes) would otherwise pick this
    // 3-arg constructor as the deserialization creator over the no-args one
    // above, binding any JSON missing multiLanguage/barcode/reports to null and
    // throwing MismatchedInputException on primitive booleans (e.g. a persisted
    // features_json blob containing only a subset of keys).
    @JsonCreator(mode = JsonCreator.Mode.DISABLED)
    public ClientFeaturesJson(boolean multiLanguage, boolean barcode, boolean reports) {
        this.multiLanguage = multiLanguage;
        this.barcode = barcode;
        this.reports = reports;
    }
}
