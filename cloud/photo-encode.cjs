/** The server's version of electron/photo-encode.cjs: same sizes, same quality. */
let sharp = null

async function encodePhoto(buffer) {
  sharp ||= require('sharp')
  try {
    const { data: full, info } = await sharp(buffer, { limitInputPixels: 60e6 })
      .rotate().resize(1280, 1280, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 })
      .toBuffer({ resolveWithObject: true })
    const thumb = await sharp(full).resize(240, 240, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer()
    return { full, thumb, width: info.width, height: info.height }
  } catch {
    throw new Error('Could not read this image')
  }
}

module.exports = { encodePhoto }
