package com.daman.admin.dto;

import lombok.Builder;
import lombok.Data;

/**
 * Nested DTO matching the format expected by daman-frontend's ClientConfigService.
 * Written to client.config.json during deployment packaging.
 */
@Data
@Builder
public class ClientConfigExportDto {

    private String clientCode;
    private String appName;
    private String storeType;
    private String baseCurrency;
    private String tagline;
    private LogoDto logo;
    private String favicon;
    private ColorsDto colors;
    private FooterDto footer;
    private DashboardDto dashboard;
    private CredentialsDto credentials;
    private FeaturesDto features;

    @Data
    @Builder
    public static class CredentialsDto {
        private String username;
        private String password;
    }

    @Data
    @Builder
    public static class LogoDto {
        private String dark;
        private String light;
    }

    @Data
    @Builder
    public static class ColorsDto {
        private String primary;
        private String secondary;
        private String success;
        private String danger;
        private String warning;
        private String info;
    }

    @Data
    @Builder
    public static class FooterDto {
        private String developer;
        private String url;
    }

    @Data
    @Builder
    public static class DashboardDto {
        private String headerImage;
    }

    @Data
    @Builder
    public static class FeaturesDto {
        private boolean multiLanguage;
        private boolean barcode;
        private boolean reports;
        private boolean suppliers;
        private boolean seedDemoData;
        private boolean multiCurrency;
        private boolean shifts;
        private boolean clientLedger;
        private boolean supplierLedger;
        private boolean fractionalQuantity;
        /** Per-product pricing-currency override — MTN-style fixed local prices. */
        private boolean multiCurrencyPricing;
        /** Client/Supplier Account Statement report page. */
        private boolean accountStatement;
        /** Per-item Item Ledger report page. */
        private boolean itemLedger;
        /** Batch stocktake / inventory reconciliation page + MONTHLY_RECONCILIATION P&amp;L reason. */
        private boolean batchStocktake;
        /** Bulk category price update (تعديل أسعار قسم بالكامل). */
        private boolean bulkPriceUpdate;
        /** BOM / recipe products for F&B. */
        private boolean productRecipes;
        /** Manufacturing orders (batch / make-to-stock production). */
        private boolean manufacturing;
        /** User & Permissions management in Settings. */
        private boolean userManagement;
        /** Invoice Settings card in Settings. */
        private boolean invoiceSettings;
        /** Quotations / price-quote workflow (عروض الأسعار). */
        private boolean quotation;
        /** Accounting module — double-entry bookkeeping, P&L, Balance Sheet, journal entries. */
        private boolean accounting;
        /** Vault currency exchange — record cash exchanges between currencies, with realized FX gain/loss. Independent of accounting. */
        private boolean currencyExchange;
        /** Kitchen printer (device selection + master on/off) in Settings. */
        private boolean kitchenPrinter;
        /** Variable-weight scale barcode support (CAS/Rongta/Aclas/Bizerba-style EAN-13 with embedded PLU + weight/price). */
        private boolean scaleBarcodes;
        /** Automatic daily local backup of the desktop SQLite database. Free; defaults ON. */
        private boolean autoBackup;
        /** Multi-terminal POS mode — allows more than one cashier till per client. $29 add-on, same tier as shifts. */
        private boolean posTerminals;
        /** The phone till (Android), independent of posTerminals. $25 add-on. */
        private boolean mobilePos;
        /** Browser-only POS-mode testing override — see ClientFeaturesJson.simulatePosMode. */
        private boolean simulatePosMode;
        /** Cafe-style running tabs — open a table, add items over time, close out as a normal Sale. */
        private boolean tableOrders;
        /** Tappable category-card item picker for small/curated menus. */
        private boolean quickPickCards;
        /** Cafe presentation mode — tables page as landing + slim nav. Presentational only. */
        private boolean cafeMode;
        /** Consignment / commission sales (الكمسيون) for wholesale produce markets. */
        private boolean consignment;
        /** Shareholder / partner equity tracking. Independent of accounting. */
        private boolean shareholders;
        /** Fixed asset register + straight-line depreciation + disposal tracking. Independent of accounting. */
        private boolean fixedAssets;
        /** Device Repair tickets — standalone repair/service ticket module. */
        private boolean deviceRepair;
        /** Subscriptions / memberships (gym first): plans, renewals, freezes, check-ins. */
        private boolean subscriptions;
        /** Workers & commissions (barber salons first): a worker per sale line, payments, statements. */
        private boolean commissions;
        /** Google Drive backup — daily backup also uploaded to the client's own Drive. */
        private boolean googleDriveBackup;
    }
}
