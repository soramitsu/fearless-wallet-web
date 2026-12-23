import { mount } from '@vue/test-utils';
import { createI18n } from 'vue-i18n';
import NexusKeyChoice from '@/screens/addWallet/NexusKeyChoice.vue';
import { nexusKeyMessages } from '@/locales/nexusKeyMessages';
import { allowsNexusKey } from '@/util/nexusKey';

function chooser() {
  const wrapper = mount(NexusKeyChoice, {
    props: { modelValue: 'ed25519' },
    global: {
      plugins: [createI18n({ legacy: false, locale: 'en-EN', messages: {
        'en-EN': { ...nexusKeyMessages['en-EN'], common: { close: 'Close' } },
      } })],
      stubs: { Icon: true },
    },
  });
  const dialog = wrapper.get('dialog').element as HTMLDialogElement;
  dialog.showModal = () => dialog.setAttribute('open', '');
  dialog.close = () => dialog.removeAttribute('open');
  return wrapper;
}

describe('Nexus key choice', () => {
  it('explains all four options, resets cancelled edits and requires consent for each offline key', async () => {
    const wrapper = chooser();
    const trigger = wrapper.get('[data-testid="nexusKeyChoice"]');
    const apply = wrapper.get('[data-testid="applyNexusKey"]');
    const confirm = () => wrapper.get('[data-testid="confirmNexusRisk"]');
    await trigger.trigger('click');
    expect(wrapper.findAll('[type="radio"]')).toHaveLength(4);
    expect(wrapper.text()).toContain('3309 B');
    expect(wrapper.text()).toContain('4627 B');
    await wrapper.get('[value="secp256k1"]').setValue();
    await wrapper.get('[aria-label="Close"]').trigger('click');
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    await trigger.trigger('click');
    expect(wrapper.get('input:checked').attributes('value')).toBe('ed25519');
    await wrapper.get('[value="ml-dsa"]').setValue();
    expect(apply.attributes('disabled')).toBeDefined();
    expect(wrapper.text()).toContain('Do not deposit');
    await confirm().setValue(true);
    expect(apply.attributes('disabled')).toBeUndefined();
    await wrapper.get('[value="ml-dsa-87"]').setValue();
    expect(apply.attributes('disabled')).toBeDefined();
    await confirm().setValue(true);
    await apply.trigger('click');
    expect(wrapper.emitted('update:modelValue')).toEqual([['ml-dsa-87']]);
    await wrapper.setProps({ modelValue: 'ml-dsa-87', restoring: true });
    expect(trigger.text()).toContain('ML-DSA-87');
    expect(wrapper.get('.hint').text()).toContain('original algorithm');
    wrapper.unmount();
  });

  it('requires a matching curve and signing policy on the specific network', () => {
    const caps = { crypto: { sm: { allowed_signing: ['ed25519', 'secp256k1', 'ml-dsa-87'] },
      curves: { allowed_curve_ids: [1, 4, 2] } } };
    expect(allowsNexusKey(caps, 'ed25519')).toBe(true);
    expect(allowsNexusKey(caps, 'secp256k1')).toBe(true);
    expect(allowsNexusKey(caps, 'ml-dsa')).toBe(false);
    expect(allowsNexusKey(caps, 'ml-dsa-87')).toBe(false);
    expect(allowsNexusKey({}, 'ed25519')).toBe(false);
  });
});
