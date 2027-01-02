package net.kdt.pojavlaunch.kotomarh;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.preference.PreferenceManager;
import android.util.Log;

import net.kdt.pojavlaunch.Tools;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Bundled Kotomarh resources: minimal Minecraft-PE style touch layouts (phone + tablet)
 * and the built-in Kotomarh Shaders pack.
 */
public final class KotomarhAssets {
    public static final String TAG = "Kotomarh";

    public static final String PHONE_CONTROL = "kotomarh-pe-phone.json";
    public static final String TABLET_CONTROL = "kotomarh-pe-tablet.json";
    public static final String BUILTIN_SHADER_NAME = "Kotomarh Shaders.zip";
    public static final String BUILTIN_SHADER_VERSION = "2.1.2";

    private static final String PREFS = "kotomarh_assets";
    private static final String KEY_VERSION = "assetVersion";
    private static final int ASSET_VERSION = 3;
    private static final String PREF_KEY_DEFAULT_CTRL = "defaultCtrl";

    private KotomarhAssets() {}

    public static boolean isTablet(Context ctx) {
        Configuration cfg = ctx.getResources().getConfiguration();
        return cfg.smallestScreenWidthDp >= 600
                || (cfg.screenLayout & Configuration.SCREENLAYOUT_SIZE_MASK) >= Configuration.SCREENLAYOUT_SIZE_LARGE;
    }

    public static String defaultControlFile(Context ctx) {
        return isTablet(ctx) ? TABLET_CONTROL : PHONE_CONTROL;
    }

    public static String defaultControlPath(Context ctx) {
        return Tools.CTRLMAP_PATH + "/" + defaultControlFile(ctx);
    }

    /**
     * Copies the bundled PE layouts to the control map and sets the default layout
     * on the very first launch. Safe to call multiple times.
     */
    public static synchronized void ensureBundled(Context ctx) {
        if (ctx == null || Tools.CTRLMAP_PATH == null) return;
        try {
            File dir = new File(Tools.CTRLMAP_PATH);
            if (!dir.exists()) //noinspection ResultOfMethodCallIgnored
                dir.mkdirs();

            SharedPreferences assetPrefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            int version = assetPrefs.getInt(KEY_VERSION, 0);
            boolean overwrite = version != ASSET_VERSION;
            copyControl(ctx, PHONE_CONTROL, overwrite);
            copyControl(ctx, TABLET_CONTROL, overwrite);
            if (overwrite) assetPrefs.edit().putInt(KEY_VERSION, ASSET_VERSION).apply();

            SharedPreferences prefs = PreferenceManager.getDefaultSharedPreferences(ctx);
            if (!prefs.contains(PREF_KEY_DEFAULT_CTRL)) {
                prefs.edit().putString(PREF_KEY_DEFAULT_CTRL, defaultControlPath(ctx)).apply();
            }
        } catch (Throwable t) {
            Log.e(TAG, "ensureBundled failed", t);
        }
    }

    /** Re-copies both PE layouts, overwriting any local edits. */
    public static synchronized boolean forceCopyControls(Context ctx) {
        if (Tools.CTRLMAP_PATH == null) return false;
        File dir = new File(Tools.CTRLMAP_PATH);
        if (!dir.exists()) //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        boolean a = copyControl(ctx, PHONE_CONTROL, true);
        boolean b = copyControl(ctx, TABLET_CONTROL, true);
        return a && b;
    }

    private static boolean copyControl(Context ctx, String name, boolean overwrite) {
        File out = new File(Tools.CTRLMAP_PATH, name);
        return copyAsset(ctx, "kotomarh/controls/" + name, out, overwrite);
    }

    /** Copies an asset file into the filesystem. Returns true when the file exists afterwards. */
    public static boolean copyAsset(Context ctx, String assetPath, File out, boolean overwrite) {
        if (out == null) return false;
        if (out.exists() && !overwrite) return true;
        File parent = out.getParentFile();
        if (parent != null && !parent.exists()) //noinspection ResultOfMethodCallIgnored
            parent.mkdirs();
        File tmp = new File(out.getAbsolutePath() + ".tmp");
        try (InputStream in = ctx.getAssets().open(assetPath);
             OutputStream os = new FileOutputStream(tmp)) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
            os.flush();
        } catch (Throwable t) {
            Log.e(TAG, "copyAsset failed: " + assetPath, t);
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            return out.exists() && !overwrite;
        }
        if (out.exists()) //noinspection ResultOfMethodCallIgnored
            out.delete();
        if (!tmp.renameTo(out)) {
            Log.e(TAG, "copyAsset rename failed: " + out.getAbsolutePath());
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            return false;
        }
        return true;
    }
}
