"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Icon, assetUrl, useI18n, type MessageKey } from "@/shared";

type Method = "sbp" | "boosty" | "crypto";

interface MethodInfo {
  key: Method;
  icon: string;
  title: MessageKey;
  text: MessageKey;
  action: MessageKey;
  href: string;
  qr?: { src: string; alt: MessageKey };
}

const METHODS: MethodInfo[] = [
  {
    key: "sbp",
    icon: "СБП",
    title: "donate.sbp.title",
    text: "donate.sbp.text",
    action: "donate.sbp.action",
    href: "https://c2c.cbrpay.ru/BS1I001ARG1Q2ULH8TKABE5JPOALVQC9",
    qr: { src: "/api/v1/assets/brand/donate/sbp-qr.png", alt: "donate.sbp.qrAlt" },
  },
  {
    key: "boosty",
    icon: "Visa",
    title: "donate.boosty.title",
    text: "donate.boosty.text",
    action: "donate.boosty.action",
    href: "https://boosty.to/reppot/donate",
    qr: { src: "/api/v1/assets/brand/donate/boosty-qr.png", alt: "donate.boosty.qrAlt" },
  },
  {
    key: "crypto",
    icon: "₿",
    title: "donate.crypto.title",
    text: "donate.crypto.text",
    action: "donate.crypto.action",
    href: "https://i.bybit.com/ablx7Cw",
    qr: { src: "/api/v1/assets/brand/donate/bybit-qr.png", alt: "donate.crypto.qrAlt" },
  },
];

/**
 * Поддержка находится на странице «О сайте»: три QR-кода видны одновременно,
 * а ссылки открываются отдельно и подходят для нажатия на мобильном устройстве.
 */
export const DonateBlock: React.FC = () => {
  const { t } = useI18n();
  const [zoomed, setZoomed] = React.useState<MethodInfo["qr"] | null>(null);

  return (
    <section data-guide="donate" className="panel donate p-5 md:p-6" aria-labelledby="donate-title">
      <div className="donate-head">
        <span className="donate-cup" aria-hidden><Icon name="heart" size={22} /></span>
        <div className="min-w-0">
          <h2 id="donate-title" className="section-title">{t("donate.title")}</h2>
          <p className="mt-1 max-w-2xl text-[0.92rem] text-fg-2">{t("donate.hint")}</p>
        </div>
      </div>

      <div className="donate-developer">
        {/* eslint-disable-next-line @next/next/no-img-element -- пользовательское фото из public */}
        <img src="/about/reppot.jpg" alt={t("about.portraitAlt")} width={76} height={76} loading="lazy" />
        <p>{t("about.donateIntro")}</p>
      </div>

      <div className="donate-methods">
        {METHODS.map((method) => (
          <article className="donate-method" key={method.key}>
            <div className="donate-method-heading">
              <span className="donate-tab-mark" aria-hidden>{method.icon}</span>
              <h3 className="donate-panel-title">{t(method.title)}</h3>
            </div>
            <p className="donate-text">{t(method.text)}</p>
            {method.qr ? (
              <figure className="donate-qr">
                <button type="button" className="donate-qr-open" title={t("donate.zoom")} aria-label={`${t(method.qr.alt)}: ${t("donate.zoom")}`} onClick={() => setZoomed(method.qr ?? null)}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- статичная картинка из /api/v1/assets */}
                  <img src={assetUrl(method.qr.src) ?? ""} alt={t(method.qr.alt)} width={200} height={200} loading="lazy" />
                </button>
                <figcaption>{t("donate.scan")} · {t("donate.zoom")}</figcaption>
              </figure>
            ) : null}
            <a className="donate-action" href={method.href} target="_blank" rel="noopener noreferrer">
              {t(method.action)}
              <Icon name="external" size={16} />
            </a>
          </article>
        ))}
      </div>
      {zoomed ? <QrLightbox qr={zoomed} onClose={() => setZoomed(null)} /> : null}
    </section>
  );
};

/** QR на весь экран: клик по фону, крестик или Esc закрывают. */
const QrLightbox: React.FC<{ qr: NonNullable<MethodInfo["qr"]>; onClose: () => void }> = ({ qr, onClose }) => {
  const { t } = useI18n();
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  return createPortal(
    <div className="qr-lightbox" role="dialog" aria-modal="true" aria-label={t(qr.alt)} onClick={onClose}>
      <button type="button" className="qr-lightbox-close" aria-label={t("common.close")} onClick={onClose} autoFocus>
        <Icon name="close" size={18} />
      </button>
      {/* eslint-disable-next-line @next/next/no-img-element -- статичная картинка из /api/v1/assets */}
      <img src={assetUrl(qr.src) ?? ""} alt={t(qr.alt)} onClick={(e) => e.stopPropagation()} />
      <p>{t("donate.scan")}</p>
    </div>,
    document.body,
  );
};
