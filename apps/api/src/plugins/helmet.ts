import helmet from "@fastify/helmet";
import fp from "fastify-plugin";

/**
 * Security headers on every response, including problem responses. Helmet's defaults are kept: this
 * API only returns JSON, so a strict Content-Security-Policy costs nothing. The OpenAPI page, once
 * it is served (T0b.5 made the document, not the page: ADR 0016 part 3E), will need its own
 * exception, in non-production only.
 */
export const helmetPlugin = fp(
  async (app) => {
    await app.register(helmet);
  },
  { name: "parity-helmet" },
);
