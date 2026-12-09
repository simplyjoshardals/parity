import { createApi } from "./create-api";
import { makeFetcher } from "./fetcher";

// For client islands. Relative URLs on the single origin (T0.13); the browser sends the cookie.
export const browserApi = createApi(
  makeFetcher({ baseUrl: "/api/v1", credentials: "same-origin" }),
);
