import { chrome } from '@extension-base/utils/crossenv';
import { extensionPreferenceStore, installVisualEffects } from '@/appearance/visualEffects';
import { prepareExtensionWorker } from '@/bootstrap/extensionWorker';
import { startWallet } from '@/bootstrap/startup';
import { IS_SIDE_PANEL } from '@/consts/globalClient';
import { markSidePanelWorking } from '@/extension/toolbarSurface';
import { openBackgroundPort } from '@/extension/messaging/backgroundPort';
import { IS_EXTENSION_SMOKE } from '@/consts/global';
import { startLaunch } from '@/feel/launchOverlay';
import '@/styles/fw-tokens.scss';
import '@/styles/fw-fonts.scss';
import '@/styles/_fw-effects.scss';
import './popup.scss';

// Before mount: the effects tier and contrast are on <html> from the synchronous mirror of the stored choice.
installVisualEffects({ store: extensionPreferenceStore(chrome) });
// Before the wallet loads, so a toolbar click waiting to fall back to the popup sees that the panel opened.
if (IS_SIDE_PANEL) markSidePanelWorking(chrome).catch(() => undefined);
const started = startWallet(() => import('@/bootstrap/mountApp'), async () => {
  const { background } = chrome.runtime.getManifest();
  if (background && 'service_worker' in background) await prepareExtensionWorker(background.service_worker);
  // Start a sleeping worker while loading the wallet, only after checking its registration.
  openBackgroundPort();
});
// The Yatagarasu's Ignite over the first wallet view of the session, then the dive into the wallet (src/feel).
startLaunch({ api: chrome, ready: started, harnessBuild: IS_EXTENSION_SMOKE });
