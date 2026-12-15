// Spike 3E: how the pieces are put together. The order matters and is the thing to copy:
//   1. compilers first (Zod replaces Ajv for validation and for response serialising),
//   2. the problem handlers on the root instance,
//   3. @fastify/swagger BEFORE any route, or those routes are missing from the document,
//   4. the route plugins.

import swagger from "@fastify/swagger";
import Fastify, { type FastifyInstance } from "fastify";
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import type { Writable } from "node:stream";
import { contractPlugin, type StoredRecord } from "./contract-plugin.ts";
import { installProblemHandlers } from "./problem-map.ts";
import { uploadPlugin, type UploadLimits } from "./upload-plugin.ts";
import type { PaginationQuery } from "@parity/contracts";

export type ContractAppOptions = {
  readonly rows?: readonly StoredRecord[];
  readonly onQuery?: (query: PaginationQuery) => void;
  readonly uploadLimits?: UploadLimits;
  /** Send log lines here (as JSON, one per line) instead of discarding them. */
  readonly logStream?: Writable;
};

export function buildContractApp(options: ContractAppOptions = {}): FastifyInstance {
  const app = Fastify({
    logger: options.logStream === undefined ? false : { level: "info", stream: options.logStream },
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  installProblemHandlers(app);

  void app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: { title: "Parity API (spike 3E)", version: "0.0.0" },
    },
    transform: jsonSchemaTransform,
  });
  void app.register(contractPlugin, {
    rows: options.rows ?? [],
    ...(options.onQuery === undefined ? {} : { onQuery: options.onQuery }),
  });
  void app.register(uploadPlugin, {
    ...(options.uploadLimits === undefined ? {} : { limits: options.uploadLimits }),
  });
  return app;
}
