import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { useMessages } from "gt-react";
import { RotateCwIcon } from "lucide-react";

/** Time until a quota resets, beside its percentage. Under a minute it is about to clear. */
export function ResetCountdown({ ms }: { readonly ms: number }) {
  const m = useMessages();
  if (!(ms >= 60_000)) return null;
  return (
    <span className="flex items-center justify-end gap-1 whitespace-nowrap text-muted-foreground/75 tabular-nums group-hover:text-muted-foreground">
      <RotateCwIcon aria-hidden className="size-2.5 shrink-0" />
      {formatDuration(ms, m)}
    </span>
  );
}
