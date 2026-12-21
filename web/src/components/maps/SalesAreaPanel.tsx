import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ChevronRight, X } from "lucide-react";
import type {
  SalesGeoArea,
  SalesGeoAreaDetail,
  SalesGeoBuyer,
  SalesGeoContractedBuyer,
  SalesGeoDemand,
  SalesGeoLot,
  SalesGeoMatch,
  SalesGeoScout,
  SalesGeoSeller,
} from "../../api/salesGeography.api";
import { useCompanyNav } from "../../hooks/useCompanyNav";
import { Button, IconButton, StatusPill } from "../ui";
import { formatGeoCount, type GeoKind } from "./districtMapModel";

function number(value: number | null | undefined): string {
  return formatGeoCount(value || 0);
}

function shortDate(value: string | null | undefined): string {
  if (!value) return "no date";
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(date);
}

function readyLabel(lot: SalesGeoLot): string {
  if (lot.readyFrom && lot.readyTo && lot.readyFrom !== lot.readyTo) {
    return `${shortDate(lot.readyFrom)} – ${shortDate(lot.readyTo)}`;
  }
  return shortDate(lot.readyFrom || lot.readyTo);
}

function weeklyNeed(buyer: SalesGeoBuyer): string {
  const min = buyer.weeklyBirdsMin;
  const max = buyer.weeklyBirdsMax;
  if (min && max && min !== max) return `${number(min)}–${number(max)} birds/wk`;
  if (min) return `${number(min)} birds/wk`;
  if (max) return `up to ${number(max)} birds/wk`;
  return "weekly need not recorded";
}

function placeLine(district: string | null, sector: string | null): string {
  if (sector && district) return `${sector}, ${district}`;
  return district || "District not recorded";
}

function verificationPill(status: string | null) {
  if (status === "verified") return <StatusPill tone="success">Ops verified</StatusPill>;
  if (status === "rejected") return <StatusPill tone="danger">Rejected</StatusPill>;
  return <StatusPill tone="warning">Needs review</StatusPill>;
}

function RowLink({ href, children, label }: { href: string; children: ReactNode; label: string }) {
  return (
    <Link to={href} className="sales-area-row" aria-label={label}>
      <span className="sales-area-row-main">{children}</span>
      <ChevronRight size={16} aria-hidden />
    </Link>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="sales-area-empty">{children}</p>;
}

function Section({
  title,
  count,
  action,
  children,
}: {
  title: string;
  count?: number;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="sales-area-section">
      <div className="sales-area-section-head">
        <h4>
          {title}
          {count != null ? <span>{number(count)}</span> : null}
        </h4>
        {action}
      </div>
      {children}
    </section>
  );
}

function CountCard({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div className="sales-area-count">
      <span>{label}</span>
      <strong>{number(value)}</strong>
      {hint ? <small>{hint}</small> : null}
    </div>
  );
}

function lotStatus(lot: SalesGeoLot) {
  return (
    <span className="sales-area-pills">
      {lot.scoutConfirmedAt ? <StatusPill tone="success">Scout confirmed</StatusPill> : <StatusPill tone="warning">No scout visit</StatusPill>}
      {verificationPill(lot.verificationStatus)}
    </span>
  );
}

function LotRows({ rows, hrefFor, max = 5 }: { rows: SalesGeoLot[]; hrefFor: (path: string) => string; max?: number }) {
  if (!rows.length) return <Empty>No open or partial lots are recorded in this area.</Empty>;
  return (
    <div className="sales-area-rows">
      {rows.slice(0, max).map((lot) => (
        <RowLink
          key={lot.lotId}
          href={hrefFor(`/farm/pipeline/flocks/${lot.lotId}`)}
          label={`Open ${lot.farmLabel} in the flock book`}
        >
          <span className="sales-area-row-title">
            <strong>{lot.farmLabel}</strong>
            <span>{number(lot.birdCount)} birds</span>
          </span>
          <span className="sales-area-row-sub">
            {placeLine(lot.district, lot.sector)} · ready {readyLabel(lot)}
          </span>
          {lotStatus(lot)}
        </RowLink>
      ))}
    </div>
  );
}

function BuyerRows({ rows, hrefFor }: { rows: SalesGeoBuyer[]; hrefFor: (path: string) => string }) {
  if (!rows.length) return <Empty>No active buyers are recorded in this exact area.</Empty>;
  return (
    <div className="sales-area-rows">
      {rows.slice(0, 4).map((buyer) => (
        <RowLink
          key={buyer.buyerId}
          href={hrefFor(buyer.contactId ? `/farm/pipeline/people/${buyer.contactId}` : "/farm/pipeline/people")}
          label={`Open ${buyer.name} in the people book`}
        >
          <span className="sales-area-row-title">
            <strong>{buyer.name}</strong>
            <span>{buyer.buyerType}</span>
          </span>
          <span className="sales-area-row-sub">{weeklyNeed(buyer)}</span>
          <span className="sales-area-pills">{verificationPill(buyer.verificationStatus)}</span>
        </RowLink>
      ))}
    </div>
  );
}

function DemandRows({ rows }: { rows: SalesGeoDemand[] }) {
  if (!rows.length) return <Empty>No open buyer requests name this district.</Empty>;
  return (
    <ul className="sales-area-plain-list">
      {rows.slice(0, 4).map((demand) => (
        <li key={demand.demandId}>
          <strong>{number(demand.birdsNeeded)} birds</strong> for {demand.buyerName}
          <span>needed {shortDate(demand.neededFrom || demand.neededTo)}</span>
        </li>
      ))}
    </ul>
  );
}

function ContractRows({ rows, hrefFor }: { rows: SalesGeoContractedBuyer[]; hrefFor: (path: string) => string }) {
  if (!rows.length) return <Empty>No approved buyer contracts are recorded in this area.</Empty>;
  return (
    <div className="sales-area-rows">
      {rows.slice(0, 4).map((buyer) => (
        <RowLink
          key={buyer.contactId}
          href={hrefFor(`/farm/pipeline/people/${buyer.contactId}`)}
          label={`Open ${buyer.name} in the people book`}
        >
          <span className="sales-area-row-title">
            <strong>{buyer.name}</strong>
            <StatusPill tone="success">Contract approved</StatusPill>
          </span>
          <span className="sales-area-row-sub">
            {buyer.approvedAt ? `approved ${shortDate(buyer.approvedAt.slice(0, 10))}` : "approval date not recorded"}
          </span>
        </RowLink>
      ))}
    </div>
  );
}

function SellerRows({ rows, hrefFor }: { rows: SalesGeoSeller[]; hrefFor: (path: string) => string }) {
  if (!rows.length) return <Empty>No seller profiles are recorded in this exact area.</Empty>;
  return (
    <div className="sales-area-rows">
      {rows.slice(0, 3).map((seller) => (
        <RowLink
          key={seller.profileId}
          href={hrefFor(seller.contactId ? `/farm/pipeline/people/${seller.contactId}` : "/farm/pipeline/people")}
          label={`Open ${seller.displayName} in the people book`}
        >
          <span className="sales-area-row-title">
            <strong>{seller.displayName}</strong>
            <span>{seller.published ? "published" : "not public"}</span>
          </span>
          <span className="sales-area-pills">{verificationPill(seller.verificationStatus)}</span>
        </RowLink>
      ))}
    </div>
  );
}

function ScoutRows({ rows, hrefFor }: { rows: SalesGeoScout[]; hrefFor: (path: string) => string }) {
  if (!rows.length) return <Empty>No approved scouts are recorded in this exact area.</Empty>;
  return (
    <div className="sales-area-rows">
      {rows.slice(0, 3).map((scout) => (
        <RowLink
          key={scout.userId}
          href={hrefFor(scout.contactId ? `/farm/pipeline/people/${scout.contactId}` : "/farm/pipeline/people")}
          label={`Open ${scout.name} in the people book`}
        >
          <span className="sales-area-row-title">
            <strong>{scout.name}</strong>
            <StatusPill tone="info">Approved scout</StatusPill>
          </span>
        </RowLink>
      ))}
    </div>
  );
}

function MatchRows({ rows, hrefFor }: { rows: SalesGeoMatch[]; hrefFor: (path: string) => string }) {
  if (!rows.length) return <Empty>No committed matches are open in this area.</Empty>;
  return (
    <div className="sales-area-rows">
      {rows.slice(0, 4).map((match) => (
        <RowLink
          key={match.matchId}
          href={hrefFor(`/farm/pipeline/flocks/${match.lotId}`)}
          label={`Open ${match.farmLabel} in the flock book`}
        >
          <span className="sales-area-row-title">
            <strong>{number(match.birds)} birds</strong>
            <span>{match.buyerName}</span>
          </span>
          <span className="sales-area-row-sub">
            {match.farmLabel} · ready {shortDate(match.readyDate)}
          </span>
          <span className="sales-area-pills"><StatusPill tone="info">Committed</StatusPill></span>
        </RowLink>
      ))}
    </div>
  );
}

export function SalesAreaPanel({
  area,
  detail,
  loading,
  error,
  highlightKind,
  onClose,
  onRetry,
}: {
  area: SalesGeoArea;
  detail: SalesGeoAreaDetail | null;
  loading: boolean;
  error: string | null;
  highlightKind?: GeoKind | null;
  onClose: () => void;
  onRetry: () => void;
}) {
  const { companyHref } = useCompanyNav();
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    setExpanded(false);
  }, [area.district, area.sector]);
  const title = area.sector ? `${area.sector}, ${area.district}` : area.district;
  const counts = detail?.counts;
  return (
    <aside className="sales-area-panel" aria-label={`${title} area details`}>
      <header className="sales-area-head">
        <div>
          <p>Area details</p>
          <h3>{title}</h3>
          <span>{area.sector ? "Sector view" : "Whole district"} · phone numbers are not shown</span>
        </div>
        <IconButton size="sm" label="Close area details" onClick={onClose}>
          <X size={16} aria-hidden />
        </IconButton>
      </header>

      {loading ? (
        <div className="sales-area-loading" aria-live="polite">
          <span />
          <span />
          <span />
          <p>Loading this area…</p>
        </div>
      ) : null}

      {!loading && error ? (
        <div className="sales-area-error" role="alert">
          <p>{error}</p>
          <Button size="sm" variant="secondary" onClick={onRetry}>Retry</Button>
        </div>
      ) : null}

      {!loading && !error && detail && counts ? (
        <div className="sales-area-body">
          <div className="sales-area-count-grid">
            <CountCard label="Sellers" value={counts.sellers} hint={`${number(counts.verifiedSellers)} verified`} />
            <CountCard label="Buyers" value={counts.buyers} hint={`${number(counts.verifiedBuyers)} verified`} />
            <CountCard label="Lots" value={counts.lots} hint={`${number(counts.confirmedLots)} scout-confirmed`} />
            <CountCard label="Birds listed" value={counts.birdsListed} hint={`${number(counts.verifiedLots)} ops-verified lots`} />
          </div>

          {detail.districtDemand.demandBirds > 0 ? (
            <p className="sales-area-note">
              {number(detail.districtDemand.demandBirds)} birds wanted in {detail.area.district} across{" "}
              {number(detail.districtDemand.demands)} open {detail.districtDemand.demands === 1 ? "request" : "requests"}.
            </p>
          ) : null}

          <Section
            title="Lots to sell"
            count={counts.lots}
            action={<Link to={companyHref("/farm/pipeline/flocks")}>Flock book</Link>}
          >
            <LotRows rows={detail.lots} hrefFor={companyHref} max={expanded ? 5 : 2} />
            {!expanded && detail.lots.length > 2 ? (
              <p className="sales-area-more">+{detail.lots.length - 2} more in details below.</p>
            ) : null}
            {expanded && (detail.truncated.lots || detail.lots.length > 5) ? (
              <p className="sales-area-more">Open the flock book for the full list.</p>
            ) : null}
          </Section>

          <Button size="sm" variant="secondary" className="sales-area-expand" aria-expanded={expanded} onClick={() => setExpanded((open) => !open)}>
            {expanded ? "Hide details" : "Show details"}
          </Button>

          {expanded ? (
            <>
              <Section
                title="Buyers and demand"
                count={counts.buyers}
                action={<Link to={companyHref("/farm/pipeline/people")}>People book</Link>}
              >
                <p className="sales-area-note">Demand is recorded by district, not sector.</p>
                <DemandRows rows={detail.demands} />
                <BuyerRows rows={detail.buyers} hrefFor={companyHref} />
              </Section>

              <Section title="Contracted buyers" count={counts.contractedBuyers}>
                <ContractRows rows={detail.contractedBuyers} hrefFor={companyHref} />
              </Section>

              <Section title="Sellers" count={counts.sellers}>
                <SellerRows rows={detail.sellers} hrefFor={companyHref} />
              </Section>

              <Section title="Scouts" count={counts.scouts}>
                <ScoutRows rows={detail.scouts} hrefFor={companyHref} />
              </Section>

              <Section title="Deals in motion" count={counts.committedMatches}>
                <MatchRows rows={detail.matches} hrefFor={companyHref} />
              </Section>

              <details className="sales-area-definitions">
                <summary>Definitions</summary>
                <ul>
                  {Object.entries(detail.definitions).map(([key, text]) => (
                    <li key={key}>{text}</li>
                  ))}
                </ul>
              </details>
            </>
          ) : null}
          {highlightKind ? <p className="sales-area-note">Opened from the {highlightKind} symbol.</p> : null}
        </div>
      ) : null}
    </aside>
  );
}
