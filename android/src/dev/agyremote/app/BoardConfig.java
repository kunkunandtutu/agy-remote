package dev.agyremote.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;

public final class BoardConfig {
    private static final String PREFS_NAME = "agy_remote_config";
    private static final String KEY_ORIGIN = "server_origin";
    private static final String KEY_TOKEN = "server_token";
    private static final String KEY_NAME = "server_name";
    private static final String KEY_PROFILES = "saved_profiles";
    private static final int DEFAULT_PORT = 4090;
    private static final int MAX_PROFILES = 8;

    private BoardConfig() {
    }

    public static final class ServerProfile {
        public final String name;
        public final String origin;
        public final String token;

        public ServerProfile(String name, String origin, String token) {
            this.name = name == null ? "" : name.trim();
            this.origin = origin == null ? "" : origin.trim();
            this.token = token == null ? "" : token.trim();
        }

        public String displayLabel() {
            if (!name.isEmpty() && !name.equals(origin)) {
                return name + " (" + origin.replaceFirst("^https?://", "") + ")";
            }
            return origin.replaceFirst("^https?://", "");
        }
    }

    public static final class ParsedPairing {
        public final String name;
        public final String origin;
        public final String token;

        public ParsedPairing(String name, String origin, String token) {
            this.name = name == null ? "" : name.trim();
            this.origin = origin == null ? "" : origin.trim();
            this.token = token == null ? "" : token.trim();
        }
    }

    public static String getOrigin(Context ctx) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return sp.getString(KEY_ORIGIN, "").trim();
    }

    public static String getToken(Context ctx) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return sp.getString(KEY_TOKEN, "").trim();
    }

    public static String getName(Context ctx) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return sp.getString(KEY_NAME, "").trim();
    }

    public static boolean isConfigured(Context ctx) {
        return !getOrigin(ctx).isEmpty();
    }

    public static String getBoardUrl(Context ctx) {
        String origin = getOrigin(ctx);
        return origin.isEmpty() ? "" : origin + "/";
    }

    public static void saveActive(Context ctx, String name, String rawOrigin, String token) {
        String origin = normalizeOrigin(rawOrigin);
        if (origin.isEmpty()) {
            throw new IllegalArgumentException("无效的服务器地址");
        }
        String cleanToken = token == null ? "" : token.trim();
        String cleanName = name == null ? "" : name.trim();
        if (cleanName.isEmpty()) {
            cleanName = origin.replaceFirst("^https?://", "");
        }

        List<ServerProfile> list = getSavedProfiles(ctx);
        List<ServerProfile> updated = new ArrayList<>();
        updated.add(new ServerProfile(cleanName, origin, cleanToken));
        for (ServerProfile p : list) {
            if (p.origin.equalsIgnoreCase(origin)) continue;
            if (updated.size() >= MAX_PROFILES) break;
            updated.add(p);
        }

        JSONArray arr = new JSONArray();
        for (ServerProfile p : updated) {
            try {
                JSONObject o = new JSONObject();
                o.put("name", p.name);
                o.put("origin", p.origin);
                o.put("token", p.token);
                arr.put(o);
            } catch (Exception ignored) {
            }
        }

        ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_ORIGIN, origin)
                .putString(KEY_TOKEN, cleanToken)
                .putString(KEY_NAME, cleanName)
                .putString(KEY_PROFILES, arr.toString())
                .apply();
    }

    public static List<ServerProfile> getSavedProfiles(Context ctx) {
        List<ServerProfile> out = new ArrayList<>();
        SharedPreferences sp = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String raw = sp.getString(KEY_PROFILES, "[]");
        try {
            JSONArray arr = new JSONArray(raw);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                String origin = normalizeOrigin(o.optString("origin", ""));
                if (origin.isEmpty()) continue;
                out.add(new ServerProfile(
                        o.optString("name", ""),
                        origin,
                        o.optString("token", "")
                ));
            }
        } catch (Exception ignored) {
        }
        return out;
    }

    public static void removeProfile(Context ctx, String originToRemove) {
        if (originToRemove == null || originToRemove.isEmpty()) return;
        List<ServerProfile> list = getSavedProfiles(ctx);
        JSONArray arr = new JSONArray();
        for (ServerProfile p : list) {
            if (p.origin.equalsIgnoreCase(originToRemove)) continue;
            try {
                JSONObject o = new JSONObject();
                o.put("name", p.name);
                o.put("origin", p.origin);
                o.put("token", p.token);
                arr.put(o);
            } catch (Exception ignored) {
            }
        }
        ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_PROFILES, arr.toString())
                .apply();
    }

    public static String normalizeOrigin(String raw) {
        if (raw == null) return "";
        String s = raw.trim();
        if (s.isEmpty()) return "";

        if (!s.contains("://")) {
            s = "http://" + s;
        }
        try {
            URI uri = new URI(s);
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase();
            if (!"http".equals(scheme) && !"https".equals(scheme)) {
                return "";
            }
            String host = uri.getHost();
            if (host == null || host.trim().isEmpty()) {
                return "";
            }
            int port = uri.getPort();
            boolean hadExplicitPort = raw.trim().matches(".*:[0-9]+($|[/?#].*)");
            if (port == -1 && "http".equals(scheme) && !hadExplicitPort) {
                port = DEFAULT_PORT;
            }
            if (port > 0) {
                return scheme + "://" + host + ":" + port;
            }
            return scheme + "://" + host;
        } catch (Exception e) {
            return "";
        }
    }

    public static ParsedPairing parsePairingString(String rawText) {
        if (rawText == null) return null;
        String text = rawText.trim();
        if (text.isEmpty()) return null;

        // Pick first line containing agyremote:// or http(s):// if user pasted a multi-line snippet
        for (String line : text.split("[\\r\\n]+")) {
            String t = line.trim();
            if (t.startsWith("agyremote://") || t.startsWith("http://") || t.startsWith("https://")) {
                text = t;
                break;
            }
        }

        try {
            if (text.startsWith("agyremote://")) {
                Uri uri = Uri.parse(text);
                String urlParam = uri.getQueryParameter("url");
                if (urlParam == null || urlParam.trim().isEmpty()) {
                    urlParam = uri.getQueryParameter("host");
                }
                String origin = normalizeOrigin(urlParam);
                if (origin.isEmpty()) return null;
                String token = uri.getQueryParameter("token");
                String name = uri.getQueryParameter("name");
                return new ParsedPairing(name, origin, token);
            }

            Uri uri = Uri.parse(text.contains("://") ? text : "http://" + text);
            String origin = normalizeOrigin(text);
            if (origin.isEmpty()) return null;
            String token = uri.getQueryParameter("token");
            if (token == null || token.trim().isEmpty()) {
                String frag = uri.getFragment();
                if (frag != null && frag.startsWith("token=")) {
                    int amp = frag.indexOf('&');
                    token = amp >= 0 ? frag.substring(6, amp) : frag.substring(6);
                    token = Uri.decode(token);
                }
            }
            return new ParsedPairing("", origin, token);
        } catch (Exception e) {
            return null;
        }
    }

    public static String eventIdKeyForOrigin(String origin) {
        String clean = origin == null ? "" : origin.trim().toLowerCase();
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(clean.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder("last_event_id_");
            for (int i = 0; i < 6; i++) {
                sb.append(String.format("%02x", digest[i] & 0xff));
            }
            return sb.toString();
        } catch (Exception e) {
            return "last_event_id_" + Math.abs(clean.hashCode());
        }
    }
}
