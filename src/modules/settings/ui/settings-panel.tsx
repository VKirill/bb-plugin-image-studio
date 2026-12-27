import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../../../../server";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Icon, preloadExtendedIcons } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { modelLabel } from "../../../../generate-picker";
import { t } from "../../../../i18n";
import type { I18nKey, Locale } from "../../../../i18n";
import {
  MODEL_IDS,
  MODEL_SETTING,
  modelAllowedGateways,
  type GatewayId,
  type ModelId,
} from "../../../models";
import { MAX_CONCURRENCY } from "../../../queue";
import { rpcApi } from "../../../rpc-api";
import type { StudioSettings, ThinkingLevel } from "../../../settings";

export type SettingsPanelProps = {
  settings: StudioSettings;
  secrets: { openluxConfigured: boolean; falConfigured: boolean; kieConfigured: boolean };
  catalog: { available: boolean; names: string[] };
  locale: Locale;
  blenderDraft: string;
  onBlenderDraftChange: (value: string) => void;
  onSaveSettings: (patch: Partial<StudioSettings>) => void;
  onSaveProviderKey: (provider: "openlux" | "kie" | "fal") => (value: string) => Promise<void>;
  onError: (cause: unknown) => void;
};

type GatewayProbe = {
  configured: boolean;
  ok: boolean;
  status?: number;
  latencyMs: number;
  detail: string;
};

type ProviderId = "openlux" | "kie" | "fal";

const PROVIDERS: ReadonlyArray<{
  id: ProviderId;
  labelKey: I18nKey;
  badgeKey: I18nKey;
  catalogKey: "openluxKeyCatalog" | "kieKeyCatalog" | "falKeyCatalog";
  secretKey: "openluxConfigured" | "kieConfigured" | "falConfigured";
}> = [
  { id: "openlux", labelKey: "openluxKey", badgeKey: "settingsOpenluxBadge", catalogKey: "openluxKeyCatalog", secretKey: "openluxConfigured" },
  { id: "kie", labelKey: "kieKey", badgeKey: "settingsKieBadge", catalogKey: "kieKeyCatalog", secretKey: "kieConfigured" },
  { id: "fal", labelKey: "falKey", badgeKey: "settingsFalBadge", catalogKey: "falKeyCatalog", secretKey: "falConfigured" },
];

const MODEL_CAPS: Record<ModelId, string> = {
  "nano-banana-3": "Generate · Edit · Multi-ref",
  "nano-banana-2": "Generate · Edit · Multi-ref",
  "nano-banana-2.1": "Generate · Edit · Multi-ref",
  "nano-banana-pro": "Generate · Edit · Multi-ref · Pro detail",
  "muse-image-2": "Generate · Edit · up to 10 refs",
  "muse-image": "Generate · Edit",
  "gpt-image-2.5-flare": "Generate · Edit · HD",
  "gpt-image-2.5-sunburst": "Generate · Edit · HD",
  "flux-2-pro": "Generate · Edit · Pro detail",
  "seedream-5": "Generate · Edit · 4K",
  "grok-imagine": "Generate · Edit",
  "qwen-image-2.1": "18+ · Generate · Edit · up to 10 refs",
  "wan-2.7": "18+ · Generate · Edit",
};

function gatewayName(gateway: GatewayId, locale: Locale): string {
  if (gateway === "openlux") return t("gatewayOpenlux", {}, locale);
  if (gateway === "kie") return t("gatewayKie", {}, locale);
  return t("gatewayFal", {}, locale);
}

function ProviderCard({
  title,
  badge,
  catalogName,
  configured,
  probe,
  catalog,
  locale,
  onLink,
  onSave,
}: {
  title: string;
  badge: string;
  catalogName: string;
  configured: boolean;
  probe: GatewayProbe | null;
  catalog: { available: boolean; names: string[] };
  locale: Locale;
  onLink: (name: string) => void;
  onSave: (value: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(!configured);
  const [saving, setSaving] = useState(false);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = draft.trim();
    if (trimmed === "" || saving) return;
    setSaving(true);
    void Promise.resolve()
      .then(() => onSave(trimmed))
      .then(() => {
        setDraft("");
        setEditing(false);
      })
      .catch(() => undefined)
      .finally(() => setSaving(false));
  };

  return (
    <Card className="flex flex-col gap-2 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-medium">{title}</div>
        <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
          {badge}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span
          className={
            "rounded-full px-2 py-0.5 text-[11px] font-medium " +
            (configured ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground")
          }
        >
          {configured ? t("keySaved", {}, locale) : t("keyMissing", {}, locale)}
        </span>
        {probe ? (
          configured ? (
            <span
              className={
                "rounded-full px-2 py-0.5 text-[11px] font-medium " +
                (probe.ok ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-destructive/10 text-destructive")
              }
              title={probe.ok ? undefined : probe.detail}
            >
              {probe.ok
                ? t("settingsGatewayOk", {}, locale) + " · " + probe.latencyMs + " ms"
                : t("settingsGatewayFail", {}, locale) + " · " + probe.detail}
            </span>
          ) : (
            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
              {t("settingsGatewayNotSet", {}, locale)}
            </span>
          )
        ) : null}
      </div>
      {catalog.available ? (
        <select
          className="h-8 rounded-md border border-input bg-background px-2 text-sm"
          value={catalogName}
          onChange={(event) => onLink(event.target.value)}
        >
          <option value="">{t("catalogManual", {}, locale)}</option>
          {catalogName !== "" && !catalog.names.includes(catalogName) ? (
            <option value={catalogName}>{catalogName}</option>
          ) : null}
          {catalog.names.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      ) : (
        <p className="text-xs text-muted-foreground">{t("catalogUnavailable", {}, locale)}</p>
      )}
      {catalogName !== "" ? (
        <p className="text-xs text-muted-foreground">{t("catalogLinked", { name: catalogName }, locale)}</p>
      ) : null}
      {editing ? (
        <form className="flex gap-2" onSubmit={submit}>
          <Input
            type="password"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t("keyPlaceholder", {}, locale)}
            autoComplete="off"
          />
          <Button type="submit" disabled={saving || draft.trim() === ""}>
            {t("saveKey", {}, locale)}
          </Button>
        </form>
      ) : (
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setEditing(true)}>
          {t("replaceKey", {}, locale)}
        </Button>
      )}
    </Card>
  );
}

export function SettingsPanel({
  settings,
  secrets,
  catalog,
  locale,
  blenderDraft,
  onBlenderDraftChange,
  onSaveSettings,
  onSaveProviderKey,
  onError,
}: SettingsPanelProps) {
  const rpc = useRpc<typeof rpcContract>();
  const api = useMemo(() => rpcApi(rpc), [rpc]);
  const [probe, setProbe] = useState<Record<GatewayId, GatewayProbe> | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    void preloadExtendedIcons();
  }, []);

  const runProbe = () => {
    if (testing) return;
    setTesting(true);
    void Promise.resolve()
      .then(() => api.test_gateways({}))
      .then((result) => setProbe(result))
      .catch((cause: unknown) => onError(cause))
      .finally(() => setTesting(false));
  };

  const uiLocales = ["auto", "en", "ru"] as const;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-2.5">
        <div>
          <h1 className="text-sm font-medium">{t("settingsTitle", {}, locale)}</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("settingsHint", {}, locale)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5" role="group" aria-label={t("language", {}, locale)}>
            {uiLocales.map((item) => {
              const isActive = settings.uiLocale === item;
              return (
                <button
                  key={item}
                  type="button"
                  aria-pressed={isActive}
                  className={
                    "rounded px-2 py-0.5 text-xs font-medium uppercase transition-colors " +
                    (isActive ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")
                  }
                  onClick={() => onSaveSettings({ uiLocale: item })}
                >
                  {item === "auto"
                    ? t("languageAuto", {}, locale)
                    : item === "en"
                      ? t("languageEn", {}, locale)
                      : t("languageRu", {}, locale)}
                </button>
              );
            })}
          </div>
          <Button type="button" size="sm" variant="outline" disabled={testing} onClick={runProbe}>
            {testing ? <Icon name="Loading" className="size-3.5 animate-spin" /> : null}
            {testing ? t("settingsTestingGateways", {}, locale) : t("settingsTestGateways", {}, locale)}
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            {PROVIDERS.map((meta) => (
              <ProviderCard
                key={meta.id}
                title={t(meta.labelKey, {}, locale)}
                badge={t(meta.badgeKey, {}, locale)}
                catalogName={settings[meta.catalogKey]}
                configured={secrets[meta.secretKey]}
                probe={probe ? probe[meta.id] : null}
                catalog={catalog}
                locale={locale}
                onLink={(name) => onSaveSettings({ [meta.catalogKey]: name } as Partial<StudioSettings>)}
                onSave={onSaveProviderKey(meta.id)}
              />
            ))}
          </div>

          <Card className="p-4">
            <h2 className="text-sm font-medium">{t("settingsRoutingHeading", {}, locale)}</h2>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[36rem] border-collapse text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted-foreground">
                    <th className="w-10 px-2 py-1.5" aria-label={t("modelsHeading", {}, locale)} />
                    <th className="px-2 py-1.5 font-medium">{t("settingsRoutingModel", {}, locale)}</th>
                    <th className="px-2 py-1.5 font-medium">{t("settingsRoutingCaps", {}, locale)}</th>
                    <th className="px-2 py-1.5 font-medium">{t("settingsRoutingPrimary", {}, locale)}</th>
                    <th className="px-2 py-1.5 font-medium">{t("settingsRoutingFallback", {}, locale)}</th>
                  </tr>
                </thead>
                <tbody>
                  {MODEL_IDS.map((id) => {
                    const allowed = modelAllowedGateways(id);
                    const primary: GatewayId | undefined = allowed[0];
                    const fallback: GatewayId | undefined = allowed[1];
                    const settingKey = MODEL_SETTING[id];
                    return (
                      <tr key={id} className="border-b border-border/60 last:border-0">
                        <td className="px-2 py-1.5">
                          <input
                            type="checkbox"
                            checked={settings[settingKey]}
                            aria-label={modelLabel(id, locale)}
                            onChange={(event) =>
                              onSaveSettings({ [settingKey]: event.target.checked } as Partial<StudioSettings>)
                            }
                          />
                        </td>
                        <td className="px-2 py-1.5 font-medium">{modelLabel(id, locale)}</td>
                        <td className="px-2 py-1.5 text-xs text-muted-foreground">{MODEL_CAPS[id]}</td>
                        <td className="px-2 py-1.5">
                          {primary ? (
                            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                              {gatewayName(primary, locale)}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-2 py-1.5">
                          {fallback ? (
                            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                              {gatewayName(fallback, locale)}
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">{t("settingsFallbackNote", {}, locale)}</p>
          </Card>

          <Card className="p-4">
            <h2 className="text-sm font-medium">{t("settingsAdvancedHeading", {}, locale)}</h2>
            <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2">
              <label className="flex min-w-0 flex-col gap-1 text-sm">
                {t("defaultGateway", {}, locale)}
                <select
                  className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                  value={settings.defaultGateway}
                  onChange={(event) => {
                    const value = event.target.value;
                    onSaveSettings({
                      defaultGateway: value === "openlux" || value === "kie" || value === "fal" ? value : "openlux",
                    });
                  }}
                >
                  <option value="openlux">{t("gatewayOpenlux", {}, locale)}</option>
                  <option value="kie">{t("gatewayKie", {}, locale)}</option>
                  <option value="fal">{t("gatewayFal", {}, locale)}</option>
                </select>
                <span className="text-[11px] text-muted-foreground">{t("gatewayRoutingHint", {}, locale)}</span>
              </label>

              <label className="flex min-w-0 flex-col gap-1 text-sm">
                {t("thinkingLevelLabel", {}, locale)}
                <select
                  className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                  value={settings.thinkingLevel}
                  onChange={(event) => onSaveSettings({ thinkingLevel: event.target.value as ThinkingLevel })}
                >
                  <option value="minimal">{t("thinkingMinimal", {}, locale)}</option>
                  <option value="medium">{t("thinkingMedium", {}, locale)}</option>
                  <option value="high">{t("thinkingHigh", {}, locale)}</option>
                </select>
                <span className="text-[11px] text-muted-foreground">{t("thinkingLevelHint", {}, locale)}</span>
              </label>

              <label className="flex min-w-0 flex-col gap-1 text-sm">
                {t("concurrencyLabel", {}, locale)}
                <select
                  className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                  value={settings.concurrency}
                  onChange={(event) => onSaveSettings({ concurrency: Number(event.target.value) })}
                >
                  {Array.from({ length: MAX_CONCURRENCY }, (_, index) => index + 1).map((count) => (
                    <option key={count} value={count}>
                      {count}
                    </option>
                  ))}
                </select>
                <span className="text-[11px] text-muted-foreground">{t("concurrencyHint", {}, locale)}</span>
              </label>

              <label className="flex min-w-0 flex-col gap-1 text-sm">
                {t("autoApproveGenerateLabel", {}, locale)}
                <select
                  className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                  value={settings.autoApproveGenerate ? "on" : "off"}
                  onChange={(event) => onSaveSettings({ autoApproveGenerate: event.target.value === "on" })}
                >
                  <option value="off">{t("autoApproveGenerateOff", {}, locale)}</option>
                  <option value="on">{t("autoApproveGenerateOn", {}, locale)}</option>
                </select>
                <span className="text-[11px] text-muted-foreground">{t("autoApproveGenerateHint", {}, locale)}</span>
              </label>

              <form
                className="flex min-w-0 flex-col gap-1 text-sm md:col-span-2"
                onSubmit={(event: FormEvent) => {
                  event.preventDefault();
                  const trimmed = blenderDraft.trim();
                  if (trimmed === "") return;
                  onSaveSettings({ blenderPath: trimmed });
                }}
              >
                <span>{t("blenderPath", {}, locale)}</span>
                <div className="flex gap-2">
                  <Input
                    value={blenderDraft}
                    onChange={(event) => onBlenderDraftChange(event.target.value)}
                    placeholder="/Applications/Blender.app/Contents/MacOS/Blender"
                  />
                  <Button type="submit" size="sm" variant="outline" disabled={blenderDraft.trim() === ""}>
                    {t("saveChanges", {}, locale)}
                  </Button>
                </div>
                <span className="text-[11px] text-muted-foreground">{t("blenderPathHint", {}, locale)}</span>
              </form>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
