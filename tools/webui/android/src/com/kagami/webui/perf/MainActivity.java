/* SPDX-License-Identifier: Apache-2.0 */
package com.kagami.webui.perf;

import android.app.Activity;
import android.content.res.AssetManager;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.Display;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/**
 * Minimal offline WebView host for the Kagami WebUI performance harness.
 * It serves the packaged WebUI assets over loopback (the same origin rules as
 * the host app), installs the deterministic fixture and drives one measured
 * scenario. It does not collect Android RSS itself; adb does that externally.
 */
public class MainActivity extends Activity {
    private static final String TAG = "KAGAMI_ANDROID_PERF";
    private static final int CHUNK_SIZE = 2500;

    private ServerSocket server;
    private Thread serverThread;
    private WebView webView;
    private File eventLogFile;
    private float targetRefreshRate = 0f;

    private synchronized void appendEventLog(String line) {
        if (eventLogFile == null) return;
        try (FileOutputStream stream = new FileOutputStream(eventLogFile, true)) {
            stream.write((line + "\n").getBytes(StandardCharsets.UTF_8));
        } catch (IOException ignored) {
            // The file is a best-effort mirror of the KAGAMI_ANDROID_PERF logcat tag.
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        final int modules = Math.max(1, getIntent().getIntExtra("modules", 600));
        final int pressureWaitMs = Math.max(0, getIntent().getIntExtra("pressureWaitMs", 3000));
        File externalDir = getExternalFilesDir(null);
        eventLogFile = new File(externalDir != null ? externalDir : getFilesDir(), "events.log");
        //noinspection ResultOfMethodCallIgnored
        eventLogFile.delete();
        // Ask the window for the display's current mode and refresh rate so the
        // WebView follows the active screen refresh rate.
        Display display = Build.VERSION.SDK_INT >= 30 ? getDisplay() : getWindowManager().getDefaultDisplay();
        targetRefreshRate = 0f;
        if (display != null) {
            Display.Mode mode = display.getMode();
            targetRefreshRate = mode.getRefreshRate();
            WindowManager.LayoutParams attributes = getWindow().getAttributes();
            attributes.preferredDisplayModeId = mode.getModeId();
            attributes.preferredRefreshRate = mode.getRefreshRate();
            getWindow().setAttributes(attributes);
            String displayLine = "DISPLAY mode=" + mode.getModeId() + " refreshRate=" + mode.getRefreshRate()
                    + " size=" + mode.getPhysicalWidth() + "x" + mode.getPhysicalHeight();
            Log.i(TAG, displayLine);
            appendEventLog(displayLine);
        }
        try {
            server = new ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"));
            startAssetServer();
            final int port = server.getLocalPort();

            webView = new WebView(this);
            WebSettings settings = webView.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setAllowFileAccess(false);
            settings.setAllowContentAccess(false);
            settings.setMediaPlaybackRequiresUserGesture(false);
            webView.setBackgroundColor(0xFFFFFFFF);
            WebView.setWebContentsDebuggingEnabled(true);
            webView.setWebChromeClient(new WebChromeClient() {
                @Override
                public boolean onConsoleMessage(ConsoleMessage message) {
                    Log.i(TAG, "CONSOLE " + message.message());
                    return true;
                }
            });
            webView.setWebViewClient(new WebViewClient());
            webView.addJavascriptInterface(new PerfBridge(), "AndroidPerf");

            final String url = "http://127.0.0.1:" + port + "/index.html?modules=" + modules
                    + "&pressureWaitMs=" + pressureWaitMs;
            Log.i(TAG, "START " + url + " pid=" + android.os.Process.myPid());
            appendEventLog("START " + url + " pid=" + android.os.Process.myPid());
            webView.loadUrl(url);
            setContentView(webView, new ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            // setRequestedFrameRate only takes effect after the view is attached.
            webView.post(() -> {
                if (Build.VERSION.SDK_INT >= 31 && targetRefreshRate > 0f && webView != null) {
                    webView.setRequestedFrameRate(targetRefreshRate);
                }
            });
        } catch (Exception error) {
            Log.e(TAG, "FATAL " + error, error);
            finish();
        }
    }

    private static String mimeFor(String path) {
        String lower = path.toLowerCase();
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html; charset=utf-8";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "text/javascript; charset=utf-8";
        if (lower.endsWith(".css")) return "text/css; charset=utf-8";
        if (lower.endsWith(".json")) return "application/json; charset=utf-8";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".ttf")) return "font/ttf";
        return "application/octet-stream";
    }

    private void respond(Socket socket, int status, String contentType, byte[] body) throws IOException {
        OutputStream output = socket.getOutputStream();
        String reason = status == 200 ? "OK" : status == 404 ? "Not Found" : "Forbidden";
        String headers = "HTTP/1.1 " + status + " " + reason + "\r\n"
                + "Content-Type: " + contentType + "\r\n"
                + "Content-Length: " + body.length + "\r\n"
                + "Cache-Control: no-store\r\n"
                + "Connection: close\r\n\r\n";
        output.write(headers.getBytes(StandardCharsets.US_ASCII));
        output.write(body);
        output.flush();
    }

    private void startAssetServer() {
        final AssetManager assets = getAssets();
        serverThread = new Thread(() -> {
            while (server != null && !server.isClosed()) {
                try (Socket socket = server.accept()) {
                    socket.setSoTimeout(5000);
                    BufferedReader reader = new BufferedReader(
                            new InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII));
                    String requestLine = reader.readLine();
                    if (requestLine == null) continue;
                    String header;
                    while ((header = reader.readLine()) != null && !header.isEmpty()) {
                        // Consume request headers.
                    }
                    String[] parts = requestLine.split(" ");
                    if (parts.length < 2 || !"GET".equals(parts[0])) {
                        respond(socket, 404, "text/plain", new byte[0]);
                        continue;
                    }
                    String target = parts[1];
                    int query = target.indexOf('?');
                    if (query >= 0) target = target.substring(0, query);
                    String relative;
                    try {
                        relative = URLDecoder.decode(target, "UTF-8");
                    } catch (IllegalArgumentException error) {
                        respond(socket, 404, "text/plain", new byte[0]);
                        continue;
                    }
                    if (relative.isEmpty() || "/".equals(relative)) relative = "/index.html";
                    if (!relative.startsWith("/") || relative.contains("..") || relative.contains("\\")) {
                        respond(socket, 403, "text/plain", new byte[0]);
                        continue;
                    }
                    try (InputStream input = assets.open("webui" + relative)) {
                        ByteArrayOutputStream output = new ByteArrayOutputStream();
                        byte[] buffer = new byte[8192];
                        int count;
                        while ((count = input.read(buffer)) > 0) output.write(buffer, 0, count);
                        respond(socket, 200, mimeFor(relative), output.toByteArray());
                    } catch (IOException missing) {
                        respond(socket, 404, "text/plain", "Not found".getBytes(StandardCharsets.UTF_8));
                    }
                } catch (IOException ignored) {
                    // Socket timeouts and server shutdown are expected.
                }
            }
        }, "kagami-asset-server");
        serverThread.setDaemon(true);
        serverThread.start();
    }

    private final class PerfBridge {
        @JavascriptInterface
        public void event(String name, String detail) {
            String line = "EVENT " + (name == null ? "" : name) + " " + (detail == null ? "" : detail);
            Log.i(TAG, line);
            appendEventLog(line);
        }

        @JavascriptInterface
        public void logLine(String line) {
            String value = line == null ? "" : line;
            appendEventLog(value);
            int total = Math.max(1, (value.length() + CHUNK_SIZE - 1) / CHUNK_SIZE);
            for (int index = 0; index < total; index++) {
                int start = index * CHUNK_SIZE;
                int end = Math.min(value.length(), start + CHUNK_SIZE);
                Log.i(TAG, "CHUNK " + (index + 1) + "/" + total + " " + value.substring(start, end));
            }
        }
    }

    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        Log.i(TAG, "TRIM " + level);
        appendEventLog("TRIM " + level);
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.removeJavascriptInterface("AndroidPerf");
            webView.destroy();
            webView = null;
        }
        if (server != null) {
            try { server.close(); } catch (IOException ignored) {}
            server = null;
        }
        super.onDestroy();
    }
}
