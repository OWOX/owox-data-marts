interface SecretRedactionOptions {
  replacement: string;
  minimumSubstringLength: number;
}

// The search keeps every character of the values in memory, so their total length has a limit.
const MAX_SEARCHED_LENGTH = 500_000;

/** Mask known values in JSON data. Short representations match complete values and keys only. */
export function createSecretRedactor(
  secrets: Iterable<string | number>,
  { replacement, minimumSubstringLength }: SecretRedactionOptions
): (value: unknown) => unknown {
  const whole = new Set<string>();
  const embedded = new Set<string>();
  for (const secret of secrets) {
    if (typeof secret === 'number' && !Number.isFinite(secret)) continue;
    const text = String(secret);
    if (!text || text === replacement) continue;
    const forms = new Set([text, JSON.stringify(text).slice(1, -1)]);
    try {
      forms.add(encodeURIComponent(text));
    } catch {
      // Raw and JSON-escaped values still cover unpaired Unicode surrogates.
    }
    for (const form of forms) {
      whole.add(form);
      if (form.length >= minimumSubstringLength) embedded.add(form);
    }
  }

  const searched = [...embedded, replacement];
  const searchedLength = searched.reduce((total, value) => total + value.length, 0);
  // Above the limit no text is searched, so every text is masked as a whole. The keys of an object
  // are texts too, so all of them become one key.
  const replaceEmbedded =
    embedded.size === 0
      ? (text: string) => text
      : searchedLength > MAX_SEARCHED_LENGTH
        ? () => replacement
        : createLongestMatchReplacer(searched, replacement);
  const strip = (text: string): string => (whole.has(text) ? replacement : replaceEmbedded(text));
  const redact = (value: unknown): unknown => {
    if (typeof value === 'string') return strip(value);
    if (typeof value === 'number') return whole.has(String(value)) ? replacement : value;
    if (Array.isArray(value)) return value.map(redact);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [strip(key), redact(item)])
      );
    }
    return value;
  };
  return redact;
}

/**
 * Replaces the known values in a text from left to right, the longest one first, so overlapping
 * values cannot modify a replacement already inserted. This is the Aho-Corasick algorithm: its time
 * grows with the length of the values plus the length of the text, not with their product. Values
 * and text are read from the end, so the state at a position knows the value that starts there.
 */
function createLongestMatchReplacer(
  values: string[],
  replacement: string
): (text: string) => string {
  const children = new Map<number, number>();
  const fallback = [0];
  const longestValue = [0];
  const childKey = (state: number, code: number) => state * 0x10000 + code;
  const nextState = (from: number, code: number): number => {
    for (let state = from; ; state = fallback[state]) {
      const child = children.get(childKey(state, code));
      if (child !== undefined) return child;
      if (state === 0) return 0;
    }
  };

  // All values grow together by one character, because a fallback state is always a shorter one.
  let growing = values.map(value => ({ value, state: 0 }));
  for (let length = 1; growing.length > 0; length++) {
    for (const entry of growing) {
      const code = entry.value.charCodeAt(entry.value.length - length);
      const key = childKey(entry.state, code);
      let child = children.get(key);
      if (child === undefined) {
        const shorter = entry.state === 0 ? 0 : nextState(fallback[entry.state], code);
        child = fallback.push(shorter) - 1;
        longestValue.push(longestValue[shorter]);
        children.set(key, child);
      }
      if (entry.value.length === length) longestValue[child] = length;
      entry.state = child;
    }
    growing = growing.filter(entry => entry.value.length > length);
  }

  return text => {
    const lengthAt = new Uint32Array(text.length);
    let state = 0;
    for (let index = text.length - 1; index >= 0; index--) {
      state = nextState(state, text.charCodeAt(index));
      lengthAt[index] = longestValue[state];
    }
    let output = '';
    let copied = 0;
    for (let index = 0; index < text.length; index += lengthAt[index] || 1) {
      if (lengthAt[index] === 0) continue;
      output += text.slice(copied, index) + replacement;
      copied = index + lengthAt[index];
    }
    return output + text.slice(copied);
  };
}
