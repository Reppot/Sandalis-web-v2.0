import { Suspense } from "react";
import { DesktopLightAuth } from "./ui";

export default function DesktopLightAuthPage() {
  return <Suspense fallback={<main className="light-auth-shell"><p>Chronum Light</p></main>}><DesktopLightAuth /></Suspense>;
}
