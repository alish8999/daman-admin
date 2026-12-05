import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';

/** The newest report from one client. Absent entirely for a client that has never reported. */
export interface LatestHeartbeat {
  clientCode: string;
  /** Server time the report arrived — never a timestamp the client chose. */
  lastSeenAt: string;
  /** The day that till last rang up a sale, or null if it never has. */
  lastSaleOn: string | null;
  appVersion: string | null;
  /**
   * Newest backup file on that machine. Null from a reporting client means NO BACKUP EXISTS —
   * the answer, not a gap. Null from a client too old to report it means unknown; `baseCurrency`
   * is the tell, since the two shipped together.
   */
  lastBackupOn: string | null;
  /** The installation's LOCKED base currency, not what a config file claims. */
  baseCurrency: string | null;
  /** Seconds from launch to the backend being ready, as that machine measured it. */
  bootSeconds: number | null;
  dbSizeMb: number | null;
  /** Shop type the install runs as, e.g. "cafe". Null from clients too old to report it. */
  storeType: string | null;
  /** "desktop" (the shop's own PC) or "hosted" (a store on our server). */
  deviceType: string | null;
  osName: string | null;
  osVersion: string | null;
  ramMb: number | null;
  productCount: number | null;
  categoryCount: number | null;
  /** Sales rung up today and in the six days before it. */
  salesLast7Days: number | null;
}

/** One stored report, for the client detail view. */
export interface HeartbeatRow extends LatestHeartbeat {
  id: number;
  machineId: string;
  /** All-time sale count on that installation — cumulative, so deltas are a subtraction. */
  totalSales: number | null;
  activeUserCount: number | null;
}

/**
 * What installed clients have reported about themselves.
 *
 * Read-only from the portal's side: the write path is the anonymous endpoint the clients
 * themselves post to, which lives on the same controller but under /api/public/.
 */
@Injectable({ providedIn: 'root' })
export class ClientHeartbeatService {

  constructor(private http: HttpClient) {}

  /** Newest report per client, in one request — the Clients list renders a row per client. */
  latest(): Observable<LatestHeartbeat[]> {
    return this.http.get<LatestHeartbeat[]>(`${environment.apiUrl}/api/client-heartbeats/latest`);
  }

  history(clientCode: string): Observable<HeartbeatRow[]> {
    return this.http.get<HeartbeatRow[]>(
      `${environment.apiUrl}/api/client-heartbeats/${encodeURIComponent(clientCode)}`);
  }
}
