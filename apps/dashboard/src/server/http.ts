import "server-only";

import { NextResponse } from "next/server";
import { ZodError } from "zod";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message);
  }
}

export const NO_STORE = { "cache-control": "no-store, max-age=0", pragma: "no-cache" } as const;

export function json(data: unknown, init: { status?: number; headers?: Record<string, string> } = {}) {
  return NextResponse.json(data, { status: init.status ?? 200, headers: { ...NO_STORE, ...init.headers } });
}

/** Wraps a route handler: HttpError -> its status, ZodError -> 400, anything else -> 500 (logged, not leaked). */
export function handler<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await fn(...args);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, { status: err.status });
      if (err instanceof ZodError) return json({ error: err.issues[0]?.message ?? "Invalid input" }, { status: 400 });
      // Name, code and message only: a whole Prisma error can carry query values.
      const e = err as { name?: string; code?: string; message?: string };
      console.error("[dashboard] unhandled route error", e?.name, e?.code ?? "", String(e?.message ?? err).slice(0, 500));
      return json({ error: "Internal error" }, { status: 500 });
    }
  };
}

/**
 * Recording data (frames, gloves, audio, manifests) is only handed to the
 * dashboard's own pages fetching it in the background: not to someone
 * opening the URL in the address bar (that would save the file), and not to
 * other sites. Browsers send Sec-Fetch-* headers and pages can't forge them.
 * Non-browser clients don't send them; those still need a session (staff
 * data) or only reach the public samples.
 */
export function assertPageFetch(req: Request) {
  const site = req.headers.get("sec-fetch-site");
  const mode = req.headers.get("sec-fetch-mode");
  const dest = req.headers.get("sec-fetch-dest");
  if (mode === "navigate" || dest === "document" || dest === "iframe" || (site && site !== "same-origin")) {
    throw new HttpError(403, "This data can only be viewed in the dashboard.");
  }
}

export function clientIp(req: Request): string | null {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0]!.trim();
  return req.headers.get("x-real-ip");
}

export async function body<T>(req: Request, schema: { parse: (v: unknown) => T }): Promise<T> {
  const raw = await req.json().catch(() => {
    throw new HttpError(400, "Expected a JSON body");
  });
  return schema.parse(raw);
}
