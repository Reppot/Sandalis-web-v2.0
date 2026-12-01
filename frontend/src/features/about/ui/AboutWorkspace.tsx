"use client";

import * as React from "react";
import { Icon, PageHeader, UiGlyph, useI18n, type MessageKey, type UiIcon } from "@/shared";
import { DonateBlock } from "@/features/feedback/ui/DonateBlock";

const REPOSITORY = "https://github.com/Reppot/Sandalis-web-v2.0";

const SOURCE_LINKS: { title: MessageKey; detail: string; href: string; icon: UiIcon }[] = [
  { title: "about.siteSource", detail: "Reppot / Sandalis-web-v2.0 · frontend", href: `${REPOSITORY}/tree/main/frontend`, icon: "codes" },
  { title: "about.desktopSource", detail: "Reppot / Sandalis-web-v2.0 · desktop", href: `${REPOSITORY}/tree/main/desktop`, icon: "terminal" },
];

/** Публичная стартовая страница: что это за проект, где его исходники и как предложить улучшение. */
export const AboutWorkspace: React.FC<{ onOpenFeedback: () => void }> = ({ onOpenFeedback }) => {
  const { t } = useI18n();

  return (
    <div className="tab-fade about-workspace">
      <PageHeader icon="terminal" eyebrow={t("about.eyebrow")} title={t("about.title")} lead={t("about.lead")} />

      <section className="panel about-source p-5 md:p-6" aria-labelledby="about-source-title">
        <div className="about-section-copy">
          <h2 id="about-source-title" className="section-title">{t("about.sourceTitle")}</h2>
          <p className="mt-2 max-w-3xl text-fg-2">{t("about.sourceText")}</p>
        </div>

        <div className="about-source-links">
          {SOURCE_LINKS.map((link) => (
            <a key={link.title} className="about-source-link" href={link.href} target="_blank" rel="noopener noreferrer">
              <span className="about-source-icon" aria-hidden><UiGlyph icon={link.icon} size={19} /></span>
              <span className="about-source-label">
                <strong>{t(link.title)}</strong>
                <small>{link.detail}</small>
              </span>
              <Icon name="external" size={17} className="about-source-external" />
            </a>
          ))}
        </div>

        <div className="about-source-foot">
          <p>{t("about.licenseText")}</p>
          <a href={`${REPOSITORY}/blob/main/LICENSE`} target="_blank" rel="noopener noreferrer">
            {t("about.readLicense")} <Icon name="external" size={14} />
          </a>
        </div>

        <div className="about-feedback-row">
          <p>{t("about.feedbackText")}</p>
          <button type="button" className="btn btn-primary" onClick={onOpenFeedback}>
            <Icon name="message" size={16} />
            {t("about.feedbackAction")}
          </button>
        </div>
      </section>

      <DonateBlock />
    </div>
  );
};
