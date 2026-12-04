import Link from "next/link";

export function Pager({ page, pages, total, params }: { page: number; pages: number; total: number; params: Record<string, string | undefined> }) {
  const href = (p: number) => {
    const q = new URLSearchParams(Object.entries({ ...params, page: String(p) }).filter(([, v]) => v) as [string, string][]);
    return `?${q}`;
  };
  return (
    <div className="mt-3 flex items-center justify-between text-sm text-muted">
      <span>
        {total} episode{total === 1 ? "" : "s"}
      </span>
      <div className="flex items-center gap-2">
        {page > 1 && (
          <Link className="rounded-md border border-line px-2.5 py-1 hover:border-accent" href={href(page - 1)}>
            ← Prev
          </Link>
        )}
        <span>
          Page {page} / {pages}
        </span>
        {page < pages && (
          <Link className="rounded-md border border-line px-2.5 py-1 hover:border-accent" href={href(page + 1)}>
            Next →
          </Link>
        )}
      </div>
    </div>
  );
}
