import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const mailNavigation = await import("../../src/features/mail/model/navigation.ts").catch(() => null);

test("faction selection notifications open clan management", () => {
  assert.ok(mailNavigation, "mail navigation rules must exist");
  assert.equal(mailNavigation.destinationForMailKind("faction_select"), "management");
});

test("existing mail notifications keep their destination", () => {
  assert.ok(mailNavigation, "mail navigation rules must exist");
  assert.equal(mailNavigation.destinationForMailKind("operation_mention"), "operations");
  assert.equal(mailNavigation.destinationForMailKind("feedback_reply"), "feedback");
  assert.equal(mailNavigation.destinationForMailKind("task_assigned"), "orders");
  assert.equal(mailNavigation.destinationForMailKind("timer_expired"), "stockpiles");
  assert.equal(mailNavigation.destinationForMailKind("game_award"), "stats");
  assert.equal(mailNavigation.destinationForMailKind("operation_rsvp"), "operations");
  assert.equal(mailNavigation.destinationForMailKind("unknown_kind"), "operations");
});

test("faction reminder copy exists in every supported site language", () => {
  for (const locale of ["cs", "de", "en", "es", "fr", "pl", "pt", "ru", "uk", "zh"]) {
    const source = readFileSync(new URL(`../../src/shared/i18n/messages/${locale}.ts`, import.meta.url), "utf8");
    assert.match(source, /"mail\.factionSelect"\s*:/, `${locale} faction reminder copy is missing`);
    assert.match(source, /"mail\.openManagement"\s*:/, `${locale} management action copy is missing`);
  }
});

test("faction reminder is rendered and its action is wired to clan management", () => {
  const component = readFileSync(new URL("../../src/features/mail/ui/MailWorkspace.tsx", import.meta.url), "utf8");
  const app = readFileSync(new URL("../../src/app/page.tsx", import.meta.url), "utf8");
  assert.match(component, /m\.kind === "faction_select"/);
  assert.match(component, /onOpenManagement/);
  assert.match(app, /onOpenManagement=\{\(\) => openClan\("management"\)\}/);
});
