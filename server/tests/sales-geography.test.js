import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildSalesGeography,
  loadSalesGeography,
  loadSalesGeographyArea,
  normalizeGeoPlace,
  placeMatches,
  summariseGeoPlaces,
} from "../src/services/pipeline/salesGeography.js";

const NOW = "2026-10-23T07:00:00.000Z";

function input(overrides = {}) {
  return {
    sellers: [],
    buyers: [],
    contracts: [],
    scouts: [],
    lots: [],
    demands: [],
    matches: [],
    ...overrides,
  };
}

describe("sales geography metrics", () => {
  it("combines the exact system states for one canonical sector", () => {
    const geo = buildSalesGeography(input({
      sellers: [{ district: "gasabo", sector: "kacyiru", sellers: 2, verifiedSellers: 1 }],
      buyers: [{ district: "Gasabo", sector: "Kacyiru", buyers: 3, verifiedBuyers: 2 }],
      contracts: [{ district: "Gasabo", sector: "Kacyiru", contractedBuyers: 2 }],
      scouts: [{ district: "Gasabo", sector: "Kacyiru", scouts: 1 }],
      lots: [{ district: "Gasabo", sector: "Kacyiru", lots: 4, verifiedLots: 3, confirmedLots: 2, birdsListed: 1200 }],
      demands: [{ district: "Gasabo", sector: null, demands: 2, demandBirds: 500 }],
      matches: [{ district: "Gasabo", sector: "Kacyiru", committedMatches: 1, committedBirds: 150 }],
    }), NOW);

    assert.equal(geo.available, true);
    assert.equal(geo.generatedAt, NOW);
    assert.equal(geo.places.length, 2);
    const sector = geo.places.find((row) => row.sector === "Kacyiru");
    assert.ok(sector);
    assert.equal(sector.district, "Gasabo");
    assert.equal(sector.sellers, 2);
    assert.equal(sector.verifiedSellers, 1);
    assert.equal(sector.buyers, 3);
    assert.equal(sector.verifiedBuyers, 2);
    assert.equal(sector.contractedBuyers, 2);
    assert.equal(sector.scouts, 1);
    assert.equal(sector.lots, 4);
    assert.equal(sector.verifiedLots, 3);
    assert.equal(sector.confirmedLots, 2);
    assert.equal(sector.birdsListed, 1200);
    assert.equal(sector.committedMatches, 1);
    assert.equal(sector.committedBirds, 150);
    const districtWide = geo.places.find((row) => row.sector == null);
    assert.equal(districtWide.demands, 2);
    assert.equal(districtWide.demandBirds, 500);
    assert.equal(geo.totals.sellers, 2);
    assert.equal(geo.totals.buyers, 3);
    assert.equal(geo.totals.contractedBuyers, 2);
    assert.equal(geo.totals.lots, 4);
    assert.equal(geo.totals.demandBirds, 500);
  });

  it("keeps only the agreed public count fields on each place", () => {
    const geo = buildSalesGeography(input({
      lots: [{ district: "Gasabo", sector: "Kacyiru", lots: 1, verifiedLots: 1, confirmedLots: 1, birdsListed: 100 }],
    }), NOW);
    assert.deepEqual(Object.keys(geo.places[0]).sort(), [
      "birdsListed",
      "buyers",
      "committedBirds",
      "committedMatches",
      "confirmedLots",
      "contractedBuyers",
      "demandBirds",
      "demands",
      "district",
      "lots",
      "scouts",
      "sector",
      "sellers",
      "verifiedBuyers",
      "verifiedLots",
      "verifiedSellers",
    ].sort());
  });

  it("normalises district and sector casing, and falls back to district-level when a sector is not official", () => {
    assert.deepEqual(normalizeGeoPlace(" gasabo ", " kacyiru "), { district: "Gasabo", sector: "Kacyiru" });
    assert.deepEqual(normalizeGeoPlace("Gasabo", "Not a sector"), { district: "Gasabo", sector: null });
    assert.deepEqual(normalizeGeoPlace("Nowhere", "Kacyiru"), { district: "District unknown", sector: null });
    const geo = buildSalesGeography(input({
      buyers: [
        { district: "Gasabo", sector: "Not a sector", buyers: 2, verifiedBuyers: 1 },
        { district: "Nowhere", sector: "Kacyiru", buyers: 4, verifiedBuyers: 3 },
      ],
    }), NOW);
    const gasabo = geo.places.find((row) => row.district === "Gasabo");
    const unknown = geo.places.find((row) => row.district === "District unknown");
    assert.equal(gasabo.sector, null);
    assert.equal(gasabo.buyers, 2);
    assert.equal(unknown.sector, null);
    assert.equal(unknown.buyers, 4);
  });

  it("summarises whole districts and exact sectors without mixing them", () => {
    const rows = [
      { district: "Gasabo", sector: "Kacyiru", lots: 2, birdsListed: 200 },
      { district: "Gasabo", sector: null, lots: 1, birdsListed: 100 },
      { district: "Kicukiro", sector: "Gatenga", lots: 5, birdsListed: 500 },
    ].map((row) => ({
      buyers: 0,
      verifiedBuyers: 0,
      contractedBuyers: 0,
      sellers: 0,
      verifiedSellers: 0,
      scouts: 0,
      verifiedLots: 0,
      confirmedLots: 0,
      demands: 0,
      demandBirds: 0,
      committedMatches: 0,
      committedBirds: 0,
      ...row,
    }));
    assert.equal(placeMatches(rows[0], "Gasabo", null), true);
    assert.equal(placeMatches(rows[0], "Gasabo", "Kacyiru"), true);
    assert.equal(placeMatches(rows[1], "Gasabo", "Kacyiru"), false);
    assert.equal(summariseGeoPlaces(rows.filter((row) => placeMatches(row, "Gasabo", null))).lots, 3);
    assert.equal(summariseGeoPlaces(rows.filter((row) => placeMatches(row, "Gasabo", "Kacyiru"))).lots, 2);
  });

  it("does not invent geography when the database read fails", async () => {
    const geo = await loadSalesGeography(async () => {
      const err = new Error("relation does not exist");
      err.code = "42P01";
      throw err;
    });
    assert.equal(geo.available, false);
    assert.equal(geo.places.length, 0);
    assert.match(geo.reason, /could not be read/i);
  });

  it("rejects an impossible area before querying detail rows", async () => {
    let queried = false;
    const result = await loadSalesGeographyArea(async () => {
      queried = true;
      return { rows: [] };
    }, { district: "Gasabo", sector: "Not a sector" });
    assert.equal(result.ok, false);
    assert.equal(result.status, 400);
    assert.equal(queried, false);
  });
});
