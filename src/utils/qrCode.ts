// Zero-dependency ISO/IEC 18004 Byte-Mode QR Code Matrix & SVG Generator (Versions 1..6, EC Level M)
// Supports opaque reservation tokens up to 106 UTF-8 bytes cleanly offline without external QR APIs.

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(ecCount: number): number[] {
  let poly = [1];
  for (let i = 0; i < ecCount; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsEncodeBlock(data: number[], ecCount: number): number[] {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Array<number>(data.length + ecCount).fill(0);
  for (let i = 0; i < data.length; i++) res[i] = data[i];
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 1; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

interface QrVersionSpec {
  version: number;
  size: number;
  dataCodewords: number;
  ecPerBlock: number;
  blocks: number;
  alignCenters: number[];
}

// Version 2..6 EC Level M specs
const QR_SPECS: QrVersionSpec[] = [
  { version: 2, size: 25, dataCodewords: 28, ecPerBlock: 16, blocks: 1, alignCenters: [6, 18] },
  { version: 3, size: 29, dataCodewords: 44, ecPerBlock: 26, blocks: 1, alignCenters: [6, 22] },
  { version: 4, size: 33, dataCodewords: 64, ecPerBlock: 18, blocks: 2, alignCenters: [6, 26] },
  { version: 5, size: 37, dataCodewords: 86, ecPerBlock: 24, blocks: 2, alignCenters: [6, 30] },
  { version: 6, size: 41, dataCodewords: 108, ecPerBlock: 16, blocks: 4, alignCenters: [6, 34] },
];

function placeFinder(grid: number[][], reserved: boolean[][], r0: number, c0: number) {
  const n = grid.length;
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = r0 + dr;
      const c = c0 + dc;
      if (r < 0 || r >= n || c < 0 || c >= n) continue;
      reserved[r][c] = true;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      grid[r][c] = inOuter && (onBorder || inCore) ? 1 : 0;
    }
  }
}

function placeAlignment(grid: number[][], reserved: boolean[][], rCenter: number, cCenter: number) {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const r = rCenter + dr;
      const c = cCenter + dc;
      reserved[r][c] = true;
      grid[r][c] =
        Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0) ? 1 : 0;
    }
  }
}

function computeFormatBits(maskPattern: number): number {
  // EC Level M = 00 -> 5-bit data = (00 << 3) | maskPattern
  const data = maskPattern & 0x7;
  let rem = data << 10;
  const poly = 0x537;
  for (let bit = 14; bit >= 10; bit--) {
    if ((rem >> bit) & 1) {
      rem ^= poly << (bit - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

export function generateQrMatrix(text: string): number[][] {
  const bytes = Array.from(new TextEncoder().encode(text));
  const spec =
    QR_SPECS.find((s) => bytes.length + 2 <= s.dataCodewords) ??
    QR_SPECS[QR_SPECS.length - 1];
  const usableBytes = bytes.slice(0, spec.dataCodewords - 2);

  // Build bit stream: 0100 (byte mode), 8-bit length, payload, 0000 terminator, padding
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(usableBytes.length, 8);
  for (const b of usableBytes) pushBits(b, 8);
  for (let i = 0; i < 4 && bits.length < spec.dataCodewords * 8; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let cw = 0;
    for (let j = 0; j < 8; j++) cw = (cw << 1) | bits[i + j];
    codewords.push(cw);
  }
  let padToggle = 0;
  while (codewords.length < spec.dataCodewords) {
    codewords.push(padToggle % 2 === 0 ? 0xec : 0x11);
    padToggle++;
  }

  // Split into RS blocks & interleave
  const blockSize = Math.floor(spec.dataCodewords / spec.blocks);
  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = codewords.slice(b * blockSize, (b + 1) * blockSize);
    dataBlocks.push(slice);
    ecBlocks.push(rsEncodeBlock(slice, spec.ecPerBlock));
  }

  const finalBytes: number[] = [];
  for (let i = 0; i < blockSize; i++) {
    for (let b = 0; b < spec.blocks; b++) finalBytes.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) finalBytes.push(ecBlocks[b][i]);
  }

  const finalBits: number[] = [];
  for (const byteVal of finalBytes) {
    for (let i = 7; i >= 0; i--) finalBits.push((byteVal >> i) & 1);
  }

  const n = spec.size;
  const grid = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const reserved = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));

  placeFinder(grid, reserved, 0, 0);
  placeFinder(grid, reserved, 0, n - 7);
  placeFinder(grid, reserved, n - 7, 0);

  // Alignment patterns (skipping corners overlapping finder patterns)
  for (const rC of spec.alignCenters) {
    for (const cC of spec.alignCenters) {
      if ((rC < 10 && cC < 10) || (rC < 10 && cC > n - 11) || (rC > n - 11 && cC < 10)) {
        continue;
      }
      placeAlignment(grid, reserved, rC, cC);
    }
  }

  // Timing strips
  for (let i = 8; i < n - 8; i++) {
    reserved[6][i] = true;
    reserved[i][6] = true;
    grid[6][i] = i % 2 === 0 ? 1 : 0;
    grid[i][6] = i % 2 === 0 ? 1 : 0;
  }

  // Dark module & reserve format info slots
  reserved[n - 8][8] = true;
  grid[n - 8][8] = 1;
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      reserved[8][i] = true;
      reserved[i][8] = true;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][n - 1 - i] = true;
    reserved[n - 1 - i][8] = true;
  }

  // Place data bits with mask pattern 0 ((r + c) % 2 === 0)
  let bitIdx = 0;
  let up = true;
  for (let col = n - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < n; i++) {
      const r = up ? n - 1 - i : i;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (!reserved[r][c]) {
          const bit = bitIdx < finalBits.length ? finalBits[bitIdx++] : 0;
          const masked = (r + c) % 2 === 0 ? bit ^ 1 : bit;
          grid[r][c] = masked;
        }
      }
    }
    up = !up;
  }

  // Write format info for mask 0 (ISO/IEC 18004 Figure 19, bit 0 = LSB .. bit 14 = MSB)
  const fmt = computeFormatBits(0);
  for (let i = 0; i < 15; i++) {
    const bit = (fmt >> i) & 1;

    // Copy 1: top-left finder perimeter
    if (i < 6) {
      grid[i][8] = bit;
    } else if (i === 6) {
      grid[7][8] = bit;
    } else if (i === 7) {
      grid[8][8] = bit;
    } else if (i === 8) {
      grid[8][7] = bit;
    } else {
      grid[8][14 - i] = bit;
    }

    // Copy 2: top-right (0..7) & bottom-left (8..14), preserving dark module at (n-8, 8)
    if (i < 8) {
      grid[8][n - 1 - i] = bit;
    } else {
      grid[n - 15 + i][8] = bit;
    }
  }

  return grid;
}

export function generateQrSvgString(text: string, sizePx = 192): string {
  const matrix = generateQrMatrix(text);
  const quiet = 4;
  const dim = matrix.length + quiet * 2;
  const rects: string[] = [];
  for (let r = 0; r < matrix.length; r++) {
    for (let c = 0; c < matrix.length; c++) {
      if (matrix[r][c] === 1) {
        rects.push(`<rect x="${c + quiet}" y="${r + quiet}" width="1" height="1"/>`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges"><rect width="${dim}" height="${dim}" fill="#FFFFFF"/><g fill="#142238">${rects.join('')}</g></svg>`;
}

export function generateQrDataUrl(text: string, sizePx = 192): string {
  const svg = generateQrSvgString(text, sizePx);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
