import type { Metadata } from "next";
import { RecordsFrame } from "../../../components/domain/RecordsFrame";
import { RecordsView } from "../../../components/domain/RecordsView";
import { serverApi } from "../../../lib/api/server";
import { loadRecords } from "../../../lib/records/load";

export const metadata: Metadata = { title: "Records" };

// A Server Component with no client JavaScript. A failed load is data (RecordsLoad), drawn by the
// error state; only a setup mistake, such as a bad API_INTERNAL_URL, reaches error.tsx.
export default async function RecordsPage() {
  const load = await loadRecords(await serverApi());

  return (
    <RecordsFrame>
      <RecordsView load={load} retryHref="/records" />
    </RecordsFrame>
  );
}
