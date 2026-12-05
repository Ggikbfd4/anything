/**
 * Browser download helper for rendered clips and the automatic caption editor.
 * The blob is the real locally rendered MP4; no data is sent anywhere when the
 * download starts.
 */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1500)
}
