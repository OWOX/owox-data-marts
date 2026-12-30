export function findTemplateTagBySourceKey(templateText: string, sourceKey: string): string | null {
  // One pass over the marks of a tag: a pattern for a whole tag rescans the text from every `{{`.
  const marks = new RegExp(
    `\\b(?:source|sourceKey)=["']${escapeRegex(sourceKey)}["']|\\{\\{|\\}`,
    'g'
  );
  let start = -1;
  let hasSourceKey = false;
  for (const { 0: mark, index } of templateText.matchAll(marks)) {
    if (mark === '{{') {
      if (start === -1) start = index;
    } else if (mark !== '}') {
      hasSourceKey = start !== -1;
    } else {
      if (hasSourceKey && templateText[index + 1] === '}') {
        return templateText.slice(start, index + 2);
      }
      start = -1;
      hasSourceKey = false;
    }
  }
  return null;
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
