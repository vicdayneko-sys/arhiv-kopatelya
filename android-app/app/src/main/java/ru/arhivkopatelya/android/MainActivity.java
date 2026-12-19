package ru.arhivkopatelya.android;

import android.app.Activity;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.view.Gravity;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteException;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.InputStream;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.Toast;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private static final String APP_URL = "https://vicdayneko-sys.github.io/arhiv-kopatelya/club/";
    private static final int FILE_CHOOSER_REQUEST = 4107;
    private WebView webView;
    private ProgressBar progress;
    private ValueCallback<Uri[]> fileCallback;
    private DownloadManager downloadManager;
    private SQLiteDatabase mendeDatabase;
    private String mendeDatabasePath;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        downloadManager = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
        getWindow().setStatusBarColor(Color.rgb(23, 19, 15));
        getWindow().setNavigationBarColor(Color.rgb(20, 17, 14));
        getWindow().getDecorView().setSystemUiVisibility(0);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(20, 17, 14));
        webView = new WebView(this);
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setIndeterminate(false);
        progress.setMax(100);
        progress.setProgressTintList(android.content.res.ColorStateList.valueOf(Color.rgb(226, 192, 120)));
        progress.setProgressBackgroundTintList(android.content.res.ColorStateList.valueOf(Color.rgb(65, 50, 35)));
        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        root.addView(progress, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, dp(3), Gravity.TOP));
        setContentView(root);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setSupportZoom(true);
        settings.setBuiltInZoomControls(false);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        webView.addJavascriptInterface(new MapDownloadBridge(), "ArhivMapsAndroid");

        webView.setBackgroundColor(Color.rgb(20, 17, 14));
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("mende".equalsIgnoreCase(uri.getScheme()) && "tiles".equalsIgnoreCase(uri.getHost())) {
                    try {
                        java.util.List<String> parts = uri.getPathSegments();
                        if (parts.size() == 3) {
                            int z = Integer.parseInt(parts.get(0));
                            int x = Integer.parseInt(parts.get(1));
                            String yText = parts.get(2).replace(".jpg", "");
                            int y = Integer.parseInt(yText);
                            int storedZ = 17 - z;
                            File dbFile = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "mende-tver.sqlitedb");
                            if (dbFile.isFile()) {
                                SQLiteDatabase db = getMendeDatabase(dbFile);
                                Cursor tile = db.rawQuery("SELECT image FROM tiles WHERE x=? AND y=? AND z=? AND s=0 LIMIT 1",
                                        new String[]{String.valueOf(x), String.valueOf(y), String.valueOf(storedZ)});
                                byte[] bytes = null;
                                if (tile.moveToFirst()) bytes = tile.getBlob(0);
                                tile.close();
                                if (bytes != null) return new WebResourceResponse("image/jpeg", null, new ByteArrayInputStream(bytes));
                            }
                        }
                    } catch (Exception ignored) {}
                    return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                            new java.util.HashMap<String, String>(), new ByteArrayInputStream(new byte[0]));
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String host = uri.getHost() == null ? "" : uri.getHost();
                if (host.equals("vicdayneko-sys.github.io")) return false;
                if ("https".equalsIgnoreCase(uri.getScheme())) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (ActivityNotFoundException ignored) {
                        Toast.makeText(MainActivity.this, "Не удалось открыть ссылку", Toast.LENGTH_SHORT).show();
                    }
                    return true;
                }
                return true;
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                progress.setProgress(newProgress);
                progress.setVisibility(newProgress >= 100 ? View.GONE : View.VISIBLE);
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                Intent intent = params.createIntent();
                intent.setType("*/*");
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                try {
                    startActivityForResult(intent, FILE_CHOOSER_REQUEST);
                    return true;
                } catch (ActivityNotFoundException e) {
                    fileCallback = null;
                    Toast.makeText(MainActivity.this, "На устройстве нет приложения для выбора файла", Toast.LENGTH_LONG).show();
                    return false;
                }
            }
        });
        if (savedInstanceState != null) webView.restoreState(savedInstanceState);
        else webView.loadUrl(APP_URL);
    }

    private synchronized SQLiteDatabase getMendeDatabase(File file) {
        if (mendeDatabase == null || !file.getAbsolutePath().equals(mendeDatabasePath) || !mendeDatabase.isOpen()) {
            if (mendeDatabase != null && mendeDatabase.isOpen()) mendeDatabase.close();
            mendeDatabase = SQLiteDatabase.openDatabase(file.getAbsolutePath(), null, SQLiteDatabase.OPEN_READONLY);
            mendeDatabasePath = file.getAbsolutePath();
        }
        return mendeDatabase;
    }

    private class MapDownloadBridge {
        @JavascriptInterface
        public String startDownload(String url, String fileName) {
            try {
                Uri uri = Uri.parse(url);
                if (!"https".equalsIgnoreCase(uri.getScheme()) || !isAllowedHost(uri.getHost())) return "";
                String safeName = fileName == null ? "map.bin" : fileName.replaceAll("[^A-Za-z0-9._-]", "_");
                if (safeName.isEmpty()) safeName = "map.bin";
                DownloadManager.Request request = new DownloadManager.Request(uri);
                request.setTitle(safeName);
                request.setDescription("Загрузка карты в Архив Копателя");
                request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                request.setAllowedOverMetered(true);
                request.setAllowedOverRoaming(false);
                java.io.File destination = new java.io.File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), safeName);
                if (destination.exists()) destination.delete();
                request.setDestinationInExternalFilesDir(MainActivity.this, Environment.DIRECTORY_DOWNLOADS, safeName);
                long id = downloadManager.enqueue(request);
                return Long.toString(id);
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public boolean hasMapFile() {
            File file = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "mende-tver.sqlitedb");
            if (!file.isFile() || file.length() == 0) return false;
            SQLiteDatabase check = null;
            Cursor cursor = null;
            try {
                check = SQLiteDatabase.openDatabase(file.getAbsolutePath(), null, SQLiteDatabase.OPEN_READONLY);
                cursor = check.rawQuery("PRAGMA quick_check", null);
                if (!cursor.moveToFirst() || !"ok".equalsIgnoreCase(cursor.getString(0))) return false;
                cursor.close(); cursor = null;
                cursor = check.rawQuery("SELECT COUNT(*) FROM tiles", null);
                return cursor.moveToFirst() && cursor.getLong(0) > 0;
            } catch (Exception e) {
                return false;
            } finally {
                if (cursor != null) cursor.close();
                if (check != null && check.isOpen()) check.close();
            }
        }

        @JavascriptInterface
        public boolean deleteMapFile(String fileName) {
            if (!"mende-tver.sqlitedb".equals(fileName)) return false;
            try {
                if (mendeDatabase != null && mendeDatabase.isOpen()) mendeDatabase.close();
                mendeDatabase = null;
                mendeDatabasePath = null;
                File file = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "mende-tver.sqlitedb");
                return !file.exists() || file.delete();
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public String getDownloadState(String idText) {
            JSONObject result = new JSONObject();
            Cursor cursor = null;
            try {
                long id = Long.parseLong(idText);
                DownloadManager.Query query = new DownloadManager.Query().setFilterById(id);
                cursor = downloadManager.query(query);
                if (cursor == null || !cursor.moveToFirst()) {
                    result.put("status", "missing");
                    return result.toString();
                }
                int status = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                long downloaded = cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
                long total = cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
                String state = "pending";
                if (status == DownloadManager.STATUS_RUNNING) state = "running";
                else if (status == DownloadManager.STATUS_PAUSED) state = "paused";
                else if (status == DownloadManager.STATUS_SUCCESSFUL) state = "complete";
                else if (status == DownloadManager.STATUS_FAILED) state = "failed";
                result.put("status", state);
                result.put("downloaded", downloaded);
                result.put("total", total);
                result.put("percent", total > 0 ? Math.min(100, (downloaded * 100.0) / total) : 0);
                if (status == DownloadManager.STATUS_FAILED) {
                    result.put("reason", cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON)));
                }
            } catch (Exception e) {
                try { result.put("status", "error"); result.put("message", e.getMessage()); } catch (Exception ignored) {}
            } finally {
                if (cursor != null) cursor.close();
            }
            return result.toString();
        }

        private boolean isAllowedHost(String host) {
            if (host == null) return false;
            return host.equals("github.com") || host.equals("objects.githubusercontent.com")
                    || host.equals("release-assets.githubusercontent.com")
                    || host.equals("huggingface.co") || host.endsWith(".huggingface.co")
                    || host.equals("hf.co") || host.endsWith(".hf.co")
                    || host.endsWith(".githubusercontent.com");
        }
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQUEST && fileCallback != null) {
            Uri[] results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
            fileCallback.onReceiveValue(results);
            fileCallback = null;
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) webView.saveState(outState);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        if (fileCallback != null) fileCallback.onReceiveValue(null);
        if (webView != null) { webView.stopLoading(); webView.destroy(); }
        if (mendeDatabase != null && mendeDatabase.isOpen()) mendeDatabase.close();
        mendeDatabase = null;
        super.onDestroy();
    }
}