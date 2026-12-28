// Thread and scheduled-task lists render titles on one line.
export const firstLineTitle = (title: string | undefined): string | undefined => {
  const trimmed = title?.trimStart();
  if (!trimmed) return undefined;
  const end = trimmed.search(/[\r\n\u2028\u2029]/);
  return (end < 0 ? trimmed : trimmed.slice(0, end)).trimEnd() || undefined;
};
