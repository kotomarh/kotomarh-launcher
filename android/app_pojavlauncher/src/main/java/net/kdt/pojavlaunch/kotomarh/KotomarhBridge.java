package net.kdt.pojavlaunch.kotomarh;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.AssetManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.widget.Toast;

import com.google.gson.Gson;

import net.kdt.pojavlaunch.BuildConfig;
import net.kdt.pojavlaunch.JMinecraftVersionList;
import net.kdt.pojavlaunch.JavaGUILauncherActivity;
import net.kdt.pojavlaunch.LauncherActivity;
import net.kdt.pojavlaunch.PojavProfile;
import net.kdt.pojavlaunch.Tools;
import net.kdt.pojavlaunch.customcontrols.ControlData;
import net.kdt.pojavlaunch.modloaders.ForgeUtils;
import net.kdt.pojavlaunch.extra.ExtraConstants;
import net.kdt.pojavlaunch.extra.ExtraCore;
import net.kdt.pojavlaunch.lifecycle.ContextAwareDoneListener;
import net.kdt.pojavlaunch.prefs.LauncherPreferences;
import net.kdt.pojavlaunch.progresskeeper.ProgressKeeper;
import net.kdt.pojavlaunch.tasks.AsyncMinecraftDownloader;
import net.kdt.pojavlaunch.tasks.AsyncVersionList;
import net.kdt.pojavlaunch.tasks.MinecraftDownloader;
import net.kdt.pojavlaunch.value.MinecraftAccount;
import net.kdt.pojavlaunch.value.launcherprofiles.LauncherProfiles;
import net.kdt.pojavlaunch.value.launcherprofiles.MinecraftLauncherProfiles;
import net.kdt.pojavlaunch.value.launcherprofiles.MinecraftProfile;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/**
 * JavaScript bridge for the Kotomarh web UI. All public methods are called from the
 * WebView's JavaScript bridge thread and return JSON strings with an "ok" flag.
 */
public class KotomarhBridge {
    private static final String TAG = KotomarhAssets.TAG;
    private static final String RES_PACKS_KEY = "resourcePacks";
    private static final String KEY_IRIS_ENABLE = "enableShaders";
    private static final String KEY_IRIS_PACK = "shaderPack";
    private static final String PERF_PREF_KEY = "kotomarh_performance_mode";
    private static final String SCREEN_KEYS_PREF = "kotomarh_screen_keys";
    private static final String SCREEN_KEYS_CLEANUP_PREF = "kotomarh_screen_keys_tacz_cleanup_v1";
    private static final int MAX_SCREEN_KEYS = 15;
    private static final String HAND_STATE_FILE = ".kotomarh-hand.txt";
    private static final String[] HAND_BRIDGE_OLD_FILES = {
            "kotomarh-hand-bridge-1.0.0.jar",
            "kotomarh-hand-bridge-1.0.1.jar"
    };
    private static final String PERF_BACKUP_NAME = ".kotomarh-perf-backup.json";
    private static final String[] PERF_OPTION_KEYS = {
            "renderDistance", "simulationDistance", "graphicsMode", "particlesMode",
            "biomeBlendRadius", "mipmapLevels", "entityShadows", "renderClouds",
            "maxFps", "enableVsync", "ao"
    };
    private static final String[] PERF_OPTION_VALUES = {
            "8", "8", "0", "2", "0", "0", "false", "false", "60", "false", "false"
    };

    private final LauncherActivity mActivity;

    public KotomarhBridge(LauncherActivity activity) {
        mActivity = activity;
    }

    // ------------------------------------------------------------------ helpers

    private static String msg(Throwable t) {
        if (t == null) return "неизвестная ошибка";
        String m = t.getMessage();
        return (m == null || m.trim().isEmpty()) ? t.getClass().getSimpleName() : m;
    }

    private static String fail(String message) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", false);
            o.put("error", message == null ? "Ошибка" : message);
            return o.toString();
        } catch (Throwable ignored) {
            return "{\"ok\":false,\"error\":\"Ошибка\"}";
        }
    }

    private static String ok() {
        return "{\"ok\":true}";
    }

    private static String ok(JSONObject o) throws Exception {
        o.put("ok", true);
        return o.toString();
    }

    private static Object nn(String value) {
        return value == null ? JSONObject.NULL : value;
    }

    private static long dirSize(File f) {
        if (f == null || !f.exists()) return 0;
        if (f.isFile()) return f.length();
        long total = 0;
        File[] children = f.listFiles();
        if (children != null) for (File c : children) total += dirSize(c);
        return total;
    }

    private static void deleteRecursive(File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) {
            File[] children = f.listFiles();
            if (children != null) for (File c : children) deleteRecursive(c);
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    private void requirePrefs() {
        if (Tools.CTRLMAP_PATH == null || Tools.DIR_ACCOUNT_NEW == null || Tools.DIR_HOME_VERSION == null) {
            Tools.initStorageConstants(mActivity);
        }
        if (LauncherPreferences.DEFAULT_PREF == null) {
            LauncherPreferences.loadPreferences(mActivity);
        }
    }

    private void ensureProfiles() {
        requirePrefs();
        if (LauncherProfiles.mainProfileJson == null || LauncherProfiles.mainProfileJson.profiles == null
                || LauncherProfiles.mainProfileJson.profiles.isEmpty()) {
            LauncherProfiles.load();
        }
    }

    private String currentProfileKey() {
        ensureProfiles();
        MinecraftLauncherProfiles pj = LauncherProfiles.mainProfileJson;
        SharedPreferences prefs = LauncherPreferences.DEFAULT_PREF;
        String key = prefs.getString(LauncherPreferences.PREF_KEY_CURRENT_PROFILE, "");
        if (key == null || !pj.profiles.containsKey(key)) {
            if (pj.profiles.isEmpty()) return "";
            key = pj.profiles.keySet().iterator().next();
            prefs.edit().putString(LauncherPreferences.PREF_KEY_CURRENT_PROFILE, key).apply();
        }
        return key;
    }

    private MinecraftProfile currentProfile() {
        String key = currentProfileKey();
        if (key.isEmpty()) return null;
        return LauncherProfiles.mainProfileJson.profiles.get(key);
    }

    private MinecraftProfile profileByKey(String key) {
        ensureProfiles();
        if (key == null) return null;
        return LauncherProfiles.mainProfileJson.profiles.get(key);
    }

    private static String ensureSelectedAccountName(Context ctx) {
        File dir = new File(Tools.DIR_ACCOUNT_NEW);
        String name = PojavProfile.getCurrentProfileName(ctx);
        if (name != null && !name.isEmpty() && new File(dir, name + ".json").exists()) return name;
        String[] files = dir.list();
        if (files != null) {
            List<String> names = new ArrayList<>();
            for (String f : files) if (f.endsWith(".json")) names.add(f.substring(0, f.length() - 5));
            Collections.sort(names);
            if (!names.isEmpty()) {
                PojavProfile.setCurrentProfile(ctx, names.get(0));
                return names.get(0);
            }
        }
        return "";
    }

    private static int defaultRamAllocation(int deviceRamMb) {
        if (deviceRamMb < 1024) return 296;
        if (deviceRamMb < 1536) return 448;
        if (deviceRamMb < 2048) return 656;
        boolean is32 = Build.SUPPORTED_64_BIT_ABIS == null || Build.SUPPORTED_64_BIT_ABIS.length == 0;
        if (is32) return 696;
        if (deviceRamMb < 3064) return 936;
        if (deviceRamMb < 4096) return 1144;
        if (deviceRamMb < 6144) return 1536;
        return 2048;
    }

    private boolean isVersionInstalled(String id) {
        if (id == null || id.isEmpty() || Tools.DIR_HOME_VERSION == null) return false;
        File dir = new File(Tools.DIR_HOME_VERSION, id);
        return new File(dir, id + ".json").exists();
    }

    private static List<String> listJsonFiles(File dir) {
        List<String> out = new ArrayList<>();
        if (dir == null) return out;
        File[] files = dir.listFiles();
        if (files != null) {
            for (File f : files) {
                if (f.isFile() && f.getName().endsWith(".json")) out.add(f.getName());
            }
        }
        Collections.sort(out, String.CASE_INSENSITIVE_ORDER);
        return out;
    }

    // ------------------------------------------------------------- content files

    private static String sanitizeFileName(String name) {
        if (name == null) return "file";
        name = name.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1F]", "_").trim();
        if (name.isEmpty() || name.equals(".") || name.equals("..")) return "file";
        return name;
    }

    private static String queryDisplayName(Context ctx, Uri uri) {
        String result = null;
        Cursor cursor = null;
        try {
            cursor = ctx.getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) result = cursor.getString(idx);
            }
        } catch (Throwable ignored) {
        } finally {
            if (cursor != null) try { cursor.close(); } catch (Throwable ignored) {}
        }
        if (result == null) {
            result = uri.getLastPathSegment();
            if (result != null) {
                int slash = result.lastIndexOf('/');
                if (slash >= 0) result = result.substring(slash + 1);
            }
        }
        return sanitizeFileName(result == null ? "file" : result);
    }

    private static File uniqueFile(File dir, String name) {
        File f = new File(dir, name);
        if (!f.exists()) return f;
        String base = name, ext = "";
        int dot = name.lastIndexOf('.');
        if (dot > 0) { base = name.substring(0, dot); ext = name.substring(dot); }
        for (int i = 1; i < 10000; i++) {
            f = new File(dir, base + " (" + i + ")" + ext);
            if (!f.exists()) return f;
        }
        return new File(dir, System.currentTimeMillis() + "_" + name);
    }

    private static File resolveGameDir(Context ctx) {
        if (Tools.CTRLMAP_PATH == null || Tools.DIR_ACCOUNT_NEW == null || Tools.DIR_HOME_VERSION == null) {
            Tools.initStorageConstants(ctx);
        }
        if (LauncherPreferences.DEFAULT_PREF == null) LauncherPreferences.loadPreferences(ctx);
        if (LauncherProfiles.mainProfileJson == null || LauncherProfiles.mainProfileJson.profiles == null
                || LauncherProfiles.mainProfileJson.profiles.isEmpty()) {
            LauncherProfiles.load();
        }
        MinecraftProfile profile = null;
        String key = LauncherPreferences.DEFAULT_PREF.getString(LauncherPreferences.PREF_KEY_CURRENT_PROFILE, "");
        if (key != null && LauncherProfiles.mainProfileJson != null && LauncherProfiles.mainProfileJson.profiles != null) {
            profile = LauncherProfiles.mainProfileJson.profiles.get(key);
        }
        return profile == null ? new File(Tools.DIR_GAME_NEW) : Tools.getGameDirPath(profile);
    }

    /**
     * Copies a document picked via SAF into the correct folder.
     * kind: "mod" | "resourcepack" | "shader" | "control"
     * @return absolute path of the copied file
     */
    public static String importFromUri(Context ctx, String kind, Uri uri) throws Exception {
        if (kind == null) kind = "";
        String name = queryDisplayName(ctx, uri);
        File dir;
        String lower = name.toLowerCase();
        switch (kind) {
            case "mod":
                if (!lower.endsWith(".jar")) throw new IOException("Для модов нужен файл .jar");
                dir = new File(resolveGameDir(ctx), "mods");
                break;
            case "resourcepack":
                if (!lower.endsWith(".zip")) throw new IOException("Для ресурспаков нужен файл .zip");
                dir = new File(resolveGameDir(ctx), "resourcepacks");
                break;
            case "shader":
                if (!lower.endsWith(".zip")) throw new IOException("Для шейдеров нужен файл .zip");
                dir = new File(resolveGameDir(ctx), "shaderpacks");
                break;
            case "control":
                KotomarhAssets.ensureBundled(ctx);
                if (!lower.endsWith(".json")) name = name + ".json";
                dir = new File(Tools.CTRLMAP_PATH);
                break;
            default:
                throw new IOException("Неизвестный тип файла");
        }
        if (!dir.exists() && !dir.mkdirs()) throw new IOException("Не удалось создать папку " + dir.getAbsolutePath());
        File out = uniqueFile(dir, name);
        InputStream in = ctx.getContentResolver().openInputStream(uri);
        if (in == null) throw new IOException("Не удалось открыть выбранный файл");
        File tmp = new File(dir, ".import.tmp");
        try (InputStream is = in; OutputStream os = new FileOutputStream(tmp)) {
            byte[] buf = new byte[32768];
            int n;
            while ((n = is.read(buf)) > 0) os.write(buf, 0, n);
            os.flush();
        } catch (Throwable t) {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            throw t;
        }
        if (out.exists()) //noinspection ResultOfMethodCallIgnored
            out.delete();
        if (!tmp.renameTo(out)) {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            throw new IOException("Не удалось сохранить файл " + out.getName());
        }
        return out.getAbsolutePath();
    }

    // ------------------------------------------------------------- options.txt

    private static LinkedHashMap<String, String> readOptions(File optionsFile) {
        LinkedHashMap<String, String> map = new LinkedHashMap<>();
        if (optionsFile == null || !optionsFile.exists()) return map;
        try (BufferedReader br = new BufferedReader(new InputStreamReader(new FileInputStream(optionsFile), StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) {
                int idx = line.indexOf(':');
                if (idx <= 0) continue;
                map.put(line.substring(0, idx), line.substring(idx + 1));
            }
        } catch (Throwable t) {
            Log.e(TAG, "readOptions failed", t);
        }
        return map;
    }

    private static void writeOptions(File optionsFile, LinkedHashMap<String, String> map) throws IOException {
        File parent = optionsFile.getParentFile();
        if (parent != null && !parent.exists()) //noinspection ResultOfMethodCallIgnored
            parent.mkdirs();
        try (BufferedWriter bw = new BufferedWriter(new OutputStreamWriter(new FileOutputStream(optionsFile), StandardCharsets.UTF_8))) {
            for (Map.Entry<String, String> e : map.entrySet()) {
                bw.write(e.getKey());
                bw.write(':');
                bw.write(e.getValue() == null ? "" : e.getValue());
                bw.newLine();
            }
        }
    }

    private static List<String> parseOptionList(String value) {
        List<String> out = new ArrayList<>();
        if (value == null) return out;
        String s = value.trim();
        if (s.startsWith("[")) s = s.substring(1);
        if (s.endsWith("]")) s = s.substring(0, s.length() - 1);
        StringBuilder cur = new StringBuilder();
        boolean inQuotes = false;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"') { inQuotes = !inQuotes; continue; }
            if (c == '\\' && inQuotes && i + 1 < s.length()) { cur.append(s.charAt(++i)); continue; }
            if (c == ',' && !inQuotes) {
                String t = cur.toString().trim();
                if (!t.isEmpty()) out.add(t);
                cur.setLength(0);
            } else {
                cur.append(c);
            }
        }
        String t = cur.toString().trim();
        if (!t.isEmpty()) out.add(t);
        return out;
    }

    private static String serializeOptionList(List<String> items) {
        StringBuilder sb = new StringBuilder("[");
        for (int i = 0; i < items.size(); i++) {
            if (i > 0) sb.append(',');
            sb.append('"').append(items.get(i).replace("\\", "\\\\").replace("\"", "\\\"")).append('"');
        }
        return sb.append(']').toString();
    }

    private static boolean optionListHasToken(List<String> items, String entryName) {
        String base = entryName;
        if (base.endsWith(".disabled")) base = base.substring(0, base.length() - 9);
        String noExt = base.endsWith(".zip") ? base.substring(0, base.length() - 4) : base;
        String[] candidates = {"file/" + base, "file/" + noExt, base, noExt};
        for (String token : items) {
            for (String c : candidates) if (c.equals(token)) return true;
        }
        return false;
    }

    private static List<String> withoutPackTokens(List<String> items, String entryName) {
        String base = entryName;
        if (base.endsWith(".disabled")) base = base.substring(0, base.length() - 9);
        String noExt = base.endsWith(".zip") ? base.substring(0, base.length() - 4) : base;
        String[] candidates = {"file/" + base, "file/" + noExt, base, noExt};
        List<String> out = new ArrayList<>();
        for (String token : items) {
            boolean drop = false;
            for (String c : candidates) if (c.equals(token)) { drop = true; break; }
            if (!drop) out.add(token);
        }
        return out;
    }

    // ------------------------------------------------------------- iris.properties

    private static Properties readIris(File irisFile) {
        Properties p = new Properties();
        if (irisFile != null && irisFile.exists()) {
            try (InputStream in = new FileInputStream(irisFile)) {
                p.load(in);
            } catch (Throwable t) {
                Log.e(TAG, "readIris failed", t);
            }
        }
        return p;
    }

    private static void writeIris(File irisFile, Properties p) throws IOException {
        File parent = irisFile.getParentFile();
        if (parent != null && !parent.exists()) //noinspection ResultOfMethodCallIgnored
            parent.mkdirs();
        try (OutputStream out = new FileOutputStream(irisFile)) {
            p.store(out, "Kotomarh Launcher / Iris");
        }
    }

    private static boolean isTrue(String value) {
        return value != null && (value.equalsIgnoreCase("true") || value.equalsIgnoreCase("on") || value.equals("1"));
    }

    // ------------------------------------------------------------- state

    @JavascriptInterface
    public String getState() {
        try {
            requirePrefs();
            ensureProfiles();
            reconcileInstaller();
            SharedPreferences prefs = LauncherPreferences.DEFAULT_PREF;
            MinecraftLauncherProfiles pj = LauncherProfiles.mainProfileJson;
            JSONObject root = new JSONObject();

            // Accounts
            String selectedAccount = ensureSelectedAccountName(mActivity);
            JSONArray accounts = new JSONArray();
            File accDir = new File(Tools.DIR_ACCOUNT_NEW);
            File[] accFiles = accDir.listFiles();
            List<File> accSorted = new ArrayList<>();
            if (accFiles != null) for (File f : accFiles) if (f.isFile() && f.getName().endsWith(".json")) accSorted.add(f);
            Collections.sort(accSorted, (a, b) -> a.getName().compareToIgnoreCase(b.getName()));
            String selectedLoaded = null;
            String firstLoaded = null;
            for (File f : accSorted) {
                String n = f.getName().substring(0, f.getName().length() - 5);
                MinecraftAccount acc = null;
                // A concurrent save may briefly expose an unreadable file on older builds: retry briefly.
                for (int attempt = 0; attempt < 3 && acc == null; attempt++) {
                    if (attempt > 0) {
                        try { Thread.sleep(25L); } catch (InterruptedException ignored) { break; }
                    }
                    acc = MinecraftAccount.load(n);
                }
                if (acc == null) continue;
                boolean isSel = n.equals(selectedAccount) || acc.username.equals(selectedAccount);
                if (firstLoaded == null) firstLoaded = n;
                if (isSel) selectedLoaded = n;
                JSONObject ao = new JSONObject();
                ao.put("name", acc.username);
                ao.put("type", acc.isMicrosoft ? "microsoft" : "local");
                ao.put("selected", isSel);
                accounts.put(ao);
            }
            if (selectedLoaded != null) {
                selectedAccount = selectedLoaded;
            } else if (firstLoaded != null) {
                // The stored selection points to a missing/corrupt file: fall back to the first valid account.
                selectedAccount = firstLoaded;
                PojavProfile.setCurrentProfile(mActivity, selectedAccount);
                for (int i = 0; i < accounts.length(); i++) {
                    JSONObject ao = accounts.optJSONObject(i);
                    if (ao != null) ao.put("selected", i == 0);
                }
            }
            root.put("accounts", accounts);
            root.put("selectedAccount", nn(selectedAccount));
            root.put("authBusy", mActivity.isAccountAuthBusy());

            // Profiles
            String selKey = currentProfileKey();
            JSONArray profiles = new JSONArray();
            String selectedVersion = "";
            String selectedControl = "";
            for (Map.Entry<String, MinecraftProfile> e : pj.profiles.entrySet()) {
                String k = e.getKey();
                MinecraftProfile p = e.getValue();
                if (k == null || p == null) continue;
                JSONObject po = new JSONObject();
                po.put("key", k);
                po.put("name", nn(p.name));
                po.put("lastVersionId", nn(p.lastVersionId));
                po.put("controlFile", nn(p.controlFile));
                po.put("selected", k.equals(selKey));
                String effective = "";
                try { effective = AsyncMinecraftDownloader.normalizeVersionId(p.lastVersionId == null ? "" : p.lastVersionId); } catch (Throwable ignored) {}
                po.put("effectiveVersion", nn(effective));
                boolean installed = isVersionInstalled(effective) || isVersionInstalled(p.lastVersionId);
                po.put("installed", installed);
                String[] target = detectProfileTarget(p);
                po.put("loader", target[0]);
                po.put("mcVersion", target[1]);
                profiles.put(po);
                if (k.equals(selKey)) {
                    selectedVersion = effective;
                    selectedControl = p.controlFile == null ? "" : p.controlFile;
                }
            }
            root.put("profiles", profiles);
            root.put("selectedProfileKey", nn(selKey));
            root.put("selectedVersion", nn(selectedVersion));

            // Settings
            int deviceRam = Tools.getTotalDeviceMemory(mActivity);
            JSONObject settings = new JSONObject();
            settings.put("ramMb", LauncherPreferences.PREF_RAM_ALLOCATION);
            settings.put("ramMaxMb", Math.max(1024, (deviceRam - 128) / 128 * 128));
            settings.put("deviceRamMb", deviceRam);
            settings.put("ramDefaultMb", defaultRamAllocation(deviceRam));
            settings.put("renderer", LauncherPreferences.PREF_RENDERER == null ? "opengles2" : LauncherPreferences.PREF_RENDERER);
            settings.put("resolutionRatio", Math.round(LauncherPreferences.PREF_SCALE_FACTOR * 100f));
            settings.put("javaArgs", nn(LauncherPreferences.PREF_CUSTOM_JAVA_ARGS == null ? "" : LauncherPreferences.PREF_CUSTOM_JAVA_ARGS));
            settings.put("buttonSize", (int) LauncherPreferences.PREF_BUTTONSIZE);
            String defCtrl = LauncherPreferences.PREF_DEFAULTCTRL_PATH == null ? Tools.CTRLDEF_FILE : LauncherPreferences.PREF_DEFAULTCTRL_PATH;
            settings.put("defaultCtrlAbs", nn(defCtrl));
            settings.put("defaultCtrlRel", nn(new File(defCtrl).getName()));
            settings.put("performanceMode", LauncherPreferences.DEFAULT_PREF.getBoolean(PERF_PREF_KEY, false));
            root.put("settings", settings);

            // Control layouts
            JSONArray controls = new JSONArray();
            for (String file : listJsonFiles(new File(Tools.CTRLMAP_PATH))) {
                JSONObject co = new JSONObject();
                co.put("file", file);
                String label;
                if (KotomarhAssets.PHONE_CONTROL.equals(file)) label = "Kotomarh PE — телефон";
                else if (KotomarhAssets.TABLET_CONTROL.equals(file)) label = "Kotomarh PE — планшет";
                else if ("default.json".equals(file)) label = "Стандарт Pojav";
                else label = file.endsWith(".json") ? file.substring(0, file.length() - 5) : file;
                co.put("label", label);
                controls.put(co);
            }
            root.put("controls", controls);
            root.put("selectedControl", nn(selectedControl));
            root.put("defaultControlFile", KotomarhAssets.defaultControlFile(mActivity));

            // Versions installed
            JSONArray installed = new JSONArray();
            File versionsDir = new File(Tools.DIR_HOME_VERSION);
            File[] vDirs = versionsDir.listFiles();
            List<String> vNames = new ArrayList<>();
            if (vDirs != null) {
                for (File d : vDirs) {
                    if (d.isDirectory() && new File(d, d.getName() + ".json").exists()) vNames.add(d.getName());
                }
            }
            Collections.sort(vNames, String.CASE_INSENSITIVE_ORDER);
            for (String v : vNames) installed.put(v);
            root.put("installedVersions", installed);

            // Game dir + counts + shaders
            MinecraftProfile cp = pj.profiles.get(selKey);
            File gameDir = cp == null ? new File(Tools.DIR_GAME_NEW) : Tools.getGameDirPath(cp);
            root.put("gameDir", gameDir.getAbsolutePath());
            root.put("storageRoot", Tools.DIR_GAME_HOME);

            JSONObject counts = new JSONObject();
            counts.put("mods", listMods(gameDir).length());
            counts.put("resourcePacks", listResourcePacks(gameDir).length());
            counts.put("shaderPacks", listShaderPacks(gameDir).length());
            root.put("counts", counts);

            File irisFile = new File(new File(gameDir, "config"), "iris.properties");
            Properties iris = readIris(irisFile);
            boolean shadersEnabled = isTrue(iris.getProperty(KEY_IRIS_ENABLE, "false"));
            String shaderPack = iris.getProperty(KEY_IRIS_PACK, "");
            root.put("shadersEnabled", shadersEnabled);
            root.put("activeShader", shadersEnabled && shaderPack != null ? shaderPack : "");
            root.put("shaderPackSetting", nn(shaderPack));
            File spDir = new File(gameDir, "shaderpacks");
            root.put("builtinShaderInstalled", new File(spDir, KotomarhAssets.BUILTIN_SHADER_NAME).exists());
            root.put("builtinShaderName", KotomarhAssets.BUILTIN_SHADER_NAME);
            root.put("builtinShaderVersion", KotomarhAssets.BUILTIN_SHADER_VERSION);

            JMinecraftVersionList list = versionList();
            root.put("hasVersionList", list != null && list.versions != null);
            root.put("busy", ProgressKeeper.getTaskCount() > 0);

            root.put("isTablet", KotomarhAssets.isTablet(mActivity));
            root.put("versionName", BuildConfig.VERSION_NAME);
            root.put("androidVersion", Build.VERSION.RELEASE);
            root.put("deviceModel", Build.MANUFACTURER + " " + Build.MODEL);
            root.put("ok", true);
            return root.toString();
        } catch (Throwable t) {
            Log.e(TAG, "getState failed", t);
            return fail("Не удалось получить состояние: " + msg(t));
        }
    }

    private static JMinecraftVersionList versionList() {
        Object o = ExtraCore.getValue(ExtraConstants.RELEASE_TABLE);
        return o instanceof JMinecraftVersionList ? (JMinecraftVersionList) o : null;
    }

    private static final String PENDING_NAME = "kotomarh_pending_name";
    private static final String PENDING_LOADER = "kotomarh_pending_loader";
    private static final String PENDING_MC = "kotomarh_pending_mc";
    private static final String PENDING_KEY = "kotomarh_pending_key";
    private static final String PENDING_KEYS = "kotomarh_pending_keys";
    private static final String PENDING_TIME = "kotomarh_pending_time";
    private static final String PENDING_MODE = "kotomarh_pending_mode";
    private static final String PENDING_SEEN = "kotomarh_pending_seen";
    private static volatile long sLastVersionFetch = 0L;

    private static String readTextFile(File f) throws IOException {
        try (FileInputStream in = new FileInputStream(f)) {
            long len = f.length();
            int cap = (int) Math.min(Math.max(len, 0L), 8L * 1024L * 1024L);
            byte[] data = new byte[cap];
            int off = 0, n;
            while (off < data.length && (n = in.read(data, off, data.length - off)) > 0) off += n;
            return new String(data, 0, off, StandardCharsets.UTF_8);
        }
    }

    private static void writeTextFile(File f, String s) throws IOException {
        File parent = f.getParentFile();
        if (parent != null && !parent.exists()) //noinspection ResultOfMethodCallIgnored
            parent.mkdirs();
        try (OutputStreamWriter w = new OutputStreamWriter(new FileOutputStream(f), StandardCharsets.UTF_8)) {
            w.write(s);
        }
    }

    private static HttpURLConnection openUrl(String url, String accept, int connectMs, int readMs) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(connectMs);
        c.setReadTimeout(readMs);
        c.setInstanceFollowRedirects(true);
        c.setRequestProperty("User-Agent", "KotomarhLauncher/0.1.27 (ru.kotomarh.launcher; Android)");
        if (accept != null) c.setRequestProperty("Accept", accept);
        return c;
    }

    private static String readHttpSimple(HttpURLConnection c, String errPrefix) throws IOException {
        int code = c.getResponseCode();
        InputStream raw = (code >= 200 && code < 400) ? c.getInputStream() : c.getErrorStream();
        StringBuilder sb = new StringBuilder();
        if (raw != null) {
            try (BufferedReader br = new BufferedReader(new InputStreamReader(raw, StandardCharsets.UTF_8))) {
                char[] buf = new char[4096];
                int n;
                while ((n = br.read(buf)) > 0) sb.append(buf, 0, n);
            }
        }
        if (code < 200 || code >= 400) throw new IOException(errPrefix + " (HTTP " + code + ")");
        return sb.toString();
    }

    private static String fetchText(String url, String accept, String errPrefix) throws IOException {
        HttpURLConnection c = null;
        try {
            c = openUrl(url, accept, 15000, 30000);
            return readHttpSimple(c, errPrefix);
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private static void downloadFileTo(String url, File target) throws IOException {
        HttpURLConnection c = null;
        File tmp = new File(target.getAbsolutePath() + ".tmp");
        try {
            c = openUrl(url, "*/*", 15000, 60000);
            int code = c.getResponseCode();
            if (code < 200 || code >= 400) throw new IOException("HTTP " + code);
            File parent = target.getParentFile();
            if (parent != null && !parent.exists()) //noinspection ResultOfMethodCallIgnored
                parent.mkdirs();
            long total = 0;
            try (InputStream in = c.getInputStream(); OutputStream os = new FileOutputStream(tmp)) {
                byte[] buf = new byte[32768];
                int n;
                while ((n = in.read(buf)) > 0) {
                    os.write(buf, 0, n);
                    total += n;
                }
                os.flush();
            }
            if (total <= 0) throw new IOException("пустой файл");
            //noinspection ResultOfMethodCallIgnored
            if (target.exists()) target.delete();
            if (!tmp.renameTo(target)) throw new IOException("не удалось сохранить файл");
            tmp = null;
        } finally {
            if (c != null) c.disconnect();
            if (tmp != null && tmp.exists()) //noinspection ResultOfMethodCallIgnored
                tmp.delete();
        }
    }

    /**
     * Returns the Mojang version list, falling back to the cached version_list.json and then to a
     * direct download. This makes launching work even if the asynchronous startup fetch has not
     * finished yet or failed once.
     */
    private JMinecraftVersionList ensureVersionList() {
        JMinecraftVersionList list = versionList();
        if (list != null && list.versions != null && list.versions.length > 0) return list;
        try {
            File cache = new File(Tools.DIR_DATA, "version_list.json");
            if (cache.isFile() && cache.length() > 0) {
                JMinecraftVersionList parsed = new Gson().fromJson(readTextFile(cache), JMinecraftVersionList.class);
                if (parsed != null && parsed.versions != null && parsed.versions.length > 0) {
                    ExtraCore.setValue(ExtraConstants.RELEASE_TABLE, parsed);
                    return parsed;
                }
            }
        } catch (Throwable t) {
            Log.w(TAG, "version list cache read failed", t);
        }
        if (System.currentTimeMillis() - sLastVersionFetch < 30000L) return versionList();
        sLastVersionFetch = System.currentTimeMillis();
        HttpURLConnection c = null;
        try {
            c = openUrl(LauncherPreferences.PREF_VERSION_REPOS, "application/json", 10000, 20000);
            String body = readHttpSimple(c, "Не удалось загрузить список версий");
            JMinecraftVersionList parsed = new Gson().fromJson(body, JMinecraftVersionList.class);
            if (parsed != null && parsed.versions != null && parsed.versions.length > 0) {
                ExtraCore.setValue(ExtraConstants.RELEASE_TABLE, parsed);
                try {
                    writeTextFile(new File(Tools.DIR_DATA, "version_list.json"), body);
                } catch (Throwable ignored) {
                }
                return parsed;
            }
        } catch (Throwable t) {
            Log.w(TAG, "version list fetch failed", t);
        } finally {
            if (c != null) c.disconnect();
        }
        return versionList();
    }

    private JSONObject readVersionJson(String id) {
        if (id == null || id.isEmpty() || id.contains("/") || id.contains("\\") || id.contains("..")) return null;
        try {
            File f = new File(new File(Tools.DIR_HOME_VERSION, id), id + ".json");
            if (!f.isFile()) return null;
            return new JSONObject(readTextFile(f));
        } catch (Throwable ignored) {
            return null;
        }
    }

    /** Detects the mod loader and the Minecraft version of a profile from its version JSON. */
    private String[] detectProfileTarget(MinecraftProfile p) {
        if (p == null) return new String[]{"", ""};
        String ver = p.lastVersionId == null ? "" : p.lastVersionId.trim();
        if (ver.isEmpty()) return new String[]{"", ""};
        if (MinecraftProfile.LATEST_RELEASE.equals(ver) || MinecraftProfile.LATEST_SNAPSHOT.equals(ver)) {
            String eff = ver;
            try {
                eff = AsyncMinecraftDownloader.normalizeVersionId(ver);
            } catch (Throwable ignored) {
            }
            return new String[]{"", eff};
        }
        return detectVersionTarget(ver);
    }

    /** Detects the mod loader and base Minecraft version for any installed version id. */
    private String[] detectVersionTarget(String versionId) {
        String ver = versionId == null ? "" : versionId.trim();
        if (ver.isEmpty()) return new String[]{"", ""};
        JSONObject json = readVersionJson(ver);
        String loader = "", mc = "";
        if (json != null) {
            mc = json.optString("inheritsFrom", "").trim();
            String probe = (json.optString("id", "") + " " + json.optString("mainClass", "") + " "
                    + json.optString("libraries", "")).toLowerCase(Locale.ROOT);
            if (probe.contains("neoforge") || probe.contains("neoforged")) loader = "neoforge";
            else if (probe.contains("fabric")) loader = "fabric";
            else if (probe.contains("quilt")) loader = "quilt";
            else if (probe.contains("forge")) loader = "forge";
        } else {
            String lower = ver.toLowerCase(Locale.ROOT);
            if (lower.contains("neoforge") || lower.contains("neoforged")) loader = "neoforge";
            else if (lower.contains("fabric")) loader = "fabric";
            else if (lower.contains("quilt")) loader = "quilt";
            else if (lower.contains("forge")) loader = "forge";
        }
        if (mc.isEmpty()) {
            if (loader.isEmpty()) {
                mc = ver;
            } else {
                mc = baseMcVersionFromId(ver, versionList());
            }
        }
        return new String[]{loader, mc};
    }

    /**
     * Resolves the base Minecraft version even when the selected id is an already installed
     * loader version (for example neoforge-21.1.269 -> 1.21.1, 1.21.1-forge-52.0.1 -> 1.21.1,
     * fabric-loader-0.16.0-1.21.1 -> 1.21.1).
     */
    private String baseMcVersionFromId(String versionId, JMinecraftVersionList list) {
        String v = versionId == null ? "" : versionId.trim();
        if (v.isEmpty()) return "";
        if (MinecraftProfile.LATEST_RELEASE.equals(v)) {
            return list != null && list.latest != null && list.latest.get("release") != null ? list.latest.get("release") : v;
        }
        if (MinecraftProfile.LATEST_SNAPSHOT.equals(v)) {
            return list != null && list.latest != null && list.latest.get("snapshot") != null ? list.latest.get("snapshot") : v;
        }
        boolean haveList = list != null && list.versions != null && list.versions.length > 0;
        JSONObject json = readVersionJson(v);
        if (json != null) {
            String inherit = json.optString("inheritsFrom", "").trim();
            if (!inherit.isEmpty()) return inherit;
            String probe = (json.optString("id", "") + " " + json.optString("mainClass", "") + " "
                    + json.optString("libraries", "")).toLowerCase(Locale.ROOT);
            boolean modded = probe.contains("neoforge") || probe.contains("neoforged")
                    || probe.contains("fabric") || probe.contains("quilt") || probe.contains("forge");
            if (!modded) return v;
        }
        String lower = v.toLowerCase(Locale.ROOT);
        Matcher nf = Pattern.compile("^(?:neoforged?)-([0-9]+)\\.([0-9]+)(?:\\.[0-9]+)?(?:[-+].*)?$").matcher(lower);
        if (nf.matches()) {
            String minor = nf.group(2);
            String cand = "1." + nf.group(1) + ("0".equals(minor) ? "" : "." + minor);
            if (!haveList || isKnownConcreteVersion(cand, list)) return cand;
        }
        Matcher m = Pattern.compile("(?:^|[-_+])(1\\.[0-9]+(?:\\.[0-9]+)?)(?:$|[-_+])").matcher(lower);
        while (m.find()) {
            String cand = m.group(1);
            if (!haveList || isKnownConcreteVersion(cand, list)) return cand;
        }
        return v;
    }

    /** Finds an already installed version for the requested loader and base MC version. */
    private String findInstalledLoaderVersion(String ld, String mc, String preferred) {
        if (ld == null || ld.isEmpty() || mc == null || mc.isEmpty()) return "";
        if (Tools.DIR_HOME_VERSION == null) return "";
        File[] dirs = new File(Tools.DIR_HOME_VERSION).listFiles();
        if (dirs == null) return "";
        String best = "";
        for (File d : dirs) {
            if (d == null || !d.isDirectory()) continue;
            String id = d.getName();
            if (id == null || id.isEmpty() || !new File(d, id + ".json").isFile()) continue;
            String[] t = detectVersionTarget(id);
            if (!ld.equals(t[0]) || !mc.equals(t[1])) continue;
            if (id.equals(preferred)) return id;
            if (best.isEmpty() || compareVersions(id, best) > 0) best = id;
        }
        return best;
    }

    private static String resolveMcVersion(String versionId, JMinecraftVersionList list) {
        String v = versionId == null ? "" : versionId.trim();
        if (v.isEmpty() || MinecraftProfile.LATEST_RELEASE.equals(v)) {
            return list != null && list.latest != null ? list.latest.get("release") : null;
        }
        if (MinecraftProfile.LATEST_SNAPSHOT.equals(v)) {
            return list != null && list.latest != null ? list.latest.get("snapshot") : null;
        }
        return v;
    }

    private boolean isKnownConcreteVersion(String mc, JMinecraftVersionList list) {
        if (mc == null || mc.isEmpty()) return false;
        if (isVersionInstalled(mc)) return true;
        if (list != null && list.versions != null) {
            for (JMinecraftVersionList.Version v : list.versions) {
                if (v != null && mc.equals(v.id)) return true;
            }
        }
        return false;
    }

    private static List<String> parseXmlVersions(String xml) {
        List<String> out = new ArrayList<>();
        if (xml == null) return out;
        Matcher m = Pattern.compile("<version>([^<]+)</version>").matcher(xml);
        while (m.find()) out.add(m.group(1).trim());
        return out;
    }

    private static int compareVersions(String a, String b) {
        String[] pa = a.split("[^0-9]+"), pb = b.split("[^0-9]+");
        int n = Math.max(pa.length, pb.length);
        for (int i = 0; i < n; i++) {
            int x = 0, y = 0;
            try {
                if (i < pa.length && !pa[i].isEmpty()) x = Integer.parseInt(pa[i]);
            } catch (Throwable ignored) {
            }
            try {
                if (i < pb.length && !pb[i].isEmpty()) y = Integer.parseInt(pb[i]);
            } catch (Throwable ignored) {
            }
            if (x != y) return x < y ? -1 : 1;
        }
        return 0;
    }

    private static String neoForgePrefix(String mc) {
        if (mc == null) return null;
        String[] parts = mc.split("\\.");
        if (parts.length < 3 || !"1".equals(parts[0])) return null;
        int major, minor;
        try {
            major = Integer.parseInt(parts[1]);
            minor = Integer.parseInt(parts[2]);
        } catch (Throwable t) {
            return null;
        }
        if (major < 20 || (major == 20 && minor < 2)) return null;
        if (major > 21 || (major == 21 && minor > 1)) return null;
        return major + "." + minor + ".";
    }

    private static void clearPendingInstaller(SharedPreferences sp) {
        sp.edit().remove(PENDING_NAME).remove(PENDING_LOADER).remove(PENDING_MC)
                .remove(PENDING_KEY).remove(PENDING_KEYS).remove(PENDING_TIME).remove(PENDING_MODE)
                .remove(PENDING_SEEN).apply();
    }

    /** True while the separate :gui_installer process (JavaGUILauncherActivity) is still alive. */
    private boolean isGuiInstallerProcessRunning() {
        try {
            android.app.ActivityManager am = (android.app.ActivityManager)
                    mActivity.getSystemService(Context.ACTIVITY_SERVICE);
            if (am == null) return false;
            String wanted = mActivity.getPackageName() + ":gui_installer";
            java.util.List<android.app.ActivityManager.RunningAppProcessInfo> procs = am.getRunningAppProcesses();
            if (procs != null) {
                for (android.app.ActivityManager.RunningAppProcessInfo p : procs) {
                    if (p != null && wanted.equals(p.processName)) return true;
                }
            }
        } catch (Throwable ignored) {
        }
        return false;
    }

    /**
     * After the Forge/NeoForge headless installer finishes (its :gui_installer process exits),
     * LauncherProfiles gets a profile created by the installer. For a new profile we rename it and
     * drop the placeholder; for an existing profile we copy its lastVersionId into that profile and
     * drop the installer-created duplicate. If the installer process died without creating a
     * profile, the pending state and placeholder are cleaned up here in the launcher process.
     */
    private void reconcileInstaller() {
        SharedPreferences sp = LauncherPreferences.DEFAULT_PREF;
        if (sp == null) return;
        String pendLoader = sp.getString(PENDING_LOADER, "");
        long t = sp.getLong(PENDING_TIME, 0L);
        if (pendLoader == null || pendLoader.isEmpty() || t == 0L) return;
        String pendName = sp.getString(PENDING_NAME, "");
        if (pendName == null) pendName = "";
        if (System.currentTimeMillis() - t > 30L * 60L * 1000L) {
            clearPendingInstaller(sp);
            return;
        }
        try {
            LauncherProfiles.load();
            MinecraftLauncherProfiles pj = LauncherProfiles.mainProfileJson;
            if (pj == null || pj.profiles == null) return;
            String mode = sp.getString(PENDING_MODE, "new");
            String pendKey = sp.getString(PENDING_KEY, "");
            if (pendKey == null) pendKey = "";
            Set<String> oldKeys = new HashSet<>();
            try {
                JSONArray arr = new JSONArray(sp.getString(PENDING_KEYS, "[]"));
                for (int i = 0; i < arr.length(); i++) oldKeys.add(arr.optString(i));
            } catch (Throwable ignored) {
            }
            String foundKey = null;
            for (Map.Entry<String, MinecraftProfile> e : pj.profiles.entrySet()) {
                String k = e.getKey();
                MinecraftProfile p = e.getValue();
                if (k == null || p == null) continue;
                if (oldKeys.contains(k) || k.equals(pendKey)) continue;
                String lv = p.lastVersionId == null ? "" : p.lastVersionId.toLowerCase(Locale.ROOT);
                String nm = p.name == null ? "" : p.name.toLowerCase(Locale.ROOT);
                if (lv.contains("forge") || nm.contains("forge")) {
                    foundKey = k;
                    break;
                }
            }
            if (foundKey == null) {
                // First getState after starting the installer may happen before the
                // :gui_installer process is visible; only clean up after it has been seen
                // and has exited without producing a new profile.
                if (!sp.getBoolean(PENDING_SEEN, false)) {
                    sp.edit().putBoolean(PENDING_SEEN, true).apply();
                    return;
                }
                if (isGuiInstallerProcessRunning()) return;
                long elapsed = System.currentTimeMillis() - t;
                if (elapsed < 3000L) {
                    new Handler(Looper.getMainLooper()).postDelayed(() -> {
                        try { reconcileInstaller(); } catch (Throwable ignored) {}
                    }, 3000L - elapsed + 250L);
                    return;
                }
                // Installer failed before adding a profile: remove placeholder (new mode) and
                // clear pending so the user can retry.
                clearPendingInstaller(sp);
                if ("new".equals(mode) && !pendKey.isEmpty() && pj.profiles.containsKey(pendKey)) {
                    pj.profiles.remove(pendKey);
                    LauncherProfiles.write();
                    String cur = sp.getString(LauncherPreferences.PREF_KEY_CURRENT_PROFILE, "");
                    if (pendKey.equals(cur)) {
                        String next = pj.profiles.isEmpty() ? "" : pj.profiles.keySet().iterator().next();
                        sp.edit().putString(LauncherPreferences.PREF_KEY_CURRENT_PROFILE, next).apply();
                    }
                }
                mActivity.runOnUiThread(() -> {
                    Toast.makeText(mActivity, "Не удалось установить загрузчик. Проверьте интернет и лог.", Toast.LENGTH_LONG).show();
                    mActivity.kotomarhDataChanged();
                });
                return;
            }
            MinecraftProfile np = pj.profiles.get(foundKey);
            if (np == null) return;
            String resultKey;
            if ("existing".equals(mode)) {
                MinecraftProfile target = pendKey.isEmpty() ? null : pj.profiles.get(pendKey);
                if (target != null) {
                    target.lastVersionId = np.lastVersionId;
                    if (target.icon == null || target.icon.isEmpty()) target.icon = np.icon;
                    pj.profiles.remove(foundKey);
                    resultKey = pendKey;
                } else {
                    np.name = pendName;
                    if (np.icon == null || np.icon.isEmpty()) np.icon = "Grass";
                    resultKey = foundKey;
                }
            } else {
                MinecraftProfile old = pendKey.isEmpty() ? null : pj.profiles.get(pendKey);
                np.name = pendName;
                if (np.icon == null || np.icon.isEmpty()) np.icon = "Grass";
                if (np.controlFile == null && old != null && old.controlFile != null) np.controlFile = old.controlFile;
                if (old != null) pj.profiles.remove(pendKey);
                resultKey = foundKey;
            }
            LauncherProfiles.write();
            sp.edit().putString(LauncherPreferences.PREF_KEY_CURRENT_PROFILE, resultKey)
                    .remove(PENDING_NAME).remove(PENDING_LOADER).remove(PENDING_MC)
                    .remove(PENDING_KEY).remove(PENDING_KEYS).remove(PENDING_TIME).remove(PENDING_MODE)
                    .remove(PENDING_SEEN).apply();
            mActivity.runOnUiThread(() -> mActivity.kotomarhDataChanged());
        } catch (Throwable t2) {
            Log.w(TAG, "reconcileInstaller failed", t2);
        }
    }

    @JavascriptInterface
    public String getVersions() {
        try {
            requirePrefs();
            JMinecraftVersionList list = ensureVersionList();
            JSONObject root = new JSONObject();
            JSONArray downloadable = new JSONArray();
            boolean hasList = list != null && list.versions != null;
            String latestRelease = "", latestSnapshot = "";
            if (hasList) {
                if (list.latest != null) {
                    latestRelease = list.latest.get("release") == null ? "" : list.latest.get("release");
                    latestSnapshot = list.latest.get("snapshot") == null ? "" : list.latest.get("snapshot");
                }
                for (JMinecraftVersionList.Version v : list.versions) {
                    if (v == null || v.id == null) continue;
                    JSONObject vo = new JSONObject();
                    vo.put("id", v.id);
                    vo.put("type", nn(v.type));
                    vo.put("releaseTime", nn(v.releaseTime));
                    vo.put("latest", v.id.equals(latestRelease) || v.id.equals(latestSnapshot));
                    vo.put("latestKind", v.id.equals(latestRelease) ? "release" : (v.id.equals(latestSnapshot) ? "snapshot" : ""));
                    vo.put("installed", isVersionInstalled(v.id));
                    downloadable.put(vo);
                }
            }
            JSONArray installed = new JSONArray();
            File[] vDirs = new File(Tools.DIR_HOME_VERSION).listFiles();
            List<String> names = new ArrayList<>();
            if (vDirs != null) {
                for (File d : vDirs) if (d.isDirectory() && new File(d, d.getName() + ".json").exists()) names.add(d.getName());
            }
            Collections.sort(names, String.CASE_INSENSITIVE_ORDER);
            for (String n : names) installed.put(n);
            root.put("hasList", hasList);
            root.put("latestRelease", latestRelease);
            root.put("latestSnapshot", latestSnapshot);
            root.put("downloadable", downloadable);
            root.put("installed", installed);
            String selKey = currentProfileKey();
            MinecraftProfile p = LauncherProfiles.mainProfileJson.profiles.get(selKey);
            root.put("profileVersion", p == null ? "" : (p.lastVersionId == null ? "" : p.lastVersionId));
            return ok(root);
        } catch (Throwable t) {
            return fail("Не удалось получить список версий: " + msg(t));
        }
    }

    // ------------------------------------------------------------- accounts

    @JavascriptInterface
    public String selectAccount(String name) {
        try {
            requirePrefs();
            File f = new File(Tools.DIR_ACCOUNT_NEW, name + ".json");
            if (name == null || !f.exists()) return fail("Аккаунт не найден");
            PojavProfile.setCurrentProfile(mActivity, name);
            mActivity.kotomarhDataChanged();
            return ok();
        } catch (Throwable t) {
            return fail(msg(t));
        }
    }

    @JavascriptInterface
    public String addOfflineAccount(String name) {
        try {
            requirePrefs();
            if (name == null) name = "";
            name = name.trim();
            if (name.length() < 3 || name.length() > 16) return fail("Ник должен содержать от 3 до 16 символов");
            if (!name.matches("^[a-zA-Z0-9_]+$")) return fail("Ник может содержать только латинские буквы, цифры и «_»");
            File f = new File(Tools.DIR_ACCOUNT_NEW, name + ".json");
            if (f.exists()) return fail("Аккаунт с таким ником уже существует");
            if (!f.getParentFile().exists()) //noinspection ResultOfMethodCallIgnored
                f.getParentFile().mkdirs();
            MinecraftAccount account = new MinecraftAccount();
            account.username = name;
            account.accessToken = "0";
            account.clientToken = "0";
            account.profileId = "00000000-0000-0000-0000-000000000000";
            account.selectedVersion = "1.7.10";
            account.isMicrosoft = false;
            account.msaRefreshToken = "0";
            account.save();
            PojavProfile.setCurrentProfile(mActivity, name);
            mActivity.kotomarhDataChanged();
            return ok();
        } catch (Throwable t) {
            return fail("Не удалось создать аккаунт: " + msg(t));
        }
    }

    @JavascriptInterface
    public String deleteAccount(String name) {
        try {
            requirePrefs();
            if (name == null || name.isEmpty()) return fail("Аккаунт не указан");
            File f = new File(Tools.DIR_ACCOUNT_NEW, name + ".json");
            if (!f.exists()) return fail("Аккаунт не найден");
            if (!f.delete()) return fail("Не удалось удалить файл аккаунта");
            String cur = PojavProfile.getCurrentProfileName(mActivity);
            if (name.equals(cur)) PojavProfile.setCurrentProfile(mActivity, null);
            mActivity.kotomarhDataChanged();
            return ok();
        } catch (Throwable t) {
            return fail(msg(t));
        }
    }

    // ------------------------------------------------------------- profiles

    @JavascriptInterface
    public String selectProfile(String key) {
        try {
            if (profileByKey(key) == null) return fail("Профиль не найден");
            LauncherPreferences.DEFAULT_PREF.edit().putString(LauncherPreferences.PREF_KEY_CURRENT_PROFILE, key).apply();
            mActivity.kotomarhDataChanged();
            return ok();
        } catch (Throwable t) {
            return fail(msg(t));
        }
    }

    @JavascriptInterface
    public String createProfile(String name, String versionId, String loader) {
        try {
            ensureProfiles();
            if (name == null || name.trim().isEmpty()) {
                int n = LauncherProfiles.mainProfileJson.profiles.size() + 1;
                name = "Профиль " + n;
            }
            name = name.trim();
            if (name.length() > 40) return fail("Слишком длинное название профиля");
            if (versionId == null || versionId.trim().isEmpty()) versionId = "latest-release";
            versionId = versionId.trim();
            String ld = loader == null ? "" : loader.trim().toLowerCase(Locale.ROOT);
            if ("vanilla".equals(ld) || "none".equals(ld)) ld = "";
            if (!ld.isEmpty() && !ld.equals("fabric") && !ld.equals("quilt") && !ld.equals("forge") && !ld.equals("neoforge")) {
                return fail("Неизвестный загрузчик: " + loader);
            }
            if (ld.isEmpty()) {
                if (!isKnownVersionId(versionId)) return fail("Выберите версию из списка или установите её");
                String key = insertProfile(name, versionId);
                JSONObject o = new JSONObject();
                o.put("key", key);
                o.put("versionId", versionId);
                o.put("loader", "");
                return ok(o);
            }
            JMinecraftVersionList list = ensureVersionList();
            String mc = baseMcVersionFromId(versionId, list);
            if (mc == null || mc.isEmpty()) return fail("Список версий ещё не загружен. Откройте «Версии» и нажмите «Загрузить список» (нужен интернет).");
            if (!isKnownConcreteVersion(mc, list)) return fail("Версия Minecraft «" + mc + "» не найдена в списке Mojang");
            if (!ld.isEmpty()) {
                // The requested loader may already be installed for this Minecraft version
                // (for example neoforge-21.1.269). Reuse it instead of downloading the installer again.
                String installedVer = findInstalledLoaderVersion(ld, mc, versionId);
                if (!installedVer.isEmpty()) {
                    String key = insertProfile(name, installedVer);
                    JSONObject o = new JSONObject();
                    o.put("key", key);
                    o.put("versionId", installedVer);
                    o.put("loader", ld);
                    o.put("mcVersion", mc);
                    o.put("existing", true);
                    return ok(o);
                }
            }
            if (ld.equals("fabric") || ld.equals("quilt")) {
                String loaderName = ld.equals("fabric") ? "Fabric" : "Quilt";
                String meta = ld.equals("fabric") ? "https://meta.fabricmc.net/v2" : "https://meta.quiltmc.org/v3";
                JSONArray arr = new JSONArray(fetchText(meta + "/versions/loader/" + mc, "application/json", "Не удалось получить список версий " + loaderName));
                String lv = "";
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject entry = arr.optJSONObject(i);
                    JSONObject lo = entry == null ? null : entry.optJSONObject("loader");
                    if (lo == null) continue;
                    String cand = jsonStr(lo, "version");
                    if (cand.isEmpty()) continue;
                    boolean stable = lo.optBoolean("stable", false);
                    if (lv.isEmpty()) lv = cand;
                    if (stable) { lv = cand; break; }
                }
                if (lv.isEmpty()) return fail("Не найдена версия " + loaderName + " для Minecraft " + mc);
                String profileJson = fetchText(meta + "/versions/loader/" + mc + "/" + URLEncoder.encode(lv, "UTF-8") + "/profile/json", "application/json", "Не удалось скачать профиль " + loaderName);
                JSONObject pj2 = new JSONObject(profileJson);
                String id = jsonStr(pj2, "id");
                if (id.isEmpty() || id.contains("/") || id.contains("\\") || id.contains("..")) return fail("Некорректный ответ " + loaderName);
                File verDir = new File(Tools.DIR_HOME_VERSION, id);
                if (!verDir.exists() && !verDir.mkdirs()) return fail("Не удалось создать папку версии");
                writeTextFile(new File(verDir, id + ".json"), profileJson);
                String key = insertProfile(name, id);
                JSONObject o = new JSONObject();
                o.put("key", key);
                o.put("versionId", id);
                o.put("loader", ld);
                o.put("mcVersion", mc);
                return ok(o);
            }
            // Forge / NeoForge: download the official installer and run it headlessly.
            String[] info = resolveForgeInstaller(ld, mc);
            String loaderVersion = info[0];
            String loaderName = ld.equals("forge") ? "Forge" : "NeoForge";
            File jar = new File(Tools.DIR_DATA, "kotomarh-" + ld + "-installer.jar");
            downloadFileTo(info[1], jar);
            SharedPreferences sp = LauncherPreferences.DEFAULT_PREF;
            String pendKey = insertProfile(name, mc);
            JSONArray oldKeys = new JSONArray();
            for (String k : LauncherProfiles.mainProfileJson.profiles.keySet()) {
                if (!k.equals(pendKey)) oldKeys.put(k);
            }
            sp.edit().putString(PENDING_NAME, name).putString(PENDING_LOADER, ld).putString(PENDING_MC, mc)
                    .putString(PENDING_KEY, pendKey).putString(PENDING_KEYS, oldKeys.toString())
                    .putString(PENDING_MODE, "new").remove(PENDING_SEEN)
                    .putLong(PENDING_TIME, System.currentTimeMillis()).commit();
            launchHeadlessInstaller(jar, loaderName);
            JSONObject o = new JSONObject();
            o.put("key", pendKey);
            o.put("versionId", mc);
            o.put("loader", ld);
            o.put("pending", true);
            o.put("loaderVersion", loaderVersion);
            return ok(o);
        } catch (Throwable t) {
            return fail("Не удалось создать профиль: " + msg(t));
        }
    }

    /** Resolves the newest Forge/NeoForge installer for the given Minecraft version. */
    private String[] resolveForgeInstaller(String ld, String mc) throws Exception {
        String loaderVersion = "";
        String installerUrl;
        if ("forge".equals(ld)) {
            String xml = fetchText("https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml", "application/xml", "Не удалось получить список версий Forge");
            String prefix = mc + "-";
            for (String v : parseXmlVersions(xml)) {
                if (!v.startsWith(prefix)) continue;
                String rest = v.substring(prefix.length());
                if (loaderVersion.isEmpty() || compareVersions(rest, loaderVersion.substring(prefix.length())) > 0) loaderVersion = v;
            }
            if (loaderVersion.isEmpty()) throw new IOException("Forge для Minecraft " + mc + " не найден");
            installerUrl = ForgeUtils.getInstallerUrl(loaderVersion);
        } else {
            String prefix = neoForgePrefix(mc);
            if (prefix == null) throw new IOException("NeoForge не поддерживает Minecraft " + mc + " (нужна версия 1.20.2–1.21.1)");
            String xml = fetchText("https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml", "application/xml", "Не удалось получить список версий NeoForge");
            for (String v : parseXmlVersions(xml)) {
                if (!v.startsWith(prefix) || v.contains("-")) continue;
                if (loaderVersion.isEmpty() || compareVersions(v, loaderVersion) > 0) loaderVersion = v;
            }
            if (loaderVersion.isEmpty()) throw new IOException("NeoForge для Minecraft " + mc + " не найден");
            installerUrl = "https://maven.neoforged.net/releases/net/neoforged/neoforge/" + loaderVersion + "/neoforge-" + loaderVersion + "-installer.jar";
        }
        return new String[]{loaderVersion, installerUrl};
    }

    private void launchHeadlessInstaller(final File jar, final String loaderName) {
        mActivity.runOnUiThread(() -> {
            try {
                Intent i = new Intent(mActivity, JavaGUILauncherActivity.class);
                ForgeUtils.addHeadlessInstallArgs(i, jar, loaderName);
                mActivity.startActivity(i);
            } catch (Throwable t) {
                Toast.makeText(mActivity, "Не удалось запустить установщик " + loaderName + ": " + msg(t), Toast.LENGTH_LONG).show();
            }
        });
    }

    /**
     * Installs/changes the mod loader of an existing profile. Fabric/Quilt is applied immediately,
     * Forge/NeoForge runs the headless official installer and reconciles the profile afterwards.
     */
    @JavascriptInterface
    public String installLoader(String key, String loader) {
        try {
            requirePrefs();
            ensureProfiles();
            String targetKey = key == null ? "" : key.trim();
            if (targetKey.isEmpty()) targetKey = currentProfileKey();
            MinecraftProfile p = targetKey.isEmpty() ? null : profileByKey(targetKey);
            if (p == null) return fail("Профиль не найден");
            String ld = loader == null ? "" : loader.trim().toLowerCase(Locale.ROOT);
            if (!ld.equals("fabric") && !ld.equals("forge") && !ld.equals("neoforge") && !ld.equals("quilt")) {
                return fail("Выберите загрузчик: Fabric, Forge или NeoForge");
            }
            JMinecraftVersionList list = ensureVersionList();
            String[] detected = detectProfileTarget(p);
            String mc = detected[1] == null ? "" : detected[1].trim();
            if (mc.isEmpty()) mc = baseMcVersionFromId(p.lastVersionId, list);
            if (mc == null || mc.isEmpty() || !isKnownConcreteVersion(mc, list)) {
                return fail("Не удалось определить версию Minecraft профиля. Установите версию заново.");
            }
            if (ld.equals(detected[0]) && p.lastVersionId != null && isVersionInstalled(p.lastVersionId)) {
                JSONObject o = new JSONObject();
                o.put("key", targetKey);
                o.put("versionId", p.lastVersionId);
                o.put("loader", ld);
                o.put("mcVersion", mc);
                o.put("existing", true);
                return ok(o);
            }
            String installedVer = findInstalledLoaderVersion(ld, mc, p.lastVersionId);
            if (!installedVer.isEmpty()) {
                p.lastVersionId = installedVer;
                LauncherProfiles.write();
                mActivity.kotomarhDataChanged();
                JSONObject o = new JSONObject();
                o.put("key", targetKey);
                o.put("versionId", installedVer);
                o.put("loader", ld);
                o.put("mcVersion", mc);
                o.put("existing", true);
                return ok(o);
            }
            if (ld.equals("fabric") || ld.equals("quilt")) {
                String loaderName = ld.equals("fabric") ? "Fabric" : "Quilt";
                String meta = ld.equals("fabric") ? "https://meta.fabricmc.net/v2" : "https://meta.quiltmc.org/v3";
                JSONArray arr = new JSONArray(fetchText(meta + "/versions/loader/" + mc, "application/json", "Не удалось получить список версий " + loaderName));
                String lv = "";
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject entry = arr.optJSONObject(i);
                    JSONObject lo = entry == null ? null : entry.optJSONObject("loader");
                    if (lo == null) continue;
                    String cand = jsonStr(lo, "version");
                    if (cand.isEmpty()) continue;
                    boolean stable = lo.optBoolean("stable", false);
                    if (lv.isEmpty()) lv = cand;
                    if (stable) { lv = cand; break; }
                }
                if (lv.isEmpty()) return fail("Не найдена версия " + loaderName + " для Minecraft " + mc);
                String profileJson = fetchText(meta + "/versions/loader/" + mc + "/" + URLEncoder.encode(lv, "UTF-8") + "/profile/json", "application/json", "Не удалось скачать профиль " + loaderName);
                JSONObject pj2 = new JSONObject(profileJson);
                String id = jsonStr(pj2, "id");
                if (id.isEmpty() || id.contains("/") || id.contains("\\") || id.contains("..")) return fail("Некорректный ответ " + loaderName);
                File verDir = new File(Tools.DIR_HOME_VERSION, id);
                if (!verDir.exists() && !verDir.mkdirs()) return fail("Не удалось создать папку версии");
                writeTextFile(new File(verDir, id + ".json"), profileJson);
                p.lastVersionId = id;
                LauncherProfiles.write();
                mActivity.kotomarhDataChanged();
                JSONObject o = new JSONObject();
                o.put("key", targetKey);
                o.put("versionId", id);
                o.put("loader", ld);
                o.put("mcVersion", mc);
                o.put("loaderVersion", lv);
                return ok(o);
            }
            String[] info = resolveForgeInstaller(ld, mc);
            String loaderName = ld.equals("forge") ? "Forge" : "NeoForge";
            File jar = new File(Tools.DIR_DATA, "kotomarh-" + ld + "-installer.jar");
            downloadFileTo(info[1], jar);
            SharedPreferences sp = LauncherPreferences.DEFAULT_PREF;
            JSONArray oldKeys = new JSONArray();
            for (String k : LauncherProfiles.mainProfileJson.profiles.keySet()) oldKeys.put(k);
            sp.edit().putString(PENDING_NAME, p.name == null ? "" : p.name).putString(PENDING_LOADER, ld).putString(PENDING_MC, mc)
                    .putString(PENDING_KEY, targetKey).putString(PENDING_KEYS, oldKeys.toString())
                    .putString(PENDING_MODE, "existing").remove(PENDING_SEEN)
                    .putLong(PENDING_TIME, System.currentTimeMillis()).commit();
            launchHeadlessInstaller(jar, loaderName);
            JSONObject o = new JSONObject();
            o.put("key", targetKey);
            o.put("versionId", mc);
            o.put("loader", ld);
            o.put("pending", true);
            o.put("loaderVersion", info[0]);
            return ok(o);
        } catch (Throwable t) {
            return fail("Не удалось установить загрузчик: " + msg(t));
        }
    }

    private String insertProfile(String name, String versionId) throws Exception {
        MinecraftProfile p = MinecraftProfile.createTemplate();
        p.name = name;
        p.lastVersionId = versionId;
        String key = LauncherProfiles.getFreeProfileKey();
        LauncherProfiles.mainProfileJson.profiles.put(key, p);
        LauncherProfiles.write();
        LauncherPreferences.DEFAULT_PREF.edit().putString(LauncherPreferences.PREF_KEY_CURRENT_PROFILE, key).apply();
        mActivity.kotomarhDataChanged();
        return key;
    }

    private boolean isKnownVersionId(String id) {
        if (id == null || id.isEmpty()) return false;
        if (MinecraftProfile.LATEST_RELEASE.equals(id) || MinecraftProfile.LATEST_SNAPSHOT.equals(id)) return true;
        if (isVersionInstalled(id)) return true;
        JMinecraftVersionList list = ensureVersionList();
        if (list != null && list.versions != null) {
            for (JMinecraftVersionList.Version v : list.versions) {
                if (v != null && id.equals(v.id)) return true;
            }
        }
        return false;
    }

    @JavascriptInterface
    public String deleteProfile(String key) {
        try {
            ensureProfiles();
            MinecraftLauncherProfiles pj = LauncherProfiles.mainProfileJson;
            if (key == null || !pj.profiles.containsKey(key)) return fail("Профиль не найден");
            if (pj.profiles.size() <= 1) return fail("Нельзя удалить единственный профиль");
            pj.profiles.remove(key);
            LauncherProfiles.write();
            if (key.equals(LauncherPreferences.DEFAULT_PREF.getString(LauncherPreferences.PREF_KEY_CURRENT_PROFILE, ""))) {
                String next = pj.profiles.keySet().iterator().next();
                LauncherPreferences.DEFAULT_PREF.edit().putString(LauncherPreferences.PREF_KEY_CURRENT_PROFILE, next).apply();
            }
            mActivity.kotomarhDataChanged();
            return ok();
        } catch (Throwable t) {
            return fail("Не удалось удалить профиль: " + msg(t));
        }
    }

    @JavascriptInterface
    public String setProfileVersion(String key, String versionId) {
        try {
            MinecraftProfile p = profileByKey(key);
            if (p == null) return fail("Профиль не найден");
            if (!isKnownVersionId(versionId)) return fail("Версия не найдена в списке");
            p.lastVersionId = versionId;
            LauncherProfiles.write();
            mActivity.kotomarhDataChanged();
            return ok();
        } catch (Throwable t) {
            return fail("Не удалось изменить версию: " + msg(t));
        }
    }

    @JavascriptInterface
    public String setProfileControl(String key, String fileName) {
        try {
            MinecraftProfile p = profileByKey(key);
            if (p == null) return fail("Профиль не найден");
            if (fileName == null || fileName.trim().isEmpty()) {
                p.controlFile = null;
            } else {
                fileName = fileName.trim();
                if (fileName.contains("/") || fileName.contains("\\") || fileName.contains("..") || !fileName.endsWith(".json")) {
                    return fail("Недопустимое имя файла раскладки");
                }
                if (!new File(Tools.CTRLMAP_PATH, fileName).exists()) return fail("Файл раскладки не найден");
                p.controlFile = fileName;
            }
            LauncherProfiles.write();
            return ok();
        } catch (Throwable t) {
            return fail("Не удалось сохранить раскладку: " + msg(t));
        }
    }

    // ------------------------------------------------------------- launch

    @JavascriptInterface
    public String launch() {
        try {
            requirePrefs();
            cleanupHandBridgeMod();
            if (LauncherPreferences.DEFAULT_PREF.getBoolean(PERF_PREF_KEY, false)) {
                try { applyPerformanceMode(true); } catch (Throwable pt) { Log.e(TAG, "performance mode apply failed", pt); }
            }
            if (ProgressKeeper.getTaskCount() > 0) return fail("Подождите: идёт загрузка или установка.");
            ensureProfiles();
            MinecraftProfile profile = currentProfile();
            if (profile == null) return fail("Профиль не найден. Создайте профиль на вкладке «Главная».");
            String ver = profile.lastVersionId;
            if (ver == null || ver.trim().isEmpty() || "Unknown".equals(ver)) {
                return fail("Не выбрана версия Minecraft. Откройте «Версии» и выберите версию.");
            }
            String accName = ensureSelectedAccountName(mActivity);
            MinecraftAccount account = accName.isEmpty() ? null : MinecraftAccount.load(accName);
            if (account == null) return fail("Сначала добавьте аккаунт во вкладке «Аккаунты».");
            ensureVersionList();
            boolean latestAlias = MinecraftProfile.LATEST_RELEASE.equals(ver) || MinecraftProfile.LATEST_SNAPSHOT.equals(ver);
            if (latestAlias && versionList() == null) {
                return fail("Список версий ещё не загружен. Откройте «Версии» и нажмите «Загрузить список» (нужен интернет).");
            }
            String normalized = AsyncMinecraftDownloader.normalizeVersionId(ver);
            JMinecraftVersionList.Version mcVersion = AsyncMinecraftDownloader.getListedVersion(normalized);
            boolean hasJson = isVersionInstalled(normalized) || isVersionInstalled(ver);
            if (mcVersion == null && !hasJson) {
                return fail("Версия «" + ver + "» не установлена и не найдена в списке Mojang. Откройте «Версии», обновите список и выберите версию.");
            }
            if (mcVersion != null && account.isDemo() && mcVersion.releaseTime != null && mcVersion.releaseTime.compareTo("2012-06-22") < 0) {
                return fail("Демо-аккаунт недоступен для версий старше 1.3.");
            }
            final String fNormalized = normalized;
            final JMinecraftVersionList.Version fVersion = mcVersion;
            mActivity.runOnUiThread(() -> {
                try {
                    new MinecraftDownloader().start(mActivity, fVersion, fNormalized, new ContextAwareDoneListener(mActivity, fNormalized));
                } catch (Throwable t) {
                    Log.e(TAG, "launch failed", t);
                    Toast.makeText(mActivity, "Не удалось запустить игру: " + msg(t), Toast.LENGTH_LONG).show();
                }
            });
            JSONObject o = new JSONObject();
            o.put("normalized", fNormalized);
            o.put("versionId", fNormalized);
            return ok(o);
        } catch (Throwable t) {
            Log.e(TAG, "launch failed", t);
            return fail("Не удалось запустить игру: " + msg(t));
        }
    }

    // ------------------------------------------------------------- native screens

    @JavascriptInterface
    public String openNative(final String page) {
        try {
            mActivity.runOnUiThread(() -> mActivity.kotomarhOpenNative(page));
            return ok();
        } catch (Throwable t) {
            return fail(msg(t));
        }
    }

    @JavascriptInterface
    public String importFile(final String kind) {
        try {
            final String k = kind == null ? "" : kind;
            if (!("mod".equals(k) || "resourcepack".equals(k) || "shader".equals(k) || "control".equals(k))) {
                return fail("Неизвестный тип импорта");
            }
            mActivity.runOnUiThread(() -> mActivity.startKotomarhImport(k));
            return ok();
        } catch (Throwable t) {
            return fail(msg(t));
        }
    }

    // ------------------------------------------------------------- settings

    @JavascriptInterface
    public String setSetting(String key, String value) {
        try {
            requirePrefs();
            SharedPreferences prefs = LauncherPreferences.DEFAULT_PREF;
            SharedPreferences.Editor ed = prefs.edit();
            String v = value == null ? "" : value;
            switch (key == null ? "" : key) {
                case "allocation": {
                    int device = Tools.getTotalDeviceMemory(mActivity);
                    int max = Math.max(1024, (device - 128) / 128 * 128);
                    int n;
                    try { n = Integer.parseInt(v.trim()); } catch (Throwable t) { return fail("Некорректный объём памяти"); }
                    if (n < 256) n = 256;
                    if (n > max) n = max;
                    ed.putInt("allocation", n);
                    break;
                }
                case "renderer": {
                    if ("opengles3_ltw".equals(v)) return fail("LTW недоступен в этой сборке. Выберите GL4ES, MobileGlues или Zink.");
                    if (!"opengles2".equals(v) && !"vulkan_zink".equals(v) && !"opengles_mobileglues".equals(v)) return fail("Неизвестный рендерер");
                    ed.putString("renderer", v);
                    break;
                }
                case "resolutionRatio": {
                    int n;
                    try { n = Integer.parseInt(v.trim()); } catch (Throwable t) { return fail("Некорректное разрешение"); }
                    if (n < 25) n = 25;
                    if (n > 100) n = 100;
                    ed.putInt("resolutionRatio", n);
                    break;
                }
                case "javaArgs": {
                    String[] parts = v.trim().split("\\s+");
                    StringBuilder sb = new StringBuilder();
                    for (String p : parts) {
                        if (p.isEmpty() || p.contains("org.lwjgl.opengl.libname=")) continue;
                        if (sb.length() > 0) sb.append(' ');
                        sb.append(p);
                    }
                    ed.putString("javaArgs", sb.toString());
                    break;
                }
                case "defaultCtrl": {
                    String path;
                    if ("phone".equals(v)) path = Tools.CTRLMAP_PATH + "/" + KotomarhAssets.PHONE_CONTROL;
                    else if ("tablet".equals(v)) path = Tools.CTRLMAP_PATH + "/" + KotomarhAssets.TABLET_CONTROL;
                    else if ("pojav".equals(v)) path = Tools.CTRLDEF_FILE;
                    else {
                        if (v.contains("/") || v.contains("\\") || v.contains("..") || !v.endsWith(".json")) return fail("Недопустимое имя раскладки");
                        File f = new File(Tools.CTRLMAP_PATH, v);
                        if (!f.exists()) return fail("Файл раскладки не найден");
                        path = f.getAbsolutePath();
                    }
                    ed.putString("defaultCtrl", path);
                    break;
                }
                case "buttonscale": {
                    int n;
                    try { n = Integer.parseInt(v.trim()); } catch (Throwable t) { return fail("Некорректный размер кнопок"); }
                    if (n < 50) n = 50;
                    if (n > 200) n = 200;
                    ed.putInt("buttonscale", n);
                    break;
                }
                case "performanceMode": {
                    boolean enable = "1".equals(v.trim()) || "true".equalsIgnoreCase(v.trim());
                    applyPerformanceMode(enable);
                    return ok();
                }
                default:
                    return fail("Неизвестная настройка");
            }
            ed.apply();
            LauncherPreferences.loadPreferences(mActivity);
            return ok();
        } catch (Throwable t) {
            return fail("Не удалось сохранить настройку: " + msg(t));
        }
    }

    @JavascriptInterface
    public String resetControls() {
        try {
            requirePrefs();
            boolean ok = KotomarhAssets.forceCopyControls(mActivity);
            return ok ? ok() : fail("Не удалось восстановить раскладки");
        } catch (Throwable t) {
            return fail(msg(t));
        }
    }

    // ------------------------------------------------------------- performance mode

    private static void applyPerfOptions(File optionsFile) throws IOException {
        if (!optionsFile.exists()) return;
        LinkedHashMap<String, String> opt = readOptions(optionsFile);
        boolean changed = false;
        for (int i = 0; i < PERF_OPTION_KEYS.length; i++) {
            String key = PERF_OPTION_KEYS[i];
            if (opt.containsKey(key)) {
                opt.put(key, PERF_OPTION_VALUES[i]);
                changed = true;
            }
        }
        if (changed) writeOptions(optionsFile, opt);
    }

    private void applyPerformanceMode(boolean enable) throws Exception {
        SharedPreferences prefs = LauncherPreferences.DEFAULT_PREF;
        File gameDir = resolveGameDir(mActivity);
        File optionsFile = new File(gameDir, "options.txt");
        File backupFile = new File(gameDir, PERF_BACKUP_NAME);
        if (enable) {
            JSONObject backup = null;
            if (backupFile.exists()) {
                try { backup = new JSONObject(readTextFile(backupFile)); } catch (Throwable ignored) { backup = null; }
            }
            if (backup == null) {
                backup = new JSONObject();
                JSONObject bp = new JSONObject();
                bp.put("renderer", prefs.getString("renderer", "opengles2"));
                bp.put("resolutionRatio", prefs.getInt("resolutionRatio", 100));
                bp.put("allocation", prefs.getInt("allocation", defaultRamAllocation(Tools.getTotalDeviceMemory(mActivity))));
                bp.put("sustainedPerformance", prefs.getBoolean("sustainedPerformance", false));
                bp.put("force_vsync", prefs.getBoolean("force_vsync", true));
                bp.put("bigCoreAffinity", prefs.getBoolean("bigCoreAffinity", false));
                backup.put("prefs", bp);
                JSONObject bo = new JSONObject();
                LinkedHashMap<String, String> opt0 = readOptions(optionsFile);
                for (String key : PERF_OPTION_KEYS) {
                    if (opt0.containsKey(key)) bo.put(key, nn(opt0.get(key)));
                }
                backup.put("options", bo);
                writeTextFile(backupFile, backup.toString(2));
            }
            SharedPreferences.Editor ed = prefs.edit();
            boolean hasMobileGlues = false;
            try { hasMobileGlues = Tools.getCompatibleRenderers(mActivity).rendererIds.contains("opengles_mobileglues"); } catch (Throwable ignored) {}
            String curRenderer = prefs.getString("renderer", "opengles2");
            if (hasMobileGlues) ed.putString("renderer", "opengles_mobileglues");
            else if ("opengles_mobileglues".equals(curRenderer) || "vulkan_zink".equals(curRenderer)) ed.putString("renderer", "opengles2");
            int curRes = prefs.getInt("resolutionRatio", 100);
            if (curRes > 75) ed.putInt("resolutionRatio", 75);
            ed.putInt("allocation", defaultRamAllocation(Tools.getTotalDeviceMemory(mActivity)));
            ed.putBoolean("sustainedPerformance", true);
            ed.putBoolean("force_vsync", false);
            ed.putBoolean("bigCoreAffinity", true);
            ed.putBoolean(PERF_PREF_KEY, true);
            ed.apply();
            LauncherPreferences.loadPreferences(mActivity);
            applyPerfOptions(optionsFile);
            mActivity.runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= 24) {
                    try { mActivity.getWindow().setSustainedPerformanceMode(true); } catch (Throwable ignored) {}
                }
            });
        } else {
            JSONObject backup = null;
            if (backupFile.exists()) {
                try { backup = new JSONObject(readTextFile(backupFile)); } catch (Throwable ignored) { backup = null; }
            }
            SharedPreferences.Editor ed = prefs.edit();
            JSONObject bp = backup == null ? null : backup.optJSONObject("prefs");
            if (bp != null) {
                if (bp.has("renderer")) ed.putString("renderer", bp.optString("renderer", "opengles2"));
                if (bp.has("resolutionRatio")) ed.putInt("resolutionRatio", bp.optInt("resolutionRatio", 100));
                if (bp.has("allocation")) ed.putInt("allocation", bp.optInt("allocation", prefs.getInt("allocation", 1024)));
                if (bp.has("sustainedPerformance")) ed.putBoolean("sustainedPerformance", bp.optBoolean("sustainedPerformance", false));
                if (bp.has("force_vsync")) ed.putBoolean("force_vsync", bp.optBoolean("force_vsync", true));
                if (bp.has("bigCoreAffinity")) ed.putBoolean("bigCoreAffinity", bp.optBoolean("bigCoreAffinity", false));
            }
            ed.putBoolean(PERF_PREF_KEY, false);
            ed.apply();
            LauncherPreferences.loadPreferences(mActivity);
            JSONObject bo = backup == null ? null : backup.optJSONObject("options");
            if (bo != null && bo.length() > 0) {
                LinkedHashMap<String, String> opt = readOptions(optionsFile);
                Iterator<String> it = bo.keys();
                while (it.hasNext()) {
                    String key = it.next();
                    opt.put(key, bo.optString(key, ""));
                }
                writeOptions(optionsFile, opt);
            }
            if (backupFile.exists()) backupFile.delete();
            mActivity.runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= 24) {
                    try { mActivity.getWindow().setSustainedPerformanceMode(false); } catch (Throwable ignored) {}
                }
            });
        }
    }

    // ------------------------------------------------------------- mods

    private static final Pattern TOML_MOD_ID = Pattern.compile("(?m)^\\s*modId\\s*=\\s*[\"']([^\"']+)[\"']");
    private static final Pattern TOML_DISPLAY_NAME = Pattern.compile("(?m)^\\s*displayName\\s*=\\s*[\"']([^\"']+)[\"']");

    private static String readZipEntry(ZipFile zf, String name, int maxBytes) {
        ZipEntry e = zf.getEntry(name);
        if (e == null) return null;
        try (InputStream in = zf.getInputStream(e)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int total = 0;
            while (total < maxBytes) {
                int n = in.read(buf, 0, Math.min(buf.length, maxBytes - total));
                if (n <= 0) break;
                out.write(buf, 0, n);
                total += n;
            }
            return new String(out.toByteArray(), "UTF-8");
        } catch (Throwable t) {
            return null;
        }
    }

    private static void addUnique(List<String> list, String value) {
        if (value != null && !value.isEmpty() && !list.contains(value)) list.add(value);
    }

    private static JSONArray scanModKeys(File gameDir, LinkedHashMap<String, String> options) {
        JSONArray mods = new JSONArray();
        File dir = new File(gameDir, "mods");
        File[] files = dir.listFiles();
        if (files == null) return mods;
        List<File> list = new ArrayList<>();
        for (File f : files) {
            if (!f.isFile() || f.getName().startsWith(".")) continue;
            if (f.getName().endsWith(".jar")) list.add(f);
        }
        Collections.sort(list, (a, b) -> a.getName().compareToIgnoreCase(b.getName()));
        for (File f : list) {
            try (ZipFile zf = new ZipFile(f)) {
                String modId = "";
                String display = "";
                String toml = readZipEntry(zf, "META-INF/neoforge.mods.toml", 1024 * 1024);
                if (toml == null) toml = readZipEntry(zf, "META-INF/mods.toml", 1024 * 1024);
                if (toml != null) {
                    Matcher mi = TOML_MOD_ID.matcher(toml);
                    if (mi.find()) modId = mi.group(1).trim();
                    Matcher md = TOML_DISPLAY_NAME.matcher(toml);
                    if (md.find()) display = md.group(1).trim();
                }
                if (modId.isEmpty()) {
                    String fj = readZipEntry(zf, "fabric.mod.json", 512 * 1024);
                    if (fj != null) {
                        try {
                            JSONObject jo = new JSONObject(fj);
                            modId = jo.optString("id", "").trim();
                            if (display.isEmpty()) display = jo.optString("name", "").trim();
                        } catch (Throwable ignored) {}
                    }
                }
                List<String> namespaces = new ArrayList<>();
                addUnique(namespaces, modId);
                Enumeration<? extends ZipEntry> en = zf.entries();
                while (en.hasMoreElements()) {
                    String n = en.nextElement().getName();
                    if (n.startsWith("assets/") && (n.endsWith("/lang/ru_ru.json") || n.endsWith("/lang/en_us.json"))) {
                        int lang = n.lastIndexOf("/lang/");
                        if (lang > 7) addUnique(namespaces, n.substring(7, lang));
                    }
                }
                LinkedHashMap<String, String> keyLabels = new LinkedHashMap<>();
                LinkedHashSet<String> itemLabels = new LinkedHashSet<>();
                for (String ns : namespaces) {
                    String langText = readZipEntry(zf, "assets/" + ns + "/lang/ru_ru.json", 1024 * 1024);
                    if (langText == null) langText = readZipEntry(zf, "assets/" + ns + "/lang/en_us.json", 1024 * 1024);
                    if (langText == null) continue;
                    try {
                        JSONObject lang = new JSONObject(langText);
                        Iterator<String> it = lang.keys();
                        while (it.hasNext()) {
                            String k = it.next();
                            String val = lang.optString(k, "").trim();
                            if (val.isEmpty()) continue;
                            if (k.startsWith("key.")) {
                                if (k.startsWith("key.category") || k.contains(".category.") || k.contains(".categories.")) continue;
                                keyLabels.put("key_" + k, val);
                            } else if (k.startsWith("item.") || k.startsWith("block.")) {
                                if (itemLabels.size() < 60) itemLabels.add(val);
                            }
                        }
                    } catch (Throwable ignored) {}
                }
                if (keyLabels.isEmpty() && itemLabels.isEmpty()) continue;
                JSONObject o = new JSONObject();
                String name = display.isEmpty() ? (modId.isEmpty() ? f.getName().replaceAll("(?i)\\.jar$", "") : modId) : display;
                o.put("id", modId);
                o.put("name", name);
                o.put("file", f.getName());
                JSONArray keys = new JSONArray();
                for (Map.Entry<String, String> e : keyLabels.entrySet()) {
                    JSONObject ko = new JSONObject();
                    ko.put("option", e.getKey());
                    ko.put("label", e.getValue());
                    String b = options.get(e.getKey());
                    ko.put("binding", b == null ? "" : b);
                    keys.put(ko);
                }
                o.put("keys", keys);
                JSONArray items = new JSONArray();
                for (String item : itemLabels) items.put(item);
                o.put("items", items);
                mods.put(o);
            } catch (Throwable ignored) {}
        }
        return mods;
    }

    @JavascriptInterface
    public String getModKeys() {
        try {
            requirePrefs();
            cleanupLegacyAutoScreenKeys();
            File gameDir = resolveGameDir(mActivity);
            LinkedHashMap<String, String> options = readOptions(new File(gameDir, "options.txt"));
            JSONObject o = new JSONObject();
            JSONArray mods = scanModKeys(gameDir, options);
            LinkedHashSet<String> pinned = readScreenKeyOptions();
            for (int i = 0; i < mods.length(); i++) {
                JSONObject mod = mods.optJSONObject(i);
                if (mod == null) continue;
                JSONArray ks = mod.optJSONArray("keys");
                if (ks == null) continue;
                for (int j = 0; j < ks.length(); j++) {
                    JSONObject k = ks.optJSONObject(j);
                    if (k != null) k.put("onScreen", pinned.contains(k.optString("option", "")));
                }
            }
            o.put("mods", mods);
            o.put("screenCount", pinned.size());
            o.put("dir", new File(gameDir, "mods").getAbsolutePath());
            return ok(o);
        } catch (Throwable t) {
            return fail("Не удалось прочитать клавиши модов: " + msg(t));
        }
    }

    /**
     * One-time cleanup for users upgrading from 0.1.22-0.1.25: removes the
     * TACZ keys that older versions auto-pinned, keeping other pinned keys
     * (and any TACZ keys the user pins again later, which get "manual":true).
     */
    private static void cleanupLegacyAutoScreenKeys() {
        try {
            if (LauncherPreferences.DEFAULT_PREF.getBoolean(SCREEN_KEYS_CLEANUP_PREF, false)) return;
            JSONArray old;
            try {
                old = new JSONArray(LauncherPreferences.DEFAULT_PREF.getString(SCREEN_KEYS_PREF, "[]"));
            } catch (Throwable t) {
                old = new JSONArray();
            }
            JSONArray arr = new JSONArray();
            for (int i = 0; i < old.length(); i++) {
                JSONObject o = old.optJSONObject(i);
                if (o == null) continue;
                String opt = o.optString("option", "");
                if (opt.isEmpty()) continue;
                o.remove("gunOnly");
                String low = opt.toLowerCase(Locale.ROOT);
                boolean tacZLegacy = low.startsWith("key_key.tacz.") || low.startsWith("key_tacz.");
                if (tacZLegacy && !o.optBoolean("manual", false)) continue;
                arr.put(o);
            }
            SharedPreferences.Editor ed = LauncherPreferences.DEFAULT_PREF.edit();
            ed.putString(SCREEN_KEYS_PREF, arr.toString());
            ed.putBoolean(SCREEN_KEYS_CLEANUP_PREF, true);
            ed.apply();
        } catch (Throwable ignored) {}
    }

    private static LinkedHashSet<String> readScreenKeyOptions() {
        LinkedHashSet<String> set = new LinkedHashSet<>();
        try {
            String raw = LauncherPreferences.DEFAULT_PREF.getString(SCREEN_KEYS_PREF, "[]");
            JSONArray arr = new JSONArray(raw == null ? "[]" : raw);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o != null) {
                    String opt = o.optString("option", "");
                    if (!opt.isEmpty()) set.add(opt);
                }
            }
        } catch (Throwable ignored) {}
        return set;
    }

    @JavascriptInterface
    public String setScreenKey(String optionKey, String label, boolean enabled) {
        try {
            requirePrefs();
            cleanupLegacyAutoScreenKeys();
            if (optionKey == null) return fail("Не указана клавиша");
            optionKey = optionKey.trim();
            if (!optionKey.startsWith("key_") || optionKey.length() > 180 || !optionKey.matches("[A-Za-z0-9_.\\-]+")) {
                return fail("Недопустимый идентификатор клавиши");
            }
            JSONArray old = new JSONArray();
            try {
                old = new JSONArray(LauncherPreferences.DEFAULT_PREF.getString(SCREEN_KEYS_PREF, "[]"));
            } catch (Throwable ignored) {}
            JSONArray arr = new JSONArray();
            boolean found = false;
            for (int i = 0; i < old.length(); i++) {
                JSONObject o = old.optJSONObject(i);
                if (o == null) continue;
                String opt = o.optString("option", "");
                if (opt.isEmpty()) continue;
                o.remove("gunOnly");
                if (opt.equals(optionKey)) {
                    found = true;
                    if (enabled) {
                        o.put("label", label == null ? "" : label.trim());
                        o.put("manual", true);
                        arr.put(o);
                    }
                } else {
                    arr.put(o);
                }
            }
            if (enabled && !found) {
                if (arr.length() >= MAX_SCREEN_KEYS) return fail("На экран можно добавить не более " + MAX_SCREEN_KEYS + " клавиш");
                JSONObject o = new JSONObject();
                o.put("option", optionKey);
                o.put("label", label == null ? "" : label.trim());
                o.put("manual", true);
                arr.put(o);
            }
            SharedPreferences.Editor ed = LauncherPreferences.DEFAULT_PREF.edit();
            ed.putString(SCREEN_KEYS_PREF, arr.toString());
            ed.apply();
            return ok();
        } catch (Throwable t) {
            return fail("Не удалось сохранить экранную кнопку: " + msg(t));
        }
    }

    private static int glfwKeycode(String binding) {
        if (binding == null) return 0;
        binding = binding.trim().toLowerCase(Locale.ROOT);
        if (!binding.startsWith("key.")) return 0;
        if (binding.equals("key.mouse.left")) return ControlData.SPECIALBTN_MOUSEPRI;
        if (binding.equals("key.mouse.right")) return ControlData.SPECIALBTN_MOUSESEC;
        if (binding.equals("key.mouse.middle")) return ControlData.SPECIALBTN_MOUSEMID;
        if (binding.equals("key.mouse.4") || binding.equals("key.mouse.5")) return 0;
        if (binding.startsWith("key.keyboard.")) {
            String k = binding.substring("key.keyboard.".length());
            if (k.length() == 1) {
                char c = k.charAt(0);
                if (c >= 'a' && c <= 'z') return 65 + (c - 'a');
                if (c >= '0' && c <= '9') return 48 + (c - '0');
            }
            if (k.equals("space")) return 32;
            if (k.equals("tab")) return 258;
            if (k.equals("enter")) return 257;
            if (k.equals("escape")) return 256;
            if (k.equals("backspace")) return 259;
            if (k.equals("insert")) return 260;
            if (k.equals("delete")) return 261;
            if (k.equals("right")) return 262;
            if (k.equals("left")) return 263;
            if (k.equals("down")) return 264;
            if (k.equals("up")) return 265;
            if (k.equals("page.up")) return 266;
            if (k.equals("page.down")) return 267;
            if (k.equals("home")) return 268;
            if (k.equals("end")) return 269;
            if (k.equals("left.shift")) return 340;
            if (k.equals("left.control")) return 341;
            if (k.equals("left.alt")) return 342;
            if (k.equals("right.shift")) return 344;
            if (k.equals("right.control")) return 345;
            if (k.equals("right.alt")) return 346;
            if (k.equals("minus")) return 45;
            if (k.equals("equal")) return 61;
            if (k.equals("left.bracket")) return 91;
            if (k.equals("right.bracket")) return 93;
            if (k.equals("backslash")) return 92;
            if (k.equals("semicolon")) return 59;
            if (k.equals("apostrophe")) return 39;
            if (k.equals("grave.accent")) return 96;
            if (k.equals("comma")) return 44;
            if (k.equals("period")) return 46;
            if (k.equals("slash")) return 47;
            if (k.matches("f([1-9]|1[0-2])")) return 289 + Integer.parseInt(k.substring(1));
            if (k.matches("keypad\\.[0-9]")) return 320 + Integer.parseInt(k.substring(7));
            if (k.equals("keypad.decimal")) return 330;
            if (k.equals("keypad.divide")) return 331;
            if (k.equals("keypad.multiply")) return 332;
            if (k.equals("keypad.subtract")) return 333;
            if (k.equals("keypad.add")) return 334;
            if (k.equals("keypad.enter")) return 335;
            if (k.equals("keypad.equal")) return 336;
        }
        return 0;
    }

    private static String shortButtonLabel(String label, String optionKey) {
        String s = label == null ? "" : label.trim();
        if (s.isEmpty()) s = optionKey == null ? "?" : optionKey.replaceFirst("^key_", "");
        if (s.length() > 11) s = s.substring(0, 10) + "…";
        return s;
    }

    /** Removes the old optional hand-bridge companion mod and its state file. */
    private void cleanupHandBridgeMod() {
        try {
            File modsDir = new File(resolveGameDir(mActivity), "mods");
            for (String name : HAND_BRIDGE_OLD_FILES) {
                File jar = new File(modsDir, name);
                if (jar.exists()) jar.delete();
                File disabled = new File(modsDir, name + ".disabled");
                if (disabled.exists()) disabled.delete();
            }
            File state = new File(resolveGameDir(mActivity), HAND_STATE_FILE);
            if (state.exists()) state.delete();
        } catch (Throwable t) {
            Log.w(TAG, "hand bridge cleanup failed", t);
        }
    }

    public static List<ControlData> buildScreenKeyControls(Context ctx) {
        List<ControlData> out = new ArrayList<>();
        try {
            cleanupLegacyAutoScreenKeys();
            File gameDir = resolveGameDir(ctx);
            File optionsFile = new File(gameDir, "options.txt");
            LinkedHashMap<String, String> options = readOptions(optionsFile);
            JSONArray arr = new JSONArray(LauncherPreferences.DEFAULT_PREF.getString(SCREEN_KEYS_PREF, "[]"));
            if (arr.length() == 0) return out;
            int idx = 0;
            for (int i = 0; i < arr.length() && out.size() < MAX_SCREEN_KEYS; i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                String opt = o.optString("option", "");
                String binding = options.get(opt);
                int code = glfwKeycode(binding);
                if (code == 0) continue;
                int col = idx / 5;
                int row = idx % 5;
                String dx = "${margin} * 8 + ${width} * " + col;
                String dy = "${margin} * 8 + ${height} * " + row;
                String name = shortButtonLabel(o.optString("label", ""), opt);
                int[] keys = new int[]{code, 0, 0, 0};
                ControlData cd = new ControlData(
                        name, keys, dx, dy,
                        72f, 72f, false, 0.9f,
                        0xCC1F2937, 0xFFFFC857, 2.5f, 18f,
                        true, false, false, false
                );
                out.add(cd);
                idx++;
            }
        } catch (Throwable ignored) {}
        return out;
    }

    @JavascriptInterface
    public String setModKey(String optionKey, String binding) {
        try {
            requirePrefs();
            if (optionKey == null) return fail("Не указана привязка");
            optionKey = optionKey.trim();
            if (!optionKey.startsWith("key_") || optionKey.length() > 180 || !optionKey.matches("[A-Za-z0-9_.\\-]+")) {
                return fail("Недопустимый идентификатор клавиши");
            }
            String b = binding == null ? "" : binding.trim();
            if (!b.isEmpty()) {
                if (b.length() > 80 || !b.matches("key\\.(?:keyboard\\.[a-z0-9_.]+|mouse\\.[a-z0-9_.]+|scancode\\.[a-z0-9_.]+)")) {
                    return fail("Недопустимая клавиша");
                }
            }
            File gameDir = resolveGameDir(mActivity);
            File optionsFile = new File(gameDir, "options.txt");
            LinkedHashMap<String, String> opt = readOptions(optionsFile);
            opt.put(optionKey, b);
            writeOptions(optionsFile, opt);
            return ok();
        } catch (Throwable t) {
            return fail("Не удалось сохранить клавишу: " + msg(t));
        }
    }

    private static JSONArray listMods(File gameDir) {
        JSONArray arr = new JSONArray();
        File dir = new File(gameDir, "mods");
        File[] files = dir.listFiles();
        if (files == null) return arr;
        List<File> list = new ArrayList<>();
        for (File f : files) {
            if (!f.isFile()) continue;
            String n = f.getName();
            if (n.endsWith(".jar") || n.endsWith(".jar.disabled")) list.add(f);
        }
        Collections.sort(list, (a, b) -> a.getName().compareToIgnoreCase(b.getName()));
        for (File f : list) {
            String n = f.getName();
            boolean enabled = !n.endsWith(".disabled");
            String base = enabled ? n : n.substring(0, n.length() - 9);
            try {
                JSONObject o = new JSONObject();
                o.put("name", base);
                o.put("file", n);
                o.put("enabled", enabled);
                o.put("size", f.length());
                arr.put(o);
            } catch (Throwable ignored) {}
        }
        return arr;
    }

    @JavascriptInterface
    public String getMods() {
        try {
            requirePrefs();
            File gameDir = resolveGameDir(mActivity);
            JSONObject o = new JSONObject();
            o.put("items", listMods(gameDir));
            o.put("dir", new File(gameDir, "mods").getAbsolutePath());
            return ok(o);
        } catch (Throwable t) {
            return fail(msg(t));
        }
    }

    private static File modFile(File gameDir, String file) {
        if (file == null) return null;
        file = file.trim();
        if (file.isEmpty() || file.contains("/") || file.contains("\\") || file.contains("..") || !file.startsWith(".") && file.contains("/")) return null;
        if (!file.endsWith(".jar") && !file.endsWith(".jar.disabled")) return null;
        return new File(new File(gameDir, "mods"), file);
    }

    @JavascriptInterface
    public String toggleMod(String file) {
        try {
            requirePrefs();
            File f = modFile(resolveGameDir(mActivity), file);
            if (f == null || !f.isFile()) return fail("Мод не найден");
            String name = f.getName();
            String target = name.endsWith(".disabled") ? name.substring(0, name.length() - 9) : name + ".disabled";
            if (!f.renameTo(new File(f.getParentFile(), target))) return fail("Не удалось переименовать мод");
            return ok();
        } catch (Throwable t) {
            return fail(msg(t));
        }
    }

    @JavascriptInterface
    public String deleteMod(String file) {
        try {
            requirePrefs();
            File f = modFile(resolveGameDir(mActivity), file);
            if (f == null || !f.exists()) return fail("Мод не найден");
            if (!f.delete()) return fail("Не удалось удалить мод");
            return ok();
        } catch (Throwable t) {
            return fail(msg(t));
        }
    }

    // ------------------------------------------------------------- resource packs

    private static boolean isPackDir(File f) {
        if (!f.isDirectory()) return false;
        if (new File(f, "pack.mcmeta").exists()) return true;
        return f.getName().endsWith(".disabled") && new File(f.getParentFile(), f.getName().substring(0, f.getName().length() - 9) + "/pack.mcmeta").exists();
    }

    private static JSONArray listResourcePacks(File gameDir) {
        JSONArray arr = new JSONArray();
        File dir = new File(gameDir, "resourcepacks");
        File[] files = dir.listFiles();
        if (files == null) return arr;
        LinkedHashMap<String, String> options = readOptions(new File(gameDir, "options.txt"));
        List<String> enabledList = parseOptionList(options.get(RES_PACKS_KEY));
        List<File> list = new ArrayList<>();
        for (File f : files) {
            if (f.getName().startsWith(".")) continue;
            if (f.isFile() && (f.getName().endsWith(".zip") || f.getName().endsWith(".zip.disabled"))) list.add(f);
            else if (isPackDir(f)) list.add(f);
        }
        Collections.sort(list, (a, b) -> a.getName().compareToIgnoreCase(b.getName()));
        for (File f : list) {
            String n = f.getName();
            String base = n.endsWith(".disabled") ? n.substring(0, n.length() - 9) : n;
            try {
                JSONObject o = new JSONObject();
                o.put("name", base);
                o.put("file", n);
                o.put("directory", f.isDirectory());
                o.put("enabledOnDisk", !n.endsWith(".disabled"));
                o.put("enabled", !n.endsWith(".disabled") && optionListHasToken(enabledList, n));
                o.put("size", dirSize(f));
                arr.put(o);
            } catch (Throwable ignored) {}
        }
        return arr;
    }

    @JavascriptInterface
    public String getResourcePacks() {
        try {
            requirePrefs();
            JSONObject o = new JSONObject();
            o.put("items", listResourcePacks(resolveGameDir(mActivity)));
            return ok(o);
        } catch (Throwable t) {
            return fail(msg(t));
        }
    }

    private static File packEntry(File gameDir, String file) {
        if (file == null) return null;
        file = file.trim();
        if (file.isEmpty() || file.contains("/") || file.contains("\\") || file.contains("..")) return null;
        File dir = new File(gameDir, "resourcepacks");
        File f = new File(dir, file);
        if (!f.exists()) {
            String without = file.endsWith(".disabled") ? file.substring(0, file.length() - 9) : file;
            f = new File(dir, without);
        }
        return f;
    }

    @JavascriptInterface
    public String toggleResourcePack(String file) {
        try {
            requirePrefs();
            File gameDir = resolveGameDir(mActivity);
            File f = packEntry(gameDir, file);
            if (f == null || !f.exists()) return fail("Ресурспак не найден");
            String name = f.getName();
            boolean wasOnDisk = !name.endsWith(".disabled");
            String base = wasOnDisk ? name : name.substring(0, name.length() - 9);
            File optionsFile = new File(gameDir, "options.txt");
            LinkedHashMap<String, String> options = readOptions(optionsFile);
            List<String> tokens = parseOptionList(options.get(RES_PACKS_KEY));
            boolean enabled = wasOnDisk && optionListHasToken(tokens, name);
            boolean zip = f.isFile() && base.toLowerCase().endsWith(".zip");
            if (enabled) {
                // disable
                tokens = withoutPackTokens(tokens, name);
                if (zip) {
                    File target = new File(f.getParentFile(), base + ".disabled");
                    if (!f.renameTo(target)) return fail("Не удалось переименовать ресурспак");
                }
            } else {
                // enable
                if (!wasOnDisk) {
                    File target = new File(f.getParentFile(), base);
                    if (!f.renameTo(target)) return fail("Не удалось переименовать ресурспак");
                }
                tokens = withoutPackTokens(tokens, base);
                tokens.add("file/" + base);
            }
            options.put(RES_PACKS_KEY, serializeOptionList(tokens));
            writeOptions(optionsFile, options);
            return ok();
        } catch (Throwable t) {
            return fail("Не удалось переключить ресурспак: " + msg(t));
        }
    }

    @JavascriptInterface
    public String deleteResourcePack(String file) {
        try {
            requirePrefs();
            File gameDir = resolveGameDir(mActivity);
            File f = packEntry(gameDir, file);
            if (f == null || !f.exists()) return fail("Ресурспак не найден");
            String name = f.getName();
            File optionsFile = new File(gameDir, "options.txt");
            LinkedHashMap<String, String> options = readOptions(optionsFile);
            List<String> tokens = parseOptionList(options.get(RES_PACKS_KEY));
            tokens = withoutPackTokens(tokens, name);
            options.put(RES_PACKS_KEY, serializeOptionList(tokens));
            writeOptions(optionsFile, options);
            deleteRecursive(f);
            return ok();
        } catch (Throwable t) {
            return fail("Не удалось удалить ресурспак: " + msg(t));
        }
    }

    // ------------------------------------------------------------- shaders

    private static JSONArray listShaderPacks(File gameDir) {
        JSONArray arr = new JSONArray();
        File dir = new File(gameDir, "shaderpacks");
        File[] files = dir.listFiles();
        if (files == null) return arr;
        File irisFile = new File(new File(gameDir, "config"), "iris.properties");
        Properties iris = readIris(irisFile);
        boolean enabled = isTrue(iris.getProperty(KEY_IRIS_ENABLE, "false"));
        String active = iris.getProperty(KEY_IRIS_PACK, "");
        List<File> list = new ArrayList<>();
        LinkedHashMap<String, File> seen = new LinkedHashMap<>();
        for (File f : files) {
            String n = f.getName();
            if (n.startsWith(".")) continue;
            if (f.isFile() && (n.endsWith(".zip") || n.endsWith(".zip.disabled"))) {
                String base = n.endsWith(".disabled") ? n.substring(0, n.length() - 9) : n;
                if (!seen.containsKey(base)) { seen.put(base, f); list.add(f); }
            } else if (f.isDirectory() && !n.endsWith(".disabled")) {
                seen.put(n, f);
                list.add(f);
            }
        }
        Collections.sort(list, (a, b) -> {
            String na = a.getName().endsWith(".disabled") ? a.getName().substring(0, a.getName().length() - 9) : a.getName();
            String nb = b.getName().endsWith(".disabled") ? b.getName().substring(0, b.getName().length() - 9) : b.getName();
            return na.compareToIgnoreCase(nb);
        });
        for (File f : list) {
            String n = f.getName();
            String base = n.endsWith(".disabled") ? n.substring(0, n.length() - 9) : n;
            try {
                JSONObject o = new JSONObject();
                o.put("name", base);
                o.put("file", n);
                o.put("directory", f.isDirectory());
                o.put("enabledOnDisk", !n.endsWith(".disabled"));
                o.put("active", enabled && base.equals(active));
                o.put("builtin", KotomarhAssets.BUILTIN_SHADER_NAME.equals(base));
                o.put("size", dirSize(f));
                arr.put(o);
            } catch (Throwable ignored) {}
        }
        return arr;
    }

    @JavascriptInterface
    public String getShaders() {
        try {
            requirePrefs();
            File gameDir = resolveGameDir(mActivity);
            File irisFile = new File(new File(gameDir, "config"), "iris.properties");
            Properties iris = readIris(irisFile);
            JSONObject o = new JSONObject();
            o.put("items", listShaderPacks(gameDir));
            o.put("shadersEnabled", isTrue(iris.getProperty(KEY_IRIS_ENABLE, "false")));
            o.put("shaderPackSetting", nn(iris.getProperty(KEY_IRIS_PACK, "")));
            o.put("builtinInstalled", new File(new File(gameDir, "shaderpacks"), KotomarhAssets.BUILTIN_SHADER_NAME).exists());
            o.put("builtinName", KotomarhAssets.BUILTIN_SHADER_NAME);
            o.put("builtinVersion", KotomarhAssets.BUILTIN_SHADER_VERSION);
            return ok(o);
        } catch (Throwable t) {
            return fail(msg(t));
        }
    }

    private static File shaderEntry(File gameDir, String name) {
        if (name == null) return null;
        name = name.trim();
        if (name.isEmpty() || name.contains("/") || name.contains("\\") || name.contains("..")) return null;
        File dir = new File(gameDir, "shaderpacks");
        File f = new File(dir, name);
        if (f.exists()) return f;
        File alt = new File(dir, name + ".disabled");
        if (alt.exists()) return alt;
        return f;
    }

    @JavascriptInterface
    public String activateShader(String name) {
        try {
            requirePrefs();
            File gameDir = resolveGameDir(mActivity);
            File f = shaderEntry(gameDir, name);
            if (f == null) return fail("Шейдер не найден");
            if (!f.exists()) return fail("Файл шейдера «" + name + "» не найден. Установите его заново.");
            if (f.getName().endsWith(".disabled")) {
                File target = new File(f.getParentFile(), name);
                if (!f.renameTo(target)) return fail("Не удалось включить файл шейдера");
            }
            File irisFile = new File(new File(gameDir, "config"), "iris.properties");
            Properties iris = readIris(irisFile);
            iris.setProperty(KEY_IRIS_ENABLE, "true");
            iris.setProperty(KEY_IRIS_PACK, name);
            writeIris(irisFile, iris);
            return ok();
        } catch (Throwable t) {
            return fail("Не удалось включить шейдер: " + msg(t));
        }
    }

    @JavascriptInterface
    public String disableShaders() {
        try {
            requirePrefs();
            File gameDir = resolveGameDir(mActivity);
            File irisFile = new File(new File(gameDir, "config"), "iris.properties");
            Properties iris = readIris(irisFile);
            iris.setProperty(KEY_IRIS_ENABLE, "false");
            writeIris(irisFile, iris);
            return ok();
        } catch (Throwable t) {
            return fail("Не удалось отключить шейдеры: " + msg(t));
        }
    }

    @JavascriptInterface
    public String deleteShader(String name) {
        try {
            requirePrefs();
            File gameDir = resolveGameDir(mActivity);
            File f = shaderEntry(gameDir, name);
            if (f == null || !f.exists()) return fail("Шейдер не найден");
            deleteRecursive(f);
            return ok();
        } catch (Throwable t) {
            return fail("Не удалось удалить шейдер: " + msg(t));
        }
    }

    @JavascriptInterface
    public String installBuiltinShader() {
        try {
            requirePrefs();
            File gameDir = resolveGameDir(mActivity);
            File spDir = new File(gameDir, "shaderpacks");
            if (!spDir.exists() && !spDir.mkdirs()) return fail("Не удалось создать папку shaderpacks");
            File out = new File(spDir, KotomarhAssets.BUILTIN_SHADER_NAME);
            boolean copied = KotomarhAssets.copyAsset(mActivity, "kotomarh/" + KotomarhAssets.BUILTIN_SHADER_NAME, out, true);
            if (!copied) return fail("Не удалось скопировать встроенный шейдер");
            return ok();
        } catch (Throwable t) {
            return fail("Не удалось установить Kotomarh Shaders: " + msg(t));
        }
    }

    // ------------------------------------------------------------- system actions

    @JavascriptInterface
    public String openGameDir() {
        try {
            final File gameDir = resolveGameDir(mActivity);
            mActivity.runOnUiThread(() -> {
                try { Tools.openPath(mActivity, gameDir, false); } catch (Throwable t) { Log.e(TAG, "openGameDir", t); }
            });
            return ok();
        } catch (Throwable t) {
            return fail(msg(t));
        }
    }

    @JavascriptInterface
    public String shareLogs() {
        try {
            mActivity.runOnUiThread(() -> {
                try { Tools.shareLog(mActivity); } catch (Throwable t) { Log.e(TAG, "shareLogs", t); }
            });
            return ok();
        } catch (Throwable t) {
            return fail(msg(t));
        }
    }

    @JavascriptInterface
    public String installJar() {
        try {
            mActivity.runOnUiThread(() -> {
                try { Tools.installMod(mActivity, false); } catch (Throwable t) { Log.e(TAG, "installJar", t); }
            });
            return ok();
        } catch (Throwable t) {
            return fail(msg(t));
        }
    }

    @JavascriptInterface
    public String openUrl(String url) {
        try {
            if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) return fail("Недопустимая ссылка");
            mActivity.runOnUiThread(() -> Tools.openURL(mActivity, url));
            return ok();
        } catch (Throwable t) {
            return fail(msg(t));
        }
    }

    @JavascriptInterface
    public String refreshVersions() {
        try {
            requirePrefs();
            mActivity.runOnUiThread(() -> {
                try {
                    File cache = new File(Tools.DIR_DATA, "version_list.json");
                    //noinspection ResultOfMethodCallIgnored
                    cache.delete();
                    new AsyncVersionList().getVersionList(versions -> {
                        ExtraCore.setValue(ExtraConstants.RELEASE_TABLE, versions);
                        mActivity.kotomarhRefresh();
                    }, false);
                } catch (Throwable t) {
                    Log.e(TAG, "refreshVersions", t);
                }
            });
            return ok();
        } catch (Throwable t) {
            return fail(msg(t));
        }
    }

    // ------------------------------------------------------------- Modrinth catalog

    private static final String MODRINTH_API = "https://api.modrinth.com/v2";

    private static HttpURLConnection openModrinth(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        c.setInstanceFollowRedirects(true);
        c.setRequestProperty("User-Agent", "KotomarhLauncher/0.1.27 (ru.kotomarh.launcher; Android)");
        c.setRequestProperty("Accept", "application/json");
        return c;
    }

    private static String readHttp(HttpURLConnection c) throws IOException {
        int code = c.getResponseCode();
        InputStream raw = (code >= 200 && code < 400) ? c.getInputStream() : c.getErrorStream();
        StringBuilder sb = new StringBuilder();
        if (raw != null) {
            try (BufferedReader br = new BufferedReader(new InputStreamReader(raw, StandardCharsets.UTF_8))) {
                char[] buf = new char[4096];
                int n;
                while ((n = br.read(buf)) > 0) sb.append(buf, 0, n);
            }
        }
        if (code < 200 || code >= 400) {
            if (code == 429) throw new IOException("Modrinth ограничил частоту запросов, повторите через минуту");
            throw new IOException("HTTP " + code);
        }
        return sb.toString();
    }

    private static String jsonStr(JSONObject o, String key) {
        if (o == null || !o.has(key) || o.isNull(key)) return "";
        String v = o.optString(key, "");
        return "null".equals(v) ? "" : v;
    }

    @JavascriptInterface
    public String searchMods(String query, String loader, String gameVersion) {
        HttpURLConnection c = null;
        try {
            requirePrefs();
            String q = query == null ? "" : query.trim();
            String ld = loader == null ? "" : loader.trim().toLowerCase(Locale.ROOT);
            String gv = gameVersion == null ? "" : gameVersion.trim();
            if (ld.isEmpty() || gv.isEmpty()) {
                String[] target = detectProfileTarget(currentProfile());
                if (ld.isEmpty()) ld = target[0];
                if (gv.isEmpty()) gv = target[1];
            }
            if (!ld.isEmpty() && !ld.matches("[a-z0-9_-]+")) return fail("Некорректный загрузчик");
            if (!gv.isEmpty() && !gv.matches("[A-Za-z0-9._-]+")) return fail("Некорректная версия Minecraft");
            StringBuilder facets = new StringBuilder("[[\"project_type:mod\"]");
            if (!ld.isEmpty() && !"any".equals(ld)) facets.append(",[\"categories:").append(ld).append("\"]");
            if (!gv.isEmpty()) facets.append(",[\"versions:").append(gv).append("\"]");
            facets.append("]");
            String url = MODRINTH_API + "/search?limit=20&index=relevance"
                    + "&query=" + URLEncoder.encode(q, "UTF-8")
                    + "&facets=" + URLEncoder.encode(facets.toString(), "UTF-8");
            c = openModrinth(url);
            String body = readHttp(c);
            JSONObject root = new JSONObject(body);
            JSONArray hits = root.optJSONArray("hits");
            JSONArray items = new JSONArray();
            if (hits != null) {
                for (int i = 0; i < hits.length(); i++) {
                    JSONObject h = hits.optJSONObject(i);
                    if (h == null) continue;
                    JSONObject o = new JSONObject();
                    o.put("id", jsonStr(h, "project_id"));
                    o.put("title", jsonStr(h, "title"));
                    o.put("description", jsonStr(h, "description"));
                    o.put("downloads", h.optLong("downloads", 0));
                    o.put("author", jsonStr(h, "author"));
                    items.put(o);
                }
            }
            JSONObject o = new JSONObject();
            o.put("items", items);
            o.put("total", root.optInt("total_hits", items.length()));
            return ok(o);
        } catch (Throwable t) {
            return fail("Не удалось выполнить поиск в Modrinth: " + msg(t));
        } finally {
            if (c != null) c.disconnect();
        }
    }

    @JavascriptInterface
    public String installMod(String projectId, String loader, String gameVersion) {
        HttpURLConnection c = null;
        HttpURLConnection dc = null;
        File tmp = null;
        try {
            requirePrefs();
            if (projectId == null || !projectId.matches("[A-Za-z0-9_-]{2,64}")) return fail("Некорректный идентификатор мода");
            // Kotomarh: mods are always installed for the loader and Minecraft version of the active profile.
            MinecraftProfile curProfile = currentProfile();
            if (curProfile == null) return fail("Профиль не найден");
            String[] profileTarget = detectProfileTarget(curProfile);
            String ld = profileTarget[0];
            String gv = profileTarget[1];
            if (ld.isEmpty()) return fail("В текущем профиле нет загрузчика модов (Fabric, Quilt, Forge или NeoForge). Моды ставятся только под загрузчик активного профиля — создайте профиль с загрузчиком.");
            if (gv.isEmpty()) return fail("Не удалось определить версию Minecraft активного профиля");
            if (!ld.matches("[a-z0-9_-]+")) return fail("Некорректный загрузчик");
            if (!gv.matches("[A-Za-z0-9._-]+")) return fail("Некорректная версия Minecraft");
            StringBuilder url = new StringBuilder(MODRINTH_API + "/project/" + projectId + "/version");
            String sep = "?";
            if (!ld.isEmpty() && !"any".equals(ld)) {
                url.append(sep).append("loaders=").append(URLEncoder.encode("[\"" + ld + "\"]", "UTF-8"));
                sep = "&";
            }
            if (!gv.isEmpty()) {
                url.append(sep).append("game_versions=").append(URLEncoder.encode("[\"" + gv + "\"]", "UTF-8"));
            }
            c = openModrinth(url.toString());
            String body = readHttp(c);
            JSONArray versions = new JSONArray(body);
            if (versions.length() == 0) {
                return fail("Совместимая версия мода не найдена"
                        + (gv.isEmpty() ? "" : " для Minecraft " + gv)
                        + (ld.isEmpty() || "any".equals(ld) ? "" : " (" + ld + ")") + ".");
            }
            JSONObject v = versions.optJSONObject(0);
            JSONArray files = v == null ? null : v.optJSONArray("files");
            if (files == null || files.length() == 0) return fail("У этой версии мода нет файлов");
            JSONObject file = null;
            for (int i = 0; i < files.length(); i++) {
                JSONObject f = files.optJSONObject(i);
                if (f != null && f.optBoolean("primary", false)) { file = f; break; }
            }
            if (file == null) file = files.optJSONObject(0);
            if (file == null) return fail("У этой версии мода нет файлов");
            String fileUrl = jsonStr(file, "url");
            if (!fileUrl.startsWith("https://")) return fail("Недопустимая ссылка на файл мода");
            String fileName = sanitizeFileName(jsonStr(file, "filename"));
            if (!fileName.toLowerCase().endsWith(".jar")) fileName = fileName + ".jar";
            File modsDir = new File(resolveGameDir(mActivity), "mods");
            if (!modsDir.exists() && !modsDir.mkdirs()) return fail("Не удалось создать папку mods");
            tmp = new File(modsDir, ".modrinth.tmp");
            dc = openModrinth(fileUrl);
            dc.setRequestProperty("Accept", "application/octet-stream");
            int code = dc.getResponseCode();
            if (code < 200 || code >= 400) return fail("Не удалось скачать файл мода (HTTP " + code + ")");
            long total = 0;
            try (InputStream in = dc.getInputStream(); OutputStream os = new FileOutputStream(tmp)) {
                byte[] buf = new byte[32768];
                int n;
                while ((n = in.read(buf)) > 0) {
                    os.write(buf, 0, n);
                    total += n;
                }
                os.flush();
            }
            if (total <= 0 || tmp.length() <= 0) return fail("Скачанный файл мода пуст");
            File target = new File(modsDir, fileName);
            File disabled = new File(modsDir, fileName + ".disabled");
            //noinspection ResultOfMethodCallIgnored
            if (disabled.exists()) disabled.delete();
            //noinspection ResultOfMethodCallIgnored
            if (target.exists()) target.delete();
            if (!tmp.renameTo(target)) return fail("Не удалось сохранить файл мода");
            tmp = null;
            JSONObject o = new JSONObject();
            o.put("file", fileName);
            o.put("size", total);
            o.put("version", jsonStr(v, "version_number"));
            o.put("title", jsonStr(v, "name"));
            return ok(o);
        } catch (Throwable t) {
            return fail("Не удалось установить мод: " + msg(t));
        } finally {
            if (c != null) c.disconnect();
            if (dc != null) dc.disconnect();
            if (tmp != null && tmp.exists()) //noinspection ResultOfMethodCallIgnored
                tmp.delete();
        }
    }

    // ------------------------------------------------------------- Social / friends

    private static String bytesToHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format("%02x", b & 0xff));
        return sb.toString();
    }

    private static File socialFile() {
        return new File(Tools.DIR_DATA, "kotomarh-social.json");
    }

    /**
     * Small HTTP proxy for the social client (ntfy.sh relay + Modrinth hash lookup).
     * Returns the body for any HTTP status (including 429) so JS can handle quotas.
     */
    @JavascriptInterface
    public String socialHttp(String method, String url, String body, String contentType, int timeoutSec) {
        HttpURLConnection c = null;
        try {
            if (url == null || !(url.startsWith("https://ntfy.sh/") || url.startsWith("https://api.modrinth.com/"))) {
                return fail("Недопустимый адрес соцсети");
            }
            if (method == null || method.trim().isEmpty()) method = "GET";
            method = method.trim().toUpperCase(Locale.ROOT);
            if (timeoutSec <= 0 || timeoutSec > 30) timeoutSec = 10;
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(8000);
            c.setReadTimeout(timeoutSec * 1000);
            c.setInstanceFollowRedirects(true);
            c.setRequestMethod(method);
            c.setRequestProperty("User-Agent", "KotomarhLauncher/0.1.27 (ru.kotomarh.launcher; Android)");
            if (contentType != null && !contentType.isEmpty()) c.setRequestProperty("Content-Type", contentType);
            if (body != null && !body.isEmpty() && !"GET".equals(method) && !"DELETE".equals(method)) {
                c.setDoOutput(true);
                byte[] data = body.getBytes(StandardCharsets.UTF_8);
                c.setFixedLengthStreamingMode(data.length);
                try (OutputStream os = c.getOutputStream()) {
                    os.write(data);
                }
            }
            int code = c.getResponseCode();
            InputStream raw = (code >= 200 && code < 400) ? c.getInputStream() : c.getErrorStream();
            StringBuilder sb = new StringBuilder();
            if (raw != null) {
                try (BufferedReader br = new BufferedReader(new InputStreamReader(raw, StandardCharsets.UTF_8))) {
                    char[] buf = new char[4096];
                    int n;
                    while ((n = br.read(buf)) > 0) sb.append(buf, 0, n);
                }
            }
            String retry = c.getHeaderField("Retry-After");
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("status", code);
            o.put("body", sb.toString());
            o.put("retryAfter", retry == null ? "" : retry);
            return o.toString();
        } catch (Throwable t) {
            return fail("Сеть недоступна: " + msg(t));
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private void deliverSocialCallback(final String fnName, final String reqId, final String resultJson) {
        mActivity.runOnUiThread(() -> {
            try {
                KotomarhHomeFragment home = mActivity.getKotomarhHome();
                if (home == null) return;
                String js = "(function(){try{if(window." + fnName + ")window." + fnName + "("
                        + JSONObject.quote(reqId == null ? "" : reqId) + ","
                        + JSONObject.quote(resultJson == null ? "{}" : resultJson) + ");}catch(e){}})();";
                home.evalJs(js);
            } catch (Throwable ignored) {}
        });
    }

    /** Non-blocking variant of socialHttp for JS polling / downloads. Calls window.kotomarhHttpResult(reqId, result). */
    @JavascriptInterface
    public String socialHttpAsync(final String reqId, final String method, final String url, final String body, final String contentType, final int timeoutSec) {
        new Thread(() -> {
            String result = socialHttp(method, url, body, contentType, timeoutSec);
            deliverSocialCallback("kotomarhHttpResult", reqId, result);
        }, "KotomarhSocialHttp").start();
        return ok();
    }

    /** Non-blocking variant of installBuildJar. Calls window.kotomarhJarResult(reqId, result). */
    @JavascriptInterface
    public String installBuildJarAsync(final String reqId, final String fileName, final String url, final String sha1) {
        new Thread(() -> {
            String result = installBuildJar(fileName, url, sha1);
            deliverSocialCallback("kotomarhJarResult", reqId, result);
        }, "KotomarhBuildJar").start();
        return ok();
    }

    @JavascriptInterface
    public String socialStorageLoad() {
        try {
            File f = socialFile();
            JSONObject o = new JSONObject();
            o.put("data", f.isFile() ? readTextFile(f) : "");
            return ok(o);
        } catch (Throwable t) {
            return fail("Не удалось прочитать данные соцсети: " + msg(t));
        }
    }

    @JavascriptInterface
    public String socialStorageSave(String json) {
        try {
            if (json == null) json = "";
            writeTextFile(socialFile(), json);
            return ok();
        } catch (Throwable t) {
            return fail("Не удалось сохранить данные соцсети: " + msg(t));
        }
    }

    /** Deterministic KM ID from login+password, identical to the PC launcher. */
    @JavascriptInterface
    public String socialDeriveId(String login, String password) {
        try {
            String norm = login == null ? "" : login.trim().toLowerCase(Locale.ROOT);
            String pass = password == null ? "" : password;
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] hash = md.digest(("kotomarh-account-v1|" + norm + "|" + pass).getBytes(StandardCharsets.UTF_8));
            String hex = bytesToHex(hash).substring(0, 12).toUpperCase(Locale.ROOT);
            String id = "KM-" + hex.substring(0, 4) + "-" + hex.substring(4, 8) + "-" + hex.substring(8, 12);
            JSONObject o = new JSONObject();
            o.put("id", id);
            return ok(o);
        } catch (Throwable t) {
            return fail("Не удалось создать ID: " + msg(t));
        }
    }

    /** Opaque ntfy topic key for login+password: used to find the KM-ID already linked on PC. */
    @JavascriptInterface
    public String socialAuthKey(String login, String password) {
        try {
            String norm = login == null ? "" : login.trim().toLowerCase(Locale.ROOT);
            String pass = password == null ? "" : password;
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] hash = md.digest(("kotomarh-auth-v1|" + norm + "|" + pass).getBytes(StandardCharsets.UTF_8));
            JSONObject o = new JSONObject();
            o.put("key", bytesToHex(hash).substring(0, 24));
            return ok(o);
        } catch (Throwable t) {
            return fail("Не удалось вычислить ключ: " + msg(t));
        }
    }

    @JavascriptInterface
    public String socialRandomHex(int len) {
        try {
            if (len <= 0 || len > 64) len = 12;
            byte[] buf = new byte[len];
            new SecureRandom().nextBytes(buf);
            JSONObject o = new JSONObject();
            o.put("hex", bytesToHex(buf));
            return ok(o);
        } catch (Throwable t) {
            return fail(msg(t));
        }
    }

    @JavascriptInterface
    public String scanQr() {
        mActivity.runOnUiThread(() -> {
            try {
                mActivity.startKotomarhQrScan();
            } catch (Throwable t) {
                notifyQrResult(mActivity, null, "Камера недоступна: " + msg(t));
            }
        });
        return ok();
    }

    @JavascriptInterface
    public String copyText(String text) {
        try {
            final String value = text == null ? "" : text;
            mActivity.runOnUiThread(() -> {
                try {
                    ClipboardManager cm = (ClipboardManager) mActivity.getSystemService(Context.CLIPBOARD_SERVICE);
                    if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("Kotomarh", value));
                    Toast.makeText(mActivity, "Скопировано", Toast.LENGTH_SHORT).show();
                } catch (Throwable ignored) {}
            });
            return ok();
        } catch (Throwable t) {
            return fail(msg(t));
        }
    }

    /** Downloads a mod file (Modrinth CDN only) into the game mods folder and verifies SHA-1. */
    @JavascriptInterface
    public String installBuildJar(String fileName, String url, String sha1) {
        HttpURLConnection c = null;
        File tmp = null;
        try {
            if (url == null || !(url.startsWith("https://cdn.modrinth.com/") || url.startsWith("https://cdn-raw.modrinth.com/"))) {
                return fail("Недопустимый адрес файла мода");
            }
            if (fileName == null) fileName = "mod.jar";
            fileName = sanitizeFileName(fileName.replace("\\", "/"));
            int slash = fileName.lastIndexOf('/');
            if (slash >= 0) fileName = fileName.substring(slash + 1);
            if (fileName.isEmpty() || fileName.startsWith(".")) return fail("Некорректное имя файла мода");
            if (!fileName.toLowerCase(Locale.ROOT).endsWith(".jar")) fileName = fileName + ".jar";
            File modsDir = new File(resolveGameDir(mActivity), "mods");
            if (!modsDir.exists() && !modsDir.mkdirs()) return fail("Не удалось создать папку mods");
            File target = new File(modsDir, fileName);
            String want = sha1 == null ? "" : sha1.trim();
            if (target.isFile() && target.length() > 0 && !want.isEmpty()) {
                try (InputStream ex = new FileInputStream(target)) {
                    MessageDigest emd = MessageDigest.getInstance("SHA-1");
                    byte[] ebuf = new byte[32768];
                    int en;
                    while ((en = ex.read(ebuf)) > 0) emd.update(ebuf, 0, en);
                    if (want.equalsIgnoreCase(bytesToHex(emd.digest()))) {
                        JSONObject eo = new JSONObject();
                        eo.put("file", fileName);
                        eo.put("size", target.length());
                        eo.put("sha1", want.toLowerCase(Locale.ROOT));
                        eo.put("skipped", true);
                        return ok(eo);
                    }
                } catch (Throwable ignored) {}
            }
            tmp = new File(modsDir, ".build-" + System.currentTimeMillis() + ".tmp");
            c = openUrl(url, "*/*", 15000, 60000);
            int code = c.getResponseCode();
            if (code < 200 || code >= 400) return fail("Не удалось скачать мод (HTTP " + code + ")");
            MessageDigest md = MessageDigest.getInstance("SHA-1");
            long total = 0;
            try (InputStream in = c.getInputStream(); OutputStream os = new FileOutputStream(tmp)) {
                byte[] buf = new byte[32768];
                int n;
                while ((n = in.read(buf)) > 0) {
                    os.write(buf, 0, n);
                    md.update(buf, 0, n);
                    total += n;
                }
                os.flush();
            }
            if (total <= 0 || tmp.length() <= 0) return fail("Скачанный мод пустой");
            String got = bytesToHex(md.digest());
            if (sha1 != null && !sha1.trim().isEmpty() && !got.equalsIgnoreCase(sha1.trim())) {
                return fail("Файл мода не совпал по SHA-1");
            }
            File disabled = new File(modsDir, fileName + ".disabled");
            //noinspection ResultOfMethodCallIgnored
            if (disabled.exists()) disabled.delete();
            //noinspection ResultOfMethodCallIgnored
            if (target.exists()) target.delete();
            if (!tmp.renameTo(target)) return fail("Не удалось сохранить мод");
            tmp = null;
            JSONObject o = new JSONObject();
            o.put("file", fileName);
            o.put("size", total);
            o.put("sha1", got);
            return ok(o);
        } catch (Throwable t) {
            return fail("Не удалось скачать мод: " + msg(t));
        } finally {
            if (c != null) c.disconnect();
            if (tmp != null && tmp.exists()) //noinspection ResultOfMethodCallIgnored
                tmp.delete();
        }
    }

    /** UI-thread helper used by LauncherActivity after the QR scanner finishes. */
    public static void notifyQrResult(LauncherActivity activity, String payload, String error) {
        KotomarhHomeFragment home = activity.getKotomarhHome();
        if (home == null) return;
        String js = "(function(){try{if(window.kotomarhQrResult)window.kotomarhQrResult("
                + JSONObject.quote(payload == null ? "" : payload) + ","
                + JSONObject.quote(error == null ? "" : error) + ");}catch(e){}})();";
        home.evalJs(js);
    }

    /** UI-thread helper used by LauncherActivity after a SAF import completes. */
    public static void notifyImportResult(LauncherActivity activity, String kind, String path, String error) {
        KotomarhHomeFragment home = activity.getKotomarhHome();
        if (home == null) return;
        if (error != null) {
            home.toast("Ошибка импорта: " + error);
        } else {
            String label;
            switch (kind == null ? "" : kind) {
                case "mod": label = "Мод импортирован"; break;
                case "resourcepack": label = "Ресурспак импортирован"; break;
                case "shader": label = "Шейдер импортирован"; break;
                case "control": label = "Раскладка управления импортирована"; break;
                default: label = "Файл импортирован";
            }
            File f = path == null ? null : new File(path);
            home.toast(f == null ? label : label + ": " + f.getName());
        }
        home.refreshFromNative();
    }
}
