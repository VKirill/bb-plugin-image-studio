import assert from "node:assert/strict";
import { test } from "node:test";
import { composePrompt, profileSubjectLine, qwenReferenceLine } from "../src/prompt.ts";
import { referenceLine } from "../src/slots.ts";

const BIO_LEAK_PATTERN = /\b(male|female|man|woman|year-old|years old|\d+\s*kg|slim|athletic|hourglass|curvy|build|bust|manicure|décolleté)\b/i;

test("profileSubjectLine uses photo-first identity and never injects gender, age, weight, bodyType, or bust", () => {
  const withHeight = profileSubjectLine({
    name: "Vika",
    gender: "female",
    age: 28,
    heightCm: 168,
    weightKg: 58,
    bodyType: "slim",
    bust: "C (size 3)",
    photoCount: 2,
  });
  assert.equal(
    withHeight,
    "Vika (168 cm tall for scene scale; match the exact face, age, proportions, and appearance from the reference photos).",
  );
  assert.doesNotMatch(withHeight, BIO_LEAK_PATTERN);

  const withoutHeight = profileSubjectLine({
    name: "Kirill",
    gender: "male",
    age: 34,
    weightKg: 90,
    bodyType: "athletic",
    bust: "should-not-appear",
  });
  assert.equal(
    withoutHeight,
    "Kirill (match the exact face, age, proportions, and appearance from the reference photos).",
  );
  assert.doesNotMatch(withoutHeight, BIO_LEAK_PATTERN);
  assert.doesNotMatch(withoutHeight, /\bcm\b/);

  const nullHeight = profileSubjectLine({ name: "Alex", heightCm: null });
  assert.equal(
    nullHeight,
    "Alex (match the exact face, age, proportions, and appearance from the reference photos).",
  );

  const suppressedHeight = profileSubjectLine({ name: "Vika", heightCm: 168, withNumbers: false });
  assert.equal(
    suppressedHeight,
    "Vika (match the exact face, age, proportions, and appearance from the reference photos).",
  );
  assert.doesNotMatch(suppressedHeight, /168|\bcm\b/);
});

test("banana sends the scene, not agent clause instructions", () => {
  const prompt = composePrompt({
    userPrompt: "Subject: a ceramic mug.\nComposition: close-up, 50mm.",
    model: "nano-banana-2",
  });
  assert.equal(prompt, "Subject: a ceramic mug.\nComposition: close-up, 50mm.");
  assert.doesNotMatch(prompt, /Write the user task/);
});

test("muse prompt asks to change only what was requested", () => {
  for (const model of ["muse-image", "muse-image-2"] as const) {
    const prompt = composePrompt({
      userPrompt: "office portrait in a navy suit",
      model,
      profile: {
        name: "Kirill",
        heightCm: 182,
        photoCount: 1,
      },
    });
    assert.match(prompt, /same face/);
    assert.match(prompt, /182 cm tall for scene scale/);
    assert.match(prompt, /change only what the user asked/);
    assert.match(prompt, /navy suit/);
    assert.doesNotMatch(prompt, BIO_LEAK_PATTERN);
  }
});

test("hands reference uses clean gender-neutral hands and nails wording", () => {
  const prompt = composePrompt({
    userPrompt: "holding a coffee cup",
    model: "nano-banana-2",
    profile: {
      name: "Vika",
      heightCm: 168,
      photoCount: 2,
      hasManicure: true,
    },
  });
  assert.match(prompt, /Images 1–2/);
  assert.match(prompt, /Image 3 is a close-up of this person's hands and nails\./);
  assert.match(prompt, /every visible finger and thumbnail/);
  assert.match(prompt, /coffee cup/);
  assert.doesNotMatch(prompt, BIO_LEAK_PATTERN);
});

test("hands image index follows selfie count", () => {
  const oneSelfie = composePrompt({
    userPrompt: "hands on a table",
    model: "nano-banana-2",
    profile: {
      name: "Vika",
      photoCount: 1,
      hasManicure: true,
    },
  });
  assert.match(oneSelfie, /Image 1 is a face reference: front\./);
  assert.match(oneSelfie, /Image 2 is a close-up of this person's hands and nails\./);
});

test("source pictures come first and shift profile image numbers", () => {
  const prompt = composePrompt({
    userPrompt: "Change: put a red scarf on the person.",
    model: "nano-banana-2",
    sourceCount: 1,
    profile: {
      name: "Vika",
      heightCm: 168,
      photoCount: 2,
      hasManicure: true,
    },
  });
  assert.match(prompt, /^Image 1 is the source picture to edit\./);
  assert.match(prompt, /Images 2–3 are face references: front, 3\/4 left\. Keep the same face and identity\./);
  assert.match(prompt, /Image 4 is a close-up of this person's hands and nails\./);
});

test("several source pictures without a profile", () => {
  const prompt = composePrompt({ userPrompt: "Compose both.", model: "gpt-image-2.5-flare", sourceCount: 2 });
  assert.equal(prompt, "Images 1–2 are the source pictures to edit.\nCompose both.");
});

const legacyVika = {
  name: "Vika",
  gender: "female" as const,
  age: 28,
  heightCm: 168,
  weightKg: 58,
  bodyType: "hourglass",
  bust: "C (size 3)",
};

test("every attached reference gets its own neutral line with the right Image number and zero bio text", () => {
  const prompt = composePrompt({
    userPrompt: "Standing on a beach.",
    model: "nano-banana-2",
    sourceCount: 2,
    profile: {
      ...legacyVika,
      refs: ["hands", "body-back", "face-34-right", "face-front", "face-34-left", "chest"],
    },
  });
  const lines = prompt.split("\n");
  assert.equal(lines[0], "Images 1–2 are the source pictures to edit.");
  assert.equal(
    lines[1],
    "Subject identity: Vika (168 cm tall for scene scale; match the exact face, age, proportions, and appearance from the reference photos).",
  );
  assert.equal(
    lines[2],
    "Images 3–5 are face references: front, 3/4 left, 3/4 right. Keep the same face and identity. Do not invent a different person.",
  );
  assert.equal(
    lines[3],
    "Image 6 is a reference of this person's body from behind. Keep the same body proportions, figure and skin tone.",
  );
  assert.match(lines[4]!, /^Image 7 is a close-up of this person's hands and nails\. When any hand is visible/);
  assert.equal(
    lines[5],
    "Image 8 is a close-up reference of this person's chest / neckline. When the chest or neckline is visible, match it exactly.",
  );
  assert.equal(lines[6], "Standing on a beach.");
  assert.doesNotMatch(prompt, BIO_LEAK_PATTERN);
});

test("a single face reference and no other slots", () => {
  const prompt = composePrompt({
    userPrompt: "Portrait.",
    model: "nano-banana-2",
    profile: { name: "Vika", refs: ["face-front"] },
  });
  assert.match(prompt, /^Subject identity: Vika \(match the exact face, age, proportions, and appearance from the reference photos\)\.\nImage 1 is a face reference: front\. Keep the same face and identity\./);
  assert.doesNotMatch(prompt, /Image 2/);
  assert.doesNotMatch(prompt, /\bcm\b/);
});

test("profile and smile faces are named in the group line", () => {
  const prompt = composePrompt({
    userPrompt: "Laughing.",
    model: "seedream-5",
    profile: { name: "Vika", refs: ["face-front", "face-profile", "face-smile"] },
  });
  assert.match(prompt, /Images 1–3 are face references: front, profile, smiling\./);
});

test("referenceLine is gender-neutral with or without legacy gender argument", () => {
  assert.equal(referenceLine("hands", 2), referenceLine("hands", 2, "female"));
  assert.equal(referenceLine("hands", 2), referenceLine("hands", 2, "male"));
  assert.equal(referenceLine("chest", 3), referenceLine("chest", 3, "female"));
  assert.equal(referenceLine("chest", 3), referenceLine("chest", 3, "male"));
  assert.equal(referenceLine("chest-nude", 4), referenceLine("chest-nude", 4, "female"));
  assert.match(referenceLine("hands", 2), /hands and nails/);
  assert.match(referenceLine("chest", 3), /chest \/ neckline/);
  assert.match(referenceLine("chest-nude", 4), /bare chest/);
  assert.doesNotMatch(referenceLine("chest-nude", 4), /\bbust\b/i);
});

test("every detail slot says when to match it", () => {
  const prompt = composePrompt({
    userPrompt: "x",
    model: "nano-banana-2",
    profile: { name: "Vika", refs: ["waist", "legs", "buttocks", "marks", "hair-back"] },
  });
  assert.match(prompt, /Image 1 is a close-up reference of this person's waist and belly\. When the waist or belly is visible, match it exactly\./);
  assert.match(prompt, /Image 2 is a reference of this person's legs\./);
  assert.match(prompt, /Image 3 is a reference of this person's buttocks seen from behind\./);
  assert.match(prompt, /Image 4 is a reference of this person's moles, tattoos and birthmarks\./);
  assert.match(prompt, /Image 5 is a reference of the back of this person's hair\./);
});

test("refs wins over the legacy photoCount and hasManicure fields", () => {
  const prompt = composePrompt({
    userPrompt: "x",
    model: "nano-banana-2",
    profile: { name: "Vika", photoCount: 3, hasManicure: true, refs: ["face-front"] },
  });
  assert.match(prompt, /Image 1 is a face reference: front/);
  assert.doesNotMatch(prompt, /hands|Image 2/);
});

test("Qwen gets one short gender-neutral reference line, not a catalogue of reference photos", () => {
  const prompt = composePrompt({
    userPrompt: "A full-body photograph standing on a beach.",
    model: "qwen-image-2.1",
    profile: { ...legacyVika, refs: ["face-front", "body-front", "hands"] },
  });
  const lines = prompt.split("\n");
  assert.equal(lines.length, 3);
  assert.equal(
    lines[0],
    "Subject identity: Vika (168 cm tall for scene scale; match the exact face, age, proportions, and appearance from the reference photos).",
  );
  assert.equal(lines[1], "The person in the reference photos (face in Image 1, front body in Image 2, hands in Image 3).");
  assert.equal(lines[2], "A full-body photograph standing on a beach.");
  assert.doesNotMatch(prompt, /is a reference of|is a face reference|close-up of this person/);
  assert.doesNotMatch(prompt, BIO_LEAK_PATTERN);
});

test("Qwen reference line numbers follow the source pictures, group the faces, and work without gender", () => {
  assert.equal(
    qwenReferenceLine(["face-front", "face-34-left", "body-back"], 1),
    "The person in the reference photos (face in Images 2–3, back body in Image 4).",
  );
  assert.equal(
    qwenReferenceLine(["face-front", "body-back"], 0, "male"),
    "The person in the reference photos (face in Image 1, back body in Image 2).",
  );
  const prompt = composePrompt({
    userPrompt: "Change the jacket to red.",
    model: "qwen-image-2.1",
    sourceCount: 1,
    profile: {
      name: "Kirill",
      gender: "male",
      age: 34,
      heightCm: 190,
      weightKg: 90,
      bodyType: "athletic",
      refs: ["face-front", "face-34-left", "body-back"],
    },
  });
  assert.match(prompt, /^Image 1 is the source picture to edit\./);
  assert.match(prompt, /The person in the reference photos \(face in Images 2–3, back body in Image 4\)\./);
  assert.doesNotMatch(prompt, BIO_LEAK_PATTERN);
});

test("Qwen without references adds no reference line; withNumbers: false omits heightCm", () => {
  const none = composePrompt({ userPrompt: "x", model: "qwen-image-2.1", profile: { ...legacyVika, refs: [] } });
  assert.doesNotMatch(none, /reference photos \(/);
  const noNumbers = composePrompt({
    userPrompt: "x",
    model: "qwen-image-2.1",
    profile: { ...legacyVika, refs: ["face-front"], withNumbers: false },
  });
  assert.match(
    noNumbers,
    /^Subject identity: Vika \(match the exact face, age, proportions, and appearance from the reference photos\)\./,
  );
  assert.doesNotMatch(noNumbers, /\bkg\b|\bcm\b/);
  assert.doesNotMatch(noNumbers, BIO_LEAK_PATTERN);
  const other = composePrompt({
    userPrompt: "x",
    model: "nano-banana-2.1",
    profile: { ...legacyVika, refs: ["face-front", "body-back"] },
  });
  assert.match(other, /Image 2 is a reference of this person's body from behind/);
});
