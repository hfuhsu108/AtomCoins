// 截圖壓成 JPEG 再送 Cloud Function：手機原圖動輒 3–5 MB，callable 請求上限 10 MB。
// 限寬不限長邊：手機長截圖（1080×8000）若按長邊縮，寬度剩 200px 字就糊了；
// 改成寬度壓到 1200px，再把過長的圖切成每段 2000px 高，各段當一張送出。
// 回傳不含 data: 前綴的 base64 陣列。
const MAX_WIDTH = 1200
const SLICE_HEIGHT = 2000
// 切段時上下重疊一點，避免某一列剛好被切成兩半兩邊都讀不到（重複列由模型去重）
const OVERLAP = 80
const QUALITY = 0.8

export async function compressImage(file) {
  const bitmap = await createImageBitmap(file)
  try {
    const scale = Math.min(1, MAX_WIDTH / bitmap.width)
    const w = Math.round(bitmap.width * scale)
    const h = Math.round(bitmap.height * scale)
    const out = []
    for (let top = 0; top < h; top += SLICE_HEIGHT - OVERLAP) {
      const sliceH = Math.min(SLICE_HEIGHT, h - top)
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = sliceH
      const ctx = canvas.getContext('2d')
      // PNG 透明區轉 JPEG 會變黑底，先鋪白
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, w, sliceH)
      ctx.drawImage(bitmap, 0, top / scale, bitmap.width, sliceH / scale, 0, 0, w, sliceH)
      out.push(canvas.toDataURL('image/jpeg', QUALITY).split(',')[1])
      if (top + sliceH >= h) break
    }
    return out
  } finally {
    bitmap.close()
  }
}
