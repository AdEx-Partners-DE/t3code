import { CHECKPOINT_DIFF_TRUNCATED_MARKER } from "@t3tools/contracts";
import { filePreviewKind, type FilePreviewKind } from "@t3tools/shared/filePreview";

const BINARY_FILE_KINDS: ReadonlySet<FilePreviewKind> = new Set([
  "pdf",
  "image",
  "video",
  "audio",
  "font",
  "archive",
  "sqlite",
  "docx",
  "xlsx",
  "pptx",
  "odt",
  "ods",
  "odp",
  "epub",
]);

// Git counts a file as binary only when its first 8 KB hold a NUL byte, so a PDF or image with a
// text-looking header would get a line count. .svg is XML; .db is shared with plain-text formats.
export function isBinaryFormat(path: string): boolean {
  return BINARY_FILE_KINDS.has(filePreviewKind({ name: path })) && !/\.(?:svg|db)$/i.test(path);
}

const patchPathToken = (line: string) => (line.endsWith("\t") ? line.slice(0, -1) : line);

// A symlink's target or a gitlink's commit ID is text even for image-like names.
const linkMode = /^(?:index .*|(?:new|deleted) file mode) (?:120000|160000)$/;

function binaryLine(oldLine: string, newLine: string) {
  const oldPath = patchPathToken(oldLine.slice(4));
  const newPath = patchPathToken(newLine.slice(4));
  const path = newPath === "/dev/null" ? oldPath : newPath;
  if (isBinaryFormat(path.replace(/^"|"$/g, ""))) {
    return `Binary files ${oldPath} and ${newPath} differ`;
  }
}

function shouldScanSections(patch: string) {
  // Splitting is cheaper for small patches and long, sparse lines such as minified files.
  if (patch.length < 8192) return false;
  const head = patch.slice(0, 4096);
  let from = 0;
  for (let count = 0; count < 16; count++) {
    const newline = head.indexOf("\n", from);
    if (newline === -1) return false;
    from = newline + 1;
  }
  // A dense header can precede a long run of dashes that slows indexOf without matching "--git ".
  for (let offset = 4096; offset < patch.length; offset += 4096) {
    if (patch.startsWith("----------------", offset)) return false;
  }
  return true;
}

function collapseBySection(patch: string, output: string) {
  let falsePositives = 0;
  function nextHeader(from: number) {
    // Dashes are rarer than newlines in most hunks. Bound the misses on patches full of Git commands.
    while (falsePositives < 8) {
      const i = patch.indexOf("--git ", from);
      if (i === -1) return patch.length;
      if (i >= 6 && patch.startsWith("\ndiff --git ", i - 6)) return i - 5;
      falsePositives++;
      from = i + 6;
    }
    const i = patch.indexOf("\ndiff --git ", from);
    return i === -1 ? patch.length : i + 1;
  }

  let kept: string[] | undefined;
  let copyFrom = 0;
  let start = patch.startsWith("diff --git ") ? 0 : nextHeader(0);
  while (start < patch.length) {
    const end = nextHeader(start + "diff --git ".length);
    let cursor = patch.indexOf("\n", start) + 1;
    while (cursor > 0 && cursor < end && !patch.startsWith("@@", cursor)) {
      const newline = patch.indexOf("\n", cursor);
      if (newline === -1) break;
      const line = patch.slice(cursor, newline);
      if (linkMode.test(line)) break;
      if (line.startsWith("--- ") && patch.startsWith("+++ ", newline + 1)) {
        const next = patch.indexOf("\n", newline + 1);
        const replacement = binaryLine(line, patch.slice(newline + 1, next === -1 ? end : next));
        if (replacement) {
          kept ??= [];
          kept.push(patch.slice(copyFrom, cursor), replacement);
          // Leave the separator or final newline in the next untouched span.
          copyFrom = patch[end - 1] === "\n" ? end - 1 : end;
          break;
        }
      }
      cursor = newline + 1;
    }
    start = end;
  }
  if (!kept) return output;
  kept.push(output.slice(copyFrom));
  return kept.join("");
}

// Clients count a patch's lines, so a binary format's text hunks become the line Git prints for
// a file it detects as binary.
export function collapseBinaryFormatPatches(output: string): string {
  if (output === "") return output;
  // A process cut off at its output limit ends with a marker, which must stay last.
  const truncated = output.endsWith(CHECKPOINT_DIFF_TRUNCATED_MARKER);
  const patch = truncated ? output.slice(0, -CHECKPOINT_DIFF_TRUNCATED_MARKER.length) : output;
  if (shouldScanSections(patch)) return collapseBySection(patch, output);

  const lines = patch.split("\n");
  let kept: string[] | undefined;
  let inHeader = false;
  let skipping = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.startsWith("diff --git ")) {
      inHeader = true;
      skipping = false;
    } else if (skipping) {
      continue;
    } else if ((inHeader && linkMode.test(line)) || line.startsWith("@@")) {
      inHeader = false;
    } else if (inHeader && line.startsWith("--- ") && lines[index + 1]?.startsWith("+++ ")) {
      const replacement = binaryLine(line, lines[index + 1]!);
      if (replacement) {
        kept ??= lines.slice(0, index);
        kept.push(replacement);
        skipping = true;
        continue;
      }
    }
    kept?.push(line);
  }
  if (!kept) return output;
  // A skipped last section also skipped the patch's final newline.
  return (
    kept.join("\n") +
    (skipping && patch.endsWith("\n") ? "\n" : "") +
    (truncated ? CHECKPOINT_DIFF_TRUNCATED_MARKER : "")
  );
}
