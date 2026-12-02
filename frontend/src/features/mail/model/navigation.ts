export type MailDestination = "operations" | "feedback" | "orders" | "stockpiles" | "stats" | "management";

/** Resolve the site section that owns a mail item. Unknown kinds stay on operations. */
export function destinationForMailKind(kind: string): MailDestination {
  switch (kind) {
    case "feedback_reply":
      return "feedback";
    case "task_assigned":
    case "task_due":
    case "order_delivered":
    case "order_comment":
      return "orders";
    case "timer_warn":
    case "timer_expired":
      return "stockpiles";
    case "game_award":
      return "stats";
    case "faction_select":
      return "management";
    default:
      return "operations";
  }
}
