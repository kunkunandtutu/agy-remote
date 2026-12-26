package dev.agyremote.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.RectF;
import android.media.ExifInterface;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

public class MainActivity extends Activity {
    public static final String EXTRA_CONVERSATION_ID = "extra_conversation_id";

    private static final int COLOR_LIGHT_BAR = Color.parseColor("#ffffff");
    private static final int COLOR_DARK_BAR = Color.parseColor("#161b22");
    private static final int REQ_FILE_CHOOSER = 1001;
    private static final int REQ_POST_NOTIFICATIONS = 1002;
    private static final long MAX_SHARE_UPLOAD_BYTES = 25L * 1024L * 1024L;
    private static final long IMAGE_COMPRESS_MIN_BYTES = 150L * 1024L;
    private static final int IMAGE_COMPRESS_MAX_LONG_NORMAL = 1600;
    private static final int IMAGE_COMPRESS_MAX_SHORT_TALL = 1080;
    private static final int IMAGE_COMPRESS_MAX_LONG_HARD = 8192;
    private static final double IMAGE_COMPRESS_TALL_ASPECT = 1.85;
    private static final int IMAGE_COMPRESS_JPEG_QUALITY = 78;
    private static final double IMAGE_COMPRESS_MAX_RATIO = 0.95;
    private static final int MAX_SHARE_FILES = 12;
    private static final String PREFS_APP = "agy_remote_app_prefs";
    private static final String KEY_NOTIF_ASKED = "notif_perm_asked";
    private static final String AUTH_COOKIE_NAME = "agy_remote_token";
    private static final String SETUP_BASE_URL = "https://setup.agyremote.invalid/";
    private static final Pattern UUID_PATTERN = Pattern.compile(
            "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
    );

    private FrameLayout rootLayout;
    private WebView webView;
    private boolean isDarkTheme;
    private boolean hasBeenPaused = false;
    private boolean pendingReconnectOnResume = false;
    private boolean webReady = false;
    private boolean showingLocalPage = false;
    private long lastBackPressMs = 0L;
    private OnBackInvokedCallback backCallback;
    private ValueCallback<Uri[]> filePathCallback;

    private String pendingDeepLinkCid = null;
    private String pendingSharePayloadJson = null;
    private boolean pendingStartWatchAfterPerm = false;
    private int pendingWatchCount = 1;
    private int lastKnownActiveCount = 0;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private ConnectivityManager connectivityManager;
    private ConnectivityManager.NetworkCallback networkCallback;
    private Network lastActiveNetwork;
    private boolean networkWasLost = false;
    private Runnable pendingNetRetry1;
    private Runnable pendingNetRetry2;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        NotifyWatchService.ensureChannels(this);

        int nightMask = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        isDarkTheme = (nightMask == Configuration.UI_MODE_NIGHT_YES);

        rootLayout = new FrameLayout(this);
        rootLayout.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));

        webView = new WebView(this);
        webView.setLayoutParams(new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
        ));
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        rootLayout.addView(webView);
        setContentView(rootLayout);

        setupEdgeToEdgeAndInsets();
        applyBarTheme(isDarkTheme);
        configureWebView();
        registerBackNavigation();
        registerNetworkCallback();

        boolean handledPairing = false;
        if (savedInstanceState == null) {
            handledPairing = handleIncomingIntent(getIntent());
        }

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        }

        if (!BoardConfig.isConfigured(this)) {
            showSetupWelcomePage();
            if (!handledPairing) {
                mainHandler.post(() -> showServerConfigDialog(true, null));
            }
        } else if (webView.getUrl() == null || webView.getUrl().isEmpty() || !isTrustedWebUrl()) {
            loadConfiguredBoard();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingIntent(intent);
    }

    private String getActiveOrigin() {
        return BoardConfig.getOrigin(this);
    }

    private String getActiveBoardUrl() {
        return BoardConfig.getBoardUrl(this);
    }

    private void syncAuthCookieForOrigin(String origin, String token) {
        if (origin == null || origin.isEmpty()) return;
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            cm.setAcceptThirdPartyCookies(webView, false);
            if (token != null && !token.trim().isEmpty()) {
                cm.setCookie(origin, AUTH_COOKIE_NAME + "=" + token.trim() + "; Path=/; SameSite=Lax");
            } else {
                cm.setCookie(origin, AUTH_COOKIE_NAME + "=; Path=/; Max-Age=0");
            }
            cm.flush();
        } catch (Exception ignored) {
        }
    }

    private void loadConfiguredBoard() {
        String origin = getActiveOrigin();
        if (origin.isEmpty()) {
            showSetupWelcomePage();
            return;
        }
        webReady = false;
        showingLocalPage = false;
        syncAuthCookieForOrigin(origin, BoardConfig.getToken(this));
        webView.loadUrl(origin + "/");
    }

    private void setupEdgeToEdgeAndInsets() {
        Window win = getWindow();
        if (Build.VERSION.SDK_INT >= 30) {
            win.setDecorFitsSystemWindows(false);
            rootLayout.setOnApplyWindowInsetsListener((v, insets) -> {
                Insets bars = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()
                );
                Insets ime = insets.getInsets(WindowInsets.Type.ime());
                int bottom = Math.max(bars.bottom, ime.bottom);
                v.setPadding(bars.left, bars.top, bars.right, bottom);
                return WindowInsets.CONSUMED;
            });
        } else {
            rootLayout.setFitsSystemWindows(true);
        }
    }

    @SuppressWarnings("deprecation")
    private void applyBarTheme(boolean dark) {
        isDarkTheme = dark;
        int bg = dark ? COLOR_DARK_BAR : COLOR_LIGHT_BAR;
        rootLayout.setBackgroundColor(bg);
        if (webView != null) {
            webView.setBackgroundColor(bg);
        }
        Window win = getWindow();
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController ctrl = win.getInsetsController();
            if (ctrl != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                ctrl.setSystemBarsAppearance(dark ? 0 : mask, mask);
            }
        } else {
            win.setStatusBarColor(bg);
            win.setNavigationBarColor(bg);
            View decor = win.getDecorView();
            int flags = decor.getSystemUiVisibility();
            if (dark) {
                flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            } else {
                flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            }
            decor.setSystemUiVisibility(flags);
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebView() {
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setCacheMode(WebSettings.LOAD_DEFAULT);
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        ws.setUseWideViewPort(true);
        ws.setLoadWithOverviewMode(true);
        ws.setBuiltInZoomControls(false);
        ws.setDisplayZoomControls(false);
        ws.setSupportZoom(false);
        ws.setTextZoom(100);
        ws.setAllowContentAccess(true);
        ws.setUserAgentString(ws.getUserAgentString() + " AGYRemoteApp/" + BuildConfig.VERSION_NAME);

        webView.addJavascriptInterface(new BoardBridge(), "AndroidBridge");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return false;
                String s = uri.toString();
                String origin = getActiveOrigin();
                if (!origin.isEmpty() && s.startsWith(origin)) {
                    return false;
                }
                String scheme = uri.getScheme();
                if ("http".equalsIgnoreCase(scheme)
                        || "https".equalsIgnoreCase(scheme)
                        || "mailto".equalsIgnoreCase(scheme)) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    } catch (Exception ignored) {
                    }
                    return true;
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request == null || !request.isForMainFrame()) {
                    return;
                }
                webReady = false;
                String desc = error != null && error.getDescription() != null
                        ? error.getDescription().toString()
                        : "无法连接到服务";
                showOfflinePage(desc);
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton("确定", (d, w) -> result.confirm())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton("确定", (d, w) -> result.confirm())
                        .setNegativeButton("取消", (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String message, String defaultValue, JsPromptResult result) {
                LinearLayout box = new LinearLayout(MainActivity.this);
                box.setOrientation(LinearLayout.VERTICAL);
                int pad = (int) (20 * getResources().getDisplayMetrics().density);
                box.setPadding(pad, pad / 2, pad, 0);

                EditText input = new EditText(MainActivity.this);
                input.setSingleLine(true);
                input.setText(defaultValue == null ? "" : defaultValue);
                input.setSelection(input.getText().length());
                box.addView(input);

                new AlertDialog.Builder(MainActivity.this)
                        .setTitle(message)
                        .setView(box)
                        .setPositiveButton("确定", (d, w) -> result.confirm(input.getText().toString()))
                        .setNegativeButton("取消", (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onShowFileChooser(
                    WebView view,
                    ValueCallback<Uri[]> callback,
                    FileChooserParams params
            ) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                    filePathCallback = null;
                }
                filePathCallback = callback;

                boolean allowMultiple = params != null
                        && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
                boolean imageOnly = false;
                if (params != null) {
                    String[] accepts = params.getAcceptTypes();
                    if (accepts != null && accepts.length > 0) {
                        boolean sawAny = false;
                        boolean allImage = true;
                        for (String raw : accepts) {
                            if (raw == null) continue;
                            for (String part : raw.split(",")) {
                                String t = part.trim().toLowerCase();
                                if (t.isEmpty()) continue;
                                sawAny = true;
                                if (!t.startsWith("image/")) {
                                    allImage = false;
                                }
                            }
                        }
                        imageOnly = sawAny && allImage;
                    }
                }

                Intent primary;
                if (imageOnly && Build.VERSION.SDK_INT >= 33) {
                    primary = new Intent(MediaStore.ACTION_PICK_IMAGES);
                    if (allowMultiple) {
                        int maxLimit = Math.min(MediaStore.getPickImagesMaxLimit(), 12);
                        primary.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, Math.max(2, maxLimit));
                    }
                } else if (imageOnly) {
                    primary = new Intent(Intent.ACTION_GET_CONTENT);
                    primary.addCategory(Intent.CATEGORY_OPENABLE);
                    primary.setType("image/*");
                    if (allowMultiple) {
                        primary.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    }
                } else {
                    primary = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    primary.addCategory(Intent.CATEGORY_OPENABLE);
                    primary.setType("*/*");
                    if (allowMultiple) {
                        primary.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    }
                }

                try {
                    startActivityForResult(primary, REQ_FILE_CHOOSER);
                    return true;
                } catch (ActivityNotFoundException | SecurityException e) {
                    try {
                        Intent fallback = new Intent(Intent.ACTION_GET_CONTENT);
                        fallback.addCategory(Intent.CATEGORY_OPENABLE);
                        fallback.setType(imageOnly ? "image/*" : "*/*");
                        if (allowMultiple) {
                            fallback.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                        }
                        startActivityForResult(fallback, REQ_FILE_CHOOSER);
                        return true;
                    } catch (Exception ex) {
                        if (filePathCallback != null) {
                            filePathCallback.onReceiveValue(null);
                            filePathCallback = null;
                        }
                        Toast.makeText(MainActivity.this, "无法打开系统文件选择器", Toast.LENGTH_SHORT).show();
                        return false;
                    }
                }
            }
        });
    }

    // -----------------------------------------------------------------------
    // Native Server Configuration Dialog (Multi-Host + Pairing Import + Test)
    // -----------------------------------------------------------------------

    private int dp(int v) {
        return (int) (v * getResources().getDisplayMetrics().density + 0.5f);
    }

    private void showServerConfigDialog(boolean required, BoardConfig.ParsedPairing prefill) {
        if (isFinishing() || isDestroyed()) return;

        ScrollView scroll = new ScrollView(this);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(20), dp(12), dp(20), dp(6));
        scroll.addView(box);

        TextView tip = new TextView(this);
        tip.setText("请输入电脑端组网 IP 与端口（如 10.x.x.x:4090），或点击下方直接导入桌面端安装脚本生成的配对串。");
        tip.setTextSize(12.5f);
        tip.setPadding(0, 0, 0, dp(10));
        box.addView(tip);

        LinearLayout quickRow = new LinearLayout(this);
        quickRow.setOrientation(LinearLayout.HORIZONTAL);
        quickRow.setPadding(0, 0, 0, dp(10));

        Button pasteBtn = new Button(this);
        pasteBtn.setText("粘贴配对串");
        pasteBtn.setAllCaps(false);
        LinearLayout.LayoutParams lp1 = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        lp1.rightMargin = dp(6);
        quickRow.addView(pasteBtn, lp1);

        List<BoardConfig.ServerProfile> saved = BoardConfig.getSavedProfiles(this);
        Button switchBtn = new Button(this);
        switchBtn.setText("已保存 (" + saved.size() + ")");
        switchBtn.setAllCaps(false);
        switchBtn.setEnabled(!saved.isEmpty());
        LinearLayout.LayoutParams lp2 = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        quickRow.addView(switchBtn, lp2);
        box.addView(quickRow);

        TextView lblOrigin = new TextView(this);
        lblOrigin.setText("服务器地址（必填）");
        lblOrigin.setTextSize(12f);
        box.addView(lblOrigin);

        EditText etOrigin = new EditText(this);
        etOrigin.setSingleLine(true);
        etOrigin.setHint("例如 http://10.0.0.2:4090");
        etOrigin.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        box.addView(etOrigin);

        TextView lblToken = new TextView(this);
        lblToken.setText("访问口令 Token（免密模式可留空）");
        lblToken.setTextSize(12f);
        lblToken.setPadding(0, dp(8), 0, 0);
        box.addView(lblToken);

        EditText etToken = new EditText(this);
        etToken.setSingleLine(true);
        etToken.setHint("BOARD_ACCESS_TOKEN");
        etToken.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD);
        box.addView(etToken);

        TextView lblName = new TextView(this);
        lblName.setText("电脑备注名（可选）");
        lblName.setTextSize(12f);
        lblName.setPadding(0, dp(8), 0, 0);
        box.addView(lblName);

        EditText etName = new EditText(this);
        etName.setSingleLine(true);
        etName.setHint("例如 公司电脑 / 家里 Mac");
        box.addView(etName);

        TextView statusText = new TextView(this);
        statusText.setTextSize(12f);
        statusText.setTextColor(Color.parseColor("#dc2626"));
        statusText.setPadding(0, dp(8), 0, 0);
        statusText.setVisibility(View.GONE);
        box.addView(statusText);

        if (prefill != null) {
            etOrigin.setText(prefill.origin);
            etToken.setText(prefill.token);
            etName.setText(prefill.name);
        } else if (BoardConfig.isConfigured(this)) {
            etOrigin.setText(BoardConfig.getOrigin(this));
            etToken.setText(BoardConfig.getToken(this));
            etName.setText(BoardConfig.getName(this));
        }

        pasteBtn.setOnClickListener(v -> {
            String clipText = readClipboardText();
            if (clipText.isEmpty()) {
                Toast.makeText(this, "剪贴板为空", Toast.LENGTH_SHORT).show();
                return;
            }
            BoardConfig.ParsedPairing parsed = BoardConfig.parsePairingString(clipText);
            if (parsed == null || parsed.origin.isEmpty()) {
                Toast.makeText(this, "剪贴板未识别到有效的服务器地址或配对串", Toast.LENGTH_SHORT).show();
                return;
            }
            etOrigin.setText(parsed.origin);
            if (!parsed.token.isEmpty()) etToken.setText(parsed.token);
            if (!parsed.name.isEmpty()) etName.setText(parsed.name);
            statusText.setVisibility(View.GONE);
            Toast.makeText(this, "已解析配对信息，点击连接测试", Toast.LENGTH_SHORT).show();
        });

        AlertDialog.Builder builder = new AlertDialog.Builder(this)
                .setTitle("连接电脑端 AGY Remote")
                .setView(scroll)
                .setCancelable(!required)
                .setPositiveButton("测试并连接", null)
                .setNeutralButton("仅保存", null);
        if (!required) {
            builder.setNegativeButton("取消", null);
        }

        AlertDialog dialog = builder.create();

        switchBtn.setOnClickListener(v -> showSavedProfilesDialog(selected -> {
            etOrigin.setText(selected.origin);
            etToken.setText(selected.token);
            etName.setText(selected.name);
            statusText.setVisibility(View.GONE);
        }, () -> {
            List<BoardConfig.ServerProfile> fresh = BoardConfig.getSavedProfiles(this);
            switchBtn.setText("已保存 (" + fresh.size() + ")");
            switchBtn.setEnabled(!fresh.isEmpty());
        }));

        dialog.setOnShowListener(d -> {
            Button posBtn = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
            Button neuBtn = dialog.getButton(AlertDialog.BUTTON_NEUTRAL);

            neuBtn.setOnClickListener(v -> {
                String norm = BoardConfig.normalizeOrigin(etOrigin.getText().toString());
                if (norm.isEmpty()) {
                    statusText.setText("请输入有效的服务器地址（例如 http://10.x.x.x:4090）");
                    statusText.setVisibility(View.VISIBLE);
                    return;
                }
                applyAndLoadServer(etName.getText().toString(), norm, etToken.getText().toString());
                dialog.dismiss();
            });

            posBtn.setOnClickListener(v -> {
                String norm = BoardConfig.normalizeOrigin(etOrigin.getText().toString());
                if (norm.isEmpty()) {
                    statusText.setText("请输入有效的服务器地址（例如 http://10.x.x.x:4090）");
                    statusText.setVisibility(View.VISIBLE);
                    return;
                }
                String tok = etToken.getText().toString().trim();
                String nm = etName.getText().toString().trim();

                posBtn.setEnabled(false);
                neuBtn.setEnabled(false);
                posBtn.setText("检测中…");
                statusText.setTextColor(Color.parseColor("#0f766e"));
                statusText.setText("正在连接 " + norm + " …");
                statusText.setVisibility(View.VISIBLE);

                new Thread(() -> {
                    String err = verifyServerConnection(norm, tok);
                    runOnUiThread(() -> {
                        if (isFinishing() || isDestroyed()) return;
                        posBtn.setEnabled(true);
                        neuBtn.setEnabled(true);
                        posBtn.setText("测试并连接");
                        if (err == null) {
                            applyAndLoadServer(nm, norm, tok);
                            dialog.dismiss();
                            Toast.makeText(MainActivity.this, "已连接到 " + norm, Toast.LENGTH_SHORT).show();
                        } else {
                            statusText.setTextColor(Color.parseColor("#dc2626"));
                            statusText.setText(err);
                            statusText.setVisibility(View.VISIBLE);
                        }
                    });
                }, "agy-conn-test").start();
            });
        });

        dialog.show();
    }

    private interface ProfileCallback {
        void onSelected(BoardConfig.ServerProfile profile);
    }

    private void showSavedProfilesDialog(ProfileCallback onSelect, Runnable onListChanged) {
        List<BoardConfig.ServerProfile> profiles = BoardConfig.getSavedProfiles(this);
        if (profiles.isEmpty()) {
            Toast.makeText(this, "暂无已保存的电脑节点", Toast.LENGTH_SHORT).show();
            return;
        }
        String[] labels = new String[profiles.size()];
        for (int i = 0; i < profiles.size(); i++) {
            labels[i] = profiles.get(i).displayLabel();
        }
        new AlertDialog.Builder(this)
                .setTitle("选择已保存的电脑")
                .setItems(labels, (d, which) -> onSelect.onSelected(profiles.get(which)))
                .setNeutralButton("删除某一项", (d, w) -> {
                    new AlertDialog.Builder(this)
                            .setTitle("点击要移除的节点")
                            .setItems(labels, (d2, which2) -> {
                                BoardConfig.removeProfile(this, profiles.get(which2).origin);
                                onListChanged.run();
                                Toast.makeText(this, "已移除", Toast.LENGTH_SHORT).show();
                            })
                            .setNegativeButton("取消", null)
                            .show();
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private void applyAndLoadServer(String name, String origin, String token) {
        BoardConfig.saveActive(this, name, origin, token);
        NotifyWatchService.notifyConfigChanged(this);
        loadConfiguredBoard();
    }

    private String verifyServerConnection(String origin, String token) {
        HttpURLConnection healthConn = null;
        boolean authRequired = false;
        try {
            URL url = new URL(origin + "/api/health");
            healthConn = (HttpURLConnection) url.openConnection();
            healthConn.setRequestMethod("GET");
            healthConn.setConnectTimeout(5000);
            healthConn.setReadTimeout(5000);
            int code = healthConn.getResponseCode();
            if (code != 200) {
                return "服务返回异常状态 (HTTP " + code + ")";
            }
            String body = readStreamUtf8(healthConn.getInputStream());
            JSONObject obj = new JSONObject(body);
            if (!obj.optBoolean("ok", false)) {
                return "目标服务不是有效的 AGY Remote 实例";
            }
            authRequired = obj.optBoolean("auth_required", false);
        } catch (Exception e) {
            return "无法连接到 " + origin + "，请确认内网组网已连通且电脑端服务已启动 (" + e.getMessage() + ")";
        } finally {
            if (healthConn != null) healthConn.disconnect();
        }

        if (!authRequired) {
            return null;
        }
        if (token == null || token.trim().isEmpty()) {
            return "该电脑已开启访问口令保护，请填写 Access Token";
        }

        HttpURLConnection loginConn = null;
        try {
            URL url = new URL(origin + "/api/auth/login");
            loginConn = (HttpURLConnection) url.openConnection();
            loginConn.setRequestMethod("POST");
            loginConn.setDoOutput(true);
            loginConn.setConnectTimeout(5000);
            loginConn.setReadTimeout(5000);
            loginConn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            JSONObject payload = new JSONObject();
            payload.put("token", token.trim());
            byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
            loginConn.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream os = loginConn.getOutputStream()) {
                os.write(bytes);
                os.flush();
            }
            int code = loginConn.getResponseCode();
            if (code == 200) {
                return null;
            }
            if (code == 401) {
                return "访问口令不正确，请核对电脑端 BOARD_ACCESS_TOKEN";
            }
            return "口令校验失败 (HTTP " + code + ")";
        } catch (Exception e) {
            return "校验口令失败：" + e.getMessage();
        } finally {
            if (loginConn != null) loginConn.disconnect();
        }
    }

    private String readClipboardText() {
        try {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null || !cm.hasPrimaryClip()) return "";
            ClipData clip = cm.getPrimaryClip();
            if (clip == null || clip.getItemCount() == 0) return "";
            CharSequence cs = clip.getItemAt(0).coerceToText(this);
            return cs == null ? "" : cs.toString().trim();
        } catch (Exception e) {
            return "";
        }
    }

    // -----------------------------------------------------------------------
    // Deep Link, Pairing URI & Incoming System Share (ACTION_SEND)
    // -----------------------------------------------------------------------

    @SuppressWarnings("deprecation")
    private boolean handleIncomingIntent(Intent intent) {
        if (intent == null) return false;

        // 0. Pairing Deep Link: agyremote://connect?url=...&token=...
        if (Intent.ACTION_VIEW.equals(intent.getAction()) && intent.getData() != null) {
            Uri data = intent.getData();
            if ("agyremote".equalsIgnoreCase(data.getScheme())) {
                intent.setAction(Intent.ACTION_MAIN);
                intent.setData(null);
                BoardConfig.ParsedPairing parsed = BoardConfig.parsePairingString(data.toString());
                if (parsed != null && !parsed.origin.isEmpty()) {
                    mainHandler.post(() -> showServerConfigDialog(!BoardConfig.isConfigured(this), parsed));
                    return true;
                }
            }
        }

        // 1. Notification Deep Link
        String cid = intent.getStringExtra(EXTRA_CONVERSATION_ID);
        if (cid != null && UUID_PATTERN.matcher(cid.trim()).matches()) {
            intent.removeExtra(EXTRA_CONVERSATION_ID);
            deliverDeepLinkToWeb(cid.trim());
            return false;
        }

        // 2. External System Share
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            return false;
        }

        if (!BoardConfig.isConfigured(this)) {
            Toast.makeText(this, "请先配置电脑端服务器地址再分享附件", Toast.LENGTH_LONG).show();
            return false;
        }

        String sharedText = intent.getStringExtra(Intent.EXTRA_TEXT);
        String sharedSubject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        StringBuilder textBuf = new StringBuilder();
        if (sharedSubject != null && !sharedSubject.trim().isEmpty()) {
            String sub = sharedSubject.trim();
            if (sharedText == null || !sharedText.contains(sub)) {
                textBuf.append(sub);
            }
        }
        if (sharedText != null && !sharedText.trim().isEmpty()) {
            if (textBuf.length() > 0) textBuf.append("\n");
            textBuf.append(sharedText.trim());
        }
        final String finalText = textBuf.toString();

        Set<Uri> uriSet = new LinkedHashSet<>();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri u = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (u != null) uriSet.add(u);
        } else {
            ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) {
                for (Uri u : list) {
                    if (u != null) uriSet.add(u);
                }
            }
        }
        ClipData clip = intent.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null) uriSet.add(u);
            }
        }

        intent.setAction(Intent.ACTION_MAIN);
        intent.removeExtra(Intent.EXTRA_TEXT);
        intent.removeExtra(Intent.EXTRA_SUBJECT);
        intent.removeExtra(Intent.EXTRA_STREAM);

        List<Uri> uris = new ArrayList<>();
        for (Uri u : uriSet) {
            if (uris.size() >= MAX_SHARE_FILES) break;
            uris.add(u);
        }

        if (finalText.isEmpty() && uris.isEmpty()) {
            return false;
        }

        if (uris.isEmpty()) {
            try {
                JSONObject payload = new JSONObject();
                payload.put("text", finalText);
                payload.put("attachments", new JSONArray());
                payload.put("errors", new JSONArray());
                deliverShareToWeb(payload.toString());
            } catch (Exception ignored) {
            }
            return false;
        }

        Toast.makeText(this, "正在接收分享的 " + uris.size() + " 个附件…", Toast.LENGTH_SHORT).show();
        final List<Uri> uploadUris = uris;
        new Thread(() -> processSharedUrisAndDeliver(finalText, uploadUris), "agy-share-upload").start();
        return false;
    }

    private void processSharedUrisAndDeliver(String text, List<Uri> uris) {
        JSONArray attachments = new JSONArray();
        JSONArray errors = new JSONArray();

        for (int i = 0; i < uris.size(); i++) {
            Uri uri = uris.get(i);
            File tmpFile = null;
            File compressedFile = null;
            try {
                String mime = getContentResolver().getType(uri);
                if (mime == null || mime.trim().isEmpty()) {
                    mime = "application/octet-stream";
                }
                String displayName = resolveUriDisplayName(uri, mime, i + 1);

                tmpFile = File.createTempFile("agy_share_", ".bin", getCacheDir());
                long total = 0L;
                try (InputStream in = getContentResolver().openInputStream(uri);
                     OutputStream out = new FileOutputStream(tmpFile)) {
                    if (in == null) {
                        throw new RuntimeException("无法读取分享文件");
                    }
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        total += n;
                        if (total > MAX_SHARE_UPLOAD_BYTES) {
                            throw new RuntimeException("文件超过 25MB 上限：" + displayName);
                        }
                        out.write(buf, 0, n);
                    }
                }
                if (total <= 0L) {
                    throw new RuntimeException("跳过空文件：" + displayName);
                }

                File uploadFile = tmpFile;
                String uploadName = displayName;
                String uploadMime = mime;
                if (shouldCompressImageFile(displayName, mime, total)) {
                    compressedFile = compressImageToJpeg(tmpFile);
                    if (compressedFile != null
                            && compressedFile.length() > 0L
                            && compressedFile.length() < total * IMAGE_COMPRESS_MAX_RATIO) {
                        uploadFile = compressedFile;
                        uploadName = renameImageToJpg(displayName);
                        uploadMime = "image/jpeg";
                    }
                }

                JSONObject att = uploadTempFileToBoard(uploadFile, uploadName, uploadMime);
                attachments.put(att);
            } catch (Exception ex) {
                String msg = ex.getMessage();
                errors.put(msg != null && !msg.isEmpty() ? msg : "上传分享文件失败");
            } finally {
                if (compressedFile != null) {
                    //noinspection ResultOfMethodCallIgnored
                    compressedFile.delete();
                }
                if (tmpFile != null) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpFile.delete();
                }
            }
        }

        try {
            JSONObject payload = new JSONObject();
            payload.put("text", text == null ? "" : text);
            payload.put("attachments", attachments);
            payload.put("errors", errors);
            final String json = payload.toString();
            runOnUiThread(() -> deliverShareToWeb(json));
        } catch (Exception ignored) {
        }
    }

    private String resolveUriDisplayName(Uri uri, String mime, int index) {
        String name = null;
        try (Cursor c = getContentResolver().query(
                uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null
        )) {
            if (c != null && c.moveToFirst()) {
                int col = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (col >= 0) {
                    name = c.getString(col);
                }
            }
        } catch (Exception ignored) {
        }
        if (name == null || name.trim().isEmpty()) {
            String lastSeg = uri.getLastPathSegment();
            if (lastSeg != null && !lastSeg.trim().isEmpty()) {
                int slash = lastSeg.lastIndexOf('/');
                name = slash >= 0 ? lastSeg.substring(slash + 1) : lastSeg;
            }
        }
        if (name == null || name.trim().isEmpty()) {
            String ext = guessExtFromMime(mime);
            name = "share_" + index + ext;
        }
        return name.trim();
    }

    private String guessExtFromMime(String mime) {
        if (mime == null) return ".bin";
        String m = mime.toLowerCase();
        if (m.contains("jpeg") || m.contains("jpg")) return ".jpg";
        if (m.contains("png")) return ".png";
        if (m.contains("webp")) return ".webp";
        if (m.contains("gif")) return ".gif";
        if (m.contains("pdf")) return ".pdf";
        if (m.contains("markdown")) return ".md";
        if (m.contains("json")) return ".json";
        if (m.startsWith("text/")) return ".txt";
        return ".bin";
    }

    private boolean shouldCompressImageFile(String name, String mime, long sizeBytes) {
        if (sizeBytes < IMAGE_COMPRESS_MIN_BYTES) return false;
        String m = mime == null ? "" : mime.toLowerCase().trim();
        String n = name == null ? "" : name.toLowerCase().trim();
        if ("image/gif".equals(m) || "image/svg+xml".equals(m) || n.endsWith(".gif") || n.endsWith(".svg")) {
            return false;
        }
        return m.startsWith("image/")
                || n.endsWith(".png")
                || n.endsWith(".jpg")
                || n.endsWith(".jpeg")
                || n.endsWith(".webp")
                || n.endsWith(".bmp")
                || n.endsWith(".heic")
                || n.endsWith(".heif")
                || n.endsWith(".avif");
    }

    private String renameImageToJpg(String name) {
        String base = name == null ? "" : name.trim();
        if (base.isEmpty()) return "image.jpg";
        String lower = base.toLowerCase();
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return base;
        int dot = base.lastIndexOf('.');
        if (dot > 0) return base.substring(0, dot) + ".jpg";
        return base + ".jpg";
    }

    private File compressImageToJpeg(File srcFile) {
        File outFile = null;
        Bitmap decoded = null;
        Bitmap canvasBmp = null;
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(srcFile.getAbsolutePath(), bounds);
            int rawW = bounds.outWidth;
            int rawH = bounds.outHeight;
            if (rawW <= 0 || rawH <= 0) return null;

            int orientation = ExifInterface.ORIENTATION_NORMAL;
            try {
                ExifInterface exif = new ExifInterface(srcFile.getAbsolutePath());
                orientation = exif.getAttributeInt(
                        ExifInterface.TAG_ORIENTATION,
                        ExifInterface.ORIENTATION_NORMAL
                );
            } catch (Throwable ignored) {
            }

            boolean swapWH = orientation == ExifInterface.ORIENTATION_ROTATE_90
                    || orientation == ExifInterface.ORIENTATION_ROTATE_270
                    || orientation == ExifInterface.ORIENTATION_TRANSPOSE
                    || orientation == ExifInterface.ORIENTATION_TRANSVERSE;
            int visualW = swapWH ? rawH : rawW;
            int visualH = swapWH ? rawW : rawH;
            int shortSide = Math.min(visualW, visualH);
            int longSide = Math.max(visualW, visualH);
            double aspect = (double) longSide / (double) shortSide;
            double scale = 1.0;
            if (aspect <= IMAGE_COMPRESS_TALL_ASPECT) {
                if (longSide > IMAGE_COMPRESS_MAX_LONG_NORMAL) {
                    scale = (double) IMAGE_COMPRESS_MAX_LONG_NORMAL / (double) longSide;
                }
            } else {
                if (shortSide > IMAGE_COMPRESS_MAX_SHORT_TALL) {
                    scale = (double) IMAGE_COMPRESS_MAX_SHORT_TALL / (double) shortSide;
                }
                if (longSide * scale > IMAGE_COMPRESS_MAX_LONG_HARD) {
                    scale = (double) IMAGE_COMPRESS_MAX_LONG_HARD / (double) longSide;
                }
            }
            int dstW = Math.max(1, (int) Math.round(visualW * scale));
            int dstH = Math.max(1, (int) Math.round(visualH * scale));
            int reqRawW = swapWH ? dstH : dstW;
            int reqRawH = swapWH ? dstW : dstH;

            int sampleSize = 1;
            while ((rawW / (sampleSize * 2)) >= reqRawW && (rawH / (sampleSize * 2)) >= reqRawH) {
                sampleSize *= 2;
            }

            BitmapFactory.Options decodeOpts = new BitmapFactory.Options();
            decodeOpts.inSampleSize = sampleSize;
            decodeOpts.inPreferredConfig = Bitmap.Config.ARGB_8888;
            decoded = BitmapFactory.decodeFile(srcFile.getAbsolutePath(), decodeOpts);
            if (decoded == null || decoded.getWidth() <= 0 || decoded.getHeight() <= 0) {
                return null;
            }

            Matrix matrix = new Matrix();
            float sx = (float) reqRawW / (float) decoded.getWidth();
            float sy = (float) reqRawH / (float) decoded.getHeight();
            matrix.postScale(sx, sy);
            switch (orientation) {
                case ExifInterface.ORIENTATION_FLIP_HORIZONTAL:
                    matrix.postScale(-1f, 1f);
                    break;
                case ExifInterface.ORIENTATION_ROTATE_180:
                    matrix.postRotate(180f);
                    break;
                case ExifInterface.ORIENTATION_FLIP_VERTICAL:
                    matrix.postScale(1f, -1f);
                    break;
                case ExifInterface.ORIENTATION_TRANSPOSE:
                    matrix.postRotate(90f);
                    matrix.postScale(-1f, 1f);
                    break;
                case ExifInterface.ORIENTATION_ROTATE_90:
                    matrix.postRotate(90f);
                    break;
                case ExifInterface.ORIENTATION_TRANSVERSE:
                    matrix.postRotate(-90f);
                    matrix.postScale(-1f, 1f);
                    break;
                case ExifInterface.ORIENTATION_ROTATE_270:
                    matrix.postRotate(-90f);
                    break;
                default:
                    break;
            }

            RectF srcRect = new RectF(0f, 0f, decoded.getWidth(), decoded.getHeight());
            RectF mappedBounds = new RectF();
            matrix.mapRect(mappedBounds, srcRect);
            matrix.postTranslate(-mappedBounds.left, -mappedBounds.top);

            canvasBmp = Bitmap.createBitmap(dstW, dstH, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(canvasBmp);
            canvas.drawColor(Color.WHITE);
            Paint paint = new Paint(Paint.FILTER_BITMAP_FLAG | Paint.DITHER_FLAG);
            canvas.drawBitmap(decoded, matrix, paint);
            decoded.recycle();
            decoded = null;

            outFile = File.createTempFile("agy_share_cmp_", ".jpg", getCacheDir());
            try (OutputStream out = new FileOutputStream(outFile)) {
                if (!canvasBmp.compress(Bitmap.CompressFormat.JPEG, IMAGE_COMPRESS_JPEG_QUALITY, out)) {
                    //noinspection ResultOfMethodCallIgnored
                    outFile.delete();
                    return null;
                }
            }
            if (outFile.length() <= 0L || outFile.length() >= srcFile.length() * IMAGE_COMPRESS_MAX_RATIO) {
                //noinspection ResultOfMethodCallIgnored
                outFile.delete();
                return null;
            }
            return outFile;
        } catch (Throwable ignored) {
            if (outFile != null) {
                //noinspection ResultOfMethodCallIgnored
                outFile.delete();
            }
            return null;
        } finally {
            if (canvasBmp != null) {
                canvasBmp.recycle();
            }
            if (decoded != null) {
                decoded.recycle();
            }
        }
    }

    private JSONObject uploadTempFileToBoard(File file, String displayName, String mime) throws Exception {
        String origin = getActiveOrigin();
        if (origin.isEmpty()) {
            throw new RuntimeException("尚未配置服务器地址");
        }
        String token = BoardConfig.getToken(this);
        String encodedName = URLEncoder.encode(displayName, "UTF-8").replace("+", "%20");
        URL url = new URL(origin + "/api/uploads?conversation_id=drafts&filename=" + encodedName);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        try {
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setDoInput(true);
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(30000);
            conn.setRequestProperty("Content-Type", mime);
            if (!token.isEmpty()) {
                conn.setRequestProperty("Authorization", "Bearer " + token);
            }
            conn.setFixedLengthStreamingMode(file.length());

            try (InputStream fis = new FileInputStream(file);
                 OutputStream os = conn.getOutputStream()) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = fis.read(buf)) != -1) {
                    os.write(buf, 0, n);
                }
                os.flush();
            }

            int code = conn.getResponseCode();
            InputStream respStream = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
            String body = readStreamUtf8(respStream);
            JSONObject obj = body.isEmpty() ? new JSONObject() : new JSONObject(body);
            if (code < 200 || code >= 300 || !obj.has("attachment")) {
                String err = obj.optString("error", "上传失败 (HTTP " + code + ")");
                throw new RuntimeException(err);
            }
            return obj.getJSONObject("attachment");
        } finally {
            conn.disconnect();
        }
    }

    private String readStreamUtf8(InputStream is) {
        if (is == null) return "";
        try (InputStream in = is; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } catch (Exception ignored) {
            return "";
        }
    }

    private void deliverDeepLinkToWeb(String cid) {
        if (webReady && webView != null && isTrustedWebUrl()) {
            webView.evaluateJavascript(
                    "window.__agyOpenConversation && window.__agyOpenConversation('" + cid + "')",
                    null
            );
        } else {
            pendingDeepLinkCid = cid;
        }
    }

    private void deliverShareToWeb(String payloadJson) {
        String safeJson = payloadJson
                .replace("\u2028", "\\u2028")
                .replace("\u2029", "\\u2029");
        if (webReady && webView != null && isTrustedWebUrl()) {
            webView.evaluateJavascript(
                    "window.__agyReceiveShare && window.__agyReceiveShare(" + safeJson + ")",
                    null
            );
        } else {
            pendingSharePayloadJson = safeJson;
        }
    }

    private void flushPendingWebDeliveries() {
        if (!webReady || webView == null || !isTrustedWebUrl()) return;
        if (pendingDeepLinkCid != null) {
            String cid = pendingDeepLinkCid;
            pendingDeepLinkCid = null;
            deliverDeepLinkToWeb(cid);
        }
        if (pendingSharePayloadJson != null) {
            String json = pendingSharePayloadJson;
            pendingSharePayloadJson = null;
            webView.evaluateJavascript(
                    "window.__agyReceiveShare && window.__agyReceiveShare(" + json + ")",
                    null
            );
        }
    }

    private boolean isTrustedWebUrl() {
        String origin = getActiveOrigin();
        String u = webView != null ? webView.getUrl() : null;
        return !origin.isEmpty() && u != null && u.startsWith(origin);
    }

    // -----------------------------------------------------------------------
    // Notification Permission & On-Demand Background Watch Service
    // -----------------------------------------------------------------------

    private boolean hasNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33) return true;
        return checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED;
    }

    private void maybeStartWatchService(boolean active, int activeCount) {
        if (!active || !BoardConfig.isConfigured(this)) {
            return;
        }
        NotifyWatchService.userStoppedExplicitly = false;
        if (hasNotificationPermission()) {
            try {
                NotifyWatchService.startWatching(this, activeCount);
            } catch (Exception ignored) {
            }
            return;
        }
        if (Build.VERSION.SDK_INT >= 33) {
            SharedPreferences prefs = getSharedPreferences(PREFS_APP, MODE_PRIVATE);
            boolean alreadyAsked = prefs.getBoolean(KEY_NOTIF_ASKED, false);
            if (!alreadyAsked) {
                prefs.edit().putBoolean(KEY_NOTIF_ASKED, true).apply();
                pendingStartWatchAfterPerm = true;
                pendingWatchCount = Math.max(1, activeCount);
                requestPermissions(
                        new String[]{Manifest.permission.POST_NOTIFICATIONS},
                        REQ_POST_NOTIFICATIONS
                );
            }
        }
    }

    private void requestOrOpenNotificationSettings() {
        if (hasNotificationPermission()) {
            Toast.makeText(this, "手机通知权限已开启", Toast.LENGTH_SHORT).show();
            return;
        }
        if (Build.VERSION.SDK_INT >= 33) {
            SharedPreferences prefs = getSharedPreferences(PREFS_APP, MODE_PRIVATE);
            boolean alreadyAsked = prefs.getBoolean(KEY_NOTIF_ASKED, false);
            if (!alreadyAsked || shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)) {
                prefs.edit().putBoolean(KEY_NOTIF_ASKED, true).apply();
                pendingStartWatchAfterPerm = true;
                pendingWatchCount = 1;
                requestPermissions(
                        new String[]{Manifest.permission.POST_NOTIFICATIONS},
                        REQ_POST_NOTIFICATIONS
                );
                return;
            }
        }
        try {
            Intent i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            i.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
            startActivity(i);
        } catch (Exception e) {
            Toast.makeText(this, "请在系统设置中开启 AGY Remote 通知权限", Toast.LENGTH_LONG).show();
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQ_POST_NOTIFICATIONS) return;
        boolean granted = grantResults != null
                && grantResults.length > 0
                && grantResults[0] == PackageManager.PERMISSION_GRANTED;
        if (granted) {
            Toast.makeText(this, "已开启完成与待确认提醒", Toast.LENGTH_SHORT).show();
            if (pendingStartWatchAfterPerm) {
                pendingStartWatchAfterPerm = false;
                try {
                    NotifyWatchService.startWatching(this, pendingWatchCount);
                } catch (Exception ignored) {
                }
            }
        } else {
            pendingStartWatchAfterPerm = false;
            Toast.makeText(this, "未开启通知权限，可随时在会话菜单中开启", Toast.LENGTH_SHORT).show();
        }
    }

    @SuppressWarnings("deprecation")
    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_FILE_CHOOSER) {
            return;
        }
        ValueCallback<Uri[]> cb = filePathCallback;
        filePathCallback = null;
        if (cb == null) {
            return;
        }
        if (resultCode != Activity.RESULT_OK || data == null) {
            cb.onReceiveValue(null);
            return;
        }
        List<Uri> uris = new ArrayList<>();
        ClipData clip = data.getClipData();
        if (clip != null && clip.getItemCount() > 0) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null) uris.add(u);
            }
        } else if (data.getData() != null) {
            uris.add(data.getData());
        }
        cb.onReceiveValue(uris.isEmpty() ? null : uris.toArray(new Uri[0]));
    }

    private void showSetupWelcomePage() {
        showingLocalPage = true;
        webReady = false;
        String bg = isDarkTheme ? "#0e1116" : "#f6f7f9";
        String card = isDarkTheme ? "#161b22" : "#ffffff";
        String fg = isDarkTheme ? "#edf2f7" : "#111827";
        String muted = isDarkTheme ? "#94a3b8" : "#5b6574";
        String border = isDarkTheme ? "#2a3340" : "#e2e6ec";
        String html = "<!doctype html><html><head><meta charset='utf-8'>"
                + "<meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;"
                + "background:" + bg + ";color:" + fg + ";font-family:-apple-system,sans-serif;padding:24px;box-sizing:border-box}"
                + ".card{width:100%;max-width:340px;background:" + card + ";border:1px solid " + border
                + ";border-radius:16px;padding:24px 22px;text-align:center}"
                + "h2{margin:0 0 10px;font-size:19px}p{margin:0 0 20px;font-size:13px;color:" + muted + ";line-height:1.6}"
                + "button{width:100%;height:44px;border:0;border-radius:12px;background:#0f766e;color:#fff;font-size:15px;font-weight:600}"
                + "</style></head><body><div class='card'>"
                + "<h2>欢迎使用 AGY Remote</h2>"
                + "<p>通过你的个人内网组网（EasyTier / Tailscale / WireGuard / 局域网）远程查看并控制桌面端 Antigravity 会话。</p>"
                + "<button onclick=\"window.AndroidBridge && window.AndroidBridge.openServerSettings()\">配置电脑端服务器</button>"
                + "</div></body></html>";
        webView.loadDataWithBaseURL(SETUP_BASE_URL, html, "text/html", "UTF-8", null);
    }

    private void showOfflinePage(String reason) {
        showingLocalPage = true;
        String origin = getActiveOrigin();
        String safeOrigin = origin.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
        String safeReason = reason.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
        String bg = isDarkTheme ? "#0e1116" : "#f6f7f9";
        String card = isDarkTheme ? "#161b22" : "#ffffff";
        String fg = isDarkTheme ? "#edf2f7" : "#111827";
        String muted = isDarkTheme ? "#94a3b8" : "#5b6574";
        String border = isDarkTheme ? "#2a3340" : "#e2e6ec";
        String ghostBg = isDarkTheme ? "#21262d" : "#eef2f6";
        String html = "<!doctype html><html><head><meta charset='utf-8'>"
                + "<meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;"
                + "background:" + bg + ";color:" + fg + ";font-family:-apple-system,sans-serif;padding:24px;box-sizing:border-box}"
                + ".card{width:100%;max-width:340px;background:" + card + ";border:1px solid " + border
                + ";border-radius:16px;padding:22px;text-align:center}"
                + "h2{margin:0 0 8px;font-size:18px}p{margin:0 0 18px;font-size:13px;color:" + muted + ";line-height:1.5;word-break:break-all}"
                + "button{width:100%;height:44px;border:0;border-radius:12px;font-size:15px;font-weight:600;margin-top:8px}"
                + ".primary{background:#0f766e;color:#fff}.ghost{background:" + ghostBg + ";color:" + fg + "}"
                + "</style></head><body><div class='card'>"
                + "<h2>暂未连上 AGY Remote</h2>"
                + "<p>当前地址：<code>" + safeOrigin + "</code><br/>请确认内网组网已连接，且桌面端 Antigravity 正在运行。<br/>(" + safeReason + ")</p>"
                + "<button class='primary' onclick=\"window.AndroidBridge && window.AndroidBridge.reconnectServer()\">重新连接</button>"
                + "<button class='ghost' onclick=\"window.AndroidBridge && window.AndroidBridge.openServerSettings()\">修改服务器地址</button>"
                + "</div></body></html>";
        webView.loadDataWithBaseURL(SETUP_BASE_URL, html, "text/html", "UTF-8", null);
    }

    private void registerNetworkCallback() {
        try {
            connectivityManager = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (connectivityManager == null) return;
            lastActiveNetwork = connectivityManager.getActiveNetwork();
            networkCallback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network network) {
                    boolean changed = (lastActiveNetwork != null && !lastActiveNetwork.equals(network))
                            || networkWasLost;
                    lastActiveNetwork = network;
                    networkWasLost = false;
                    if (changed) {
                        scheduleNetworkReconnect();
                    }
                }

                @Override
                public void onLost(Network network) {
                    if (lastActiveNetwork != null && lastActiveNetwork.equals(network)) {
                        networkWasLost = true;
                    }
                }

                @Override
                public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) {
                    if (networkWasLost && caps != null
                            && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
                        lastActiveNetwork = network;
                        networkWasLost = false;
                        scheduleNetworkReconnect();
                    }
                }
            };
            connectivityManager.registerDefaultNetworkCallback(networkCallback);
        } catch (Exception ignored) {
        }
    }

    private void cancelPendingNetRetries() {
        if (pendingNetRetry1 != null) {
            mainHandler.removeCallbacks(pendingNetRetry1);
            pendingNetRetry1 = null;
        }
        if (pendingNetRetry2 != null) {
            mainHandler.removeCallbacks(pendingNetRetry2);
            pendingNetRetry2 = null;
        }
    }

    private void scheduleNetworkReconnect() {
        mainHandler.post(() -> {
            if (!BoardConfig.isConfigured(MainActivity.this)) return;
            cancelPendingNetRetries();
            if (NotifyWatchService.serviceRunning) {
                NotifyWatchService.triggerReconnect(MainActivity.this);
            }
            pendingNetRetry1 = this::triggerWebReconnect;
            pendingNetRetry2 = () -> {
                if (!webReady) {
                    triggerWebReconnect();
                } else if (NotifyWatchService.appInForeground && webView != null && isTrustedWebUrl()) {
                    webView.evaluateJavascript(
                            "window.__agyOnNetworkChange && window.__agyOnNetworkChange()",
                            null
                    );
                }
            };
            mainHandler.postDelayed(pendingNetRetry1, 2000L);
            mainHandler.postDelayed(pendingNetRetry2, 6000L);
        });
    }

    private void triggerWebReconnect() {
        if (webView == null || isFinishing() || isDestroyed() || !BoardConfig.isConfigured(this)) return;
        if (!NotifyWatchService.appInForeground) {
            pendingReconnectOnResume = true;
            return;
        }
        pendingReconnectOnResume = false;
        if (!webReady || !isTrustedWebUrl()) {
            loadConfiguredBoard();
        } else {
            webView.evaluateJavascript(
                    "window.__agyOnNetworkChange && window.__agyOnNetworkChange()",
                    null
            );
        }
    }

    private void registerBackNavigation() {
        if (Build.VERSION.SDK_INT >= 33) {
            backCallback = this::handleBackAction;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                    backCallback
            );
        }
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        handleBackAction();
    }

    private void handleBackAction() {
        if (webView == null || showingLocalPage) {
            moveTaskToBack(true);
            return;
        }
        String boardUrl = getActiveBoardUrl();
        webView.evaluateJavascript(
                "(function(){try{return window.__agyHandleBack?window.__agyHandleBack():false;}catch(e){return false;}})()",
                val -> {
                    if ("true".equals(val)) {
                        return;
                    }
                    if (webView.canGoBack() && webView.getUrl() != null && !webView.getUrl().equals(boardUrl)) {
                        webView.goBack();
                        return;
                    }
                    long now = System.currentTimeMillis();
                    if (now - lastBackPressMs < 1800L) {
                        lastBackPressMs = 0L;
                        moveTaskToBack(true);
                    } else {
                        lastBackPressMs = now;
                        Toast t = Toast.makeText(MainActivity.this, "再返回一次切到后台", Toast.LENGTH_SHORT);
                        t.setGravity(Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL, 0, 140);
                        t.show();
                    }
                }
        );
    }

    @Override
    protected void onPause() {
        NotifyWatchService.appInForeground = false;
        NotifyWatchService.windowHasFocus = false;
        hasBeenPaused = true;
        if (!isFinishing() && !isChangingConfigurations()
                && BoardConfig.isConfigured(this)
                && hasNotificationPermission()
                && !NotifyWatchService.userStoppedExplicitly) {
            try {
                NotifyWatchService.startWatching(this, lastKnownActiveCount);
            } catch (Exception ignored) {
            }
        }
        super.onPause();
    }

    @Override
    protected void onStop() {
        NotifyWatchService.appInForeground = false;
        NotifyWatchService.windowHasFocus = false;
        super.onStop();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        NotifyWatchService.windowHasFocus = hasFocus;
        if (hasFocus && NotifyWatchService.appInForeground) {
            NotifyWatchService.clearAllAlertNotifications(this);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        NotifyWatchService.appInForeground = true;
        NotifyWatchService.windowHasFocus = hasWindowFocus();
        NotifyWatchService.userStoppedExplicitly = false;
        NotifyWatchService.clearAllAlertNotifications(this);
        if ((hasBeenPaused || pendingReconnectOnResume) && webView != null && BoardConfig.isConfigured(this)) {
            boolean needReconnect = pendingReconnectOnResume;
            hasBeenPaused = false;
            pendingReconnectOnResume = false;
            if (!webReady || !isTrustedWebUrl()) {
                loadConfiguredBoard();
            } else if (needReconnect) {
                webView.evaluateJavascript(
                        "window.__agyOnNetworkChange && window.__agyOnNetworkChange()",
                        null
                );
            } else {
                webView.evaluateJavascript(
                        "window.__agyOnResume && window.__agyOnResume()",
                        null
                );
            }
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) {
            webView.saveState(outState);
        }
    }

    @Override
    protected void onDestroy() {
        NotifyWatchService.appInForeground = false;
        NotifyWatchService.windowHasFocus = false;
        cancelPendingNetRetries();
        if (connectivityManager != null && networkCallback != null) {
            try {
                connectivityManager.unregisterNetworkCallback(networkCallback);
            } catch (Exception ignored) {
            }
            networkCallback = null;
        }
        if (filePathCallback != null) {
            filePathCallback.onReceiveValue(null);
            filePathCallback = null;
        }
        if (Build.VERSION.SDK_INT >= 33 && backCallback != null) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(backCallback);
        }
        super.onDestroy();
    }

    private class BoardBridge {
        @JavascriptInterface
        public void setTheme(boolean dark) {
            runOnUiThread(() -> {
                if (isTrustedWebUrl()) {
                    applyBarTheme(dark);
                }
            });
        }

        @JavascriptInterface
        public void copyText(String text) {
            runOnUiThread(() -> {
                if (!isTrustedWebUrl() || text == null) return;
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) {
                    cm.setPrimaryClip(ClipData.newPlainText("AGY Remote", text));
                }
            });
        }

        @JavascriptInterface
        public void onWebReady() {
            runOnUiThread(() -> {
                if (!isTrustedWebUrl()) return;
                webReady = true;
                showingLocalPage = false;
                flushPendingWebDeliveries();
            });
        }

        @JavascriptInterface
        public void setActiveConversation(String cid) {
            if (!isTrustedWebUrl()) return;
            String clean = cid == null ? "" : cid.trim();
            NotifyWatchService.currentForegroundConvId = clean;
            if (!clean.isEmpty() && NotifyWatchService.appInForeground) {
                NotifyWatchService.clearConversationNotifications(MainActivity.this, clean);
            }
        }

        @JavascriptInterface
        public void setWatching(boolean active, int activeCount) {
            runOnUiThread(() -> {
                if (!isTrustedWebUrl()) return;
                lastKnownActiveCount = active ? Math.max(0, activeCount) : 0;
                maybeStartWatchService(active, activeCount);
            });
        }

        @JavascriptInterface
        public void stopWatching() {
            runOnUiThread(() -> {
                if (!isTrustedWebUrl()) return;
                lastKnownActiveCount = 0;
                NotifyWatchService.stopWatching(MainActivity.this);
            });
        }

        @JavascriptInterface
        public void requestNotificationPermission() {
            runOnUiThread(() -> {
                if (!isTrustedWebUrl()) return;
                requestOrOpenNotificationSettings();
            });
        }

        @JavascriptInterface
        public void openServerSettings() {
            runOnUiThread(() -> {
                if (isTrustedWebUrl() || showingLocalPage) {
                    showServerConfigDialog(!BoardConfig.isConfigured(MainActivity.this), null);
                }
            });
        }

        @JavascriptInterface
        public void reconnectServer() {
            runOnUiThread(() -> {
                if (showingLocalPage && BoardConfig.isConfigured(MainActivity.this)) {
                    loadConfiguredBoard();
                }
            });
        }

        @JavascriptInterface
        public String getAppStatus() {
            try {
                JSONObject o = new JSONObject();
                o.put("version", BuildConfig.VERSION_NAME);
                o.put("notifGranted", hasNotificationPermission());
                o.put("watching", NotifyWatchService.serviceRunning);
                o.put("serverName", BoardConfig.getName(MainActivity.this));
                o.put("serverOrigin", getActiveOrigin());
                return o.toString();
            } catch (Exception e) {
                return "{}";
            }
        }
    }
}
