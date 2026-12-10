import { Component, OnInit, OnDestroy, ViewChild, ElementRef, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ClientService, DevCurrent } from '../../services/client.service';
import { LicenseService, License } from '../../services/license.service';
import { TranslationService } from '../../services/translation.service';
import { BillingService } from '../../services/billing.service';
import { Billing } from '../../models/billing.model';
import { AppVersionService, AppVersion } from '../../services/app-version.service';
import { ClientConfig, ClientFeatures, BuildStatus, BuildLogEntry } from '../../models/client-config.model';
import { FEATURE_CATALOG } from '../../models/feature-catalog';
import { computeClientStatus, ClientStatusResult } from '../../models/client-status';
import { licenceKind, isLicenceLive, sharedMachineIds, LicenceKind } from '../../models/licence-kind';
import { CdkMenu, CdkMenuItem, CdkMenuTrigger } from '@angular/cdk/menu';
import { TranslatePipe } from '../../pipes/translate.pipe';
import { DevRunButtonComponent } from '../../components/dev-run-button/dev-run-button.component';
import { ChangelogPickerComponent, ChangelogSelection } from '../../components/changelog-picker/changelog-picker.component';
import { FeaturePriceService } from '../../services/feature-price.service';
import { ClientHeartbeatService, LatestHeartbeat } from '../../services/client-heartbeat.service';

@Component({
  selector: 'app-clients',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, TranslatePipe, DevRunButtonComponent, ChangelogPickerComponent, CdkMenu, CdkMenuItem, CdkMenuTrigger],
  templateUrl: './clients.component.html',
  styles: [`
    .build-log {
      background: #1e1e1e;
      color: #d4d4d4;
      font-family: 'Cascadia Code', 'Fira Code', 'Consolas', monospace;
      font-size: 0.8rem;
      line-height: 1.5;
      min-height: 300px;
      max-height: 500px;
      overflow-y: auto;
      white-space: pre-wrap;
      word-break: break-all;
      direction: ltr;
      text-align: left;
    }
    .feature-badge {
      font-size: 0.7rem;
      padding: 0.2em 0.5em;
    }
    .clients-table-wrap {
      background: #fff;
      border-radius: 12px;
      box-shadow: 0 2px 8px rgba(0,0,0,0.08);
      overflow: hidden;
    }
    .clients-table {
      margin-bottom: 0;
    }
    .clients-table thead th {
      position: sticky;
      top: 0;
      z-index: 1;
      background: #fafafa;
      border-bottom: 2px solid #eee;
      font-size: 0.78rem;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: #6b7280;
      font-weight: 700;
      padding: 12px 14px;
      white-space: nowrap;
    }
    .clients-table tbody td {
      padding: 10px 14px;
      border-bottom: 1px solid #f2f2f2;
      vertical-align: middle;
    }
    .clients-table tbody tr:hover {
      background: #f8f9fb;
    }
    .clients-table tbody tr:last-child td {
      border-bottom: none;
    }
    .color-dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      display: inline-block;
      flex-shrink: 0;
      border: 1px solid rgba(0,0,0,0.12);
    }
    .btn-xs {
      padding: 0.2rem 0.45rem;
      font-size: 0.78rem;
      line-height: 1.3;
    }
    .min-w-0 {
      min-width: 0;
    }
  `]
})
export class ClientsComponent implements OnInit, OnDestroy {
  /** Sentinel clientCode for the generic (client-less) installer build. Matches the
   *  canonical key the backend tracks it under and returns in BuildStatus.clientCode,
   *  so the shared build handlers can route on it. */
  static readonly GENERIC = 'generic';

  clients: ClientConfig[] = [];
  licenses: License[] = [];
  billings: Billing[] = [];
  versions: AppVersion[] = [];
  loading = true;

  // Search & filter
  searchQuery = '';
  licenseFilter: 'all' | 'active' | 'revoked' | 'none' = 'all';
  expirationFilter: 'all' | 'expiring' | 'expired' | 'never' = 'all';
  statusFilter: 'all' | 'ACTIVE' | 'TRIAL' | 'DUMMY' = 'all';

  /** Client status is computed from license + billing data — see models/client-status.ts. */
  statusOf(client: ClientConfig): ClientStatusResult {
    return computeClientStatus(client, this.licenses, this.billings);
  }

  /** The client's most-recently-activated license, if any (a client can have several, e.g. multi-machine). */
  primaryLicenseOf(clientCode: string): License | undefined {
    const list = this.licenses.filter(l => l.clientCode === clientCode);
    return list.length
      ? [...list].sort((a, b) => new Date(b.activatedAt).getTime() - new Date(a.activatedAt).getTime())[0]
      : undefined;
  }

  get filteredClients(): ClientConfig[] {
    let list = this.clients;
    if (this.searchQuery.trim()) {
      const q = this.searchQuery.toLowerCase().trim();
      list = list.filter(c =>
        c.clientCode.toLowerCase().includes(q) ||
        c.appName.toLowerCase().includes(q) ||
        (c.tagline ?? '').toLowerCase().includes(q) ||
        (c.pointOfContact ?? '').toLowerCase().includes(q) ||
        (c.phone ?? '').toLowerCase().includes(q)
      );
    }
    if (this.statusFilter !== 'all') {
      list = list.filter(c => this.statusOf(c).status === this.statusFilter);
    }
    if (this.licenseFilter !== 'all') {
      list = list.filter(c => {
        const lic = this.primaryLicenseOf(c.clientCode);
        if (this.licenseFilter === 'none') return !lic;
        return lic?.status === this.licenseFilter.toUpperCase();
      });
    }
    if (this.expirationFilter !== 'all') {
      list = list.filter(c => {
        const lic = this.primaryLicenseOf(c.clientCode);
        if (!lic) return false;
        if (this.expirationFilter === 'never') return !lic.expiresAt;
        if (this.expirationFilter === 'expiring') {
          if (!lic.expiresAt) return false;
          const days = (new Date(lic.expiresAt).getTime() - Date.now()) / 86400000;
          return days >= 0 && days <= 30;
        }
        if (this.expirationFilter === 'expired') {
          if (!lic.expiresAt) return false;
          return new Date(lic.expiresAt).getTime() < Date.now();
        }
        return true;
      });
    }
    return this.sortClients(list);
  }

  /** Active clients first, then Trial, then Dummy; newest-added first within each group. */
  private sortClients(list: ClientConfig[]): ClientConfig[] {
    const rank: Record<string, number> = { ACTIVE: 0, TRIAL: 1, DUMMY: 2 };
    return [...list].sort((a, b) => {
      const rankDiff = rank[this.statusOf(a).status] - rank[this.statusOf(b).status];
      if (rankDiff !== 0) return rankDiff;
      return new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime();
    });
  }

  get licensedActiveCount(): number {
    return this.licenses.filter(l => l.status === 'ACTIVE').length;
  }

  get expiringSoonCount(): number {
    return this.licenses.filter(l => {
      if (!l.expiresAt) return false;
      const days = (new Date(l.expiresAt).getTime() - Date.now()) / 86400000;
      return days >= 0 && days <= 30;
    }).length;
  }

  get activeClientCount(): number { return this.clients.filter(c => this.statusOf(c).status === 'ACTIVE').length; }
  get trialClientCount(): number  { return this.clients.filter(c => this.statusOf(c).status === 'TRIAL').length; }
  get dummyClientCount(): number  { return this.clients.filter(c => this.statusOf(c).status === 'DUMMY').length; }

  // ── Billing / revenue stats (absorbed from the old standalone Licenses page) ──

  get totalRevenue(): number {
    return this.billings
      .filter(b => b.paymentStatus === 'PAID')
      .reduce((sum, b) => sum + (b.amount ? +b.amount : 0), 0);
  }

  get pendingPaymentsCount(): number {
    const codes = new Set(
      this.billings
        .filter(b => b.paymentStatus === 'PENDING' || b.paymentStatus === 'PARTIAL')
        .map(b => b.clientCode)
    );
    return codes.size;
  }

  /** Lifetime sum of PAID billing records for this client (same calculation as client-form's totalBillingPaid). */
  clientTotalPaid(clientCode: string): number {
    return this.billings
      .filter(b => b.clientCode === clientCode && b.paymentStatus === 'PAID')
      .reduce((sum, b) => sum + (b.amount ? +b.amount : 0), 0);
  }

  /** Date of this client's most recent PAID billing record, if any — table subtext under Total Paid. */
  clientLatestPaidDate(clientCode: string): string | null {
    const paid = this.billings
      .filter(b => b.clientCode === clientCode && b.paymentStatus === 'PAID')
      .sort((a, b) => new Date(b.paymentDate ?? b.createdAt).getTime() - new Date(a.paymentDate ?? a.createdAt).getTime());
    return paid[0]?.paymentDate ?? paid[0]?.createdAt ?? null;
  }

  /**
   * Short chip labels for paid add-ons only (FEATURE_CATALOG group 'addons' with a
   * price > 0) that are enabled for this client — the pricing here is real one-time/
   * yearly invoicing (see Billing), not a per-feature monthly fee, so unlike the old
   * card badge these chips carry no fabricated "$/mo" figure.
   */
  private static readonly PAID_FEATURE_LABELS: Partial<Record<keyof ClientFeatures, { label: string; icon: string }>> = {
    quotation:         { label: 'Quotations',     icon: '📝' },
    userManagement:    { label: 'Users',          icon: '👥' },
    shifts:            { label: 'Shifts',         icon: '🕐' },
    posTerminals:      { label: 'POS Terminals',  icon: '🖥️' },
    mobilePos:         { label: 'Mobile POS',     icon: '📱' },
    tableOrders:       { label: 'Table Orders',   icon: '🍽️' },
    quickPickCards:    { label: 'Quick-Pick',     icon: '🎛️' },
    accounting:        { label: 'Accounting',     icon: '📚' },
    currencyExchange:  { label: 'FX Exchange',    icon: '💱' },
    kitchenPrinter:    { label: 'Kitchen Printer',icon: '🖨️' },
    productRecipes:    { label: 'Recipes/BOM',    icon: '☕' },
    manufacturing:     { label: 'Manufacturing',  icon: '🏭' },
    consignment:       { label: 'Consignment',    icon: '🚚' },
    shareholders:      { label: 'Shareholders',   icon: '🤝' },
    deviceRepair:      { label: 'Device Repair',  icon: '🔧' },
    subscriptions:     { label: 'Subscriptions',  icon: '🏋️' },
    commissions:       { label: 'Worker commissions', icon: '💈' },
    googleDriveBackup: { label: 'Google Drive Backup', icon: '☁️' },
  };

  private static readonly PAID_FEATURES_VISIBLE_LIMIT = 3;

  paidFeatureBadges(client: ClientConfig): { label: string; icon: string }[] {
    const f: Partial<ClientFeatures> = client.features ?? {};
    return FEATURE_CATALOG
      .filter(entry => entry.group === 'addons' && this.featurePrices.isPaid(entry.key) && !!f[entry.key])
      .map(entry => ClientsComponent.PAID_FEATURE_LABELS[entry.key] ?? { label: entry.key, icon: '⭐' });
  }

  /** First few paid features for the table cell — the rest collapse into a "+N" badge so a client with many add-ons doesn't blow out the row height. */
  visiblePaidFeatureBadges(client: ClientConfig): { label: string; icon: string }[] {
    return this.paidFeatureBadges(client).slice(0, ClientsComponent.PAID_FEATURES_VISIBLE_LIMIT);
  }

  hiddenPaidFeatureCount(client: ClientConfig): number {
    return Math.max(0, this.paidFeatureBadges(client).length - ClientsComponent.PAID_FEATURES_VISIBLE_LIMIT);
  }

  hiddenPaidFeatureNames(client: ClientConfig): string {
    return this.paidFeatureBadges(client)
      .slice(ClientsComponent.PAID_FEATURES_VISIBLE_LIMIT)
      .map(b => b.label)
      .join(', ');
  }

  // ── License expiry helpers ───────────────────────────────────────────────

  /** Days remaining until this client's primary license expires; null = no license or perpetual. */
  licenseDaysLeft(clientCode: string): number | null {
    const lic = this.primaryLicenseOf(clientCode);
    if (!lic?.expiresAt) return null;
    const ms = new Date(lic.expiresAt + 'T00:00:00').getTime() - new Date().setHours(0, 0, 0, 0);
    return Math.round(ms / 86400000);
  }

  licenseExpiryClass(clientCode: string): string {
    const days = this.licenseDaysLeft(clientCode);
    if (days === null) return 'text-muted';
    if (days < 0) return 'text-danger fw-semibold';
    if (days <= 30) return 'text-warning fw-semibold';
    return 'text-success';
  }

  // ── Contact helpers ──────────────────────────────────────────────────────

  whatsappUrl(phone: string): string {
    return `https://wa.me/${phone.replace(/[^0-9]/g, '')}`;
  }

  telegramUrl(phone: string): string {
    const clean = phone.replace(/[\s\-()]/g, '');
    return `https://t.me/${clean.startsWith('+') ? clean : '+' + clean}`;
  }

  // ── Badge helpers ────────────────────────────────────────────────────────

  /**
   * Soft pill tones, not saturated Bootstrap fills. A status is one fact about a record; the
   * previous `bg-success` block plus a green row wash made "active" the loudest thing on the
   * page and left every other row looking faulty by comparison.
   */
  clientStatusClass(status?: string | null): string {
    if (status === 'ACTIVE') return 'status-pill status-pill--success';
    if (status === 'TRIAL')  return 'status-pill status-pill--warning';
    return 'status-pill';
  }

  /**
   * How many of this client's licences a shop could actually run on today.
   *
   * <p>Counts `live`, not `status === 'ACTIVE'` — on the live fleet 43 of the 101 ACTIVE
   * licences have an expiry in the past, and those installs are locked. It also excludes the
   * dev machine's licences, which are this PC, not branches.
   */
  liveLicenceCount(clientCode: string): number {
    return this.licenses.filter(l =>
      l.clientCode === clientCode
      && isLicenceLive(l)
      && licenceKind(l, this.sharedMachines) !== 'dev').length;
  }

  /** What a licence row actually is — shop, a shared/dev box, a hosted store, or retired. */
  kindOf(licence: License): LicenceKind {
    return licenceKind(licence, this.sharedMachines);
  }

  /**
   * Machine ids serving more than one client — recomputed whenever the licence list is
   * replaced, which is the only time it can change.
   */
  private sharedMachines: Set<string> = new Set();

  /**
   * The status badge's text. These three were English literals on a page the owner reads in
   * Arabic — the only untranslated words in the row.
   */
  clientStatusLabel(status: string): string {
    if (status === 'ACTIVE') return this.translationService.instant('statusActive');
    if (status === 'TRIAL') return this.translationService.instant('statusTrial');
    return this.translationService.instant('statusDummy');
  }

  // Generic delete confirmation modal
  deleteConfirm: { title: string; message: string; onConfirm: () => void } | null = null;

  confirmDeleteAction(): void {
    if (!this.deleteConfirm) return;
    const action = this.deleteConfirm.onConfirm;
    this.deleteConfirm = null;
    action();
  }

  cancelDeleteAction(): void {
    this.deleteConfirm = null;
  }

  buildStatus: BuildStatus | null = null;
  showBuildModal = false;

  buildConfirmation: {
    clientCode: string;
    platform: string;
    label: string;
    electronVersion: string;
    outputExt: string;
    fileExt: string;
    versionNumber: string;
    changelogText: string;
    /** Library entries the changelog was built from - see AppVersionRequest.changelogEntryIds. */
    changelogEntryIds: string[];
  } | null = null;

  /** 'select' = pick an existing AppVersion; 'manual' = free-typed string (e.g. after +1 bump). */
  buildVersionMode: 'select' | 'manual' = 'select';
  /** Only offered when buildVersionMode is 'manual' and the typed string isn't an existing AppVersion — persists it (today's date, empty changelog unless picked below) so writeChangelog() on the backend finds it and it shows up on the Versions page. */
  saveManualVersionAsNew = true;
  showChangelogPicker = false;

  openDropdown: string | null = null;
  dropdownPos = { top: 0, left: 0 };
  dropdownFlipped = false;

  showHistoryModal = false;
  historyClientCode = '';
  buildHistory: BuildLogEntry[] = [];

  @ViewChild('buildLogContainer') buildLogContainer?: ElementRef<HTMLPreElement>;

  private pollInterval: ReturnType<typeof setInterval> | null = null;

  // ── Dev "Run as this client" workflow ────────────────────────────────────
  // The dialog + run logic live in <app-dev-run-button>; this component keeps
  // only devCurrent for the card badge + the global "Reset dev" shortcut.
  devCurrent: DevCurrent | null = null;

  constructor(
    public clientService: ClientService,
    private licenseService: LicenseService,
    private billingService: BillingService,
    private appVersionService: AppVersionService,
    private translationService: TranslationService,
    public featurePrices: FeaturePriceService,
    private heartbeatService: ClientHeartbeatService
  ) {}

  ngOnInit(): void {
    // Which add-ons are paid is a backend fact now, so the chips below wait on this. Until it
    // resolves a client shows no add-on chips, which is better than showing the wrong ones.
    this.featurePrices.load();
    this.load();
    this.loadLicenses();
    this.loadBillings();
    this.loadVersions();
    this.loadPublishedLatest();
    this.loadDevCurrent();
    this.loadHeartbeats();
  }

  // ── Client activity ───────────────────────────────────────────────────────

  /** Newest report per client code. Empty until loaded, and on failure. */
  private heartbeats = new Map<string, LatestHeartbeat>();

  private loadHeartbeats(): void {
    this.heartbeatService.latest().subscribe({
      next: rows => {
        const next = new Map<string, LatestHeartbeat>();
        for (const r of rows) next.set(r.clientCode, r);
        this.heartbeats = next;
      },
      // Silent: this column is informational, and a failure here must not make the Clients
      // page — which is how the owner does actual work — look broken.
      error: () => { this.heartbeats = new Map(); }
    });
  }

  heartbeatFor(clientCode: string): LatestHeartbeat | undefined {
    return this.heartbeats.get(clientCode);
  }

  /**
   * Backup age in plain words. `null` here is NOT missing data — the shop reported and has no
   * backup file at all, which is the single most important thing this column can say. Auto-backup
   * silently never ran on any shipped build until 2026-10-26 and nothing on the server could see
   * it; this is that blind spot closed.
   *
   * Older clients that have not updated yet report nothing for this field, and they are the one
   * case where null really is "unknown" — so they say so rather than accusing a shop of being
   * unprotected. `baseCurrency` is the tell: every client that sends a backup date sends one.
   */
  backupLabel(hb: LatestHeartbeat): string {
    if (!hb.baseCurrency && !hb.lastBackupOn) return 'backup: unknown';
    if (!hb.lastBackupOn) return 'NO BACKUP';
    return 'backed up ' + this.lastSeenLabel(hb.lastBackupOn);
  }

  backupClass(hb: LatestHeartbeat): string {
    if (!hb.baseCurrency && !hb.lastBackupOn) return 'bg-light text-muted border';
    const days = this.daysSince(hb.lastBackupOn);
    if (days === null) return 'bg-danger';
    if (days <= 2) return 'bg-success';
    if (days <= 14) return 'bg-warning text-dark';
    return 'bg-danger';
  }

  backupTitle(hb: LatestHeartbeat): string {
    if (!hb.baseCurrency && !hb.lastBackupOn) return 'This client has not updated to a version that reports its backups yet';
    return hb.lastBackupOn
      ? 'Newest backup file on that machine: ' + hb.lastBackupOn
      : 'This shop reported, and has no backup file at all';
  }

  /** Base currency, boot time and database size on one muted line — context, not an alarm. */
  healthLabel(hb: LatestHeartbeat): string {
    const parts: string[] = [];
    if (hb.baseCurrency) parts.push(hb.baseCurrency);
    if (hb.bootSeconds != null) parts.push(hb.bootSeconds + 's boot');
    if (hb.dbSizeMb != null) parts.push(hb.dbSizeMb + ' MB');
    return parts.join(' · ');
  }

  /** Products · categories · sales in the last 7 days. Empty for clients too old to report them. */
  usageLabel(hb: LatestHeartbeat): string {
    const t = (k: string) => this.translationService.instant(k);
    const parts: string[] = [];
    if (hb.productCount != null) parts.push(`${hb.productCount} ${t('hbProducts')}`);
    if (hb.categoryCount != null) parts.push(`${hb.categoryCount} ${t('hbCategories')}`);
    if (hb.salesLast7Days != null) parts.push(`${hb.salesLast7Days} ${t('hbSales7d')}`);
    return parts.join(' · ');
  }

  /** OS and RAM of the machine running the backend, or "Hosted" for a store on our server. */
  deviceLabel(hb: LatestHeartbeat): string {
    const parts: string[] = [];
    if (hb.deviceType === 'hosted') parts.push(this.translationService.instant('hbHosted'));
    else if (hb.osName) parts.push(hb.osName);
    if (hb.ramMb != null && hb.ramMb > 0) parts.push(Math.round(hb.ramMb / 1024) + ' GB RAM');
    return parts.join(' · ');
  }

  deviceTitle(hb: LatestHeartbeat): string {
    return [hb.osName, hb.osVersion].filter(Boolean).join(' ');
  }

  healthTitle(hb: LatestHeartbeat): string {
    return 'Locked base currency · seconds from launch to ready · database file size';
  }

  /** Whole days between a reported date/time and now. Negative clamped to 0. */
  private daysSince(iso: string | null): number | null {
    if (!iso) return null;
    const then = new Date(iso).getTime();
    if (isNaN(then)) return null;
    return Math.max(0, Math.floor((Date.now() - then) / 86_400_000));
  }

  /**
   * Plain words, not a computed health verdict.
   *
   * The owner has not yet decided what this data is for, so the column reports what was
   * recorded and leaves the judgement to the person reading it. Bands are deliberately coarse:
   * the heartbeat is daily, so anything finer would be precision the data does not have.
   */
  lastSeenLabel(iso: string | null): string {
    const days = this.daysSince(iso);
    if (days === null) return '—';
    if (days === 0) return 'today';
    if (days === 1) return 'yesterday';
    if (days < 7) return `${days} days ago`;
    if (days < 30) { const w = Math.floor(days / 7); return w === 1 ? "1 week ago" : `${w} weeks ago`; }
    const m = Math.floor(days / 30); return m === 1 ? "1 month ago" : `${m} months ago`;
  }

  lastSeenClass(iso: string | null): string {
    const days = this.daysSince(iso);
    if (days === null) return 'bg-light text-muted';
    if (days <= 1) return 'bg-success';
    if (days <= 7) return 'bg-info text-dark';
    if (days <= 30) return 'bg-warning text-dark';
    return 'bg-danger';
  }


  // ── Which version is each shop actually running ──────────────────────────────
  //
  // The heartbeat has carried appVersion all along; it was only ever in a tooltip, so nobody
  // saw it. Measured on the live fleet 2026-11-18: of 66 clients, 15 have ever reported and 13
  // did in the last week — the oldest still running 1.3.7 while 1.5.4 is the newest anyone has.
  // "Never reported" is the biggest group by far, and it is a different fact from "behind".

  /**
   * Every version this portal knows about: published releases UNION what shops actually report.
   *
   * <p>Three sources, best first: the update FEED (what is downloadable right now), then
   * `app_versions`, then what shops report.
   *
   * <p><b>The union is load-bearing.</b> Comparing against `app_versions` alone is correct on a
   * development machine and silently wrong on the live server: releases are composed on the PC
   * that runs the build, so the LIVE table stopped in September with 3 rows, newest 1.0.3 — see
   * CLAUDE.md's per-table authority split. Every shop reporting 1.3.7 or later then had zero
   * published releases newer than itself and was painted green, including one four releases
   * behind. A fleet view that says "up to date" because its yardstick is empty is worse than no
   * column at all.
   *
   * <p>Sorted newest first, deduplicated.
   */
  private get knownVersions(): string[] {
    const set = new Set<string>();
    if (this.publishedLatest) set.add(this.publishedLatest);
    for (const v of this.versions) if (v.versionNumber) set.add(v.versionNumber);
    for (const c of this.clients) {
      const r = this.heartbeatFor(c.clientCode)?.appVersion;
      if (r) set.add(r);
    }
    return [...set].sort((a, b) => ClientsComponent.cmpVersion(b, a));
  }

  /** The highest version known anywhere — published or merely seen in the field. */
  get newestVersionNumber(): string {
    return this.knownVersions[0] ?? '';
  }

  /** Numeric part-by-part compare. A non-numeric part sorts as 0 rather than throwing. */
  private static cmpVersion(a: string, b: string): number {
    const pa = a.split('.').map(n => parseInt(n, 10) || 0);
    const pb = b.split('.').map(n => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const d = (pa[i] ?? 0) - (pb[i] ?? 0);
      if (d !== 0) return d;
    }
    return 0;
  }

  /**
   * How many known versions are newer than the one this shop reports.
   *
   * <p>Null means it has never reported — which is not the same as being up to date, and not
   * the same as being behind. The badge says so in words rather than guessing.
   */
  releasesBehind(clientCode: string): number | null {
    const reported = this.heartbeatFor(clientCode)?.appVersion;
    if (!reported) return null;
    return this.knownVersions.filter(v => ClientsComponent.cmpVersion(v, reported) > 0).length;
  }

  versionLabel(clientCode: string): string {
    const reported = this.heartbeatFor(clientCode)?.appVersion;
    return reported ? 'v' + reported : this.translationService.instant('versionUnknown');
  }

  versionClass(clientCode: string): string {
    const behind = this.releasesBehind(clientCode);
    if (behind === null) return 'bg-light text-muted';
    if (behind === 0) return 'bg-success';
    if (behind <= 2) return 'bg-warning text-dark';
    return 'bg-danger';
  }

  versionTitle(clientCode: string): string {
    const behind = this.releasesBehind(clientCode);
    if (behind === null) return this.translationService.instant('versionNeverReported');
    if (behind === 0) return this.translationService.instant('versionUpToDate');
    return this.translationService.instant('versionBehind', { n: String(behind) });
  }

  /** Fleet-wide: how many clients report at all, and the oldest version anyone is running. */
  get reportingCount(): number {
    return this.clients.filter(c => this.heartbeats.has(c.clientCode)).length;
  }

  get oldestReportedVersion(): string {
    const reported = this.clients
      .map(c => this.heartbeatFor(c.clientCode)?.appVersion)
      .filter((v): v is string => !!v);
    if (reported.length === 0) return '';
    return reported.sort((a, b) => ClientsComponent.cmpVersion(a, b))[0];
  }

  loadBillings(): void {
    this.billingService.getAll().subscribe(data => this.billings = data);
  }

  ngOnDestroy(): void {
    this.stopPolling();
  }

  @HostListener('document:click')
  onDocumentClick(): void {
    this.openDropdown = null;
  }

  load(): void {
    this.clientService.getAll().subscribe({
      next: data => { this.clients = data; this.loading = false; },
      error: () => { this.loading = false; }
    });
  }

  loadLicenses(): void {
    this.licenseService.getAll().subscribe(licenses => {
      this.licenses = licenses;
      this.sharedMachines = sharedMachineIds(licenses);
    });
  }

  /**
   * What is actually downloadable right now, from the update feed the shops themselves poll.
   *
   * <p>This is the authoritative answer and the other two sources are fallbacks: `app_versions`
   * is only maintained where the build runs, and the fleet's own highest report can only ever
   * name a release somebody already installed. A null leaves both fallbacks in place rather
   * than blanking the column.
   */
  publishedLatest: string | null = null;

  loadPublishedLatest(): void {
    this.appVersionService.publishedLatest().subscribe({
      next: (r) => this.publishedLatest = r.version,
      error: () => this.publishedLatest = null
    });
  }

  loadVersions(): void {
    this.appVersionService.getAll().subscribe(v => this.versions = v);
  }

  delete(clientCode: string): void {
    this.deleteConfirm = {
      title: 'Delete Client',
      // Spells out what goes, because it really does cascade now: before, this said "all its
      // data" while deleting only the client row and orphaning four tables.
      message: `Delete "${clientCode}" permanently, along with its licences, trial record, `
             + `build history and billing? This cannot be undone.`,
      onConfirm: () => this.clientService.delete(clientCode).subscribe({
        next: () => this.load(),
        // 409 means the client has real payments and is deliberately protected. Without a
        // handler the refusal was swallowed and the row just stayed in the list, unexplained.
        error: (err) => alert(
          err?.status === 409
            ? (err.error?.message
               || 'This client has recorded payments and cannot be deleted. Revoke its licence instead.')
            : (err?.error?.message || err?.message || 'Delete failed.'))
      })
    };
  }

  loadDevCurrent(): void {
    this.clientService.devCurrent().subscribe({
      next: c => this.devCurrent = c,
      error: () => this.devCurrent = null
    });
  }

  hasActiveV2License(clientCode: string): boolean {
    return this.licenses.some(l => l.clientCode === clientCode
        && l.status === 'ACTIVE' && (l.payloadVersion ?? 1) >= 2);
  }

  resetDev(): void {
    if (!confirm(this.translationService.instant('devResetConfirm'))) return;
    this.clientService.devReset().subscribe({
      next: () => this.loadDevCurrent(),
      error: err => alert(err.error?.error || 'Reset failed.')
    });
  }

  // -- Dropdown --

  toggleDropdown(clientCode: string, event: Event, btnEl: HTMLButtonElement): void {
    event.stopPropagation();
    if (this.openDropdown === clientCode) {
      this.openDropdown = null;
      return;
    }
    const rect = btnEl.getBoundingClientRect();
    const dropdownHeight = 210;
    const spaceBelow = window.innerHeight - rect.bottom;
    if (spaceBelow < dropdownHeight) {
      this.dropdownFlipped = true;
      this.dropdownPos = { top: rect.top - dropdownHeight - 2, left: rect.right - 200 };
    } else {
      this.dropdownFlipped = false;
      this.dropdownPos = { top: rect.bottom + 2, left: rect.right - 200 };
    }
    this.openDropdown = clientCode;
  }

  closeDropdown(): void {
    this.openDropdown = null;
  }

  /** The Build dropdown's "POS (Windows)" option only appears for a client licensed
   *  for multi-terminal POS — building a POS installer for a client whose backend
   *  rejects X-Daman-Terminal requests (TerminalContextFilter, daman-backend) would
   *  only ever produce a non-functional installer. */
  isPosBuildAllowed(clientCode: string | null): boolean {
    if (!clientCode) return false;
    const client = this.clients.find(c => c.clientCode === clientCode);
    return !!client?.features?.posTerminals;
  }

  /** The APK carries no client identity — the phone till's entitlement comes from the
   *  licence of the PC it connects to, read at Setup over /api/pos/handshake. A per-client
   *  Android build would be byte-identical to the generic one under a name claiming
   *  otherwise, so the backend refuses it and the option is not offered here either. */
  isAndroidBuildAllowed(clientCode: string | null): boolean {
    return clientCode === 'generic';
  }

  // -- Build --

  private static readonly PLATFORM_META: Record<string, { label: string; electronVersion: string; outputExt: string; fileExt: string }> = {
    win:    { label: 'Windows (.exe)',            electronVersion: '28.x (latest)', outputExt: 'NSIS installer (.exe)', fileExt: 'exe' },
    winx86: { label: 'Windows x86 (32-bit, .exe)', electronVersion: '22.3.27',       outputExt: 'NSIS installer (.exe)', fileExt: 'exe' },
    win7:   { label: 'Windows 7/8 (.exe)',         electronVersion: '22.3.27',       outputExt: 'NSIS installer (.exe)', fileExt: 'exe' },
    mac:    { label: 'macOS (.dmg)',              electronVersion: '28.x (latest)', outputExt: 'Disk image (.dmg)',     fileExt: 'dmg' },
    linux:  { label: 'Linux (.AppImage)',         electronVersion: '28.x (latest)', outputExt: 'AppImage (.AppImage)',  fileExt: 'AppImage' },
    pos:    { label: 'POS (Windows)',             electronVersion: '28.x (latest)', outputExt: 'NSIS installer (.exe)', fileExt: 'exe' },
    // Not Electron at all: Angular, wrapped by Capacitor and assembled by Gradle.
    // The column still says something, because a blank there reads as a bug.
    android: { label: 'Android (.apk)',           electronVersion: 'n/a — Capacitor 7', outputExt: 'Android package (.apk)', fileExt: 'apk' },
  };

  requestBuild(clientCode: string, platform: string): void {
    const meta = ClientsComponent.PLATFORM_META[platform] ?? {
      label: platform, electronVersion: '28.x', outputExt: platform, fileExt: platform
    };
    // Auto-suggested as the NEXT version, not the latest itself — direct
    // feedback: "auto increase the version and allow to edit". Manual mode by
    // default since the suggested version doesn't exist yet; "Choose
    // existing" (only ever the latest — see latestVersionOnly) stays one
    // click away for the legitimate case of building another platform of a
    // release that's already been started.
    const latestVersion = this.latestVersionNumber;
    const nextVersion = latestVersion ? this.bumpPatch(latestVersion) : '';
    this.buildConfirmation = { clientCode, platform, ...meta, versionNumber: nextVersion, changelogText: '', changelogEntryIds: [] };
    this.buildVersionMode = 'manual';
    this.saveManualVersionAsNew = true;
  }

  /** Switch the version field to free-typed entry, seeded with the currently selected value. */
  useManualVersion(): void {
    this.buildVersionMode = 'manual';
  }

  useVersionList(): void {
    this.buildVersionMode = 'select';
    if (this.buildConfirmation && this.versions.length > 0) {
      this.buildConfirmation.versionNumber = this.versions[0].versionNumber;
    }
  }

  get latestVersionNumber(): string {
    return this.versions.length > 0 ? this.versions[0].versionNumber : '';
  }

  /**
   * "Choose existing" only ever offers the latest version, never the full
   * history — direct feedback: "what is the idea of allow select old
   * version? it should be only new number more than the old one". The one
   * legitimate reason to reuse an existing version number is building a
   * second platform (e.g. winx86 after win) for a release already in
   * progress, which is always the latest one; anything older is exactly the
   * accidental-downgrade case this restricts. Kept as a one-item list (not a
   * plain string) so the template's existing @for/option structure didn't
   * need to change shape.
   */
  get latestVersionOnly(): AppVersion[] {
    return this.versions.length > 0 ? [this.versions[0]] : [];
  }

  /**
   * Bumps the patch component of the current version (e.g. 1.4.2 → 1.4.3).
   * Falls back to appending ".1" for anything that isn't plain x.y.z — good
   * enough for the common case without pretending to be a full semver parser.
   */
  private bumpPatch(current: string): string {
    const match = current.trim().match(/^(\d+)\.(\d+)\.(\d+)$/);
    return match
      ? `${match[1]}.${match[2]}.${Number(match[3]) + 1}`
      : (current ? `${current}.1` : '1.0.0');
  }

  incrementBuildVersion(): void {
    if (!this.buildConfirmation) return;
    this.buildConfirmation.versionNumber = this.bumpPatch(this.buildConfirmation.versionNumber.trim());
    this.buildVersionMode = 'manual';
  }

  private parseVersion(v: string): [number, number, number] | null {
    const m = v.trim().match(/^(\d+)\.(\d+)\.(\d+)$/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  }

  /** Negative when `a` is older than `b`, positive when newer, 0 when equal;
   *  null when either isn't a plain x.y.z string — left unblocked in that case,
   *  same leniency bumpPatch() already has for non-semver strings. */
  private compareVersions(a: string, b: string): number | null {
    const pa = this.parseVersion(a);
    const pb = this.parseVersion(b);
    if (!pa || !pb) return null;
    for (let i = 0; i < 3; i++) {
      if (pa[i] !== pb[i]) return pa[i] - pb[i];
    }
    return 0;
  }

  /**
   * Only meaningful in 'manual' mode — 'select' always uses the latest
   * version, which is always valid (the multi-platform-rebuild case). Blocks
   * Start Build when the typed version is older than the latest known one —
   * the accidental-downgrade case "Choose existing" used to allow by listing
   * every past version.
   */
  get buildVersionError(): string | null {
    if (!this.buildConfirmation || this.buildVersionMode !== 'manual') return null;
    const typed = this.buildConfirmation.versionNumber.trim();
    const latest = this.latestVersionNumber;
    if (!typed || !latest) return null;
    const cmp = this.compareVersions(typed, latest);
    if (cmp !== null && cmp < 0) {
      return `${typed} is older than the latest version (${latest}) — pick a newer number, or use "Choose existing" to rebuild the latest for another platform.`;
    }
    return null;
  }

  /** True when the typed/selected version isn't a known AppVersion — used to offer "save as new version". */
  get buildVersionIsNew(): boolean {
    if (!this.buildConfirmation) return false;
    const v = this.buildConfirmation.versionNumber.trim();
    return !!v && !this.versions.some(x => x.versionNumber === v);
  }

  /** Kick off the generic (client-less) installer build — routes through the same
   *  Confirm-Build + Build-Log modals as a per-client build via the GENERIC sentinel. */
  requestGenericBuild(platform: string = 'win'): void {
    this.requestBuild(ClientsComponent.GENERIC, platform);
  }

  get isGenericBuild(): boolean {
    return this.buildStatus?.clientCode === ClientsComponent.GENERIC;
  }

  cancelBuildConfirmation(): void {
    this.buildConfirmation = null;
  }

  onChangelogSubmitted(selection: ChangelogSelection): void {
    if (this.buildConfirmation) {
      this.buildConfirmation.changelogText = selection.text;
      this.buildConfirmation.changelogEntryIds = selection.ids;
    }
    this.showChangelogPicker = false;
  }

  confirmBuild(): void {
    if (!this.buildConfirmation) return;
    const { clientCode, platform, versionNumber, changelogText, changelogEntryIds } = this.buildConfirmation;
    const shouldSaveVersion = this.buildVersionMode === 'manual'
      && this.saveManualVersionAsNew
      && this.buildVersionIsNew;
    this.buildConfirmation = null;

    if (shouldSaveVersion) {
      this.appVersionService.create({
        versionNumber,
        releaseDate: new Date().toISOString().slice(0, 10),
        changelogText,
        changelogEntryIds
      }).subscribe({
        next: (v) => {
          this.versions = [v, ...this.versions];
          this.triggerBuild(clientCode, platform, versionNumber);
        },
        error: () => {
          // Version-record creation is a convenience (changelog.txt lookup) — a failure
          // here (e.g. duplicate versionNumber from a race) shouldn't block the build.
          this.triggerBuild(clientCode, platform, versionNumber);
        }
      });
      return;
    }

    // Version already exists (picked from the list, or manually typed but not
    // saved as new) — only touch its changelogText if the admin actually picked
    // one here, so re-running a build without opening the picker never wipes
    // out a changelog that was set earlier.
    const existing = this.versions.find(v => v.versionNumber === versionNumber);
    if (existing && changelogText.trim()) {
      this.appVersionService.update(existing.id, {
        versionNumber: existing.versionNumber,
        releaseDate: existing.releaseDate,
        changelogText,
        changelogEntryIds
      }).subscribe({
        next: (v) => {
          this.versions = this.versions.map(x => x.id === v.id ? v : x);
          this.triggerBuild(clientCode, platform, versionNumber);
        },
        error: () => {
          this.triggerBuild(clientCode, platform, versionNumber);
        }
      });
      return;
    }

    this.triggerBuild(clientCode, platform, versionNumber);
  }

  private triggerBuild(clientCode: string, platform: string, version: string): void {
    const generic = clientCode === ClientsComponent.GENERIC;
    const start$ = generic
      ? this.clientService.triggerGenericBuild(platform, version)
      : this.clientService.triggerBuild(clientCode, platform, version);
    start$.subscribe({
      next: (status) => {
        this.buildStatus = status;
        this.showBuildModal = true;
        this.startPolling(clientCode);
      },
      error: (err) => {
        if (err.status === 409) {
          const status$ = generic
            ? this.clientService.getGenericBuildStatus()
            : this.clientService.getBuildStatus(clientCode);
          status$.subscribe(status => {
            this.buildStatus = status;
            this.showBuildModal = true;
            this.startPolling(clientCode);
          });
        } else {
          // `error` is the shape /generic-build returns when it refuses — most often "this version
          // has no release note", whose text names exactly what to go and fill in. Read it first,
          // or a message written to be actionable gets replaced by a generic HTTP one.
          const reason = err.error?.error || err.error?.message || err.message;
          alert(`Failed to start build: ${reason}`);
        }
      }
    });
  }

  closeBuildModal(): void {
    this.showBuildModal = false;
    if (this.buildStatus?.status !== 'BUILDING') {
      this.stopPolling();
    }
  }

  // -- History --

  showHistory(clientCode: string): void {
    this.historyClientCode = clientCode;
    const history$ = clientCode === ClientsComponent.GENERIC
      ? this.clientService.getGenericBuildHistory()
      : this.clientService.getBuildHistory(clientCode);
    history$.subscribe(history => {
      this.buildHistory = history;
      this.showHistoryModal = true;
    });
  }

  closeHistoryModal(): void {
    this.showHistoryModal = false;
  }

  formatDuration(seconds?: number): string {
    if (seconds == null) return '—';
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return m > 0 ? `${m}m ${s}s` : `${s}s`;
  }

  // -- Polling --

  private startPolling(clientCode: string): void {
    this.stopPolling();
    const generic = clientCode === ClientsComponent.GENERIC;
    this.pollInterval = setInterval(() => {
      const status$ = generic
        ? this.clientService.getGenericBuildStatus()
        : this.clientService.getBuildStatus(clientCode);
      status$.subscribe({
        next: (status) => {
          this.buildStatus = status;
          this.scrollLogToBottom();
          if (status.status !== 'BUILDING') this.stopPolling();
        },
        error: () => this.stopPolling()
      });
    }, 2000);
  }

  private stopPolling(): void {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
  }

  private scrollLogToBottom(): void {
    setTimeout(() => {
      const el = this.buildLogContainer?.nativeElement;
      if (el) el.scrollTop = el.scrollHeight;
    }, 50);
  }
}
