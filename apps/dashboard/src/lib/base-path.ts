// The dashboard can be served under a sub-path (e.g. /looni-dashboard on the
// portal's domain). Next adds basePath to <Link>, router and redirect()
// automatically, but not to fetch() URLs or plain asset paths: use this.
export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
export const withBase = (path: string) => `${BASE_PATH}${path}`;
