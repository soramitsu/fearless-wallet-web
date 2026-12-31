import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQRMatrix, createQRPath, isCleared, QR_GLOW, QR_LAYOUT } from '@/util/qrCode';

const sora = 'cnVkoGs3rEMqLqY27c2nfVXJRGdzNJk2ns78DcqtppaSRe8qm';
const payloads = [
  '1BoatSLRHtKNngkdXEeobR76b53LETtpyT',
  '0x1234567890abcdef1234567890abcdef12345678',
  sora,
  `substrate:${sora}:0x${'bc'.repeat(32)}:財布: savings 🦅:0x02000c${'0'.repeat(58)}:12.5`,
];

type Box = { left: number; top: number; right: number; bottom: number };
/** The square around each shape of the path: its corners are cut, its sides are not. */
const boxes = (path: string): Box[] =>
  path.split('Z').filter(Boolean).map((shape) => {
    const [, x, y] = shape.match(/^M([\d.]+) ([\d.]+)/)!.map(Number);
    const ends = [...shape.matchAll(/A[\d.]+ [\d.]+ 0 0 1 ([\d.]+) ([\d.]+)/g)].map(([, a, b]) => [Number(a), Number(b)]);
    const columns = [x, ...ends.map(([a]) => a), ...[...shape.matchAll(/H([\d.]+)/g)].map(([, a]) => Number(a))];
    const rows = [y, ...ends.map(([, b]) => b), ...[...shape.matchAll(/V([\d.]+)/g)].map(([, b]) => Number(b))];
    return { left: Math.min(...columns), right: Math.max(...columns), top: Math.min(...rows), bottom: Math.max(...rows) };
  });
const isInked = (shapes: Box[], x: number, y: number) =>
  shapes.filter(({ left, right, top, bottom }) => x > left && x < right && y > top && y < bottom).length % 2 === 1;

describe('branded QR code', () => {
  it('keeps every module in its place outside the round clearing', () => {
    for (const payload of payloads) {
      const matrix = createQRMatrix(payload);
      const shapes = boxes(createQRPath(matrix, true));
      const wrong: string[] = [];
      let cleared = 0;
      for (let row = 0; row < matrix.size; row++) {
        for (let column = 0; column < matrix.size; column++) {
          const isGap = isCleared(matrix.size, column, row);
          if (isGap) cleared++;
          if (isInked(shapes, column + 0.5, row + 0.5) !== (!isGap && matrix.isDark(column, row))) wrong.push(`${column},${row}`);
        }
      }
      expect(wrong).toEqual([]);
      // Level M restores about 15 %; the badge must stay far below that.
      expect(cleared / matrix.size ** 2).toBeLessThan(0.06);
    }
  });

  it('draws the whole code when there is no badge', () => {
    const matrix = createQRMatrix(sora);
    const shapes = boxes(createQRPath(matrix, false));
    const middle = Math.floor(matrix.size / 2);
    for (let column = middle - 3; column <= middle + 3; column++) {
      expect(isInked(shapes, column + 0.5, middle + 0.5)).toBe(matrix.isDark(column, middle));
    }
  });

  it('clears a round, centred space for the badge', () => {
    for (let size = 21; size <= 97; size += 4) {
      const line = Array.from({ length: size }, (_, index) => index);
      const middle = Math.floor(size / 2);
      const across = line.filter((column) => isCleared(size, column, middle));
      expect(line.filter((row) => isCleared(size, middle, row))).toEqual(across);
      expect(across[0]).toBe(size - 1 - across[across.length - 1]);
      if (across.length >= 7) expect(isCleared(size, across[0], across[0])).toBe(false);
    }
  });

  it('uses only colours that are far darker than the white field', () => {
    for (const [, color] of QR_GLOW) {
      const [red, green, blue] = [1, 3, 5]
        .map((at) => parseInt(color.slice(at, at + 2), 16) / 255)
        .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
      expect(1.05 / (0.2126 * red + 0.7152 * green + 0.0722 * blue + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('QR code picture', () => {
  const context = {
    fillRect: vi.fn(), setTransform: vi.fn(), fill: vi.fn(), drawImage: vi.fn(),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
  };
  const decode = vi.fn();
  const png = 'data:image/png;base64,code';
  let sides: number[];

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    sides = [];
    decode.mockResolvedValue(undefined);
    vi.stubGlobal('Path2D', class { constructor(readonly path: string) {} });
    vi.stubGlobal('Image', class { src = ''; decode = decode; });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement) {
      sides.push(this.width, this.height);
      return png;
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('draws sharp whole-pixel modules, the quiet zone and the badge into one picture', async () => {
    const { drawQRCode } = await import('@/util/qrCode');
    expect(await drawQRCode(sora, { width: 200, showLogo: true })).toBe(png);
    const { size } = createQRMatrix(sora);
    const modules = size + 2 * QR_LAYOUT.quietZone;
    const unit = Math.ceil(600 / modules);
    expect(sides).toEqual([unit * modules, unit * modules]);
    expect(context.fillRect).toHaveBeenCalledWith(0, 0, unit * modules, unit * modules);
    expect(context.setTransform).toHaveBeenCalledWith(unit, 0, 0, unit, unit * 4, unit * 4);
    expect(context.fill).toHaveBeenCalledWith({ path: createQRPath(createQRMatrix(sora), true) }, 'evenodd');
    const [art, x, y, width, height] = context.drawImage.mock.calls[0];
    expect(decodeURIComponent(art.src)).toMatch(/^data:image\/svg\+xml,<svg width="512" height="512" /);
    expect([x + width / 2, y + height / 2, width]).toEqual([size / 2, size / 2, size * QR_LAYOUT.badgeDiameter]);
  });

  it('draws the whole code when the badge cannot load, and tries it again next time', async () => {
    const { drawQRCode } = await import('@/util/qrCode');
    decode.mockRejectedValueOnce(new Error('no artwork'));
    expect(await drawQRCode(sora, { width: 200, showLogo: true })).toBe(png);
    expect(context.drawImage).not.toHaveBeenCalled();
    expect(context.fill).toHaveBeenCalledWith({ path: createQRPath(createQRMatrix(sora), false) }, 'evenodd');
    await drawQRCode(sora, { width: 200, showLogo: true });
    expect(context.drawImage).toHaveBeenCalledOnce();
  });

  it('reports a browser that cannot draw', async () => {
    const { drawQRCode } = await import('@/util/qrCode');
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
    await expect(drawQRCode(sora, { width: 200, showLogo: false })).rejects.toThrow('cannot draw');
  });
});
