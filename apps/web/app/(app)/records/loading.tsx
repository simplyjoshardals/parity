import { RecordsFrame } from "../../../components/domain/RecordsFrame";
import { RecordsSkeleton } from "../../../components/domain/RecordsSkeleton";

export default function Loading() {
  return (
    <RecordsFrame>
      <RecordsSkeleton />
    </RecordsFrame>
  );
}
