/** Saves files through a temporary link. */

/**
 * Starts a download of a URL on this site (the browser sends the session cookie) or of an object URL.
 * @param {string} url
 * @param {string} fileName
 */
export function downloadUrl(url, fileName) {
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/**
 * Saves a Blob as a file.
 * @param {Blob} blob
 * @param {string} fileName
 */
export function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  downloadUrl(url, fileName);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}
