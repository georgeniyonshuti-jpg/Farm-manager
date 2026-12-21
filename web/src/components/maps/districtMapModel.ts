import sectorCenters from "../../data/sectorCenters.json" with { type: "json" };
import { isRwandaDistrict, provinceForDistrict } from "../../lib/rwandaLocations.ts";
import type { SalesGeoCounts, SalesGeoPlace } from "../../api/salesGeography.api";

/**
 * geoBoundaries `shapeName` already matches the 30 names in rwandaLocations.
 * Add a key here only when a boundary file uses a different spelling.
 */
const DISTRICT_NAME_ALIASES: Record<string, string> = {};

const LIGHT_FILL = 0.15;
const FILL_SPAN = 0.85;

export type SectorCenter = {
  district: string;
  sector: string;
  lng: number;
  lat: number;
};

const SECTOR_INDEX = new Map<string, SectorCenter>(
  (sectorCenters as SectorCenter[]).map((row) => [`${row.district}|${row.sector}`, row]),
);

export type BalanceRow = {
  district: string;
  supply: number;
  demand: number;
};

export type ScoutCountRow = {
  district: string;
  scouts: number;
};

export function matchDistrictName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  const aliased = DISTRICT_NAME_ALIASES[trimmed] || trimmed;
  return isRwandaDistrict(aliased) ? aliased : null;
}

export function districtFromFeature(properties: unknown): string | null {
  if (!properties || typeof properties !== "object") return null;
  const raw = (properties as { shapeName?: unknown }).shapeName;
  return matchDistrictName(raw);
}

export function whiteSpaceDistricts(
  balance: BalanceRow[] | null | undefined,
  scouts: ScoutCountRow[] | null | undefined,
): BalanceRow[] {
  const totals = new Map<string, { supply: number; demand: number }>();
  for (const row of balance || []) {
    if (!row) continue;
    const district = String(row.district || "").trim() || "District unknown";
    const current = totals.get(district) || { supply: 0, demand: 0 };
    current.supply += Number(row.supply) || 0;
    current.demand += Number(row.demand) || 0;
    totals.set(district, current);
  }
  const scoutCount = new Map<string, number>();
  for (const row of scouts || []) {
    if (!row) continue;
    const district = String(row.district || "").trim() || "District unknown";
    scoutCount.set(district, (scoutCount.get(district) || 0) + (Number(row.scouts) || 0));
  }
  const gaps: BalanceRow[] = [];
  for (const [district, row] of totals) {
    if (row.supply <= 0 && row.demand <= 0) continue;
    if ((scoutCount.get(district) || 0) > 0) continue;
    gaps.push({ district, supply: row.supply, demand: row.demand });
  }
  gaps.sort((a, b) => a.district.localeCompare(b.district));
  return gaps;
}

/** Light at zero, solid at the max. A max of zero stays light instead of dividing by zero. */
export function fillOpacity(value: number, max: number): number {
  if (!(max > 0) || !Number.isFinite(value) || value <= 0) return LIGHT_FILL;
  const share = Math.min(1, value / max);
  return LIGHT_FILL + share * FILL_SPAN;
}

export function sectorCenter(district: string, sector: string): SectorCenter | null {
  const known = matchDistrictName(district);
  if (!known || typeof sector !== "string" || !sector.trim()) return null;
  return SECTOR_INDEX.get(`${known}|${sector.trim()}`) || null;
}


export const GEO_ZOOM_COUNTRY = 8.5;
export const GEO_ZOOM_PROVINCE = 9.5;
export const GEO_ZOOM_DISTRICT = 10.5;

export const GEO_KINDS = ["seller", "buyer", "scout", "lot"] as const;
export type GeoKind = (typeof GEO_KINDS)[number];

export type GeoLevel = "country" | "province" | "district" | "sector";

export function geoLevelForZoom(zoom: number): GeoLevel {
  if (zoom < GEO_ZOOM_COUNTRY) return "country";
  if (zoom < GEO_ZOOM_PROVINCE) return "province";
  if (zoom < GEO_ZOOM_DISTRICT) return "district";
  return "sector";
}

export type GeoMark = SalesGeoCounts & {
  key: string;
  level: GeoLevel;
  /** Display name: Rwanda, the province, the district, or the sector. */
  label: string;
  district: string | null;
  sector: string | null;
  lng: number;
  lat: number;
};

const GEO_COUNT_KEYS = [
  "sellers",
  "verifiedSellers",
  "buyers",
  "verifiedBuyers",
  "contractedBuyers",
  "scouts",
  "lots",
  "verifiedLots",
  "confirmedLots",
  "birdsListed",
  "demands",
  "demandBirds",
  "committedMatches",
  "committedBirds",
] as const;

function emptyGeoCounts(): SalesGeoCounts {
  return Object.fromEntries(GEO_COUNT_KEYS.map((key) => [key, 0])) as SalesGeoCounts;
}

function addGeoCounts(target: SalesGeoCounts, row: SalesGeoCounts) {
  for (const key of GEO_COUNT_KEYS) {
    const value = Number(row[key]);
    target[key] += Number.isFinite(value) && value > 0 ? value : 0;
  }
}

function hasMapActivity(row: SalesGeoCounts): boolean {
  return row.sellers > 0 || row.buyers > 0 || row.scouts > 0 || row.lots > 0 || row.demandBirds > 0 || row.committedBirds > 0;
}

function activityWeight(row: SalesGeoCounts): number {
  return row.sellers + row.buyers + row.scouts + row.lots;
}

type GeoGroup = SalesGeoCounts & {
  key: string;
  level: GeoLevel;
  label: string;
  district: string | null;
  sector: string | null;
  weightSum: number;
  weightLng: number;
  weightLat: number;
  countSum: number;
  plainLng: number;
  plainLat: number;
};

function groupShell(key: string, level: GeoLevel, label: string, district: string | null, sector: string | null): GeoGroup {
  return {
    ...emptyGeoCounts(),
    key,
    level,
    label,
    district,
    sector,
    weightSum: 0,
    weightLng: 0,
    weightLat: 0,
    countSum: 0,
    plainLng: 0,
    plainLat: 0,
  };
}

/**
 * One chip per symbol type at every zoom. Zoomed out the whole country is a
 * single weighted cluster; zooming in splits it progressively — country,
 * province, district, then official sector centers. Rows without an official
 * sector honestly remain district-level pins even at the closest zoom.
 * Every cluster center is weighted toward the activity inside it.
 */
export function geoMarksForZoom(
  rows: SalesGeoPlace[] | null | undefined,
  zoom: number,
  districtCenters: Map<string, { lng: number; lat: number }>,
): GeoMark[] {
  const level = geoLevelForZoom(zoom);
  const groups = new Map<string, GeoGroup>();
  for (const row of rows || []) {
    const district = matchDistrictName(row.district);
    if (!district) continue;
    const knownSector = row.sector ? sectorCenter(district, row.sector) : null;

    let key: string;
    let groupLevel: GeoLevel = level;
    let label: string;
    let groupDistrict: string | null = null;
    let groupSector: string | null = null;
    if (level === "country") {
      key = "country|Rwanda";
      label = "Rwanda";
    } else if (level === "province") {
      const province = provinceForDistrict(district) || "Unknown";
      key = `province|${province}`;
      label = province;
    } else if (level === "district") {
      key = `district|${district}`;
      label = district;
      groupDistrict = district;
    } else if (knownSector && row.sector) {
      key = `sector|${district}|${row.sector}`;
      label = row.sector;
      groupDistrict = district;
      groupSector = row.sector;
    } else {
      key = `district|${district}`;
      label = district;
      groupDistrict = district;
      groupLevel = "district";
    }

    if (!groups.has(key)) groups.set(key, groupShell(key, groupLevel, label, groupDistrict, groupSector));
    const group = groups.get(key)!;
    addGeoCounts(group, row);

    const position = knownSector
      ? { lng: knownSector.lng, lat: knownSector.lat }
      : districtCenters.get(district) || null;
    if (position) {
      const weight = activityWeight(row);
      group.weightSum += weight;
      group.weightLng += position.lng * weight;
      group.weightLat += position.lat * weight;
      group.countSum += 1;
      group.plainLng += position.lng;
      group.plainLat += position.lat;
    }
  }
  const marks: GeoMark[] = [];
  for (const group of groups.values()) {
    if (!hasMapActivity(group)) continue;
    let lng: number;
    let lat: number;
    if (group.weightSum > 0) {
      lng = group.weightLng / group.weightSum;
      lat = group.weightLat / group.weightSum;
    } else if (group.countSum > 0) {
      lng = group.plainLng / group.countSum;
      lat = group.plainLat / group.countSum;
    } else {
      continue;
    }
    const { weightSum: _ws, weightLng: _wl, weightLat: _wla, countSum: _cs, plainLng: _pl, plainLat: _pla, ...mark } = group;
    marks.push({ ...mark, lng, lat });
  }
  marks.sort((a, b) => a.key.localeCompare(b.key));
  return marks;
}

export function visibleGeoKinds(row: Pick<SalesGeoCounts, "sellers" | "buyers" | "scouts" | "lots">): GeoKind[] {
  return GEO_KINDS.filter((kind) => {
    if (kind === "seller") return row.sellers > 0;
    if (kind === "buyer") return row.buyers > 0;
    if (kind === "scout") return row.scouts > 0;
    return row.lots > 0;
  });
}

export function geoCountForKind(row: SalesGeoCounts, kind: GeoKind): number {
  if (kind === "seller") return row.sellers;
  if (kind === "buyer") return row.buyers;
  if (kind === "scout") return row.scouts;
  return row.lots;
}

export function formatGeoCount(value: number): string {
  const n = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(n);
}

/**
 * Chip geometry grows with the count: a bigger number is a bigger sign.
 * Scale follows log10 so everyday counts stay small and national totals
 * become clearly larger without swallowing the map. Zero draws nothing.
 */
export function geoChipSpec(
  kind: GeoKind,
  value: number,
): { width: number; height: number; fontPx: number; symbolPx: number; scale: number; anchor: [number, number] } {
  const count = Number.isFinite(value) && value > 0 ? value : 0;
  if (!count) return { width: 0, height: 0, fontPx: 0, symbolPx: 0, scale: 0, anchor: [0, 0] };
  const scale = Math.min(2, 1 + 0.45 * Math.log10(count));
  const height = Math.round(24 * scale);
  const fontPx = Math.round(11 * scale);
  const symbolPx = Math.round(15 * scale);
  const text = formatGeoCount(count);
  const width = Math.max(Math.round(44 * scale), Math.round(symbolPx + 6 + text.length * fontPx * 0.62 + 14));
  const gap = Math.max(2, Math.round(3 * scale));
  const leftSide = kind === "seller" || kind === "scout";
  const topSide = kind === "seller" || kind === "buyer";
  return {
    width,
    height,
    fontPx,
    symbolPx,
    scale,
    anchor: [leftSide ? width + gap : -gap, topSide ? height + gap : -gap],
  };
}

export function geoSummaryParts(row: SalesGeoCounts): string[] {
  const parts: string[] = [];
  if (row.sellers > 0) parts.push(`${formatGeoCount(row.sellers)} ${row.sellers === 1 ? "seller" : "sellers"}`);
  if (row.buyers > 0) parts.push(`${formatGeoCount(row.buyers)} ${row.buyers === 1 ? "buyer" : "buyers"}`);
  if (row.scouts > 0) parts.push(`${formatGeoCount(row.scouts)} ${row.scouts === 1 ? "scout" : "scouts"}`);
  if (row.lots > 0) parts.push(`${formatGeoCount(row.lots)} ${row.lots === 1 ? "lot" : "lots"}`);
  if (row.birdsListed > 0) parts.push(`${formatGeoCount(row.birdsListed)} birds listed`);
  if (row.demandBirds > 0) parts.push(`${formatGeoCount(row.demandBirds)} birds wanted`);
  return parts;
}
