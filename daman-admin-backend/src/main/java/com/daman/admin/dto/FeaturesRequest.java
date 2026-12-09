package com.daman.admin.dto;

import lombok.Data;

@Data
public class FeaturesRequest {
    private Boolean multiLanguage;
    private Boolean barcode;
    private Boolean reports;
    private Boolean suppliers;
    private Boolean seedDemoData;
    private Boolean multiCurrency;
    private Boolean shifts;
    private Boolean clientLedger;
    private Boolean supplierLedger;
    private Boolean fractionalQuantity;
    /** Per-product pricing-currency override (e.g. fixed 2 500 SYP for MTN cards). */
    private Boolean multiCurrencyPricing;
    /** Client/Supplier Account Statement report page (nav link + route). */
    private Boolean accountStatement;
    /** Per-item Item Ledger report page (nav link + route). */
    private Boolean itemLedger;
    /** Batch stocktake / inventory reconciliation page + MONTHLY_RECONCILIATION P&amp;L reason. */
    private Boolean batchStocktake;
    /** Bulk category price update (تعديل أسعار قسم بالكامل). */
    private Boolean bulkPriceUpdate;
    /** BOM / recipe products for F&B — composite items backflush raw materials. */
    private Boolean productRecipes;
    /** Manufacturing orders (batch / make-to-stock production). */
    private Boolean manufacturing;
    /** User & Permissions management in Settings. */
    private Boolean userManagement;
    /** Invoice Settings card in Settings. */
    private Boolean invoiceSettings;
    /** Quotations / price-quote workflow (عروض الأسعار). */
    private Boolean quotation;
    /** Accounting module — double-entry bookkeeping, P&L, Balance Sheet, journal entries. */
    private Boolean accounting;
    /** Vault currency exchange — record cash exchanges between currencies, with realized FX gain/loss. Independent of accounting. */
    private Boolean currencyExchange;
    /** Kitchen printer (device selection + master on/off) in Settings. */
    private Boolean kitchenPrinter;
    /** Variable-weight scale barcode support (CAS/Rongta/Aclas/Bizerba-style EAN-13 with embedded PLU + weight/price). */
    private Boolean scaleBarcodes;
    /** Automatic daily local backup of the desktop SQLite database. Free; defaults ON. */
    private Boolean autoBackup;
    /** Multi-terminal POS mode — allows more than one cashier till per client. $29 add-on, same tier as shifts. */
    private Boolean posTerminals;
    /** The phone till (Android), independent of posTerminals. $25 add-on. */
    private Boolean mobilePos;
    /**
     * Browser-only testing override — when a plain browser tab (ng serve, no
     * Electron) has no window.daman, getMode() falls back to this flag
     * instead of always returning 'full'. Never affects a real Electron
     * build in either direction (real window.daman.mode always wins).
     */
    private Boolean simulatePosMode;
    /** Cafe-style running tabs — open a table, add items over time, close out as a normal Sale. */
    private Boolean tableOrders;
    /** Tappable category-card item picker for small/curated menus. */
    private Boolean quickPickCards;
    /** Cafe presentation mode — tables page as landing + slim nav. Presentational only. */
    private Boolean cafeMode;
    /** Consignment / commission sales (الكمسيون) for wholesale produce markets. */
    private Boolean consignment;
    /** Shareholder / partner equity tracking. Independent of accounting. */
    private Boolean shareholders;
    /** Fixed asset register + straight-line depreciation + disposal tracking. Independent of accounting. */
    private Boolean fixedAssets;
    /** Device Repair tickets — standalone repair/service ticket module. */
    private Boolean deviceRepair;
    /** Subscriptions / memberships (gym first): plans, renewals, freezes, check-ins. */
    private Boolean subscriptions;
    /** Workers & commissions (barber salons first): a worker per sale line, payments, statements. */
    private Boolean commissions;
    /** Google Drive backup — daily backup also uploaded to the client's own Drive. */
    private Boolean googleDriveBackup;
}
