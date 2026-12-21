/**
 * Sales geography metrics. This is the only module that turns sellers,
 * buyers, scouts, lots, demand, contracts, and committed matches into
 * district/sector counts for the map.
 */

import {
  isRwandaDistrict,
  isSectorInDistrict,
  rwandaDistricts,
  sectorsInDistrict,
} from "./rwandaLocations.js";

export const SALES_GEO_DEFINITIONS = Object.freeze({
  sellers: "M-GEO-SELLERS: seller profiles whose verification is pending or verified.",
  buyers: "M-GEO-BUYERS: active pipeline buyers.",
  contractedBuyers: "M-GEO-CONTRACTED-BUYERS: people with an approved buyer contract.",
  scouts: "M-GEO-SCOUTS: approved scout applications.",
  lots: "M-GEO-LOTS: open or partially filled pipeline lots.",
  verifiedLots: "M-GEO-VERIFIED-LOTS: open or partial lots approved by ops.",
  confirmedLots: "M-GEO-CONFIRMED-LOTS: open or partial lots with a confirmed scout visit.",
  birdsListed: "M-GEO-BIRDS-LISTED: birds on open or partial pipeline lots.",
  demandBirds: "M-GEO-DEMAND-BIRDS: birds requested on open or partial demands; district-level only.",
  committedBirds: "M-GEO-COMMITTED-BIRDS: birds on committed, not yet closed, pipeline matches.",
});

const COUNT_KEYS = [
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
];

const DETAIL_LIMIT = 30;
const DISTRICT_UNKNOWN = "District unknown";

const DISTRICT_LOOKUP = new Map(rwandaDistricts().map((name) => [name.toLowerCase(), name]));

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function isoNow(value) {
  if (typeof value === "string" && value) return value;
  const date = value instanceof Date ? value : new Date();
  return date.toISOString();
}

function cleanText(value) {
  const text = String(value ?? "").trim();
  return text || null;
}

export function normalizeGeoPlace(rawDistrict, rawSector) {
  const typed = cleanText(rawDistrict);
  if (!typed) return { district: DISTRICT_UNKNOWN, sector: null };
  const district = isRwandaDistrict(typed)
    ? typed
    : DISTRICT_LOOKUP.get(typed.toLowerCase()) || DISTRICT_UNKNOWN;
  if (district === DISTRICT_UNKNOWN) return { district, sector: null };
  const typedSector = cleanText(rawSector);
  if (!typedSector) return { district, sector: null };
  const sector = sectorsInDistrict(district).find(
    (name) => name.toLowerCase() === typedSector.toLowerCase()
  );
  return { district, sector: sector || null };
}

function emptyCounts() {
  return Object.fromEntries(COUNT_KEYS.map((key) => [key, 0]));
}

function makePlace(district, sector) {
  return { district, sector, ...emptyCounts() };
}

function placeKey(district, sector) {
  return `${district}\n${sector || ""}`;
}

function add(place, key, value) {
  if (!COUNT_KEYS.includes(key)) return;
  place[key] += num(value);
}

function addRows(places, rows, mapping) {
  for (const row of rows || []) {
    if (!row) continue;
    const { district, sector } = normalizeGeoPlace(row.district, row.sector);
    const key = placeKey(district, sector);
    if (!places.has(key)) places.set(key, makePlace(district, sector));
    const place = places.get(key);
    for (const [source, target] of Object.entries(mapping)) {
      add(place, target || source, row[source]);
    }
  }
}

function comparePlaces(a, b) {
  const district = a.district.localeCompare(b.district);
  if (district) return district;
  if (a.sector == null && b.sector == null) return 0;
  if (a.sector == null) return -1;
  if (b.sector == null) return 1;
  return a.sector.localeCompare(b.sector);
}

/**
 * Pure aggregation step. Inputs are already filtered by the exact system
 * states in the SQL below; this function only normalises place names and adds.
 */
export function buildSalesGeography(input = {}, now = new Date()) {
  const places = new Map();
  addRows(places, input.sellers, { sellers: "sellers", verifiedSellers: "verifiedSellers" });
  addRows(places, input.buyers, { buyers: "buyers", verifiedBuyers: "verifiedBuyers" });
  addRows(places, input.contracts, { contractedBuyers: "contractedBuyers" });
  addRows(places, input.scouts, { scouts: "scouts" });
  addRows(places, input.lots, {
    lots: "lots",
    verifiedLots: "verifiedLots",
    confirmedLots: "confirmedLots",
    birdsListed: "birdsListed",
  });
  addRows(places, input.demands, { demands: "demands", demandBirds: "demandBirds" });
  addRows(places, input.matches, {
    committedMatches: "committedMatches",
    committedBirds: "committedBirds",
  });
  const rows = [...places.values()].sort(comparePlaces);
  return {
    available: true,
    reason: null,
    generatedAt: isoNow(now),
    definitions: SALES_GEO_DEFINITIONS,
    totals: summariseGeoPlaces(rows),
    places: rows,
  };
}

export function summariseGeoPlaces(rows) {
  const totals = emptyCounts();
  for (const row of rows || []) {
    for (const key of COUNT_KEYS) totals[key] += num(row?.[key]);
  }
  return totals;
}

export function placeMatches(row, district, sector = null) {
  if (!row || row.district !== district) return false;
  if (!sector) return true;
  return row.sector === sector;
}

const AGGREGATE_QUERIES = {
  sellers: `SELECT district, sector,
      COUNT(*)::int AS sellers,
      COUNT(*) FILTER (WHERE verification_status = 'verified')::int AS "verifiedSellers"
     FROM farm_profiles
     WHERE verification_status IN ('verified', 'pending')
     GROUP BY 1, 2`,
  buyers: `SELECT district, sector,
      COUNT(*)::int AS buyers,
      COUNT(*) FILTER (WHERE verification_status = 'verified')::int AS "verifiedBuyers"
     FROM pipeline_buyers
     WHERE active IS TRUE
     GROUP BY 1, 2`,
  contracts: `SELECT c.district AS district, c.sector AS sector,
      COUNT(DISTINCT sc.contact_id)::int AS "contractedBuyers"
     FROM seller_contracts sc
     JOIN recruitment_contacts c ON c.id = sc.contact_id
     WHERE sc.want = 'buy'
       AND sc.status = 'approved'
     GROUP BY 1, 2`,
  scouts: `SELECT district, sector,
      COUNT(*)::int AS scouts
     FROM scout_applications
     WHERE status = 'approved'
     GROUP BY 1, 2`,
  lots: `SELECT district, sector,
      COUNT(*)::int AS lots,
      COUNT(*) FILTER (WHERE COALESCE(verification_status, 'verified') = 'verified')::int AS "verifiedLots",
      COUNT(*) FILTER (WHERE scout_confirmed_at IS NOT NULL)::int AS "confirmedLots",
      COALESCE(SUM(bird_count), 0)::int AS "birdsListed"
     FROM pipeline_lots
     WHERE status IN ('open', 'partial')
     GROUP BY 1, 2`,
  demands: `SELECT district_preference AS district, NULL::text AS sector,
      COUNT(*)::int AS demands,
      COALESCE(SUM(birds_needed), 0)::int AS "demandBirds"
     FROM pipeline_demands
     WHERE status IN ('open', 'partial')
     GROUP BY 1`,
  matches: `SELECT l.district AS district, l.sector AS sector,
      COUNT(*)::int AS "committedMatches",
      COALESCE(SUM(m.birds), 0)::int AS "committedBirds"
     FROM pipeline_matches m
     JOIN pipeline_lots l ON l.id = m.lot_id
     WHERE m.status = 'committed'
     GROUP BY 1, 2`,
};

export async function loadSalesGeography(dbQuery, now = new Date()) {
  try {
    const entries = await Promise.all(
      Object.entries(AGGREGATE_QUERIES).map(async ([key, sql]) => {
        const result = await dbQuery(sql, []);
        return [key, result.rows || []];
      })
    );
    return buildSalesGeography(Object.fromEntries(entries), now);
  } catch (err) {
    return {
      available: false,
      reason: "Sales geography could not be read. No map counts were invented.",
      generatedAt: isoNow(now),
      definitions: SALES_GEO_DEFINITIONS,
      totals: emptyCounts(),
      places: [],
    };
  }
}

function normalizeAreaInput(input = {}) {
  const typedDistrict = cleanText(input.district);
  const typedSector = cleanText(input.sector);
  if (!typedDistrict) return { ok: false, status: 400, error: "Choose a district." };
  const place = normalizeGeoPlace(typedDistrict, typedSector);
  if (place.district === DISTRICT_UNKNOWN || !isRwandaDistrict(place.district)) {
    return { ok: false, status: 400, error: "Choose an official district." };
  }
  if (typedSector && !place.sector) {
    return { ok: false, status: 400, error: "Choose an official sector in this district." };
  }
  return { ok: true, district: place.district, sector: typedSector ? place.sector : null };
}

function placeCondition(districtColumn, sectorColumn, area) {
  const params = [area.district];
  const where = [`lower(btrim(COALESCE(${districtColumn}, ''))) = lower($1)`];
  if (area.sector && sectorColumn) {
    params.push(area.sector);
    where.push(`lower(btrim(COALESCE(${sectorColumn}, ''))) = lower($2)`);
  }
  return { where: where.join(" AND "), params };
}

function dateText(value) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10) || null;
}

function timestampText(value) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function presentLimited(rows, present) {
  const limited = rows.slice(0, DETAIL_LIMIT).map(present);
  return { rows: limited, truncated: rows.length > DETAIL_LIMIT };
}

function presentLot(row) {
  return {
    lotId: row.lotId,
    farmLabel: row.farmLabel || "Flock",
    district: row.district || null,
    sector: row.sector || null,
    birdCount: num(row.birdCount),
    status: row.status || null,
    verificationStatus: row.verificationStatus || null,
    scoutConfirmedAt: timestampText(row.scoutConfirmedAt),
    readyFrom: dateText(row.readyFrom),
    readyTo: dateText(row.readyTo),
    askPricePerKg: row.askPricePerKg == null ? null : Number(row.askPricePerKg),
    assignedScoutName: row.assignedScoutName || null,
  };
}

function presentBuyer(row) {
  return {
    buyerId: row.buyerId,
    contactId: row.contactId || null,
    name: row.name || "Buyer",
    buyerType: row.buyerType || "other",
    district: row.district || null,
    sector: row.sector || null,
    weeklyBirdsMin: row.weeklyBirdsMin == null ? null : num(row.weeklyBirdsMin),
    weeklyBirdsMax: row.weeklyBirdsMax == null ? null : num(row.weeklyBirdsMax),
    verificationStatus: row.verificationStatus || null,
  };
}

function presentSeller(row) {
  return {
    profileId: row.profileId,
    contactId: row.contactId || null,
    displayName: row.displayName || "Seller",
    district: row.district || null,
    sector: row.sector || null,
    verificationStatus: row.verificationStatus || null,
    published: row.published === true,
  };
}

function presentScout(row) {
  return {
    userId: row.userId,
    contactId: row.contactId || null,
    name: row.name || "Scout",
    district: row.district || null,
    sector: row.sector || null,
    approvedAt: timestampText(row.approvedAt),
  };
}

function presentContractedBuyer(row) {
  return {
    contactId: row.contactId,
    name: row.name || "Buyer",
    district: row.district || null,
    sector: row.sector || null,
    signedAt: timestampText(row.signedAt),
    approvedAt: timestampText(row.approvedAt),
  };
}

function presentDemand(row) {
  return {
    demandId: row.demandId,
    buyerId: row.buyerId || null,
    contactId: row.contactId || null,
    buyerName: row.buyerName || "Buyer",
    birdsNeeded: num(row.birdsNeeded),
    neededFrom: dateText(row.neededFrom),
    neededTo: dateText(row.neededTo),
    status: row.status || null,
  };
}

function presentMatch(row) {
  return {
    matchId: row.matchId,
    lotId: row.lotId,
    farmLabel: row.farmLabel || "Flock",
    buyerName: row.buyerName || "Buyer",
    birds: num(row.birds),
    status: row.status || null,
    readyDate: dateText(row.readyDate),
  };
}

async function detailList(dbQuery, sql, params, present) {
  const result = await dbQuery(sql, params);
  return presentLimited(result.rows || [], present);
}

/**
 * Row-level detail for one official district or sector. Phone numbers and
 * exact contact channels are deliberately not selected.
 */
export async function loadSalesGeographyArea(dbQuery, input = {}) {
  const area = normalizeAreaInput(input);
  if (!area.ok) return area;
  try {
    const geography = await loadSalesGeography(dbQuery);
    if (!geography.available) {
      return { ok: false, status: 503, error: geography.reason };
    }
    const districtRows = geography.places.filter((row) => row.district === area.district);
    const scopedRows = districtRows.filter((row) => placeMatches(row, area.district, area.sector));
    const counts = summariseGeoPlaces(scopedRows);
    const districtCounts = summariseGeoPlaces(districtRows);
    const lotPlace = placeCondition("l.district", "l.sector", area);
    const buyerPlace = placeCondition("b.district", "b.sector", area);
    const sellerPlace = placeCondition("fp.district", "fp.sector", area);
    const scoutPlace = placeCondition("sa.district", "sa.sector", area);
    const contactPlace = placeCondition("c.district", "c.sector", area);
    const demandPlace = placeCondition("d.district_preference", null, {
      district: area.district,
      sector: null,
    });
    const matchPlace = placeCondition("l.district", "l.sector", area);

    const [lots, buyers, sellers, scouts, contractedBuyers, demands, matches] = await Promise.all([
      detailList(
        dbQuery,
        `SELECT l.id::text AS "lotId",
                COALESCE(NULLIF(btrim(l.farm_label), ''), 'Flock') AS "farmLabel",
                l.district, l.sector,
                l.bird_count::int AS "birdCount",
                l.status,
                COALESCE(l.verification_status, 'verified') AS "verificationStatus",
                l.scout_confirmed_at AS "scoutConfirmedAt",
                l.ready_from AS "readyFrom",
                l.ready_to AS "readyTo",
                l.ask_price_per_kg::float AS "askPricePerKg",
                NULLIF(btrim(u.full_name), '') AS "assignedScoutName"
           FROM pipeline_lots l
           LEFT JOIN users u ON u.id = l.assigned_scout_user_id
          WHERE l.status IN ('open', 'partial')
            AND ${lotPlace.where}
          ORDER BY l.ready_from ASC, l.created_at DESC
          LIMIT ${DETAIL_LIMIT + 1}`,
        lotPlace.params,
        presentLot
      ),
      detailList(
        dbQuery,
        `SELECT b.id::text AS "buyerId",
                rc.id::text AS "contactId",
                b.name,
                b.buyer_type AS "buyerType",
                b.district,
                b.sector,
                b.weekly_birds_min::int AS "weeklyBirdsMin",
                b.weekly_birds_max::int AS "weeklyBirdsMax",
                b.verification_status AS "verificationStatus"
           FROM pipeline_buyers b
           LEFT JOIN recruitment_contacts rc ON rc.user_id = b.user_id
          WHERE b.active IS TRUE
            AND ${buyerPlace.where}
          ORDER BY b.name ASC
          LIMIT ${DETAIL_LIMIT + 1}`,
        buyerPlace.params,
        presentBuyer
      ),
      detailList(
        dbQuery,
        `SELECT fp.id::text AS "profileId",
                rc.id::text AS "contactId",
                fp.display_name AS "displayName",
                fp.district,
                fp.sector,
                fp.verification_status AS "verificationStatus",
                fp.published
           FROM farm_profiles fp
           LEFT JOIN recruitment_contacts rc ON rc.user_id = fp.owner_user_id
          WHERE fp.verification_status IN ('verified', 'pending')
            AND ${sellerPlace.where}
          ORDER BY fp.display_name ASC
          LIMIT ${DETAIL_LIMIT + 1}`,
        sellerPlace.params,
        presentSeller
      ),
      detailList(
        dbQuery,
        `SELECT sa.user_id::text AS "userId",
                rc.id::text AS "contactId",
                COALESCE(NULLIF(btrim(u.full_name), ''), u.email, 'Scout') AS name,
                sa.district,
                sa.sector,
                sa.reviewed_at AS "approvedAt"
           FROM scout_applications sa
           JOIN users u ON u.id = sa.user_id
           LEFT JOIN recruitment_contacts rc ON rc.user_id = sa.user_id
          WHERE sa.status = 'approved'
            AND ${scoutPlace.where}
          ORDER BY name ASC
          LIMIT ${DETAIL_LIMIT + 1}`,
        scoutPlace.params,
        presentScout
      ),
      detailList(
        dbQuery,
        `SELECT DISTINCT ON (c.id)
                c.id::text AS "contactId",
                COALESCE(NULLIF(btrim(c.contact_name), ''), 'Buyer') AS name,
                c.district,
                c.sector,
                sc.signed_at AS "signedAt",
                sc.reviewed_at AS "approvedAt"
           FROM seller_contracts sc
           JOIN recruitment_contacts c ON c.id = sc.contact_id
          WHERE sc.want = 'buy'
            AND sc.status = 'approved'
            AND ${contactPlace.where}
          ORDER BY c.id, sc.reviewed_at DESC NULLS LAST
          LIMIT ${DETAIL_LIMIT + 1}`,
        contactPlace.params,
        presentContractedBuyer
      ),
      detailList(
        dbQuery,
        `SELECT d.id::text AS "demandId",
                b.id::text AS "buyerId",
                rc.id::text AS "contactId",
                b.name AS "buyerName",
                d.birds_needed::int AS "birdsNeeded",
                d.needed_from AS "neededFrom",
                d.needed_to AS "neededTo",
                d.status
           FROM pipeline_demands d
           JOIN pipeline_buyers b ON b.id = d.buyer_id
           LEFT JOIN recruitment_contacts rc ON rc.user_id = b.user_id
          WHERE d.status IN ('open', 'partial')
            AND ${demandPlace.where}
          ORDER BY d.needed_from ASC NULLS LAST, d.created_at DESC
          LIMIT ${DETAIL_LIMIT + 1}`,
        demandPlace.params,
        presentDemand
      ),
      detailList(
        dbQuery,
        `SELECT m.id::text AS "matchId",
                l.id::text AS "lotId",
                COALESCE(NULLIF(btrim(l.farm_label), ''), 'Flock') AS "farmLabel",
                b.name AS "buyerName",
                m.birds::int AS birds,
                m.status,
                m.ready_date AS "readyDate"
           FROM pipeline_matches m
           JOIN pipeline_lots l ON l.id = m.lot_id
           JOIN pipeline_buyers b ON b.id = m.buyer_id
          WHERE m.status = 'committed'
            AND ${matchPlace.where}
          ORDER BY m.ready_date ASC NULLS LAST, m.created_at DESC
          LIMIT ${DETAIL_LIMIT + 1}`,
        matchPlace.params,
        presentMatch
      ),
    ]);

    return {
      ok: true,
      available: true,
      generatedAt: new Date().toISOString(),
      area: { district: area.district, sector: area.sector },
      counts,
      districtDemand: {
        demands: districtCounts.demands,
        demandBirds: districtCounts.demandBirds,
        scope: "district",
      },
      definitions: SALES_GEO_DEFINITIONS,
      lots: lots.rows,
      buyers: buyers.rows,
      sellers: sellers.rows,
      scouts: scouts.rows,
      contractedBuyers: contractedBuyers.rows,
      demands: demands.rows,
      matches: matches.rows,
      truncated: {
        lots: lots.truncated,
        buyers: buyers.truncated,
        sellers: sellers.truncated,
        scouts: scouts.truncated,
        contractedBuyers: contractedBuyers.truncated,
        demands: demands.truncated,
        matches: matches.truncated,
      },
    };
  } catch (err) {
    return {
      ok: false,
      status: 503,
      error: "This area could not be read. No rows were invented.",
    };
  }
}
