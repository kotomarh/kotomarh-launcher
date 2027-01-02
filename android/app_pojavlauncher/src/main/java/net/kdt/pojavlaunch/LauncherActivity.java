package net.kdt.pojavlaunch;

import static android.content.res.Configuration.ORIENTATION_PORTRAIT;
import android.Manifest;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.widget.ImageButton;
import android.widget.Toast;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AlertDialog;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.Fragment;
import androidx.fragment.app.FragmentContainerView;
import androidx.fragment.app.FragmentManager;

import com.kdt.mcgui.ProgressLayout;
import com.kdt.mcgui.mcAccountSpinner;

import net.kdt.pojavlaunch.contracts.OpenDocumentWithExtension;
import net.kdt.pojavlaunch.extra.ExtraConstants;
import net.kdt.pojavlaunch.extra.ExtraCore;
import net.kdt.pojavlaunch.extra.ExtraListener;
import net.kdt.pojavlaunch.fragments.BTAInstallFragment;
import net.kdt.pojavlaunch.fragments.FabricInstallFragment;
import net.kdt.pojavlaunch.fragments.ForgeInstallFragment;
import net.kdt.pojavlaunch.fragments.GamepadMapperFragment;
import net.kdt.pojavlaunch.fragments.MainMenuFragment;
import net.kdt.pojavlaunch.fragments.MicrosoftLoginFragment;
import net.kdt.pojavlaunch.fragments.OptiFineInstallFragment;
import net.kdt.pojavlaunch.fragments.ProfileEditorFragment;
import net.kdt.pojavlaunch.fragments.QuiltInstallFragment;
import net.kdt.pojavlaunch.fragments.SearchModFragment;
import net.kdt.pojavlaunch.fragments.SelectAuthFragment;
import net.kdt.pojavlaunch.kotomarh.KotomarhBridge;
import net.kdt.pojavlaunch.kotomarh.KotomarhHomeFragment;
import net.kdt.pojavlaunch.lifecycle.ContextAwareDoneListener;
import net.kdt.pojavlaunch.lifecycle.ContextExecutor;
import net.kdt.pojavlaunch.modloaders.modpacks.ModloaderInstallTracker;
import net.kdt.pojavlaunch.modloaders.modpacks.imagecache.IconCacheJanitor;
import net.kdt.pojavlaunch.prefs.LauncherPreferences;
import net.kdt.pojavlaunch.prefs.screens.LauncherPreferenceFragment;
import net.kdt.pojavlaunch.progresskeeper.ProgressKeeper;
import net.kdt.pojavlaunch.progresskeeper.TaskCountListener;
import net.kdt.pojavlaunch.services.ProgressServiceKeeper;
import net.kdt.pojavlaunch.tasks.AsyncMinecraftDownloader;
import net.kdt.pojavlaunch.tasks.AsyncVersionList;
import net.kdt.pojavlaunch.tasks.MinecraftDownloader;
import net.kdt.pojavlaunch.utils.DateUtils;
import net.kdt.pojavlaunch.utils.NotificationUtils;
import net.kdt.pojavlaunch.value.launcherprofiles.LauncherProfiles;
import net.kdt.pojavlaunch.value.launcherprofiles.MinecraftProfile;

import java.lang.ref.WeakReference;
import java.text.ParseException;

public class LauncherActivity extends BaseActivity {
    public static final String SETTING_FRAGMENT_TAG = "SETTINGS_FRAGMENT";

    public final ActivityResultLauncher<Object> modInstallerLauncher =
            registerForActivityResult(new OpenDocumentWithExtension("jar"), (data)->{
                if(data != null) Tools.launchModInstaller(this, data);
            });

    private mcAccountSpinner mAccountSpinner;
    private FragmentContainerView mFragmentView;
    private ImageButton mSettingsButton;
    private ProgressLayout mProgressLayout;
    private ProgressServiceKeeper mProgressServiceKeeper;
    private ModloaderInstallTracker mInstallTracker;
    private NotificationManager mNotificationManager;
    private String mKotomarhImportKind;

    /** Document picker used by the Kotomarh web UI for importing mods, packs, shaders and layouts. */
    private final ActivityResultLauncher<String[]> mKotomarhImportLauncher =
            registerForActivityResult(new ActivityResultContracts.OpenDocument(), uri -> {
                String kind = mKotomarhImportKind;
                mKotomarhImportKind = null;
                if (uri == null) return;
                final String fKind = kind == null ? "" : kind;
                new Thread(() -> {
                    String error = null;
                    String path = null;
                    try {
                        path = KotomarhBridge.importFromUri(LauncherActivity.this, fKind, uri);
                    } catch (Throwable t) {
                        error = t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage();
                    }
                    final String fError = error;
                    final String fPath = path;
                    runOnUiThread(() -> {
                        if (!"control".equals(fKind) || fError != null) {
                            KotomarhBridge.notifyImportResult(LauncherActivity.this, fKind, fPath, fError);
                        } else {
                            // imported layout: refresh the web UI list
                            KotomarhBridge.notifyImportResult(LauncherActivity.this, fKind, fPath, null);
                        }
                    });
                }, "KotomarhImport").start();
            });

    /** QR scanner used by the Kotomarh web UI to link a Kotomarh account from the PC launcher. */
    private final ActivityResultLauncher<Intent> mKotomarhQrLauncher =
            registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
                String payload = null;
                String error = null;
                Intent data = result.getData();
                if (result.getResultCode() == RESULT_OK && data != null) {
                    payload = data.getStringExtra("payload");
                    if (payload == null || payload.isEmpty()) error = "Не удалось распознать QR-код";
                } else if (data != null && data.getStringExtra("error") != null) {
                    error = data.getStringExtra("error");
                }
                KotomarhBridge.notifyQrResult(LauncherActivity.this, payload, error);
            });

    /* Allows to switch from one button "type" to another */
    private final FragmentManager.FragmentLifecycleCallbacks mFragmentCallbackListener = new FragmentManager.FragmentLifecycleCallbacks() {
        @Override
        public void onFragmentResumed(@NonNull FragmentManager fm, @NonNull Fragment f) {
            boolean home = f instanceof KotomarhHomeFragment;
            mSettingsButton.setImageDrawable(ContextCompat.getDrawable(getBaseContext(),
                    (f instanceof MainMenuFragment || home) ? R.drawable.ic_menu_settings : R.drawable.ic_menu_home));
            int visibility = home ? View.GONE : View.VISIBLE;
            if (mAccountSpinner != null) mAccountSpinner.setVisibility(visibility);
            if (mSettingsButton != null) mSettingsButton.setVisibility(visibility);
            if (home) refreshWebHome();
        }
    };



    /* Listener for the back button in settings */
    private final ExtraListener<String> mBackPreferenceListener = (key, value) -> {
        if(value.equals("true")) onBackPressed();
        return false;
    };

    /* Listener for the auth method selection screen */
    private final ExtraListener<Boolean> mSelectAuthMethod = (key, value) -> {
        Fragment fragment = getSupportFragmentManager().findFragmentById(mFragmentView.getId());
        // Allow starting the add account only from the main menu, should it be moved to fragment itself ?
        if(!(fragment instanceof MainMenuFragment) && !(fragment instanceof KotomarhHomeFragment)) return false;

        Tools.swapFragment(this, SelectAuthFragment.class, SelectAuthFragment.TAG, null);
        return false;
    };

    /* Listener for the settings fragment */
    private final View.OnClickListener mSettingButtonListener = v -> {
        Fragment fragment = getSupportFragmentManager().findFragmentById(mFragmentView.getId());
        if(fragment instanceof MainMenuFragment || fragment instanceof KotomarhHomeFragment){
            Tools.swapFragment(this, LauncherPreferenceFragment.class, SETTING_FRAGMENT_TAG, null);
        } else{
            // The setting button doubles as a home button now
            Tools.backToMainMenu(this);
        }
    };

    private final ExtraListener<Boolean> mLaunchGameListener = (key, value) -> {
        if(mProgressLayout.hasProcesses()){
            Toast.makeText(this, R.string.tasks_ongoing, Toast.LENGTH_LONG).show();
            return false;
        }

        String selectedProfile = LauncherPreferences.DEFAULT_PREF.getString(LauncherPreferences.PREF_KEY_CURRENT_PROFILE,"");
        if (LauncherProfiles.mainProfileJson == null || !LauncherProfiles.mainProfileJson.profiles.containsKey(selectedProfile)){
            Toast.makeText(this, R.string.error_no_version, Toast.LENGTH_LONG).show();
            return false;
        }
        MinecraftProfile prof = LauncherProfiles.mainProfileJson.profiles.get(selectedProfile);
        if (prof == null || prof.lastVersionId == null || "Unknown".equals(prof.lastVersionId)){
            Toast.makeText(this, R.string.error_no_version, Toast.LENGTH_LONG).show();
            return false;
        }

        if(mAccountSpinner.getSelectedAccount() == null){
            Toast.makeText(this, R.string.no_saved_accounts, Toast.LENGTH_LONG).show();
            ExtraCore.setValue(ExtraConstants.SELECT_AUTH_METHOD, true);
            return false;
        }
        String normalizedVersionId = AsyncMinecraftDownloader.normalizeVersionId(prof.lastVersionId);
        JMinecraftVersionList.Version mcVersion = AsyncMinecraftDownloader.getListedVersion(normalizedVersionId);

        // Do not load when is a modded version or older than minecraft 1.3 on demo account
        if (mAccountSpinner.getSelectedAccount().isDemo()) {
            boolean isOlderThan13 = true;

            if (mcVersion != null) {
                try {
                    isOlderThan13 = DateUtils.dateBefore(DateUtils.parseReleaseDate(mcVersion.releaseTime), 2012, 6, 22);
                } catch (ParseException ignored) {}
            }

            if (isOlderThan13) {
                Toast.makeText(this, R.string.toast_not_available_demo, Toast.LENGTH_LONG).show();
                return false;
            }
        }

        new MinecraftDownloader().start(
                this,
                mcVersion,
                normalizedVersionId,
                new ContextAwareDoneListener(this, normalizedVersionId)
        );
        return false;
    };

    private final TaskCountListener mDoubleLaunchPreventionListener = taskCount -> {
        // Hide the notification that starts the game if there are tasks executing.
        // Prevents the user from trying to launch the game with tasks ongoing.
        if(taskCount > 0) {
            Tools.runOnUiThread(() ->
                    mNotificationManager.cancel(NotificationUtils.NOTIFICATION_ID_GAME_START)
            );
        }
    };

    private ActivityResultLauncher<String> mRequestNotificationPermissionLauncher;
    private WeakReference<Runnable> mRequestNotificationPermissionRunnable;

    @Override
    protected boolean shouldIgnoreNotch() {
        return getResources().getConfiguration().orientation == ORIENTATION_PORTRAIT;
    }

    @Override
    public boolean setFullscreen() {
        return false;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_pojav_launcher);
        FragmentManager fragmentManager = getSupportFragmentManager();
        // If we don't have a back stack root yet...
        if(fragmentManager.getBackStackEntryCount() < 1) {
            // Manually add the first fragment to the backstack to get easily back to it
            // There must be a better way to handle the root though...
            // (artDev: No, there is not. I've spent days researching this for another unrelated project.)
            fragmentManager.beginTransaction()
                    .setReorderingAllowed(true)
                    .addToBackStack("ROOT")
                    .add(R.id.container_fragment, KotomarhHomeFragment.class, null, "ROOT").commit();
        }


        IconCacheJanitor.runJanitor();
        mRequestNotificationPermissionLauncher = registerForActivityResult(
                new ActivityResultContracts.RequestPermission(),
                isAllowed -> {
                    if(!isAllowed) handleNoNotificationPermission();
                    else {
                        Runnable runnable = Tools.getWeakReference(mRequestNotificationPermissionRunnable);
                        if(runnable != null) runnable.run();
                    }
                }
        );
        getWindow().setBackgroundDrawable(null);
        bindViews();
        checkNotificationPermission();
        mNotificationManager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        ProgressKeeper.addTaskCountListener(mDoubleLaunchPreventionListener);
        ProgressKeeper.addTaskCountListener((mProgressServiceKeeper = new ProgressServiceKeeper(this)));

        mSettingsButton.setOnClickListener(mSettingButtonListener);
        ProgressKeeper.addTaskCountListener(mProgressLayout);
        ExtraCore.addExtraListener(ExtraConstants.BACK_PREFERENCE, mBackPreferenceListener);
        ExtraCore.addExtraListener(ExtraConstants.SELECT_AUTH_METHOD, mSelectAuthMethod);

        ExtraCore.addExtraListener(ExtraConstants.LAUNCH_GAME, mLaunchGameListener);

        new AsyncVersionList().getVersionList(versions -> ExtraCore.setValue(ExtraConstants.RELEASE_TABLE, versions), false);

        mInstallTracker = new ModloaderInstallTracker(this);

        mProgressLayout.observe(ProgressLayout.DOWNLOAD_MINECRAFT);
        mProgressLayout.observe(ProgressLayout.UNPACK_RUNTIME);
        mProgressLayout.observe(ProgressLayout.INSTALL_MODPACK);
        mProgressLayout.observe(ProgressLayout.AUTHENTICATE_MICROSOFT);
        mProgressLayout.observe(ProgressLayout.DOWNLOAD_VERSION_LIST);
    }

    @Override
    protected void onResume() {
        super.onResume();
        ContextExecutor.setActivity(this);
        mInstallTracker.attach();
        refreshWebHome();
    }

    /** @return the visible Kotomarh web home fragment, or null. */
    public KotomarhHomeFragment getKotomarhHome() {
        Fragment f = getVisibleFragment(KotomarhHomeFragment.TAG);
        return f instanceof KotomarhHomeFragment ? (KotomarhHomeFragment) f : null;
    }

    /** Refreshes the Kotomarh web UI (safe to call from any thread). */
    public void kotomarhRefresh() {
        runOnUiThread(this::refreshWebHome);
    }

    private void refreshWebHome() {
        KotomarhHomeFragment home = getKotomarhHome();
        if (home != null) home.refreshFromNative();
    }

    /** True while the account spinner is performing a Microsoft background login/refresh. */
    public boolean isAccountAuthBusy() {
        return mAccountSpinner != null && mAccountSpinner.isAuthenticating();
    }

    /** Reloads the account spinner and the web UI after the account or profile list changed. */
    public void kotomarhDataChanged() {
        runOnUiThread(() -> {
            try {
                if (mAccountSpinner != null) mAccountSpinner.refreshAccounts();
            } catch (Throwable ignored) {}
            refreshWebHome();
        });
    }

    /** Starts the SAF document picker and imports the chosen file into the right folder. */
    public void startKotomarhImport(String kind) {
        mKotomarhImportKind = kind;
        String[] mime;
        if ("mod".equals(kind)) mime = new String[]{"application/java-archive", "application/zip", "application/octet-stream", "*/*"};
        else if ("shader".equals(kind) || "resourcepack".equals(kind)) mime = new String[]{"application/zip", "application/x-zip-compressed", "application/octet-stream", "*/*"};
        else if ("control".equals(kind)) mime = new String[]{"application/json", "text/plain", "application/octet-stream", "*/*"};
        else mime = new String[]{"*/*"};
        try {
            mKotomarhImportLauncher.launch(mime);
        } catch (Throwable t) {
            mKotomarhImportKind = null;
            Toast.makeText(this, "Не удалось открыть выбор файла: " + t.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    /** Opens the Kotomarh QR scanner to link an account from the PC launcher. */
    public void startKotomarhQrScan() {
        try {
            mKotomarhQrLauncher.launch(new Intent(this, net.kdt.pojavlaunch.kotomarh.KotomarhQrScanActivity.class));
        } catch (Throwable t) {
            KotomarhBridge.notifyQrResult(this, null,
                    t.getMessage() == null ? "Камера недоступна" : t.getMessage());
        }
    }

    /** Opens one of the native Pojav screens (settings, installers, mod catalog, controls...). */
    public void kotomarhOpenNative(final String page) {
        if (page == null) return;
        switch (page) {
            case "settings":
                Tools.swapFragment(this, LauncherPreferenceFragment.class, SETTING_FRAGMENT_TAG, null);
                break;
            case "profile_editor":
                Tools.swapFragment(this, ProfileEditorFragment.class, ProfileEditorFragment.TAG, null);
                break;
            case "mod_search":
                Tools.swapFragment(this, SearchModFragment.class, SearchModFragment.TAG, null);
                break;
            case "fabric":
                Tools.swapFragment(this, FabricInstallFragment.class, FabricInstallFragment.TAG, null);
                break;
            case "quilt":
                Tools.swapFragment(this, QuiltInstallFragment.class, QuiltInstallFragment.TAG, null);
                break;
            case "forge":
                Tools.swapFragment(this, ForgeInstallFragment.class, ForgeInstallFragment.TAG, null);
                break;
            case "optifine":
                Tools.swapFragment(this, OptiFineInstallFragment.class, OptiFineInstallFragment.TAG, null);
                break;
            case "bta":
                Tools.swapFragment(this, BTAInstallFragment.class, BTAInstallFragment.TAG, null);
                break;
            case "gamepad":
                Tools.swapFragment(this, GamepadMapperFragment.class, GamepadMapperFragment.TAG, null);
                break;
            case "auth":
            case "ms_login":
                Tools.swapFragment(this, SelectAuthFragment.class, SelectAuthFragment.TAG, null);
                break;
            case "controls":
                startActivity(new Intent(this, CustomControlsActivity.class));
                break;
            default:
                Toast.makeText(this, "Раздел недоступен", Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        ContextExecutor.clearActivity();
        mInstallTracker.detach();
    }

    @Override
    protected void onStart() {
        super.onStart();
        getSupportFragmentManager().registerFragmentLifecycleCallbacks(mFragmentCallbackListener, true);
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        mProgressLayout.cleanUpObservers();
        ProgressKeeper.removeTaskCountListener(mProgressLayout);
        ProgressKeeper.removeTaskCountListener(mProgressServiceKeeper);
        ExtraCore.removeExtraListenerFromValue(ExtraConstants.BACK_PREFERENCE, mBackPreferenceListener);
        ExtraCore.removeExtraListenerFromValue(ExtraConstants.SELECT_AUTH_METHOD, mSelectAuthMethod);
        ExtraCore.removeExtraListenerFromValue(ExtraConstants.LAUNCH_GAME, mLaunchGameListener);

        getSupportFragmentManager().unregisterFragmentLifecycleCallbacks(mFragmentCallbackListener);
    }

    /** Custom implementation to feel more natural when a backstack isn't present */
    @Override
    public void onBackPressed() {
        MicrosoftLoginFragment fragment = (MicrosoftLoginFragment) getVisibleFragment(MicrosoftLoginFragment.TAG);
        if(fragment != null){
            if(fragment.canGoBack()){
                fragment.goBack();
                return;
            }
        }

        // Check if we are at the root then
        if(getVisibleFragment("ROOT") != null){
            finish();
        }

        super.onBackPressed();
    }

    @Override
    public void onAttachedToWindow() {
        LauncherPreferences.computeNotchSize(this);
    }

    @SuppressWarnings("SameParameterValue")
    private Fragment getVisibleFragment(String tag){
        Fragment fragment = getSupportFragmentManager().findFragmentByTag(tag);
        if(fragment != null && fragment.isVisible()) {
            return fragment;
        }
        return null;
    }

    @SuppressWarnings("unused")
    private Fragment getVisibleFragment(int id){
        Fragment fragment = getSupportFragmentManager().findFragmentById(id);
        if(fragment != null && fragment.isVisible()) {
            return fragment;
        }
        return null;
    }

    private void checkNotificationPermission() {
        if(LauncherPreferences.PREF_SKIP_NOTIFICATION_PERMISSION_CHECK ||
            checkForNotificationPermission()) {
            return;
        }

        if(ActivityCompat.shouldShowRequestPermissionRationale(
                this,
                Manifest.permission.POST_NOTIFICATIONS)) {
            showNotificationPermissionReasoning();
            return;
        }
        askForNotificationPermission(null);
    }

    private void showNotificationPermissionReasoning() {
        new AlertDialog.Builder(this)
                .setTitle(R.string.notification_permission_dialog_title)
                .setMessage(R.string.notification_permission_dialog_text)
                .setPositiveButton(android.R.string.ok, (d, w) -> askForNotificationPermission(null))
                .setNegativeButton(android.R.string.cancel, (d, w)-> handleNoNotificationPermission())
                .show();
    }

    private void handleNoNotificationPermission() {
        LauncherPreferences.PREF_SKIP_NOTIFICATION_PERMISSION_CHECK = true;
        LauncherPreferences.DEFAULT_PREF.edit()
                .putBoolean(LauncherPreferences.PREF_KEY_SKIP_NOTIFICATION_CHECK, true)
                .apply();
        Toast.makeText(this, R.string.notification_permission_toast, Toast.LENGTH_LONG).show();
    }

    public boolean checkForNotificationPermission() {
        return Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_DENIED;
    }

    public void askForNotificationPermission(Runnable onSuccessRunnable) {
        if(Build.VERSION.SDK_INT < 33) return;
        if(onSuccessRunnable != null) {
            mRequestNotificationPermissionRunnable = new WeakReference<>(onSuccessRunnable);
        }
        mRequestNotificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS);
    }

    /** Stuff all the view boilerplate here */
    private void bindViews(){
        mFragmentView = findViewById(R.id.container_fragment);
        mSettingsButton = findViewById(R.id.setting_button);
        mAccountSpinner = findViewById(R.id.account_spinner);
        mProgressLayout = findViewById(R.id.progress_layout);
    }
}
