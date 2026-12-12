import assert from "node:assert/strict";
import { test } from "node:test";
import { MODEL_IDS, type EnabledModels } from "../src/models.ts";
import { selectRefs } from "../src/refs.ts";
import {
  DEFAULT_SHEET_SLOTS,
  SHEET_SLOTS,
  SINGLE_FRAME,
  figureLine,
  isSensitiveSlot,
  isSheetSlot,
  missingSheetSlots,
  sheetModelFor,
  sheetPrompt,
  sheetRefCap,
  sheetRefOrder,
  sheetRouteError,
  sheetWaves,
} from "../src/sheet.ts";
import { SLOT_IDS } from "../src/slots.ts";

function enabled(on: string[]): EnabledModels {
  const entries: Array<[string, boolean]> = MODEL_IDS.map((id) => [id, on.includes(id)]);
  for (const id of on) {
    if (!MODEL_IDS.includes(id as (typeof MODEL_IDS)[number])) entries.push([id, true]);
  }
  return Object.fromEntries(entries) as EnabledModels;
}

const BIO_LEAK_PATTERN =
  /\b(male|female|man|woman|her|him|his|year-old|years old|\d+\s*kg|\d+\s*cm|slim|athletic|hourglass|curvy|build|bust|cup|bra|bodysuit|boxer-brief|décolleté)\b/i;

test("marks are never generated; every other slot is", () => {
  assert.equal(isSheetSlot("marks"), false);
  assert.equal(sheetPrompt("marks"), "");
  assert.deepEqual(SHEET_SLOTS, SLOT_IDS.filter((id) => id !== "marks"));
  for (const slot of SHEET_SLOTS) {
    const neutral = sheetPrompt(slot);
    assert.ok(neutral.length > 40, slot);
    assert.equal(sheetPrompt(slot, "female"), neutral, `${slot} ignores female`);
    assert.equal(sheetPrompt(slot, "male"), neutral, `${slot} ignores male`);
  }
});

test("prompt templates follow the neutral photo-first studio recipe", () => {
  for (const slot of ["face-front", "face-34-left", "face-34-right", "face-profile", "face-smile"] as const) {
    const text = sheetPrompt(slot);
    assert.match(text, /plain light-grey studio backdrop/);
    assert.match(text, /soft even light/);
    assert.match(text, /same face/);
  }
  assert.match(sheetPrompt("face-front"), /neutral relaxed expression/);
  assert.match(sheetPrompt("face-smile"), /smile/);
  for (const slot of ["body-front", "body-side", "body-back"] as const) {
    assert.match(sheetPrompt(slot), /plain form-fitting black activewear/);
    assert.match(sheetPrompt(slot), /head to toe/);
    assert.doesNotMatch(sheetPrompt(slot), /height|weight|build/i);
  }
  assert.match(sheetPrompt("hands"), /Close-up/);
  assert.match(sheetPrompt("chest"), /chest and neckline/);
  assert.match(sheetPrompt("chest-nude"), /bare chest/);
  assert.match(sheetPrompt("buttocks-nude"), /nude person seen from directly behind.*waist to the upper thighs/);
});

test("sensitive slots go to Qwen; clothed slots prefer nano-banana-3 then Pro, 2.1, 2", () => {
  const nb3On = enabled(["nano-banana-3", "nano-banana-pro", "nano-banana-2.1", "nano-banana-2", "qwen-image-2.1"]);
  const proOn = enabled(["nano-banana-2", "nano-banana-pro", "qwen-image-2.1"]);
  const nb21On = enabled(["nano-banana-2", "nano-banana-2.1", "qwen-image-2.1"]);
  const nb2Only = enabled(["nano-banana-2", "qwen-image-2.1"]);

  for (const slot of ["chest", "buttocks", "body-front", "body-side", "body-back"] as const) {
    assert.equal(isSensitiveSlot(slot), true);
    assert.deepEqual(sheetModelFor(slot, nb3On), { ok: true, model: "qwen-image-2.1" });
    assert.deepEqual(sheetModelFor(slot, proOn), { ok: true, model: "qwen-image-2.1" });
  }
  for (const slot of ["face-front", "face-profile", "hands", "waist", "legs", "hair-back"] as const) {
    assert.equal(isSensitiveSlot(slot), false);
    assert.deepEqual(sheetModelFor(slot, nb3On), { ok: true, model: "nano-banana-3" });
    assert.deepEqual(sheetModelFor(slot, proOn), { ok: true, model: "nano-banana-pro" });
    assert.deepEqual(sheetModelFor(slot, nb21On), { ok: true, model: "nano-banana-2.1" });
    assert.deepEqual(sheetModelFor(slot, nb2Only), { ok: true, model: "nano-banana-2" });
  }
});

test("readable errors when the needed model is off", () => {
  const noQwen = enabled(["nano-banana-2"]);
  const result = sheetModelFor("chest", noQwen);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /Qwen Image 2\.1/);
  const noBanana = enabled(["qwen-image-2.1"]);
  const face = sheetModelFor("face-front", noBanana);
  assert.equal(face.ok, false);
  if (!face.ok) assert.match(face.error, /Nano Banana/);
  assert.match(
    sheetRouteError("chest", "qwen-image-2.1", "kie.ai key is missing."),
    /Slot chest needs Qwen Image 2\.1 on kie\.ai\. kie\.ai key is missing\./,
  );
});

test("a model override wins for every slot", () => {
  const on = enabled(["nano-banana-2", "qwen-image-2.1", "seedream-5"]);
  assert.deepEqual(sheetModelFor("chest", on, "seedream"), { ok: true, model: "seedream-5" });
  const off = sheetModelFor("chest", on, "grok");
  assert.equal(off.ok, false);
  const unknown = sheetModelFor("chest", on, "nope");
  assert.equal(unknown.ok, false);
});

test("a sheet shot is built from the other faces and, for body and details, the front body shot", () => {
  assert.deepEqual(sheetRefOrder("face-34-left"), ["face-front", "face-34-right", "face-profile", "face-smile"]);
  assert.deepEqual(sheetRefOrder("body-front"), ["face-front", "face-34-left", "face-34-right", "face-profile", "face-smile"]);
  assert.deepEqual(sheetRefOrder("body-back").slice(-1), ["body-front"]);
  assert.ok(!sheetRefOrder("hands").includes("hands"));
  assert.ok(sheetRefOrder("hands").includes("body-front"));
});

test("a bare profile still needs every default sheet slot; the nude slots are never built by default", () => {
  assert.deepEqual(missingSheetSlots([]), DEFAULT_SHEET_SLOTS);
  assert.ok(!DEFAULT_SHEET_SLOTS.includes("chest-nude") && !DEFAULT_SHEET_SLOTS.includes("buttocks-nude"));
  assert.ok(SHEET_SLOTS.includes("chest-nude") && SHEET_SLOTS.includes("buttocks-nude"));
  assert.deepEqual(missingSheetSlots(["face-front", "hands", "marks"]).slice(0, 2), ["face-34-left", "face-34-right"]);
  assert.equal(missingSheetSlots(SLOT_IDS).length, 0);
});

// ---- Qwen sheet composition: few references, one neutral frame, photo-first identity ----

const legacyBrooke = { bodyType: "curvy", bust: "D (size 4)", heightCm: 170, weightKg: 62, age: 25 };

test("Qwen gets face-front plus at most one or two matching body photos, never every face slot", () => {
  const expected: Record<string, string[]> = {
    "face-front": ["face-34-left"],
    "face-34-left": ["face-front"],
    "face-34-right": ["face-front"],
    "face-profile": ["face-front"],
    "face-smile": ["face-front"],
    "body-front": ["face-front"],
    "body-side": ["face-front", "body-front"],
    "body-back": ["face-front", "body-front"],
    chest: ["face-front", "body-front"],
    waist: ["face-front", "body-front"],
    legs: ["face-front", "body-front"],
    hands: ["face-front", "body-front"],
    "hair-back": ["face-front", "body-front"],
    buttocks: ["face-front", "body-back", "body-front"],
    "chest-nude": ["face-front", "body-front", "chest"],
    "buttocks-nude": ["face-front", "body-back", "buttocks"],
  };
  for (const slot of SHEET_SLOTS) {
    const order = sheetRefOrder(slot, "qwen-image-2.1");
    assert.deepEqual(order, expected[slot], slot);
    assert.ok(order.length <= sheetRefCap("qwen-image-2.1")!, `${slot} stays within the Qwen cap`);
    const faces = order.filter((id) => id.startsWith("face-"));
    assert.ok(faces.length <= 1, `${slot}: one face photo at most`);
  }
  assert.equal(sheetRefCap("qwen-image-2.1"), 3);
  assert.equal(sheetRefCap("nano-banana-2.1"), undefined);
});

test("with the cap, Qwen receives the shot's own body photo before anything else is dropped", () => {
  const filled = ["face-front", "face-34-left", "face-34-right", "face-profile", "face-smile", "body-front", "body-back"] as const;
  const butt = selectRefs({
    prompt: "",
    filled,
    mode: { kind: "list", slots: sheetRefOrder("buttocks", "qwen-image-2.1") },
    budget: sheetRefCap("qwen-image-2.1")!,
  });
  assert.deepEqual(butt.used, ["face-front", "body-front", "body-back"]);
  const side = selectRefs({
    prompt: "",
    filled,
    mode: { kind: "list", slots: sheetRefOrder("body-side", "qwen-image-2.1") },
    budget: 3,
  });
  assert.deepEqual(side.used, ["face-front", "body-front"]);
  // Only face-front accepted so far: that is all it sends.
  const bare = selectRefs({
    prompt: "",
    filled: ["face-front"],
    mode: { kind: "list", slots: sheetRefOrder("chest", "qwen-image-2.1") },
    budget: 3,
  });
  assert.deepEqual(bare.used, ["face-front"]);
});

test("other models keep every other face plus the front body shot", () => {
  assert.deepEqual(sheetRefOrder("body-side", "nano-banana-2.1"), sheetRefOrder("body-side"));
  assert.ok(sheetRefOrder("body-side", "nano-banana-2.1").length > 3);
});

test("every sheet prompt asks for one neutral full-frame photo and never injects gender or bio text", () => {
  assert.equal(SINGLE_FRAME, "A single full-frame photograph of the referenced person alone.");
  assert.equal(figureLine("female", legacyBrooke), "");
  assert.equal(figureLine("male", { bodyType: "athletic", heightCm: 190, weightKg: 90, age: 34 }), "");
  for (const slot of SHEET_SLOTS) {
    const clean = sheetPrompt(slot);
    const withFemaleLegacy = sheetPrompt(slot, "female", legacyBrooke, "nano-banana-2.1");
    const withMaleLegacy = sheetPrompt(slot, "male", { bodyType: "athletic", heightCm: 190, weightKg: 90, age: 34 }, "qwen-image-2.1");
    assert.equal(withFemaleLegacy, clean, `${slot} ignores female legacy bio`);
    assert.equal(withMaleLegacy, clean, `${slot} ignores male legacy bio`);
    assert.ok(clean.endsWith("A single full-frame photograph of the referenced person alone."), slot);
    assert.doesNotMatch(clean, BIO_LEAK_PATTERN, `${slot} leaks bio/gender text`);
    // Words that name the failure prime a model with a prompt enhancer: keep them out.
    assert.doesNotMatch(clean, /collage|grid|contact sheet|reference sheet|inset|duplicate/i, slot);
    assert.doesNotMatch(clean, /reference photo\b(?! of)(?!s)/i, slot);
  }
});

test("waves: faces, then body, then details, in canonical order inside each", () => {
  assert.deepEqual(
    sheetWaves(["hands", "body-back", "face-smile", "chest", "face-34-left", "body-front"]),
    [
      { name: "face", slots: ["face-34-left", "face-smile"] },
      { name: "body", slots: ["body-front", "body-back"] },
      { name: "details", slots: ["hands", "chest"] },
    ],
  );
  assert.deepEqual(sheetWaves(["legs"]), [{ name: "details", slots: ["legs"] }]);
  assert.deepEqual(sheetWaves([]), []);
});

test("nude slots are Qwen by default, Wan as explicit fallback, and blocked on other models", () => {
  for (const slot of ["chest-nude", "buttocks-nude"] as const) {
    assert.equal(isSensitiveSlot(slot), true);
    const on = enabled(["nano-banana-3", "nano-banana-2.1", "nano-banana-pro", "qwen-image-2.1", "muse-image"]);
    assert.deepEqual(sheetModelFor(slot, on), { ok: true, model: "qwen-image-2.1" });
    for (const model of ["nano-banana-3", "nano-banana-2.1", "muse-image", "nb2"]) {
      const forced = sheetModelFor(slot, on, model);
      assert.equal(forced.ok, false, `${slot} on ${model}`);
      if (!forced.ok) assert.match(forced.error, /Qwen Image 2\.1 or Wan 2\.7 only/);
    }
    // Wan is the allowed fallback when named (and enabled).
    assert.deepEqual(sheetModelFor(slot, enabled(["wan-2.7", "qwen-image-2.1"]), "wan"), { ok: true, model: "wan-2.7" });
    assert.equal(sheetModelFor(slot, enabled(["qwen-image-2.1"]), "wan").ok, false, "Wan must be enabled");
    assert.deepEqual(sheetModelFor(slot, on, "qwen"), { ok: true, model: "qwen-image-2.1" });
    assert.equal(sheetModelFor(slot, enabled(["nano-banana-2.1"])).ok, false);
    const prompt = sheetPrompt(slot, "female", legacyBrooke, "qwen-image-2.1");
    assert.ok(prompt.endsWith("A single full-frame photograph of the referenced person alone."));
    assert.doesNotMatch(prompt, BIO_LEAK_PATTERN);
  }
});

test("the nude reference lines are written for Qwen and the Qwen reference line is gender-neutral", async () => {
  const { composePrompt } = await import("../src/prompt.ts");
  const prompt = composePrompt({
    userPrompt: "x",
    model: "qwen-image-2.1",
    profile: { name: "A", refs: ["face-front", "chest-nude", "buttocks-nude"] },
  });
  assert.match(prompt, /The person in the reference photos \(face in Image 1, bare chest in Image 2, bare buttocks in Image 3\)\./);
  assert.doesNotMatch(prompt, /\b(woman|man)\b/i);
});
