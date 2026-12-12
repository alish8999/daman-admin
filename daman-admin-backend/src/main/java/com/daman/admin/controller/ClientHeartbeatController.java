package com.daman.admin.controller;

import com.daman.admin.entity.ClientHeartbeat;
import com.daman.admin.entity.License;
import com.daman.admin.repository.ClientConfigRepository;
import com.daman.admin.repository.ClientHeartbeatRepository;
import com.daman.admin.repository.LicenseRepository;
import com.daman.admin.service.LicenseKeyService;
import com.daman.admin.service.TrialPresetService;
import lombok.Data;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Locale;

/**
 * Receives the daily "I am running" report from an installed client.
 *
 * <p>Anonymous, like its neighbours in {@code AuthFilter.PUBLIC_PATHS} — a shipped POS install
 * holds no admin credential. Anonymous is not the same as unverified: the body carries the
 * licence this machine was issued, and a report is only recorded when {@code clientCode},
 * {@code machineId} and {@code licenseKey} together match an ACTIVE licence row. Forging
 * another shop's activity therefore requires their licence file, which is the same bar as
 * running their software.
 *
 * <p><b>Every outcome is 200 with an empty body.</b> Three separate reasons, and all three
 * matter:
 * <ul>
 *   <li>A prober learns nothing. "404 unknown client" versus "200 accepted" would turn this
 *       into an oracle for which client codes exist.</li>
 *   <li>A client whose licence has been revoked or re-issued does not start retrying, logging
 *       errors, or showing anything to a cashier. It reports into the void, exactly as the
 *       design requires.</li>
 *   <li>The caller has nothing to do with the answer either way. It is fire-and-forget by
 *       design; giving it a failure to handle would only create a way for this to matter.</li>
 * </ul>
 */
@Slf4j
@RestController
@RequiredArgsConstructor
public class ClientHeartbeatController {

    /**
     * How close together two reports from one installation may be before the second is
     * dropped.
     *
     * <p>The client sends on boot and then every few hours, but a till that is switched off and on
     * repeatedly — or a shop that restarts the app to clear a problem — would otherwise write a
     * row per restart, and the history would stop meaning "one report a day". Twelve hours
     * rather than twenty-four so a genuine once-a-day schedule is never silently skipped
     * because yesterday's report happened to land slightly later in the day.
     */
    private static final int MIN_HOURS_BETWEEN = 12;

    private final ClientHeartbeatRepository heartbeatRepository;
    private final LicenseRepository licenseRepository;
    private final ClientConfigRepository clientConfigRepository;
    private final LicenseKeyService licenseKeyService;

    /**
     * Last-seen for every client that has ever reported, for the portal's Clients list.
     *
     * <p>Behind the admin session (not under {@code /api/public/}), and one query rather than
     * one per client — the list renders a row per client, and a per-row query is the kind of
     * thing that is invisible at twenty clients and is the slowest page in the portal at two
     * hundred.
     *
     * <p>Returns only what has actually been reported. A client with no row is simply absent,
     * and the portal decides what to call that — which matters more than it looks during
     * rollout, when "never reported" mostly means "has not taken the update yet" rather than
     * "has stopped trading".
     */
    @GetMapping("/api/client-heartbeats/latest")
    public List<LatestHeartbeat> latest() {
        return heartbeatRepository.findLatestPerClient().stream()
                .map(r -> new LatestHeartbeat(
                        (String) r[0],
                        (LocalDateTime) r[1],
                        (LocalDate) r[2],
                        (String) r[3],
                        (LocalDate) r[4],
                        (String) r[5],
                        (Integer) r[6],
                        (Integer) r[7],
                        (String) r[8],
                        (String) r[9],
                        (String) r[10],
                        (String) r[11],
                        (Long) r[12],
                        (Long) r[13],
                        (Long) r[14],
                        (Long) r[15]))
                .toList();
    }

    /** One client's reported history, newest first, for the client detail view. */
    @GetMapping("/api/client-heartbeats/{clientCode}")
    public List<ClientHeartbeat> history(@PathVariable String clientCode) {
        return heartbeatRepository.findByClientCodeOrderByReceivedAtDesc(clientCode);
    }

    public record LatestHeartbeat(
            String clientCode,
            LocalDateTime lastSeenAt,
            LocalDate lastSaleOn,
            String appVersion,
            /** Null means the shop reported and has NO backup at all — the answer, not a gap. */
            LocalDate lastBackupOn,
            String baseCurrency,
            Integer bootSeconds,
            Integer dbSizeMb,
            String storeType,
            /** "desktop" or "hosted". */
            String deviceType,
            String osName,
            String osVersion,
            Long ramMb,
            Long productCount,
            Long categoryCount,
            Long salesLast7Days) {}

    @PostMapping("/api/public/client-heartbeat")
    public ResponseEntity<Void> receive(@RequestBody HeartbeatRequest body) {
        try {
            record(body);
        } catch (Exception e) {
            // A heartbeat is the least important thing this server does. It must never return a
            // 500 that a client might interpret, retry, or surface — and it must never take the
            // portal down with it.
            log.warn("Heartbeat rejected for {}: {}",
                    body != null ? body.getClientCode() : "(no body)", e.toString());
        }
        return ResponseEntity.ok().build();
    }

    private void record(HeartbeatRequest body) {
        if (body == null || isBlank(body.getClientCode())
                || isBlank(body.getMachineId()) || isBlank(body.getLicenseKey())) {
            return;
        }

        // findAll…OrderByIdDesc, not the Optional variant: two ACTIVE rows for one
        // machine+client is possible after a re-issue, and the Optional form throws on it.
        // Dropping a real heartbeat because a licence was re-issued would be absurd.
        List<License> active = licenseRepository.findAllByMachineIdAndClientCodeAndStatusOrderByIdDesc(
                body.getMachineId(), body.getClientCode(), "ACTIVE");
        // previousLicenseKey is accepted too, and that is not laxness — it is the difference
        // between a signal and a lie. A renewal or a v2 re-issue ROTATES licence_key in place,
        // while the client only picks the new one up when LicenseRenewalScheduler next polls,
        // every 12 hours. Matching on the current key alone would silently drop reports from a
        // perfectly healthy shop for up to half a day after every renewal — and in the portal
        // that gap is indistinguishable from "this shop has closed", which is the exact
        // question this whole feature exists to answer.
        boolean keyMatches = active.stream().anyMatch(l ->
                body.getLicenseKey().equals(l.getLicenseKey())
                        || body.getLicenseKey().equals(l.getPreviousLicenseKey()));
        if (!keyMatches) return;

        syncStoreType(body, active);

        LocalDateTime now = LocalDateTime.now();
        if (heartbeatRepository.existsByClientCodeAndMachineIdAndReceivedAtAfter(
                body.getClientCode(), body.getMachineId(), now.minusHours(MIN_HOURS_BETWEEN))
                && !versionChanged(body)) {
            // Inside the window: no new row, but the newest row is refreshed, so "last seen" and
            // the counts are current. Before this, a report inside the window was dropped whole
            // and the portal could be up to 12 hours behind a till that was reporting fine.
            heartbeatRepository
                    .findFirstByClientCodeAndMachineIdOrderByReceivedAtDesc(body.getClientCode(), body.getMachineId())
                    .ifPresent(latest -> {
                        latest.setLastReportAt(now);
                        applySnapshot(latest, body);
                        heartbeatRepository.save(latest);
                    });
            return;
        }

        ClientHeartbeat row = new ClientHeartbeat();
        row.setClientCode(body.getClientCode());
        row.setMachineId(body.getMachineId());
        row.setAppVersion(trimToLength(body.getAppVersion(), 40));
        // Server time, never the client's: a till with a wrong clock must not be able to place
        // a heartbeat in the future or bury one in the past.
        row.setReceivedAt(now);
        row.setLastReportAt(now);
        applySnapshot(row, body);
        heartbeatRepository.save(row);
    }

    /** Everything the report says about the shop's current state (not identity, not timing). */
    private static void applySnapshot(ClientHeartbeat row, HeartbeatRequest body) {
        row.setLastSaleOn(body.getLastSaleOn());
        row.setTotalSales(nonNegativeLong(body.getTotalSales()));
        row.setActiveUserCount(nonNegative(body.getActiveUserCount()));
        row.setLastBackupOn(body.getLastBackupOn());
        row.setBaseCurrency(trimToLength(body.getBaseCurrency(), 8));
        row.setBootSeconds(nonNegative(body.getBootSeconds()));
        row.setDbSizeMb(nonNegative(body.getDbSizeMb()));
        row.setStoreType(trimToLength(body.getStoreType(), 40));
        row.setDeviceType(trimToLength(body.getDeviceType(), 20));
        row.setOsName(trimToLength(body.getOsName(), 60));
        row.setOsVersion(trimToLength(body.getOsVersion(), 60));
        row.setOsArch(trimToLength(body.getOsArch(), 20));
        row.setCpuCores(nonNegative(body.getCpuCores()));
        row.setRamMb(nonNegativeLong(body.getRamMb()));
        row.setProductCount(nonNegativeLong(body.getProductCount()));
        row.setCategoryCount(nonNegativeLong(body.getCategoryCount()));
        row.setSalesLast7Days(nonNegativeLong(body.getSalesLast7Days()));
    }

    /**
     * The shop type the installation actually runs as wins over the portal's stored value.
     *
     * <p>Owner's rule (2026-12-05): if a till reports a different shop type than the client's
     * config here, the config is corrected to match. Only a KNOWN type is ever written, and only
     * after the licence check above, so a malformed or forged report cannot put junk into a
     * client's config.
     */
    private void syncStoreType(HeartbeatRequest body, List<License> active) {
        String reported = body.getStoreType() == null ? null
                : body.getStoreType().trim().toLowerCase(Locale.ROOT);
        if (isBlank(reported) || !TrialPresetService.KNOWN_STORE_TYPES.contains(reported)) return;
        // When the key itself carries a shop type, the portal chose it and signed it: the till's
        // report is just its copy, possibly one key behind (it collects a re-minted key on its next
        // renewal poll). Writing that back undid the owner's change on the client page (owner's
        // report, 2026-12-12). Only a key with NO signed type, where the till falls back to its
        // bundled client.config.json, still lets the report correct the portal.
        boolean keySignsType = active.stream().anyMatch(l ->
                licenseKeyService.signedStoreType(l.getLicenseKey()) != null);
        if (keySignsType) return;
        clientConfigRepository.findByClientCode(body.getClientCode()).ifPresent(config -> {
            if (reported.equals(config.getStoreType())) return;
            log.info("Client {} reports shop type '{}' — updating stored '{}'",
                    body.getClientCode(), reported, config.getStoreType());
            config.setStoreType(reported);
            clientConfigRepository.save(config);
        });
    }

    /**
     * Whether this report carries a different {@code appVersion} than the last one stored for the
     * same installation — in which case {@link #MIN_HOURS_BETWEEN} is waived and the report is kept.
     *
     * <p>Without this, the one event most worth seeing promptly was the one most likely to be
     * dropped. A shop opens the till in the morning (report stored, old version), updates at
     * midday and restarts: that restart's report lands ~3 hours later and the window swallows it,
     * so the portal still shows the old version until the next morning. Updates happen during the
     * day, which is exactly when the window is closed.
     *
     * <p>It cannot reopen the flood the window exists to stop: restarting the app repeatedly
     * reports the SAME version every time and is still dropped. Only a version change gets through,
     * and a version can only change by installing one.
     *
     * <p>A null/blank version on either side is treated as "no change" — a client that cannot
     * report its version must not be able to write a row per restart.
     */
    private boolean versionChanged(HeartbeatRequest body) {
        String reported = trimToLength(body.getAppVersion(), 40);
        if (isBlank(reported)) return false;
        return heartbeatRepository
                .findFirstByClientCodeAndMachineIdOrderByReceivedAtDesc(body.getClientCode(), body.getMachineId())
                .map(ClientHeartbeat::getAppVersion)
                .filter(previous -> !isBlank(previous))
                .map(previous -> !reported.equals(previous))
                .orElse(false);
    }

    private static boolean isBlank(String s) { return s == null || s.isBlank(); }

    /** Defensive: these land in a column, and nothing upstream guarantees a sane length. */
    private static String trimToLength(String s, int max) {
        if (s == null) return null;
        String t = s.trim();
        return t.length() <= max ? t : t.substring(0, max);
    }

    /** A negative count is meaningless and would only corrupt a future average. */
    private static Long nonNegativeLong(Long n) {
        if (n == null) return null;
        return n < 0 ? 0L : n;
    }

    private static Integer nonNegative(Integer n) {
        if (n == null) return null;
        return n < 0 ? 0 : n;
    }

    @Data
    public static class HeartbeatRequest {
        private String clientCode;
        private String machineId;
        private String licenseKey;
        private String appVersion;
        /** Date only — the question is which day the shop last sold, not at what time. */
        private LocalDate lastSaleOn;
        private Long totalSales;
        private Integer activeUserCount;
        /** Date only, like {@link #lastSaleOn} — see ClientHeartbeat.lastBackupOn. */
        private LocalDate lastBackupOn;
        private String baseCurrency;
        private Integer bootSeconds;
        private Integer dbSizeMb;
        private String storeType;
        /** "desktop" or "hosted". */
        private String deviceType;
        private String osName;
        private String osVersion;
        private String osArch;
        private Integer cpuCores;
        private Long ramMb;
        private Long productCount;
        private Long categoryCount;
        private Long salesLast7Days;
    }
}
