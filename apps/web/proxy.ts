import { NextResponse, type NextRequest } from "next/server";
import { mockRequestHeaders } from "./lib/api/mock/scenario-header";

// Next 16 calls this file `proxy` (it was `middleware`). Today it only carries the mock scenario
// from the URL to the server API client (T0.14, ADR 0014). It does nothing unless API_MODE=mock
// in development or test. The sign-in redirect (slice S1, FRONTEND_ARCHITECTURE.md 9.1) joins it.
export function proxy(request: NextRequest) {
  const headers = mockRequestHeaders({
    apiMode: process.env.API_MODE,
    nodeEnv: process.env.NODE_ENV,
    url: request.nextUrl,
    headers: request.headers,
  });
  return headers ? NextResponse.next({ request: { headers } }) : NextResponse.next();
}

export const config = {
  // Pages only: not the /api rewrite to the backend, Next's own files, or static files.
  matcher: ["/((?!api|_next/static|_next/image|.*\\..*).*)"],
};
