type Props = {
  size?: number;
  className?: string;
};

/** Cleva Farm product mark (family tile). Prefer the real SVG, not a PNG wrapper. */
export function BrandLogo({ size = 36, className = "" }: Props) {
  const px = Math.max(1, Math.round(size));
  return (
    <img
      src="/icon.svg"
      alt="Clevafarm logo"
      width={px}
      height={px}
      className={["object-contain", className].join(" ").trim()}
      style={{ imageRendering: "auto" }}
      loading="eager"
      decoding="async"
      draggable={false}
    />
  );
}
