package com.daman.admin.controller;

import com.daman.admin.entity.ClientHeartbeat;
import com.daman.admin.entity.License;
import com.daman.admin.entity.ClientConfig;
import com.daman.admin.repository.ClientConfigRepository;
import com.daman.admin.repository.ClientHeartbeatRepository;
import com.daman.admin.repository.LicenseRepository;
import com.daman.admin.service.LicenseKeyService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * What the portal is allowed to believe.
 *
 * <p>Every one of these returns 200 — that is the contract, so "was it accepted" is asserted by
 * whether a row was saved, never by the status code.
 */
@ExtendWith(MockitoExtension.class)
class ClientHeartbeatControllerTest {

    private static final String CODE = "shop-7";
    private static final String MACHINE = "machine-abc";
    private static final String KEY = "licence-key-current";

    @Mock private ClientHeartbeatRepository heartbeatRepository;
    @Mock private LicenseRepository licenseRepository;
    @Mock private ClientConfigRepository clientConfigRepository;
    @Mock private LicenseKeyService licenseKeyService;
    @InjectMocks private ClientHeartbeatController controller;

    private License active;

    @BeforeEach
    void setUp() {
        active = new License();
        active.setClientCode(CODE);
        active.setMachineId(MACHINE);
        active.setLicenseKey(KEY);
        active.setStatus("ACTIVE");
        lenient().when(heartbeatRepository.existsByClientCodeAndMachineIdAndReceivedAtAfter(
                anyString(), anyString(), any())).thenReturn(false);
    }

    private ClientHeartbeatController.HeartbeatRequest request(String key) {
        ClientHeartbeatController.HeartbeatRequest r = new ClientHeartbeatController.HeartbeatRequest();
        r.setClientCode(CODE);
        r.setMachineId(MACHINE);
        r.setLicenseKey(key);
        r.setAppVersion("1.3.5");
        r.setLastSaleOn(LocalDate.of(2026, 11, 5));
        r.setTotalSales(412L);
        r.setActiveUserCount(3);
        return r;
    }

    private void licenceLookupReturns(List<License> licences) {
        when(licenseRepository.findAllByMachineIdAndClientCodeAndStatusOrderByIdDesc(
                MACHINE, CODE, "ACTIVE")).thenReturn(licences);
    }

    @Test
    @DisplayName("a valid heartbeat is recorded, with the server's own clock")
    void validHeartbeatIsRecorded() {
        licenceLookupReturns(List.of(active));
        LocalDateTime before = LocalDateTime.now().minusSeconds(1);

        controller.receive(request(KEY));

        ArgumentCaptor<ClientHeartbeat> captor = ArgumentCaptor.forClass(ClientHeartbeat.class);
        verify(heartbeatRepository).save(captor.capture());
        ClientHeartbeat saved = captor.getValue();
        assertThat(saved.getClientCode()).isEqualTo(CODE);
        assertThat(saved.getTotalSales()).isEqualTo(412L);
        assertThat(saved.getLastSaleOn()).isEqualTo(LocalDate.of(2026, 11, 5));
        // Server time, not anything the client sent — a till with a wrong clock must not be able
        // to place a heartbeat in the future or bury one in the past.
        assertThat(saved.getReceivedAt()).isAfter(before);
    }

    @Test
    @DisplayName("a licence key rotated by renewal is still accepted via previousLicenseKey")
    void rotatedKeyStillAccepted() {
        // Renewal rotates licence_key in place and the client only picks the new one up on its
        // next 12-hourly poll. Without this, every renewal would blank a healthy shop out of the
        // portal for half a day, which reads exactly like "this shop has closed".
        active.setLicenseKey("licence-key-rotated");
        active.setPreviousLicenseKey(KEY);
        licenceLookupReturns(List.of(active));

        controller.receive(request(KEY));

        verify(heartbeatRepository).save(any(ClientHeartbeat.class));
    }

    @Test
    @DisplayName("a heartbeat with an unknown licence key records nothing")
    void unknownKeyRecordsNothing() {
        licenceLookupReturns(List.of(active));

        controller.receive(request("not-this-shops-key"));

        verify(heartbeatRepository, never()).save(any());
    }

    @Test
    @DisplayName("no ACTIVE licence for that machine records nothing")
    void noActiveLicenceRecordsNothing() {
        licenceLookupReturns(List.of());

        controller.receive(request(KEY));

        verify(heartbeatRepository, never()).save(any());
    }

    @Test
    @DisplayName("a second heartbeat inside the dedup window is dropped")
    void duplicateInsideWindowIsDropped() {
        licenceLookupReturns(List.of(active));
        when(heartbeatRepository.existsByClientCodeAndMachineIdAndReceivedAtAfter(
                anyString(), anyString(), any())).thenReturn(true);

        controller.receive(request(KEY));

        // Costs nothing to drop: totalSales is cumulative, so the next accepted report carries
        // the whole picture again. This is why the payload is not a delta.
        verify(heartbeatRepository, never()).save(any());
    }

    /**
     * The one event worth seeing promptly was the one the window was most likely to swallow: a
     * shop reports in the morning, updates at midday, and that restart's report lands hours
     * later — inside the window — so the portal kept showing the old version until the next day.
     */
    @Test
    @DisplayName("inside the window, a CHANGED app version is kept anyway")
    void versionChangeInsideWindowIsKept() {
        licenceLookupReturns(List.of(active));
        when(heartbeatRepository.existsByClientCodeAndMachineIdAndReceivedAtAfter(
                anyString(), anyString(), any())).thenReturn(true);
        ClientHeartbeat previous = new ClientHeartbeat();
        previous.setAppVersion("1.3.4");                       // request() reports 1.3.5
        when(heartbeatRepository.findFirstByClientCodeAndMachineIdOrderByReceivedAtDesc(CODE, MACHINE))
                .thenReturn(Optional.of(previous));

        controller.receive(request(KEY));

        ArgumentCaptor<ClientHeartbeat> saved = ArgumentCaptor.forClass(ClientHeartbeat.class);
        verify(heartbeatRepository).save(saved.capture());
        assertThat(saved.getValue().getAppVersion()).isEqualTo("1.3.5");
    }

    /**
     * Restarting the till repeatedly reports the SAME version, and must not add a row. Since
     * 2026-12-05 it refreshes the newest row in place (see insideWindowRefreshesNewestRow), so
     * the assertion is "no NEW row", not "nothing saved".
     */
    @Test
    @DisplayName("inside the window, an UNCHANGED app version adds no new row")
    void sameVersionInsideWindowIsStillDropped() {
        licenceLookupReturns(List.of(active));
        when(heartbeatRepository.existsByClientCodeAndMachineIdAndReceivedAtAfter(
                anyString(), anyString(), any())).thenReturn(true);
        ClientHeartbeat previous = new ClientHeartbeat();
        previous.setAppVersion("1.3.5");
        when(heartbeatRepository.findFirstByClientCodeAndMachineIdOrderByReceivedAtDesc(CODE, MACHINE))
                .thenReturn(Optional.of(previous));

        controller.receive(request(KEY));

        ArgumentCaptor<ClientHeartbeat> saved = ArgumentCaptor.forClass(ClientHeartbeat.class);
        verify(heartbeatRepository).save(saved.capture());
        assertThat(saved.getValue()).isSameAs(previous);
    }

    /** A client that cannot report a version must not be able to write a row per restart. */
    @Test
    @DisplayName("inside the window, a blank app version adds no new row rather than counting as a change")
    void blankVersionInsideWindowIsDropped() {
        licenceLookupReturns(List.of(active));
        when(heartbeatRepository.existsByClientCodeAndMachineIdAndReceivedAtAfter(
                anyString(), anyString(), any())).thenReturn(true);
        ClientHeartbeatController.HeartbeatRequest r = request(KEY);
        r.setAppVersion(null);

        controller.receive(r);

        // No newest row stubbed, so nothing to refresh, and no new row either.
        verify(heartbeatRepository, never()).save(any());
    }

    @Test
    @DisplayName("the four fleet-health fields are stored")
    void fleetHealthFieldsAreStored() {
        licenceLookupReturns(List.of(active));
        ClientHeartbeatController.HeartbeatRequest r = request(KEY);
        r.setLastBackupOn(LocalDate.of(2026, 11, 20));
        r.setBaseCurrency("SYP");
        r.setBootSeconds(31);
        r.setDbSizeMb(42);

        controller.receive(r);

        ArgumentCaptor<ClientHeartbeat> saved = ArgumentCaptor.forClass(ClientHeartbeat.class);
        verify(heartbeatRepository).save(saved.capture());
        assertThat(saved.getValue().getLastBackupOn()).isEqualTo(LocalDate.of(2026, 11, 20));
        assertThat(saved.getValue().getBaseCurrency()).isEqualTo("SYP");
        assertThat(saved.getValue().getBootSeconds()).isEqualTo(31);
        assertThat(saved.getValue().getDbSizeMb()).isEqualTo(42);
    }

    /** A shop that has never backed up reports null, and null is the answer worth seeing. */
    @Test
    @DisplayName("a null lastBackupOn is stored as null, not defaulted")
    void neverBackedUpStoresNull() {
        licenceLookupReturns(List.of(active));

        controller.receive(request(KEY));                      // request() sets no backup date

        ArgumentCaptor<ClientHeartbeat> saved = ArgumentCaptor.forClass(ClientHeartbeat.class);
        verify(heartbeatRepository).save(saved.capture());
        assertThat(saved.getValue().getLastBackupOn()).isNull();
    }

    @Test
    @DisplayName("a malformed body is ignored rather than throwing")
    void malformedBodyIsIgnored() {
        ClientHeartbeatController.HeartbeatRequest empty =
                new ClientHeartbeatController.HeartbeatRequest();

        assertThat(controller.receive(empty).getStatusCode().value()).isEqualTo(200);
        assertThat(controller.receive(null).getStatusCode().value()).isEqualTo(200);
        verify(heartbeatRepository, never()).save(any());
    }

    @Test
    @DisplayName("every outcome is 200, so the endpoint is not an oracle for which clients exist")
    void everyOutcomeIs200() {
        licenceLookupReturns(List.of());

        assertThat(controller.receive(request(KEY)).getStatusCode().value()).isEqualTo(200);
    }

    @Test
    @DisplayName("a repository failure never escapes to the caller")
    void repositoryFailureIsSwallowed() {
        when(licenseRepository.findAllByMachineIdAndClientCodeAndStatusOrderByIdDesc(
                anyString(), anyString(), anyString())).thenThrow(new RuntimeException("db down"));

        // A heartbeat is the least important thing this server does; it must never return a 500
        // a client might retry, nor take the portal down with it.
        assertThat(controller.receive(request(KEY)).getStatusCode().value()).isEqualTo(200);
    }

    @Test
    @DisplayName("inside the window, the newest row is refreshed instead of a new row being written")
    void insideWindowRefreshesNewestRow() {
        licenceLookupReturns(List.of(active));
        when(heartbeatRepository.existsByClientCodeAndMachineIdAndReceivedAtAfter(
                anyString(), anyString(), any())).thenReturn(true);
        ClientHeartbeat newest = new ClientHeartbeat();
        newest.setClientCode(CODE);
        newest.setMachineId(MACHINE);
        newest.setAppVersion("1.3.5");
        newest.setReceivedAt(LocalDateTime.now().minusHours(3));
        newest.setTotalSales(400L);
        when(heartbeatRepository.findFirstByClientCodeAndMachineIdOrderByReceivedAtDesc(CODE, MACHINE))
                .thenReturn(Optional.of(newest));

        ClientHeartbeatController.HeartbeatRequest r = request(KEY);
        r.setProductCount(120L);
        r.setSalesLast7Days(35L);
        controller.receive(r);

        ArgumentCaptor<ClientHeartbeat> saved = ArgumentCaptor.forClass(ClientHeartbeat.class);
        verify(heartbeatRepository).save(saved.capture());
        assertThat(saved.getValue()).isSameAs(newest);
        assertThat(newest.getLastReportAt()).isAfter(newest.getReceivedAt());
        assertThat(newest.getTotalSales()).isEqualTo(412L);
        assertThat(newest.getProductCount()).isEqualTo(120L);
        assertThat(newest.getSalesLast7Days()).isEqualTo(35L);
    }

    @Test
    @DisplayName("the new usage and device fields are stored")
    void usageAndDeviceFieldsAreStored() {
        licenceLookupReturns(List.of(active));
        ClientHeartbeatController.HeartbeatRequest r = request(KEY);
        r.setStoreType("cafe");
        r.setDeviceType("desktop");
        r.setOsName("Windows 10");
        r.setOsVersion("10.0");
        r.setOsArch("amd64");
        r.setCpuCores(4);
        r.setRamMb(8192L);
        r.setProductCount(250L);
        r.setCategoryCount(12L);
        r.setSalesLast7Days(-3L);
        controller.receive(r);

        ArgumentCaptor<ClientHeartbeat> saved = ArgumentCaptor.forClass(ClientHeartbeat.class);
        verify(heartbeatRepository).save(saved.capture());
        ClientHeartbeat row = saved.getValue();
        assertThat(row.getStoreType()).isEqualTo("cafe");
        assertThat(row.getDeviceType()).isEqualTo("desktop");
        assertThat(row.getOsName()).isEqualTo("Windows 10");
        assertThat(row.getRamMb()).isEqualTo(8192L);
        assertThat(row.getCpuCores()).isEqualTo(4);
        assertThat(row.getProductCount()).isEqualTo(250L);
        assertThat(row.getCategoryCount()).isEqualTo(12L);
        assertThat(row.getSalesLast7Days()).isZero();
        assertThat(row.getLastReportAt()).isEqualTo(row.getReceivedAt());
    }

    @Test
    @DisplayName("a reported shop type that differs from the portal's updates the client's config")
    void differentShopTypeUpdatesConfig() {
        licenceLookupReturns(List.of(active));
        ClientConfig config = new ClientConfig();
        config.setClientCode(CODE);
        config.setStoreType("general");
        when(clientConfigRepository.findByClientCode(CODE)).thenReturn(Optional.of(config));

        ClientHeartbeatController.HeartbeatRequest r = request(KEY);
        r.setStoreType("Cafe");
        controller.receive(r);

        assertThat(config.getStoreType()).isEqualTo("cafe");
        verify(clientConfigRepository).save(config);
    }

    @Test
    @DisplayName("an unknown shop type, or one from an unverified licence, never touches the config")
    void unknownOrUnverifiedShopTypeIsIgnored() {
        licenceLookupReturns(List.of(active));
        ClientHeartbeatController.HeartbeatRequest r = request(KEY);
        r.setStoreType("not-a-type");
        controller.receive(r);

        ClientHeartbeatController.HeartbeatRequest forged = request("some-other-key");
        forged.setStoreType("cafe");
        controller.receive(forged);

        verify(clientConfigRepository, never()).findByClientCode(anyString());
        verify(clientConfigRepository, never()).save(any());
    }

    @Test
    @DisplayName("a key that signs a shop type wins: a till one key behind cannot undo the owner's change")
    void signedShopTypeIsNotOverwrittenByReport() {
        licenceLookupReturns(List.of(active));
        when(licenseKeyService.signedStoreType(KEY)).thenReturn("barber");

        ClientHeartbeatController.HeartbeatRequest r = request(KEY);
        r.setStoreType("restaurant");
        controller.receive(r);

        verify(clientConfigRepository, never()).save(any());
    }
}
