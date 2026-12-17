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

async function imageDimensions(file) {
  // PNG and WebP store their dimensions at fixed offsets. The declared
  // MIME type only selects the fast probe; the bytes still identify the format.
  if (file.size >= 32 && (file.type === 'image/png' || file.type === 'image/webp')) {
    const probe = new DataView(await file.slice(0, 32).arrayBuffer());
    if ((probe.getUint32(0) === 0x89504e47 && probe.getUint32(12) === 0x49484452) ||
        (probe.getUint32(0) === 0x52494646 && probe.getUint32(8) === 0x57454250)) {
      return dimensions(probe);
    }
  }
  // JPEG size markers may follow metadata segments.
  return dimensions(new DataView(await file.slice(0, 512 * 1024).arrayBuffer()));
}

async function normalize(file) {
  if (file.size > limit) throw new Error(tooLarge);
  const [w, h] = await imageDimensions(file);
  if (!w || !h || Math.max(w, h) > 8192 || w * h > 16000000) throw new Error(tooLarge);
  const canvas = document.createElement('canvas');
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d');
      context.fillStyle = '#162641';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    } finally {
      // The canvas owns the drawn pixels; the source need not stay live
      // while WebView encodes and stores the smaller backdrop.
      bitmap.close();
    }
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.86));
    if (!blob) throw new Error(invalid);
    return blob;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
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
      let item;
      if (action === 'read') item = await storage('read');
      if (action === 'preset') {
        if (!gallery.includes(file)) return;
        item = file;
      }
      if (action === 'save') {
        phase = 'decode';
        item = await normalize(file);
      }
      const preset = typeof item === 'string' && gallery.includes(item) ? item : '';
      const blob = preset ? undefined : item;
      if (blob) {
        phase = 'decode';
        if (!(blob instanceof Blob) || blob.type !== 'image/jpeg' || blob.size > limit) throw new Error(invalid);
        nextUrl = URL.createObjectURL(blob);
        const image = new Image();
        image.src = nextUrl;
        await image.decode();
      }
      phase = 'storage';
      if (action !== 'read') await storage(action, item);
      if (nextUrl) root.style.setProperty('--wallpaper-image', 'url("' + nextUrl + '")');
      else root.style.removeProperty('--wallpaper-image');
      if (preset) root.dataset.wallpaperPreset = preset;
      else delete root.dataset.wallpaperPreset;
      root.toggleAttribute('data-wallpaper', Boolean(nextUrl || preset));
      if (currentUrl) URL.revokeObjectURL(currentUrl);
      currentUrl = nextUrl;
      state.backgroundSet = Boolean(currentUrl || preset);
      state.backgroundName = preset;
    } catch (error) {
      if (nextUrl) URL.revokeObjectURL(nextUrl);
      state.backgroundError = phase === 'decode' ? (error.message === tooLarge ? tooLarge : invalid)
        : 'Could not access background storage. Check WebView storage and free space.';
    } finally {
      state.backgroundBusy = false;
      if (state.route.tab === 'settings' && !state.route.view) render();
    }
  };
}
