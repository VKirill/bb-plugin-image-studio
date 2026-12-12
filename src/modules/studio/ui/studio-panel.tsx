import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { t } from "../../../../i18n";
import type { Locale } from "../../../../i18n";
import type { ThinkingLevel } from "../index";
import { ChatLayersMode, type StudioInitialImage } from "./chat-layers-mode";
import { SpritesMode, type GalleryItem } from "./sprites-mode";
import { SpriteStackMode } from "./sprite-stack-mode";
import { PbrMode } from "./pbr-mode";

export type { StudioInitialImage, GalleryItem };

export type StudioPanelProps = {
  projectId: string | null;
  projectPath?: string | null;
  locale: Locale;
  defaultThinkingLevel?: ThinkingLevel;
  defaultGateway?: "openlux" | "kie" | "fal";
  initialImage?: StudioInitialImage | null;
  onClearInitialImage?: () => void;
  onError: (cause: unknown) => void;
  onChanged: () => void;
  galleryItems?: GalleryItem[];
  galleryThumbs?: Record<string, string>;
};

type StudioTab = "chat-layers" | "sprites-2d" | "sprite-stack" | "pbr-decals";

const MODE_TABS: Array<{ id: StudioTab; icon: string; label: "studioModeChat" | "studioModeSprites" | "studioModeStack" | "studioModePbr" }> = [
  { id: "chat-layers", icon: "MessageSquare", label: "studioModeChat" },
  { id: "sprites-2d", icon: "GridView", label: "studioModeSprites" },
  { id: "sprite-stack", icon: "Layers", label: "studioModeStack" },
  { id: "pbr-decals", icon: "Palette", label: "studioModePbr" },
];

export function StudioPanel({
  projectId,
  projectPath = null,
  locale,
  defaultThinkingLevel = "medium",
  defaultGateway = "openlux",
  initialImage = null,
  onClearInitialImage,
  onError,
  onChanged,
  galleryItems = [],
  galleryThumbs = {},
}: StudioPanelProps) {
  const [mode, setMode] = useState<StudioTab>("chat-layers");

  const switchMode = (next: StudioTab) => {
    setMode(next);
    if (next === "chat-layers") return;
    onClearInitialImage?.();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-2 md:px-4" role="tablist" aria-label={t("tabStudio", {}, locale)}>
        {MODE_TABS.map((item) => (
          <Button
            key={item.id}
            type="button"
            size="sm"
            role="tab"
            aria-selected={mode === item.id}
            variant={mode === item.id ? "default" : "ghost"}
            onClick={() => switchMode(item.id)}
          >
            <Icon name={item.icon} className="size-3.5" />
            {t(item.label, {}, locale)}
          </Button>
        ))}
      </div>

      <div className={mode === "chat-layers" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <ChatLayersMode
          projectId={projectId}
          projectPath={projectPath}
          locale={locale}
          defaultThinkingLevel={defaultThinkingLevel}
          defaultGateway={defaultGateway}
          initialImage={initialImage}
          onClearInitialImage={onClearInitialImage}
          onError={onError}
          onChanged={onChanged}
        />
      </div>
      <div className={mode === "sprites-2d" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <SpritesMode
          projectId={projectId}
          projectPath={projectPath}
          locale={locale}
          defaultGateway={defaultGateway}
          galleryItems={galleryItems}
          galleryThumbs={galleryThumbs}
          onError={onError}
          onChanged={onChanged}
        />
      </div>
      <div className={mode === "sprite-stack" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <SpriteStackMode
          projectId={projectId}
          projectPath={projectPath}
          locale={locale}
          defaultGateway={defaultGateway}
          onError={onError}
          onChanged={onChanged}
        />
      </div>
      <div className={mode === "pbr-decals" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <PbrMode
          projectId={projectId}
          projectPath={projectPath}
          locale={locale}
          defaultGateway={defaultGateway}
          onError={onError}
          onChanged={onChanged}
        />
      </div>
    </div>
  );
}
