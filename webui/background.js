// SPDX-License-Identifier: MIT
// Only store a normalized raster. The picker never passes paths or bytes to root.
const limit = 12 * 1024 * 1024;
const invalid = 'Choose a valid JPEG, PNG or WebP image.';
const tooLarge = 'Choose an image up to 12 MB, 16 megapixels and 8192 pixels per side.';

// Bound the decode allocation before passing the file to the browser codec.
function dimensions(view) {
  const tag = offset => view.getUint32(offset);
  if (tag(0) === 0x89504e47 && tag(12) === 0x49484452) {
    return [tag(16), tag(20)];
  }
  if (tag(0) === 0x52494646 && tag(8) === 0x57454250) {
    const type = tag(12);
    if (type === 0x56503858) {
      const size = i => (view.getUint32(i, true) & 0xffffff) + 1;
      return [size(24), size(27)];
    }
    if (type === 0x5650384c) {
      const bits = view.getUint32(21, true);
      return [(bits & 16383) + 1, ((bits >>> 14) & 16383) + 1];
    }
    if (type === 0x56503820) return [view.getUint16(26, true) & 16383, view.getUint16(28, true) & 16383];
  }
  if (view.getUint16(0) === 0xffd8) {
    let i = 2;
    while (i + 9 < view.byteLength && view.getUint8(i++) === 255) {
      while (view.getUint8(i) === 255) i++;
      const marker = view.getUint8(i++);
      if ([0xc0, 0xc1, 0xc2].includes(marker)) return [view.getUint16(i + 5), view.getUint16(i + 3)];
      const length = view.getUint16(i);
      if (length < 2 || marker === 0xda || marker === 0xd9) break;
      i += length;
    }
  }
  throw new Error(invalid);
}

async function normalize(file) {
  if (file.size > limit) throw new Error(tooLarge);
  const header = await file.slice(0, 512 * 1024).arrayBuffer();
  const [w, h] = dimensions(new DataView(header));
  if (!w || !h || Math.max(w, h) > 8192 || w * h > 16000000) throw new Error(tooLarge);
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    context.fillStyle = '#162641';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.86));
    if (!blob) throw new Error(invalid);
    return blob;
  } finally {
    bitmap.close();
  }
}

function storage(action, blob) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('kagami-webui-appearance', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('images');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction('images', action === 'read' ? 'readonly' : 'readwrite');
        const store = tx.objectStore('images');
        const request = action === 'read' ? store.get('background')
          : action === 'reset' ? store.delete('background') : store.put(blob, 'background');
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

export const gallery = ['Tide', 'Iris', 'Jade', 'Ember'];

async function downloadWallpaper(name) {
  if (!gallery.includes(name)) throw new Error();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const url = 'https://raw.githubusercontent.com/tr1ckyv2/Kagami-mount-lab/6cb125d84dfba2c3ea3d1338b5f5a90c1b78f403/' + name + '.jpg';
    const response = await fetch(url, { signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
    if (!response.ok || !response.body) throw new Error();
    const reader = response.body.getReader();
    const parts = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 1024 * 1024) { controller.abort(); throw new Error(); }
      parts.push(value);
    }
    return new Blob(parts, { type: 'image/jpeg' });
  } finally { clearTimeout(timer); }
}

export function backgroundController(state, render) {
  let currentUrl;
  const root = document.documentElement;
  return async function update(action, file) {
    if (state.backgroundBusy) return;
    state.backgroundBusy = true;
    state.backgroundError = '';
    if (action !== 'read') render();
    let nextUrl;
    let phase = 'storage';
    try {
      let blob;
      if (action === 'download') {
        phase = 'download';
        file = await downloadWallpaper(file);
        action = 'save';
      }
      if (action === 'read') blob = await storage('read');
      if (action === 'save') {
        phase = 'decode';
        blob = await normalize(file);
      }
      if (blob) {
        phase = 'decode';
        if (!(blob instanceof Blob) || blob.type !== 'image/jpeg' || blob.size > limit) throw new Error(invalid);
        nextUrl = URL.createObjectURL(blob);
        const image = new Image();
        image.src = nextUrl;
        await image.decode();
      }
      phase = 'storage';
      if (action !== 'read') await storage(action, blob);
      if (nextUrl) root.style.setProperty('--wallpaper-image', 'url("' + nextUrl + '")');
      else root.style.removeProperty('--wallpaper-image');
      root.toggleAttribute('data-wallpaper', !!nextUrl);
      if (currentUrl) URL.revokeObjectURL(currentUrl);
      currentUrl = nextUrl;
      state.backgroundSet = !!currentUrl;
    } catch (error) {
      if (nextUrl) URL.revokeObjectURL(nextUrl);
      state.backgroundError = phase === 'download' ? 'Download failed. Check your connection and try again.'
        : phase === 'decode' ? (error.message === tooLarge ? tooLarge : invalid)
        : 'Could not access background storage. Check WebView storage and free space.';
    } finally {
      state.backgroundBusy = false;
      if (state.route.tab === 'settings' && !state.route.view) render();
    }
  };
}
