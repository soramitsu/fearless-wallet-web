// What an amount field shows and keeps. The field shows the typed amount with its whole part grouped by thousands
// ("1,250.5") and keeps the plain decimal ("1250.5"). Both work on the text alone: no number type ever rounds,
// pads or reformats what the user typed.
//
// Only the field writes grouping commas. A comma the user enters (typed on a decimal-comma keypad, pasted, dropped,
// filled in or committed by an input method) is the decimal point: "1,25" is 1.25, never 125. The one exception is
// pasted or dropped text whose commas can only be grouping, as in an amount copied from a statement: "1,250.50" or
// "1,234,567".

// Digits with at most one decimal point. An empty field, "5." and "." are steps while typing.
const PLAIN_DECIMAL = /^\d*(?:\.\d*)?$/u;

// One thousands group after a comma reads two ways: 1250 in English, 1.250 with a decimal comma.
const COMMA_THOUSANDS = /^[1-9]\d{0,2},\d{3}$/u;

// Thousands groups by commas, as the field shows them, and an optional point and fraction.
const COMMA_GROUPS = /^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d*)?$/u;

export function isAmountInputText(value: string): boolean {
  return PLAIN_DECIMAL.test(value);
}

/**
 * Text whose commas can only be grouping: thousands groups before a point ("1,250.50", "12,345.6") or more than one
 * group ("1,234,567"). No decimal-comma amount is written so. A lone group ("1,250") is not: it is 1.250 as well.
 */
function isCommaGroupedText(value: string): boolean {
  return COMMA_GROUPS.test(value) && !COMMA_THOUSANDS.test(value);
}

// Validate the inserted text before the field reads it. One decimal comma is accepted ("1,25"), as is grouping by
// commas that cannot be a decimal comma ("1,250.50", "1,234,567") and grouping by spaces. A lone thousands group
// ("1,250") is ambiguous and refused, as is any other comma beside a point ("1,2345.5", "1.234,56").
export function isAmountInsertionText(text: string): boolean {
  const value = text.trim();

  return value !== '' && (isAmountInputText(value) || (/^\d*,\d*$/u.test(value) && !COMMA_THOUSANDS.test(value)) ||
    isCommaGroupedText(value) || /^[1-9]\d{0,2}([ \u00a0\u202f])\d{3}(?:\1\d{3})*(?:[.,]\d*)?$/u.test(value));
}

/**
 * Text whose commas are all grouping: they are dropped, as is white space. A comma after the decimal point means
 * another number format ("1.234,56"), so that text is refused.
 */
function readGroupedText(text: string, previous: string): string {
  const compact = text.replace(/\s/gu, '');
  const point = compact.indexOf('.');

  if (point >= 0 && compact.includes(',', point)) return previous;

  const value = compact.replaceAll(',', '');

  return isAmountInputText(value) ? value : previous;
}

function groupWholePart(whole: string): string {
  // Leading zeros are not shown ("007" reads 7), but a lone zero stays ("0.5").
  const digits = whole.replace(/^0+(?=\d)/u, '') || '0';

  return digits.replace(/\B(?=(\d{3})+(?!\d))/gu, ',');
}

/** The field text for a kept amount: "1250.5" shows as "1,250.5", "5." as "5.", "" as "". */
export function formatAmountInput(amount: string): string {
  if (amount === '' || !isAmountInputText(amount)) return amount;

  const [whole, fraction] = amount.split('.');
  const grouped = groupWholePart(whole);

  return fraction === undefined ? grouped : `${grouped}.${fraction}`;
}

/**
 * The amount to keep after an edit, or `previous` when the result is not an amount. `before` and `after` are what is
 * left of the text the field showed, so their commas are its grouping and are dropped. `entered` is what the user
 * typed, pasted, dropped or filled in: one comma in it is the decimal point. More than one, a comma beside a point or
 * a lone thousands group is refused rather than read as a different amount.
 */
export function readAmountEdit(before: string, entered: string, after: string, previous: string): string {
  if (!entered.includes(',')) return readGroupedText(`${before}${entered}${after}`, previous);

  const typed = entered.replace(/\s/gu, '');

  if (typed.indexOf(',') !== typed.lastIndexOf(',') || typed.includes('.') || COMMA_THOUSANDS.test(typed)) return previous;

  const value = `${before}${typed.replace(',', '.')}${after}`.replace(/[\s,]/gu, '');

  return isAmountInputText(value) ? value : previous;
}

/**
 * The amount to keep after a paste or drop of `text` between `before` and `after`, what is left of the text the field
 * showed. Text whose commas can only be grouping (isCommaGroupedText) is read as the field reads its own text, so
 * "1,250.50" is 1250.50. Other text is read as entered (readAmountEdit): its comma is the decimal point.
 */
export function readAmountInsertion(before: string, text: string, after: string, previous: string): string {
  return isCommaGroupedText(text.trim())
    ? readGroupedText(`${before}${text}${after}`, previous)
    : readAmountEdit(before, text, after, previous);
}

/** Splits `text` into the start and end it shares with `shown` and what was entered between them. */
function splitEdit(shown: string, text: string): [string, string, string] {
  let start = 0;

  while (start < shown.length && start < text.length && shown[start] === text[start]) start += 1;

  let end = 0;

  while (end < shown.length - start && end < text.length - start &&
    shown[shown.length - 1 - end] === text[text.length - 1 - end]) end += 1;

  return [text.slice(0, start), text.slice(start, text.length - end), text.slice(text.length - end)];
}

/**
 * The amount to keep for what the field now holds, given the text it `shown` before the edit; `previous` when the text
 * is not an amount. A single typed character is read exactly. When more was entered at once next to the field's own
 * grouping, or the result is a lone thousands group, which comma the user wrote cannot be told and the text is refused.
 */
export function readAmountInput(text: string, previous: string, shown = formatAmountInput(previous)): string {
  const [before, entered, after] = splitEdit(shown, text);

  if (entered.length > 1 && entered.includes(',') &&
    (`${before}${after}`.includes(',') || COMMA_THOUSANDS.test(text.replace(/\s/gu, '')))) return previous;

  return readAmountEdit(before, entered, after, previous);
}
