/**
 * Any chosen photo → the two JPEGs the shop database keeps: a full size of at
 * most 1280 px and a 240 px thumbnail. On its own because this uses Electron's
 * image code; the cloud server swaps in cloud/photo-encode.cjs.
 */
const { nativeImage } = require('electron')

function scaled(img, max) {
  const { width, height } = img.getSize(), scale = Math.min(1, max / Math.max(width, height))
  return scale < 1 ? img.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' }) : img
}

async function encodePhoto(buffer) {
  const image = nativeImage.createFromBuffer(buffer)
  if (image.isEmpty()) throw new Error('Could not read this image')
  const full = scaled(image, 1280), { width, height } = full.getSize()
  return { full: full.toJPEG(80), thumb: scaled(full, 240).toJPEG(80), width, height }
}

module.exports = { encodePhoto }
