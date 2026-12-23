import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/stores/accounts', () => ({ useAccountsStore: () => ({ balances: [], fiatSymbol: '$' }) }));

import SelectInput from '@/components/SelectInput.vue';
import { formatAmountInput, isAmountInsertionText, readAmountEdit, readAmountInput, readAmountInsertion } from '@/helpers/amountInput';

const global = {
  mocks: { $t: (key: string) => key, $n: (n: number) => String(n) },
  stubs: {
    Icon: true,
    ExternalLogo: true,
    Rotate: { template: '<span><slot /></span>' },
    FCorners: { template: '<div><slot /></div>' },
  },
};

// Holds the amount the way the Send, Swap, Pool and Staking forms do: SelectInput emits, the form stores the value
// and passes it back. Vue then rewrites the focused input with the formatted text, as in the popup.
const Host = defineComponent({
  props: { initial: { type: String, default: '' }, showOriginValue: { type: Boolean, default: false } },
  data() {
    return { amount: this.initial, updates: [] as string[] };
  },
  render() {
    return h(SelectInput, {
      text: 'assets.amount',
      asset: 'dot',
      value: '0',
      totalAmount: 0,
      isRotate: false,
      amount: this.amount,
      showOriginValue: this.showOriginValue,
      'onUpdate:amount': (value: string) => {
        this.amount = value;
        this.updates.push(value);
      },
    });
  },
});

type HostWrapper = VueWrapper<InstanceType<typeof Host>>;

const mountHost = async (props: { initial?: string; showOriginValue?: boolean } = {}): Promise<HostWrapper> => {
  const wrapper = mount(Host, { props, global, attachTo: document.body }) as HostWrapper;
  await flushPromises();

  return wrapper;
};

const field = (wrapper: HostWrapper) => wrapper.get<HTMLInputElement>('input[data-testid="amountInternal"]');

/** One key at a time at the end of the field, reading back what the field shows after each re-render. */
const type = async (wrapper: HostWrapper, keys: string) => {
  const input = field(wrapper);

  input.element.focus();
  for (const key of keys) {
    await input.setValue(`${input.element.value}${key}`);
    await flushPromises();
  }
};

const replaceWith = async (wrapper: HostWrapper, text: string) => {
  await field(wrapper).setValue(text);
  await flushPromises();
};

/** Keys on a desktop keyboard: the browser inserts a key at the caret unless its keypress was cancelled. */
const press = async (wrapper: HostWrapper, keys: string, caret?: number) => {
  const input = field(wrapper).element;

  input.focus();
  for (const key of keys) {
    const at = caret ?? input.value.length;
    const event = new KeyboardEvent('keypress', { key, bubbles: true, cancelable: true });

    if (input.dispatchEvent(event)) await field(wrapper).setValue(`${input.value.slice(0, at)}${key}${input.value.slice(at)}`);
    await flushPromises();
    caret = undefined;
  }
};

/** A paste or drop: the browser replaces the selection with the text unless the component cancelled the event. */
const insert = async (wrapper: HostWrapper, type: 'paste' | 'drop', text: string, selection?: [number, number]) => {
  const input = field(wrapper).element;
  const [start, end] = selection ?? [0, input.value.length];

  input.setSelectionRange(start, end);
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, type === 'paste' ? 'clipboardData' : 'dataTransfer', { value: { getData: () => text } });
  if (input.dispatchEvent(event)) await replaceWith(wrapper, `${input.value.slice(0, start)}${text}${input.value.slice(end)}`);
  await flushPromises();
};

/** A copy, cut or drag of the selection, returning what the clipboard or drag carries. */
const takeOut = (wrapper: HostWrapper, type: 'copy' | 'cut' | 'dragstart', [start, end]: [number, number]) => {
  const input = field(wrapper).element;
  const store: Record<string, string> = {};

  input.setSelectionRange(start, end);
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, type === 'dragstart' ? 'dataTransfer' : 'clipboardData', {
    value: { setData: (kind: string, value: string) => (store[kind] = value), getData: (kind: string) => store[kind] ?? '' },
  });
  const notCancelled = input.dispatchEvent(event);

  return { notCancelled, text: store['text/plain'] };
};

describe('typing an amount', () => {
  it.each([
    ['50', '50', '50'],
    ['1250', '1,250', '1250'],
    ['0.5', '0.5', '0.5'],
    ['2.5', '2.5', '2.5'],
    ['1250.75', '1,250.75', '1250.75'],
    ['1000000', '1,000,000', '1000000'],
    ['0.000001', '0.000001', '0.000001'],
  ])('keeps %s as typed: the field shows %s and the amount is %s', async (keys, shown, amount) => {
    const wrapper = await mountHost();

    await type(wrapper, keys);

    expect(field(wrapper).element.value).toBe(shown);
    expect(wrapper.vm.amount).toBe(amount);
    wrapper.unmount();
  });

  it('starts a decimal typed as a point with its zero', async () => {
    const wrapper = await mountHost();

    await type(wrapper, '.');
    expect(field(wrapper).element.value).toBe('0.');
    await type(wrapper, '5');
    expect(field(wrapper).element.value).toBe('0.5');
    expect(wrapper.vm.amount).toBe('0.5');
    wrapper.unmount();
  });

  it('removes the last digit from a grouped amount', async () => {
    const wrapper = await mountHost();

    await type(wrapper, '1250');
    await replaceWith(wrapper, '1,25');

    expect(wrapper.vm.amount).toBe('125');
    expect(field(wrapper).element.value).toBe('125');
    wrapper.unmount();
  });

  it('reads a typed comma as the decimal point, so 1,250 stays 1.250 and not 1250', async () => {
    const wrapper = await mountHost();

    await press(wrapper, '1,250');

    expect(field(wrapper).element.value).toBe('1.250');
    expect(wrapper.vm.amount).toBe('1.250');
    wrapper.unmount();
  });

  it('reads a comma from a keypad that sends no key event as the decimal point', async () => {
    const wrapper = await mountHost();

    await type(wrapper, '1,250');

    expect(field(wrapper).element.value).toBe('1.250');
    expect(wrapper.vm.amount).toBe('1.250');
    wrapper.unmount();
  });

  it.each([
    ['desktop', press],
    ['keypad', type],
  ])('ignores a second comma or a comma after a point, like a second point (%s)', async (_, keys) => {
    const wrapper = await mountHost();

    await keys(wrapper, '1,2,5');
    expect(wrapper.vm.amount).toBe('1.25');
    await keys(wrapper, ',.');
    expect(wrapper.vm.amount).toBe('1.25');
    expect(field(wrapper).element.value).toBe('1.25');
    await keys(wrapper, '0');
    expect(wrapper.vm.amount).toBe('1.250');
    wrapper.unmount();
  });

  it('starts a decimal typed as a comma with its zero', async () => {
    const wrapper = await mountHost();

    await press(wrapper, ',5');
    expect(field(wrapper).element.value).toBe('0.5');
    expect(wrapper.vm.amount).toBe('0.5');
    wrapper.unmount();
  });

  it.each([
    [1, '1.250'],
    [2, '1.250'],
    [3, '12.50'],
    [5, '1250.'],
  ])('puts a comma typed at %i in the grouped 1,250 where the user typed it: %s', async (caret, amount) => {
    const wrapper = await mountHost({ initial: '1250' });

    await press(wrapper, ',', caret);

    expect(wrapper.vm.amount).toBe(amount);
    wrapper.unmount();
  });

  it('drops a trailing point or zero fraction when the field loses focus', async () => {
    const wrapper = await mountHost();

    await type(wrapper, '5.000');
    expect(wrapper.vm.amount).toBe('5.000');
    await field(wrapper).trigger('blur');
    await flushPromises();
    expect(wrapper.vm.amount).toBe('5');
    expect(field(wrapper).element.value).toBe('5');
    wrapper.unmount();
  });
});

describe('pasting an amount', () => {
  it.each([
    ['1,25', '1.25'],
    ['0,001', '0.001'],
    [' 5,5 ', '5.5'],
    [',5', '.5'],
    ['1234,567', '1234.567'],
    ['1 234,50', '1234.50'],
    ['1,250', '12'],
    ['12,345', '12'],
    ['1,250.5', '1250.5'],
    ['12 34', '12'],
    ['12\n34', '12'],
    ['1,2,3', '12'],
    [' 1,234.50 ', '1234.50'],
    ['1,234,567', '1234567'],
    ['1\u202f234.50', '1234.50'],
    ['0.000000000000000001', '0.000000000000000001'],
  ])('accepts only unambiguous amounts when inserting %j', async (text, expected) => {
    for (const type of ['paste', 'drop'] as const) {
      const wrapper = await mountHost({ initial: '12' });

      await insert(wrapper, type, text);
      expect(wrapper.vm.amount).toBe(expected);
      if (expected === '12') expect(wrapper.vm.updates).toEqual([]);
      wrapper.unmount();
    }
  });

  it('reads 1,25 pasted over a grouped 1,250 as 1.25, not as the deleted digit it looks like', async () => {
    const wrapper = await mountHost({ initial: '1250' });

    await insert(wrapper, 'paste', '1,25');

    expect(wrapper.vm.amount).toBe('1.25');
    expect(field(wrapper).element.value).toBe('1.25');
    wrapper.unmount();
  });

  it('pastes a decimal comma into the selection, beside the field\'s own grouping', async () => {
    const wrapper = await mountHost({ initial: '1234' });

    await insert(wrapper, 'paste', ',5', [5, 5]);

    expect(wrapper.vm.amount).toBe('1234.5');
    expect(field(wrapper).element.value).toBe('1,234.5');
    wrapper.unmount();
  });

  it('refuses a pasted comma when the amount already has a point', async () => {
    const wrapper = await mountHost({ initial: '1.5' });

    await insert(wrapper, 'paste', '2,5', [3, 3]);

    expect(wrapper.vm.amount).toBe('1.5');
    expect(wrapper.vm.updates).toEqual([]);
    wrapper.unmount();
  });

  it('takes no pasted text into a read-only field', async () => {
    const wrapper = mount(SelectInput, { props: { amount: '12', readonly: true, isRotate: false }, global, attachTo: document.body });
    const event = new Event('paste', { bubbles: true, cancelable: true });

    Object.defineProperty(event, 'clipboardData', { value: { getData: () => '1,25' } });
    expect(wrapper.get('input').element.dispatchEvent(event)).toBe(false);
    expect(wrapper.emitted('update:amount')).toBeUndefined();
    wrapper.unmount();
  });

  it.each([
    ['', '1,25', '1.25'],
    ['12', '1,25', '1.25'],
    ['', '0,5', '0.5'],
    ['', '1,250', ''],
    ['1', '1,250', '1'],
    ['', ' 1,234,567.89 ', ''],
    ['', '1,250.5', ''],
    ['1234', '1,234,5', '1234'],
  ])('reads text filled in at once without a key event, from %j to %j, as %j', async (initial, text, amount) => {
    const wrapper = await mountHost({ initial });

    await replaceWith(wrapper, text);

    expect(wrapper.vm.amount).toBe(amount);
    expect(field(wrapper).element.value).toBe(formatAmountInput(amount));
    wrapper.unmount();
  });

  it.each([
    ['insertText', '1,25', '1.25'],
    ['insertText', '1,250', '1250'],
    ['insertReplacementText', '1,25', '1.25'],
    ['insertText', ',', '.'],
  ])('reads text a keyboard announces (%s %j over the selected 1,250) as entered: %s', async (inputType, text, amount) => {
    const wrapper = await mountHost({ initial: '1250' });
    const input = field(wrapper).element;

    input.setSelectionRange(0, 5);
    const event = new InputEvent('beforeinput', { inputType, data: text, bubbles: true, cancelable: true });
    if (input.dispatchEvent(event)) await replaceWith(wrapper, text);

    expect(wrapper.vm.amount).toBe(amount);
    wrapper.unmount();
  });

  it('reads a deletion the browser announces from the field text', async () => {
    const wrapper = await mountHost({ initial: '1250' });
    const input = field(wrapper).element;

    input.setSelectionRange(5, 5);
    input.dispatchEvent(new InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true, cancelable: true }));
    await replaceWith(wrapper, '1,25');

    expect(wrapper.vm.amount).toBe('125');
    wrapper.unmount();
  });

  it('keeps reading its own grouping as grouping while the amount is edited', async () => {
    const wrapper = await mountHost({ initial: '1234567.8' });

    expect(field(wrapper).element.value).toBe('1,234,567.8');
    await type(wrapper, '9');
    expect(wrapper.vm.amount).toBe('1234567.89');
    expect(field(wrapper).element.value).toBe('1,234,567.89');
    await replaceWith(wrapper, '1,234,57.89');
    expect(wrapper.vm.amount).toBe('123457.89');
    expect(field(wrapper).element.value).toBe('123,457.89');
    wrapper.unmount();
  });

  it.each(['abc', '1e5', '-5', '0x10', '1.2.3', '1.234,56'])(
    'refuses %s and shows the kept amount again, without an update that would clear Max',
    async (text) => {
      const wrapper = await mountHost({ initial: '12' });

      await replaceWith(wrapper, text);

      expect(wrapper.vm.amount).toBe('12');
      expect(wrapper.vm.updates).toEqual([]);
      expect(field(wrapper).element.value).toBe('12');
      wrapper.unmount();
    }
  );
});

describe('pasting an amount grouped by commas', () => {
  // Amounts copied from a statement or another app. Commas before a point, or more than one group, can only be
  // grouping: no decimal-comma amount is written so.
  it.each([
    ['1,250.50', '1250.50', '1,250.50'],
    ['12,345.6', '12345.6', '12,345.6'],
    ['1,234,567.89', '1234567.89', '1,234,567.89'],
    ['1,234,567', '1234567', '1,234,567'],
    ['999,999,999', '999999999', '999,999,999'],
    ['1,000,000.5', '1000000.5', '1,000,000.5'],
    ['1,250.', '1250.', '1,250.'],
    [' 1,250.50\n', '1250.50', '1,250.50'],
  ])('reads the commas of %j as grouping: the amount is %s, shown as %s', async (text, amount, shown) => {
    for (const type of ['paste', 'drop'] as const) {
      const wrapper = await mountHost({ initial: '12' });

      await insert(wrapper, type, text);
      expect(wrapper.vm.amount).toBe(amount);
      expect(field(wrapper).element.value).toBe(shown);
      wrapper.unmount();
    }
  });

  it.each([
    ['1250', [0, 5], '1,234,567.89', '1234567.89', '1,234,567.89'],
    ['1250.5', [0, 5], '1,234,567', '1234567.5', '1,234,567.5'],
    ['5', [1, 1], '1,000,000', '51000000', '51,000,000'],
    ['0.5', [0, 1], '1,234,567', '1234567.5', '1,234,567.5'],
  ])('pastes into the selection of %s at %j the grouped %j: %s, shown as %s', async (initial, selection, text, amount, shown) => {
    const wrapper = await mountHost({ initial });

    await insert(wrapper, 'paste', text, selection as [number, number]);
    expect(wrapper.vm.amount).toBe(amount);
    expect(field(wrapper).element.value).toBe(shown);
    wrapper.unmount();
  });

  // A lone thousands group is 1250 in English and 1.250 with a decimal comma. Other text with a comma and a point,
  // or with groups not of three digits, is not an amount the field can read either way.
  it.each([
    '1,250',
    '12,345',
    '1.234,56',
    '1,234.5,6',
    '1,2345.5',
    '1234,567.5',
    '1,234,5',
    '1,23,456',
    '01,234.5',
    '0,250.5',
    ',250.5',
    '1,250.5.0',
    '1, 250.5',
  ])('still refuses %j pasted, pasted over a selection or dropped', async (text) => {
    for (const [type, selection] of [['paste', undefined], ['paste', [1, 1]], ['drop', undefined]] as const) {
      const wrapper = await mountHost({ initial: '12' });

      await insert(wrapper, type, text, selection as [number, number] | undefined);
      expect(wrapper.vm.amount).toBe('12');
      expect(wrapper.vm.updates).toEqual([]);
      expect(field(wrapper).element.value).toBe('12');
      wrapper.unmount();
    }
  });

  it.each([
    ['1250.5', [0, 5], '1,250', '1250.5'],
    ['1250.5', [0, 5], '1,250.75', '1250.5'],
    ['5.', [2, 2], '1,234,567', '5.'],
  ])('refuses grouped text that leaves no amount in the selection of %s at %j: %j keeps %s', async (initial, selection, text, amount) => {
    const wrapper = await mountHost({ initial });

    await insert(wrapper, 'paste', text, selection as [number, number]);
    expect(wrapper.vm.amount).toBe(amount);
    expect(wrapper.vm.updates).toEqual([]);
    wrapper.unmount();
  });

  it.each([
    ['1,2345', '1.2345'],
    ['1234,567', '1234.567'],
    ['0,5', '0.5'],
  ])('keeps reading one comma not followed by a thousands group as the decimal point: %j is %s', async (text, amount) => {
    for (const type of ['paste', 'drop'] as const) {
      const wrapper = await mountHost({ initial: '12' });

      await insert(wrapper, type, text);
      expect(wrapper.vm.amount).toBe(amount);
      wrapper.unmount();
    }
  });

  it('still refuses grouped text a keyboard announces or fills in, as typed text', async () => {
    const wrapper = await mountHost({ initial: '12' });

    await replaceWith(wrapper, '1,250.50');
    expect(wrapper.vm.amount).toBe('12');

    const input = field(wrapper).element;

    input.setSelectionRange(0, 2);
    input.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: '1,234,567', bubbles: true, cancelable: true }));
    await replaceWith(wrapper, '1,234,567');
    expect(wrapper.vm.amount).toBe('12');
    expect(wrapper.vm.updates).toEqual([]);
    wrapper.unmount();
  });
});

describe('copying the field', () => {
  it('copies and drags its own grouped text as the plain amount, which pastes back as the same amount', async () => {
    const wrapper = await mountHost({ initial: '1250.5' });

    expect(takeOut(wrapper, 'copy', [0, 7])).toEqual({ notCancelled: false, text: '1250.5' });
    expect(takeOut(wrapper, 'dragstart', [0, 5])).toEqual({ notCancelled: true, text: '1250' });
    expect(takeOut(wrapper, 'copy', [2, 7])).toEqual({ notCancelled: true, text: undefined });

    const other = await mountHost({ initial: '7' });

    await insert(other, 'paste', '1250.5');
    expect(other.vm.amount).toBe('1250.5');
    wrapper.unmount();
    other.unmount();
  });

  it('cuts its own grouped text as the plain amount and removes it', async () => {
    const wrapper = await mountHost({ initial: '1250' });

    expect(takeOut(wrapper, 'cut', [0, 5])).toEqual({ notCancelled: false, text: '1250' });
    await flushPromises();
    expect(wrapper.vm.amount).toBe('');
    expect(field(wrapper).element.value).toBe('');
    wrapper.unmount();
  });
});

describe('amounts a form sets (Max, a quote)', () => {
  it.each([
    ['0.001', '0.001'],
    ['12', '12'],
    ['12.0', '12.0'],
    ['1234567.123456789123', '1,234,567.123456789123'],
  ])('shows %s as %s', async (amount, shown) => {
    const wrapper = await mountHost({ initial: amount });

    expect(field(wrapper).element.value).toBe(shown);
    wrapper.unmount();
  });

  it('shows the plain amount where the form asks for it', async () => {
    const wrapper = await mountHost({ initial: '1234.5', showOriginValue: true });

    expect(field(wrapper).element.value).toBe('1234.5');
    wrapper.unmount();
  });
});

describe('amount text helpers', () => {
  it.each([
    ['', ''],
    ['0', '0'],
    ['007', '7'],
    ['00.5', '0.5'],
    ['.', '0.'],
    ['5.', '5.'],
    ['1234', '1,234'],
    ['1234567.0100', '1,234,567.0100'],
  ])('formats %s as %s', (amount, shown) => {
    expect(formatAmountInput(amount)).toBe(shown);
  });

  it('keeps the previous amount for text that is not a plain decimal', () => {
    expect(readAmountInput('1,2,3', '1')).toBe('1');
    expect(readAmountInput('12.5', '1')).toBe('12.5');
    expect(readAmountInput('', '5')).toBe('');
    expect(readAmountInput('1,000.5,0', '7')).toBe('7');
    expect(readAmountInput('NaN', '7')).toBe('7');
  });

  it('reads a comma the field did not show as the decimal point, and its own as grouping', () => {
    expect(readAmountInput('1,25', '')).toBe('1.25');
    expect(readAmountInput('1,25', '1250')).toBe('125');
    expect(readAmountInput('1,2350', '1250')).toBe('12350');
    expect(readAmountInput('1,250,', '1250')).toBe('1250.');
    expect(readAmountInput('1.5,', '1.5')).toBe('1.5');
    expect(readAmountInput('1,250', '1250', '1250')).toBe('1.250');
    expect(readAmountInput('1,234,567', '1234567')).toBe('1234567');
  });

  it('reads an edit with the entered text known', () => {
    expect(readAmountEdit('', '1,25', '', '9')).toBe('1.25');
    expect(readAmountEdit('1,234', ',5', '', '9')).toBe('1234.5');
    expect(readAmountEdit('', '1,250', '', '9')).toBe('9');
    expect(readAmountEdit('', '1,2,3', '', '9')).toBe('9');
    expect(readAmountEdit('', '1,2.3', '', '9')).toBe('9');
    expect(readAmountEdit('1.', ',', '', '9')).toBe('9');
    expect(readAmountEdit('1,2', '5', '0', '9')).toBe('1250');
  });

  it('reads inserted text with commas that can only be grouping as grouped', () => {
    expect(readAmountInsertion('', '1,250.50', '', '9')).toBe('1250.50');
    expect(readAmountInsertion('', ' 1,234,567 ', '', '9')).toBe('1234567');
    expect(readAmountInsertion('1', '2,000.5', '', '9')).toBe('12000.5');
    expect(readAmountInsertion('5.', '1,234,567', '', '9')).toBe('9');
    expect(readAmountInsertion('', '1,25', '', '9')).toBe('1.25');
    expect(readAmountInsertion('', '1,250', '', '9')).toBe('9');
    expect(readAmountInsertion('', '1,2345.5', '', '9')).toBe('9');
  });

  it.each([
    ['1,25', true],
    ['1,250', false],
    ['1,250.5', true],
    ['1,234,567', true],
    ['12,345.6', true],
    ['1,234,567.89', true],
    ['1,250.', true],
    ['12,345', false],
    ['1,2345.5', false],
    ['1234,567.5', false],
    ['1,234.5,6', false],
    ['1,234,5', false],
    ['01,234.5', false],
    ['1.234,56', false],
    ['0,250', true],
    ['1234,567', true],
    ['1 234,5', true],
    ['1\u00a0234\u00a0567,25', true],
    [',', true],
    ['', false],
  ])('guards inserted text %j: %s', (text, accepted) => {
    expect(isAmountInsertionText(text)).toBe(accepted);
  });
});
