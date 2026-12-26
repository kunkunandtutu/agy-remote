package dev.agyremote.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

public class NotifyWatchService extends Service {
    public static final String ACTION_START = "dev.agyremote.app.action.WATCH_START";
    public static final String ACTION_STOP = "dev.agyremote.app.action.WATCH_STOP";
    public static final String ACTION_RECONNECT = "dev.agyremote.app.action.WATCH_RECONNECT";
    public static final String ACTION_CONFIG_CHANGED = "dev.agyremote.app.action.CONFIG_CHANGED";
    public static final String EXTRA_ACTIVE_COUNT = "extra_active_count";

    public static final String CHANNEL_ALERTS = "agy_alerts";
    public static final String CHANNEL_ALERTS_SILENT = "agy_alerts_silent";
    private static final String GROUP_ALERTS = "agy_msg_alerts";

    private static final String PREFS_NAME = "agy_remote_notify_prefs";
    private static final long IDLE_GRACE_MS = 10L * 60L * 1000L; // 10 minutes
    private static final long QUICK_IDLE_GRACE_MS = 2L * 60L * 1000L; // 2 minutes for pure browsing
    private static final long OFFLINE_RETRY_MS = 15L * 1000L; // wait longer when offline
    private static final int SSE_HEARTBEAT_SEC = 45;
    private static final int SSE_READ_TIMEOUT_MS = 95000;
    private static final int MAX_CONSECUTIVE_FAILS = 40;
    private static final double MAX_REPLAY_AGE_SEC = 900.0; // skip stale backlog older than 15 min

    public static volatile boolean appInForeground = false;
    public static volatile boolean windowHasFocus = false;
    public static volatile String currentForegroundConvId = "";
    public static volatile boolean serviceRunning = false;
    public static volatile boolean userStoppedExplicitly = false;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private volatile boolean stopRequested = false;
    private volatile boolean reconnectRequested = false;
    private volatile HttpURLConnection activeConn;
    private Thread workerThread;
    private int lastRunningCount = 0;
    private int lastWaitingCount = 0;
    private volatile boolean sawActiveDuringService = false;
    private String activeOrigin = "";
    private long lastEventId = 0L;

    private final Runnable idleStopRunnable = () -> {
        if (!stopRequested && lastRunningCount == 0 && lastWaitingCount == 0) {
            stopWatchingSelf();
        }
    };

    public static void ensureChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationChannel alertCh = new NotificationChannel(
                CHANNEL_ALERTS,
                "会话完成与待确认提醒",
                NotificationManager.IMPORTANCE_HIGH
        );
        alertCh.setDescription("推理完成、ask_question 待确认与异常出错提醒");
        alertCh.enableVibration(true);
        nm.createNotificationChannel(alertCh);

        NotificationChannel silentCh = new NotificationChannel(
                CHANNEL_ALERTS_SILENT,
                "静默提醒（免打扰时段）",
                NotificationManager.IMPORTANCE_LOW
        );
        silentCh.setDescription("免打扰时段收到的无声提醒");
        silentCh.setSound(null, null);
        nm.createNotificationChannel(silentCh);
    }

    public static void startWatching(Context ctx, int hintActiveCount) {
        if (!BoardConfig.isConfigured(ctx)) return;
        Intent i = new Intent(ctx, NotifyWatchService.class);
        i.setAction(ACTION_START);
        i.putExtra(EXTRA_ACTIVE_COUNT, Math.max(0, hintActiveCount));
        try {
            ctx.startService(i);
        } catch (Exception ignored) {
        }
    }

    public static void stopWatching(Context ctx) {
        Intent i = new Intent(ctx, NotifyWatchService.class);
        i.setAction(ACTION_STOP);
        try {
            ctx.startService(i);
        } catch (Exception ignored) {
        }
    }

    public static void triggerReconnect(Context ctx) {
        if (!serviceRunning) return;
        Intent i = new Intent(ctx, NotifyWatchService.class);
        i.setAction(ACTION_RECONNECT);
        try {
            ctx.startService(i);
        } catch (Exception ignored) {
        }
    }

    public static void notifyConfigChanged(Context ctx) {
        if (!serviceRunning) return;
        Intent i = new Intent(ctx, NotifyWatchService.class);
        i.setAction(ACTION_CONFIG_CHANGED);
        try {
            ctx.startService(i);
        } catch (Exception ignored) {
        }
    }

    public static void clearAllAlertNotifications(Context ctx) {
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancelAll();
            }
        } catch (Exception ignored) {
        }
    }

    public static void clearConversationNotifications(Context ctx, String cid) {
        if (cid == null || cid.isEmpty()) return;
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            int slot = (cid.hashCode() & 0x7fffffff) % 50000;
            nm.cancel(2000 + slot);
            nm.cancel(60000 + slot);
            nm.cancel(120000 + slot);
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        ensureChannels(this);
        reloadOriginCursor();
    }

    private void reloadOriginCursor() {
        activeOrigin = BoardConfig.getOrigin(this);
        if (activeOrigin.isEmpty()) {
            lastEventId = 0L;
            return;
        }
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        lastEventId = Math.max(0L, prefs.getLong(BoardConfig.eventIdKeyForOrigin(activeOrigin), 0L));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;
        if (ACTION_STOP.equals(action)) {
            userStoppedExplicitly = true;
            stopWatchingSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_CONFIG_CHANGED.equals(action)) {
            reloadOriginCursor();
            if (activeOrigin.isEmpty()) {
                stopWatchingSelf();
                return START_NOT_STICKY;
            }
            if (!stopRequested && serviceRunning) {
                reconnectRequested = true;
                disconnectActive();
                if (workerThread != null) {
                    workerThread.interrupt();
                }
            }
            return START_NOT_STICKY;
        }
        if (ACTION_RECONNECT.equals(action)) {
            if (!stopRequested && serviceRunning) {
                reconnectRequested = true;
                disconnectActive();
                if (workerThread != null) {
                    workerThread.interrupt();
                }
            }
            return START_NOT_STICKY;
        }

        reloadOriginCursor();
        if (activeOrigin.isEmpty()) {
            stopWatchingSelf();
            return START_NOT_STICKY;
        }

        userStoppedExplicitly = false;
        int hintCount = intent != null ? intent.getIntExtra(EXTRA_ACTIVE_COUNT, 1) : 1;
        if (hintCount > 0) {
            sawActiveDuringService = true;
            if (lastRunningCount == 0 && lastWaitingCount == 0) {
                lastRunningCount = hintCount;
            }
        }
        stopRequested = false;
        serviceRunning = true;

        mainHandler.removeCallbacks(idleStopRunnable);
        if (lastRunningCount == 0 && lastWaitingCount == 0) {
            mainHandler.postDelayed(idleStopRunnable, currentIdleGraceMs());
        }

        startWorkerIfNeeded();
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        stopRequested = true;
        serviceRunning = false;
        mainHandler.removeCallbacksAndMessages(null);
        disconnectActive();
        if (workerThread != null) {
            workerThread.interrupt();
            workerThread = null;
        }
        super.onDestroy();
    }

    private void stopWatchingSelf() {
        stopRequested = true;
        serviceRunning = false;
        mainHandler.removeCallbacksAndMessages(null);
        disconnectActive();
        stopSelf();
    }

    private void disconnectActive() {
        HttpURLConnection conn = activeConn;
        activeConn = null;
        if (conn != null) {
            try {
                conn.disconnect();
            } catch (Exception ignored) {
            }
        }
    }

    private synchronized void startWorkerIfNeeded() {
        if (workerThread != null && workerThread.isAlive()) {
            return;
        }
        workerThread = new Thread(this::runSseLoop, "agy-notify-sse");
        workerThread.setDaemon(true);
        workerThread.start();
    }

    private long currentIdleGraceMs() {
        return sawActiveDuringService ? IDLE_GRACE_MS : QUICK_IDLE_GRACE_MS;
    }

    private boolean isNetworkAvailable() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return true;
            Network active = cm.getActiveNetwork();
            if (active == null) return false;
            NetworkCapabilities caps = cm.getNetworkCapabilities(active);
            return caps != null;
        } catch (SecurityException ignored) {
            return true;
        } catch (Exception ignored) {
            return true;
        }
    }

    private void runSseLoop() {
        int consecutiveFails = 0;
        long[] backoffs = new long[]{3000L, 5000L, 10000L, 15000L};

        while (!stopRequested) {
            String origin = BoardConfig.getOrigin(this);
            String token = BoardConfig.getToken(this);
            if (origin.isEmpty()) {
                mainHandler.post(this::stopWatchingSelf);
                break;
            }
            if (!origin.equals(activeOrigin)) {
                reloadOriginCursor();
            }

            if (!isNetworkAvailable()) {
                try {
                    Thread.sleep(OFFLINE_RETRY_MS);
                } catch (InterruptedException ie) {
                    if (stopRequested) break;
                    reconnectRequested = false;
                    consecutiveFails = 0;
                    continue;
                }
                continue;
            }

            HttpURLConnection conn = null;
            try {
                String urlStr = origin + "/api/notifications/stream?since=" + lastEventId
                        + "&heartbeat=" + SSE_HEARTBEAT_SEC;
                URL url = new URL(urlStr);
                conn = (HttpURLConnection) url.openConnection();
                activeConn = conn;
                conn.setRequestMethod("GET");
                conn.setRequestProperty("Accept", "text/event-stream");
                conn.setRequestProperty("Cache-Control", "no-cache");
                if (!token.isEmpty()) {
                    conn.setRequestProperty("Authorization", "Bearer " + token);
                }
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(SSE_READ_TIMEOUT_MS);
                conn.setDoInput(true);

                int code = conn.getResponseCode();
                if (code == 401 || code == 403) {
                    mainHandler.post(this::stopWatchingSelf);
                    break;
                }
                if (code != 200) {
                    throw new RuntimeException("HTTP " + code);
                }

                consecutiveFails = 0;
                try (BufferedReader br = new BufferedReader(
                        new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8)
                )) {
                    String evtName = "message";
                    String evtId = "";
                    StringBuilder dataBuf = new StringBuilder();
                    String line;
                    while (!stopRequested && (line = br.readLine()) != null) {
                        if (line.isEmpty()) {
                            if (dataBuf.length() > 0) {
                                handleSseEvent(evtName, evtId, dataBuf.toString());
                            }
                            evtName = "message";
                            evtId = "";
                            dataBuf.setLength(0);
                            continue;
                        }
                        if (line.startsWith(":")) {
                            continue;
                        }
                        if (line.startsWith("event:")) {
                            evtName = line.substring(6).trim();
                        } else if (line.startsWith("id:")) {
                            evtId = line.substring(3).trim();
                        } else if (line.startsWith("data:")) {
                            if (dataBuf.length() > 0) dataBuf.append('\n');
                            dataBuf.append(line.substring(5).trim());
                        }
                    }
                }
            } catch (Exception ignored) {
                if (stopRequested) break;
                if (isNetworkAvailable()) {
                    consecutiveFails++;
                    if (consecutiveFails >= MAX_CONSECUTIVE_FAILS) {
                        mainHandler.post(this::stopWatchingSelf);
                        break;
                    }
                }
            } finally {
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Exception ignored) {
                    }
                }
                if (activeConn == conn) {
                    activeConn = null;
                }
            }

            if (stopRequested) break;
            if (reconnectRequested) {
                reconnectRequested = false;
                consecutiveFails = 0;
                try {
                    Thread.sleep(1500L);
                } catch (InterruptedException ie) {
                    if (stopRequested) break;
                }
                continue;
            }
            if (!isNetworkAvailable()) {
                reconnectRequested = false;
                continue;
            }
            long delay = backoffs[Math.min(consecutiveFails, backoffs.length - 1)];
            try {
                Thread.sleep(delay);
            } catch (InterruptedException ie) {
                if (reconnectRequested && !stopRequested) {
                    reconnectRequested = false;
                    consecutiveFails = 0;
                    continue;
                }
                break;
            }
        }
    }

    private void persistLastEventId(long id) {
        if (id <= lastEventId) return;
        resetLastEventId(id);
    }

    private void resetLastEventId(long id) {
        lastEventId = Math.max(0L, id);
        if (activeOrigin.isEmpty()) return;
        try {
            getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                    .edit()
                    .putLong(BoardConfig.eventIdKeyForOrigin(activeOrigin), lastEventId)
                    .apply();
        } catch (Exception ignored) {
        }
    }

    private void handleSseEvent(String eventName, String eventIdRaw, String dataJson) {
        if (stopRequested) return;
        try {
            JSONObject obj = new JSONObject(dataJson);
            if ("connected".equals(eventName)) {
                long latest = obj.optLong("latest_id", 0L);
                if (lastEventId > latest) {
                    resetLastEventId(latest);
                } else if (lastEventId == 0L && latest > 0L) {
                    persistLastEventId(latest);
                }
                JSONObject ws = obj.optJSONObject("watch_state");
                if (ws != null) {
                    applyWatchState(
                            ws.optInt("running_count", 0),
                            ws.optInt("waiting_count", 0)
                    );
                }
                return;
            }

            if ("watch_state".equals(eventName)) {
                applyWatchState(
                        obj.optInt("running_count", 0),
                        obj.optInt("waiting_count", 0)
                );
                return;
            }

            if ("notification".equals(eventName)) {
                long eid = obj.optLong("id", 0L);
                if (eid <= 0L && eventIdRaw != null && !eventIdRaw.isEmpty()) {
                    try {
                        eid = Long.parseLong(eventIdRaw);
                    } catch (NumberFormatException ignored) {
                    }
                }
                if (eid > 0L) {
                    if (eid <= lastEventId) {
                        return;
                    }
                    persistLastEventId(eid);
                }
                dispatchAlertNotification(obj);
            }
        } catch (Exception ignored) {
        }
    }

    private void applyWatchState(int runningCount, int waitingCount) {
        int cleanRunning = Math.max(0, runningCount);
        int cleanWaiting = Math.max(0, waitingCount);
        if (cleanRunning > 0 || cleanWaiting > 0) {
            sawActiveDuringService = true;
        }
        lastRunningCount = cleanRunning;
        lastWaitingCount = cleanWaiting;
        mainHandler.post(() -> {
            if (stopRequested) return;
            mainHandler.removeCallbacks(idleStopRunnable);
            if (lastRunningCount == 0 && lastWaitingCount == 0) {
                mainHandler.postDelayed(idleStopRunnable, currentIdleGraceMs());
            }
        });
    }

    private boolean isScreenInteractive() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            return pm == null || pm.isInteractive();
        } catch (Exception e) {
            return true;
        }
    }

    private void dispatchAlertNotification(JSONObject ev) {
        String cid = ev.optString("conversation_id", "");
        String type = ev.optString("type", "turn_done");
        boolean silent = ev.optBoolean("silent", false);
        double evTs = ev.optDouble("ts", 0.0);
        double nowSec = System.currentTimeMillis() / 1000.0;
        if (evTs > 0.0 && (nowSec - evTs) > MAX_REPLAY_AGE_SEC) {
            return;
        }

        if (appInForeground && windowHasFocus && isScreenInteractive()
                && !cid.isEmpty() && cid.equals(currentForegroundConvId)) {
            return;
        }

        String headline = ev.optString("headline", "AGY Remote 提醒");
        String body = ev.optString("body", "");
        String projectName = ev.optString("project_name", "");
        if (!projectName.isEmpty() && !body.contains(projectName)) {
            body = "[" + projectName + "] " + body;
        }
        if (body.isEmpty()) {
            body = ev.optString("title", "点击查看会话详情");
        }

        int baseHash = cid.isEmpty() ? (int) (System.currentTimeMillis() & 0x7fff) : (cid.hashCode() & 0x7fffffff);
        int typeBucket = "waiting_input".equals(type) ? 60000 : "turn_error".equals(type) ? 120000 : 2000;
        int notifId = typeBucket + (baseHash % 50000);

        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (!cid.isEmpty()) {
            openIntent.putExtra(MainActivity.EXTRA_CONVERSATION_ID, cid);
        }
        PendingIntent pi = PendingIntent.getActivity(
                this,
                notifId,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        String chId = silent ? CHANNEL_ALERTS_SILENT : CHANNEL_ALERTS;
        int smallIcon = "turn_error".equals(type)
                ? android.R.drawable.stat_notify_error
                : "waiting_input".equals(type)
                ? android.R.drawable.ic_dialog_info
                : android.R.drawable.stat_notify_chat;

        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, chId)
                : new Notification.Builder(this);
        b.setSmallIcon(smallIcon)
                .setContentTitle(headline)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setContentIntent(pi)
                .setAutoCancel(true)
                .setWhen(System.currentTimeMillis())
                .setShowWhen(true)
                .setGroup(GROUP_ALERTS);

        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(notifId, b.build());
        }
    }
}
