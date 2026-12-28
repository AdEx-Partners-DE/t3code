import { ThreadId } from "@t3tools/contracts";
import { assert, it } from "vite-plus/test";
import { newGroupFor } from "./threadGroups.ts";

it.each([
  ["\t\r\n\u0000", "Thread group"],
  ["  First\t\r\nsecond  ", "First second"],
  [`${"a".repeat(79)}\r\n tail`, "a".repeat(79)],
  [`${"a".repeat(80)} tail`, "a".repeat(80)],
  [`${"a".repeat(79)}ပါ`, "a".repeat(79)],
])("normalizes the group name and keeps whole letters at the cut (%#)", (title, expected) => {
  const group = newGroupFor({
    title,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: ThreadId.make("thread-1"),
    },
  });
  assert.equal(group?.name, expected);
});
