import { Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormsModule, FormBuilder, FormGroup, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AsyncPipe } from '@angular/common';
import { ClientService } from '../../services/client.service';
import { TranslationService } from '../../services/translation.service';
import { TranslatePipe } from '../../pipes/translate.pipe';
import { DaysLeftPipe } from '../../pipes/days-left.pipe';
import { LicenseService, License, GenerateLicenseResponse, RemintOutcome } from '../../services/license.service';
import { BillingService } from '../../services/billing.service';
import { Billing, BillingRequest } from '../../models/billing.model';
import { FeatureGridComponent } from '../../components/feature-grid/feature-grid.component';
import { FEATURE_CATALOG } from '../../models/feature-catalog';
import { FeaturePriceService } from '../../services/feature-price.service';
import { ClientFeatures } from '../../models/client-config.model';
import { DevRunButtonComponent } from '../../components/dev-run-button/dev-run-button.component';
import { LicenceCardComponent } from '../../components/licence-card/licence-card.component';
import { LicenceDrawerComponent } from '../../components/licence-drawer/licence-drawer.component';
import { sharedMachineIds, isLicenceLive } from '../../models/licence-kind';
import { NOTO_KUFI_ARABIC_BASE64 } from './noto-kufi-arabic-font';

@Component({
  selector: 'app-client-form',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, FormsModule, RouterLink, AsyncPipe, TranslatePipe, DaysLeftPipe, DevRunButtonComponent, FeatureGridComponent, LicenceCardComponent, LicenceDrawerComponent],
  templateUrl: './client-form.component.html'
})
export class ClientFormComponent implements OnInit {
  form!: FormGroup;
  isEditMode = false;
  clientCode: string | null = null;
  saving = false;
  error = '';
  savedMsg = '';

  // ── One page, no tabs ────────────────────────────────────────────────────
  // The five tabs (business / branding / features / billing / license) are gone: they hid the
  // one relationship the portal is about — a client HAS licences, and a licence is what a shop
  // actually runs. Branding went with them; the shop owns its own logo and theme (the licence
  // colours are only a baseline the POS's own saved theme sits on top of), so the portal had no
  // business editing them. Those form controls are kept, unrendered, because the request DTO
  // marks logoDark/colorPrimary/colorSecondary @NotBlank and dashboardHeaderImage is applied
  // unconditionally — dropping them would fail validation or wipe a stored value on every save.
  //
  // The first-login credentials went the same way, and for the same reason the owner gave for
  // branding: the POS already assumes admin/123456 on a fresh install (login.component.ts's
  // DEFAULT_USERNAME/DEFAULT_PASSWORD prefill exactly that), so the portal was re-typing a
  // default the app already knows. Their controls are kept unrendered too — ClientConfigRequest
  // marks both @NotBlank, and six clients have stored something OTHER than the default, which
  // the v2 payload's `credentials` still carries to seed their first user. Those values must
  // round-trip untouched; they are simply no longer edited here.

  /** Whether the payments ledger is expanded. Owned by the &lt;details&gt; itself (two-way via its
   *  toggle event) so that collapsing it by hand and opening it from a button stay in step. */
  paymentsOpen = false;

  /** The licence whose drawer is open, or null. */
  drawerLicence: License | null = null;

  /** Machine ids serving more than one client — the dev PC and the hosted server. */
  sharedMachines: Set<string> | null = null;

  // Business features save their own way: it re-mints licence keys, which must not ride along
  // on a press of "Save changes" for a renamed shop.
  featuresSaving = false;
  featuresMsg = '';
  featuresError = '';
  featuresConfirm = false;
  remintOutcomes: RemintOutcome[] = [];

  // License management
  clientLicenses: License[] = [];
  licensesLoading = false;
  showGenerateForm = false;
  generateForm = { machineId: '', label: '', expiresAt: '' };
  generating = false;
  generatedResult: GenerateLicenseResponse | null = null;
  generateError = '';
  licenseCopied = false;

  licenseRevokeTarget: License | null = null;
  licenseRevoking = false;
  licenseRevokeError = '';

  licenseRenewTarget: { license: License; expiresAt: string } | null = null;
  licenseRenewing = false;
  licenseRenewError = '';
  /** The key a renewal just minted. Shown in the modal so it can be copied or downloaded right
   *  away, instead of the modal closing and the admin having to dig the new key out of the drawer. */
  renewedKey: string | null = null;

  /** Drives the default mode of the header "Run as this client" control. */
  get hasActiveV2License(): boolean {
    return this.clientLicenses.some(l => l.status === 'ACTIVE' && (l.payloadVersion ?? 1) >= 2);
  }

  // Billing management
  clientBillings: Billing[] = [];
  billingsLoading = false;
  showBillingForm = false;
  billingEditTarget: Billing | null = null;
  billingForm = {
    licenseId: null as number | null,
    amount: null as number | null, paymentMethod: 'CASH',
    paymentStatus: 'PENDING', invoiceRef: '', paymentDate: '',
    supportStartDate: '', supportEndDate: '', notes: ''
  };
  billingSaving = false;
  billingError = '';

  readonly storeTypeValues = ['mobile', 'grocery', 'packaging', 'nutsdairy', 'variety', 'clothing', 'pharmacy', 'hardware', 'bookstore', 'cafe', 'general', 'restaurant', 'fastfood', 'supermarket', 'electronics', 'wholesale', 'gym', 'ceramic', 'barber'];
  readonly buildTargetValues = ['win', 'winx86', 'win7', 'mac', 'linux'];
  readonly baseCurrencyValues = ['USD', 'SYP'];
  readonly paymentMethodValues = ['CASH', 'SHAM_CASH', 'BANK_TRANSFER', 'WESTERN_UNION', 'OTHER'];
  readonly paymentMethodLabels: Record<string, string> = {
    CASH: 'Cash', SHAM_CASH: 'شام كاش', BANK_TRANSFER: 'Bank Transfer',
    WESTERN_UNION: 'Western Union', OTHER: 'Other'
  };
  readonly paymentStatusValues = ['PAID', 'PENDING', 'PARTIAL'];

  // ── Feature catalog (replaces package-tier presets) ─────────────────────

  /**
   * The feature flags as a plain map, for `<app-feature-grid>`.
   *
   * <p>The grid is shared with the licence drawer, which has no form, so it speaks maps and
   * events rather than `formControlName`. The form remains the source of truth here — this is
   * only the read half of the bridge; {@link setBusinessFeature} is the write half.
   */
  get businessFeatures(): Record<string, boolean> {
    return (this.form?.get('features')?.value ?? {}) as Record<string, boolean>;
  }

  /** Write half of the bridge: a toggle in the grid lands back on the form control. */
  setBusinessFeature(key: string, value: boolean): void {
    this.form?.get('features.' + key)?.setValue(value);
    this.form?.markAsDirty();
  }

  constructor(
    private fb: FormBuilder,
    private clientService: ClientService,
    private licenseService: LicenseService,
    private billingService: BillingService,
    private route: ActivatedRoute,
    private router: Router,
    public translationService: TranslationService,
    public featurePrices: FeaturePriceService
  ) {
    // Prices come from the backend now, not from feature-catalog.ts. The getters below read them
    // synchronously once this resolves; until then a badge is simply absent rather than "$0".
    this.featurePrices.load();
  }

  ngOnInit(): void {
    this.form = this.fb.group({
      // clientCode is auto-generated server-side from appName (immutable); the
      // device owns its base currency (first-run choice / lock); tagline is
      // gone — the app name doubles as the tagline. None are edited here.
      appName:               ['', Validators.required],
      // One logo only (server mirrors it to logoLight); favicon + the four
      // framework colours are always the defaults and no longer shown in the UI.
      logoDark:              ['assets/brand/logo.png', Validators.required],
      favicon:               ['favicon.ico'],
      colorPrimary:          ['#667eea', Validators.required],
      colorSecondary:        ['#764ba2', Validators.required],
      colorSuccess:          ['#28a745'],
      colorDanger:           ['#dc3545'],
      colorWarning:          ['#f59e0b'],
      colorInfo:             ['#4facfe'],
      footerDeveloper:       ['DamanSoft'],
      footerUrl:             ['https://damansoft.com/'],
      storeType:             ['mobile'],
      dashboardHeaderImage:  [''],
      adminUsername:         ['admin', Validators.required],
      // Defaults to the same credentials daman-frontend's login page assumes
      // every fresh install ships with (see login.component.ts's DEFAULT_USERNAME/
      // DEFAULT_PASSWORD) — leaving this blank previously meant whatever got typed
      // here silently diverged from that hardcoded login-page guess.
      adminPassword:         ['123456', Validators.required],
      phone:                 [''],
      email:                 [''],
      pointOfContact:        [''],
      // Business address and base currency both ride in the v2 licence profile, where they
      // pre-fill the shop's mandatory setup screen on a fresh install. The address had a column
      // and a payload slot but no DTO field at all, so the portal could never set one; the
      // currency was dropped from the UI when the device started choosing its own, which left
      // the licence carrying whatever was last stored and licencePreviewSummary reading a
      // control that did not exist. Neither can override a shop that already locked a currency:
      // the desktop treats both as a pre-selection and refuses anything contradicting its lock.
      address:               [''],
      baseCurrency:          ['USD'],
      defaultBuildTarget:    ['win'],
      clientNotes:           [''],
      // Defaults for a NEW client: every feature enabled except seedDemoData
      // (opt-in only, per-client demo data), scaleBarcodes (opt-in only,
      // relevant only to clients with actual scale hardware),
      // multiCurrencyPricing (see below), and the paid add-ons (shifts $29,
      // posTerminals $29, productRecipes $39, manufacturing $20 (marginal —
      // $59 bundle w/ BOM), userManagement $20, quotation $15, accounting $39,
      // tableOrders $29 — see daman-frontend's /features page) which the
      // client must explicitly purchase.
      //
      // multiCurrencyPricing ("Per-product pricing currency") is free but now
      // defaults OFF, because turning it on adds a Pricing Currency dropdown to
      // every product in the Product modal. That only earns its place in a shop
      // that genuinely prices some SKUs in a currency other than the base one
      // (top-up cards, vouchers, regulated SKUs); for everyone else it was a
      // field to ignore on every single product. Tick it for the shops that
      // need it.
      //
      // quickPickCards is no longer a paid add-on: Quick Sale became free on
      // 2026-10-19 and is toggled by the store owner in the POS app's Settings,
      // so it was dropped from FEATURE_CATALOG and renders no checkbox. The
      // control below stays only so the submitted payload shape is unchanged
      // and no stored value is lost. It defaults to FALSE to agree with the
      // desktop own default (QuickSaleSettingsService.DEFAULT_ENABLED, reversed
      // on 2026-10-21): the classic Add Sale screen is the default and the card
      // layout is the opt-in. The desktop overlays its own stored setting over
      // this either way, so this only decides the shape of a fresh payload.
      features: this.fb.group({
        multiLanguage:        [true],
        barcode:              [true],
        reports:              [true],
        suppliers:            [true],
        seedDemoData:         [false],
        multiCurrency:        [true],
        shifts:               [false],
        clientLedger:         [true],
        supplierLedger:       [true],
        fractionalQuantity:   [true],
        multiCurrencyPricing: [false],
        accountStatement:     [true],
        itemLedger:           [true],
        batchStocktake:       [true],
        bulkPriceUpdate:      [true],
        productRecipes:       [false],
        manufacturing:        [false],
        userManagement:       [false],
        invoiceSettings:      [true],
        quotation:            [false],
        accounting:           [false],
        currencyExchange:     [false],
        kitchenPrinter:       [false],
        scaleBarcodes:        [false],
        autoBackup:           [true],
        posTerminals:         [false],
        mobilePos:            [false],
        simulatePosMode:      [false],
        tableOrders:          [false],
        quickPickCards:       [false],
        cafeMode:             [false],
        consignment:          [false],
        shareholders:         [false],
        fixedAssets:          [true],
        deviceRepair:         [false],
        subscriptions:        [false],
        commissions:          [false],
        googleDriveBackup:    [false]
      })
    });

    this.clientCode = this.route.snapshot.paramMap.get('clientCode');
    this.isEditMode = !!this.clientCode;

    if (this.isEditMode) {
      this.clientService.getOne(this.clientCode!).subscribe(client => {
        this.form.patchValue({
          ...client,
          storeType:         client.storeType         ?? 'mobile',
          phone:             client.phone              ?? '',
          email:             client.email              ?? '',
          pointOfContact:    client.pointOfContact     ?? '',
          address:           client.address            ?? '',
          baseCurrency:      client.baseCurrency       ?? 'USD',
          // No input renders these any more, so a null in the database would make the form
          // permanently invalid with nothing on screen to explain why — the request DTO marks
          // all three @NotBlank. Coalesce to the same defaults a new client gets.
          logoDark:          client.logoDark           || 'assets/brand/logo.png',
          colorPrimary:      client.colorPrimary       || '#667eea',
          colorSecondary:    client.colorSecondary     || '#764ba2',
          // Same reason as the three above: no input renders these any more, both are @NotBlank,
          // and a stored null would disable Save with nothing on screen to explain it.
          adminUsername:     client.adminUsername      || 'admin',
          adminPassword:     client.adminPassword      || '123456',
          defaultBuildTarget: client.defaultBuildTarget ?? 'win',
          clientNotes:       client.clientNotes        ?? '',
          features: {
            multiLanguage:        client.features?.multiLanguage        ?? false,
            barcode:              client.features?.barcode              ?? false,
            reports:              client.features?.reports              ?? false,
            suppliers:            client.features?.suppliers            ?? false,
            seedDemoData:         client.features?.seedDemoData         ?? false,
            multiCurrency:        client.features?.multiCurrency        ?? true,
            shifts:               client.features?.shifts               ?? false,
            clientLedger:         client.features?.clientLedger         ?? false,
            supplierLedger:       client.features?.supplierLedger       ?? false,
            fractionalQuantity:   client.features?.fractionalQuantity   ?? false,
            multiCurrencyPricing: client.features?.multiCurrencyPricing ?? false,
            accountStatement:     client.features?.accountStatement     ?? false,
            itemLedger:           client.features?.itemLedger           ?? false,
            batchStocktake:       client.features?.batchStocktake       ?? false,
            bulkPriceUpdate:      client.features?.bulkPriceUpdate      ?? false,
            productRecipes:       client.features?.productRecipes       ?? false,
            manufacturing:        client.features?.manufacturing        ?? false,
            userManagement:       client.features?.userManagement       ?? false,
            invoiceSettings:      client.features?.invoiceSettings      ?? false,
            quotation:            client.features?.quotation            ?? false,
            accounting:           client.features?.accounting           ?? false,
            currencyExchange:     client.features?.currencyExchange     ?? false,
            kitchenPrinter:       client.features?.kitchenPrinter       ?? false,
            scaleBarcodes:        client.features?.scaleBarcodes        ?? false,
            autoBackup:           client.features?.autoBackup           ?? true,
            posTerminals:         client.features?.posTerminals         ?? false,
            mobilePos:            client.features?.mobilePos            ?? false,
            simulatePosMode:      client.features?.simulatePosMode      ?? false,
            tableOrders:          client.features?.tableOrders          ?? false,
            // ?? false to match the new-client default and the desktop own; an
            // explicit stored true is still honoured.
            quickPickCards:       client.features?.quickPickCards       ?? false,
            cafeMode:             client.features?.cafeMode             ?? false,
            consignment:          client.features?.consignment          ?? false,
            shareholders:         client.features?.shareholders         ?? false,
            fixedAssets:          client.features?.fixedAssets          ?? true,
            deviceRepair:         client.features?.deviceRepair         ?? false,
            subscriptions:        client.features?.subscriptions        ?? false,
            commissions:          client.features?.commissions          ?? false,
            googleDriveBackup:    client.features?.googleDriveBackup    ?? false
          }
        });
      });
      // Loaded eagerly so the profile card, the licence cards and the payment
      // totals all have their data on first paint — there is no tab left to defer behind.
      this.loadClientLicenses();
      this.loadClientBillings();
      this.loadSharedMachines();
    }
  }

  // ── Business features — their own save ───────────────────────────────────────

  /**
   * Saving the business feature set RE-MINTS every live licence key for this client, so it is
   * its own confirmed action rather than a passenger on "Save changes". A shop that was renamed
   * should not have its keys re-signed as a side effect.
   *
   * <p>Only the flags this save actually changed may be switched off in a key (the backend's
   * `removableFlags`), so an unrelated toggle cannot strip a feature a shop is currently
   * running. Taking one back across the board is the owner-run reconcile, not this.
   */
  askSaveFeatures(): void {
    this.featuresConfirm = true;
    this.featuresError = '';
    this.featuresMsg = '';
    this.remintOutcomes = [];
  }

  cancelSaveFeatures(): void {
    this.featuresConfirm = false;
  }

  saveFeatures(): void {
    if (!this.clientCode || this.featuresSaving) return;
    this.featuresSaving = true;
    this.featuresError = '';
    this.featuresMsg = '';
    this.remintOutcomes = [];
    this.clientService.updateFeatures(this.clientCode, this.businessFeatures as Partial<ClientFeatures>)
      .subscribe({
        next: (res) => {
          this.featuresSaving = false;
          this.featuresConfirm = false;
          this.remintOutcomes = res.remintOutcomes ?? [];
          // The save stands even when minting failed; say which happened rather than one
          // message that could mean either.
          this.featuresError = res.remintError ?? '';
          this.featuresMsg = this.translationService.instant('featuresSaved');
          this.loadClientLicenses();
        },
        error: (err) => {
          this.featuresSaving = false;
          this.featuresConfirm = false;
          this.featuresError = err?.error?.error || err?.error?.message
            || this.translationService.instant('saveFailed');
        }
      });
  }

  get remintedCount(): number {
    return this.remintOutcomes.filter(o => o.minted).length;
  }

  get remintSkipped(): RemintOutcome[] {
    return this.remintOutcomes.filter(o => !o.minted);
  }

  // ── Licence drawer ───────────────────────────────────────────────────────────

  openDrawer(licence: License): void {
    this.drawerLicence = licence;
  }

  closeDrawer(): void {
    this.drawerLicence = null;
  }

  /**
   * The drawer re-minted a key and handed back the updated licence. Replace it in place rather
   * than reloading the list, so the drawer does not lose the row it is showing mid-edit; the
   * full reload happens when the drawer closes.
   */
  onLicenceChanged(updated: License): void {
    this.clientLicenses = this.clientLicenses.map(l => l.id === updated.id ? updated : l);
    this.drawerLicence = updated;
  }

  /** Payments booked against one licence. Rows with no licenceId are counted separately. */
  paidTotalFor(licenceId: number): number {
    return this.clientBillings
      .filter(b => b.licenseId === licenceId)
      .reduce((sum, b) => sum + (b.amount ? +b.amount : 0), 0);
  }

  paymentsFor(licenceId: number): Billing[] {
    return this.clientBillings.filter(b => b.licenseId === licenceId);
  }

  /** Payments that predate per-licence billing — four such rows exist in production. */
  get unassignedPayments(): Billing[] {
    return this.clientBillings.filter(b => !b.licenseId);
  }

  get unassignedPaidTotal(): number {
    return this.unassignedPayments.reduce((sum, b) => sum + (b.amount ? +b.amount : 0), 0);
  }

  get liveLicenceCount(): number {
    return this.clientLicenses.filter(l => isLicenceLive(l)).length;
  }

  /**
   * The dev/hosted badges need the WHOLE fleet: a machine id is shared only relative to other
   * clients, which this client's own licences cannot show. One extra call, and a failure leaves
   * `sharedMachines` null — a missing badge, never a wrong one.
   */
  private loadSharedMachines(): void {
    this.licenseService.getAll().subscribe({
      next: (all) => this.sharedMachines = sharedMachineIds(all),
      error: () => this.sharedMachines = null
    });
  }

  // ── Save ─────────────────────────────────────────────────────────────────────

  save(): void {
    if (this.form.invalid) return;
    this.saving = true;
    this.error = '';
    this.savedMsg = '';

    // On an EDIT, the features are stripped out. The grid writes into this same FormGroup, so
    // without this, flipping a feature and pressing "Save changes" instead of the confirmed
    // "Save features" button beneath it would save the change down the profile path — skipping
    // the warning that names what is being taken away and the per-licence outcome report. The
    // backend ignores them on update() too, so this is belt and braces rather than the gate
    // itself; sending them anyway would still be a lie about what the button does.
    // On a CREATE there is no separate features action and no licence to re-mint, so the new
    // client's feature set travels with it.
    const raw = this.form.getRawValue();
    const { features, ...profileOnly } = raw;
    const data = this.isEditMode ? profileOnly : raw;

    if (this.isEditMode) {
      this.clientService.update(this.clientCode!, data).subscribe({
        next: () => {
          this.saving = false;
          this.savedMsg = this.translationService.instant('clientSaved');
          // keep the computed status badge / License tab data fresh
          this.loadClientLicenses();
          this.loadClientBillings();
          setTimeout(() => this.savedMsg = '', 3000);
        },
        error: err => {
          this.error = err?.error?.message || this.translationService.instant('saveFailed');
          this.saving = false;
        }
      });
    } else {
      this.clientService.create(data).subscribe({
        next: (created) => {
          this.saving = false;
          // Stay in the form: flip into edit mode for the just-created client so
          // the License tab and "Run as this client" become available without a
          // trip back to the clients list.
          this.router.navigate(['/clients', created.clientCode, 'edit'], { replaceUrl: true });
        },
        error: err => {
          this.error = err?.error?.message || this.translationService.instant('saveFailed');
          this.saving = false;
        }
      });
    }
  }

  // ── License management ────────────────────────────────────────────────────────

  loadClientLicenses(): void {
    if (!this.clientCode) return;
    this.licensesLoading = true;
    this.licenseService.getByClient(this.clientCode).subscribe({
      next: (list) => {
        this.clientLicenses = list.sort((a, b) =>
          new Date(b.activatedAt).getTime() - new Date(a.activatedAt).getTime()
        );
        this.licensesLoading = false;

      },
      error: () => { this.licensesLoading = false; }
    });
  }

  openGenerateForm(): void {
    this.showGenerateForm = true;
    this.generateForm = { machineId: '', label: '', expiresAt: '' };
    this.generatedResult = null;
    this.generateError = '';
  }

  cancelGenerateForm(): void {
    this.showGenerateForm = false;
    this.generatedResult = null;
    this.generateError = '';
  }

  generateLicense(): void {
    if (!this.generateForm.machineId.trim() || !this.clientCode) return;
    this.generating = true;
    this.generateError = '';
    this.generatedResult = null;
    this.licenseService.generate({
      machineId: this.generateForm.machineId.trim(),
      clientCode: this.clientCode,
      label: this.generateForm.label.trim() || undefined,
      expiresAt: this.generateForm.expiresAt || undefined
    }).subscribe({
      next: (result) => {
        this.generating = false;
        this.generatedResult = result;
        this.loadClientLicenses();
      },
      error: (err) => {
        this.generating = false;
        this.generateError = err.error?.error || 'Failed to generate license.';
      }
    });
  }

  copyKey(key: string): void {
    navigator.clipboard.writeText(key).then(() => {
      this.licenseCopied = true;
      setTimeout(() => this.licenseCopied = false, 2000);
    });
  }

  downloadDat(clientCode: string, key: string): void {
    const blob = new Blob([key], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${clientCode}.dat`;
    a.click();
    URL.revokeObjectURL(url);
  }

  get licencePreviewSummary(): string {
    const bc = this.form.get('baseCurrency')?.value || 'USD';
    const feats = this.form.get('features')?.value || {};
    const paidOn = FEATURE_CATALOG.filter(f => this.featurePrices.isPaid(f.key) && (feats as any)[f.key]).length;
    return `${bc} · ${paidOn}`;
  }

  openRevokeConfirm(license: License): void {
    this.licenseRevokeTarget = license;
    this.licenseRevokeError = '';
  }

  cancelRevoke(): void {
    this.licenseRevokeTarget = null;
  }

  confirmRevoke(): void {
    if (!this.licenseRevokeTarget || this.licenseRevoking) return;
    this.licenseRevoking = true;
    this.licenseService.revoke(this.licenseRevokeTarget.id).subscribe({
      next: () => {
        this.licenseRevoking = false;
        this.licenseRevokeTarget = null;
        this.loadClientLicenses();
        // The drawer holds a COPY of the licence, so leaving it open after a revoke or a renew
        // would show the old status and expiry until the user closed it by hand — and its
        // actions would act on a row that no longer looks like that. Close it; the refreshed
        // card behind it is the honest view.
        this.closeDrawer();
      },
      error: (err) => {
        this.licenseRevoking = false;
        this.licenseRevokeError = err.error?.message || 'Revoke failed.';
      }
    });
  }

  openRenewModal(license: License): void {
    this.licenseRenewTarget = { license, expiresAt: '' };
    this.licenseRenewError = '';
    this.renewedKey = null;
    this.licenseCopied = false;
  }

  cancelRenew(): void {
    this.licenseRenewTarget = null;
    this.renewedKey = null;
  }

  confirmRenew(): void {
    if (!this.licenseRenewTarget || this.licenseRenewing) return;
    this.licenseRenewing = true;
    const { license, expiresAt } = this.licenseRenewTarget;
    this.licenseService.renewById(license.id, expiresAt || undefined).subscribe({
      next: (res) => {
        this.licenseRenewing = false;
        this.loadClientLicenses();
        // Keep the modal open on the new key (copy / download); without one, close as before.
        if (res?.licenseKey) {
          this.renewedKey = res.licenseKey;
        } else {
          this.licenseRenewTarget = null;
        }
        // The drawer holds a COPY of the licence, so leaving it open after a revoke or a renew
        // would show the old status and expiry until the user closed it by hand — and its
        // actions would act on a row that no longer looks like that. Close it; the refreshed
        // card behind it is the honest view.
        this.closeDrawer();
      },
      error: (err) => {
        this.licenseRenewing = false;
        this.licenseRenewError = err.error?.message || 'Renew failed.';
      }
    });
  }

  deleteLicense(license: License): void {
    if (!confirm(`Delete license record for machine ${this.truncate(license.machineId)}?`)) return;
    this.licenseService.delete(license.id).subscribe(() => this.loadClientLicenses());
  }

  revertingReissueId: number | null = null;

  revertReissue(licenseId: number): void {
    if (this.revertingReissueId) return;
    if (!confirm(this.translationService.instant('revertReissueConfirm'))) return;
    this.revertingReissueId = licenseId;
    this.licenseService.revertReissue(licenseId).subscribe({
      next: () => { this.revertingReissueId = null; this.loadClientLicenses(); },
      error: () => { this.revertingReissueId = null; alert(this.translationService.instant('revertReissueFailed')); }
    });
  }

  // ── License display helpers ──────────────────────────────────────────────────

  truncate(id: string, len = 24): string {
    return id?.length > len ? id.substring(0, len) + '…' : id;
  }

  licenseLabelById(id: number): string | undefined {
    const lic = this.clientLicenses.find(l => l.id === id);
    return lic ? (lic.label || this.truncate(lic.machineId, 16)) : undefined;
  }

  isLicenseExpired(l: License): boolean {
    if (!l.expiresAt) return false;
    return new Date(l.expiresAt + 'T00:00:00') < new Date();
  }

  daysUntilExpiry(l: License): number | null {
    if (!l.expiresAt) return null;
    const ms = new Date(l.expiresAt + 'T00:00:00').getTime() - new Date().setHours(0,0,0,0);
    return Math.round(ms / 86400000);
  }

  // ── Billing management ────────────────────────────────────────────────────

  loadClientBillings(): void {
    if (!this.clientCode) return;
    this.billingsLoading = true;
    this.billingService.getByClient(this.clientCode).subscribe({
      next: (list) => {
        this.clientBillings = list;
        this.billingsLoading = false;

      },
      error: () => { this.billingsLoading = false; }
    });
  }

  openAddBillingForm(): void {
    this.paymentsOpen = true;
    this.billingEditTarget = null;
    this.billingForm = {
      licenseId: null,
      amount: null, paymentMethod: 'CASH', paymentStatus: 'PENDING',
      invoiceRef: '', paymentDate: '', supportStartDate: '', supportEndDate: '', notes: ''
    };
    this.billingError = '';
    this.showBillingForm = true;
  }

  openEditBillingForm(b: Billing): void {
    this.billingEditTarget = b;
    this.billingForm = {
      licenseId: b.licenseId ?? null,
      amount: b.amount ?? null,
      paymentMethod: b.paymentMethod ?? 'CASH',
      paymentStatus: b.paymentStatus ?? 'PENDING',
      invoiceRef: b.invoiceRef ?? '',
      paymentDate: b.paymentDate ?? '',
      supportStartDate: b.supportStartDate ?? '',
      supportEndDate: b.supportEndDate ?? '',
      notes: b.notes ?? ''
    };
    this.billingError = '';
    this.showBillingForm = true;
  }

  cancelBillingForm(): void {
    this.showBillingForm = false;
    this.billingEditTarget = null;
    this.billingError = '';
  }

  saveBilling(): void {
    if (!this.clientCode) return;
    this.billingSaving = true;
    this.billingError = '';
    const req: BillingRequest = {
      licenseId: this.billingForm.licenseId ?? undefined,
      amount: this.billingForm.amount ?? undefined,
      paymentMethod: this.billingForm.paymentMethod || undefined,
      paymentStatus: this.billingForm.paymentStatus || undefined,
      invoiceRef: this.billingForm.invoiceRef || undefined,
      paymentDate: this.billingForm.paymentDate || undefined,
      supportStartDate: this.billingForm.supportStartDate || undefined,
      supportEndDate: this.billingForm.supportEndDate || undefined,
      notes: this.billingForm.notes || undefined
    };
    const op$ = this.billingEditTarget
      ? this.billingService.update(this.billingEditTarget.id, req)
      : this.billingService.create(this.clientCode, req);
    op$.subscribe({
      next: () => {
        this.billingSaving = false;
        this.showBillingForm = false;
        this.billingEditTarget = null;
        this.loadClientBillings();
      },
      error: (err) => {
        this.billingSaving = false;
        this.billingError = err.error?.message || 'Save failed.';
      }
    });
  }

  deleteBilling(b: Billing): void {
    if (!confirm(`Delete this billing record (${b.paymentDate ?? b.createdAt.substring(0, 10)})?`)) return;
    this.billingService.delete(b.id).subscribe(() => this.loadClientBillings());
  }

  // ── Billing display helpers ───────────────────────────────────────────────

  printInvoice(b: Billing, lang: 'en' | 'ar'): void {
    const isAr = lang === 'ar';
    const client = this.form.getRawValue();
    // Always format dates with English numerals; use Arabic month names only for Arabic
    const fmt = (d?: string | null) => {
      if (!d) return '—';
      const dt = new Date(d + 'T00:00:00');
      const month = dt.toLocaleString(isAr ? 'ar-SA-u-nu-latn' : 'en-GB', { month: 'long' });
      const day   = String(dt.getDate()).padStart(2, '0');
      const year  = dt.getFullYear();
      return isAr ? `${day} ${month} ${year}` : `${day} ${month} ${year}`;
    };
    const money = (v?: number | null) => v != null ? `$${(+v).toFixed(2)}` : '—';
    // Wrap any string that contains digits/symbols in a ltr span so numbers render correctly in RTL
    const ltr = (s: string) => `<span dir="ltr" style="unicode-bidi:embed">${s}</span>`;

    const L = isAr ? {
      company: 'ضمان',
      subtitle: 'إدارة المبيعات',
      invoice: 'فاتورة',
      invoiceNo: 'رقم الفاتورة',
      issuedOn: 'تاريخ الإصدار',
      clientSection: 'معلومات العميل',
      billingSection: 'تفاصيل الفاتورة',
      date: 'تاريخ الدفع',
      client: 'اسم العميل',
      clientCode: 'رمز العميل',
      contact: 'جهة الاتصال',
      phone: 'الهاتف',
      email: 'البريد الإلكتروني',
      amount: 'المبلغ المدفوع',
      paymentMethod: 'طريقة الدفع',
      paymentStatus: 'حالة الدفع',
      supportPeriod: 'فترة الدعم',
      notes: 'ملاحظات',
      ph1: '+971 55 196 2296',
      ph2: '+963 994 065 899',
      thankYou: 'شكراً لثقتكم بنا',
      paid: 'مدفوع', pending: 'معلّق', partial: 'جزئي',
      invoiceRefLabel: 'رقم الفاتورة / المرجع',
      methods: { CASH: 'نقداً', SHAM_CASH: 'شام كاش', BANK_TRANSFER: 'تحويل بنكي', WESTERN_UNION: 'ويسترن يونيون', OTHER: 'أخرى' } as Record<string,string>
    } : {
      company: 'Daman',
      subtitle: 'Sales Management',
      invoice: 'Invoice',
      invoiceNo: 'Invoice #',
      issuedOn: 'Issued on',
      clientSection: 'Client Information',
      billingSection: 'Invoice Details',
      date: 'Payment Date',
      client: 'Client Name',
      clientCode: 'Client Code',
      contact: 'Contact Person',
      phone: 'Phone',
      email: 'Email',
      amount: 'Amount Paid',
      paymentMethod: 'Payment Method',
      paymentStatus: 'Payment Status',
      supportPeriod: 'Support Period',
      notes: 'Notes',
      ph1: '+971 55 196 2296',
      ph2: '+963 994 065 899',
      thankYou: 'Thank you for your business',
      paid: 'PAID', pending: 'PENDING', partial: 'PARTIAL',
      invoiceRefLabel: 'Invoice / Reference #',
      methods: { CASH: 'Cash', SHAM_CASH: 'Sham Cash', BANK_TRANSFER: 'Bank Transfer', WESTERN_UNION: 'Western Union', OTHER: 'Other' } as Record<string,string>
    };

    const statusLabel  = b.paymentStatus === 'PAID' ? L.paid : b.paymentStatus === 'PARTIAL' ? L.partial : L.pending;
    const statusBg     = b.paymentStatus === 'PAID' ? '#16a34a' : b.paymentStatus === 'PARTIAL' ? '#0891b2' : '#d97706';
    const methodLabel  = b.paymentMethod ? (L.methods[b.paymentMethod] ?? b.paymentMethod.replace(/_/g, ' ')) : '—';
    const dir          = isAr ? 'rtl' : 'ltr';
    const align        = isAr ? 'right' : 'left';
    const alignOpp     = isAr ? 'left' : 'right';
    const today        = fmt(new Date().toISOString().slice(0, 10));

    const supportRange = (b.supportStartDate || b.supportEndDate)
      ? `${ltr(fmt(b.supportStartDate))} → ${ltr(fmt(b.supportEndDate))}`
      : '—';

    const row = (label: string, value: string, numericVal = false) =>
      `<tr>
        <td class="lbl">${label}</td>
        <td class="val">${numericVal ? ltr(value) : value}</td>
      </tr>`;

    const html = `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${L.invoice} — ${b.invoiceRef ?? ('#' + b.id)}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

  ${isAr ? `
  /* Base64-embedded (not a file path) — this HTML is written into a popup
     via document.write(), which has no reliable asset base URL to resolve
     a relative/root-relative font path against. Same font as the admin
     dashboard's own [dir="rtl"] rule and daman-frontend's body.rtl rule. */
  @font-face {
    font-family: 'Noto Kufi Arabic';
    font-style: normal;
    font-weight: 100 900;
    font-display: swap;
    src: url(data:font/woff2;base64,${NOTO_KUFI_ARABIC_BASE64}) format('woff2');
  }` : ''}

  body {
    font-family: ${isAr ? "'Noto Kufi Arabic', 'Segoe UI', 'Tahoma', 'Arial', sans-serif" : "'Segoe UI', 'Inter', 'Arial', sans-serif"};
    font-size: 13px;
    color: #1e293b;
    background: #f1f5f9;
    padding: 32px 16px;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }

  .page {
    max-width: 720px;
    margin: 0 auto;
    background: #fff;
    border-radius: 16px;
    box-shadow: 0 4px 32px rgba(0,0,0,.10);
    overflow: hidden;
  }

  /* ── Header ── */
  .inv-header {
    background: linear-gradient(135deg, #06303f 0%, #0a4d68 100%);
    padding: 36px 40px 28px;
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 24px;
    color: #fff;
  }

  .brand-name {
    font-size: 30px;
    font-weight: 900;
    letter-spacing: -1px;
    color: #fff;
    line-height: 1;
  }
  .brand-sub {
    font-size: 12px;
    color: #f59e0b;
    margin-top: 4px;
    font-weight: 500;
    text-transform: uppercase;
    letter-spacing: .08em;
  }
  .brand-phones {
    margin-top: 14px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .brand-phones a {
    color: rgba(255, 255, 255, 0.8);
    font-size: 12.5px;
    font-weight: 600;
    text-decoration: none;
    direction: ltr;
    unicode-bidi: embed;
    display: inline-block;
  }

  .inv-title-block {
    text-align: ${alignOpp};
  }
  .inv-title-block .word {
    font-size: 36px;
    font-weight: 900;
    color: #fff;
    text-transform: uppercase;
    letter-spacing: 2px;
    opacity: .9;
  }
  .inv-title-block .inv-ref {
    font-size: 13px;
    color: #f59e0b;
    margin-top: 6px;
    direction: ltr;
    unicode-bidi: embed;
    display: block;
  }
  .inv-title-block .issued {
    font-size: 11px;
    color: rgba(255, 255, 255, 0.75);
    margin-top: 4px;
    display: block;
  }
  .status-pill {
    display: inline-block;
    margin-top: 10px;
    padding: 5px 16px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 800;
    letter-spacing: .06em;
    background: ${statusBg};
    color: #fff;
    text-transform: uppercase;
  }

  /* ── Body ── */
  .body { padding: 32px 40px; }

  .section-label {
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: .1em;
    color: #94a3b8;
    margin-bottom: 10px;
    padding-bottom: 6px;
    border-bottom: 1px solid #e2e8f0;
  }

  .card {
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    border-radius: 10px;
    margin-bottom: 24px;
    overflow: hidden;
  }

  table { width: 100%; border-collapse: collapse; }
  table tr:not(:last-child) td { border-bottom: 1px solid #e2e8f0; }
  td { padding: 10px 16px; vertical-align: middle; }
  td.lbl {
    width: 42%;
    font-size: 11.5px;
    font-weight: 600;
    color: #64748b;
    background: #f1f5f9;
  }
  td.val {
    font-size: 13px;
    font-weight: 500;
    color: #1e293b;
  }
  .amount-row td.val {
    font-size: 20px;
    font-weight: 800;
    color: #0a4d68;
    direction: ltr;
    unicode-bidi: embed;
  }
  .amount-row td.lbl { font-size: 12px; }

  /* ── Footer ── */
  .inv-footer {
    background: #f8fafc;
    border-top: 1px solid #e2e8f0;
    padding: 20px 40px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
  }
  .footer-thank {
    font-size: 13px;
    font-weight: 700;
    color: #1e293b;
  }
  .footer-phones {
    display: flex;
    flex-direction: column;
    align-items: ${alignOpp};
    gap: 3px;
  }
  .footer-phones span {
    font-size: 12px;
    font-weight: 600;
    color: #475569;
    direction: ltr;
    unicode-bidi: embed;
    display: block;
  }

  @media print {
    body { background: #fff; padding: 0; }
    .page { border-radius: 0; box-shadow: none; }
    @page { margin: 10mm 12mm; size: A4; }
  }
</style>
</head>
<body>
<div class="page">

  <!-- Header -->
  <div class="inv-header">
    <div class="brand-side">
      <div class="brand-name">${L.company}</div>
      <div class="brand-sub">${L.subtitle}</div>
      <div class="brand-phones">
        <a>${ltr(L.ph1)}</a>
        <a>${ltr(L.ph2)}</a>
      </div>
    </div>
    <div class="inv-title-block">
      <div class="word">${L.invoice}</div>
      <span class="inv-ref">${L.invoiceNo} ${ltr(b.invoiceRef ?? ('#' + b.id))}</span>
      <span class="issued">${L.issuedOn}: ${ltr(today)}</span>
      <div><span class="status-pill">${statusLabel}</span></div>
    </div>
  </div>

  <!-- Body -->
  <div class="body">

    <!-- Client info -->
    <div class="section-label">${L.clientSection}</div>
    <div class="card">
      <table>
        ${row(L.client, client.appName ?? '—')}
        ${row(L.clientCode, this.clientCode ?? '—', true)}
        ${client.pointOfContact ? row(L.contact, client.pointOfContact) : ''}
        ${client.phone ? row(L.phone, ltr(client.phone)) : ''}
        ${client.email ? row(L.email, ltr(client.email)) : ''}
      </table>
    </div>

    <!-- Invoice details -->
    <div class="section-label">${L.billingSection}</div>
    <div class="card">
      <table>
        ${row(L.date, ltr(fmt(b.paymentDate)))}
        ${row(L.paymentMethod, methodLabel)}
        ${b.invoiceRef ? row(L.invoiceRefLabel, ltr(b.invoiceRef), true) : ''}
        ${row(L.paymentStatus, statusLabel)}
        ${row(L.supportPeriod, supportRange)}
        ${b.notes ? row(L.notes, b.notes) : ''}
        <tr class="amount-row">
          <td class="lbl">${L.amount}</td>
          <td class="val">${money(b.amount)}</td>
        </tr>
      </table>
    </div>

  </div>

  <!-- Footer -->
  <div class="inv-footer">
    <div class="footer-thank">${L.thankYou}</div>
    <div class="footer-phones">
      <span>${ltr(L.ph1)}</span>
      <span>${ltr(L.ph2)}</span>
    </div>
  </div>

</div>
<script>window.onload = () => { window.print(); }<\/script>
</body>
</html>`;

    const w = window.open('', '_blank', 'width=800,height=960');
    if (w) { w.document.write(html); w.document.close(); }
  }

  billingPaymentBadge(status?: string | null): string {
    if (status === 'PAID') return 'bg-success';
    if (status === 'PARTIAL') return 'bg-info text-dark';
    return 'bg-warning text-dark';
  }

  billingSupportDaysLeft(b: Billing): number | null {
    if (!b.supportEndDate) return null;
    const ms = new Date(b.supportEndDate + 'T00:00:00').getTime() - new Date().setHours(0,0,0,0);
    return Math.round(ms / 86400000);
  }

  get totalBillingPaid(): number {
    return this.clientBillings
      .filter(b => b.paymentStatus === 'PAID')
      .reduce((s, b) => s + (b.amount ? +b.amount : 0), 0);
  }

  get latestBilling(): Billing | null {
    return this.clientBillings[0] ?? null;
  }
}
