import { graphemeSegmenter } from "../../utils/graphemePrefix.ts";

const MARK = /^\p{M}/u;

function canSliceAscii(text: string, limit: number) {
  if (!Number.isInteger(limit) || limit < 0) return false;
  // Include the first excluded unit in case it extends the last cluster. CRLF is one cluster.
  for (let i = 0; i <= limit; i++) {
    const code = text.charCodeAt(i);
    if (code > 0x7f || code === 0x0d) return false;
  }
  return true;
}

export function truncateByCodePoints(text: string, limit: number) {
  if (text.length <= limit) return { text, truncated: false };
  if (canSliceAscii(text, limit)) return { text: text.slice(0, limit), truncated: true };

  const starts: number[] = [];
  let count = 0;
  for (const { index, segment } of graphemeSegmenter().segment(text)) {
    count += Array.from(segment).length;
    if (count > limit) {
      // Segmenter splits some dependent vowel signs (Myanmar ါ) off their letter; drop the letter too.
      let end = index;
      while (end > 0 && MARK.test(text.slice(end, end + 2))) end = starts.pop() ?? 0;
      return { text: text.slice(0, end), truncated: true };
    }
    starts.push(index);
  }
  return { text, truncated: false };
}
