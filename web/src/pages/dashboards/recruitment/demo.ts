import type { CommandSnapshot, CommandTile, PersonRow } from "./api";
import type {
  SalesGeoArea,
  SalesGeoAreaDetail,
  SalesGeoCounts,
  SalesGeoLot,
  SalesGeoBuyer,
  SalesGeoSeller,
  SalesGeoScout,
  SalesGeoContractedBuyer,
  SalesGeoDemand,
  SalesGeoMatch,
  SalesGeographySnapshot,
} from "../../../api/salesGeography.api";

function tile(partial: CommandTile): CommandTile {
  return partial;
}

const tiles: CommandTile[] = [
  tile({
    id: "sellers",
    label: "Sellers live",
    value: 5,
    n: 5,
    delta: "+2",
    context: "+2 not verified",
    target: 10,
    targetT2: null,
    spark: [1, 2, 2, 3, 4, 5],
    definitionId: "M-SELLER-ACTIVATED",
  }),
  tile({
    id: "buyers",
    label: "Buyers active",
    value: 2,
    n: 2,
    delta: "same",
    context: "First request",
    target: 8,
    targetT2: null,
    spark: [0, 1, 1, 2, 2, 2],
    definitionId: "M-BUYER-ACTIVATED",
  }),
  tile({
    id: "scouts",
    label: "Scouts producing",
    value: 0,
    n: 0,
    delta: "same",
    context: "Verified lot this week",
    target: 2,
    targetT2: null,
    spark: [1, 1, 0, 0, 0, 0],
    definitionId: "M-SCOUT-PRODUCING",
  }),
  tile({
    id: "probation",
    label: "Passed probation",
    value: 1,
    n: 1,
    delta: "+1",
    context: "sellers 1 · scouts 0",
    target: null,
    targetT2: null,
    spark: [0, 0, 0, 0, 1, 1],
    definitionId: "M-PROBATION",
    sellers: 1,
    scouts: 0,
  }),
];

export const DEMO_DEFS = [
  { id: "M-SELLER-ACTIVATED", label: "Sellers live", definition: "Verified sellers who went live this week." },
  { id: "M-BUYER-ACTIVATED", label: "Buyers active", definition: "Buyers with a first request this week." },
  { id: "M-SCOUT-PRODUCING", label: "Scouts producing", definition: "Scouts with at least one verified lot this week." },
  { id: "M-PROBATION", label: "Passed probation", definition: "Sellers paid within 21 days, or scouts with 8 verified lots within 21 days." },
];


/* Demo sales geography. One fixture feeds both the map snapshot and the
   area-detail loader so the numbers agree with each other. No phone numbers. */

function geoCounts(partial: Partial<SalesGeoCounts>): SalesGeoCounts {
  return {
    sellers: 0,
    verifiedSellers: 0,
    buyers: 0,
    verifiedBuyers: 0,
    contractedBuyers: 0,
    scouts: 0,
    lots: 0,
    verifiedLots: 0,
    confirmedLots: 0,
    birdsListed: 0,
    demands: 0,
    demandBirds: 0,
    committedMatches: 0,
    committedBirds: 0,
    ...partial,
  };
}

const DEMO_GEO_PLACES = [
  { district: "Gasabo", sector: "Kimironko", ...geoCounts({ sellers: 3, verifiedSellers: 2, buyers: 1, verifiedBuyers: 1, contractedBuyers: 1, scouts: 1, lots: 3, verifiedLots: 2, confirmedLots: 2, birdsListed: 240, demands: 1, demandBirds: 120, committedMatches: 1, committedBirds: 80 }) },
  { district: "Gasabo", sector: "Kacyiru", ...geoCounts({ sellers: 2, verifiedSellers: 1, lots: 1, verifiedLots: 1, confirmedLots: 1, birdsListed: 60 }) },
  { district: "Gasabo", sector: "Remera", ...geoCounts({ buyers: 1, verifiedBuyers: 1, demands: 1, demandBirds: 200 }) },
  { district: "Gasabo", sector: null, ...geoCounts({ lots: 1, birdsListed: 40 }) },
  { district: "Kicukiro", sector: "Gikondo", ...geoCounts({ sellers: 1, verifiedSellers: 1, buyers: 1, verifiedBuyers: 1, scouts: 1, lots: 1, verifiedLots: 1, confirmedLots: 1, birdsListed: 90 }) },
  { district: "Kicukiro", sector: "Kanombe", ...geoCounts({ scouts: 1 }) },
  { district: "Nyarugenge", sector: "Nyamirambo", ...geoCounts({ sellers: 1, lots: 2, confirmedLots: 1, birdsListed: 150 }) },
];

function sumGeoCounts(rows: Partial<SalesGeoCounts>[]): SalesGeoCounts {
  const total = geoCounts({});
  for (const row of rows) {
    for (const key of Object.keys(total) as (keyof SalesGeoCounts)[]) {
      total[key] += row[key] || 0;
    }
  }
  return total;
}

export const DEMO_GEOGRAPHY: SalesGeographySnapshot = {
  available: true,
  reason: null,
  generatedAt: "2026-10-23T07:00:00.000Z",
  definitions: {
    sellers: "M-GEO-SELLERS: seller profiles whose verification is pending or verified.",
    buyers: "M-GEO-BUYERS: active pipeline buyers.",
    contractedBuyers: "M-GEO-CONTRACTED-BUYERS: people with an approved buyer contract.",
    scouts: "M-GEO-SCOUTS: approved scout applications.",
    lots: "M-GEO-LOTS: open or partially filled pipeline lots.",
    confirmedLots: "M-GEO-CONFIRMED-LOTS: open or partial lots with a confirmed scout visit.",
    birdsListed: "M-GEO-BIRDS-LISTED: birds on open or partial pipeline lots.",
    demandBirds: "M-GEO-DEMAND-BIRDS: birds requested on open or partial demands; district-level only.",
    committedBirds: "M-GEO-COMMITTED-BIRDS: birds on committed, not yet closed, pipeline matches.",
  },
  totals: sumGeoCounts(DEMO_GEO_PLACES),
  places: DEMO_GEO_PLACES,
};

const DEMO_AREA_LOTS: SalesGeoLot[] = [
  { lotId: "demo-lot-1", farmLabel: "Aline's broilers", district: "Gasabo", sector: "Kimironko", birdCount: 100, status: "open", verificationStatus: "verified", scoutConfirmedAt: "2026-10-20T09:00:00.000Z", readyFrom: "2026-10-24", readyTo: "2026-10-27", askPricePerKg: 2900, assignedScoutName: "Eric" },
  { lotId: "demo-lot-2", farmLabel: "Kimironko growers", district: "Gasabo", sector: "Kimironko", birdCount: 80, status: "partial", verificationStatus: "verified", scoutConfirmedAt: "2026-10-21T11:00:00.000Z", readyFrom: "2026-10-25", readyTo: "2026-10-28", askPricePerKg: 2850, assignedScoutName: "Eric" },
  { lotId: "demo-lot-3", farmLabel: "Mama Vestine's hens", district: "Gasabo", sector: "Kimironko", birdCount: 60, status: "open", verificationStatus: "pending", scoutConfirmedAt: null, readyFrom: "2026-10-28", readyTo: "2026-10-30", askPricePerKg: null, assignedScoutName: null },
  { lotId: "demo-lot-4", farmLabel: "Kacyiru layers", district: "Gasabo", sector: "Kacyiru", birdCount: 60, status: "open", verificationStatus: "verified", scoutConfirmedAt: "2026-10-19T08:00:00.000Z", readyFrom: "2026-10-24", readyTo: "2026-10-26", askPricePerKg: 3000, assignedScoutName: null },
  { lotId: "demo-lot-5", farmLabel: "Unplaced flock", district: "Gasabo", sector: null, birdCount: 40, status: "open", verificationStatus: "pending", scoutConfirmedAt: null, readyFrom: null, readyTo: null, askPricePerKg: null, assignedScoutName: null },
  { lotId: "demo-lot-6", farmLabel: "Gikondo broilers", district: "Kicukiro", sector: "Gikondo", birdCount: 90, status: "open", verificationStatus: "verified", scoutConfirmedAt: "2026-10-18T10:00:00.000Z", readyFrom: "2026-10-23", readyTo: "2026-10-25", askPricePerKg: 2900, assignedScoutName: "Claudine" },
  { lotId: "demo-lot-7", farmLabel: "Nyamirambo hens", district: "Nyarugenge", sector: "Nyamirambo", birdCount: 80, status: "open", verificationStatus: "pending", scoutConfirmedAt: "2026-10-22T14:00:00.000Z", readyFrom: "2026-10-27", readyTo: "2026-10-29", askPricePerKg: null, assignedScoutName: null },
  { lotId: "demo-lot-8", farmLabel: "Nyamirambo growers", district: "Nyarugenge", sector: "Nyamirambo", birdCount: 70, status: "open", verificationStatus: "pending", scoutConfirmedAt: null, readyFrom: "2026-10-29", readyTo: "2026-10-31", askPricePerKg: null, assignedScoutName: null },
];

const DEMO_AREA_BUYERS: SalesGeoBuyer[] = [
  { buyerId: "demo-buyer-1", contactId: null, name: "Kigali Chicken Hub", buyerType: "Trader", district: "Gasabo", sector: "Kimironko", weeklyBirdsMin: 200, weeklyBirdsMax: 400, verificationStatus: "verified" },
  { buyerId: "demo-buyer-2", contactId: null, name: "Remera Grill House", buyerType: "Restaurant", district: "Gasabo", sector: "Remera", weeklyBirdsMin: 150, weeklyBirdsMax: 250, verificationStatus: "verified" },
  { buyerId: "demo-buyer-3", contactId: null, name: "Gikondo Market Stand", buyerType: "Trader", district: "Kicukiro", sector: "Gikondo", weeklyBirdsMin: 100, weeklyBirdsMax: null, verificationStatus: "verified" },
];

const DEMO_AREA_SELLERS: SalesGeoSeller[] = [
  { profileId: "demo-seller-1", contactId: null, displayName: "Aline U.", district: "Gasabo", sector: "Kimironko", verificationStatus: "verified", published: true },
  { profileId: "demo-seller-2", contactId: null, displayName: "Jean Paul K.", district: "Gasabo", sector: "Kimironko", verificationStatus: "verified", published: true },
  { profileId: "demo-seller-3", contactId: null, displayName: "Vestine M.", district: "Gasabo", sector: "Kimironko", verificationStatus: "pending", published: false },
  { profileId: "demo-seller-4", contactId: null, displayName: "Claude N.", district: "Gasabo", sector: "Kacyiru", verificationStatus: "verified", published: true },
  { profileId: "demo-seller-5", contactId: null, displayName: "Kacyiru coop group", district: "Gasabo", sector: "Kacyiru", verificationStatus: "pending", published: false },
  { profileId: "demo-seller-6", contactId: null, displayName: "Gikondo family farm", district: "Kicukiro", sector: "Gikondo", verificationStatus: "verified", published: true },
  { profileId: "demo-seller-7", contactId: null, displayName: "Nyamirambo hens", district: "Nyarugenge", sector: "Nyamirambo", verificationStatus: "pending", published: false },
];

const DEMO_AREA_SCOUTS: SalesGeoScout[] = [
  { userId: "demo-scout-1", contactId: null, name: "Eric", district: "Gasabo", sector: "Kimironko", approvedAt: "2026-09-15T08:00:00.000Z" },
  { userId: "demo-scout-2", contactId: null, name: "Claudine", district: "Kicukiro", sector: "Gikondo", approvedAt: "2026-09-20T08:00:00.000Z" },
  { userId: "demo-scout-3", contactId: null, name: "Patrick", district: "Kicukiro", sector: "Kanombe", approvedAt: "2026-10-01T08:00:00.000Z" },
];

const DEMO_AREA_CONTRACTS: SalesGeoContractedBuyer[] = [
  { contactId: "demo-contact-1", name: "Kigali Chicken Hub", district: "Gasabo", sector: "Kimironko", signedAt: "2026-10-05T09:00:00.000Z", approvedAt: "2026-10-07T09:00:00.000Z" },
];

const DEMO_AREA_DEMANDS: SalesGeoDemand[] = [
  { demandId: "demo-demand-1", buyerId: "demo-buyer-1", contactId: null, buyerName: "Kigali Chicken Hub", birdsNeeded: 120, neededFrom: "2026-10-25", neededTo: "2026-10-28", status: "open" },
  { demandId: "demo-demand-2", buyerId: "demo-buyer-2", contactId: null, buyerName: "Remera Grill House", birdsNeeded: 200, neededFrom: "2026-10-26", neededTo: "2026-10-30", status: "open" },
];

const DEMO_AREA_MATCHES: SalesGeoMatch[] = [
  { matchId: "demo-match-1", lotId: "demo-lot-2", farmLabel: "Kimironko growers", buyerName: "Kigali Chicken Hub", birds: 80, status: "committed", readyDate: "2026-10-25" },
];

function inArea(row: { district: string | null; sector: string | null }, area: SalesGeoArea): boolean {
  if ((row.district || "").toLowerCase() !== area.district.toLowerCase()) return false;
  if (!area.sector) return true;
  return (row.sector || "").toLowerCase() === area.sector.toLowerCase();
}

export function demoAreaLoader(area: SalesGeoArea): Promise<SalesGeoAreaDetail> {
  const scopedPlaces = DEMO_GEO_PLACES.filter((row) => inArea(row, area));
  const districtPlaces = DEMO_GEO_PLACES.filter(
    (row) => row.district.toLowerCase() === area.district.toLowerCase(),
  );
  const districtTotals = sumGeoCounts(districtPlaces);
  const detail: SalesGeoAreaDetail = {
    available: true,
    generatedAt: "2026-10-23T07:00:00.000Z",
    area: { district: area.district, sector: area.sector || null },
    counts: sumGeoCounts(scopedPlaces),
    districtDemand: { demands: districtTotals.demands, demandBirds: districtTotals.demandBirds, scope: "district" },
    definitions: DEMO_GEOGRAPHY.definitions,
    lots: DEMO_AREA_LOTS.filter((row) => inArea(row, area)),
    buyers: DEMO_AREA_BUYERS.filter((row) => inArea(row, area)),
    sellers: DEMO_AREA_SELLERS.filter((row) => inArea(row, area)),
    scouts: DEMO_AREA_SCOUTS.filter((row) => inArea(row, area)),
    contractedBuyers: DEMO_AREA_CONTRACTS.filter((row) => inArea(row, area)),
    // Demand is district-level only, even when the panel shows one sector.
    demands: DEMO_AREA_DEMANDS.filter((row) =>
      DEMO_AREA_BUYERS.some(
        (buyer) => buyer.buyerId === row.buyerId && buyer.district?.toLowerCase() === area.district.toLowerCase(),
      ),
    ),
    matches: DEMO_AREA_MATCHES.filter((row) => {
      const lot = DEMO_AREA_LOTS.find((candidate) => candidate.lotId === row.lotId);
      return lot ? inArea(lot, area) : false;
    }),
    truncated: { lots: false, buyers: false, sellers: false, scouts: false, contractedBuyers: false, demands: false, matches: false },
  };
  return new Promise((resolve) => {
    window.setTimeout(() => resolve(detail), 200);
  });
}

export function demoSnapshot(kind: "demo" | "stale" | "unavailable" = "demo"): CommandSnapshot {
  const nextTiles = tiles.map((row) => ({ ...row }));
  if (kind === "unavailable") {
    const buyers = nextTiles[1];
    buyers.value = null;
    buyers.unavailable = true;
    buyers.delta = null;
    buyers.context = "Unavailable";
    buyers.spark = [];
  }
  return {
    view: "all",
    stale: kind === "stale",
    staleReason: kind === "stale" ? "timeout" : null,
    meta: {
      generatedAt: "2026-10-23T07:00:00.000Z",
      timezone: "Africa/Kigali",
      week: { from: "2026-10-19", to: "2026-10-25" },
      durationMs: 40,
      definitionsVersion: "demo",
      note: "Demo data",
      modules: { buyers: kind === "unavailable" ? "unavailable" : "ok", opens: "ok", targets: "default" },
      districts: ["Gasabo", "Kicukiro"],
      channels: ["facebook_ads", "unattributed"],
      channelCatalog: [
        { id: "facebook_ads", label: "Facebook ads" },
        { id: "unattributed", label: "Unattributed" },
      ],
    },
    headline: {
      text: "5 of 10 sellers are live. 11 people need a call today.",
      segments: [
        { text: "5 of 10", emphasis: true },
        { text: " sellers are live. 11 people need a call today.", emphasis: false },
      ],
    },
    command: {
      headline: {
        text: "5 of 10 sellers are live. 11 people need a call today.",
        segments: [
          { text: "5 of 10", emphasis: true },
          { text: " sellers are live. 11 people need a call today.", emphasis: false },
        ],
      },
      tiles: nextTiles,
      worklist: {
        total: 11,
        shown: 3,
        n: 11,
        rows: [
          {
            personId: "p1",
            role: "seller",
            roleLabel: "Seller",
            label: "Seller",
            district: "Gasabo",
            stage: "applied",
            stageLabel: "Applied",
            waitedDays: 9,
            text: "Seller · Gasabo · 9d at Applied",
            whatsappHref: null,
            openHref: "/farm/pipeline/people",
          },
          {
            personId: "p2",
            role: "seller",
            roleLabel: "Seller",
            label: "Seller",
            district: "Kicukiro",
            stage: "visited",
            stageLabel: "Visited",
            waitedDays: 6,
            text: "Seller · Kicukiro · 6d at Visited",
            whatsappHref: null,
            openHref: "/farm/pipeline/people",
          },
          {
            personId: "p3",
            role: "buyer",
            roleLabel: "Buyer",
            label: "Buyer",
            district: "Gasabo",
            stage: "requested",
            stageLabel: "Requested",
            waitedDays: 4,
            text: "Buyer · Gasabo · 4d at Requested",
            whatsappHref: null,
            openHref: "/farm/pipeline/people",
          },
        ],
      },
      pipeline: [
        { stage: "applied", label: "Applied", count: 11 },
        { stage: "live", label: "Live", count: 5 },
      ],
      waiting: [
        { stage: "applied", label: "Applied", count: 11, d0: 4, d3: 3, d6: 4 },
        { stage: "live", label: "Live", count: 5, d0: 5, d3: 0, d6: 0 },
      ],
      sources: [
        { channel: "facebook_ads", label: "Facebook ads", live: 3, of: 6, accounts: 6, opens: 20 },
        { channel: "unattributed", label: "Unattributed", live: 2, of: 5, accounts: 5, opens: null, pinned: true },
      ],
      supply: { available: false, reason: "Not tracked yet", liveBirds: null, demandBirds: null },
      leak: "5 of 11 who applied are live. 6 are not live yet. 4 are still in Applied, Contacted, or KYC. 2 are Unreachable or Not a fit.",
      channelCatalog: [
        { id: "facebook_ads", label: "Facebook ads" },
        { id: "unattributed", label: "Unattributed" },
      ],
    },
    funnels: {
      seller: {
        mode: "activity",
        windowDays: 7,
        entryN: 11,
        biggestLeak: { from: "applied", to: "live", drop: 6, eligible: true },
        steps: [
          { id: "applied", reach: 11, n: 11, ofPrev: null, medianDaysFromPrev: null, definitionId: "M-FUNNEL" },
          { id: "live", reach: 5, n: 11, ofPrev: 5 / 11, ofPrevDen: 11, medianDaysFromPrev: 4, definitionId: "M-FUNNEL" },
        ],
      },
    },
    channels: [
      {
        channel: "facebook_ads",
        label: "Facebook ads",
        opens: 20,
        accounts: 6,
        sellers: 4,
        activatedSellers: { x: 3, of: 6, rate: 0.5 },
        dead: { x: 1, of: 6 },
        medianDaysToActivate: { value: 4, n: 3 },
        spendRwf: 12000,
        costPerAccount: 2000,
        costPerActivation: 4000,
        quality: null,
        qualityLabel: null,
        n: 6,
        definitionId: "M-CHANNEL",
      },
      {
        channel: "referral",
        label: "Referral",
        opens: null,
        accounts: 2,
        sellers: 2,
        activatedSellers: { x: 1, of: 2, rate: 0.5 },
        dead: { tooEarly: true, x: 0, of: 2 },
        medianDaysToActivate: { value: null, n: 1 },
        spendRwf: null,
        costPerAccount: null,
        costPerActivation: null,
        quality: null,
        qualityLabel: null,
        lowSample: true,
        n: 2,
        definitionId: "M-CHANNEL",
      },
      {
        channel: "unattributed",
        label: "Unattributed",
        pinned: true,
        opens: null,
        accounts: 5,
        sellers: 3,
        activatedSellers: { x: 2, of: 5, rate: 0.4 },
        dead: { x: 1, of: 5 },
        medianDaysToActivate: { value: 6, n: 2 },
        spendRwf: null,
        costPerAccount: null,
        costPerActivation: null,
        quality: null,
        qualityLabel: null,
        n: 5,
        definitionId: "M-CHANNEL",
      },
    ],
    channelTotals: { accounts: 13, sellers: 9, activatedSellers: 6 },
    scouts: {
      rows: [
        {
          personId: "s1",
          label: "Scout",
          status: "ramping",
          statusLabel: "Ramping",
          tenureDays: 10,
          lots: 2,
          sellers: 1,
          birds: 40,
          unpaidRwf: 0,
          n: 1,
          definitionId: "M-SCOUT",
          district: "Gasabo",
          buyers: 1,
          lotTarget: 8,
          lastActivityAt: "2026-10-22T10:00:00.000Z",
        },
        {
          personId: "s2",
          label: "Scout",
          status: "needs_support",
          statusLabel: "Needs support",
          tenureDays: 40,
          lots: 0,
          sellers: 0,
          birds: 0,
          unpaidRwf: 15000,
          n: 1,
          definitionId: "M-SCOUT",
          district: "Kicukiro",
          buyers: 0,
          lotTarget: 8,
          lastActivityAt: "2026-10-01T10:00:00.000Z",
        },
      ],
      totals: { lots: 2, sellers: 1, birds: 40, unpaidRwf: 15000 },
      byDistrict: [
        { district: "Gasabo", scouts: 1, lots: 2 },
        { district: "Kicukiro", scouts: 1, lots: 0 },
      ],
    },
    geography: DEMO_GEOGRAPHY,
    briefing: {
      whatsappText: "5 of 10 sellers are live. 11 people need a call today.",
    },
    quality: {
      confidence: "demo",
      checks: [],
      freshnessMinutes: 1,
      reconciliation: { ok: true, failures: [] },
    },
  };
}

export const DEMO_PEOPLE: PersonRow[] = [
  {
    personId: "p1",
    role: "seller",
    label: "Seller",
    district: "Gasabo",
    stage: "Applied",
    phone: "07X XXX X111",
    phoneMasked: true,
    channel: "Facebook ads",
    createdAt: "2026-10-14T08:00:00.000Z",
  },
  {
    personId: "p2",
    role: "seller",
    label: "Seller",
    district: "Kicukiro",
    stage: "Visited",
    phone: "07X XXX X222",
    phoneMasked: true,
    channel: "Unattributed",
    createdAt: "2026-10-16T08:00:00.000Z",
  },
];
