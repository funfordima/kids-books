import Link from "next/link";
import { StatusPanel } from "./status";

/** The backend refused because there is no active subscription (403). */
export function SubscriptionRequiredNotice({
  title
}: {
  readonly title: string;
}) {
  return (
    <StatusPanel
      title={title}
      action={
        <Link className="button" href="/pricing">
          See pricing
        </Link>
      }
    >
      <p>An active subscription is needed to open your books.</p>
    </StatusPanel>
  );
}
