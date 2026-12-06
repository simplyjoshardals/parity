import helmet from "@fastify/helmet";
import fp from "fastify-plugin";

/**
 * Security headers on every response, including problem responses. Helmet's defaults are kept: this
 * API only returns JSON, so a strict Content-Security-Policy costs nothing. The OpenAPI page of
 * T0b.5 will need its own exception, in non-production only.
 */
export const helmetPlugin = fp(
  async (app) => {
    await app.register(helmet);
  },
  { name: "parity-helmet" },
);
