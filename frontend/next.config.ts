import type { NextConfig } from "next";
import path from "path";

// Бэкенд живёт за прокси того же origin: браузер видит только фронтовый домен,
// поэтому сессионная кука first-party (SameSite=Lax), а CORS не нужен.
const backendUrl = (process.env.BACKEND_URL ?? "http://localhost:8000").replace(/\/$/, "");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // значок Next в углу не нужен (и не должен попадать в скриншоты руководства)
  devIndicators: false,
  // самодостаточный server.js для Docker-образа (Dockerfile в корне репозитория)
  output: "standalone",
  outputFileTracingRoot: path.resolve(__dirname),
  images: {
    // В приложении нет next/image. Закрываем optimizer API для внешних
    // и локальных источников, пока не появится конкретный allow-list.
    remotePatterns: [],
    localPatterns: [],
  },
  experimental: {
    // Render free-tier просыпается до ~60 с — дефолтных 30 с прокси не хватает
    proxyTimeout: 120_000,
  },
  // Базовые заголовки для страниц и проксируемого API. CSP с nonce добавляет middleware.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=31536000" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
  async rewrites() {
    return [
      {
        source: "/api/v1/:path*",
        destination: `${backendUrl}/api/v1/:path*`,
      },
    ];
  },
};

export default nextConfig;
