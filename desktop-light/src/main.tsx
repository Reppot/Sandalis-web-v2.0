import React from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { languageNames, locales, normalizeLocale, translate, type Locale } from "./i18n";
import "./style.css";

type AuthView = { authenticated: boolean; clanName: string | null; displayName: string | null; error: string | null };
type SaveFile = { path: string; fileName: string };
type ScanResult = { stockpileCount: number; itemCount: number; skippedCount: number };
type Progress = "scanning" | "uploading";

function App() {
  const [locale, setLocale] = React.useState<Locale>("en");
  const [version, setVersion] = React.useState("");
  const [auth, setAuth] = React.useState<AuthView>({ authenticated: false, clanName: null, displayName: null, error: null });
  const [save, setSave] = React.useState<SaveFile | null>(null);
  const [progress, setProgress] = React.useState<Progress | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState("");
  const [noticeKind, setNoticeKind] = React.useState<"success" | "error" | "quiet">("quiet");
  const t = (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) => translate(locale, key, params);

  React.useEffect(() => {
    let disposed = false;
    let unlistenAuth: (() => void) | undefined;
    let unlistenProgress: (() => void) | undefined;
    const listenAuth = listen<AuthView>("chronum-auth", (event) => {
      if (disposed) return;
      const next = event.payload;
      setAuth(next);
      const errorKey = next.error === "state" ? "state"
        : next.error === "no_permission" ? "noPermission"
          : next.error === "denied" ? "denied"
            : next.error === "network" ? "network"
              : next.error ? "expired" : "";
      setNotice(errorKey ? t(errorKey) : "");
      setNoticeKind(next.error ? "error" : "quiet");
    }).then((unlisten) => { if (disposed) unlisten(); else unlistenAuth = unlisten; });
    const listenProgress = listen<Progress>("chronum-progress", (event) => {
      if (!disposed) setProgress(event.payload);
    }).then((unlisten) => { if (disposed) unlisten(); else unlistenProgress = unlisten; });
    const initialize = async () => {
      let selected: Locale;
      try {
        const savedLocale = localStorage.getItem("chronum-light.locale");
        selected = savedLocale ? normalizeLocale(savedLocale) : normalizeLocale(await invoke<string>("get_default_locale"));
      } catch { selected = normalizeLocale(navigator.language); }
      if (!disposed) setLocale(selected);
      try {
        const [currentAuth, foundSave] = await Promise.all([
          invoke<AuthView>("get_auth_state"), invoke<SaveFile | null>("discover_save_file"),
        ]);
        if (!disposed) { setAuth(currentAuth); setSave(foundSave); }
      } catch {
        if (!disposed) { setNotice(t("internal")); setNoticeKind("error"); }
      }
      try {
        const currentVersion = await invoke<string>("get_app_version");
        if (!disposed) setVersion(currentVersion);
      } catch { /* The version label is optional while the native bridge initializes. */ }
    };
    void initialize();
    return () => { disposed = true; unlistenAuth?.(); unlistenProgress?.(); void listenAuth; void listenProgress; };
  }, []);

  const connect = async () => {
    setNotice(""); setBusy(true);
    try { await invoke("begin_login"); }
    catch { setNotice(t("network")); setNoticeKind("error"); }
    finally { setBusy(false); }
  };

  const pickFile = async () => {
    setNotice("");
    try {
      const selected = await invoke<SaveFile | null>("choose_save_file", { title: t("chooseFile") });
      if (selected) setSave(selected);
    } catch { setNotice(t("scanError")); setNoticeKind("error"); }
  };

  const scan = async () => {
    if (!save) return;
    setBusy(true); setNotice(""); setNoticeKind("quiet"); setProgress("scanning");
    try {
      const result = await invoke<ScanResult>("scan_and_sync", { path: save.path });
      const skipped = result.skippedCount ? ` · ${t("skipped", { count: result.skippedCount })}` : "";
      setNotice(`${t("done", { stocks: result.stockpileCount, items: result.itemCount })}${skipped}`);
      setNoticeKind("success");
    } catch (error) {
      const message = String(error ?? "").toLowerCase();
      const key = message.includes("no named stockpiles") ? "noDetails"
        : message.includes("scan data is incomplete") || message.includes("duplicate stockpile identity") || message.includes("more stockpiles than") ? "scanError"
        : message.includes("sign in") ? "expired"
          : message.includes("scanner is missing") ? "scannerMissing"
            : message.includes("api could not be reached") ? "network"
              : message.includes("no_permission") || message.includes("permission") || message.includes("403") ? "noPermission"
              : message.includes("api declined") ? "denied"
                  : message.includes("could not read") || message.includes("too long") ? "scanError" : "internal";
      setNotice(t(key)); setNoticeKind("error");
      if (key === "expired") setAuth({ authenticated: false, clanName: null, displayName: null, error: "expired" });
    } finally { setProgress(null); setBusy(false); }
  };

  const signOut = async () => {
    try { await invoke("sign_out"); } catch { /* keep the interface responsive */ }
    setAuth({ authenticated: false, clanName: null, displayName: null, error: null });
  };

  const setLanguage = (value: string) => {
    const next = normalizeLocale(value);
    setLocale(next);
    localStorage.setItem("chronum-light.locale", next);
  };

  const statusText = progress === "scanning" ? t("scanning") : progress === "uploading" ? t("uploading") : notice;
  const fileDisplay = save?.fileName ?? t("noSave");

  return <main className="app-shell">
    <div className="signal-field" aria-hidden="true">{Array.from({ length: 17 }, (_, i) => <span key={i}>0101 &lt;&lt; # {"{}"} &gt;&gt; 1010 :: 1100 &lt;&lt;&lt;</span>)}</div>
    <header className="topbar">
      <div className="brand"><img src="/chronum-icon.png" alt="" /><span>CHRONUM</span><i>LIGHT</i></div>
      <label className="language"><span className="sr-only">Language</span><select value={locale} onChange={(event) => setLanguage(event.target.value)}>{locales.map((code) => <option key={code} value={code}>{languageNames[code]}</option>)}</select></label>
    </header>
    <section className="main-content">
      <p className="eyebrow">{t("header")}</p>
      <h1>Chronum<br /><span>Light</span></h1>
      <div className="rule"><span>∴</span><i /></div>

      <section className="file-card" aria-label={t("scanTitle")}>
        <div className="card-heading"><span className="card-icon">⌁</span><div><h2>{t("scanTitle")}</h2><p>{save ? t("autoFind") : t("noSave")}</p></div><button className="icon-button" onClick={() => void pickFile()} title={t("chooseFile")} aria-label={t("chooseFile")}>↗</button></div>
        <div className="file-name" title={save?.path ?? ""}><span className={`file-dot ${save ? "is-ready" : ""}`} />{fileDisplay}</div>
        {save && <p className="file-path" title={save.path}>{save.path}</p>}
        <button className="primary-button" disabled={!save || !auth.authenticated || busy} onClick={() => void scan()}>
          <span className={busy ? "spinner" : "scan-glyph"} aria-hidden="true">{busy ? "" : "⌕"}</span>{busy ? statusText : t("sync")}
        </button>
      </section>

      <section className={`account-card ${auth.authenticated ? "is-connected" : ""}`}>
        <div className="account-mark" aria-hidden="true">{auth.authenticated ? "●" : "◉"}</div>
        <div className="account-copy"><h2>{auth.authenticated ? t("signedIn", { clan: auth.clanName ?? "" }) : t("signInTitle")}</h2>
          <p>{auth.authenticated ? auth.displayName : t("noAuth")}</p></div>
        {auth.authenticated ? <button className="text-button" onClick={() => void signOut()}>{t("signOut")}</button>
          : <button className="secondary-button" disabled={busy} onClick={() => void connect()}>{t("signIn")}</button>}
      </section>

      {notice && <div className={`notice notice-${noticeKind}`} role={noticeKind === "error" ? "alert" : "status"}>{notice}</div>}
      <p className="privacy-line"><span>◆</span>{t("help")}</p>
    </section>
    <footer className="footer"><span>{version ? t("version", { version }) : ""}</span><span>FOXHOLE LOGI</span></footer>
  </main>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
