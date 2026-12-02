import { NextRequest, NextResponse } from "next/server";

const CSP_DIRECTIVES = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "form-action 'self' https://discord.com",
  "script-src 'self' 'nonce-{{nonce}}' 'strict-dynamic'",
  // The interface uses React style props for measured maps, widths and theme colors.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "media-src 'self' https: blob:",
  "worker-src 'self' blob:",
].join("; ");

function clientAddress(request: NextRequest): string | null {
  // Render appends the verified visitor address after its proxy chain.
  const forwarded = request.headers.get("x-forwarded-for");
  const address = forwarded?.split(",").map((part) => part.trim()).filter(Boolean).at(-1);
  return address || null;
}

export function middleware(request: NextRequest) {
  if (request.nextUrl.pathname === "/_next/image") {
    return new NextResponse(null, { status: 404 });
  }

  const requestHeaders = new Headers(request.headers);
  const address = clientAddress(request);
  if (address) requestHeaders.set("x-chronum-client-ip", address);
  else requestHeaders.delete("x-chronum-client-ip");

  // API requests also pass through Next rewrites; attach the trusted edge IP, but
  // keep HTML CSP out of JSON, downloads, and proxied backend responses.
  if (request.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  if (process.env.NODE_ENV !== "production") {
    return NextResponse.next({ request: { headers: requestHeaders } });
  }

  const nonce = crypto.randomUUID();
  const contentSecurityPolicy = CSP_DIRECTIVES.replace("{{nonce}}", nonce);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("content-security-policy", contentSecurityPolicy);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", contentSecurityPolicy);
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|favicon.ico|robots.txt|sitemap.xml).*)"],
};
