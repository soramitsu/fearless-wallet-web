import { createIrohaSdkBinding } from '@/util/irohaSdkBrowserBinding';

// Browser replacement for `@iroha/iroha-js-dm5/dist/native.js`: see irohaSdkBrowserBinding.ts.
const binding = createIrohaSdkBinding(5);

export function getNativeBinding(): typeof binding {
  return binding;
}
