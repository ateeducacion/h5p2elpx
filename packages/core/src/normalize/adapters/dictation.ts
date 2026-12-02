import type { NormalizedNode } from "../nodes.ts";
import { uniqueId } from "../../utils/slug.ts";
import { escapeHtml } from "../../utils/html.ts";
import { extractIntroMedia } from "../utils/intro-media.ts";

export const machineName = "H5P.Dictation";

/** H5P.Dictation content.json: { sentences: [ { sample, sampleAlternative?, text, description? } ], taskDescription } */
export function adapt(content: any): NormalizedNode {
  const sentences: any[] = Array.isArray(content?.sentences) ? content.sentences : [];
  // Render the dictation as fill-in-the-blanks: one paragraph per sentence with its audio (normal,
  // then slow) followed by the `*answer*` blank the form writer's `blanksToFill` turns into a gap.
  // The audio paths are package paths; the converter rewrites them to project references.
  const audio = (files: unknown): string => {
    const path = Array.isArray(files) && typeof files[0]?.path === "string" ? files[0].path : "";
    return path ? `<audio controls="controls" src="${escapeHtml(path)}"></audio> ` : "";
  };
  const blanks = sentences
    .map((s) => {
      const text = typeof s?.text === "string" ? s.text : "";
      // Use the first alternative as the target (split on |)
      const target = text.split("|")[0].trim();
      return target ? `<p>${audio(s?.sample)}${audio(s?.sampleAlternative)}*${target}*</p>` : "";
    })
    .filter((t) => t.length > 0);
  const html = blanks.length > 0 ? blanks.join("") : "<p>(empty dictation)</p>";
  return {
    id: uniqueId("dict"),
    sourceType: machineName,
    kind: "question",
    questionType: "blanks",
    prompt:
      typeof content?.taskDescription === "string"
        ? content.taskDescription
        : "Type the dictated text:",
    answers: [{ text: html }],
    media: extractIntroMedia(content)
  };
}
