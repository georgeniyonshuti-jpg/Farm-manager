import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { FeatureCollection, Geometry } from "geojson";
import { Maximize2, Minimize2 } from "lucide-react";
import { Button, IconButton } from "../ui";
import { useAuth } from "../../auth/AuthContext";
import {
  fetchSalesGeographyArea,
  type SalesGeoArea,
  type SalesGeoAreaDetail,
  type SalesGeographySnapshot,
} from "../../api/salesGeography.api";
import {
  districtFromFeature,
  fillOpacity,
  formatGeoCount,
  geoCountForKind,
  geoChipSpec,
  geoMarksForZoom,
  geoSummaryParts,
  visibleGeoKinds,
  GEO_KINDS,
  type GeoKind,
  type GeoMark,
} from "./districtMapModel";
import { SalesAreaPanel } from "./SalesAreaPanel";

const TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const TILE_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

const KIND_META: Record<GeoKind, { label: string; plural: string }> = {
  seller: { label: "Seller", plural: "Sellers" },
  buyer: { label: "Buyer", plural: "Buyers" },
  scout: { label: "Scout", plural: "Scouts" },
  lot: { label: "Lot", plural: "Lots" },
};

/** Constant decoration-only strings. Never built from user input. */
const SYMBOLS: Record<GeoKind, string> = {
  seller:
    '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="10" fill="#0072B2"/><path d="M12 16.5v-9M8.4 11 12 7.4 15.6 11" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  buyer:
    '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false"><path d="M12 3.2 21.2 19.5H2.8Z" fill="#E69F00" stroke="#8a5a00" stroke-width="1.1" stroke-linejoin="round"/><path d="M12 8.6v6.2M8.9 12.1l3.1 3 3.1-3" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  scout:
    '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false"><path d="M12 2.7 20 7.35v9.3L12 21.3 4 16.65v-9.3Z" fill="#7c3aed"/><path d="M8.2 12h7.6M12 8.2v7.6" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg>',
  lot:
    '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false"><path d="M8 3.5h8L20.3 9 12 20.8 3.7 9Z" fill="#009E73" stroke="#046a4e" stroke-width="1" stroke-linejoin="round"/><path d="M3.7 9h16.6M8 3.5 9.9 9 12 20.8M16 3.5 14.1 9 12 20.8" fill="none" stroke="rgba(255,255,255,0.75)" stroke-width="1.1" stroke-linejoin="round"/></svg>',
};

function chipHtml(kind: GeoKind, count: number): string {
  const spec = geoChipSpec(kind, count);
  const symbol = SYMBOLS[kind].replace('width="15" height="15"', `width="${spec.symbolPx}" height="${spec.symbolPx}"`);
  return `<span class="geo-chip geo-chip-${kind}" style="height: ${spec.height}px; font-size: ${spec.fontPx}px">${symbol}<span class="geo-chip-count">${formatGeoCount(count)}</span></span>`;
}

function isCollection(data: unknown): data is FeatureCollection<Geometry> {
  if (!data || typeof data !== "object") return false;
  const value = data as FeatureCollection<Geometry>;
  return value.type === "FeatureCollection" && Array.isArray(value.features);
}

function tooltipLines(title: string, lines: string[]): HTMLElement {
  const root = document.createElement("div");
  const head = document.createElement("strong");
  head.textContent = title;
  root.appendChild(head);
  for (const line of lines) {
    const row = document.createElement("div");
    row.textContent = line;
    root.appendChild(row);
  }
  return root;
}

function sameArea(a: SalesGeoArea | null, district: string, sector: string | null): boolean {
  return Boolean(a && a.district === district && (a.sector || null) === (sector || null));
}

export function DistrictMap({
  geography,
  loadArea,
  onSelect,
}: {
  geography: SalesGeographySnapshot | null | undefined;
  loadArea?: (area: SalesGeoArea) => Promise<SalesGeoAreaDetail>;
  onSelect?: (district: string) => void;
}) {
  const { token } = useAuth();
  const figureRef = useRef<HTMLElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markersRef = useRef<L.LayerGroup | null>(null);
  const boundaryPathsRef = useRef(new Map<string, L.Path>());
  const markerElementsRef = useRef(new Map<string, { element: HTMLElement; district: string | null; sector: string | null; kind: GeoKind }>());
  const chooseRef = useRef<(district: string, sector: string | null, kind: GeoKind | null) => void>(() => undefined);
  const [geo, setGeo] = useState<FeatureCollection<Geometry> | null>(null);
  const [failed, setFailed] = useState(false);
  const [hover, setHover] = useState<string | null>(null);
  const [zoom, setZoom] = useState(8);
  const [centers, setCenters] = useState(() => new Map<string, { lng: number; lat: number }>());
  const [hiddenKinds, setHiddenKinds] = useState<Record<GeoKind, boolean>>({
    seller: false,
    buyer: false,
    scout: false,
    lot: false,
  });
  const [selectedArea, setSelectedArea] = useState<SalesGeoArea | null>(null);
  const [selectedKind, setSelectedKind] = useState<GeoKind | null>(null);
  const [detail, setDetail] = useState<SalesGeoAreaDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailReload, setDetailReload] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const nativeFsRef = useRef(false);

  const rows = useMemo(() => geography?.places ?? [], [geography]);
  const geographyReady = Boolean(geography);
  const geographyAvailable = Boolean(geography?.available);

  const marks = useMemo<GeoMark[]>(
    () => (geographyAvailable ? geoMarksForZoom(rows, zoom, centers) : []),
    [geographyAvailable, rows, zoom, centers],
  );
  /** District-level rollups stay constant across zoom; used for shading and boundary tooltips. */
  const districtMarks = useMemo<GeoMark[]>(
    () => (geographyAvailable ? geoMarksForZoom(rows, 10, centers) : []),
    [geographyAvailable, rows, centers],
  );
  const districtByName = useMemo(() => new Map(districtMarks.map((mark) => [mark.district, mark])), [districtMarks]);
  const maxBirds = useMemo(
    () => Math.max(0, ...districtMarks.map((mark) => mark.birdsListed)),
    [districtMarks],
  );

  const defaultLoader = useCallback(
    (area: SalesGeoArea) => fetchSalesGeographyArea(token, area),
    [token],
  );
  const areaLoader = loadArea || defaultLoader;

  function choose(district: string, sector: string | null, kind: GeoKind | null) {
    setSelectedArea({ district, sector });
    setSelectedKind(kind);
    setDetailReload(0);
    onSelect?.(district);
  }

  useEffect(() => {
    chooseRef.current = choose;
  });

  useEffect(() => {
    if (!selectedArea) return;
    let cancelled = false;
    setDetailLoading(true);
    setDetailError(null);
    areaLoader(selectedArea)
      .then((result) => {
        if (cancelled) return;
        setDetail(result);
        setDetailLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setDetail(null);
        setDetailError(err instanceof Error ? err.message : "Could not load this area.");
        setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedArea, areaLoader, detailReload]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const map = L.map(host, {
      center: [-1.95, 29.9],
      zoom: 8,
      zoomSnap: 0.25,
      minZoom: 7,
      maxZoom: 15,
      scrollWheelZoom: false,
      keyboard: true,
      zoomControl: true,
      attributionControl: true,
    });
    L.tileLayer(TILE_URL, {
      maxZoom: 19,
      attribution: TILE_ATTRIBUTION,
    }).addTo(map);
    mapRef.current = map;
    const syncZoom = () => setZoom(map.getZoom());
    map.on("zoomend", syncZoom);
    const resizeObserver = new ResizeObserver(() => map.invalidateSize());
    resizeObserver.observe(host);
    return () => {
      map.off("zoomend", syncZoom);
      resizeObserver.disconnect();
      boundaryPathsRef.current.clear();
      markerElementsRef.current.clear();
      markersRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const onChange = () => {
      const isNative = Boolean(figureRef.current && document.fullscreenElement === figureRef.current);
      if (isNative) {
        nativeFsRef.current = true;
        setFullscreen(true);
      } else if (nativeFsRef.current) {
        nativeFsRef.current = false;
        setFullscreen(false);
      }
      window.setTimeout(() => mapRef.current?.invalidateSize(), 120);
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // The fallback overlay (used where the Fullscreen API is denied) locks
  // page scroll and closes on Escape, matching native fullscreen behavior.
  useEffect(() => {
    if (!fullscreen || nativeFsRef.current) return;
    const body = document.body;
    const previousOverflow = body.style.overflow;
    body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      nativeFsRef.current = false;
      setFullscreen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKey);
    };
  }, [fullscreen]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (fullscreen) map.scrollWheelZoom.enable();
    else map.scrollWheelZoom.disable();
  }, [fullscreen]);

  useEffect(() => {
    let cancelled = false;
    fetch("/data/districts.geojson")
      .then((res) => {
        if (!res.ok) throw new Error("missing");
        return res.json();
      })
      .then((data: unknown) => {
        if (cancelled) return;
        if (!isCollection(data)) {
          setFailed(true);
          return;
        }
        setGeo(data);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !geo) return;
    const paths = new Map<string, L.Path>();
    const nextCenters = new Map<string, { lng: number; lat: number }>();
    const boundaries = L.geoJSON(geo, {
      style: {
        color: "var(--map-district-line)",
        weight: 1,
        opacity: 0.8,
        fillColor: "var(--border-strong)",
        fillOpacity: 0.05,
      },
      onEachFeature: (feature, layer) => {
        const name = districtFromFeature(feature.properties);
        if (!name) return;
        const path = layer as L.Path;
        paths.set(name, path);
        path.on({
          mouseover: () => setHover(name),
          mouseout: () => setHover(null),
          click: () => chooseRef.current(name, null, null),
        });
        path.bindTooltip(tooltipLines(name, ["Click for area details"]), {
          sticky: true,
          direction: "top",
          className: "district-map-tooltip",
        });
      },
    });
    boundaries.addTo(map);
    boundaryPathsRef.current = paths;
    const bounds = boundaries.getBounds();
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [12, 12] });
      map.setMaxBounds(bounds.pad(0.35));
    }
    for (const [name, path] of paths) {
      if (path instanceof L.Polygon) {
        const center = path.getCenter();
        nextCenters.set(name, { lng: center.lng, lat: center.lat });
      }
      const element = path.getElement();
      if (!element) continue;
      element.setAttribute("tabindex", "0");
      element.setAttribute("role", "button");
      element.addEventListener("focus", () => setHover(name));
      element.addEventListener("blur", () => setHover(null));
      element.addEventListener("keydown", (event) => {
        if (!(event instanceof KeyboardEvent)) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        chooseRef.current(name, null, null);
      });
    }
    setCenters(nextCenters);
    return () => {
      map.removeLayer(boundaries);
      boundaryPathsRef.current = new Map();
    };
  }, [geo]);

  useEffect(() => {
    for (const [name, path] of boundaryPathsRef.current) {
      const mark = districtByName.get(name);
      const summary = mark ? geoSummaryParts(mark).join(", ") : "";
      const lines = mark && summary ? [summary, "Click for area details"] : ["No recorded activity", "Click for area details"];
      path.setTooltipContent(tooltipLines(name, lines));
      const element = path.getElement();
      if (element) {
        element.setAttribute(
          "aria-label",
          mark && summary ? `${name}. ${summary}. Click for area details.` : `${name}. No recorded activity. Click for area details.`,
        );
      }
    }
  }, [districtByName, geo]);

  useEffect(() => {
    for (const [name, path] of boundaryPathsRef.current) {
      const mark = districtByName.get(name);
      const selected = Boolean(selectedArea && selectedArea.district === name);
      const highlighted = selected || name === hover;
      path.setStyle({
        color: highlighted ? "var(--secondary-color)" : "var(--map-district-line)",
        weight: highlighted ? 2 : 1.4,
        opacity: highlighted ? 1 : 0.86,
        fillColor: mark ? "var(--chart-1)" : "var(--border-strong)",
        fillOpacity: mark ? 0.04 + fillOpacity(mark.birdsListed, maxBirds) * 0.22 : 0.045,
      });
    }
  }, [selectedArea, hover, districtByName, geo, maxBirds]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !geo) return;
    if (!markersRef.current) markersRef.current = L.layerGroup().addTo(map);
    const group = markersRef.current;
    group.clearLayers();
    const elements = new Map<string, { element: HTMLElement; district: string | null; sector: string | null; kind: GeoKind }>();
    for (const mark of marks) {
      const summaryLines = geoSummaryParts(mark);
      const zoomable = mark.level === "country" || mark.level === "province";
      const placeName = zoomable ? mark.label : mark.sector ? `${mark.sector}, ${mark.district}` : String(mark.district);
      const actionLine = zoomable ? "Click to zoom in for the breakdown" : "Click for area details";
      for (const kind of visibleGeoKinds(mark)) {
        if (hiddenKinds[kind]) continue;
        const count = geoCountForKind(mark, kind);
        const spec = geoChipSpec(kind, count);
        const icon = L.divIcon({
          className: `geo-marker geo-marker-${kind}`,
          html: chipHtml(kind, count),
          iconSize: [spec.width, spec.height],
          iconAnchor: spec.anchor,
        });
        const marker = L.marker([mark.lat, mark.lng], {
          icon,
          keyboard: true,
          interactive: true,
          riseOnHover: true,
        });
        const open = () => {
          if (zoomable) {
            const map = mapRef.current;
            // Land in the middle of the next level's band: country → province,
            // province → district. Sector-level pins open the area panel instead.
            const targetZoom = mark.level === "country" ? 9 : 10;
            // Instant jump: zoom animations silently never complete in browsers
            // where CSS transition events are unreliable, which leaves the map
            // stuck mid-flight with no zoomend. Instant is dependable everywhere.
            if (map) map.setView([mark.lat, mark.lng], targetZoom, { animate: false });
            return;
          }
          chooseRef.current(mark.district || mark.label, mark.sector, kind);
        };
        marker.on({
          mouseover: () => setHover(mark.district),
          mouseout: () => setHover(null),
          click: open,
        });
        marker.bindTooltip(
          tooltipLines(placeName, [...summaryLines, `${KIND_META[kind].plural}: ${formatGeoCount(count)}`, actionLine]),
          { direction: "top", offset: [0, -12], className: "district-map-tooltip" },
        );
        marker.addTo(group);
        const element = marker.getElement();
        if (element) {
          const key = `${mark.key}|${kind}`;
          element.setAttribute(
            "aria-label",
            `${placeName}. ${formatGeoCount(count)} ${count === 1 ? KIND_META[kind].label.toLowerCase() : KIND_META[kind].plural.toLowerCase()}. ${actionLine}.`,
          );
          element.addEventListener("focus", () => setHover(mark.district));
          element.addEventListener("blur", () => setHover(null));
          element.addEventListener("keydown", (event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            open();
          });
          elements.set(key, { element, district: mark.district, sector: mark.sector, kind });
        }
      }
    }
    markerElementsRef.current = elements;
    return () => {
      group.clearLayers();
      elements.clear();
    };
  }, [geo, marks, hiddenKinds]);

  useEffect(() => {
    for (const { element, district, sector, kind } of markerElementsRef.current.values()) {
      const active = district != null && sameArea(selectedArea, district, sector) && (!selectedKind || selectedKind === kind);
      element.classList.toggle("geo-marker-active", active);
    }
  }, [selectedArea, selectedKind, marks, hiddenKinds]);

  const hoverMark = hover ? districtByName.get(hover) : undefined;
  const selectedSummary = selectedArea
    ? marks.find((mark) => mark.district && sameArea({ district: mark.district, sector: mark.sector }, selectedArea.district, selectedArea.sector || null)) ||
      districtByName.get(selectedArea.district)
    : undefined;
  const caption = !geographyReady
    ? "Loading sales geography…"
    : !geographyAvailable
      ? geography?.reason || "Sales geography is not available."
      : hoverMark
        ? `${hoverMark.district}: ${geoSummaryParts(hoverMark).join(", ") || "no recorded activity"}. Click for area details.`
        : selectedArea && selectedSummary
          ? `${selectedArea.sector ? `${selectedArea.sector}, ` : ""}${selectedArea.district}: ${geoSummaryParts(selectedSummary).join(", ") || "no recorded activity"}.`
          : "Point at a district or marker; click for area details.";

  async function toggleFullscreen() {
    const figure = figureRef.current;
    if (!fullscreen) {
      let native = false;
      if (figure && typeof figure.requestFullscreen === "function" && document.fullscreenEnabled) {
        try {
          // Some embedders never settle this promise when the permission is
          // denied, so the fallback cannot wait for it indefinitely.
          native = await Promise.race([
            figure
              .requestFullscreen()
              .then(() => Boolean(document.fullscreenElement))
              .catch(() => false),
            new Promise<boolean>((resolve) => {
              window.setTimeout(() => resolve(false), 500);
            }),
          ]);
        } catch {
          native = false;
        }
      }
      nativeFsRef.current = native;
      setFullscreen(true);
      return;
    }
    if (nativeFsRef.current && document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {
        // The fullscreenchange listener reconciles state either way.
      }
    }
    nativeFsRef.current = false;
    setFullscreen(false);
  }

  return (
    <figure ref={figureRef} className={`sales-geo-figure${fullscreen ? " sales-geo-fullscreen" : ""}${fullscreen && !nativeFsRef.current ? " sales-geo-overlay" : ""}`}>
      <div className="sales-geo-toolbar">
        <div className="sales-geo-legend" role="group" aria-label="Symbol types">
          {GEO_KINDS.map((kind) => {
            const off = hiddenKinds[kind];
            return (
              <Button
                key={kind}
                size="sm"
                variant="secondary"
                className={`sales-geo-toggle${off ? " sales-geo-toggle-off" : ""}`}
                aria-pressed={!off}
                onClick={() => setHiddenKinds((current) => ({ ...current, [kind]: !current[kind] }))}
              >
                <span className="sales-geo-toggle-symbol" dangerouslySetInnerHTML={{ __html: SYMBOLS[kind] }} />
                {KIND_META[kind].plural}
              </Button>
            );
          })}
        </div>
        <IconButton
          size="sm"
          label={fullscreen ? "Exit fullscreen map" : "Open fullscreen map"}
          onClick={() => void toggleFullscreen()}
        >
          {fullscreen ? <Minimize2 size={16} aria-hidden /> : <Maximize2 size={16} aria-hidden />}
        </IconButton>
      </div>
      <div className="sales-geo-body">
        <div className="district-map-frame">
          <div
            ref={hostRef}
            className="district-map"
            role="group"
            aria-label="Interactive map of sellers, buyers, scouts, and lots by district"
          />
          {!geo ? (
            <div className="district-map-state" role={failed ? "alert" : undefined}>
              <span>{failed ? "District boundaries are not loaded yet." : "Loading map…"}</span>
            </div>
          ) : null}
        </div>
        {selectedArea ? (
          <SalesAreaPanel
            area={selectedArea}
            detail={detail}
            loading={detailLoading}
            error={detailError}
            highlightKind={selectedKind}
            onClose={() => {
              setSelectedArea(null);
              setSelectedKind(null);
              setDetail(null);
              setDetailError(null);
            }}
            onRetry={() => setDetailReload((count) => count + 1)}
          />
        ) : null}
      </div>
      <figcaption className="mt-2 text-sm text-[var(--text-primary)]" aria-live="polite">
        {caption}
      </figcaption>
      <ul
        className="mt-2 flex flex-wrap gap-x-4 gap-y-1 type-caption text-[var(--text-muted)]"
        aria-label="How to read this map"
      >
        <li>Zoom in: numbers split — country, province, district, sector</li>
        <li>Click a symbol or district for area details</li>
        <li>Bigger sign: bigger count · darker district: more birds listed</li>
      </ul>
      <p className="mt-2 type-caption text-[var(--text-muted)]">
        Boundaries: geoBoundaries (CC BY 4.0). Tiles: OpenStreetMap contributors.
      </p>
    </figure>
  );
}
