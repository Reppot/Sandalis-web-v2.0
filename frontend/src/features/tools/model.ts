import type { ReactNode } from "react";
import type { MessageKey, UiIcon } from "@/shared";

/** Module metadata stays lightweight so the navigation does not import calculator UIs. */
export interface ToolModule {
  id: string;
  icon: UiIcon;
  label: MessageKey;
  render?: () => ReactNode;
  /** Uses clan data (stockpiles, reports) and receives the matching navigation badge. */
  clanData?: boolean;
  isNew?: boolean;
}

/** Calculators are listed before the matching calculator chunk is requested. */
export const TOOL_CALCULATORS: ToolModule[] = [
  { id: "facility", icon: "facility", label: "tools.facility", isNew: true },
  { id: "mpf", icon: "mpf", label: "tools.mpf" },
  { id: "factory", icon: "factory", label: "tools.factory" },
  { id: "refinery", icon: "refinery", label: "tools.refinery" },
];
