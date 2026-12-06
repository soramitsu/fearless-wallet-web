/* global Buffer, console */
// HASHI screenshots for the DevTools-protocol extension smoke (`solana-extension-smoke.mjs --hashi-screenshots`).
//
// Opens the seeded wallet's popup at 561 x 600, offline, and walks the HASHI bridge screen: the Cross-chain entry, the
// SORA → Ethereum form with a quote and its confirmation, a transfer ready to claim, and Ethereum → SORA. The popup's
// `pri(hashi.*)` messages are answered from public fixtures in this tab only, so the screens show realistic values
// without a network; nothing is signed or sent. Each capture records whether the page overflows the popup.
import fs from 'node:fs/promises';
import path from 'node:path';
import { APP, POPUP_HEIGHT, POPUP_WIDTH, servePopupOffline } from './extension-smoke-portfolio.mjs';
import { encodeAddress } from '@polkadot/util-crypto';

const XOR = '0x0200000000000000000000000000000000000000000000000000000000000000';
const DAI = '0x0200060000000000000000000000000000000000000000000000000000000000';
const PSWAP = '0x0200050000000000000000000000000000000000000000000000000000000000';
const ETHEREUM = '0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A';

const asset = (assetId, symbol, name, kind, balance, tokenAddress = null) => ({
  assetId,
  kind,
  soraPrecision: 18,
  tokenAddress,
  ethereumPrecision: 18,
  symbol,
  name,
  balance,
  balancePrecision: 18,
});

const fixtures = (soraAddress) => ({
  assets: {
    'sora-to-ethereum': [
      asset(DAI, 'DAI', 'Dai', 'Sidechain', '25000000000000000000', '0x6b175474e89094c44da98b954eedeac495271d0f'),
      asset(PSWAP, 'PSWAP', 'Polkaswap', 'Thischain', '1520000000000000000000'),
      asset(XOR, 'XOR', 'SORA', 'Thischain', '128450000000000000000'),
    ],
    'ethereum-to-sora': [asset(XOR, 'XOR', 'SORA', 'Thischain', '40000000000000000000', '0x40fd72257597aa14c7231a7b1aaa29fce868f677')],
  },
  quote: {
    ok: true,
    errors: [],
    direction: 'sora-to-ethereum',
    asset: asset(XOR, 'XOR', 'SORA', 'Thischain', '128450000000000000000'),
    soraAddress,
    ethereumAddress: ETHEREUM,
    soraAmount: '100000000000000000000',
    ethereumAmount: '100000000000000000000',
    soraFee: '1000016025897073261',
    ethereumFee: '30287926280000',
  },
  transfers: [
    {
      id: 'hashi-fixture-ready',
      direction: 'sora-to-ethereum',
      status: 'ready-to-claim',
      assetId: XOR,
      symbol: 'XOR',
      soraAmount: '100000000000000000000',
      ethereumAmount: '100000000000000000000',
      soraPrecision: 18,
      ethereumPrecision: 18,
      soraAddress,
      ethereumAddress: ETHEREUM,
      createdAt: Date.UTC(2026, 10, 24, 19, 2),
      updatedAt: Date.UTC(2026, 10, 24, 19, 8),
      soraTxHash: '0x3e025623cc54b7c47dd274b74463b75f7a0b22eca24725adcbd45808a9a632fa',
      requestHash: '0x9bfb2285a55a6e545d6aa993e5306698250bf16b5f929f63b29e75ff5666c9f6',
    },
    {
      id: 'hashi-fixture-incoming',
      direction: 'ethereum-to-sora',
      status: 'complete',
      assetId: DAI,
      symbol: 'DAI',
      soraAmount: '74946640923824807112',
      ethereumAmount: '74946640923824807112',
      soraPrecision: 18,
      ethereumPrecision: 18,
      soraAddress,
      ethereumAddress: ETHEREUM,
      createdAt: Date.UTC(2026, 10, 24, 16, 58),
      updatedAt: Date.UTC(2026, 10, 24, 17, 20),
      ethTxHash: '0x226f4c925c56b2549908bb95b86dffcef8c3ef93ec787a5f452a029d913545d4',
      requestHash: '0x226f4c925c56b2549908bb95b86dffcef8c3ef93ec787a5f452a029d913545d4',
    },
  ],
  continueQuote: { ok: true, errors: [], ethereumFee: '35145511536000', ethBalance: '12000000000000000' },
});

/** Answers this tab's HASHI messages from the fixtures; every other message reaches the real test worker. */
const intercept = (data) => `(() => {
  const fixtures = ${JSON.stringify(data)};
  window.__hashiRequests = [];
  const originalConnect = chrome.runtime.connect.bind(chrome.runtime);
  chrome.runtime.connect = (...args) => {
    const port = originalConnect(...args);
    const post = port.postMessage.bind(port);
    const add = port.onMessage.addListener.bind(port.onMessage);
    const listeners = new Set();
    port.onMessage.addListener = (listener) => { listeners.add(listener); add(listener); };
    port.postMessage = (message) => {
      if (typeof message.message !== 'string' || !message.message.startsWith('pri(hashi.')) return post(message);
      window.__hashiRequests.push({ message: message.message, request: message.request });
      const reply = (response) => queueMicrotask(() => { for (const listener of listeners) listener({ id: message.id, response }); });
      switch (message.message) {
        case 'pri(hashi.assets)':
          return reply({ assets: fixtures.assets[message.request.direction] ?? [], soraAddress: fixtures.quote.soraAddress, ethereumAddress: fixtures.quote.ethereumAddress });
        case 'pri(hashi.quote)':
          return reply({ ...fixtures.quote, direction: message.request.direction });
        case 'pri(hashi.transfers)':
          return reply({ records: fixtures.transfers });
        case 'pri(hashi.continueQuote)':
          return reply(fixtures.continueQuote);
        default:
          return reply({ ok: false, errors: ['hashi_disabled'] });
      }
    };
    return port;
  };
})()`;

export async function captureHashiScreenshots({
  cdp,
  extensionId,
  controlSession,
  outputDir,
  password,
  walletAddress,
  helpers: { evaluate, waitForExpression, extensionSend, sleep },
}) {
  await extensionSend(cdp, controlSession, 'pri(onboarding.setComplete)', null);
  await extensionSend(cdp, controlSession, 'pri(accounts.update.current)', { address: walletAddress, walletEcosystem: 'substrate' });

  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { flatten: true, targetId });
  const shots = [];
  const results = [];

  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: POPUP_WIDTH, height: POPUP_HEIGHT, deviceScaleFactor: 2, mobile: false }, sessionId);
  // The background answers with the SORA form of the wallet's address (SS58 prefix 69), as the fixture does.
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: intercept(fixtures(encodeAddress(walletAddress, 69))) }, sessionId);
  const stopServing = await servePopupOffline(cdp, sessionId);

  const waitFor = (selector, label) => waitForExpression(cdp, sessionId, `Boolean(document.querySelector(${JSON.stringify(selector)}))`, label);
  const click = (selector) =>
    evaluate(cdp, sessionId, `(() => {
      const element = [...document.querySelectorAll(${JSON.stringify(selector)})].find((candidate) => { const box = candidate.getBoundingClientRect(); return box.width > 0 && box.height > 0; });
      if (!element) throw new Error('Not on screen: ' + ${JSON.stringify(selector)});
      element.scrollIntoView({ block: 'center' });
      // An FButton keeps its attributes on a wrapper; the click belongs to the button inside it.
      (element.matches('button, a, select') ? element : element.querySelector('button') ?? element).click();
      return true;
    })()`);
  const capture = async (name, description, scrollTo) => {
    await cdp.send('Page.bringToFront', {}, sessionId);
    if (scrollTo) {
      await evaluate(cdp, sessionId, `(() => { document.querySelector(${JSON.stringify(scrollTo)})?.scrollIntoView({ block: 'start' }); return true; })()`);
    }
    await sleep(450);
    const layout = await evaluate(cdp, sessionId, `(() => ({
      pageWidth: document.documentElement.scrollWidth,
      viewportWidth: innerWidth,
      overflowing: [...document.querySelectorAll('[data-testid="hashiBridge"] *, [data-testid="crossChainHashiEntry"] *')]
        .filter((element) => { const box = element.getBoundingClientRect(); return box.width > 0 && box.right > innerWidth + 1; })
        .map((element) => element.className || element.tagName).slice(0, 5),
      text: (document.querySelector('[data-testid="hashiBridge"]') ?? document.querySelector('[data-testid="crossChainHashiEntry"]'))?.innerText.slice(0, 600) ?? '',
    }))()`);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
    const file = path.join(outputDir, `${name}.png`);

    await fs.writeFile(file, Buffer.from(data, 'base64'));
    shots.push({ file, description });
    results.push({ name, ...layout });
    if (layout.pageWidth > layout.viewportWidth || layout.overflowing.length) {
      throw new Error(`${name} overflows the ${layout.viewportWidth}px popup: ${JSON.stringify(layout)}`);
    }
    console.info(`[extension-smoke] HASHI screenshot ${file}`);
  };

  try {
    await fs.mkdir(outputDir, { recursive: true });
    await cdp.send('Page.navigate', { url: `chrome-extension://${extensionId}/popup.html` }, sessionId);
    await waitForExpression(cdp, sessionId, `Boolean(${APP})`, 'popup Vue app');
    const onUnlock = await evaluate(cdp, sessionId, `${APP}.router.currentRoute.value.name === 'Unlock'`).catch(() => false);
    if (onUnlock) await extensionSend(cdp, controlSession, 'pri(keyring.unlock)', { password });
    await waitForExpression(cdp, sessionId, `${APP}.pinia._s.get('accounts').selectedWallet.address !== ''`, 'the wallet on screen');

    await evaluate(cdp, sessionId, `${APP}.router.replace({ name: 'CrossChain' }).then(() => true)`);
    await waitFor('[data-testid="crossChainHashiEntry"]', 'the HASHI entry on Cross-chain');
    await capture('01-cross-chain-entry', 'Cross-chain offers the HASHI bridge for SORA ↔ Ethereum');

    await click('[data-testid="crossChainOpenHashi"]');
    await waitFor('[data-testid="hashiBridge"]', 'the HASHI screen');
    await waitForExpression(cdp, sessionId, `document.querySelectorAll('[data-testid="hashiAsset"] option').length === 4`, 'the HASHI tokens');
    await waitFor('[data-testid="hashiTransfer-ready-to-claim"]', 'the HASHI transfers');
    await capture('02-hashi-form', 'SORA → Ethereum: the tokens this wallet holds on SORA');

    await evaluate(cdp, sessionId, `(() => {
      const select = document.querySelector('[data-testid="hashiAsset"]');
      select.value = ${JSON.stringify(XOR)};
      select.dispatchEvent(new Event('change'));
      return true;
    })()`);
    await waitFor('[data-testid="hashiAmount"]', 'the amount field');
    await evaluate(cdp, sessionId, `(() => { const input = document.querySelector('[data-testid="hashiAmount"]'); input.focus(); return true; })()`);
    await cdp.send('Input.insertText', { text: '100' }, sessionId);
    await waitFor('[data-testid="hashiQuote"]', 'the HASHI quote');
    await capture('03-hashi-quote', 'The quote: what Ethereum receives, the SORA fee, the largest claim fee and the time', '[data-testid="hashiAsset"]');

    await click('[data-testid="hashiReview"]');
    await waitFor('[data-testid="hashiConfirm"]', 'the confirmation');
    await capture('04-hashi-confirm', 'The confirmation before anything is signed', '[data-testid="hashiQuote"]');

    await click('[data-testid="hashiContinue-hashi-fixture-ready"]');
    await waitFor('[data-testid="hashiContinueConfirm-hashi-fixture-ready"]', 'the claim fee');
    await capture('05-hashi-claim', 'A transfer the bridge signed: claim on Ethereum for at most the quoted fee', '[data-testid="hashiTransfers"]');

    await click('[data-testid="hashiDirection-ethereum-to-sora"]');
    await waitForExpression(cdp, sessionId, `document.querySelectorAll('[data-testid="hashiAsset"] option').length === 2`, 'the Ethereum tokens');
    await capture('06-hashi-ethereum-to-sora', 'Ethereum → SORA: the HASHI tokens this wallet holds on Ethereum');

    const requests = await evaluate(cdp, sessionId, 'window.__hashiRequests');

    await fs.writeFile(path.join(outputDir, 'results.json'), `${JSON.stringify({ results, requests }, null, 2)}\n`);

    return { shots, results, requests };
  } finally {
    stopServing();
    await cdp.send('Target.closeTarget', { targetId }).catch(() => undefined);
  }
}
