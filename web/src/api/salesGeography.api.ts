/**
 * Sales geography shared by Market overview and Recruitment.
 * Counts are current operational state, not funnel-event counts.
 */
import { API_BASE_URL } from "./config";
import { readAuthHeaders } from "../lib/authHeaders";

export type SalesGeoCounts = {
  sellers: number;
  verifiedSellers: number;
  buyers: number;
  verifiedBuyers: number;
  contractedBuyers: number;
  scouts: number;
  lots: number;
  verifiedLots: number;
  confirmedLots: number;
  birdsListed: number;
  demands: number;
  demandBirds: number;
  committedMatches: number;
  committedBirds: number;
};

export type SalesGeoPlace = SalesGeoCounts & {
  district: string;
  sector: string | null;
};

export type SalesGeographySnapshot = {
  available: boolean;
  reason?: string | null;
  generatedAt: string;
  definitions: Record<string, string>;
  totals: SalesGeoCounts;
  places: SalesGeoPlace[];
};

export type SalesGeoArea = {
  district: string;
  sector?: string | null;
};

export type SalesGeoLot = {
  lotId: string;
  farmLabel: string;
  district: string | null;
  sector: string | null;
  birdCount: number;
  status: string | null;
  verificationStatus: string | null;
  scoutConfirmedAt: string | null;
  readyFrom: string | null;
  readyTo: string | null;
  askPricePerKg: number | null;
  assignedScoutName: string | null;
};

export type SalesGeoBuyer = {
  buyerId: string;
  contactId: string | null;
  name: string;
  buyerType: string;
  district: string | null;
  sector: string | null;
  weeklyBirdsMin: number | null;
  weeklyBirdsMax: number | null;
  verificationStatus: string | null;
};

export type SalesGeoSeller = {
  profileId: string;
  contactId: string | null;
  displayName: string;
  district: string | null;
  sector: string | null;
  verificationStatus: string | null;
  published: boolean;
};

export type SalesGeoScout = {
  userId: string;
  contactId: string | null;
  name: string;
  district: string | null;
  sector: string | null;
  approvedAt: string | null;
};

export type SalesGeoContractedBuyer = {
  contactId: string;
  name: string;
  district: string | null;
  sector: string | null;
  signedAt: string | null;
  approvedAt: string | null;
};

export type SalesGeoDemand = {
  demandId: string;
  buyerId: string | null;
  contactId: string | null;
  buyerName: string;
  birdsNeeded: number;
  neededFrom: string | null;
  neededTo: string | null;
  status: string | null;
};

export type SalesGeoMatch = {
  matchId: string;
  lotId: string;
  farmLabel: string;
  buyerName: string;
  birds: number;
  status: string | null;
  readyDate: string | null;
};

export type SalesGeoAreaDetail = {
  available: boolean;
  generatedAt: string;
  area: { district: string; sector: string | null };
  counts: SalesGeoCounts;
  districtDemand: { demands: number; demandBirds: number; scope: "district" };
  definitions: Record<string, string>;
  lots: SalesGeoLot[];
  buyers: SalesGeoBuyer[];
  sellers: SalesGeoSeller[];
  scouts: SalesGeoScout[];
  contractedBuyers: SalesGeoContractedBuyer[];
  demands: SalesGeoDemand[];
  matches: SalesGeoMatch[];
  truncated: Record<
    "lots" | "buyers" | "sellers" | "scouts" | "contractedBuyers" | "demands" | "matches",
    boolean
  >;
};

export async function fetchSalesGeographyArea(
  token: string | null,
  area: SalesGeoArea
): Promise<SalesGeoAreaDetail> {
  const params = new URLSearchParams({ district: area.district });
  if (area.sector) params.set("sector", area.sector);
  const res = await fetch(`${API_BASE_URL}/api/insights/market/geography/area?${params.toString()}`, {
    headers: readAuthHeaders(token),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Area detail failed (${res.status})`);
  }
  return data as SalesGeoAreaDetail;
}
