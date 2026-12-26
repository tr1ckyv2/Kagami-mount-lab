/* SPDX-License-Identifier: Apache-2.0 */
package com.kagami.webui.viewer;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.Display;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Full-screen WebView host for the installed Kagami Mount Lab WebUI.
 *
 * It reads the module's webroot through su and serves the files from memory
 * under one fixed loopback origin, so WebView settings persist across launches.
 * Older builds used a random port for every launch; their settings are migrated
 * once from each old origin before the new page loads. The root command bridge
 * is exposed as window.ksu, and the window asks for the display's active mode
 * so the WebView follows the screen refresh rate.
 */
public class MainActivity extends Activity {
    private static final String TAG = "KAGAMI_WEBUI_VIEWER";
    private static final String MODULE_WEBROOT = "/data/adb/modules/kagami_mount_lab/webroot";
    private static final String ORIGIN = "http://127.0.0.1";
    private static final String INDEX_URL = ORIGIN + "/index.html";
    private static final String SPLASH_PATH = "/__kagami_splash__.html";
    private static final long SPLASH_MIN_VISIBLE_MS = 1000L;
    private static final String K_LOGO_SVG = "<svg class=\"brand\" viewBox=\"0 0 380 420\" aria-hidden=\"true\"><rect x=\"20\" y=\"14\" width=\"116\" height=\"394\" rx=\"28\" fill=\"currentColor\"/><path fill=\"currentColor\" d=\"M 20 302 C 46 250 106 184 168 114 C 192 86 220 52 240 30 C 248 21 257 14 270 14 L 342 14 C 358 14 371 24 370 41 C 369 58 356 76 340 92 C 292 138 228 170 170 199 C 112 228 62 261 22 298 Z\"/><path fill=\"currentColor\" d=\"M 70 190 L 185 198 L 340 348 C 358 363 368 374 368 386 C 368 398 356 408 342 408 L 268 408 C 250 408 236 400 226 388 L 80 228 Z\"/></svg>";
    private static final String OLD_MIGRATION_PATH = "/__kagami_old_storage__.html";
    private static final String NEW_MIGRATION_PATH = "/__kagami_migrate_storage__.html";
    private static final String MIGRATION_MARKER = "webui-origin-migrated-v1";
    private static final int MAX_OLD_ORIGINS = 8;
    private static final Pattern OLD_ORIGIN = Pattern.compile("http://127\\.0\\.0\\.1:(\\d{1,5})");
    private static final String MIGRATION_PRESETS = "['Tide','Iris','Jade','Ember']";
    private static final String[] SU_PATHS = {
            "/system/bin/su", "/system/xbin/su", "/sbin/su",
            "/data/adb/ksu/bin/su", "/data/adb/ap/bin/su", "/data/adb/magisk/su", "su"
    };
    private String suPath = "";

    private WebView webView;
    private float targetRefreshRate = 0f;
    private boolean loading = false;
    private boolean loaded = false;
    private boolean indexPending = false;
    private long splashShownAt = 0L;
    private final Map<String, byte[]> assets = new ConcurrentHashMap<>();

    private boolean migrating = false;
    private final ArrayDeque<String> migrationOrigins = new ArrayDeque<>();
    private JSONObject migrationLocal = new JSONObject();
    private String migrationBackground = null;
    private volatile String migrationPayload = "{}";
    private final Handler hideHandler = new Handler(Looper.getMainLooper());
    private final Runnable hidePackage = () -> {
        final String pkg = getPackageName();
        Thread hide = new Thread(() -> {
            try {
                runSu("/system/bin/pm hide " + pkg);
            } catch (Exception ignored) {
                // The package stays visible until the next action or boot.
            }
        }, "kagami-hide");
        hide.setDaemon(true);
        hide.start();
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        lockDisplayMode();
        Log.i(TAG, "VIEWER version=6");
        webView = new WebView(this);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        webView.setBackgroundColor(0xFFFFFFFF);
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage message) {
                Log.i(TAG, "CONSOLE " + message.message());
                return true;
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return null;
                if ("mui.kernelsu.org".equals(uri.getHost())) {
                    return textResponse("text/css; charset=utf-8", 200, new byte[0]);
                }
                if (!"127.0.0.1".equals(uri.getHost())) return super.shouldInterceptRequest(view, request);
                String path = uri.getPath();
                if (path == null || path.isEmpty()) path = "/";
                if (SPLASH_PATH.equals(path)) {
                    return textResponse("text/html; charset=utf-8", 200, splashPage(null).getBytes(StandardCharsets.UTF_8));
                }
                if (OLD_MIGRATION_PATH.equals(path)) {
                    return textResponse("text/html; charset=utf-8", 200, oldMigrationHtml().getBytes(StandardCharsets.UTF_8));
                }
                if (NEW_MIGRATION_PATH.equals(path)) {
                    return textResponse("text/html; charset=utf-8", 200, newMigrationHtml().getBytes(StandardCharsets.UTF_8));
                }
                return assetResponse(path);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && ("127.0.0.1".equals(uri.getHost()) || "localhost".equals(uri.getHost()))) {
                    return false;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {
                    // External links stay harmless when the device has no browser.
                }
                return true;
            }
        });
        webView.addJavascriptInterface(new KsuBridge(), "ksu");
        webView.addJavascriptInterface(new StorageBridge(), "kagamiStore");
        setContentView(webView, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        splashShownAt = SystemClock.uptimeMillis();
        webView.loadUrl(ORIGIN + SPLASH_PATH);
        // setRequestedFrameRate only takes effect after the view is attached.
        webView.post(() -> {
            if (Build.VERSION.SDK_INT >= 31 && targetRefreshRate > 0f && webView != null) {
                webView.setRequestedFrameRate(targetRefreshRate);
            }
        });
        beginLoad();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        // singleTask reuses a running viewer. Report the page again so the
        // module action can confirm this open without restarting the app.
        if (loaded) {
            Log.i(TAG, "START " + INDEX_URL + " files=" + assets.size());
        } else if (!loading) {
            beginLoad();
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        hideHandler.removeCallbacks(hidePackage);
    }

    @Override
    protected void onResume() {
        super.onResume();
        // Retry after the user grants superuser access in the manager and returns.
        if (!loaded && !loading && webView != null) beginLoad();
    }

    private void beginLoad() {
        if (loading || loaded) return;
        loading = true;
        new Thread(this::loadWebrootAndServe, "kagami-viewer-start").start();
    }

    private void lockDisplayMode() {
        // Match the harness: ask the window for the display's active mode so the
        // WebView follows the current screen refresh rate.
        Display display = Build.VERSION.SDK_INT >= 30 ? getDisplay() : getWindowManager().getDefaultDisplay();
        targetRefreshRate = 0f;
        if (display == null) return;
        Display.Mode mode = display.getMode();
        targetRefreshRate = mode.getRefreshRate();
        WindowManager.LayoutParams attributes = getWindow().getAttributes();
        attributes.preferredDisplayModeId = mode.getModeId();
        attributes.preferredRefreshRate = mode.getRefreshRate();
        getWindow().setAttributes(attributes);
        Log.i(TAG, "DISPLAY mode=" + mode.getModeId() + " refreshRate=" + mode.getRefreshRate()
                + " size=" + mode.getPhysicalWidth() + "x" + mode.getPhysicalHeight());
    }

    private void loadWebrootAndServe() {
        try {
            Map<String, byte[]> files = readWebroot();
            if (files.isEmpty()) {
                throw new IOException("No WebUI files were found in " + MODULE_WEBROOT
                        + ". Check that the Kagami Mount Lab module is installed.");
            }
            runOnUiThread(() -> {
                if (webView == null || isFinishing()) return;
                assets.clear();
                assets.putAll(files);
                loading = false;
                loaded = true;
                beginMigrationOrLoad();
            });
        } catch (Exception error) {
            Log.e(TAG, "START_FAILED " + error.getMessage());
            final String message = error.getMessage() == null ? error.toString() : error.getMessage();
            runOnUiThread(() -> {
                loading = false;
                if (webView != null) webView.loadDataWithBaseURL(null, errorPage(message), "text/html", "utf-8", null);
            });
        }
    }

    private void beginMigrationOrLoad() {
        if (webView == null) return;
        if (new File(getFilesDir(), MIGRATION_MARKER).exists()) {
            loadIndex();
            return;
        }
        List<String> origins = findOldOrigins();
        if (origins.isEmpty()) {
            loadIndex();
            return;
        }
        migrating = true;
        migrationOrigins.clear();
        migrationOrigins.addAll(origins);
        migrationLocal = new JSONObject();
        migrationBackground = null;
        migrationPayload = "{}";
        Log.i(TAG, "MIGRATE start origins=" + origins.size());
        webView.postDelayed(() -> {
            if (!migrating) return;
            migrating = false;
            Log.i(TAG, "MIGRATE deadline");
            loadIndex();
        }, 15000L);
        loadNextOldOrigin();
    }

    private void loadNextOldOrigin() {
        if (!migrating || webView == null) return;
        String origin = migrationOrigins.poll();
        if (origin == null) {
            applyMigration();
            return;
        }
        Log.i(TAG, "MIGRATE read " + origin);
        webView.loadDataWithBaseURL(origin + "/", oldMigrationHtml(), "text/html", "utf-8", null);
    }

    private void applyMigration() {
        if (!migrating || webView == null) return;
        try {
            JSONObject payload = new JSONObject();
            payload.put("local", migrationLocal);
            if (migrationBackground != null) {
                payload.put("background", new JSONObject(migrationBackground));
            }
            migrationPayload = payload.toString();
        } catch (Exception error) {
            Log.i(TAG, "MIGRATE payload failed " + error.getMessage());
            migrationPayload = "{}";
        }
        Log.i(TAG, "MIGRATE apply keys=" + migrationLocal.length() + " background=" + (migrationBackground != null));
        webView.loadDataWithBaseURL(ORIGIN + "/", newMigrationHtml(), "text/html", "utf-8", null);
    }

    private List<String> findOldOrigins() {
        File dir = new File(getDataDir(), "app_webview/Default/Local Storage/leveldb");
        Map<String, Long> seen = new HashMap<>();
        File[] files = dir.listFiles();
        if (files != null) {
            for (File file : files) {
                if (!file.isFile()) continue;
                String name = file.getName();
                if (!name.endsWith(".ldb") && !name.endsWith(".log")) continue;
                try {
                    byte[] data = readFileBytes(file, 32L * 1024 * 1024);
                    Matcher matcher = OLD_ORIGIN.matcher(new String(data, StandardCharsets.ISO_8859_1));
                    long modified = file.lastModified();
                    while (matcher.find()) {
                        int port = Integer.parseInt(matcher.group(1));
                        if (port < 1 || port > 65535) continue;
                        String origin = "http://127.0.0.1:" + port;
                        seen.merge(origin, modified, Math::max);
                    }
                } catch (IOException ignored) {
                    // A locked or unreadable store file is skipped; migration still runs with the rest.
                }
            }
        }
        List<String> origins = new ArrayList<>(seen.keySet());
        origins.sort((left, right) -> {
            int byTime = Long.compare(seen.get(left), seen.get(right));
            return byTime != 0 ? byTime : left.compareTo(right);
        });
        if (origins.size() > MAX_OLD_ORIGINS) {
            origins = new ArrayList<>(origins.subList(origins.size() - MAX_OLD_ORIGINS, origins.size()));
        }
        return origins;
    }

    private void onOldStorageCollected(String json) {
        if (!migrating) return;
        try {
            JSONObject data = new JSONObject(json == null ? "{}" : json);
            JSONObject local = data.optJSONObject("local");
            if (local != null) {
                Iterator<String> keys = local.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    migrationLocal.put(key, local.optString(key, ""));
                }
            }
            Object background = data.opt("background");
            if (background != null && background != JSONObject.NULL) {
                migrationBackground = background.toString();
            }
            Log.i(TAG, "MIGRATE collected keys=" + (local == null ? 0 : local.length()));
        } catch (Exception error) {
            Log.i(TAG, "MIGRATE collect failed " + error.getMessage());
        }
        loadNextOldOrigin();
    }

    private void onMigrationFinished(boolean ok) {
        if (!migrating) return;
        migrating = false;
        if (ok) writeMigrationMarker();
        Log.i(TAG, "MIGRATE done ok=" + ok);
        loadIndex();
    }

    private void writeMigrationMarker() {
        try {
            new File(getFilesDir(), MIGRATION_MARKER).createNewFile();
        } catch (IOException ignored) {
            // Retrying on the next launch is harmless; existing keys are not overwritten.
        }
    }

    private void loadIndex() {
        if (webView == null || indexPending) return;
        long elapsed = SystemClock.uptimeMillis() - splashShownAt;
        if (elapsed < SPLASH_MIN_VISIBLE_MS) {
            indexPending = true;
            webView.postDelayed(() -> {
                indexPending = false;
                loadIndex();
            }, SPLASH_MIN_VISIBLE_MS - elapsed);
            return;
        }
        Log.i(TAG, "START " + INDEX_URL + " files=" + assets.size());
        webView.loadUrl(INDEX_URL);
    }

    private WebResourceResponse assetResponse(String path) {
        String relative;
        try {
            relative = URLDecoder.decode(path.startsWith("/") ? path.substring(1) : path, StandardCharsets.UTF_8);
        } catch (IllegalArgumentException error) {
            return textResponse("text/plain; charset=utf-8", 404, new byte[0]);
        }
        if (relative.isEmpty()) relative = "index.html";
        if (relative.contains("..") || relative.contains("\\")) {
            return textResponse("text/plain; charset=utf-8", 403, new byte[0]);
        }
        byte[] body = assets.get(relative);
        if (body == null) {
            return textResponse("text/plain; charset=utf-8", 404, "Not found".getBytes(StandardCharsets.UTF_8));
        }
        return textResponse(mimeFor(relative) + encodingFor(relative), 200, body);
    }

    private static WebResourceResponse textResponse(String contentType, int status, byte[] body) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        int separator = contentType.indexOf(';');
        String mime = separator >= 0 ? contentType.substring(0, separator) : contentType;
        String encoding = separator >= 0 ? "utf-8" : null;
        String reason = status == 200 ? "OK" : status == 403 ? "Forbidden" : status == 404 ? "Not Found" : "Error";
        return new WebResourceResponse(mime, encoding, status, reason, headers,
                new ByteArrayInputStream(body));
    }

    private static String encodingFor(String path) {
        String lower = path.toLowerCase();
        if (lower.endsWith(".html") || lower.endsWith(".htm") || lower.endsWith(".js") || lower.endsWith(".mjs")
                || lower.endsWith(".css") || lower.endsWith(".json") || lower.endsWith(".svg")) return "; charset=utf-8";
        return "";
    }

    private static String mimeFor(String path) {
        String lower = path.toLowerCase();
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "text/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".ttf")) return "font/ttf";
        return "application/octet-stream";
    }

    private static byte[] readFileBytes(File file, long limit) throws IOException {
        try (InputStream input = new FileInputStream(file)) {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            long total = 0;
            int count;
            while ((count = input.read(buffer)) > 0) {
                if (total >= limit) break;
                int keep = (int) Math.min(count, limit - total);
                output.write(buffer, 0, keep);
                total += keep;
            }
            return output.toByteArray();
        }
    }

    private static String splashPage(String script) {
        return "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                + "<style>"
                + ":root{color-scheme:light dark;--bg:#f6f8fc;--fg:#181e2b}"
                + ":root[data-theme=dark]{color-scheme:dark;--bg:#101520;--fg:#dee4ef}"
                + "html,body{height:100%;margin:0;background:var(--bg);color:var(--fg)}"
                + "body{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;font:13px/1.4 system-ui,sans-serif}"
                + ".brand{display:block;width:88px;height:88px}"
                + ".credit{font-size:13px;font-weight:500;letter-spacing:.03em;opacity:.78}"
                + "</style>"
                + "<script>"
                + "try{var t=localStorage.getItem('kagami_static_theme')||'system';"
                + "if(t==='system')t=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';"
                + "if(t==='dark')document.documentElement.dataset.theme='dark';}catch(e){}"
                + "</script></head><body>"
                + K_LOGO_SVG
                + "<div class=\"credit\">tr1ckyv2</div>"
                + (script == null ? "" : "<script>" + script + "</script>")
                + "</body></html>";
    }

    private static String oldMigrationHtml() {
        return splashPage(
                "(async function(){"
                + "var local={};"
                + "try{for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);if(k!==null)local[k]=localStorage.getItem(k);}}catch(e){}"
                + "async function readBackground(){"
                + "try{"
                + "if(!window.indexedDB)return null;"
                + "var db=await new Promise(function(resolve,reject){"
                + "var req=indexedDB.open('kagami-webui-appearance',1);"
                + "req.onupgradeneeded=function(){try{req.result.createObjectStore('images');}catch(e){}};"
                + "req.onsuccess=function(){resolve(req.result);};"
                + "req.onerror=function(){reject(req.error);};"
                + "});"
                + "try{"
                + "if(!db.objectStoreNames.contains('images'))return null;"
                + "var item=await new Promise(function(resolve,reject){"
                + "try{var tx=db.transaction('images','readonly');var get=tx.objectStore('images').get('background');"
                + "tx.oncomplete=function(){resolve(get.result);};tx.onerror=function(){reject(tx.error);};}catch(e){reject(e);}"
                + "});"
                + "if(typeof item==='string')return {preset:item};"
                + "if(item&&typeof Blob!=='undefined'&&item instanceof Blob){"
                + "return await new Promise(function(resolve){"
                + "var r=new FileReader();"
                + "r.onload=function(){resolve({type:item.type||'image/jpeg',data:String(r.result)});};"
                + "r.onerror=function(){resolve(null);};"
                + "r.readAsDataURL(item);"
                + "});"
                + "}"
                + "return null;"
                + "}finally{try{db.close();}catch(e){}}"
                + "}catch(e){return null;}"
                + "}"
                + "var background=await readBackground();"
                + "try{window.kagamiStore.collect(JSON.stringify({local:local,background:background}));}catch(e){}"
                + "})()");
    }

    private static String newMigrationHtml() {
        return splashPage(
                "(async function(){"
                + "function finish(ok){try{window.kagamiStore.finished(ok?1:0);}catch(e){}}"
                + "try{"
                + "var payload={};try{payload=JSON.parse(window.kagamiStore.takeMigration()||'{}');}catch(e){}"
                + "var local=payload.local||{};"
                + "try{for(var k in local){if(Object.prototype.hasOwnProperty.call(local,k)&&localStorage.getItem(k)===null){"
                + "localStorage.setItem(k,String(local[k]));}}}catch(e){}"
                + "var bg=payload.background;"
                + "if(bg){"
                + "var value=null;"
                + "if(bg.preset&&" + MIGRATION_PRESETS + ".indexOf(bg.preset)>=0)value=bg.preset;"
                + "else if(bg.data)value=await(await fetch(bg.data)).blob();"
                + "if(value!==null){"
                + "var db=await new Promise(function(resolve,reject){"
                + "var r=indexedDB.open('kagami-webui-appearance',1);"
                + "r.onupgradeneeded=function(){try{r.result.createObjectStore('images');}catch(e){}};"
                + "r.onsuccess=function(){resolve(r.result);};"
                + "r.onerror=function(){reject(r.error);};"
                + "});"
                + "try{"
                + "var existing=await new Promise(function(resolve,reject){"
                + "try{var tx=db.transaction('images','readonly');var get=tx.objectStore('images').get('background');"
                + "tx.oncomplete=function(){resolve(get.result);};tx.onerror=function(){reject(tx.error);};}catch(e){reject(e);}"
                + "});"
                + "if(existing===undefined){"
                + "await new Promise(function(resolve,reject){"
                + "try{var tx=db.transaction('images','readwrite');tx.objectStore('images').put(value,'background');"
                + "tx.oncomplete=function(){resolve();};tx.onerror=function(){reject(tx.error);};tx.onabort=function(){reject(tx.error);};"
                + "}catch(e){reject(e);}"
                + "});"
                + "}"
                + "}finally{try{db.close();}catch(e){}}"
                + "}"
                + "}"
                + "finish(true);"
                + "}catch(e){finish(false);}"
                + "})()");
    }

    private Map<String, byte[]> readWebroot() throws IOException, InterruptedException {
        Map<String, byte[]> files = new LinkedHashMap<>();
        ProcessResult listing = runSu("find '" + MODULE_WEBROOT + "' -type f -print");
        if (listing.exit != 0) {
            throw new IOException("Could not list " + MODULE_WEBROOT + " as root."
                    + " Allow superuser access for this app and try again. "
                    + new String(listing.output, StandardCharsets.UTF_8).trim());
        }
        for (String line : new String(listing.output, StandardCharsets.UTF_8).split("\\r?\\n")) {
            String path = line.trim();
            if (!path.startsWith(MODULE_WEBROOT + "/")) continue;
            String relative = path.substring(MODULE_WEBROOT.length() + 1);
            if (relative.isEmpty() || relative.contains("..") || relative.contains("\\")) continue;
            String quoted = path.replace("'", "'\\''");
            ProcessResult content = runSu("cat '" + quoted + "'");
            if (content.exit != 0) {
                throw new IOException("Could not read " + relative + " as root. "
                        + new String(content.output, StandardCharsets.UTF_8).trim());
            }
            files.put(relative, content.output);
        }
        return files;
    }

    private Process startSu(String command) throws IOException {
        IOException last = null;
        if (!suPath.isEmpty()) {
            try {
                return new ProcessBuilder(suPath, "-c", command).start();
            } catch (IOException error) {
                last = error;
            }
        }
        for (String candidate : SU_PATHS) {
            try {
                Process process = new ProcessBuilder(candidate, "-c", command).start();
                if (!candidate.equals(suPath)) {
                    suPath = candidate;
                    Log.i(TAG, "SU " + candidate);
                }
                return process;
            } catch (IOException error) {
                last = error;
            }
        }
        throw last == null ? new IOException("su is unavailable") : last;
    }

    private ProcessResult runSu(String command) throws IOException, InterruptedException {
        Process process = startSu(command);
        process.getOutputStream().close();
        byte[] output = readAll(process.getInputStream());
        int exit = process.waitFor();
        return new ProcessResult(exit, output);
    }

    private static byte[] readAll(InputStream input) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int count;
        while ((count = input.read(buffer)) > 0) output.write(buffer, 0, count);
        return output.toByteArray();
    }

    private static final class ProcessResult {
        final int exit;
        final byte[] output;

        ProcessResult(int exit, byte[] output) {
            this.exit = exit;
            this.output = output;
        }
    }

    private static String errorPage(String message) {
        String safe = message.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
        return "<!doctype html><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                + "<style>body{margin:0;padding:24px;font:16px/1.5 sans-serif;background:#fff;color:#111}"
                + "h1{font-size:20px}code{word-break:break-word}</style>"
                + "<h1>Kagami WebUI could not start</h1><p><code>" + safe + "</code></p>"
                + "<p>Install or update the Kagami Mount Lab module, then reboot this phone and open this app again.</p>";
    }

    private void postScript(String script) {
        WebView view = webView;
        if (view == null) return;
        view.post(() -> {
            WebView current = webView;
            if (current != null) current.evaluateJavascript(script, null);
        });
    }

    private static String jsString(String value) {
        return JSONObject.quote(value == null ? "" : value);
    }

    private void runCommand(String command, String callback) {
        Process process;
        try {
            process = startSu(command);
            process.getOutputStream().close();
        } catch (IOException error) {
            postScript("(" + callback + ").emit(\"error\", {\"message\":" + jsString(error.getMessage()) + "})");
            return;
        }
        final Process running = process;
        Thread stderr = new Thread(() -> readLines(running.getErrorStream(), callback, "stderr"), "kagami-su-stderr");
        stderr.setDaemon(true);
        stderr.start();
        readLines(running.getInputStream(), callback, "stdout");
        int exit;
        try {
            exit = running.waitFor();
            stderr.join();
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            running.destroy();
            postScript("(" + callback + ").emit(\"error\", {\"message\":\"Command interrupted\"})");
            return;
        }
        postScript("(" + callback + ").emit(\"exit\", " + exit + ")");
    }

    private void readLines(InputStream stream, String callback, String channel) {
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                postScript("(" + callback + ")." + channel + ".emit(\"data\", " + jsString(line) + ")");
            }
        } catch (IOException ignored) {
            // The process closed the stream.
        }
    }

    private final class StorageBridge {
        @JavascriptInterface
        public void collect(final String json) {
            runOnUiThread(() -> onOldStorageCollected(json));
        }

        @JavascriptInterface
        public String takeMigration() {
            return migrationPayload;
        }

        @JavascriptInterface
        public void finished(final int ok) {
            runOnUiThread(() -> onMigrationFinished(ok == 1));
        }
    }

    private final class KsuBridge {
        @JavascriptInterface
        public void spawn(final String command, final String args, final String options, final String callback) {
            if (command == null || command.isEmpty() || callback == null || callback.isEmpty()) return;
            new Thread(() -> runCommand(command, callback), "kagami-su").start();
        }

        @JavascriptInterface
        public void toast(final String message) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, String.valueOf(message), Toast.LENGTH_SHORT).show());
        }
    }

    @Override
    protected void onStop() {
        super.onStop();
        if (isChangingConfigurations()) return;
        // Delay the hide so WebView can flush localStorage writes. Returning to
        // the viewer cancels it in onStart; the action button unhides and opens it.
        hideHandler.removeCallbacks(hidePackage);
        hideHandler.postDelayed(hidePackage, 2000L);
    }

    @Override
    protected void onDestroy() {
        migrating = false;
        if (webView != null) {
            webView.removeJavascriptInterface("ksu");
            webView.removeJavascriptInterface("kagamiStore");
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
