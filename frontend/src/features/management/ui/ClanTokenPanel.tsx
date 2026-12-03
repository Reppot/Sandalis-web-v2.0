"use client";

import * as React from "react";
import type { ClanRole } from "@/entities/session";
import { Field, Select, copyText, errorText, formatDateTime, useConfirm, useNotify, useT, type MessageKey, Icon } from "@/shared";
import { integrationsApi, type ClanApiToken, type ClanApiTokenCreated } from "@/features/management/api";

const ROLES: { value: ClanRole; label: MessageKey }[] = [
  { value: "guest", label: "role.guestReadOnly" },
  { value: "member", label: "role.member" },
  { value: "officer", label: "role.officer" },
];

/** Выпуск X-Clan-Token для ботов (clan:settings:write, admin+). Токен показывается один раз. */
export const ClanTokenPanel: React.FC = () => {
  const notify = useNotify();
  const t = useT();
  const [label, setLabel] = React.useState("");
  const [role, setRole] = React.useState<ClanRole>("guest");
  const [hours, setHours] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  const [issued, setIssued] = React.useState<ClanApiTokenCreated | null>(null);
  const [tokens, setTokens] = React.useState<ClanApiToken[] | null>(null);
  const [listError, setListError] = React.useState(false);
  const [revoking, setRevoking] = React.useState<string | null>(null);
  const [armed, confirm] = useConfirm();

  const loadTokens = React.useCallback(async () => {
    try {
      setTokens(await integrationsApi.listClanTokens());
      setListError(false);
    } catch {
      setListError(true);
    }
  }, []);
  React.useEffect(() => { void loadTokens(); }, [loadTokens]);

  const issue = async () => {
    if (!label.trim()) return;
    setBusy(true);
    try {
      const created = await integrationsApi.createClanToken({ label: label.trim(), role, expiresInHours: hours > 0 ? hours : null });
      setIssued(created);
      setLabel("");
      void loadTokens();
      notify({ title: t("token.title"), message: created.message, tone: "success" });
    } catch (err) {
      notify({ title: t("token.title"), message: errorText(err, t("token.failed")), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    setRevoking(id);
    try {
      await integrationsApi.revokeClanToken(id);
      if (issued?.id === id) setIssued(null);
      notify({ title: t("token.title"), message: t("token.revokedSuccess"), tone: "success" });
      await loadTokens();
    } catch (err) {
      notify({ title: t("token.title"), message: errorText(err, t("token.revokeFailed")), tone: "danger" });
    } finally {
      setRevoking(null);
    }
  };

  return (
    <section data-guide="cab-token" className="panel p-5">
      <div className="panel-title">{t("token.heading")}</div>
      <p className="mt-1 mb-4 text-sm leading-relaxed text-fg-3">{t("token.why")}</p>
      <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 md:grid-cols-4">
        <Field label={t("token.name")} placeholder="discord-bot" value={label} onChange={(e) => setLabel(e.target.value)} />
        <Select label={t("cabinet.role")} value={role} onChange={(e) => setRole(e.target.value as ClanRole)}>
          {ROLES.map((r) => (
            <option key={r.value} value={r.value}>{t(r.label)}</option>
          ))}
        </Select>
        <Field label={t("invites.ttl")} type="number" min={0} value={hours} onChange={(e) => setHours(Math.max(0, parseInt(e.target.value, 10) || 0))} />
        <button className="btn btn-primary h-10" disabled={busy || !label.trim()} onClick={() => void issue()}>{busy ? t("common.sending") : t("token.issue")}</button>
      </div>

      {issued && (
        <div className="mt-4 space-y-2 rounded-xl p-3.5 text-sm" style={{ background: "rgb(var(--warning-rgb) / 0.08)", boxShadow: "inset 0 0 0 1px rgb(var(--warning-rgb) / 0.35)" }}>
          <p className="text-warn">{t("token.once")}</p>
          <div className="flex items-center gap-2">
            <code className="flex-1 font-mono break-all text-fg">{issued.raw_token}</code>
            <button className="btn btn-icon h-9 min-h-0 w-9" title={t("common.copy")} aria-label={t("common.copy")} onClick={() => void copyText(issued.raw_token).then((ok) => ok && notify({ title: t("token.title"), message: t("token.copied"), tone: "success" }))}><Icon name="copy" size={15} /></button>
          </div>
        </div>
      )}

      <div className="mt-5 border-t border-white/10 pt-4">
        <h3 className="text-sm font-semibold text-fg">{t("token.list")}</h3>
        {listError ? (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-fg-3">
            <span>{t("token.loadFailed")}</span>
            <button type="button" className="btn h-8 min-h-0" onClick={() => void loadTokens()}>{t("progress.retry")}</button>
          </div>
        ) : tokens === null ? (
          <p className="mt-2 text-sm text-fg-3">{t("common.loading")}</p>
        ) : tokens.length === 0 ? (
          <p className="mt-2 text-sm text-fg-3">{t("token.empty")}</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {tokens.map((token) => {
              const expired = token.expires_at !== null && Date.parse(token.expires_at) <= Date.now();
              const status = token.revoked_at ? t("token.revoked") : expired ? t("token.expired") : t("token.active");
              return (
                <li key={token.id} className="member-row flex flex-wrap items-center gap-2 py-2 text-sm">
                  <div className="min-w-0 flex-1">
                    <div className="break-words font-semibold text-fg">{token.label}</div>
                    <div className="text-xs text-fg-3">{status} · {t(`role.${token.role}` as MessageKey)} · {token.expires_at ? formatDateTime(token.expires_at) : t("invites.forever")}</div>
                  </div>
                  {!token.revoked_at && !expired && (
                    <button type="button" className={`btn h-8 min-h-0 ${armed === token.id ? "btn-danger" : ""}`}
                      disabled={revoking !== null} onClick={() => confirm(token.id, () => void revoke(token.id))}>
                      {armed === token.id ? t("common.confirmQ") : t("token.revoke")}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
};
