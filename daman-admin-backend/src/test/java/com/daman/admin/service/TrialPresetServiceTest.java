package com.daman.admin.service;

import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class TrialPresetServiceTest {

    private final TrialSettingsService settings = mock(TrialSettingsService.class);
    private final TrialPresetService presets =
            new TrialPresetService(settings, JsonMapper.builder().build());

    private void given(String presetsJson) {
        when(settings.presetsJson()).thenReturn(presetsJson);
    }

    @Test
    void generalRetailGetsTheBaseSetOnly() {
        assertThat(presets.featuresFor("general", false))
                .isEqualTo(TrialPresetService.BASE_FEATURES);
    }

    @Test
    void cafeWithTablesGetsTableOrders() {
        // Owner, 2026-12-10: a food shop that says it has tables gets Tables in its trial
        // (an exception to the 2026-11-17 "no paid add-on in a trial" rule, like gym/barber).
        assertThat(presets.featuresFor("cafe", true)).containsEntry("tableOrders", true);
    }

    @Test
    void restaurantAndFastFoodWithTablesGetTableOrders() {
        assertThat(TrialPresetService.KNOWN_STORE_TYPES).contains("fastfood");
        assertThat(presets.featuresFor("restaurant", true)).containsEntry("tableOrders", true);
        assertThat(presets.featuresFor("fastfood", true)).containsEntry("tableOrders", true);
        assertThat(presets.featuresFor("fastfood", false)).containsEntry("tableOrders", false);
        assertThat(presets.featuresFor("restaurant", false)).containsEntry("tableOrders", false);
    }

    @Test
    void onlyFoodShopsGetTableOrders() {
        for (String type : TrialPresetService.KNOWN_STORE_TYPES) {
            if (Set.of("cafe", "restaurant", "fastfood").contains(type)) continue;
            assertThat(presets.featuresFor(type, true)).containsEntry("tableOrders", false);
        }
    }

    @Test
    void cafeWithoutTablesDoesNotGetTableOrders() {
        Map<String, Boolean> f = presets.featuresFor("cafe", false);
        assertThat(f).containsEntry("tableOrders", false);
        assertThat(f).doesNotContainKey("cafeMode");
    }

    @Test
    void restaurantGetsNeitherTheKitchenPrinterNorRecipes() {
        // $10 and $25 respectively - both named by the owner.
        assertThat(presets.featuresFor("restaurant", true))
                .containsEntry("kitchenPrinter", false)
                .containsEntry("productRecipes", false);
    }

    @Test
    void everyKnownStoreTypeResolves() {
        for (String t : TrialPresetService.KNOWN_STORE_TYPES) {
            assertThat(presets.featuresFor(t, true)).isNotEmpty();
        }
    }

    @Test
    void unknownStoreTypeFallsBackToBase() {
        assertThat(presets.featuresFor("taxidermist", true))
                .isEqualTo(TrialPresetService.BASE_FEATURES);
    }

    @Test
    void nullStoreTypeFallsBackToBase() {
        assertThat(presets.featuresFor(null, false)).isEqualTo(TrialPresetService.BASE_FEATURES);
    }

    @Test
    void malformedPresetOverrideFallsBackToBuiltIn() {
        given("{not json");
        assertThat(presets.featuresFor("supermarket", true)).containsEntry("scaleBarcodes", true);
    }

    @Test
    void emptyPresetOverrideFallsBackToBuiltIn() {
        given("{}");
        assertThat(presets.featuresFor("supermarket", true)).containsEntry("scaleBarcodes", true);
    }

    @Test
    void validOverrideIsLayeredOnBase() {
        // A FREE flag: an override still shapes a trial, it just cannot sell.
        given("{\"general\":{\"simulatePosMode\":true}}");
        assertThat(presets.featuresFor("general", false))
                .containsEntry("simulatePosMode", true)
                .containsEntry("reports", true);
        // a type the override does not mention keeps its built-in preset
        assertThat(presets.featuresFor("supermarket", true)).containsEntry("scaleBarcodes", true);
    }

    @Test
    void overrideCannotReintroduceQuickPickCards() {
        given("{\"cafe\":{\"quickPickCards\":true}}");
        assertThat(presets.featuresFor("cafe", true)).doesNotContainKey("quickPickCards");
    }

    @Test
    void quickPickCardsIsNotInAnyPreset() {
        assertThat(presets.featuresFor("cafe", true)).doesNotContainKey("quickPickCards");
        assertThat(TrialPresetService.BASE_FEATURES).doesNotContainKey("quickPickCards");
    }

    // ── No paid add-on is ever unlocked by a trial ──────────────────────────
    // Owner, 2026-11-17: "طابعة المطبخ، والصيانة، والمحاسبة والوصفات والتصنيع ما لازم
    // يكونو مفعلين بشكل افتراضي". The rule is taken from FeatureCatalog rather than from a
    // hand-written list, so a new add-on priced there is excluded from trials the day it is
    // priced - and a free feature (price 0) is unaffected.

    @Test
    void noPaidAddOnIsUnlockedForAnyShopType() {
        for (String type : TrialPresetService.KNOWN_STORE_TYPES) {
            Map<String, Boolean> f = presets.featuresFor(type, true);
            for (com.daman.admin.catalog.FeatureCatalog.Entry e : com.daman.admin.catalog.FeatureCatalog.ENTRIES) {
                boolean free = e.priceUsd() != null && e.priceUsd() == 0;
                if (free || !f.containsKey(e.key())) continue;
                // The exceptions: a gym and a barber salon keep their core feature (see TRIAL_CORE).
                if ("gym".equals(type) && "subscriptions".equals(e.key())) continue;
                if ("barber".equals(type) && "commissions".equals(e.key())) continue;
                if (Set.of("cafe", "restaurant", "fastfood").contains(type) && "tableOrders".equals(e.key())) continue;
                assertThat(f.get(e.key()))
                        .as("%s trial must not include the paid %s", type, e.key())
                        .isFalse();
            }
        }
    }

    @Test
    void anOverrideCannotGiveAwayAPaidAddOn() {
        // The override is an admin setting, not a sale. This is also the only way a trial
        // could have been handing out Accounting, which no built-in preset grants.
        given("{\"cafe\":{\"accounting\":true,\"kitchenPrinter\":true,\"manufacturing\":true}}");
        assertThat(presets.featuresFor("cafe", true))
                .containsEntry("accounting", false)
                .containsEntry("kitchenPrinter", false)
                .containsEntry("manufacturing", false);
    }

    @Test
    void theFreeFeaturesAShopTypeImpliesAreStillGranted() {
        // The presets still exist and still do their job - Table Orders comes with a cafe that
        // has tables, and scale barcodes are an unpriced visibility switch.
        assertThat(presets.featuresFor("cafe", true)).containsEntry("tableOrders", true);
        assertThat(presets.featuresFor("supermarket", false)).containsEntry("scaleBarcodes", true);
    }

    @Test
    void baseCoversEveryLicenceFlagExceptQuickPickCards() {
        // 37 flags in ClientConfigExportDto.FeaturesDto minus quickPickCards.
        // (35 → 36 on 2026-11-15 when mobilePos, the phone till, was added;
        //  36 → 37 on 2026-12-02 for subscriptions, the gym's core feature;
        //  37 → 38 on 2026-12-09 for commissions, the barber salon's core feature;
        //  38 → 37 on 2026-12-12 when cafeMode was retired.)
        assertThat(TrialPresetService.BASE_FEATURES).hasSize(36);
        // Named explicitly so a new flag that never reaches a trial is a failing
        // test rather than a silent gap: a trial that cannot see a feature is how
        // a shop decides it does not want it.
        assertThat(TrialPresetService.BASE_FEATURES).containsKey("mobilePos");
    }

    @Test
    void gymTrialKeepsSubscriptionsButNoOtherPaidAddOn() {
        Map<String, Boolean> f = presets.featuresFor("gym", false);
        assertThat(f)
                .containsEntry("subscriptions", true)
                .containsEntry("shifts", false)
                .containsEntry("userManagement", false)
                .containsEntry("tableOrders", false);
    }

    @Test
    void gymSwitchesOffTheShopFloorStockTools() {
        assertThat(presets.featuresFor("gym", false))
                .containsEntry("fractionalQuantity", false)
                .containsEntry("itemLedger", false)
                .containsEntry("batchStocktake", false)
                .containsEntry("bulkPriceUpdate", false)
                .containsEntry("scaleBarcodes", false)
                // a gym still sells supplements and has members with debts
                .containsEntry("suppliers", true)
                .containsEntry("clientLedger", true)
                .containsEntry("barcode", true);
    }

    @Test
    void noOtherShopTypeGetsSubscriptions() {
        for (String type : TrialPresetService.KNOWN_STORE_TYPES) {
            if ("gym".equals(type)) continue;
            assertThat(presets.featuresFor(type, true)).containsEntry("subscriptions", false);
        }
    }

    @Test
    void ceramicIsAKnownTypeAndKeepsFractionalQuantities() {
        assertThat(TrialPresetService.KNOWN_STORE_TYPES).contains("ceramic");
        assertThat(presets.featuresFor("ceramic", false))
                .containsEntry("fractionalQuantity", true)
                .containsEntry("subscriptions", false)
                .containsEntry("tableOrders", false)
                .containsEntry("suppliers", true)
                .containsEntry("clientLedger", true);
    }

    // ── Barber salon (صالون حلاقة), owner 2026-12-09 ────────────────────────

    @Test
    void barberTrialKeepsCommissionsButNoOtherPaidAddOn() {
        assertThat(TrialPresetService.KNOWN_STORE_TYPES).contains("barber");
        assertThat(presets.featuresFor("barber", false))
                .containsEntry("commissions", true)
                .containsEntry("subscriptions", false)
                .containsEntry("userManagement", false)
                .containsEntry("fractionalQuantity", false)
                .containsEntry("suppliers", true)
                .containsEntry("clientLedger", true);
    }

    @Test
    void noOtherShopTypeGetsCommissions() {
        for (String type : TrialPresetService.KNOWN_STORE_TYPES) {
            if ("barber".equals(type)) continue;
            assertThat(presets.featuresFor(type, true)).containsEntry("commissions", false);
        }
    }
}
