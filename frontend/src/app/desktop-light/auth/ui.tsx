"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { authApi, type DiscordSetup, type SetupChoice } from "@/features/cabinet/api/authApi";
import { ApiError, Icon } from "@/shared";
import type { UserSession } from "@/entities/session";
import "./style.css";

const locales = ["cs", "de", "en", "es", "fr", "pl", "pt", "ru", "uk", "zh"] as const;
type Locale = (typeof locales)[number];
const expiry: Record<Locale, string> = {
  cs: "Odkaz platí dvě minuty.", de: "Der Link ist zwei Minuten gültig.", en: "This link expires in two minutes.",
  es: "El enlace caduca en dos minutos.", fr: "Ce lien expire dans deux minutes.", pl: "Link wygaśnie za dwie minuty.",
  pt: "Este link expira em dois minutos.", ru: "Ссылка действует две минуты.", uk: "Посилання діє дві хвилини.", zh: "此链接将在两分钟后过期。",
};
const labels: Record<Locale, Record<string, string>> = {
  cs: { title: "Chronum Light", intro: "Připojte Chronum Light ke svému klanu.", detail: "Skenování probíhá lokálně. Do API se odešlou jen zpracovaná data skladů.", discord: "Přihlásit přes Discord", checking: "Ověřuji přihlášení…", pick: "Vyberte klan", owned: "Vaše servery", joins: "Klany, ke kterým se můžete připojit", members: "Vaše klany", ready: "Připraveno k návratu do Chronum Light.", open: "Pokračovat v Chronum Light", switch: "Přihlásit se nebo změnit klan", noPermission: "Tento účet nemá právo synchronizovat sklady. Požádejte velitele klanu o přístup.", expired: "Přihlášení vypršelo. Spusťte připojení z Chronum Light znovu.", failed: "Připojení se nepodařilo. Zkuste to znovu.", name: "Klan", loading: "Načítám servery…" },
  de: { title: "Chronum Light", intro: "Verbinden Sie Chronum Light mit Ihrem Clan.", detail: "Der Scan läuft lokal. An die API werden nur aufbereitete Lagerdaten gesendet.", discord: "Mit Discord anmelden", checking: "Anmeldung wird geprüft…", pick: "Clan auswählen", owned: "Deine Server", joins: "Clans, denen du beitreten kannst", members: "Deine Clans", ready: "Bereit, zu Chronum Light zurückzukehren.", open: "Mit Chronum Light fortfahren", switch: "Anmelden oder Clan wechseln", noPermission: "Dieses Konto darf Lager nicht synchronisieren. Bitte den Clan-Kommandanten um Zugriff.", expired: "Die Anmeldung ist abgelaufen. Starte die Verbindung in Chronum Light erneut.", failed: "Verbindung fehlgeschlagen. Bitte erneut versuchen.", name: "Clan", loading: "Server werden geladen…" },
  en: { title: "Chronum Light", intro: "Connect Chronum Light to your clan.", detail: "Scanning runs on this PC. Only processed stockpile data is sent to the API.", discord: "Continue with Discord", checking: "Checking sign-in…", pick: "Choose a clan", owned: "Your servers", joins: "Clans you can join", members: "Your clans", ready: "Ready to return to Chronum Light.", open: "Continue to Chronum Light", switch: "Sign in or switch clan", noPermission: "This account cannot sync stockpiles. Ask your clan commander for access.", expired: "Sign-in expired. Start the connection again from Chronum Light.", failed: "Could not connect. Please try again.", name: "Clan", loading: "Loading servers…" },
  es: { title: "Chronum Light", intro: "Conecta Chronum Light con tu clan.", detail: "El análisis se ejecuta en este equipo. La API solo recibe datos procesados de los almacenes.", discord: "Continuar con Discord", checking: "Comprobando el inicio de sesión…", pick: "Elige un clan", owned: "Tus servidores", joins: "Clanes a los que puedes unirte", members: "Tus clanes", ready: "Listo para volver a Chronum Light.", open: "Continuar en Chronum Light", switch: "Iniciar sesión o cambiar de clan", noPermission: "Esta cuenta no puede sincronizar almacenes. Pide acceso al comandante del clan.", expired: "La sesión caducó. Inicia de nuevo la conexión desde Chronum Light.", failed: "No se pudo conectar. Inténtalo de nuevo.", name: "Clan", loading: "Cargando servidores…" },
  fr: { title: "Chronum Light", intro: "Connectez Chronum Light à votre clan.", detail: "L’analyse s’effectue sur ce PC. Seules les données traitées des dépôts sont envoyées à l’API.", discord: "Continuer avec Discord", checking: "Vérification de la connexion…", pick: "Choisir un clan", owned: "Vos serveurs", joins: "Clans que vous pouvez rejoindre", members: "Vos clans", ready: "Prêt à retourner dans Chronum Light.", open: "Continuer dans Chronum Light", switch: "Se connecter ou changer de clan", noPermission: "Ce compte ne peut pas synchroniser les dépôts. Demandez l’accès au commandant du clan.", expired: "La connexion a expiré. Relancez-la depuis Chronum Light.", failed: "Connexion impossible. Réessayez.", name: "Clan", loading: "Chargement des serveurs…" },
  pl: { title: "Chronum Light", intro: "Połącz Chronum Light ze swoim klanem.", detail: "Skanowanie odbywa się lokalnie. API otrzymuje tylko przetworzone dane magazynów.", discord: "Kontynuuj przez Discord", checking: "Sprawdzanie logowania…", pick: "Wybierz klan", owned: "Twoje serwery", joins: "Klany, do których możesz dołączyć", members: "Twoje klany", ready: "Możesz wrócić do Chronum Light.", open: "Kontynuuj w Chronum Light", switch: "Zaloguj się lub zmień klan", noPermission: "To konto nie może synchronizować magazynów. Poproś dowódcę klanu o dostęp.", expired: "Logowanie wygasło. Rozpocznij połączenie ponownie w Chronum Light.", failed: "Nie udało się połączyć. Spróbuj ponownie.", name: "Klan", loading: "Wczytywanie serwerów…" },
  pt: { title: "Chronum Light", intro: "Conecte o Chronum Light ao seu clã.", detail: "A análise ocorre neste computador. A API recebe apenas dados processados dos armazéns.", discord: "Continuar com Discord", checking: "Verificando o acesso…", pick: "Escolha um clã", owned: "Seus servidores", joins: "Clãs aos quais você pode entrar", members: "Seus clãs", ready: "Pronto para voltar ao Chronum Light.", open: "Continuar no Chronum Light", switch: "Entrar ou trocar de clã", noPermission: "Esta conta não pode sincronizar armazéns. Peça acesso ao comandante do clã.", expired: "O acesso expirou. Inicie a conexão novamente no Chronum Light.", failed: "Não foi possível conectar. Tente novamente.", name: "Clã", loading: "Carregando servidores…" },
  ru: { title: "Chronum Light", intro: "Подключите Chronum Light к своему клану.", detail: "Сканирование проходит на этом компьютере. API получает только обработанные данные складов.", discord: "Войти через Discord", checking: "Проверяю вход…", pick: "Выберите клан", owned: "Ваши серверы", joins: "Кланы, в которые можно вступить", members: "Ваши кланы", ready: "Можно возвращаться в Chronum Light.", open: "Продолжить в Chronum Light", switch: "Войти или сменить клан", noPermission: "У аккаунта нет права синхронизировать склады. Попросите командира клана выдать доступ.", expired: "Вход истёк. Запустите подключение ещё раз из Chronum Light.", failed: "Не удалось подключиться. Попробуйте ещё раз.", name: "Клан", loading: "Загружаю серверы…" },
  uk: { title: "Chronum Light", intro: "Підключіть Chronum Light до свого клану.", detail: "Сканування відбувається на цьому комп’ютері. API отримує лише оброблені дані складів.", discord: "Увійти через Discord", checking: "Перевіряю вхід…", pick: "Виберіть клан", owned: "Ваші сервери", joins: "Клани, до яких можна долучитися", members: "Ваші клани", ready: "Можна повертатися до Chronum Light.", open: "Продовжити в Chronum Light", switch: "Увійти або змінити клан", noPermission: "Обліковий запис не може синхронізувати склади. Попросіть командира клану надати доступ.", expired: "Вхід завершився. Запустіть підключення ще раз у Chronum Light.", failed: "Не вдалося підключитися. Спробуйте ще раз.", name: "Клан", loading: "Завантажую сервери…" },
  zh: { title: "Chronum Light", intro: "将 Chronum Light 连接到你的战团。", detail: "扫描在本机进行。API 只会收到处理后的仓库数据。", discord: "使用 Discord 继续", checking: "正在检查登录…", pick: "选择战团", owned: "你的服务器", joins: "可加入的战团", members: "你的战团", ready: "可以返回 Chronum Light。", open: "返回 Chronum Light", switch: "登录或切换战团", noPermission: "此账号无权同步仓库。请联系战团指挥官授权。", expired: "登录已过期。请从 Chronum Light 重新开始连接。", failed: "连接失败，请重试。", name: "战团", loading: "正在加载服务器…" },
};
const factionCopy: Record<Locale, { choose: string; wardens: string; colonials: string }> = {
  cs: { choose: "Vyberte frakci tohoto klanu", wardens: "Wardens", colonials: "Colonials" },
  de: { choose: "Wähle die Fraktion dieses Clans", wardens: "Wardens", colonials: "Colonials" },
  en: { choose: "Choose this clan's faction", wardens: "Wardens", colonials: "Colonials" },
  es: { choose: "Elige la facción del clan", wardens: "Wardens", colonials: "Colonials" },
  fr: { choose: "Choisissez la faction du clan", wardens: "Wardens", colonials: "Colonials" },
  pl: { choose: "Wybierz frakcję klanu", wardens: "Wardens", colonials: "Colonials" },
  pt: { choose: "Escolha a facção do clã", wardens: "Wardens", colonials: "Colonials" },
  ru: { choose: "Выберите фракцию клана в текущей войне", wardens: "Вардены", colonials: "Колонисты" },
  uk: { choose: "Виберіть фракцію клану в поточній війні", wardens: "Вардени", colonials: "Колоністи" },
  zh: { choose: "选择战团本场战争的阵营", wardens: "Wardens", colonials: "Colonials" },
};

function browserLocale(): Locale {
  const code = navigator.language.toLowerCase().split(/[-_]/)[0];
  if (code === "be") return "ru";
  if (code === "sk") return "cs";
  return (locales as readonly string[]).includes(code) ? code as Locale : "en";
}

const validState = (value: string | null): value is string => Boolean(value && /^[A-Za-z0-9_-]{32,128}$/.test(value));
const validChallenge = (value: string | null): value is string => Boolean(value && /^[A-Za-z0-9_-]{43}$/.test(value));

export function DesktopLightAuth() {
  const params = useSearchParams();
  const stateParam = params.get("state");
  const challengeParam = params.get("challenge");
  const setupParam = params.get("setup") === "guild";
  const [locale, setLocale] = React.useState<Locale>("en");
  const [phase, setPhase] = React.useState<"loading" | "login" | "setup" | "ready" | "error">("loading");
  const [session, setSession] = React.useState<UserSession | null>(null);
  const [setup, setSetup] = React.useState<DiscordSetup | null>(null);
  const [error, setError] = React.useState("");
  const [handoffUrl, setHandoffUrl] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const started = React.useRef(false);
  const t = labels[locale];

  const prepareHandoff = React.useCallback(async (current: UserSession) => {
    if (!validState(stateParam) || !validChallenge(challengeParam)) {
      setPhase("error"); setError(t.failed); return;
    }
    if (current.subjectType !== "user" || current.developer || !current.scopes.some((scope) => scope === "*" || scope === "stockpiles:*" || scope === "stockpiles:items")) {
      setPhase("error"); setError(t.noPermission); return;
    }
    setSession(current);
    try {
      const issued = await authApi.createDesktopLightHandoff(challengeParam);
      const callback = new URL("chronum-light://auth/callback");
      callback.searchParams.set("state", stateParam);
      callback.searchParams.set("code", issued.code);
      setHandoffUrl(callback.toString());
      setPhase("ready");
    } catch (cause) {
      setPhase("error");
      setError(cause instanceof ApiError && cause.status === 403 ? t.noPermission : t.failed);
    }
  }, [challengeParam, stateParam, t]);

  React.useEffect(() => {
    const preferred = window.localStorage.getItem("chronum.locale") as Locale | null;
    const selected = preferred && (locales as readonly string[]).includes(preferred) ? preferred : browserLocale();
    setLocale(selected);
  }, []);

  React.useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!validState(stateParam) || !validChallenge(challengeParam)) {
      setPhase("error"); setError(labels[browserLocale()].failed); return;
    }
    if (setupParam) {
      authApi.getSetup().then((result) => { setSetup(result); setPhase("setup"); }).catch((cause: unknown) => {
        setPhase("login");
        if (cause instanceof ApiError && cause.code === "setup_expired") setError(labels[browserLocale()].expired);
      });
      return;
    }
    authApi.getMe().then(prepareHandoff).catch(() => setPhase("login"));
  }, [challengeParam, prepareHandoff, setupParam, stateParam]);

  const loginUrl = React.useMemo(() => {
    if (typeof window === "undefined") return "#";
    return authApi.discordLoginUrl({ returnTo: `${window.location.pathname}${window.location.search}` });
  }, [stateParam, challengeParam]);

  const continueWithChoice = async (choice: SetupChoice) => {
    setBusy(true); setError("");
    try { await authApi.completeSetup(choice); const current = await authApi.getMe(); await prepareHandoff(current); }
    catch (cause) {
      setPhase("error");
      setError(cause instanceof ApiError && cause.status === 403 ? t.noPermission : t.failed);
    } finally { setBusy(false); }
  };

  const group = (title: string, rows: { id: string; name: string; icon: string | null; choice: SetupChoice; requiresFaction?: boolean }[]) => rows.length ? (
    <section className="light-auth-group" key={title}><h2>{title}</h2><div className="light-auth-list">{rows.map((row) => (
      row.requiresFaction ? <div className="light-auth-server" key={row.id}>
        {row.icon ? <img src={row.icon} alt="" /> : <span className="light-auth-initial">{row.name.slice(0, 1).toUpperCase()}</span>}
        <span className="min-w-0 flex-1"><span>{row.name}</span><small className="block text-fg-3">{factionCopy[locale].choose}</small>
          <span className="mt-2 flex flex-wrap gap-2">
            {"guildId" in row.choice ? <>
              <button className="btn h-8 min-h-0 px-3 text-xs" disabled={busy} onClick={() => void continueWithChoice({ guildId: row.choice.guildId, faction: "wardens" })}>{factionCopy[locale].wardens}</button>
              <button className="btn h-8 min-h-0 px-3 text-xs" disabled={busy} onClick={() => void continueWithChoice({ guildId: row.choice.guildId, faction: "colonials" })}>{factionCopy[locale].colonials}</button>
            </> : null}
          </span>
        </span>
      </div> : <button className="light-auth-server" key={row.id} disabled={busy} onClick={() => void continueWithChoice(row.choice)}>
        {row.icon ? <img src={row.icon} alt="" /> : <span className="light-auth-initial">{row.name.slice(0, 1).toUpperCase()}</span>}
        <span>{row.name}</span><Icon name="chevronRight" size={16} />
      </button>
    ))}</div></section>
  ) : null;

  return <main className="light-auth-shell" data-theme="dark">
    <div className="light-auth-signal" aria-hidden="true">{Array.from({ length: 10 }, (_, i) => <span key={i}>0110 &gt;&gt; {"{}"} # [ ] 101 &lt;&lt;&lt; .::</span>)}</div>
    <header className="light-auth-header"><a href="/" aria-label="Chronum home"><img src="/chronomancer-icon.png" alt="" /><span>CHRONUM</span><i>LIGHT</i></a>
      <label className="light-auth-locale"><span className="sr-only">Language</span><select value={locale} onChange={(event) => { const next = event.target.value as Locale; setLocale(next); window.localStorage.setItem("chronum.locale", next); }}>
        {locales.map((code) => <option key={code} value={code}>{({ cs: "Čeština", de: "Deutsch", en: "English", es: "Español", fr: "Français", pl: "Polski", pt: "Português", ru: "Русский", uk: "Українська", zh: "简体中文" })[code]}</option>)}
      </select></label>
    </header>
    <section className="light-auth-card">
      <p className="light-auth-kicker">FOXHOLE LOGI · WINDOWS</p>
      <h1>{t.title}</h1><p className="light-auth-intro">{t.intro}</p><p className="light-auth-detail">{t.detail}</p>
      {phase === "loading" && <p className="light-auth-status" role="status">{t.checking}</p>}
      {phase === "login" && <a className="light-auth-primary" href={loginUrl}>{t.discord}</a>}
      {phase === "setup" && setup && <div className="light-auth-setup"><h2>{t.pick}</h2>
        {group(t.joins, setup.joins.map((row) => ({ id: row.clanId, name: row.name, icon: row.iconUrl, choice: { joinClanId: row.clanId } })))}
        {group(t.owned, setup.guilds.map((row) => ({ id: row.id, name: row.name, icon: row.iconUrl, choice: { guildId: row.id }, requiresFaction: !row.clanId })))}
        {group(t.members, setup.memberships.map((row) => ({ id: row.clanId, name: row.clanName, icon: null, choice: { clanId: row.clanId } })))}
        {busy && <p className="light-auth-status" role="status">{t.checking}</p>}
      </div>}
      {phase === "ready" && <><p className="light-auth-status">{session?.displayName} · {t.name}: {setup?.memberships.find((m) => m.clanId === session?.clanId)?.clanName ?? session?.clanId}</p><a className="light-auth-primary" href={handoffUrl}>{t.open}</a></>}
      {phase === "error" && <><p className="light-auth-error" role="alert">{error || t.failed}</p><a className="light-auth-secondary" href={loginUrl}>{t.switch}</a></>}
      {phase === "login" && error && <p className="light-auth-error" role="alert">{error}</p>}
      <p className="light-auth-expiry">{expiry[locale]}</p>
    </section>
    <footer className="light-auth-footer">© 2026 Reppot · Chronum</footer>
  </main>;
}
