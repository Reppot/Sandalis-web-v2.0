"use client";

import { DesktopLocaleProvider } from '../../renderer/desktop-i18n';
import DesktopShell from '../../renderer/DesktopShell';

export default function DesktopHomePage() {
  return <DesktopLocaleProvider><DesktopShell /></DesktopLocaleProvider>;
}
