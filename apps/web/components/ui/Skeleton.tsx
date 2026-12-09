/** One ruled hairline the width of the text it stands in for. Decorative: the region says "loading". */
export function SkeletonBar({ className = "w-24" }: { className?: string }) {
  return (
    <span aria-hidden="true" className={`skeleton inline-block h-2 align-middle ${className}`} />
  );
}
