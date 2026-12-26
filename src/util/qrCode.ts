import QRCode from 'qrcode';
import badgeArt from '@/assets/brand/crest-badge-small.svg?raw';

/**
 * Draws the wallet's QR codes as on iPhone: dark modules joined into round shapes on a white field, lit from the
 * brand badge in the middle. Scanners read the centre of each module and the contrast to the field, so every module
 * keeps its place and size, every colour is far darker than the field, and the quiet zone is part of the image.
 */
export const QR_LAYOUT = {
  /** Light modules around the code, the width the QR standard asks for. */
  quietZone: 4,
  /** The badge's diameter as a part of the code's side. */
  badgeDiameter: 0.18,
  /** White between the badge and the nearest module, in modules. */
  badgeGap: 0.6,
  /** A free corner of a module. Half a module would make full circles, which lose more ink and scan worse. */
  moduleRadius: 0.35,
  finderSize: 7,
  /** The corner eyes from the outside in, each shape one module inside the last: ring, hole, pupil. */
  finderRadii: [2, 1.2, 0.9],
} as const;

/** The badge's own light on the code: pink next to it, through its plum, to ink at the corners. */
export const QR_GLOW = [
  [0.32, '#D6006A'],
  [0.66, '#4A1160'],
  [1, '#120A2E'],
] as const;

const FIELD = '#FFFFFF';
/** Image pixels for each CSS pixel: sharp on every display, and in a saved picture. */
const PIXEL_RATIO = 3;

export type QRMatrix = {
  size: number;
  /** Outside the code everything is light, as in the quiet zone. */
  isDark: (column: number, row: number) => boolean;
};

/**
 * Level M restores about 15 % of the code and the badge takes about 5 %. Its modules are larger than those of the
 * higher levels, so long codes read from further away.
 */
export const createQRMatrix = (payload: string): QRMatrix => {
  const { modules } = QRCode.create(payload, { errorCorrectionLevel: 'M' });
  const { size } = modules;

  return {
    size,
    isDark: (column, row) => column >= 0 && row >= 0 && column < size && row < size && Boolean(modules.get(row, column)),
  };
};

/** The three 7×7 corner squares that scanners look for first. */
const isFinder = (size: number, column: number, row: number) => {
  const nearLeft = column < QR_LAYOUT.finderSize;
  const nearTop = row < QR_LAYOUT.finderSize;
  const far = size - QR_LAYOUT.finderSize;

  return (nearLeft && nearTop) || (nearLeft && row >= far) || (nearTop && column >= far);
};

/** True for modules left out so that the badge has a round clearing of its own. */
export const isCleared = (size: number, column: number, row: number) => {
  const middle = size / 2;
  const radius = (size * QR_LAYOUT.badgeDiameter) / 2 + QR_LAYOUT.badgeGap;
  // The nearest point of the module's square, so that no module reaches into the clearing.
  const offset = (start: number) => Math.min(Math.max(middle, start), start + 1) - middle;

  return Math.hypot(offset(column), offset(row)) < radius;
};

/** One square as an SVG path. Its radii run clockwise from the top left corner. */
const square = (x: number, y: number, side: number, [topLeft, topRight, bottomRight, bottomLeft]: number[]) => {
  const arc = (radius: number, toX: number, toY: number) => (radius ? `A${radius} ${radius} 0 0 1 ${toX} ${toY}` : '');
  const right = x + side;
  const bottom = y + side;

  return [
    `M${x + topLeft} ${y}H${right - topRight}${arc(topRight, right, y + topRight)}`,
    `V${bottom - bottomRight}${arc(bottomRight, right - bottomRight, bottom)}`,
    `H${x + bottomLeft}${arc(bottomLeft, x, bottom - bottomLeft)}`,
    `V${y + topLeft}${arc(topLeft, x + topLeft, y)}Z`,
  ].join('');
};

/** All dark shapes as one path for the even-odd rule, so that touching modules join without a seam. */
export const createQRPath = ({ size, isDark }: QRMatrix, hasBadge: boolean) => {
  const isDrawn = (column: number, row: number) =>
    isDark(column, row) && !isFinder(size, column, row) && !(hasBadge && isCleared(size, column, row));
  const shapes: string[] = [];

  for (let row = 0; row < size; row++) {
    for (let column = 0; column < size; column++) {
      if (!isDrawn(column, row)) continue;

      const above = isDrawn(column, row - 1);
      const below = isDrawn(column, row + 1);
      const left = isDrawn(column - 1, row);
      const right = isDrawn(column + 1, row);
      // A corner is round wherever neither of its sides touches another module.
      const radii = [above || left, above || right, below || right, below || left].map((isJoined) =>
        isJoined ? 0 : QR_LAYOUT.moduleRadius
      );

      shapes.push(square(column, row, 1, radii));
    }
  }

  const far = size - QR_LAYOUT.finderSize;

  for (const [x, y] of [[0, 0], [far, 0], [0, far]]) {
    QR_LAYOUT.finderRadii.forEach((radius, inset) => {
      shapes.push(square(x + inset, y + inset, QR_LAYOUT.finderSize - 2 * inset, Array(4).fill(radius)));
    });
  }

  return shapes.join('');
};

let badge: Promise<HTMLImageElement | null> | undefined;

/** The crest badge. Without it the code is drawn whole, so a payment never waits for artwork. */
const loadBadge = () => {
  badge ??= (async () => {
    const image = new Image();
    // Firefox draws an SVG onto a canvas only if it states its own size.
    const sized = badgeArt.replace('<svg ', '<svg width="512" height="512" ');
    image.src = `data:image/svg+xml,${encodeURIComponent(sized)}`;

    try {
      await image.decode();
      return image;
    } catch {
      badge = undefined;
      return null;
    }
  })();

  return badge;
};

/** The branded code as a PNG data URL, for a picture `width` CSS pixels wide. */
export const drawQRCode = async (payload: string, { width, showLogo }: { width: number; showLogo: boolean }) => {
  const matrix = createQRMatrix(payload);
  const logo = showLogo ? await loadBadge() : null;
  const modules = matrix.size + 2 * QR_LAYOUT.quietZone;
  // Whole pixels per module keep every straight edge sharp.
  const unit = Math.ceil((width * PIXEL_RATIO) / modules);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = unit * modules;

  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser cannot draw a QR code');

  context.fillStyle = FIELD;
  context.fillRect(0, 0, canvas.width, canvas.height);

  // One unit is one module, with the origin at the code's top left corner.
  context.setTransform(unit, 0, 0, unit, unit * QR_LAYOUT.quietZone, unit * QR_LAYOUT.quietZone);
  const center = matrix.size / 2;
  const glow = context.createRadialGradient(center, center, 0, center, center, center * Math.SQRT2);
  QR_GLOW.forEach(([offset, color]) => glow.addColorStop(offset, color));
  context.fillStyle = glow;
  context.fill(new Path2D(createQRPath(matrix, Boolean(logo))), 'evenodd');

  if (logo) {
    const diameter = matrix.size * QR_LAYOUT.badgeDiameter;
    context.imageSmoothingQuality = 'high';
    context.drawImage(logo, center - diameter / 2, center - diameter / 2, diameter, diameter);
  }

  return canvas.toDataURL('image/png');
};
