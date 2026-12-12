import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("src/web.ts is browser-safe: no image-io and no node: imports; faviconSet lives in src/web-favicon.ts", () => {
  const web = read("src/web.ts");
  assert.doesNotMatch(web, /image-io/);
  assert.doesNotMatch(web, /from "node:/);
  const favicon = read("src/web-favicon.ts");
  assert.match(favicon, /export async function faviconSet/);
  assert.match(favicon, /export type FaviconFile/);
  // the browser bundle must not reach the raster/ICO code through web.ts either
  assert.doesNotMatch(web, /from "\.\/raster/);
});

test("the sidebar has the 5 unified v2 tabs with no standalone GUI tab", () => {
  const app = read("app.tsx");
  const nav = /const navItems[^=]*= \[([\s\S]*?)\];/.exec(app);
  assert.ok(nav, "navItems not found");
  const ids = [...nav![1]!.matchAll(/id: "([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(ids, ["studio", "gallery", "assets", "people", "settings"]);
  assert.equal(ids.includes("gui"), false);
  // the Tab union has only the 5 unified tabs and no standalone "gui" branch
  const union = /type Tab = ([^;]+);/.exec(app);
  assert.ok(union);
  const unionMembers = union![1]!.split("|").map((part) => part.trim());
  assert.deepEqual(unionMembers, ['"studio"', '"gallery"', '"assets"', '"people"', '"settings"']);
  assert.doesNotMatch(app, /tab === "gui"/);
});

test("the Assets Games domain mounts GuiPanel and Roblox games keep their nested GUI category view", () => {
  const app = read("app.tsx");
  assert.match(app, /assetDomain === "games" \?/);
  assert.match(app, /<GuiPanel[\s\S]{0,400}section=\{gameSubTab\}/);
  const panel = read("gui-panel.tsx");
  // a game's "gui" category tab still exists and still mounts the linked GUI project's panel
  assert.match(panel, /gui: "robloxCatGui"/);
  assert.match(panel, /category === "gui"/);
  assert.match(panel, /section=\{category as "gui" \| "characters"\}/);
});

test("server.ts exposes game/web asset tools and CLI commands", () => {
  const server = read("server.ts");
  assert.match(server, /name: "image_studio_(assets|gui)"/);
  assert.match(server, /gui_generate/);
});
