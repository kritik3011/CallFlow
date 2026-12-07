import { api } from '../api/client';

function parseFilenameFromHeader(headerValue: unknown, fallbackFilename: string): string {
  if (typeof headerValue !== 'string') return fallbackFilename;
  const match = headerValue.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i);
  if (match && match[1]) {
    try {
      return decodeURIComponent(match[1].trim());
    } catch {
      return match[1].trim();
    }
  }
  return fallbackFilename;
}

/**
 * Fetches an authenticated file endpoint as a Blob and saves it directly to the user's computer.
 */
export async function downloadApiFile(
  endpoint: string,
  fallbackFilename: string,
  params?: Record<string, string | number | boolean | undefined>
): Promise<string> {
  const res = await api.get(endpoint, {
    params,
    responseType: 'blob',
  });

  const filename = parseFilenameFromHeader(res.headers['content-disposition'], fallbackFilename);
  const blobUrl = URL.createObjectURL(res.data);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  return filename;
}
