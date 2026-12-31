import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import NodeItem from '@/screens/accounts/NodeItem.vue';

const shown = (url: string, isCustomNode: boolean) => {
  const wrapper = mount(NodeItem, {
    props: { name: 'My node', url, isCustomNode },
    global: { stubs: { CircleButton: true } },
  });
  const text = wrapper.get('[data-testid="nodeUrl"]').text();

  // Nothing else in the row may carry what the text leaves out.
  if (text !== url) expect(wrapper.html()).not.toContain(url);

  return text;
};

describe('the list of an account’s nodes', () => {
  it.each([
    ['https://mainnet.infura.io/v3/0123456789abcdef', 'https://mainnet.infura.io/…'],
    ['wss://eth-mainnet.g.alchemy.com/v2/KEY?team=1', 'wss://eth-mainnet.g.alchemy.com/…'],
    ['https://node.example/?api-key=KEY', 'https://node.example/…'],
    ['https://node.example#KEY', 'https://node.example/…'],
    ['wss://user:KEY@node.example:8546', 'wss://node.example:8546/…'],
    ['https://KEY@node.example/', 'https://node.example/…'],
    ['https://not a url/KEY', '…'],
  ])('leaves the key out of %s', (url, label) => {
    expect(shown(url, true)).toBe(label);
  });

  it.each([
    ['https://node.example', 'https://node.example'],
    ['wss://127.0.0.1:9944/', 'wss://127.0.0.1:9944'],
  ])('shows all of a custom node that has nothing to hide: %s', (url, label) => {
    expect(shown(url, true)).toBe(label);
  });

  it('shows all of a node from the wallet’s own list', () => {
    expect(shown('wss://ksm-rpc.stakeworld.io/assethub', false)).toBe('wss://ksm-rpc.stakeworld.io/assethub');
  });
});
