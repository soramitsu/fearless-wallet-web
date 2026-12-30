// JSON.parse silently keeps the last occurrence of a repeated member. The
// passkey protocol must not let two clients or a proxy interpret the same
// request as different metadata, including when a key uses a Unicode escape.
export function parseStrictJson(raw) {
  if (typeof raw !== 'string') throw new Error('invalid_json');
  let position = 0;
  const whitespace = () => {
    while (position < raw.length && /[\t\n\r ]/.test(raw[position])) position += 1;
  };
  const string = () => {
    const start = position;
    if (raw[position++] !== '"') throw new Error('invalid_json');
    while (position < raw.length) {
      const character = raw[position++];
      if (character === '"') return JSON.parse(raw.slice(start, position));
      if (character === '\\') position += 1;
    }
    throw new Error('invalid_json');
  };
  const value = (depth) => {
    if (depth > 32) throw new Error('invalid_json');
    whitespace();
    if (raw[position] === '{') {
      position += 1;
      const seen = new Set();
      whitespace();
      if (raw[position] === '}') { position += 1; return; }
      while (position < raw.length) {
        const member = string();
        if (seen.has(member)) throw new Error('duplicate_json_member');
        seen.add(member);
        whitespace();
        if (raw[position++] !== ':') throw new Error('invalid_json');
        value(depth + 1);
        whitespace();
        const separator = raw[position++];
        if (separator === '}') return;
        if (separator !== ',') throw new Error('invalid_json');
        whitespace();
      }
      throw new Error('invalid_json');
    }
    if (raw[position] === '[') {
      position += 1;
      whitespace();
      if (raw[position] === ']') { position += 1; return; }
      while (position < raw.length) {
        value(depth + 1);
        whitespace();
        const separator = raw[position++];
        if (separator === ']') return;
        if (separator !== ',') throw new Error('invalid_json');
        whitespace();
      }
      throw new Error('invalid_json');
    }
    if (raw[position] === '"') { string(); return; }
    const start = position;
    while (position < raw.length && !/[\t\n\r ,}\]]/.test(raw[position])) position += 1;
    if (position === start) throw new Error('invalid_json');
  };
  value(0);
  whitespace();
  if (position !== raw.length) throw new Error('invalid_json');
  return JSON.parse(raw);
}
