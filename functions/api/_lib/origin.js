export const PUBLIC_ORIGIN = 'https://ourphoto.pages.dev';

export function canonicalOrigin(request) {
  const url = new URL(request.url);
  return url.hostname.endsWith('.pages.dev') ? PUBLIC_ORIGIN : url.origin;
}
