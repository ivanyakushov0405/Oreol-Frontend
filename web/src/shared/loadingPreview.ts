export const slowLoadingPreview = new URLSearchParams(location.search).get('slow-loading') === '1';

export function loadingPreviewDelay() {
  return new Promise<void>((resolve) => window.setTimeout(resolve, 2000));
}
