// Shared by the server and the browser.
/** The longest side of a saved logo, in pixels, and its largest size. */
export const LOGO_SIDE = 512;
export const LOGO_BYTES = 600 * 1024;
/** What people may choose. */
export const LOGO_FILE_BYTES = 20 * 1024 * 1024;

/** The address of a logo. Every saved logo has another one, so an old copy never stays. */
export const logoAddress = (version: string | null | undefined) => version ? `/api/logo?v=${version}` : null;

/** Whether these first bytes belong to a PNG, JPEG or WebP picture, whatever the file is called. */
export function isPicture(head: Uint8Array): boolean {
  const starts = (at: number, ...bytes: number[]) => bytes.every((byte, index) => head[at + index] === byte);
  return starts(0, 137, 80, 78, 71, 13, 10, 26, 10) || starts(0, 255, 216, 255) || (starts(0, 82, 73, 70, 70) && starts(8, 87, 69, 66, 80));
}

/**
 * What a logo needs behind it to be seen on light and on dark pages, from its pixels (RGBA).
 * A colored logo needs nothing. An opaque one goes on in the color of its own edge.
 */
export function logoBackground(pixels: ArrayLike<number>, width: number): string | null {
  const count = pixels.length / 4, height = count / width;
  let seen = 0, clear = 0, white = 0, black = 0;
  for (let at = 0; at < pixels.length; at += 4) {
    if (pixels[at + 3] < 128) { clear++; continue; }
    const light = (pixels[at] * 0.299 + pixels[at + 1] * 0.587 + pixels[at + 2] * 0.114) / 255;
    seen++;
    if (light > 0.85) white++;
    else if (light < 0.25) black++;
  }
  if (!seen) return null;
  if (clear / count > 0.01) {
    if (Math.max(white, black) / seen < 0.2) return null;
    return white > black ? '#171717' : '#ffffff';
  }
  const corners = [0, width - 1, (height - 1) * width, count - 1].map(pixel => [0, 1, 2].map(part => pixels[pixel * 4 + part]));
  const even = [0, 1, 2].every(part => Math.max(...corners.map(corner => corner[part])) - Math.min(...corners.map(corner => corner[part])) < 24);
  return even ? `rgb(${corners[0].join(' ')})` : null;
}
