import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { RWANDA_DISTRICTS } from "../../lib/rwandaLocations.ts";
import locations from "../../data/rwandaLocations.json" with { type: "json" };
import {
  districtFromFeature,
  fillOpacity,
  matchDistrictName,
  sectorCenter,
  whiteSpaceDistricts,
  formatGeoCount,
  geoChipSpec,
  geoLevelForZoom,
  geoMarksForZoom,
  visibleGeoKinds,
} from "./districtMapModel.ts";

describe("district map helpers", () => {
  it("matches every official district name and rejects names that cannot be drawn", () => {
    for (const name of RWANDA_DISTRICTS) {
      assert.equal(matchDistrictName(name), name);
      assert.equal(matchDistrictName(`  ${name}  `), name);
    }
    assert.equal(RWANDA_DISTRICTS.length, 30);
    assert.equal(matchDistrictName("District unknown"), null);
    assert.equal(matchDistrictName("Unknown"), null);
    assert.equal(matchDistrictName(""), null);
    assert.equal(matchDistrictName(null), null);
    assert.equal(matchDistrictName(undefined), null);
  });

  it("reads a feature name and stays quiet when the name is missing", () => {
    assert.equal(districtFromFeature({ shapeName: "Gasabo" }), "Gasabo");
    assert.equal(districtFromFeature({}), null);
    assert.equal(districtFromFeature(null), null);
    assert.equal(districtFromFeature(undefined), null);
    assert.equal(districtFromFeature({ shapeName: 3 }), null);
  });

  it("lists districts with supply or demand and no scout", () => {
    assert.deepEqual(
      whiteSpaceDistricts(
        [
          { district: "Gasabo", supply: 10, demand: 4 },
          { district: "Nyagatare", supply: 0, demand: 8 },
          { district: "Musanze", supply: 0, demand: 0 },
          { district: "District unknown", supply: 3, demand: 0 },
        ],
        [{ district: "Gasabo", scouts: 1 }],
      ),
      [
        { district: "District unknown", supply: 3, demand: 0 },
        { district: "Nyagatare", supply: 0, demand: 8 },
      ],
    );
    assert.deepEqual(whiteSpaceDistricts([], []), []);
  });

  it("bundles the 30 official district shapes", () => {
    const file = fileURLToPath(new URL("../../../public/data/districts.geojson", import.meta.url));
    const bytes = readFileSync(file);
    assert.ok(bytes.byteLength < 200_000);
    const data = JSON.parse(bytes.toString("utf8")) as {
      features: { properties: { shapeName: string } }[];
    };
    const names = data.features.map((feature) => feature.properties.shapeName).sort();
    assert.deepEqual(names, [...RWANDA_DISTRICTS].sort());
  });

  it("places every sector at its own center and keeps a repeated name in two districts", () => {
    let count = 0;
    for (const districts of Object.values(locations)) {
      for (const [district, sectors] of Object.entries(districts)) {
        for (const sector of sectors) {
          const hit = sectorCenter(district, sector);
          assert.ok(hit, `${district} ${sector}`);
          assert.ok(hit.lng > 28 && hit.lng < 31);
          assert.ok(hit.lat < -1 && hit.lat > -3);
          count += 1;
        }
      }
    }
    assert.equal(count, 416);
    const nyanza = sectorCenter("Nyanza", "Busasamana");
    const rubavu = sectorCenter("Rubavu", "Busasamana");
    assert.ok(nyanza && rubavu);
    assert.notEqual(nyanza.district, rubavu.district);
    assert.notEqual(nyanza.lng, rubavu.lng);
  });



  it("splits district activity into sector marks as the zoom passes the sector threshold", () => {
    const base = {
      buyers: 0,
      verifiedBuyers: 0,
      contractedBuyers: 0,
      scouts: 0,
      verifiedLots: 0,
      confirmedLots: 0,
      demands: 0,
      demandBirds: 0,
      committedMatches: 0,
      committedBirds: 0,
    };
    const rows = [
      { ...base, district: "Gasabo", sector: "Kacyiru", sellers: 1, verifiedSellers: 1, lots: 2, birdsListed: 200 },
      { ...base, district: "Gasabo", sector: "Remera", sellers: 3, verifiedSellers: 2, lots: 1, birdsListed: 100 },
    ];
    const centers = new Map([["Gasabo", { lng: 30.1, lat: -1.9 }]]);
    const zoomedOut = geoMarksForZoom(rows, 10, centers);
    assert.equal(zoomedOut.length, 1);
    assert.equal(zoomedOut[0].level, "district");
    assert.equal(zoomedOut[0].sellers, 4);
    assert.equal(zoomedOut[0].lots, 3);
    assert.equal(zoomedOut[0].birdsListed, 300);
    const zoomedIn = geoMarksForZoom(rows, 11, centers);
    assert.equal(zoomedIn.length, 2);
    assert.deepEqual(zoomedIn.map((row) => row.sector).sort(), ["Kacyiru", "Remera"]);
    assert.ok(zoomedIn.every((row) => row.level === "sector"));
    assert.notEqual(zoomedIn[0].lng, zoomedIn[1].lng);
  });

  it("keeps rows without an official sector at the district center after the split", () => {
    const base = {
      buyers: 0,
      verifiedBuyers: 0,
      contractedBuyers: 0,
      scouts: 0,
      sellers: 0,
      verifiedSellers: 0,
      verifiedLots: 0,
      confirmedLots: 0,
      demands: 0,
      demandBirds: 0,
      committedMatches: 0,
      committedBirds: 0,
    };
    const rows = [
      { ...base, district: "Gasabo", sector: null, lots: 2, birdsListed: 200 },
      { ...base, district: "Gasabo", sector: "Kacyiru", lots: 1, birdsListed: 100 },
    ];
    const centers = new Map([["Gasabo", { lng: 30.1, lat: -1.9 }]]);
    const marks = geoMarksForZoom(rows, 11, centers);
    assert.equal(marks.length, 2);
    const districtOnly = marks.find((row) => row.sector == null);
    assert.equal(districtOnly?.level, "district");
    assert.equal(districtOnly?.lng, 30.1);
    assert.equal(districtOnly?.lots, 2);
  });

  it("orders the activity symbols and omits empty types", () => {
    assert.deepEqual(
      visibleGeoKinds({ sellers: 2, buyers: 0, scouts: 1, lots: 3 }),
      ["seller", "scout", "lot"],
    );
    assert.equal(formatGeoCount(1000), "1,000");
    assert.equal(formatGeoCount(0), "0");
  });

  it("spreads the four symbol boxes around the shared center", () => {
    const seller = geoChipSpec("seller", 1000);
    const buyer = geoChipSpec("buyer", 1000);
    const scout = geoChipSpec("scout", 1000);
    const lot = geoChipSpec("lot", 1000);
    assert.ok(seller.width >= 48);
    assert.deepEqual([Math.sign(seller.anchor[0]), Math.sign(seller.anchor[1])], [1, 1]);
    assert.deepEqual([Math.sign(buyer.anchor[0]), Math.sign(buyer.anchor[1])], [-1, 1]);
    assert.deepEqual([Math.sign(scout.anchor[0]), Math.sign(scout.anchor[1])], [1, -1]);
    assert.deepEqual([Math.sign(lot.anchor[0]), Math.sign(lot.anchor[1])], [-1, -1]);
  });

  it("picks a darker green as the value grows and does not divide by zero", () => {
    assert.equal(fillOpacity(0, 0), 0.15);
    assert.equal(fillOpacity(10, 0), 0.15);
    assert.equal(fillOpacity(Number.NaN, 10), 0.15);
    assert.equal(fillOpacity(5, 10), 0.575);
    assert.equal(fillOpacity(10, 10), 1);
    assert.equal(fillOpacity(0, 10), 0.15);
    assert.equal(Number.isFinite(fillOpacity(0, 0)), true);
  });

  it("splits progressively from country to province to district to sector", () => {
    const base = {
      buyers: 0,
      verifiedBuyers: 0,
      contractedBuyers: 0,
      scouts: 0,
      verifiedSellers: 0,
      verifiedLots: 0,
      confirmedLots: 0,
      demands: 0,
      demandBirds: 0,
      committedMatches: 0,
      committedBirds: 0,
    };
    const rows = [
      { ...base, district: "Gasabo", sector: "Kacyiru", sellers: 2, lots: 1, birdsListed: 100 },
      { ...base, district: "Kicukiro", sector: "Gikondo", sellers: 1, lots: 2, birdsListed: 90 },
      { ...base, district: "Musanze", sector: "Muhoza", sellers: 4, lots: 3, birdsListed: 300 },
    ];
    const centers = new Map([
      ["Gasabo", { lng: 30.1, lat: -1.9 }],
      ["Kicukiro", { lng: 30.05, lat: -1.97 }],
      ["Musanze", { lng: 29.6, lat: -1.5 }],
    ]);

    const country = geoMarksForZoom(rows, 7.5, centers);
    assert.equal(country.length, 1);
    assert.equal(country[0].level, "country");
    assert.equal(country[0].label, "Rwanda");
    assert.equal(country[0].sellers, 7);
    assert.equal(country[0].lots, 6);

    const provinces = geoMarksForZoom(rows, 8.7, centers);
    assert.equal(provinces.length, 2);
    assert.ok(provinces.every((row) => row.level === "province"));
    const kigali = provinces.find((row) => row.label === "Kigali City");
    const north = provinces.find((row) => row.label === "Northern Province");
    assert.equal(kigali?.sellers, 3);
    assert.equal(kigali?.lots, 3);
    assert.equal(north?.sellers, 4);

    const districts = geoMarksForZoom(rows, 9.8, centers);
    assert.equal(districts.length, 3);
    assert.ok(districts.every((row) => row.level === "district"));

    const sectors = geoMarksForZoom(rows, 11, centers);
    assert.equal(sectors.length, 3);
    assert.ok(sectors.every((row) => row.level === "sector"));
  });

  it("pulls a province center toward the districts with the activity", () => {
    const base = {
      buyers: 0,
      verifiedBuyers: 0,
      contractedBuyers: 0,
      scouts: 0,
      verifiedSellers: 0,
      verifiedLots: 0,
      confirmedLots: 0,
      demands: 0,
      demandBirds: 0,
      committedMatches: 0,
      committedBirds: 0,
    };
    const rows = [
      { ...base, district: "Gasabo", sector: null, sellers: 9, lots: 0, birdsListed: 0 },
      { ...base, district: "Kicukiro", sector: null, sellers: 1, lots: 0, birdsListed: 0 },
    ];
    const centers = new Map([
      ["Gasabo", { lng: 30.2, lat: -1.9 }],
      ["Kicukiro", { lng: 30.0, lat: -2.0 }],
    ]);
    const marks = geoMarksForZoom(rows, 8.7, centers);
    assert.equal(marks.length, 1);
    // 9 of 10 sellers are in Gasabo, so the center sits much closer to it.
    assert.ok(Math.abs(marks[0].lng - 30.2) < Math.abs(marks[0].lng - 30.0));
    assert.ok(marks[0].lng > 30.1);
  });

  it("grows the chip as the count grows and never shrinks below the base size", () => {
    const small = geoChipSpec("lot", 1);
    const medium = geoChipSpec("lot", 25);
    const large = geoChipSpec("lot", 400);
    assert.ok(small.height >= 24);
    assert.ok(medium.height > small.height);
    assert.ok(large.height > medium.height);
    assert.ok(large.width > small.width);
    assert.ok(large.symbolPx > small.symbolPx);
    assert.ok(large.fontPx > small.fontPx);
    assert.equal(geoChipSpec("lot", 0).height, 0);
    // the box always fits the text of the count itself
    const huge = geoChipSpec("seller", 123456);
    assert.ok(huge.width >= huge.symbolPx + 6 * huge.fontPx * 0.62);
  });

  it("names the zoom level for each step of the progression", () => {
    assert.equal(geoLevelForZoom(7), "country");
    assert.equal(geoLevelForZoom(8.4), "country");
    assert.equal(geoLevelForZoom(8.5), "province");
    assert.equal(geoLevelForZoom(9.4), "province");
    assert.equal(geoLevelForZoom(9.5), "district");
    assert.equal(geoLevelForZoom(10.4), "district");
    assert.equal(geoLevelForZoom(10.5), "sector");
    assert.equal(geoLevelForZoom(12), "sector");
  });

  it("keeps every official district inside one of the five provinces", async () => {
    const { provinceForDistrict } = await import("../../lib/rwandaLocations.ts");
    const provinces = new Set<string>();
    for (const name of RWANDA_DISTRICTS) {
      const province = provinceForDistrict(name);
      assert.ok(province, `${name} has no province`);
      provinces.add(province);
    }
    assert.equal(provinces.size, 5);
  });
});
